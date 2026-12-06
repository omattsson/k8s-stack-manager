#!/usr/bin/env bash
# Tests for helm/k8s-stack-manager/files/db-backup.sh (retention and failure handling).
# Run: docker run --rm -v "$PWD/helm/k8s-stack-manager/files:/scripts:ro" \
#   -v "$PWD/scripts/tests:/tests:ro" --entrypoint bash mysql:8.4.13 /tests/db-backup-retention.sh
set -euo pipefail

SCRIPT="${DB_BACKUP_SCRIPT:-/scripts/db-backup.sh}"
export DB_NAME=app
DB_SCRIPTS_SOURCED=1 source "$SCRIPT"

fail() { echo "FAIL $*" >&2; exit 1; }

new_dir() { mktemp -d; }

touch_scheduled() { # dir date(YYYY-MM-DD)
  touch "$1/app-scheduled-${2//-/}T020000Z.sql.gz"
}

scheduled_dates() { # dir -> sorted YYYYMMDD list
  local f
  for f in "$1"/app-scheduled-*.sql.gz; do
    [ -e "$f" ] || continue
    f=${f##*/app-scheduled-}
    echo "${f%%T*}"
  done | sort | tr '\n' ' '
}

assert_eq() { [ "$1" = "$2" ] || fail "$3: expected [$2] got [$1]"; }

test_retention_daily_weekly() {
  local dir d i
  dir=$(new_dir)
  for ((i = 0; i < 40; i++)); do
    d=$(date -u -d "2026-10-27 + $i days" +%F)
    touch_scheduled "$dir" "$d"
  done
  for ((i = 1; i <= 7; i++)); do
    touch "$dir/app-pre-upgrade-202611$(printf %02d "$i")T120000Z.sql.gz"
  done
  touch "$dir/notes.txt" "$dir/other-scheduled-20261001T020000Z.sql.gz"
  prune_backups "$dir" > /dev/null
  assert_eq "$(scheduled_dates "$dir")" \
    "20261115 20261122 20261129 20261130 20261201 20261202 20261203 20261204 20261205 " "scheduled left"
  local pre
  pre=$(cd "$dir" && ls app-pre-upgrade-* | tr '\n' ' ')
  assert_eq "$pre" "app-pre-upgrade-20261103T120000Z.sql.gz app-pre-upgrade-20261104T120000Z.sql.gz app-pre-upgrade-20261105T120000Z.sql.gz app-pre-upgrade-20261106T120000Z.sql.gz app-pre-upgrade-20261107T120000Z.sql.gz " "pre-upgrade left"
  [ -e "$dir/notes.txt" ] || fail "notes.txt removed"
  [ -e "$dir/other-scheduled-20261001T020000Z.sql.gz" ] || fail "other- file removed"
  rm -rf "$dir"
}

test_retention_idempotent() {
  local dir out i
  dir=$(new_dir)
  for ((i = 0; i < 40; i++)); do
    touch_scheduled "$dir" "$(date -u -d "2026-10-27 + $i days" +%F)"
  done
  prune_backups "$dir" > /dev/null
  out=$(prune_backups "$dir")
  assert_eq "$out" "" "second prune output"
  rm -rf "$dir"
}

test_retention_few_files() {
  local dir out
  dir=$(new_dir)
  touch_scheduled "$dir" 2026-12-01
  touch_scheduled "$dir" 2026-12-02
  touch_scheduled "$dir" 2026-12-03
  out=$(prune_backups "$dir")
  assert_eq "$out" "" "prune output"
  assert_eq "$(scheduled_dates "$dir")" "20261201 20261202 20261203 " "files left"
  rm -rf "$dir"
}

test_retention_year_boundary() {
  local dir d
  dir=$(new_dir)
  for d in 2026-12-27 2026-12-31 2027-01-03 2027-01-04 2027-01-06; do
    touch_scheduled "$dir" "$d"
  done
  KEEP_DAILY=1 KEEP_WEEKLY=3 prune_backups "$dir" > /dev/null
  assert_eq "$(scheduled_dates "$dir")" "20261227 20270103 20270106 " "files left"
  rm -rf "$dir"
}

test_failed_dump_keeps_old_backups() {
  local dir rc=0
  dir=$(new_dir)
  touch_scheduled "$dir" 2026-12-01
  (
    export DB_HOST=127.0.0.1 DB_PORT=1 DB_USER=u DB_PASSWORD=p DB_NAME=app BACKUP_DIR="$dir"
    main
  ) > /dev/null 2>&1 || rc=$?
  assert_eq "$rc" "1" "exit code"
  [ -e "$dir/app-scheduled-20261201T020000Z.sql.gz" ] || fail "existing backup removed"
  assert_eq "$(ls "$dir" | grep -c '\.partial$' || true)" "0" "partial files"
  assert_eq "$(ls "$dir" | grep -c '\.sql\.gz$' || true)" "1" "sql.gz files"
  rm -rf "$dir"
}

test_missing_env() {
  local rc=0
  (
    unset DB_NAME
    export DB_HOST=h DB_USER=u DB_PASSWORD=p BACKUP_DIR="$(new_dir)"
    main
  ) > /dev/null 2>&1 || rc=$?
  assert_eq "$rc" "2" "exit code"
}

test_sigterm_removes_partial() {
  local dir bin i
  dir=$(new_dir)
  bin=$(new_dir)
  printf '#!/usr/bin/env bash\necho x\nexec sleep 30\n' > "$bin/mysqldump"
  chmod +x "$bin/mysqldump"
  (
    export PATH="$bin:$PATH" DB_HOST=h DB_USER=u DB_PASSWORD=p DB_NAME=app BACKUP_DIR="$dir"
    main
  ) > /dev/null 2>&1 &
  local pid=$!
  for ((i = 0; i < 50; i++)); do
    ls "$dir"/*.partial > /dev/null 2>&1 && break
    sleep 0.1
  done
  ls "$dir"/*.partial > /dev/null 2>&1 || fail "no .partial appeared"
  kill -TERM "$pid"
  wait "$pid" || true
  assert_eq "$(ls "$dir" | grep -c '\.partial$' || true)" "0" "partial files after SIGTERM"
  rm -rf "$dir" "$bin"
}

run_main_rc() { # env assignments as args; prints exit code
  local dir=$1 rc=0
  shift
  (
    export DB_HOST=127.0.0.1 DB_PORT=1 DB_USER=u DB_PASSWORD=p DB_NAME=app BACKUP_DIR="$dir"
    export "$@"
    main
  ) > /dev/null 2>&1 || rc=$?
  echo "$rc"
}

test_invalid_keep_daily_keeps_files() {
  local dir
  dir=$(new_dir)
  touch_scheduled "$dir" 2026-12-01
  assert_eq "$(run_main_rc "$dir" KEEP_DAILY=7d)" "2" "exit code for KEEP_DAILY=7d"
  assert_eq "$(scheduled_dates "$dir")" "20261201 " "files left"
  rm -rf "$dir"
}

test_keep_daily_zero_rejected() {
  local dir
  dir=$(new_dir)
  assert_eq "$(run_main_rc "$dir" KEEP_DAILY=0)" "2" "exit code for KEEP_DAILY=0"
  assert_eq "$(run_main_rc "$dir" DB_PORT=abc)" "2" "exit code for DB_PORT=abc"
  rm -rf "$dir"
}

test_dump_keeps_caller_traps() {
  local dir before after rc=0
  dir=$(new_dir)
  trap 'true # caller exit' EXIT
  trap 'true # caller term' TERM
  before=$(trap -p EXIT TERM)
  DB_HOST=127.0.0.1 DB_PORT=1 DB_USER=u DB_PASSWORD=p dump_database "$dir/x.sql.gz" > /dev/null 2>&1 || rc=$?
  after=$(trap -p EXIT TERM)
  trap - EXIT TERM
  assert_eq "$rc" "1" "dump_database exit code"
  assert_eq "$after" "$before" "caller traps"
  rm -rf "$dir"
}

for t in test_retention_daily_weekly test_retention_idempotent test_retention_few_files \
  test_retention_year_boundary test_failed_dump_keeps_old_backups test_missing_env test_sigterm_removes_partial \
  test_invalid_keep_daily_keeps_files test_keep_daily_zero_rejected test_dump_keeps_caller_traps; do
  "$t"
  echo "PASS $t"
done
