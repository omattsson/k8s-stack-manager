#!/usr/bin/env bash
# List or restore database backups of a k8s-stack-manager release.
#
# Usage: k8s-db-restore.sh -n <namespace> -r <release> [--fullname <name>] (--list | --backup <file name> [--replicas <N>]) [--yes]
#
# Runs db-restore.sh in a Job made from the backup CronJob. A restore first checks that
# the file is on the backup volume (a list Job), then scales
# the backend to 0 and back to the saved replica count after success.
# Needs only bash, kubectl, sed, awk, grep and date.
set -euo pipefail

POLL_SECONDS="${POLL_SECONDS:-5}"
DEFAULT_JOB_SECONDS=3600
TIMEOUT_GRACE_SECONDS="${TIMEOUT_GRACE_SECONDS:-60}"

usage() {
  echo "Usage: $0 -n <namespace> -r <release> [--fullname <name>] (--list | --backup <file name> [--replicas <N>]) [--yes]" >&2
  exit 2
}

NAMESPACE="" RELEASE="" FULLNAME="" BACKUP="" LIST=0 YES=0 REPLICAS_FLAG=""
while [ $# -gt 0 ]; do
  case "$1" in
    -n) [ $# -ge 2 ] || usage; NAMESPACE="$2"; shift 2 ;;
    -r) [ $# -ge 2 ] || usage; RELEASE="$2"; shift 2 ;;
    --fullname) [ $# -ge 2 ] || usage; FULLNAME="$2"; shift 2 ;;
    --backup) [ $# -ge 2 ] || usage; BACKUP="$2"; shift 2 ;;
    --replicas) [ $# -ge 2 ] || usage; REPLICAS_FLAG="$2"; shift 2 ;;
    --list) LIST=1; shift ;;
    --yes) YES=1; shift ;;
    *) usage ;;
  esac
done

[ -n "$NAMESPACE" ] && [ -n "$RELEASE" ] || usage
if [ "$LIST" = 1 ] && [ -n "$BACKUP" ]; then usage; fi
if [ "$LIST" = 0 ] && [ -z "$BACKUP" ]; then usage; fi

if [ -n "$REPLICAS_FLAG" ] && ! printf '%s' "$REPLICAS_FLAG" | grep -Eq '^[1-9][0-9]*$'; then
  echo "Invalid --replicas value: it must be a positive integer" >&2
  exit 2
fi

if [ -n "$BACKUP" ] && ! printf '%s' "$BACKUP" | grep -Eq '^[A-Za-z0-9._-]+\.sql\.gz$'; then
  echo "Invalid backup file name: it must match ^[A-Za-z0-9._-]+\\.sql\\.gz\$ (allowed characters: A-Za-z0-9._-)" >&2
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

CRONJOB="$FULLNAME-db-backup"
BACKEND="$FULLNAME-backend"

if ! k get "cronjob/$CRONJOB" >/dev/null 2>&1; then
  echo "CronJob $CRONJOB not found in namespace $NAMESPACE. Set backup.enabled=true first (helm upgrade) and retry." >&2
  exit 1
fi

SCALED=0
REPLICAS=""
SAVED=""
KIND=""

scale_back() {
  if [ "$SCALED" = 1 ]; then
    echo "Scaling $KIND/$BACKEND back to $SAVED replicas"
    k scale "$KIND/$BACKEND" --replicas="$SAVED" >/dev/null
    SCALED=0
  fi
}

on_signal() {
  echo "Interrupted before the restore Job started." >&2
  scale_back || true
  exit 130
}

