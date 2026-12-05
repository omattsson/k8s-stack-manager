#!/usr/bin/env bash
# List or restore database backups of a k8s-stack-manager release.
#
# Usage: k8s-db-restore.sh -n <namespace> -r <release> [--fullname <name>] (--list | --backup <file name> [--replicas <N>]) [--yes]
#
# Runs db-restore.sh in a Job made from the backup CronJob. A restore scales
# the backend to 0 first and back to the saved replica count after success.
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

JOB="$FULLNAME-db-restore-$(date -u +%Y%m%d%H%M%S)"
if [ "$LIST" = 1 ]; then
  ARGS="--list"
else
  ARGS="/backups/$BACKUP"
fi

# Replace the backup command with the restore command and never retry a restore.
if ! MANIFEST="$(k create job "$JOB" --from="cronjob/$CRONJOB" --dry-run=client -o yaml | awk -v args="$ARGS" '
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

if ! printf '%s\n' "$MANIFEST" | k apply -f - >/dev/null; then
  echo "Could not create Job $JOB." >&2
  scale_back || true
  exit 1
fi
trap - INT TERM
echo "Started Job $JOB"

limit="$(printf '%s\n' "$MANIFEST" | grep -E '^[ ]*activeDeadlineSeconds: [0-9]+$' | head -n 1 | sed -e 's/.*: //' || true)"
limit="${limit:-$DEFAULT_JOB_SECONDS}"
deadline=$(( $(date +%s) + limit + TIMEOUT_GRACE_SECONDS ))
result=""
while :; do
  ok="$(k get "job/$JOB" -o 'jsonpath={.status.succeeded}' 2>/dev/null || true)"
  bad="$(k get "job/$JOB" -o 'jsonpath={.status.failed}' 2>/dev/null || true)"
  if [ -n "$ok" ] && [ "$ok" != 0 ]; then result=ok; break; fi
  if [ -n "$bad" ] && [ "$bad" != 0 ]; then result=failed; break; fi
  if [ "$(date +%s)" -ge "$deadline" ]; then result=timeout; break; fi
  sleep "$POLL_SECONDS"
done

k logs "job/$JOB" || true

if [ "$LIST" = 1 ]; then
  [ "$result" = ok ] && exit 0
  echo "Listing failed ($result)." >&2
  exit 1
fi

if [ "$result" = timeout ]; then
  echo "Restore Job $JOB may still be running (no result after $((limit + TIMEOUT_GRACE_SECONDS)) s)." >&2
  echo "Check: kubectl -n $NAMESPACE get job/$JOB" >&2
  echo "Wait for it to finish before you retry, so two restores do not run together. The database may be partly restored." >&2
  echo "The backend stays scaled to 0. To scale it back:" >&2
  echo "  kubectl -n $NAMESPACE scale $KIND/$BACKEND --replicas=$SAVED" >&2
  exit 1
fi

if [ "$result" != ok ]; then
  echo "Restore Job $JOB did not succeed ($result). The database may be partly restored." >&2
  echo "The backend stays scaled to 0 (was $REPLICAS replicas). Fix the cause and run the restore again with --replicas $SAVED, or scale back with:" >&2
  echo "  kubectl -n $NAMESPACE scale $KIND/$BACKEND --replicas=$SAVED" >&2
  exit 1
fi

SCALED=1
scale_back
cat <<MSG

Restore finished. Next steps:
  1. Rotate JWT_SECRET (backend.secrets) and run helm upgrade. Access tokens from before the restore stay valid until then.
  2. Review users and API keys: they now match the backup, not the current state.
  Users must sign in again (refresh tokens are revoked).
MSG
