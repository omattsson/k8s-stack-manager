#!/usr/bin/env bash
# Round trip of db-backup.sh and db-restore.sh against a real MySQL server.
# Runs in the db-tools Compose service (make test-db-backup). It works only in the
# database backup_roundtrip_test and drops it at the end.
set -euo pipefail

DB="backup_roundtrip_test"
RT_USER="backup_rt"
# Characters that need care in an option file (" and \) and in SQL (' and \), and a # and a space.
RT_PASSWORD="rt-s\"e\\c#r'et 1"
BACKUP_SCRIPT="${DB_BACKUP_SCRIPT:-/scripts/db-backup.sh}"
RESTORE_SCRIPT="${DB_RESTORE_SCRIPT:-/scripts/db-restore.sh}"
TS=20261205T020000Z
HOLDER_PID=
BACKUP_TMP=$(mktemp -d)
# TMPDIR of the scripts: the test checks that they leave no option file behind.
SCRIPT_TMP=$(mktemp -d)

fail() { echo "FAIL $*" >&2; exit 1; }
assert_eq() { [ "$1" = "$2" ] || fail "$3: expected [$2] got [$1]"; }

root_sql() { MYSQL_PWD="$DB_PASSWORD" mysql -h "$DB_HOST" -P "${DB_PORT:-3306}" -uroot -N -B "$@"; }
rt_sql() { MYSQL_PWD="$RT_PASSWORD" mysql -h "$DB_HOST" -P "${DB_PORT:-3306}" -u"$RT_USER" -N -B "$@"; }

cleanup() {
  [ -z "$HOLDER_PID" ] || kill "$HOLDER_PID" 2> /dev/null || true
  root_sql -e "DROP DATABASE IF EXISTS $DB; DROP USER IF EXISTS '$RT_USER'@'%'" 2> /dev/null || true
  rm -r -f -- "$BACKUP_TMP" "$SCRIPT_TMP"
}
trap cleanup EXIT

# Run a script as the restricted user and print its exit code (its output is in out.log).
run_as_rt() { # script args...
  local rc=0
  TMPDIR=$SCRIPT_TMP DB_USER=$RT_USER DB_PASSWORD=$RT_PASSWORD DB_NAME=$DB BACKUP_DIR=$BACKUP_TMP "$@" > "$BACKUP_TMP/out.log" 2>&1 || rc=$?
  echo "$rc"
}

# 0. Wait for MySQL on TCP. On a fresh volume the image first runs a temporary server
# without networking, and the socket ping of the Compose health check already
# answers then; the test connects over TCP, so wait until that works (up to 90 s).
n=0
until root_sql -e "SELECT 1" > /dev/null 2>&1; do
  n=$((n + 1))
  [ "$n" -lt 90 ] || fail "MySQL on $DB_HOST:${DB_PORT:-3306} did not accept TCP connections within 90 s"
  sleep 1
done

# 1. Fixture.
root_sql -e "DROP DATABASE IF EXISTS $DB; DROP USER IF EXISTS '$RT_USER'@'%'; CREATE DATABASE $DB"
root_sql "$DB" -e "
  CREATE TABLE widgets (id INT PRIMARY KEY, name VARCHAR(20));
  CREATE TABLE refresh_tokens (id VARCHAR(36) PRIMARY KEY, revoked TINYINT(1) NOT NULL DEFAULT 0);
  CREATE TABLE ws_events (id INT);
  CREATE TABLE replica_heartbeats (id VARCHAR(36));
  INSERT INTO widgets VALUES (1, 'before');
  INSERT INTO refresh_tokens (id, revoked) VALUES ('t1', 0), ('t2', 0);
  INSERT INTO ws_events VALUES (1);"
