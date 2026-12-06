#!/usr/bin/env bash
# Restore a backup made by db-backup.sh into the application database.
#
# Usage: db-restore.sh --list
#        db-restore.sh [--force] <file>   (<file>: a .sql.gz inside BACKUP_DIR)
# Environment: DB_HOST, DB_PASSWORD (required), DB_USER (root), DB_NAME (app), DB_PORT (3306),
# BACKUP_DIR (/backups). The password goes to mysql through an option file in TMPDIR
# (default /tmp), mode 0600, removed on exit.
# Order: check the file, refuse while another connection uses DB_NAME (unless --force),
# drop all tables, views, routines and events, load the dump, end the sessions (revoke refresh tokens).
# Exit codes: 0 ok, 1 database error, 2 bad usage or bad file (nothing changed),
# 3 other connections use the database (nothing changed).
# Source it with DB_SCRIPTS_SOURCED=1 to use the functions without running main.
set -euo pipefail
# Files this script makes (the option file) are owner-only.
umask 077

# Write the password into a new option file (mode 0600) and set DEFAULTS_FILE to its
# path, so the password is neither in the arguments nor in the environment. Inside
# double quotes only \, " and line breaks need escaping. main calls this once: db_mysql also runs
# in subshells, where a file made on demand would never be removed.
make_defaults_file() {
  local pw=$DB_PASSWORD
  pw=${pw//\\/\\\\}
  pw=${pw//\"/\\\"}
  pw=${pw//$'\n'/\\n}
  pw=${pw//$'\r'/\\r}
  DEFAULTS_FILE=$(mktemp "${TMPDIR:-/tmp}/db-restore-defaults.XXXXXX") || return 1
  printf '[client]\npassword="%s"\n' "$pw" > "$DEFAULTS_FILE" || {
    rm -f "$DEFAULTS_FILE"
    DEFAULTS_FILE=
    return 1
  }
}

# --defaults-extra-file must be the first option.
db_mysql() {
  mysql --defaults-extra-file="$DEFAULTS_FILE" --host="$DB_HOST" --port="${DB_PORT:-3306}" \
    --user="$DB_USER" --default-character-set=utf8mb4 "$@"
}

check_env() {
  local v name_re='^[A-Za-z0-9_$][A-Za-z0-9_$-]*$'
  # The backend's own defaults (backend/internal/config/config.go).
  : "${DB_USER:=root}" "${DB_NAME:=app}"
  for v in DB_HOST DB_USER DB_PASSWORD DB_NAME; do
    if [ -z "${!v:-}" ]; then
      echo "missing environment variable $v" >&2
      return 2
    fi
  done
  if ! [[ $DB_NAME =~ $name_re ]]; then
    echo "DB_NAME may hold only letters, digits, _, \$ and -, and not start with -" >&2
    return 2
  fi
  if [ -n "${DB_PORT:-}" ] && ! [[ $DB_PORT =~ ^[0-9]+$ ]]; then
    echo "DB_PORT must be a non-negative integer" >&2
    return 2
  fi
}

# Print "<size> <name>" for each backup in BACKUP_DIR, newest first.
list_backups() {
  local dir=${BACKUP_DIR:-/backups} f
  # The timestamp is part of the name; sort by it, not by the file time.
  find "$dir" -maxdepth 1 -type f -name '*.sql.gz' -printf '%f\n' |
    LC_ALL=C awk '{ n = $0; sub(/\.sql\.gz$/, "", n); sub(/^.*-/, "", n); print n "\t" $0 }' |
    LC_ALL=C sort -r | cut -f2 |
    while IFS= read -r f; do
      echo "$(stat -c %s "$dir/$f") $f"
    done
}

# Print the resolved path of a backup file, or return 2 when it is not usable.
check_backup_file() { # file
  local dir=${BACKUP_DIR:-/backups} file=$1 real real_dir
  case "$file" in
    /*) ;;
    *) file="$dir/$file" ;;
  esac
  real_dir=$(realpath -e -- "$dir" 2> /dev/null) || {
    echo "backup directory $dir does not exist" >&2
    return 2
  }
  real=$(realpath -e -- "$file" 2> /dev/null) || {
    echo "no such file: $file" >&2
    return 2
  }
  case "$real" in
    "$real_dir"/*) ;;
    *)
      echo "$file is not inside $dir" >&2
      return 2
      ;;
  esac
  case "$real" in
    *.sql.gz) ;;
    *)
      echo "$file does not end in .sql.gz" >&2
      return 2
      ;;
  esac
  if [ ! -f "$real" ] || ! gzip -t "$real" 2> /dev/null; then
    echo "$file is not a valid gzip file" >&2
    return 2
  fi
  echo "$real"
}

# Return 3 when another connection uses DB_NAME.
check_no_connections() {
  local n
  n=$(db_mysql -N -B -e "SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE DB = '$DB_NAME' AND ID <> CONNECTION_ID()") || return 1
  if [ "$n" != 0 ]; then
    echo "$n other connection(s) use $DB_NAME: stop the backend first (or use --force)" >&2
    return 3
  fi
}

# Drop the tables, views, stored routines and events of DB_NAME: the dump creates the ones
# that existed at backup time, so a later one would stay behind.
drop_all_tables() {
  local sql
  # Names come from information_schema; backticks in a name are doubled.
  sql=$(db_mysql -N -B -e "
    SELECT CONCAT('DROP ', IF(TABLE_TYPE = 'VIEW', 'VIEW', 'TABLE'), ' IF EXISTS \`', REPLACE(TABLE_SCHEMA, '\`', '\`\`'), '\`.\`', REPLACE(TABLE_NAME, '\`', '\`\`'), '\`;') FROM information_schema.TABLES WHERE TABLE_SCHEMA = '$DB_NAME'
    UNION ALL
    SELECT CONCAT('DROP ', ROUTINE_TYPE, ' IF EXISTS \`', REPLACE(ROUTINE_SCHEMA, '\`', '\`\`'), '\`.\`', REPLACE(ROUTINE_NAME, '\`', '\`\`'), '\`;') FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = '$DB_NAME'
    UNION ALL
    SELECT CONCAT('DROP EVENT IF EXISTS \`', REPLACE(EVENT_SCHEMA, '\`', '\`\`'), '\`.\`', REPLACE(EVENT_NAME, '\`', '\`\`'), '\`;') FROM information_schema.EVENTS WHERE EVENT_SCHEMA = '$DB_NAME'") || return 1
  [ -n "$sql" ] || return 0
  printf 'SET FOREIGN_KEY_CHECKS=0;\n%s\nSET FOREIGN_KEY_CHECKS=1;\n' "$sql" | db_mysql "$DB_NAME" || return 1
}

restore_dump() { # file
  gunzip -c "$1" | db_mysql "$DB_NAME" || return 1
}

# Run one statement in DB_NAME and print its output. Error 1146 (table doesn't exist: a
# dump from an older schema) is ignored, any other error fails.
sql_ignore_missing_table() { # statement
  local out
  if ! out=$(db_mysql -N -B "$DB_NAME" -e "$1" 2>&1); then
    case "$out" in
      *"ERROR 1146"*) return 0 ;;
    esac
    echo "$out" >&2
    return 1
  fi
  echo "$out"
}

# Revoke every refresh token and clear the session state of the old instance. Each
# statement runs on its own, so a missing table does not skip the ones after it.
end_sessions() {
  local n
  # ROW_COUNT() must run in the session of the UPDATE.
  n=$(sql_ignore_missing_table "UPDATE refresh_tokens SET revoked = 1 WHERE revoked = 0; SELECT ROW_COUNT();") || return 1
  sql_ignore_missing_table "DELETE FROM ws_events" > /dev/null || return 1
  sql_ignore_missing_table "DELETE FROM replica_heartbeats" > /dev/null || return 1
  echo "revoked ${n:-0} refresh tokens"
}

main() {
  local force=0 file= mode=restore
  check_env || exit $?
  while [ $# -gt 0 ]; do
    case "$1" in
      --list) mode=list ;;
      --force) force=1 ;;
      -*)
        echo "unknown option: $1" >&2
        exit 2
        ;;
      *)
        if [ -n "$file" ]; then
          echo "usage: db-restore.sh --list | [--force] <file>" >&2
          exit 2
        fi
        file=$1
        ;;
    esac
    shift
  done
  if [ "$mode" = list ]; then
    list_backups
    return 0
  fi
  if [ -z "$file" ]; then
    echo "usage: db-restore.sh --list | [--force] <file>" >&2
    exit 2
  fi
  local real rc=0
  real=$(check_backup_file "$file") || exit 2
  # Arm the cleanup before the file exists: a signal in between leaves nothing behind.
  DEFAULTS_FILE=
  trap 'rm -f "${DEFAULTS_FILE:-}"' EXIT
  trap 'exit 143' INT TERM
  make_defaults_file || {
    echo "cannot write the option file in ${TMPDIR:-/tmp}" >&2
    exit 1
  }
  if [ "$force" = 0 ]; then
    check_no_connections || rc=$?
    [ "$rc" = 0 ] || exit "$rc"
  fi
  if ! drop_all_tables; then
    echo "dropping the tables failed" >&2
    exit 1
  fi
  if ! restore_dump "$real"; then
    echo "loading the dump failed: the database may be incomplete, restore again" >&2
    exit 1
  fi
  echo "restored $real into $DB_NAME"
  if ! end_sessions; then
    echo "ending the sessions failed: revoke the refresh tokens by hand" >&2
    exit 1
  fi
}

if [ -z "${DB_SCRIPTS_SOURCED:-}" ]; then
  main "$@"
fi
