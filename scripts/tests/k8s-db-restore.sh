#!/usr/bin/env bash
# Tests scripts/k8s-db-restore.sh with a stub kubectl. No cluster is used.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="$ROOT/scripts/k8s-db-restore.sh"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/k8s-db-restore-test.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

mkdir -p "$WORK/bin"
cat > "$WORK/bin/kubectl" <<'STUB'
#!/usr/bin/env bash
# Stub kubectl. Controlled by STUB_DIR, STUB_NO_CRONJOB, STUB_JOB_RESULT (restore Job), STUB_LIST_FILE, STUB_EXIT_CODE.
echo "$*" >> "$STUB_DIR/calls.log"
args="$*"
case "$args" in
  *"get cronjob"*|*"get cronjob/"*)
    [ -n "${STUB_NO_CRONJOB:-}" ] && { echo "Error from server (NotFound)" >&2; exit 1; }
    echo "cronjob.batch/x" ;;
  *"get deployment/"*"jsonpath"*) echo "${STUB_REPLICAS:-3}" ;;
  *"get pods -l job-name="*) echo "${STUB_EXIT_CODE:-}" ;;
  *"get pods"*) : ;;
  *"create job"*"--dry-run=client"*)
    cat <<'YAML' | sed -e "s/^DEADLINE_LINE\$/  activeDeadlineSeconds: ${STUB_DEADLINE:-3600}/"
apiVersion: batch/v1
kind: Job
metadata:
  annotations:
    cronjob.kubernetes.io/instantiate: manual
  name: x
spec:
  backoffLimit: 1
DEADLINE_LINE
  template:
    spec:
      containers:
      - command:
        - bash
        - /scripts/db-backup.sh
        image: mysql:8.4.13
        name: db-backup
      restartPolicy: Never
YAML
    ;;
  "-n "*" apply -f -"*) cat > "$STUB_DIR/applied.yaml" ;;
  *"get job/"*"db-list"*"succeeded"*) echo 1 ;;
  *"get job/"*"succeeded"*) [ "${STUB_JOB_RESULT:-succeeded}" = succeeded ] && echo 1 || true ;;
  *"get job/"*"failed"*) [ "${STUB_JOB_RESULT:-succeeded}" = failed ] && echo 1 || true ;;
  *"logs job/"*"db-list"*) echo "1234 ${STUB_LIST_FILE:-app-scheduled-20261205T020000Z.sql.gz}" ;;
  *"logs job/"*) echo "stub job logs" ;;
  *) : ;;
esac
exit 0
STUB
chmod +x "$WORK/bin/kubectl"

fail() { echo "FAIL $1: $2" >&2; exit 1; }

# run_case <name> [args...]: runs the script with the stub, sets $rc and $out
run_case() {
  local name="$1"; shift
  export STUB_DIR="$WORK/$name"
  mkdir -p "$STUB_DIR"
  : > "$STUB_DIR/calls.log"
  rc=0
  out="$(PATH="$WORK/bin:$PATH" POLL_SECONDS="${POLL_SECONDS:-0}" "$SCRIPT" -n ns -r rel "$@" 2>&1 </dev/null)" || rc=$?
}

# bad-name
unset STUB_NO_CRONJOB STUB_JOB_RESULT STUB_REPLICAS STUB_DEADLINE STUB_LIST_FILE STUB_EXIT_CODE
run_case bad-name --backup '../etc/passwd'
[ "$rc" = 2 ] || fail bad-name "exit $rc, want 2"
echo "$out" | grep -q 'A-Za-z0-9._-' || fail bad-name "message lacks allowed characters"
[ ! -s "$STUB_DIR/calls.log" ] || fail bad-name "kubectl was called"
echo "PASS bad-name"

# no-cronjob
STUB_NO_CRONJOB=1 run_case no-cronjob --backup app-scheduled-20261205T020000Z.sql.gz --yes
[ "$rc" != 0 ] || fail no-cronjob "exit 0"
echo "$out" | grep -q 'Set backup.enabled=true first' || fail no-cronjob "message missing"
echo "PASS no-cronjob"

# list-job
run_case list-job --list
[ "$rc" = 0 ] || fail list-job "exit $rc: $out"
grep -q '^        - /scripts/db-restore.sh$' "$STUB_DIR/applied.yaml" || fail list-job "restore line missing"
grep -A1 '^        - /scripts/db-restore.sh$' "$STUB_DIR/applied.yaml" | grep -q '^        - --list$' || fail list-job "--list line missing"
! grep -q 'db-backup.sh' "$STUB_DIR/applied.yaml" || fail list-job "db-backup.sh remains"
! grep -q 'scale' "$STUB_DIR/calls.log" || fail list-job "list scaled the backend"
echo "PASS list-job"

