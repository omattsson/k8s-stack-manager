#!/usr/bin/env bash
# Restore a backup made by db-backup.sh into the application database.
#
# Usage: db-restore.sh --list
#        db-restore.sh [--force] <file>   (<file>: a .sql.gz inside BACKUP_DIR)
# Environment: DB_HOST, DB_USER, DB_PASSWORD, DB_NAME (required), DB_PORT (3306),
# BACKUP_DIR (/backups).
# Order: check the file, refuse while another connection uses DB_NAME (unless --force),
# drop all tables, views, routines and events, load the dump, end the sessions (revoke refresh tokens).
# Exit codes: 0 ok, 1 database error, 2 bad usage or bad file (nothing changed),
# 3 other connections use the database (nothing changed).
# Source it with DB_SCRIPTS_SOURCED=1 to use the functions without running main.
set -euo pipefail

# The password reaches mysql only through MYSQL_PWD, never as an argument.
db_mysql() {
  MYSQL_PWD="$DB_PASSWORD" mysql --host="$DB_HOST" --port="${DB_PORT:-3306}" \
    --user="$DB_USER" --default-character-set=utf8mb4 "$@"
}

check_env() {
  local v
  for v in DB_HOST DB_USER DB_PASSWORD DB_NAME; do
    if [ -z "${!v:-}" ]; then
      echo "missing environment variable $v" >&2
      return 2
    fi
  done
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

# Revoke every refresh token and clear the session state of the old instance.
end_sessions() {
  local n
  n=$(db_mysql -N -B "$DB_NAME" -e "UPDATE refresh_tokens SET revoked = 1 WHERE revoked = 0; SELECT ROW_COUNT(); DELETE FROM ws_events; DELETE FROM replica_heartbeats;") || return 1
  echo "revoked $n refresh tokens"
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
