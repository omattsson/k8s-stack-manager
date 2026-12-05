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
# Stub kubectl. Controlled by STUB_DIR, STUB_NO_CRONJOB, STUB_JOB_RESULT.
echo "$*" >> "$STUB_DIR/calls.log"
args="$*"
case "$args" in
  *"get cronjob"*|*"get cronjob/"*)
    [ -n "${STUB_NO_CRONJOB:-}" ] && { echo "Error from server (NotFound)" >&2; exit 1; }
    echo "cronjob.batch/x" ;;
  *"get deployment/"*"jsonpath"*) echo "${STUB_REPLICAS:-3}" ;;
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
  *"get job/"*"succeeded"*) [ "${STUB_JOB_RESULT:-succeeded}" = succeeded ] && echo 1 || true ;;
  *"get job/"*"failed"*) [ "${STUB_JOB_RESULT:-succeeded}" = failed ] && echo 1 || true ;;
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
unset STUB_NO_CRONJOB STUB_JOB_RESULT STUB_REPLICAS STUB_DEADLINE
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
[ "$order" = "scale0 wait apply scale3 " ] || fail restore-job "order was: $order"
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
! grep -q -e scale -e apply "$STUB_DIR/calls.log" || fail replicas-zero "scale or apply was called"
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