RT_PASSWORD_SQL=${RT_PASSWORD//\\/\\\\}
RT_PASSWORD_SQL=${RT_PASSWORD_SQL//\'/\'\'}
root_sql -e "CREATE USER '$RT_USER'@'%' IDENTIFIED BY '$RT_PASSWORD_SQL'; GRANT ALL ON $DB.* TO '$RT_USER'@'%'"

# An event that exists at backup time must survive the restore (the dump needs --events).
rt_sql "$DB" -e "CREATE EVENT early_event ON SCHEDULE EVERY 1 YEAR DO SELECT 1"

# 2. Backup as the restricted user.
rc=$(run_as_rt env BACKUP_NOW=$TS bash "$BACKUP_SCRIPT")
assert_eq "$rc" 0 "backup exit code ($(cat "$BACKUP_TMP/out.log"))"
DUMP="$BACKUP_TMP/$DB-scheduled-$TS.sql.gz"
[ -f "$DUMP" ] || fail "missing $DUMP"
gzip -t "$DUMP" || fail "dump is not valid gzip"
assert_eq "$(stat -c %a "$DUMP")" 600 "dump file mode"
assert_eq "$(ls -A "$SCRIPT_TMP" | wc -l)" 0 "files left in TMPDIR after backup"
echo "PASS backup"

# 3. Change the data.
root_sql "$DB" -e "UPDATE widgets SET name = 'after' WHERE id = 1; INSERT INTO widgets VALUES (2, 'new'); CREATE TABLE late_table (id INT)"
# A routine and an event made after the backup must be gone after the restore. The names
# hold a backtick, to test the escaping. The restricted user makes them, as the backend
# user does: dropping a routine of root would need SYSTEM_USER.
rt_sql "$DB" -e "
  CREATE PROCEDURE late_proc() SELECT 1;
  CREATE PROCEDURE \`late\`\`proc\`() SELECT 2;
  CREATE EVENT late_event ON SCHEDULE EVERY 1 YEAR DO SELECT 1"
# Creating a function needs SUPER with binary logging, so root makes it, for the user.
root_sql "$DB" -e "CREATE DEFINER = '$RT_USER'@'%' FUNCTION late_func() RETURNS INT DETERMINISTIC RETURN 1"
assert_eq "$(root_sql -e "SELECT (SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = '$DB') + (SELECT COUNT(*) FROM information_schema.EVENTS WHERE EVENT_SCHEMA = '$DB')")" 5 "routines and events before restore"

# 4. Another connection of the same user blocks the restore. Without the PROCESS
# privilege the check sees only the threads of its own user, so the holder is backup_rt.
rt_sql "$DB" -e 'SELECT SLEEP(30)' > /dev/null 2>&1 &
HOLDER_PID=$!
n=0
until [ "$(root_sql -e "SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE DB = '$DB' AND USER = '$RT_USER' AND INFO LIKE 'SELECT SLEEP%'")" = 1 ]; do
  n=$((n + 1))
  [ "$n" -lt 20 ] || fail "holder connection did not appear"
  sleep 0.5
done
rc=$(run_as_rt bash "$RESTORE_SCRIPT" "$DUMP")
assert_eq "$rc" 3 "restore with another connection ($(cat "$BACKUP_TMP/out.log"))"
assert_eq "$(root_sql "$DB" -e 'SELECT name FROM widgets WHERE id = 1')" after "widget after refused restore"
kill "$HOLDER_PID" 2> /dev/null || true
wait "$HOLDER_PID" 2> /dev/null || true
HOLDER_PID=
# The server may keep the thread until SLEEP ends: end it explicitly.
for id in $(root_sql -e "SELECT ID FROM information_schema.PROCESSLIST WHERE DB = '$DB' AND USER = '$RT_USER'"); do
  root_sql -e "KILL CONNECTION $id" 2> /dev/null || true
done
n=0
until [ "$(root_sql -e "SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE DB = '$DB'")" = 0 ]; do
  n=$((n + 1))
  [ "$n" -lt 20 ] || fail "holder connection did not end"
  sleep 0.5
done
echo "PASS refuses with other connections"

# 5. Restore.
rc=$(run_as_rt bash "$RESTORE_SCRIPT" "$DUMP")
assert_eq "$rc" 0 "restore exit code ($(cat "$BACKUP_TMP/out.log"))"
grep -q "^restored $DUMP into $DB\$" "$BACKUP_TMP/out.log" || fail "missing 'restored' line: $(cat "$BACKUP_TMP/out.log")"
grep -q '^revoked 2 refresh tokens$' "$BACKUP_TMP/out.log" || fail "missing 'revoked' line: $(cat "$BACKUP_TMP/out.log")"
assert_eq "$(root_sql "$DB" -e "SELECT CONCAT(id, ':', name) FROM widgets ORDER BY id")" "1:before" "widgets after restore"
assert_eq "$(root_sql "$DB" -e "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = '$DB' AND TABLE_NAME = 'late_table'")" 0 "late_table"
assert_eq "$(root_sql "$DB" -e 'SELECT COUNT(*) FROM refresh_tokens WHERE revoked = 0')" 0 "active refresh tokens"
assert_eq "$(root_sql "$DB" -e 'SELECT COUNT(*) FROM ws_events')" 0 "ws_events"
assert_eq "$(root_sql -e "SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = '$DB'")" 0 "routines after restore"
assert_eq "$(root_sql -e "SELECT GROUP_CONCAT(EVENT_NAME) FROM information_schema.EVENTS WHERE EVENT_SCHEMA = '$DB'")" early_event "events after restore (early_event stays, late_event is gone)"
assert_eq "$(ls -A "$SCRIPT_TMP" | wc -l)" 0 "files left in TMPDIR after restore"
echo "PASS restore"

# 5b. A bare file name is looked up in BACKUP_DIR.
root_sql "$DB" -e "UPDATE widgets SET name = 'bare' WHERE id = 1"
rc=$(run_as_rt bash "$RESTORE_SCRIPT" "$(basename "$DUMP")")
assert_eq "$rc" 0 "restore by bare file name ($(cat "$BACKUP_TMP/out.log"))"
assert_eq "$(root_sql "$DB" -e 'SELECT name FROM widgets WHERE id = 1')" before "widget after restore by bare name"
echo "PASS bare file name"

# 5c. --force restores while another connection holds the database.
root_sql "$DB" -e "UPDATE widgets SET name = 'forced' WHERE id = 1"
rt_sql "$DB" -e 'SELECT SLEEP(30)' > /dev/null 2>&1 &
HOLDER_PID=$!
n=0
until [ "$(root_sql -e "SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE DB = '$DB' AND USER = '$RT_USER' AND INFO LIKE 'SELECT SLEEP%'")" = 1 ]; do
  n=$((n + 1))
  [ "$n" -lt 20 ] || fail "holder connection did not appear"
  sleep 0.5
done
rc=$(run_as_rt bash "$RESTORE_SCRIPT" --force "$DUMP")
assert_eq "$rc" 0 "restore --force with another connection ($(cat "$BACKUP_TMP/out.log"))"
assert_eq "$(root_sql "$DB" -e 'SELECT name FROM widgets WHERE id = 1')" before "widget after forced restore"
kill "$HOLDER_PID" 2> /dev/null || true
wait "$HOLDER_PID" 2> /dev/null || true
HOLDER_PID=
for id in $(root_sql -e "SELECT ID FROM information_schema.PROCESSLIST WHERE DB = '$DB' AND USER = '$RT_USER'"); do
  root_sql -e "KILL CONNECTION $id" 2> /dev/null || true
done
echo "PASS restore --force"

# 6. Bad files change nothing.
rc=$(run_as_rt bash "$RESTORE_SCRIPT" /etc/passwd)
assert_eq "$rc" 2 "restore of /etc/passwd"
head -c 20 "$DUMP" > "$BACKUP_TMP/bad.sql.gz"
rc=$(run_as_rt bash "$RESTORE_SCRIPT" "$BACKUP_TMP/bad.sql.gz")
assert_eq "$rc" 2 "restore of a truncated dump"
assert_eq "$(root_sql "$DB" -e 'SELECT name FROM widgets WHERE id = 1')" before "widget after bad restores"
echo "PASS bad files"

# A valid gzip of bad SQL: the load fails, the script says so and exits 1.
printf 'THIS IS NOT SQL;\n' | gzip > "$BACKUP_TMP/badsql-scheduled-$TS.sql.gz"
rc=$(run_as_rt bash "$RESTORE_SCRIPT" "$BACKUP_TMP/badsql-scheduled-$TS.sql.gz")
assert_eq "$rc" 1 "restore of a dump that loads badly"
grep -q 'loading the dump failed' "$BACKUP_TMP/out.log" || fail "missing 'loading the dump failed': $(cat "$BACKUP_TMP/out.log")"
rm -f "$BACKUP_TMP/badsql-scheduled-$TS.sql.gz"
# The failed load left the database empty (the script says so): restore the good dump.
rc=$(run_as_rt bash "$RESTORE_SCRIPT" "$DUMP")
assert_eq "$rc" 0 "restore after the failed load ($(cat "$BACKUP_TMP/out.log"))"
echo "PASS dump that loads badly"

# 7. List.
rc=$(run_as_rt bash "$RESTORE_SCRIPT" --list)
assert_eq "$rc" 0 "list exit code"
grep -q "$DB-scheduled-$TS.sql.gz" "$BACKUP_TMP/out.log" || fail "--list misses the dump: $(cat "$BACKUP_TMP/out.log")"

echo "PASS list"

# 8. A dump without ws_events (an older schema): the restore still revokes the tokens
# and clears replica_heartbeats, and exits 0. Only error 1146 is ignored.
root_sql "$DB" -e "DROP TABLE ws_events; INSERT INTO replica_heartbeats VALUES ('r1'); UPDATE refresh_tokens SET revoked = 0"
TS2=20261206T020000Z
rc=$(run_as_rt env BACKUP_NOW=$TS2 bash "$BACKUP_SCRIPT")
assert_eq "$rc" 0 "backup without ws_events ($(cat "$BACKUP_TMP/out.log"))"
rc=$(run_as_rt bash "$RESTORE_SCRIPT" "$BACKUP_TMP/$DB-scheduled-$TS2.sql.gz")
assert_eq "$rc" 0 "restore without ws_events ($(cat "$BACKUP_TMP/out.log"))"
grep -q '^revoked 2 refresh tokens$' "$BACKUP_TMP/out.log" || fail "missing 'revoked' line: $(cat "$BACKUP_TMP/out.log")"
assert_eq "$(root_sql "$DB" -e 'SELECT COUNT(*) FROM refresh_tokens WHERE revoked = 0')" 0 "active refresh tokens without ws_events"
assert_eq "$(root_sql "$DB" -e 'SELECT COUNT(*) FROM replica_heartbeats')" 0 "replica_heartbeats without ws_events"
echo "PASS dump without ws_events"

# Any other error still fails: a refresh_tokens table without the revoked column is error 1054.
root_sql "$DB" -e "ALTER TABLE refresh_tokens DROP COLUMN revoked"
TS3=20261207T020000Z
rc=$(run_as_rt env BACKUP_NOW=$TS3 bash "$BACKUP_SCRIPT")
assert_eq "$rc" 0 "backup without the revoked column ($(cat "$BACKUP_TMP/out.log"))"
rc=$(run_as_rt bash "$RESTORE_SCRIPT" "$BACKUP_TMP/$DB-scheduled-$TS3.sql.gz")
assert_eq "$rc" 1 "restore with another error in end_sessions"
grep -q 'ending the sessions failed' "$BACKUP_TMP/out.log" || fail "missing 'ending the sessions failed': $(cat "$BACKUP_TMP/out.log")"
assert_eq "$(ls -A "$SCRIPT_TMP" | wc -l)" 0 "files left in TMPDIR after the last restore"
echo "PASS other errors still fail"

echo "PASS roundtrip"
