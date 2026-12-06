#!/usr/bin/env bash
# List or restore database backups of a k8s-stack-manager release.
#
# Usage: k8s-db-restore.sh -n <namespace> -r <release> [--fullname <name>] (--list | --backup <file name> [--replicas <N>] [--deadline <seconds>]) [--yes]
#
# Runs db-restore.sh in a Job made from the backup CronJob. A restore first checks that
# the file is on the backup volume (a list Job), then suspends the CronJob (so that no
# scheduled backup runs during the restore), scales the backend to 0, and after success
# scales it back to the saved replica count and puts the CronJob back.
# The CronJob is found by its labels, because the chart shortens long names with a hash;
# the Job names are made from its name.
# --deadline sets activeDeadlineSeconds of the restore Job (the CronJob's value is the default);
# a large database can need more than the backup deadline.
# Needs only bash, kubectl, sed, awk, grep and date (mktemp too, for one error text).
set -euo pipefail

ERRFILE=""
trap '[ -z "$ERRFILE" ] || rm -f "$ERRFILE"' EXIT

POLL_SECONDS="${POLL_SECONDS:-5}"
DEFAULT_JOB_SECONDS=3600
TIMEOUT_GRACE_SECONDS="${TIMEOUT_GRACE_SECONDS:-60}"

usage() {
  echo "Usage: $0 -n <namespace> -r <release> [--fullname <name>] (--list | --backup <file name> [--replicas <N>] [--deadline <seconds>]) [--yes]" >&2
  exit 2
}

NAMESPACE="" RELEASE="" FULLNAME="" BACKUP="" LIST=0 YES=0 REPLICAS_FLAG="" DEADLINE_FLAG=""
# An option value that starts with - is a forgotten value (the next option), not a value.
need_value() { # option argument-count next-argument
  if [ "$2" -lt 2 ]; then usage; fi
  case "$3" in
    -*) echo "Option $1 needs a value that does not start with -" >&2; usage ;;
  esac
}
while [ $# -gt 0 ]; do
  case "$1" in
    -n) need_value "$1" $# "${2:-}"; NAMESPACE="$2"; shift 2 ;;
    -r) need_value "$1" $# "${2:-}"; RELEASE="$2"; shift 2 ;;
    --fullname) need_value "$1" $# "${2:-}"; FULLNAME="$2"; shift 2 ;;
    --backup) need_value "$1" $# "${2:-}"; BACKUP="$2"; shift 2 ;;
    --replicas) [ $# -ge 2 ] || usage; REPLICAS_FLAG="$2"; shift 2 ;;
    --deadline)
      need_value "$1" $# "${2:-}"
      # [[ =~ ]] matches the whole value; grep checks each line, so a second line would pass.
      if ! [[ $2 =~ ^[1-9][0-9]{0,8}$ ]]; then
        echo "Invalid --deadline value: it must be a positive integer (seconds)" >&2
        exit 2
      fi
      DEADLINE_FLAG="$2"; shift 2 ;;
    --list) LIST=1; shift ;;
    --yes) YES=1; shift ;;
    *) usage ;;
  esac
done

[ -n "$NAMESPACE" ] && [ -n "$RELEASE" ] || usage
if [ "$LIST" = 1 ] && [ -n "$BACKUP" ]; then usage; fi
if [ "$LIST" = 0 ] && [ -z "$BACKUP" ]; then usage; fi

if [ -n "$REPLICAS_FLAG" ] && ! [[ $REPLICAS_FLAG =~ ^[1-9][0-9]*$ ]]; then
  echo "Invalid --replicas value: it must be a positive integer" >&2
  exit 2
fi

# DB_NAME may hold $ (db-backup.sh allows it), so a file name may too.
BACKUP_PATTERN='^[A-Za-z0-9._$][A-Za-z0-9._$-]*\.sql\.gz$'
if [ -n "$BACKUP" ] && ! [[ $BACKUP =~ $BACKUP_PATTERN ]]; then
  echo "Invalid backup file name: it must match $BACKUP_PATTERN (allowed characters: A-Za-z0-9._\$-, not first -)" >&2
  exit 2
fi

