#!/usr/bin/env bash
# Dump the application database to a gzip file and prune old backups.
#
# Environment: DB_HOST, DB_PASSWORD (required), DB_USER (root), DB_NAME (app), DB_PORT (3306),
# BACKUP_DIR (/backups), BACKUP_KIND (scheduled | pre-upgrade), KEEP_DAILY (7),
# KEEP_WEEKLY (4), KEEP_PRE_UPGRADE (5), BACKUP_NOW (YYYYMMDDTHHMMSSZ, tests only).
# Exit codes: 0 ok, 1 dump failed, 2 missing or invalid environment.
# The password goes to mysqldump through an option file in TMPDIR (default /tmp), mode 0600.
# Source it with DB_SCRIPTS_SOURCED=1 to use the functions without running main.
set -euo pipefail
# Dumps hold password hashes: owner-only files (0600). The restore Job runs as the same user.
umask 077

backup_file_name() { # kind timestamp
  echo "${DB_NAME}-$1-$2.sql.gz"
}

# Write the password into a new option file (mode 0600) and set DUMP_DEFAULTS to its
# path. mysqldump reads it with --defaults-extra-file, so the password is neither in
# the arguments nor in the environment. Inside double quotes only \, " and line breaks need escaping.
make_defaults_file() {
  local pw=$DB_PASSWORD
  pw=${pw//\\/\\\\}
  pw=${pw//\"/\\\"}
  pw=${pw//$'\n'/\\n}
  pw=${pw//$'\r'/\\r}
  DUMP_DEFAULTS=$(mktemp "${TMPDIR:-/tmp}/db-backup-defaults.XXXXXX") || return 1
  printf '[client]\npassword="%s"\n' "$pw" > "$DUMP_DEFAULTS" || {
    rm -f "$DUMP_DEFAULTS"
    DUMP_DEFAULTS=
    return 1
  }
}

# The dump runs in a background subshell: its EXIT trap removes the .partial file and
# the caller's own traps stay untouched. A caller that must react to signals while
# waiting (see main) can kill DUMP_PID and remove DUMP_DEFAULTS. The option file is
# made here, not in the subshell, so it outlives the dump and is removed after it.
dump_database() { # out_file
  local out=$1 rc=0
  DUMP_DEFAULTS=
  make_defaults_file || {
    echo "cannot write the option file in ${TMPDIR:-/tmp}" >&2
    return 1
  }
  (
    partial=$out.partial
    trap 'rm -f "$partial"' EXIT
    set -o pipefail
    # --defaults-extra-file must be the first option.
    mysqldump --defaults-extra-file="$DUMP_DEFAULTS" \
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
  rm -f "$DUMP_DEFAULTS"
  DUMP_DEFAULTS=
  return "$rc"
}

# Print the file names in $1 that match $2, newest first (timestamps are in the name).
list_newest_first() { # dir glob
  find "$1" -maxdepth 1 -type f -name "$2" -printf '%f\n' | LC_ALL=C sort -r
}

# ISO week (year-Www) of the timestamp embedded in a backup file name. Returns 1 when
# the timestamp is not a date.
iso_week_of() { # file name
  local ts=${1##*-} # YYYYMMDDTHHMMSSZ.sql.gz
  ts=${ts%%.*}
  date -u -d "${ts:0:4}-${ts:4:2}-${ts:6:2} ${ts:9:2}:${ts:11:2}:${ts:13:2}" +%G-W%V 2> /dev/null
}

# Minutes after which an unchanged .partial file belongs to a dead dump. A dump can wait
# on a lock without writing, but its pod ends at the Job deadline
# (BACKUP_DEADLINE_SECONDS): the deadline plus 5 minutes for clock skew, at least 60.
stale_partial_minutes() {
  local s=${BACKUP_DEADLINE_SECONDS:-} m=60
  if [[ $s =~ ^[0-9]{1,9}$ ]]; then
    m=$(((10#$s + 59) / 60 + 5))
    [ "$m" -ge 60 ] || m=60
  elif [ -n "$s" ]; then
    echo "warning: BACKUP_DEADLINE_SECONDS is not a number; using 60 minutes for stale .partial files" >&2
  fi
  echo "$m"
}

# Remove .partial files left by a killed dump. A newer one may belong to a dump that
# still runs in another pod (the CronJob and the pre-upgrade Job can overlap), so it stays.
remove_stale_partials() { # dir
  local f m
  m=$(stale_partial_minutes)
  while IFS= read -r f; do
    rm -f "$1/$f"
    echo "removed stale $f"
  done < <(find "$1" -maxdepth 1 -type f -name '*.sql.gz.partial' -mmin "+$m" -printf '%f\n')
}

prune_backups() { # dir
  local dir=$1 keep_daily=${KEEP_DAILY:-7} keep_weekly=${KEEP_WEEKLY:-4}
  local keep_pre=${KEEP_PRE_UPGRADE:-5} n=0 f week
  local -A weeks=()

  while IFS= read -r f; do
    # A name with a bad timestamp is not ours to judge: leave it and go on.
    if ! week=$(iso_week_of "$f"); then
      echo "warning: skipping $f: bad timestamp in the file name" >&2
      continue
    fi
    n=$((n + 1))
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
  for v in DB_PORT KEEP_DAILY KEEP_WEEKLY KEEP_PRE_UPGRADE; do
    if [ -n "${!v:-}" ] && ! [[ ${!v} =~ ^[0-9]+$ ]]; then
      echo "$v must be a non-negative integer" >&2
      return 2
    fi
  done
  for v in KEEP_DAILY KEEP_WEEKLY KEEP_PRE_UPGRADE; do
    if [ "${!v:-1}" -lt 1 ]; then
      echo "$v must be at least 1" >&2
      return 2
    fi
  done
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
  remove_stale_partials "$dir"
  # A termination signal stops the dump and removes the partial file and the option file.
  trap '[ -z "${DUMP_PID:-}" ] || kill "$DUMP_PID" 2> /dev/null; rm -f "$out.partial" "${DUMP_DEFAULTS:-}"; exit 1' INT TERM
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
