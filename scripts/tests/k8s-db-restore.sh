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
# Stub kubectl. Controlled by STUB_DIR, STUB_NO_CRONJOB, STUB_CRONJOB (name), STUB_SUSPEND (spec.suspend),
# STUB_ACTIVE_JOBS (a Job of the CronJob exists; STUB_JOB_CONDITIONS lists its True conditions, e.g. Failed,), STUB_JOB_RESULT (restore Job), STUB_LIST_FILE, STUB_EXIT_CODE,
# STUB_CRON_ERR (the CronJob lookup fails), STUB_CRON_SECOND (a second CronJob matches), STUB_CRON_DEADLINE (CronJob deadline),
# STUB_JOBS_FAIL (the Jobs lookup fails), STUB_WAIT_FAIL and STUB_PODS_FAIL (the backend pod wait and lookup fail),
# STUB_SCALE0_FAIL, STUB_PATCH_TRUE_FAIL, STUB_PATCH_FALSE_FAIL (the suspend or resume patch fails), STUB_APPLY_FAIL (the apply of the restore Job fails), STUB_JOB_ABSENT (get job reports NotFound), STUB_GET_JOB_FAIL.
echo "$*" >> "$STUB_DIR/calls.log"
args="$*"
case "$args" in
  *"get cronjob -l "*)
    [ -z "${STUB_CRON_ERR:-}" ] || { echo "Unable to connect to the server: dial tcp: i/o timeout" >&2; exit 1; }
    [ -n "${STUB_NO_CRONJOB:-}" ] && exit 0
    echo "${STUB_CRONJOB:-rel-k8s-stack-manager-db-backup}"
    [ -z "${STUB_CRON_SECOND:-}" ] || echo "$STUB_CRON_SECOND" ;;
  *"get cronjob/"*"activeDeadlineSeconds"*) echo "${STUB_CRON_DEADLINE:-}" ;;
  *"patch cronjob"*'suspend":true'*) [ -z "${STUB_PATCH_TRUE_FAIL:-}" ] || { echo "error: the server timed out" >&2; exit 1; } ;;
  *"patch cronjob"*'suspend":false'*) [ -z "${STUB_PATCH_FALSE_FAIL:-}" ] || { echo "error: the server timed out" >&2; exit 1; } ;;
  *"--replicas=0"*) [ -z "${STUB_SCALE0_FAIL:-}" ] || { echo "error: the server timed out" >&2; exit 1; } ;;
  *"get cronjob/"*"suspend"*) echo "${STUB_SUSPEND:-}" ;;
  *"get jobs"*)
    [ -z "${STUB_JOBS_FAIL:-}" ] || { echo "Unable to connect to the server: jobs lookup" >&2; exit 1; }
    # One line per Job: <owner names>|<types of the conditions that are True>,
    [ -n "${STUB_ACTIVE_JOBS:-}" ] && echo "${STUB_CRONJOB:-rel-k8s-stack-manager-db-backup}|${STUB_JOB_CONDITIONS:-}"
    echo "|"
    echo "other-cronjob-db-backup|" ;;
  *"get deployment/"*"jsonpath"*) echo "${STUB_REPLICAS:-3}" ;;
  *"get pods -l job-name="*) echo "${STUB_EXIT_CODE:-}" ;;
  *"get pods -l app.kubernetes.io/name="*)
    [ -z "${STUB_PODS_FAIL:-}" ] || { echo "Unable to connect to the server: pods lookup" >&2; exit 1; } ;;
  *"wait --for=delete"*) [ -z "${STUB_WAIT_FAIL:-}" ] || { echo "error: timed out waiting" >&2; exit 1; } ;;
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
  "-n "*" apply -f -"*)
    cat > "$STUB_DIR/applied.yaml"
    if [ -n "${STUB_APPLY_FAIL:-}" ] && ! grep -q -- '- --list' "$STUB_DIR/applied.yaml"; then
      echo "error: the server was unreachable" >&2; exit 1
    fi ;;
  *"get job/"*"db-list"*"succeeded"*) echo 1 ;;
  *"get job/"*"succeeded"*) [ "${STUB_JOB_RESULT:-succeeded}" = succeeded ] && echo 1 || true ;;
  *"get job/"*"failed"*) [ "${STUB_JOB_RESULT:-succeeded}" = failed ] && echo 1 || true ;;
  *"logs job/"*"db-list"*) echo "1234 ${STUB_LIST_FILE:-app-scheduled-20261205T020000Z.sql.gz}" ;;
  *"logs job/"*) echo "stub job logs" ;;
  *"get job/"*)
    [ -z "${STUB_GET_JOB_FAIL:-}" ] || { echo "Unable to connect to the server" >&2; exit 1; }
    [ -z "${STUB_JOB_ABSENT:-}" ] || { echo 'Error from server (NotFound): jobs.batch "x" not found' >&2; exit 1; } ;;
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
unset STUB_JOB_CONDITIONS STUB_JOBS_FAIL STUB_WAIT_FAIL STUB_PODS_FAIL STUB_CRON_ERR STUB_CRON_SECOND STUB_CRON_DEADLINE STUB_SCALE0_FAIL STUB_PATCH_TRUE_FAIL STUB_PATCH_FALSE_FAIL STUB_CRONJOB STUB_SUSPEND STUB_ACTIVE_JOBS STUB_APPLY_FAIL STUB_JOB_ABSENT STUB_GET_JOB_FAIL STUB_NO_CRONJOB STUB_JOB_RESULT STUB_REPLICAS STUB_DEADLINE STUB_LIST_FILE STUB_EXIT_CODE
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
order="$(grep -n -e 'replicas=0' -e 'wait --for=delete' -e 'apply -f -' -e 'replicas=3' -e 'suspend":true' -e 'suspend":false' "$STUB_DIR/calls.log" | sed -e 's/^[0-9]*://' | awk '
  /suspend":true/ {printf "suspend "} /suspend":false/ {printf "resume "} /replicas=0/ {printf "scale0 "} /wait --for=delete/ {printf "wait "} /apply -f -/ {printf "apply "} /replicas=3/ {printf "scale3 "}')"