if [ -z "$FULLNAME" ]; then
  case "$RELEASE" in
    *k8s-stack-manager*) FULLNAME="$RELEASE" ;;
    *) FULLNAME="$RELEASE-k8s-stack-manager" ;;
  esac
fi

command -v kubectl >/dev/null 2>&1 || { echo "kubectl not found in PATH" >&2; exit 2; }

k() { kubectl -n "$NAMESPACE" "$@"; }

BACKEND="$FULLNAME-backend"

# The chart gives the CronJob these labels and names it <base>-db-backup, where <base> is the
# full name or a shortened form of it. The Jobs of this script are named <base>-db-restore-<time>.
CRONJOB_SELECTOR="app.kubernetes.io/instance=$RELEASE,app.kubernetes.io/component=db-backup"
CRONJOB_NAMES="$(k get cronjob -l "$CRONJOB_SELECTOR" -o 'jsonpath={range .items[*]}{.metadata.name}{"\n"}{end}' 2>/dev/null)" || {
  echo "Could not look up the backup CronJob (kubectl failed):" >&2
  k get cronjob -l "$CRONJOB_SELECTOR" 2>&1 >/dev/null | sed -e 's/^/  /' >&2 || true
  exit 1
}
CRONJOB_NAMES="$(printf '%s\n' "$CRONJOB_NAMES" | grep -v '^$' || true)"
if [ "$(printf '%s' "$CRONJOB_NAMES" | grep -c '')" -gt 1 ]; then
  echo "More than one backup CronJob matches release $RELEASE in namespace $NAMESPACE:" >&2
  printf '%s\n' "$CRONJOB_NAMES" | sed -e 's/^/  /' >&2
  echo "Remove the extra one, or use a release name that matches one CronJob only." >&2
  exit 2
fi
CRONJOB="$CRONJOB_NAMES"
if [ -z "$CRONJOB" ]; then
  echo "No backup CronJob found for release $RELEASE in namespace $NAMESPACE. Set backup.enabled=true first (helm upgrade) and retry." >&2
  exit 1
fi
case "$CRONJOB" in
  *-db-backup) BASE="${CRONJOB%-db-backup}" ;;
  *)
    echo "CronJob $CRONJOB does not end in -db-backup; it is not a CronJob of this chart." >&2
    exit 1
    ;;
esac

SCALED=0
REPLICAS=""
SAVED=""
KIND=""
CRON_SUSPENDED=0
ORIG_SUSPEND=""
# CRON_WAIT_SECONDS (a test override) fixes the wait for a running backup Job; else it is the
# deadline of the CronJob's Jobs plus the grace.
CRON_WAIT_SECONDS="${CRON_WAIT_SECONDS:-}"

# Both return 1 when kubectl fails, and keep their state then, so that the command to undo
# the step can still be printed.
scale_back() {
  if [ "$SCALED" = 1 ]; then
    echo "Scaling $KIND/$BACKEND back to $SAVED replicas"
    k scale "$KIND/$BACKEND" --replicas="$SAVED" >/dev/null || return 1
    SCALED=0
  fi
}

# Put the CronJob back as it was, when this script suspended it.
resume_cron() {
  if [ "$CRON_SUSPENDED" = 1 ]; then
    if [ "$ORIG_SUSPEND" != true ]; then
      echo "Resuming CronJob $CRONJOB"
      k patch "cronjob/$CRONJOB" -p '{"spec":{"suspend":false}}' >/dev/null || return 1
    fi
    CRON_SUSPENDED=0
  fi
}

print_resume_line() {
  echo "  kubectl -n $NAMESPACE patch cronjob $CRONJOB -p '{\"spec\":{\"suspend\":false}}'" >&2
}

# Stop before the restore Job exists: put the backend and the CronJob back (best effort; a
# step that fails prints its command) and exit with the code.
abort_early() { # code message
  local code="$1"
  echo "$2" >&2
  if ! scale_back; then
    echo "Could not scale the backend back." >&2
    print_scale_back_command
  fi
  if ! resume_cron; then
    echo "Could not resume the backup CronJob. Resume it by hand:" >&2
    print_resume_line
  fi
  exit "$code"
}

print_scale_back_command() {
  echo "To scale the backend back:" >&2
  echo "  kubectl -n $NAMESPACE scale $KIND/$BACKEND --replicas=$SAVED" >&2
}