# run_job <name prefix> <db-restore.sh arguments>: run db-restore.sh in a Job made from the
# backup CronJob and wait for it. Sets JOB, LIMIT, RESULT (ok, failed or timeout) and JOB_LOG.
# A Job that cannot be created ends the script (after scaling the backend back).
run_job() {
  local prefix="$1" args="$2" manifest ok bad deadline
  JOB="$FULLNAME-$prefix-$(date -u +%Y%m%d%H%M%S)"

  # Replace the backup command with the restore command and never retry a restore.
  if ! manifest="$(k create job "$JOB" --from="cronjob/$CRONJOB" --dry-run=client -o yaml | awk -v args="$args" '
    /^[ ]*- \/scripts\/db-backup\.sh$/ {
      indent = $0; sub(/- .*/, "", indent)
      print indent "- /scripts/db-restore.sh"
      n = split(args, a, " ")
      for (i = 1; i <= n; i++) print indent "- " a[i]
      found = 1; next
    }
    /^[ ]*backoffLimit: 1$/ { sub(/1$/, "0") }
    { print }
    END { if (!found) exit 3 }
  ')"; then
    echo "Could not build the restore Job from cronjob/$CRONJOB." >&2
    scale_back || true
    exit 1
  fi

  if ! printf '%s\n' "$manifest" | k apply -f - >/dev/null; then
    echo "Could not create Job $JOB." >&2
    scale_back || true
    exit 1
  fi
  # From here the Job runs on its own; an interrupt must not scale the backend back.
  trap - INT TERM
  echo "Started Job $JOB"

  LIMIT="$(printf '%s\n' "$manifest" | grep -E '^[ ]*activeDeadlineSeconds: [0-9]+$' | head -n 1 | sed -e 's/.*: //' || true)"
  LIMIT="${LIMIT:-$DEFAULT_JOB_SECONDS}"
  deadline=$(( $(date +%s) + LIMIT + TIMEOUT_GRACE_SECONDS ))
  RESULT=""
  while :; do
    ok="$(k get "job/$JOB" -o 'jsonpath={.status.succeeded}' 2>/dev/null || true)"
    bad="$(k get "job/$JOB" -o 'jsonpath={.status.failed}' 2>/dev/null || true)"
    if [ -n "$ok" ] && [ "$ok" != 0 ]; then RESULT=ok; break; fi
    if [ -n "$bad" ] && [ "$bad" != 0 ]; then RESULT=failed; break; fi
    if [ "$(date +%s)" -ge "$deadline" ]; then RESULT=timeout; break; fi
    sleep "$POLL_SECONDS"
  done
  JOB_LOG="$(k logs "job/$JOB" 2>&1 || true)"
}

if [ "$LIST" = 1 ]; then
  run_job db-list "--list"
  [ -z "$JOB_LOG" ] || printf '%s\n' "$JOB_LOG"
  [ "$RESULT" = ok ] && exit 0
  echo "Listing failed ($RESULT)." >&2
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
  if [ "$YES" = 0 ]; then
    echo "This replaces the database with $BACKUP. The backend is stopped during the restore."
    printf 'Type the file name to confirm: '
    read -r answer || answer=""
    [ "$answer" = "$BACKUP" ] || { echo "Confirmation does not match. Nothing changed." >&2; exit 2; }
  fi
  trap on_signal INT TERM
  echo "Scaling $KIND/$BACKEND from $REPLICAS to 0"
  SCALED=1
  k scale "$KIND/$BACKEND" --replicas=0 >/dev/null
  if ! k wait --for=delete pod -l "app.kubernetes.io/name=$BACKEND" --timeout=300s >/dev/null 2>&1; then
    if [ -n "$(k get pods -l "app.kubernetes.io/name=$BACKEND" -o name 2>/dev/null)" ]; then
      echo "Backend pods did not stop within 300s." >&2
      scale_back || true
      exit 1
    fi
  fi
fi

run_job db-restore "/backups/$BACKUP"
trap - INT TERM
[ -z "$JOB_LOG" ] || printf '%s\n' "$JOB_LOG"
result="$RESULT"
limit="$LIMIT"

if [ "$result" = timeout ]; then
  echo "Restore Job $JOB may still be running (no result after $((limit + TIMEOUT_GRACE_SECONDS)) s)." >&2
  echo "Check: kubectl -n $NAMESPACE get job/$JOB" >&2
  echo "Wait for it to finish before you retry, so two restores do not run together. The database may be partly restored." >&2
  echo "The backend stays scaled to 0. To scale it back:" >&2
  echo "  kubectl -n $NAMESPACE scale $KIND/$BACKEND --replicas=$SAVED" >&2
  exit 1
fi

if [ "$result" != ok ]; then
  # db-restore.sh exits 2 (bad file or usage) and 3 (other connections) before it changes anything.
  code="$(k get pods -l "job-name=$JOB" -o 'jsonpath={.items[0].status.containerStatuses[0].state.terminated.exitCode}' 2>/dev/null || true)"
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
      exit 1
      ;;
  esac
  echo "Restore Job $JOB did not succeed ($result). The database may be partly restored." >&2
  echo "The backend stays scaled to 0 (was $REPLICAS replicas). Fix the cause and run the restore again with --replicas $SAVED, or scale back with:" >&2
  echo "  kubectl -n $NAMESPACE scale $KIND/$BACKEND --replicas=$SAVED" >&2
  exit 1
fi

SCALED=1
scale_back
cat <<MSG

Restore finished. Next steps:
  1. Rotate JWT_SECRET (backend.secrets) and run helm upgrade. Access tokens from before the restore stay valid until then (ACCESS_TOKEN_EXPIRATION, 15 minutes by default).
  2. Review users and API keys: they now match the backup, not the current state.
  Users must sign in again (refresh tokens are revoked). Logouts made after the backup time are undone until their access tokens expire.
MSG