[ "$order" = "apply suspend scale0 wait apply scale3 resume " ] || fail restore-job "order was: $order"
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

# names-by-label: the CronJob is found by labels and the Job names come from its name, not the fullname
STUB_CRONJOB=hashed-name-abcdef12-db-backup run_case names-by-label --backup "$F" --yes
[ "$rc" = 0 ] || fail names-by-label "exit $rc: $out"
grep -q 'get cronjob -l app.kubernetes.io/instance=rel,app.kubernetes.io/component=db-backup' "$STUB_DIR/calls.log" || fail names-by-label "no label selector"
grep -q 'create job hashed-name-abcdef12-db-list-[0-9]\{14\} --from=cronjob/hashed-name-abcdef12-db-backup' "$STUB_DIR/calls.log" || fail names-by-label "list Job name"
grep -q 'create job hashed-name-abcdef12-db-restore-[0-9]\{14\} --from=cronjob/hashed-name-abcdef12-db-backup' "$STUB_DIR/calls.log" || fail names-by-label "restore Job name"
grep -q 'scale deployment/rel-k8s-stack-manager-backend --replicas=0' "$STUB_DIR/calls.log" || fail names-by-label "backend keeps the fullname"
# a 32-character base keeps the Job names within 63 characters
base=aaaaaaaaaaaaaaaaaaaaaaa-1234abcd
[ "${#base}" = 32 ] || fail names-by-label "fixture base must have 32 characters"
STUB_CRONJOB=$base-db-backup run_case names-long --backup "$F" --yes
job="$(grep -o "create job $base-db-restore-[0-9]*" "$STUB_DIR/calls.log" | sed -e 's/create job //')"
[ -n "$job" ] && [ "${#job}" -le 63 ] || fail names-by-label "restore Job name [$job] too long"
job="$(grep -o "create job $base-db-list-[0-9]*" "$STUB_DIR/calls.log" | sed -e 's/create job //')"
[ -n "$job" ] && [ "${#job}" -le 63 ] || fail names-by-label "list Job name [$job] too long"
echo "PASS names-by-label"

# apply-fails-job-exists: the answer of the API may be lost; the backend stays at 0
STUB_APPLY_FAIL=1 run_case apply-fails-job-exists --backup "$F" --yes
[ "$rc" != 0 ] || fail apply-fails-job-exists "exit 0"
! grep -q 'replicas=3' "$STUB_DIR/calls.log" || fail apply-fails-job-exists "scaled back up"
echo "$out" | grep -q 'may still be running' || fail apply-fails-job-exists "message missing"
echo "$out" | grep -qF 'get job/rel-k8s-stack-manager-db-restore-' || fail apply-fails-job-exists "Job name missing"
echo "$out" | grep -q -- '--replicas=3' || fail apply-fails-job-exists "scale-back hint missing"
! grep -q 'suspend":false' "$STUB_DIR/calls.log" || fail apply-fails-job-exists "CronJob resumed"
echo "$out" | grep -qF "patch cronjob rel-k8s-stack-manager-db-backup -p '{\"spec\":{\"suspend\":false}}'" || fail apply-fails-job-exists "resume hint missing"
echo "PASS apply-fails-job-exists"