# After a restore that did not end well the CronJob stays suspended: a scheduled backup of a
# half-restored database could rotate out the good backups.
print_resume_command() {
  if [ "$CRON_SUSPENDED" = 1 ] && [ "$ORIG_SUSPEND" != true ]; then
    echo "The backup CronJob $CRONJOB stays suspended, so that no backup of a half-restored database replaces a good one. When the database is right again, resume it:" >&2
    print_resume_line
  fi
}

on_signal() {
  abort_early 130 "Interrupted before the restore Job started."
}

# The restore Job was submitted, or may have been: it can still run. Keep the backend at 0.
on_signal_after_start() {
  echo "Interrupted. The restore Job $JOB may still be running; the database may be partly restored." >&2
  echo "Check: kubectl -n $NAMESPACE get job/$JOB" >&2
  echo "The backend stays scaled to 0 (was $REPLICAS replicas)." >&2
  print_scale_back_command
  print_resume_command
  exit 130
}

# run_job <name prefix> <db-restore.sh arguments> [deadline seconds]: run db-restore.sh in a Job
# made from the backup CronJob and wait for it. Sets JOB, LIMIT, LIMIT_FROM_JOB (1 when the Job
# has a deadline), RESULT (ok, failed, timeout or unknown: the status could not be read) and JOB_LOG.
# A Job that cannot be created ends the script (after scaling the backend back).
run_job() {
  local prefix="$1" args="$2" new_deadline="${3:-}" manifest ok bad deadline status fails
  JOB="$BASE-$prefix-$(date -u +%Y%m%d%H%M%S)"

  # Replace the backup command with the restore command and never retry a restore: any backoffLimit
  # becomes 0, and a manifest without one is refused (the default would be 6 retries). With a new
  # deadline the activeDeadlineSeconds line is set (the keys are sorted, so it comes before backoffLimit).
  # The Job and its Pod get the component label db-list or db-restore instead of db-backup, so that
  # an alert on failed backup Jobs does not see them. The name label stays: the NetworkPolicy uses it.
  if ! manifest="$(k create job "$JOB" --from="cronjob/$CRONJOB" --dry-run=client -o yaml | awk -v args="$args" -v deadline="$new_deadline" -v component="$prefix" '
    /^[ ]*app\.kubernetes\.io\/component: db-backup$/ { sub(/db-backup$/, component) }
    /^[ ]*- \/scripts\/db-backup\.sh$/ {
      indent = $0; sub(/- .*/, "", indent)
      print indent "- /scripts/db-restore.sh"
      n = split(args, a, " ")
      # Kubernetes reads $$ in a container argument as $ and $(NAME) as a variable: write every
      # $ as $$, so that the Pod gets the file name the list check found.
      for (i = 1; i <= n; i++) { gsub(/\$/, "$$", a[i]); print indent "- " a[i] }
      found = 1; next
    }
    deadline != "" && /^[ ]*activeDeadlineSeconds: [0-9]+$/ { sub(/[0-9]+$/, deadline); seen = 1 }
    /^[ ]*backoffLimit: [0-9]+$/ {
      if (deadline != "" && !seen) {
        indent = $0; sub(/backoffLimit.*/, "", indent)
        print indent "activeDeadlineSeconds: " deadline
        seen = 1
      }
      sub(/[0-9]+$/, "0"); limited = 1
    }
    { print }
    END { if (!found || !limited) exit 3 }
  ')"; then
    abort_early 1 "Could not build the restore Job from cronjob/$CRONJOB."
  fi

  # The restore Job may start even if the answer of the API is lost, and an interrupt during
  # the submission must not scale the backend back under a running restore.
  if [ "$prefix" = db-restore ]; then trap on_signal_after_start INT TERM; fi
  if ! printf '%s\n' "$manifest" | k apply -f - >/dev/null; then
    if [ "$prefix" = db-restore ]; then
      local err get_rc=0
      err="$(k get "job/$JOB" 2>&1)" || get_rc=$?
      if [ "$get_rc" != 0 ] && printf '%s\n' "$err" | grep -q 'NotFound'; then
        trap - INT TERM
        abort_early 1 "Could not create Job $JOB."
      fi
      echo "Could not tell whether Job $JOB was created ($( [ "$get_rc" = 0 ] && echo 'it exists' || echo 'the check failed' )): the restore may still be running." >&2
      echo "Check: kubectl -n $NAMESPACE get job/$JOB" >&2
      echo "The backend stays scaled to 0 (was $REPLICAS replicas)." >&2
      print_scale_back_command
      print_resume_command
      exit 1
    fi
    echo "Could not create Job $JOB." >&2
    scale_back || true
    exit 1
  fi
  # From here the Job runs on its own. A restore keeps its after-start handler for an interrupt
  # (the backend stays at 0); a list Job has none.
  if [ "$prefix" != db-restore ]; then trap - INT TERM; fi
  echo "Started Job $JOB"

  LIMIT="$(printf '%s\n' "$manifest" | grep -E '^[ ]*activeDeadlineSeconds: [0-9]+$' | head -n 1 | sed -e 's/.*: //' || true)"
  LIMIT_FROM_JOB=1
  if [ -z "$LIMIT" ]; then LIMIT_FROM_JOB=0; LIMIT="$DEFAULT_JOB_SECONDS"; fi
  deadline=$(( $(date +%s) + LIMIT + TIMEOUT_GRACE_SECONDS ))
  RESULT=""
  fails=0
  while :; do
    # One call: <succeeded>,<failed>. A failed call says nothing about the Job.
    if status="$(k get "job/$JOB" -o 'jsonpath={.status.succeeded},{.status.failed}' 2>/dev/null)"; then
      fails=0
      ok="${status%%,*}"
      bad="${status#*,}"
      if [ -n "$ok" ] && [ "$ok" != 0 ]; then RESULT=ok; break; fi
      if [ -n "$bad" ] && [ "$bad" != 0 ]; then RESULT=failed; break; fi
    else
      fails=$((fails + 1))
      if [ "$fails" -ge 3 ]; then RESULT=unknown; break; fi
    fi
    if [ "$(date +%s)" -ge "$deadline" ]; then RESULT=timeout; break; fi
    sleep "$POLL_SECONDS"
  done
  JOB_LOG="$(k logs "job/$JOB" 2>&1 || true)"
}

