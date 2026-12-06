#!/usr/bin/env bash
# Tests for helm/k8s-stack-manager/files/db-backup.sh (retention and failure handling).
# Run: docker run --rm -v "$PWD/helm/k8s-stack-manager/files:/scripts:ro" \
#   -v "$PWD/scripts/tests:/tests:ro" --entrypoint bash mysql:8.4.13 /tests/db-backup-retention.sh
set -euo pipefail

SCRIPT="${DB_BACKUP_SCRIPT:-/scripts/db-backup.sh}"
export DB_NAME=app
RESTORE_SCRIPT="${DB_RESTORE_SCRIPT:-/scripts/db-restore.sh}"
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
  local dir tmp rc=0
  dir=$(new_dir)
  tmp=$(new_dir)
  touch_scheduled "$dir" 2026-12-01
  (
    export TMPDIR="$tmp" DB_HOST=127.0.0.1 DB_PORT=1 DB_USER=u DB_PASSWORD=p DB_NAME=app BACKUP_DIR="$dir"
    main
  ) > /dev/null 2>&1 || rc=$?
  assert_eq "$rc" "1" "exit code"
  assert_eq "$(ls -A "$tmp" | wc -l)" "0" "files left in TMPDIR after a failed dump"
  rm -rf "$tmp"
  [ -e "$dir/app-scheduled-20261201T020000Z.sql.gz" ] || fail "existing backup removed"
  assert_eq "$(ls "$dir" | grep -c '\.partial$' || true)" "0" "partial files"
  assert_eq "$(ls "$dir" | grep -c '\.sql\.gz$' || true)" "1" "sql.gz files"
  rm -rf "$dir"
}

test_missing_env() {
  local rc=0 dir
  dir=$(new_dir)
  (
    unset DB_HOST
    export DB_USER=u DB_PASSWORD=p DB_NAME=app BACKUP_DIR="$dir"
    main
  ) > /dev/null 2>&1 || rc=$?
  assert_eq "$rc" "2" "exit code"
  rm -rf "$dir"
}