# apply-fails-get-fails: the check itself fails; same
STUB_APPLY_FAIL=1 STUB_GET_JOB_FAIL=1 run_case apply-fails-get-fails --backup "$F" --yes
[ "$rc" != 0 ] || fail apply-fails-get-fails "exit 0"
! grep -q 'replicas=3' "$STUB_DIR/calls.log" || fail apply-fails-get-fails "scaled back up"
echo "$out" | grep -q 'may still be running' || fail apply-fails-get-fails "message missing"
echo "PASS apply-fails-get-fails"

# apply-fails-job-absent: the Job does not exist; the backend and the CronJob come back
STUB_APPLY_FAIL=1 STUB_JOB_ABSENT=1 run_case apply-fails-job-absent --backup "$F" --yes
[ "$rc" != 0 ] || fail apply-fails-job-absent "exit 0"
grep -q 'replicas=3' "$STUB_DIR/calls.log" || fail apply-fails-job-absent "not scaled back"
grep -q 'suspend":false' "$STUB_DIR/calls.log" || fail apply-fails-job-absent "CronJob not resumed"
echo "$out" | grep -q 'Could not create Job' || fail apply-fails-job-absent "message missing"
echo "PASS apply-fails-job-absent"

# cron-already-suspended: the original value comes back, so no resume patch
STUB_SUSPEND=true run_case cron-already-suspended --backup "$F" --yes
[ "$rc" = 0 ] || fail cron-already-suspended "exit $rc: $out"
! grep -q 'suspend":false' "$STUB_DIR/calls.log" || fail cron-already-suspended "resumed a CronJob that was suspended"
echo "PASS cron-already-suspended"

# cron-failure: after a real failure the CronJob stays suspended, with the command to resume it
STUB_JOB_RESULT=failed STUB_EXIT_CODE=1 run_case cron-failure --backup "$F" --yes
grep -q 'suspend":true' "$STUB_DIR/calls.log" || fail cron-failure "CronJob not suspended"
! grep -q 'suspend":false' "$STUB_DIR/calls.log" || fail cron-failure "CronJob resumed"
echo "$out" | grep -qF "kubectl -n ns patch cronjob rel-k8s-stack-manager-db-backup -p '{\"spec\":{\"suspend\":false}}'" || fail cron-failure "resume hint missing"
echo "PASS cron-failure"

# cron-timeout: same for a timeout
STUB_JOB_RESULT=none STUB_DEADLINE=1 TIMEOUT_GRACE_SECONDS=0 POLL_SECONDS=1 run_case cron-timeout --backup "$F" --yes
! grep -q 'suspend":false' "$STUB_DIR/calls.log" || fail cron-timeout "CronJob resumed"
echo "$out" | grep -qF 'patch cronjob rel-k8s-stack-manager-db-backup' || fail cron-timeout "resume hint missing"
echo "PASS cron-timeout"

# cron-exit-3: nothing changed, so the CronJob comes back
STUB_JOB_RESULT=failed STUB_EXIT_CODE=3 run_case cron-exit-3 --backup "$F" --yes
grep -q 'suspend":false' "$STUB_DIR/calls.log" || fail cron-exit-3 "CronJob not resumed"
echo "PASS cron-exit-3"