# Suspend the backup CronJob, so that no scheduled backup runs during the restore, and wait for
# a backup Job that is already running. Nothing stays changed when it does not finish.
suspend_cron() {
  local deadline active wait_seconds jobs_out err
  # The error text of a failed Jobs lookup goes to a file, so that the message shows the error of
  # that call and no second call is made. The EXIT trap removes it.
  ERRFILE="$(mktemp "${TMPDIR:-/tmp}/k8s-db-restore.XXXXXX")" || {
    echo "Could not make a temporary file. Nothing was changed." >&2
    exit 1
  }
  ORIG_SUSPEND="$(k get "cronjob/$CRONJOB" -o 'jsonpath={.spec.suspend}' 2>/dev/null)" || {
    echo "Could not read cronjob/$CRONJOB. Nothing was changed." >&2
    exit 1
  }
  wait_seconds="$CRON_WAIT_SECONDS"
  if [ -z "$wait_seconds" ]; then
    wait_seconds="$(k get "cronjob/$CRONJOB" -o 'jsonpath={.spec.jobTemplate.spec.activeDeadlineSeconds}' 2>/dev/null || true)"
    if printf '%s' "$wait_seconds" | grep -Eq '^[0-9]+$'; then
      wait_seconds=$((wait_seconds + TIMEOUT_GRACE_SECONDS))
    else
      wait_seconds=$((DEFAULT_JOB_SECONDS + TIMEOUT_GRACE_SECONDS))
    fi
  fi
  echo "Suspending CronJob $CRONJOB"
  # Set before the patch: a patch whose reply is lost may have been applied.
  CRON_SUSPENDED=1
  if ! k patch "cronjob/$CRONJOB" -p '{"spec":{"suspend":true}}' >/dev/null; then
    abort_early 1 "Could not suspend cronjob/$CRONJOB (it may be suspended now). Nothing else was changed."
  fi
  deadline=$(( $(date +%s) + wait_seconds ))
  while :; do
    # One line per Job: <owner names>|<types of its conditions that are True>,. A Job is
    # finished only with a True Complete or Failed condition: with backoffLimit 1 a Job whose
    # first Pod failed has no active Pod while its retry is pending, and it can still start one.
    # A failed lookup must not read as "no Job is running".
    jobs_out="$(k get jobs -o 'jsonpath={range .items[*]}{.metadata.ownerReferences[*].name}|{range .status.conditions[?(@.status=="True")]}{.type},{end}{"\n"}{end}' 2>"$ERRFILE")" || {
      err="$(tr '\n' ' ' < "$ERRFILE")"
      abort_early 1 "Could not check for a running backup Job (kubectl failed: $err). Nothing was changed."
    }
    active="$(printf '%s\n' "$jobs_out" | awk -F'|' -v c="$CRONJOB" '{
          m = split($1, o, " ")
          owned = 0
          for (i = 1; i <= m; i++) if (o[i] == c) owned = 1
          if (owned && $2 !~ /(^|,)(Complete|Failed),/) n++
        } END { print n + 0 }')"
    [ "${active:-0}" = 0 ] && return 0
    if [ "$(date +%s)" -ge "$deadline" ]; then
      abort_early 2 "A backup Job of $CRONJOB is still running after ${wait_seconds}s. Wait for it to finish and retry. Nothing was changed."
    fi
    echo "Waiting for a running backup Job of $CRONJOB"
    sleep "$POLL_SECONDS"
  done
}