test_sigterm_removes_partial() {
  local dir bin tmp i
  dir=$(new_dir)
  bin=$(new_dir)
  tmp=$(new_dir)
  printf '#!/usr/bin/env bash\necho x\nexec sleep 30\n' > "$bin/mysqldump"
  chmod +x "$bin/mysqldump"
  (
    export TMPDIR="$tmp" PATH="$bin:$PATH" DB_HOST=h DB_USER=u DB_PASSWORD=p DB_NAME=app BACKUP_DIR="$dir"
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
  assert_eq "$(ls -A "$tmp" | wc -l)" "0" "files left in TMPDIR after SIGTERM"
  rm -rf "$dir" "$bin" "$tmp"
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

test_keep_pre_upgrade_and_weekly_zero_rejected() {
  local dir
  dir=$(new_dir)
  assert_eq "$(run_main_rc "$dir" KEEP_PRE_UPGRADE=0)" "2" "exit code for KEEP_PRE_UPGRADE=0"
  assert_eq "$(run_main_rc "$dir" KEEP_WEEKLY=0)" "2" "exit code for KEEP_WEEKLY=0"
  rm -rf "$dir"
}

test_db_name_checked() {
  local dir bad
  dir=$(new_dir)
  for bad in 'a b' 'a;b' 'a`b' "a'b" 'a.b' -A; do
    assert_eq "$(run_main_rc "$dir" "DB_NAME=$bad")" "2" "exit code for DB_NAME=[$bad]"
  done
  rm -rf "$dir"
}

test_user_and_name_defaults() {
  local rc=0
  (
    unset DB_USER DB_NAME
    export DB_HOST=h DB_PASSWORD=p
    check_env
    [ "$DB_USER" = root ] && [ "$DB_NAME" = app ]
  ) || rc=$?
  assert_eq "$rc" "0" "defaults for unset DB_USER and DB_NAME"
  rc=0
  (
    export DB_HOST=h DB_PASSWORD=p DB_USER='' DB_NAME=''
    check_env
    [ "$DB_USER" = root ] && [ "$DB_NAME" = app ]
  ) || rc=$?
  assert_eq "$rc" "0" "defaults for empty DB_USER and DB_NAME"
  rc=0
  (
    unset DB_PASSWORD
    export DB_HOST=h
    check_env
  ) > /dev/null 2>&1 || rc=$?
  assert_eq "$rc" "2" "DB_PASSWORD stays required"
}

test_bad_timestamp_skipped() {
  local dir out rc=0 i
  dir=$(new_dir)
  for ((i = 1; i <= 9; i++)); do
    touch_scheduled "$dir" "2026-12-0$i"
  done
  touch "$dir/app-scheduled-20261399T020000Z.sql.gz" "$dir/app-scheduled-garbage.sql.gz"
  out=$(KEEP_DAILY=2 KEEP_WEEKLY=1 prune_backups "$dir" 2>&1) || rc=$?
  assert_eq "$rc" "0" "prune exit code"
  case "$out" in
    *"warning"*"app-scheduled-20261399T020000Z.sql.gz"*) ;;
    *) fail "no warning for the bad timestamp: $out" ;;
  esac
  [ -e "$dir/app-scheduled-20261399T020000Z.sql.gz" ] || fail "bad-timestamp file removed"
  [ -e "$dir/app-scheduled-garbage.sql.gz" ] || fail "garbage file removed"
  # The good files are still pruned: 2 daily kept, and the first of the oldest week.
  case "$(scheduled_dates "$dir")" in
    *20261208*20261209*) ;;
    *) fail "newest good files missing: $(scheduled_dates "$dir")" ;;
  esac
  [ ! -e "$dir/app-scheduled-20261203T020000Z.sql.gz" ] || fail "old good file kept"
  rm -rf "$dir"
}

test_stale_partials_removed() {
  local dir out
  dir=$(new_dir)
  touch -d '2 hours ago' "$dir/app-scheduled-20261201T020000Z.sql.gz.partial"
  touch -d '10 minutes ago' "$dir/app-scheduled-20261204T020000Z.sql.gz.partial"
  touch -d '2 hours ago' "$dir/notes.txt"
  out=$(remove_stale_partials "$dir")
  [ ! -e "$dir/app-scheduled-20261201T020000Z.sql.gz.partial" ] || fail "stale partial kept"
  [ -e "$dir/app-scheduled-20261204T020000Z.sql.gz.partial" ] || fail "fresh partial removed"
  [ -e "$dir/notes.txt" ] || fail "other file removed"
  case "$out" in
    *"app-scheduled-20261201T020000Z.sql.gz.partial"*) ;;
    *) fail "stale partial not reported: $out" ;;
  esac
  assert_eq "$(printf '%s\n' "$out" | grep -c fresh || true)" "0" "fresh partial reported"
  rm -rf "$dir"
}

# A dump may run, without writing, for as long as its Job deadline allows: a .partial
# counts as stale only after the deadline plus a margin, and never before 60 minutes.
test_stale_partials_follow_deadline() {
  local dir d
  dir=$(new_dir)
  touch -d '2 hours ago' "$dir/app-scheduled-20261201T020000Z.sql.gz.partial"
  touch -d '4 hours ago' "$dir/app-scheduled-20261202T020000Z.sql.gz.partial"
  (export BACKUP_DEADLINE_SECONDS=10800; remove_stale_partials "$dir") > /dev/null
  [ -e "$dir/app-scheduled-20261201T020000Z.sql.gz.partial" ] || fail "deadline 3h: a 2h old partial was removed"
  [ ! -e "$dir/app-scheduled-20261202T020000Z.sql.gz.partial" ] || fail "deadline 3h: a 4h old partial was kept"
  for d in 600 abc ""; do
    touch -d '30 minutes ago' "$dir/app-scheduled-20261203T020000Z.sql.gz.partial"
    touch -d '2 hours ago' "$dir/app-scheduled-20261204T020000Z.sql.gz.partial"
    (export BACKUP_DEADLINE_SECONDS="$d"; remove_stale_partials "$dir") > /dev/null 2>&1
    [ -e "$dir/app-scheduled-20261203T020000Z.sql.gz.partial" ] || fail "deadline [$d]: a 30 min old partial was removed"
    [ ! -e "$dir/app-scheduled-20261204T020000Z.sql.gz.partial" ] || fail "deadline [$d]: a 2h old partial was kept"
  done
  rm -rf "$dir"
}