# cron-pending-retry: an owned Job with no active Pod and no terminal condition (a retry is
# pending); it counts as running, so nothing is changed
STUB_ACTIVE_JOBS=1 CRON_WAIT_SECONDS=1 POLL_SECONDS=1 run_case cron-pending-retry --backup "$F" --yes
[ "$rc" = 2 ] || fail cron-pending-retry "exit $rc, want 2"
echo "$out" | grep -q 'still running' || fail cron-pending-retry "message missing"
! grep -q 'scale' "$STUB_DIR/calls.log" || fail cron-pending-retry "scale was called"
[ "$(grep -c 'suspend":true' "$STUB_DIR/calls.log")" = 1 ] || fail cron-pending-retry "CronJob not suspended once"
[ "$(grep -c 'suspend":false' "$STUB_DIR/calls.log")" = 1 ] || fail cron-pending-retry "CronJob not resumed"
echo "PASS cron-pending-retry"

# cron-failure-target: FailureTarget comes before Failed; until Failed is set the Job still counts as running
STUB_ACTIVE_JOBS=1 STUB_JOB_CONDITIONS="FailureTarget," CRON_WAIT_SECONDS=1 POLL_SECONDS=1 run_case cron-failure-target --backup "$F" --yes
[ "$rc" = 2 ] || fail cron-failure-target "exit $rc, want 2"
! grep -q 'scale' "$STUB_DIR/calls.log" || fail cron-failure-target "scale was called"
echo "PASS cron-failure-target"

# cron-job-failed / cron-job-complete: a finished Job does not block the restore. A real cluster
# prints SuccessCriteriaMet before Complete.
for cond in Failed Complete SuccessCriteriaMet,Complete; do
  name="cron-job-$(printf '%s' "$cond" | tr ',' '-')"
  STUB_ACTIVE_JOBS=1 STUB_JOB_CONDITIONS="$cond," CRON_WAIT_SECONDS=1 POLL_SECONDS=1 run_case "$name" --backup "$F" --yes
  [ "$rc" = 0 ] || fail "$name" "exit $rc: $out"
  grep -q 'replicas=0' "$STUB_DIR/calls.log" || fail "$name" "the restore did not go on"
  echo "PASS $name"
done

# signal-after-start: SIGTERM while the restore Job runs keeps the backend at 0 and prints the guidance
export STUB_DIR="$WORK/signal-after-start"
mkdir -p "$STUB_DIR"
: > "$STUB_DIR/calls.log"
STUB_JOB_RESULT=none PATH="$WORK/bin:$PATH" POLL_SECONDS=1 "$SCRIPT" -n ns -r rel --backup "$F" --yes > "$STUB_DIR/out.log" 2>&1 < /dev/null &
pid=$!
n=0
until grep -q 'get job/rel-k8s-stack-manager-db-restore-.*succeeded' "$STUB_DIR/calls.log" 2> /dev/null; do
  n=$((n + 1)); [ "$n" -lt 100 ] || { kill "$pid" 2> /dev/null || true; fail signal-after-start "the restore Job never started"; }
  sleep 0.1
done
kill -TERM "$pid"
rc=0; wait "$pid" || rc=$?
[ "$rc" = 130 ] || fail signal-after-start "exit $rc, want 130"
! grep -q 'replicas=3' "$STUB_DIR/calls.log" || fail signal-after-start "scaled back up"
! grep -q 'suspend":false' "$STUB_DIR/calls.log" || fail signal-after-start "CronJob resumed"
grep -q 'may still be running' "$STUB_DIR/out.log" || fail signal-after-start "message missing"
grep -q -- '--replicas=3' "$STUB_DIR/out.log" || fail signal-after-start "scale-back hint missing"
grep -q 'patch cronjob' "$STUB_DIR/out.log" || fail signal-after-start "resume hint missing"
echo "PASS signal-after-start"

# scale0-fails: the scale to 0 fails; the CronJob is resumed and the script says why
STUB_SCALE0_FAIL=1 run_case scale0-fails --backup "$F" --yes
[ "$rc" = 1 ] || fail scale0-fails "exit $rc, want 1"
echo "$out" | grep -q 'Could not scale' || fail scale0-fails "message missing"
grep -q 'suspend":false' "$STUB_DIR/calls.log" || fail scale0-fails "CronJob not resumed"
[ "$(grep -c 'create job .*db-restore' "$STUB_DIR/calls.log")" = 0 ] || fail scale0-fails "restore Job was made"
echo "PASS scale0-fails"

# suspend-fails: the reply of the suspend patch is lost; the CronJob is resumed best effort
STUB_PATCH_TRUE_FAIL=1 run_case suspend-fails --backup "$F" --yes
[ "$rc" = 1 ] || fail suspend-fails "exit $rc, want 1"
echo "$out" | grep -q 'Could not suspend' || fail suspend-fails "message missing"
grep -q 'suspend":false' "$STUB_DIR/calls.log" || fail suspend-fails "CronJob not resumed"
! grep -q 'scale' "$STUB_DIR/calls.log" || fail suspend-fails "scale was called"
echo "PASS suspend-fails"

# resume-fails-early: the resume fails too; the command is printed
STUB_SCALE0_FAIL=1 STUB_PATCH_FALSE_FAIL=1 run_case resume-fails-early --backup "$F" --yes
[ "$rc" = 1 ] || fail resume-fails-early "exit $rc, want 1"
echo "$out" | grep -qF "patch cronjob rel-k8s-stack-manager-db-backup -p '{\"spec\":{\"suspend\":false}}'" || fail resume-fails-early "resume command missing"
echo "PASS resume-fails-early"

# resume-fails-success: the restore worked but the CronJob cannot be resumed: a warning, after the finish text
STUB_PATCH_FALSE_FAIL=1 run_case resume-fails-success --backup "$F" --yes
echo "$out" | grep -q 'Restore finished' || fail resume-fails-success "finish text missing"
echo "$out" | grep -q 'WARNING' || fail resume-fails-success "warning missing"
echo "$out" | grep -qF "patch cronjob rel-k8s-stack-manager-db-backup -p '{\"spec\":{\"suspend\":false}}'" || fail resume-fails-success "resume command missing"
echo "PASS resume-fails-success"

# cron-two: two CronJobs match; refuse and list them
STUB_CRON_SECOND=other-db-backup run_case cron-two --backup "$F" --yes
[ "$rc" = 2 ] || fail cron-two "exit $rc, want 2"
echo "$out" | grep -q 'rel-k8s-stack-manager-db-backup' || fail cron-two "first name missing"
echo "$out" | grep -q 'other-db-backup' || fail cron-two "second name missing"
! grep -q 'create job' "$STUB_DIR/calls.log" || fail cron-two "a Job was made"
echo "PASS cron-two"

# cron-lookup-error: a kubectl error is shown, not "No backup CronJob found"
STUB_CRON_ERR=1 run_case cron-lookup-error --backup "$F" --yes
[ "$rc" != 0 ] || fail cron-lookup-error "exit 0"
echo "$out" | grep -q 'i/o timeout' || fail cron-lookup-error "kubectl error missing"
! echo "$out" | grep -q 'No backup CronJob found' || fail cron-lookup-error "said not found"
echo "PASS cron-lookup-error"

# cron-wait-from-cronjob: the wait is the deadline of the CronJob plus the grace, not a fixed time
STUB_ACTIVE_JOBS=1 STUB_CRON_DEADLINE=2 TIMEOUT_GRACE_SECONDS=0 POLL_SECONDS=1 run_case cron-wait-from-cronjob --backup "$F" --yes
[ "$rc" = 2 ] || fail cron-wait-from-cronjob "exit $rc, want 2"
echo "$out" | grep -q 'still running after 2s' || fail cron-wait-from-cronjob "wait was not 2s: $out"
echo "PASS cron-wait-from-cronjob"

# jobs-lookup-fails: the Jobs lookup fails; the CronJob is resumed, the backend untouched
STUB_JOBS_FAIL=1 run_case jobs-lookup-fails --backup "$F" --yes
[ "$rc" = 1 ] || fail jobs-lookup-fails "exit $rc, want 1"
echo "$out" | grep -q 'jobs lookup' || fail jobs-lookup-fails "kubectl error missing"
grep -q 'suspend":false' "$STUB_DIR/calls.log" || fail jobs-lookup-fails "CronJob not resumed"
! grep -q 'scale' "$STUB_DIR/calls.log" || fail jobs-lookup-fails "scale was called"
[ "$(grep -c 'create job .*db-restore' "$STUB_DIR/calls.log")" = 0 ] || fail jobs-lookup-fails "restore Job was made"
echo "PASS jobs-lookup-fails"

# pods-lookup-fails: the wait and the pod lookup both fail; no restore Job, backend and CronJob come back
STUB_WAIT_FAIL=1 STUB_PODS_FAIL=1 run_case pods-lookup-fails --backup "$F" --yes
[ "$rc" = 1 ] || fail pods-lookup-fails "exit $rc, want 1"
echo "$out" | grep -q 'Could not check' || fail pods-lookup-fails "message missing"
grep -q 'replicas=3' "$STUB_DIR/calls.log" || fail pods-lookup-fails "not scaled back"
grep -q 'suspend":false' "$STUB_DIR/calls.log" || fail pods-lookup-fails "CronJob not resumed"
[ "$(grep -c 'create job .*db-restore' "$STUB_DIR/calls.log")" = 0 ] || fail pods-lookup-fails "restore Job was made"
echo "PASS pods-lookup-fails"