if [ "$LIST" = 1 ]; then
  run_job db-list "--list"
  [ -z "$JOB_LOG" ] || printf '%s\n' "$JOB_LOG"
  [ "$RESULT" = ok ] && exit 0
  echo "Listing failed ($RESULT). Nothing was changed." >&2
  exit 1
fi

# The backend stays up until the file is known to be on the volume.
run_job db-list "--list"
if [ "$RESULT" != ok ]; then
  [ -z "$JOB_LOG" ] || printf '%s\n' "$JOB_LOG" >&2
  echo "Could not list the backup volume ($RESULT). Nothing was changed." >&2
  exit 1
fi
if ! printf '%s\n' "$JOB_LOG" | awk -v f="$BACKUP" '$2 == f { found = 1 } END { exit !found }'; then
  echo "$BACKUP is not on the backup volume; run --list to see the files" >&2
  exit 2
fi

if [ "$LIST" = 0 ]; then
  if REPLICAS="$(k get "deployment/$BACKEND" -o 'jsonpath={.spec.replicas}' 2>/dev/null)"; then
    KIND="deployment"
  elif REPLICAS="$(k get "rollout.argoproj.io/$BACKEND" -o 'jsonpath={.spec.replicas}' 2>/dev/null)"; then
    KIND="rollout.argoproj.io"
  else
    echo "Neither deployment/$BACKEND nor rollout.argoproj.io/$BACKEND found." >&2
    exit 1
  fi
  REPLICAS="${REPLICAS:-1}"
  if [ -n "$REPLICAS_FLAG" ]; then
    SAVED="$REPLICAS_FLAG"
  elif [ "$REPLICAS" = 0 ]; then
    echo "backend $BACKEND has 0 replicas (an earlier restore may have failed); pass --replicas N to set the count to restore" >&2
    exit 2
  else
    SAVED="$REPLICAS"
  fi
  # The list Job came from the same CronJob, so its deadline is the one the restore Job gets without --deadline.
  if [ -n "$DEADLINE_FLAG" ]; then
    echo "Restore Job deadline: ${DEADLINE_FLAG}s (--deadline)."
  elif [ "$LIMIT_FROM_JOB" = 1 ]; then
    echo "Restore Job deadline: ${LIMIT}s (from the backup CronJob; a large database can need more: pass --deadline <seconds>)."
  else
    echo "The backup CronJob sets no deadline; the restore waits ${LIMIT}s at most (pass --deadline <seconds> to set the Job's deadline)."
  fi
  if [ "$YES" = 0 ]; then
    echo "This replaces the database with $BACKUP. The backend is stopped during the restore."
    printf 'Type the file name to confirm: '
    read -r answer || answer=""
    [ "$answer" = "$BACKUP" ] || { echo "Confirmation does not match. Nothing changed." >&2; exit 2; }
  fi
  trap on_signal INT TERM
  suspend_cron
  echo "Scaling $KIND/$BACKEND from $REPLICAS to 0"
  SCALED=1
  if ! k scale "$KIND/$BACKEND" --replicas=0 >/dev/null; then
    abort_early 1 "Could not scale $KIND/$BACKEND to 0 (it may be scaled down now). Nothing else was changed."
  fi
  if ! k wait --for=delete pod -l "app.kubernetes.io/name=$BACKEND" --timeout=300s >/dev/null 2>&1; then
    # Go on only when the lookup worked and found no pod: a failed lookup says nothing.
    pods="$(k get pods -l "app.kubernetes.io/name=$BACKEND" -o name 2>/dev/null)" \
      || abort_early 1 "Could not check whether the backend pods stopped (the wait and the pod lookup failed)."
    if [ -n "$pods" ]; then
      abort_early 1 "Backend pods did not stop within 300s."
    fi
  fi