# A stub mysqldump that records how it was called, to check the option file.
test_password_in_option_file() {
  local dir bin tmp rc=0 pw='p"w\#x'"'"' y'
  dir=$(new_dir)
  bin=$(new_dir)
  tmp=$(new_dir)
  cat > "$bin/mysqldump" << 'STUB'
#!/usr/bin/env bash
echo "first=$1" > "$STUB_LOG"
f=${1#--defaults-extra-file=}
echo "mode=$(stat -c %a "$f")" >> "$STUB_LOG"
echo "pwd_env=${MYSQL_PWD:-unset}" >> "$STUB_LOG"
cat "$f" >> "$STUB_LOG"
echo "args=$*" >> "$STUB_LOG"
echo 'SELECT 1;'
STUB
  chmod +x "$bin/mysqldump"
  (
    export PATH="$bin:$PATH" TMPDIR="$tmp" STUB_LOG="$tmp.log" DB_HOST=h DB_USER=u DB_PASSWORD="$pw" DB_NAME=app BACKUP_DIR="$dir"
    main
  ) > /dev/null 2>&1 || rc=$?
  assert_eq "$rc" "0" "backup exit code"
  case "$(sed -n 1p "$tmp.log")" in
    first=--defaults-extra-file=*) ;;
    *) fail "defaults file is not the first option: $(cat "$tmp.log")" ;;
  esac
  assert_eq "$(sed -n 2p "$tmp.log")" "mode=600" "option file mode"
  assert_eq "$(sed -n 3p "$tmp.log")" "pwd_env=unset" "MYSQL_PWD"
  assert_eq "$(sed -n 4p "$tmp.log")" "[client]" "option file header"
  assert_eq "$(sed -n 5p "$tmp.log")" 'password="p\"w\\#x'"'"' y"' "option file password line"
  case "$(sed -n 6p "$tmp.log")" in
    *'x y'*) fail "the password is in the arguments" ;;
  esac
  assert_eq "$(ls -A "$tmp" | wc -l)" "0" "files left in TMPDIR after backup"
  rm -rf "$dir" "$bin" "$tmp" "$tmp.log"
}

# The same checks for db-restore.sh (sourced in a subshell: it sets its own shell options).
# shellcheck disable=SC1090 # the script path is a variable
test_restore_env_checks() {
  local rc bad
  for bad in 'a b' 'a;b' 'a.b' -A; do
    rc=0
    (
      DB_SCRIPTS_SOURCED=1 source "$RESTORE_SCRIPT"
      export DB_HOST=h DB_USER=u DB_PASSWORD=p "DB_NAME=$bad"
      check_env
    ) > /dev/null 2>&1 || rc=$?
    assert_eq "$rc" "2" "restore: exit code for DB_NAME=[$bad]"
  done
  rc=0
  (
    DB_SCRIPTS_SOURCED=1 source "$RESTORE_SCRIPT"
    unset DB_USER DB_NAME
    export DB_HOST=h DB_PASSWORD=p
    check_env
    [ "$DB_USER" = root ] && [ "$DB_NAME" = app ]
  ) || rc=$?
  assert_eq "$rc" "0" "restore: defaults for unset DB_USER and DB_NAME"
  rc=0
  (
    DB_SCRIPTS_SOURCED=1 source "$RESTORE_SCRIPT"
    export DB_HOST=h DB_PASSWORD=p DB_USER='' DB_NAME=''
    check_env
    [ "$DB_USER" = root ] && [ "$DB_NAME" = app ]
  ) || rc=$?
  assert_eq "$rc" "0" "restore: defaults for empty DB_USER and DB_NAME"
  rc=0
  (
    DB_SCRIPTS_SOURCED=1 source "$RESTORE_SCRIPT"
    unset DB_PASSWORD
    export DB_HOST=h
    check_env
  ) > /dev/null 2>&1 || rc=$?
  assert_eq "$rc" "2" "restore: DB_PASSWORD stays required"
}

