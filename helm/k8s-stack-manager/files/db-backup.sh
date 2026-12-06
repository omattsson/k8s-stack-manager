#!/usr/bin/env bash
# Dump the application database to a gzip file and prune old backups.
#
# Environment: DB_HOST, DB_USER, DB_PASSWORD, DB_NAME (required), DB_PORT (3306),
# BACKUP_DIR (/backups), BACKUP_KIND (scheduled | pre-upgrade), KEEP_DAILY (7),
# KEEP_WEEKLY (4), KEEP_PRE_UPGRADE (5), BACKUP_NOW (YYYYMMDDTHHMMSSZ, tests only).
# Exit codes: 0 ok, 1 dump failed, 2 missing or invalid environment.
# Source it with DB_SCRIPTS_SOURCED=1 to use the functions without running main.
set -euo pipefail
# Dumps hold password hashes: owner-only files (0600). The restore Job runs as the same user.
umask 077

backup_file_name() { # kind timestamp
  echo "${DB_NAME}-$1-$2.sql.gz"
}

# The dump runs in a background subshell: its EXIT trap removes the .partial file and
# the caller's own traps stay untouched. A caller that must react to signals while
# waiting (see main) can kill DUMP_PID.
dump_database() { # out_file
  local out=$1 rc=0
  (
    partial=$out.partial
    trap 'rm -f "$partial"' EXIT
    set -o pipefail
    # The password reaches mysqldump only through MYSQL_PWD, never as an argument.
    MYSQL_PWD="$DB_PASSWORD" mysqldump \
      --host="$DB_HOST" --port="${DB_PORT:-3306}" --user="$DB_USER" \
      --single-transaction --routines --triggers --events --no-tablespaces \
      --set-gtid-purged=OFF --default-character-set=utf8mb4 "$DB_NAME" |
      gzip -6 > "$partial" || exit 1
    gzip -t "$partial" || exit 1
    mv "$partial" "$out"
  ) &
  DUMP_PID=$!
  wait "$DUMP_PID" || rc=1
  DUMP_PID=
  return "$rc"
}

# Print the file names in $1 that match $2, newest first (timestamps are in the name).
list_newest_first() { # dir glob
  find "$1" -maxdepth 1 -type f -name "$2" -printf '%f\n' | LC_ALL=C sort -r
}

# ISO week (year-Www) of the timestamp embedded in a backup file name.
iso_week_of() { # file name
  local ts=${1##*-} # YYYYMMDDTHHMMSSZ.sql.gz
  ts=${ts%%.*}
  date -u -d "${ts:0:4}-${ts:4:2}-${ts:6:2} ${ts:9:2}:${ts:11:2}:${ts:13:2}" +%G-W%V
}

prune_backups() { # dir
  local dir=$1 keep_daily=${KEEP_DAILY:-7} keep_weekly=${KEEP_WEEKLY:-4}
  local keep_pre=${KEEP_PRE_UPGRADE:-5} n=0 f week
  local -A weeks=()

  while IFS= read -r f; do
    n=$((n + 1))
    week=$(iso_week_of "$f")
    local first_of_week=0 keep=0
    if [ -z "${weeks[$week]:-}" ]; then
      weeks[$week]=1
      first_of_week=1
    fi
    if [ "$n" -le "$keep_daily" ]; then
      keep=1
    elif [ "$first_of_week" = 1 ] && [ "${#weeks[@]}" -le "$keep_weekly" ]; then
      keep=1
    fi
    if [ "$keep" = 0 ]; then
      rm -f "$dir/$f"
      echo "removed $f"
    fi
  done < <(list_newest_first "$dir" "${DB_NAME}-scheduled-*.sql.gz")

  n=0
  while IFS= read -r f; do
    n=$((n + 1))
    if [ "$n" -gt "$keep_pre" ]; then
      rm -f "$dir/$f"
      echo "removed $f"
    fi
  done < <(list_newest_first "$dir" "${DB_NAME}-pre-upgrade-*.sql.gz")
}

check_env() {
  local v
  for v in DB_HOST DB_USER DB_PASSWORD DB_NAME; do
    if [ -z "${!v:-}" ]; then
      echo "missing environment variable $v" >&2
      return 2
    fi
  done
  for v in DB_PORT KEEP_DAILY KEEP_WEEKLY KEEP_PRE_UPGRADE; do
    if [ -n "${!v:-}" ] && ! [[ ${!v} =~ ^[0-9]+$ ]]; then
      echo "$v must be a non-negative integer" >&2
      return 2
    fi
  done
  if [ "${KEEP_DAILY:-7}" -lt 1 ]; then
    echo "KEEP_DAILY must be at least 1" >&2
    return 2
  fi
  case "${BACKUP_KIND:-scheduled}" in
    scheduled | pre-upgrade) ;;
    *)
      echo "invalid BACKUP_KIND: ${BACKUP_KIND}" >&2
      return 2
      ;;
  esac
}

main() {
  check_env || exit $?
  local dir=${BACKUP_DIR:-/backups} kind=${BACKUP_KIND:-scheduled}
  local ts=${BACKUP_NOW:-$(date -u +%Y%m%dT%H%M%SZ)}
  local out
  out="$dir/$(backup_file_name "$kind" "$ts")"
  mkdir -p "$dir"
  # A termination signal stops the dump and removes the partial file.
  trap '[ -z "${DUMP_PID:-}" ] || kill "$DUMP_PID" 2> /dev/null; rm -f "$out.partial"; exit 1' INT TERM
  if ! dump_database "$out"; then
    echo "dump failed" >&2
    exit 1
  fi
  echo "backup $out $(stat -c %s "$out") bytes"
  prune_backups "$dir"
}

if [ -z "${DB_SCRIPTS_SOURCED:-}" ]; then
  main "$@"
fi