fi

run_job db-restore "/backups/$BACKUP" "$DEADLINE_FLAG"
trap - INT TERM
[ -z "$JOB_LOG" ] || printf '%s\n' "$JOB_LOG"
result="$RESULT"
limit="$LIMIT"

if [ "$result" = timeout ] || [ "$result" = unknown ]; then
  if [ "$result" = timeout ]; then
    echo "Restore Job $JOB may still be running (no result after $((limit + TIMEOUT_GRACE_SECONDS)) s)." >&2
  else
    echo "Restore Job $JOB may still be running (result unknown: kubectl failed 3 times in a row)." >&2
  fi
  echo "Check: kubectl -n $NAMESPACE get job/$JOB" >&2
  echo "Wait for it to finish before you retry, so two restores do not run together. The database may be partly restored." >&2
  echo "The backend stays scaled to 0. To scale it back:" >&2
  echo "  kubectl -n $NAMESPACE scale $KIND/$BACKEND --replicas=$SAVED" >&2
  print_resume_command
  exit 1
fi

if [ "$result" != ok ]; then
  # db-restore.sh exits 2 (bad file or usage) and 3 (other connections) before it changes anything.
  # A lookup that fails or prints nothing is tried again; with no code the safe path below keeps the backend at 0.
  code=""
  for try in 1 2 3; do
    code="$(k get pods -l "job-name=$JOB" -o 'jsonpath={.items[0].status.containerStatuses[0].state.terminated.exitCode}' 2>/dev/null || true)"
    [ -z "$code" ] || break
    [ "$try" = 3 ] || sleep "$POLL_SECONDS"
  done
  case "$code" in
    2 | 3)
      if [ "$code" = 2 ]; then
        reason="the file is not a usable backup, or the usage was wrong."
      else
        reason="other connections use the database."
      fi
      echo "Nothing was changed (db-restore.sh exit $code): $reason" >&2
      SCALED=1
      scale_back || true
      resume_cron || true
      exit 1
      ;;
  esac
  echo "Restore Job $JOB did not succeed ($result). The database may be partly restored." >&2
  echo "The backend stays scaled to 0 (was $REPLICAS replicas). Fix the cause and run the restore again with --replicas $SAVED, or scale back with:" >&2
  echo "  kubectl -n $NAMESPACE scale $KIND/$BACKEND --replicas=$SAVED" >&2
  print_resume_command
  exit 1
fi

SCALED=1
FINISH_RC=0
if ! scale_back; then
  echo "WARNING: could not scale the backend back." >&2
  print_scale_back_command
  FINISH_RC=1
fi
if ! resume_cron; then
  echo "WARNING: could not resume the backup CronJob $CRONJOB. Resume it by hand:" >&2
  print_resume_line
  FINISH_RC=1
fi
cat <<MSG

Restore finished. Next steps:
  1. Rotate JWT_SECRET (backend.secrets) and run helm upgrade. Access tokens from before the restore stay valid until then (ACCESS_TOKEN_EXPIRATION, 15 minutes by default).
  2. Review users and API keys: they now match the backup, not the current state.
  Users must sign in again (refresh tokens are revoked). Logouts made after the backup time are undone until their access tokens expire.
MSG
exit "$FINISH_RC"