# restore-job
F=app-scheduled-20261205T020000Z.sql.gz
run_case restore-job --backup "$F" --yes
[ "$rc" = 0 ] || fail restore-job "exit $rc: $out"
grep -A1 '^        - /scripts/db-restore.sh$' "$STUB_DIR/applied.yaml" | grep -q "^        - /backups/$F\$" || fail restore-job "file arg missing"
grep -q 'backoffLimit: 0' "$STUB_DIR/applied.yaml" || fail restore-job "backoffLimit not 0"
! grep -q 'backoffLimit: 1' "$STUB_DIR/applied.yaml" || fail restore-job "backoffLimit 1 remains"
order="$(grep -n -e 'replicas=0' -e 'wait --for=delete' -e 'apply -f -' -e 'replicas=3' "$STUB_DIR/calls.log" | sed -e 's/^[0-9]*://' | awk '
  /replicas=0/ {printf "scale0 "} /wait --for=delete/ {printf "wait "} /apply -f -/ {printf "apply "} /replicas=3/ {printf "scale3 "}')"
[ "$order" = "apply scale0 wait apply scale3 " ] || fail restore-job "order was: $order"
echo "PASS restore-job"

# restore-fails
STUB_JOB_RESULT=failed run_case restore-fails --backup "$F" --yes
[ "$rc" != 0 ] || fail restore-fails "exit 0"
! grep -q 'replicas=3' "$STUB_DIR/calls.log" || fail restore-fails "scaled back up"
echo "$out" | grep -q 'partly restored' || fail restore-fails "message missing"
echo "PASS restore-fails"

# replicas-zero
STUB_REPLICAS=0 run_case replicas-zero --backup "$F" --yes
[ "$rc" = 2 ] || fail replicas-zero "exit $rc, want 2"
echo "$out" | grep -q 'has 0 replicas (an earlier restore may have failed); pass --replicas N' || fail replicas-zero "message missing"
! grep -q 'scale' "$STUB_DIR/calls.log" || fail replicas-zero "scale was called"
echo "PASS replicas-zero"

# replicas-flag
STUB_REPLICAS=0 run_case replicas-flag --backup "$F" --yes --replicas 2
[ "$rc" = 0 ] || fail replicas-flag "exit $rc: $out"
grep -q 'replicas=2' "$STUB_DIR/calls.log" || fail replicas-flag "no scale to 2"
echo "PASS replicas-flag"

# bad-replicas
run_case bad-replicas --backup "$F" --yes --replicas 0
[ "$rc" = 2 ] || fail bad-replicas "exit $rc, want 2"
[ ! -s "$STUB_DIR/calls.log" ] || fail bad-replicas "kubectl was called"
echo "PASS bad-replicas"

# restore-timeout
STUB_JOB_RESULT=none STUB_DEADLINE=1 TIMEOUT_GRACE_SECONDS=0 POLL_SECONDS=1 run_case restore-timeout --backup "$F" --yes
[ "$rc" != 0 ] || fail restore-timeout "exit 0"
echo "$out" | grep -q "may still be running" || fail restore-timeout "message missing"
echo "$out" | grep -q -- '--replicas=3' || fail restore-timeout "scale-back hint missing"
! grep -q 'replicas=3' "$STUB_DIR/calls.log" || fail restore-timeout "scaled back up"
echo "PASS restore-timeout"

# file-missing: the file is not on the volume; the backend is never scaled
STUB_LIST_FILE=other-scheduled-20260101T000000Z.sql.gz run_case file-missing --backup "$F" --yes
[ "$rc" = 2 ] || fail file-missing "exit $rc, want 2"
echo "$out" | grep -qF "$F is not on the backup volume; run --list to see the files" || fail file-missing "message missing"
! grep -q 'scale' "$STUB_DIR/calls.log" || fail file-missing "scale was called"
grep -q -- '- --list' "$STUB_DIR/applied.yaml" || fail file-missing "no list Job"
echo "PASS file-missing"

# restore-exit-3: db-restore.sh changed nothing; the backend comes back
STUB_JOB_RESULT=failed STUB_EXIT_CODE=3 run_case restore-exit-3 --backup "$F" --yes
[ "$rc" != 0 ] || fail restore-exit-3 "exit 0"
grep -q 'replicas=3' "$STUB_DIR/calls.log" || fail restore-exit-3 "not scaled back"
echo "$out" | grep -qF 'Nothing was changed (db-restore.sh exit 3)' || fail restore-exit-3 "message missing"
echo "$out" | grep -q 'other connections' || fail restore-exit-3 "reason missing"
! echo "$out" | grep -q 'partly restored' || fail restore-exit-3 "says partly restored"
echo "PASS restore-exit-3"

# restore-exit-2
STUB_JOB_RESULT=failed STUB_EXIT_CODE=2 run_case restore-exit-2 --backup "$F" --yes
[ "$rc" != 0 ] || fail restore-exit-2 "exit 0"
grep -q 'replicas=3' "$STUB_DIR/calls.log" || fail restore-exit-2 "not scaled back"
echo "$out" | grep -qF 'Nothing was changed (db-restore.sh exit 2)' || fail restore-exit-2 "message missing"
echo "PASS restore-exit-2"

# restore-exit-1: the database may be partly restored; the backend stays at 0
STUB_JOB_RESULT=failed STUB_EXIT_CODE=1 run_case restore-exit-1 --backup "$F" --yes
[ "$rc" != 0 ] || fail restore-exit-1 "exit 0"
! grep -q 'replicas=3' "$STUB_DIR/calls.log" || fail restore-exit-1 "scaled back up"
echo "$out" | grep -q 'partly restored' || fail restore-exit-1 "message missing"
echo "PASS restore-exit-1"