# main must remove stale .partial files, not only the function.
test_main_removes_stale_partials() {
  local dir bin out
  dir=$(new_dir)
  bin=$(new_dir)
  printf '#!/usr/bin/env bash\necho x\n' > "$bin/mysqldump"
  chmod +x "$bin/mysqldump"
  touch -d '2 hours ago' "$dir/app-scheduled-20261201T020000Z.sql.gz.partial"
  touch -d '10 minutes ago' "$dir/app-scheduled-20261204T020000Z.sql.gz.partial"
  out=$(
    export PATH="$bin:$PATH" DB_HOST=h DB_USER=u DB_PASSWORD=p DB_NAME=app BACKUP_DIR="$dir"
    main 2>&1
  )
  [ ! -e "$dir/app-scheduled-20261201T020000Z.sql.gz.partial" ] || fail "main kept the stale partial"
  [ -e "$dir/app-scheduled-20261204T020000Z.sql.gz.partial" ] || fail "main removed the fresh partial"
  case "$out" in
    *"removed stale app-scheduled-20261201T020000Z.sql.gz.partial"*) ;;
    *) fail "main did not name the removed partial: $out" ;;
  esac
  rm -rf "$dir" "$bin"
}

# A newline or CR in the password must not break the option file.
test_option_file_escapes_newline() {
  local tmp
  tmp=$(new_dir)
  (
    export TMPDIR="$tmp" DB_PASSWORD=$'a\nb\rc"d\\e'
    make_defaults_file
    assert_eq "$(wc -l < "$DUMP_DEFAULTS")" "2" "option file lines"
    assert_eq "$(sed -n 2p "$DUMP_DEFAULTS")" 'password="a\nb\rc\"d\\e"' "escaped password line"
  )
  rm -rf "$tmp"
}

# A failing mktemp stops the backup before mysqldump runs.
test_option_file_failure() {
  local dir bin rc=0 out
  dir=$(new_dir)
  bin=$(new_dir)
  printf '#!/usr/bin/env bash\ntouch "%s/ran"\necho x\n' "$bin" > "$bin/mysqldump"
  chmod +x "$bin/mysqldump"
  out=$(
    export PATH="$bin:$PATH" TMPDIR="$dir/missing" DB_HOST=h DB_USER=u DB_PASSWORD=p DB_NAME=app BACKUP_DIR="$dir"
    main 2>&1
  ) || rc=$?
  assert_eq "$rc" "1" "exit code"
  case "$out" in
    *"cannot write the option file"*) ;;
    *) fail "no message about the option file: $out" ;;
  esac
  [ ! -e "$bin/ran" ] || fail "mysqldump ran without an option file"
  rm -rf "$dir" "$bin"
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
  test_invalid_keep_daily_keeps_files test_keep_daily_zero_rejected test_dump_keeps_caller_traps \
  test_keep_pre_upgrade_and_weekly_zero_rejected test_db_name_checked test_user_and_name_defaults \
  test_bad_timestamp_skipped test_stale_partials_removed test_stale_partials_follow_deadline test_password_in_option_file \
  test_restore_env_checks test_main_removes_stale_partials test_option_file_escapes_newline \
  test_option_file_failure; do
  "$t"
  echo "PASS $t"
done
