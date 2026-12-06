#!/usr/bin/env bash
# Render checks of the scheduled database backup (issue #139).
# Usage: scripts/tests/helm-backup-render.sh <release> <chart>
# One function per case; add a case with a function and a line in main.
set -euo pipefail

release=${1:?usage: helm-backup-render.sh <release> <chart>}
chart=${2:?usage: helm-backup-render.sh <release> <chart>}
jwt=(--set backend.secrets.JWT_SECRET=dummy-jwt-secret-for-template)
out=$(mktemp)
notes_dir=$(mktemp -d)
trap 'rm -f "$out" "$out.err"; rm -r "$notes_dir"' EXIT

# The chart name is k8s-stack-manager; the fullname repeats it only when the release lacks it.
case "$release" in
  *k8s-stack-manager*) full=$release ;;
  *) full=$release-k8s-stack-manager ;;
esac

fail() {
  echo "FAIL $case_name: $*" >&2
  exit 1
}

# render [helm args...]: render the chart into $out; a failed render fails the case.
render() {
  helm template "$release" "$chart" "${jwt[@]}" "$@" >"$out" 2>"$out.err" \
    || { cat "$out.err" >&2; rm -f "$out.err"; fail "helm template failed"; }
  rm -f "$out.err"
}

# doc <kind> <name>: print the rendered document of a kind and metadata name.
doc() {
  awk -v kind="$1" -v name="$2" '
    function flush() { if (has_kind && has_name) printf "%s", buf; buf = ""; has_kind = 0; has_name = 0; in_meta = 0 }
    /^---$/ { flush(); next }
    { buf = buf $0 "\n" }
    $0 == "kind: " kind { has_kind = 1 }
    /^metadata:/ { in_meta = 1; next }
    in_meta && $0 == "  name: " name { has_name = 1 }
    /^[a-z]/ && !/^metadata:/ { in_meta = 0 }
    END { flush() }
  ' "$out"
}

# expect <text> <fixed string> [doc kind name]: the text or document contains the string.
has() { grep -qF -- "$2" <<<"$1" || fail "missing: $2"; }
hasnt() { if grep -qF -- "$2" <<<"$1"; then fail "unexpected: $2"; fi; }

case_default() {
  render
  hasnt "$(cat "$out")" "kind: CronJob"
  hasnt "$(cat "$out")" "db-backup"
  hasnt "$(cat "$out")" "db-scripts"
  [ -z "$(doc Job "$full-db-backup-bind-1")" ] || fail "no bind Job by default"
}

case_enabled() {
  render --set backup.enabled=true
  local cj cm pvc np
  cj=$(doc CronJob "$full-db-backup")
  [ -n "$cj" ] || fail "no CronJob $full-db-backup"
  has "$cj" 'schedule: "0 2 * * *"'
  has "$cj" 'image: "mysql:8.4.13"'
  has "$cj" "runAsNonRoot: true"
  has "$cj" "- /scripts/db-backup.sh"
  has "$cj" "name: $full-backend"
  awk '/secretKeyRef:/{s=1} s&&/name: '"$full"'-backend$/{n=1} s&&/key: DB_PASSWORD/{k=1} END{exit !(n&&k)}' <<<"$cj" \
    || fail "DB_PASSWORD must come from the secretKeyRef $full-backend"
  cm=$(doc ConfigMap "$full-db-scripts")
  [ -n "$cm" ] || fail "no ConfigMap $full-db-scripts"
  has "$cm" "prune_backups"
  has "$cm" "end_sessions"
  pvc=$(doc PersistentVolumeClaim "$full-db-backup")
  [ -n "$pvc" ] || fail "no PVC $full-db-backup"
  has "$pvc" "storage: 10Gi"
  has "$pvc" "helm.sh/resource-policy: keep"
  np=$(doc NetworkPolicy "$full-mysql")
  has "$np" "app.kubernetes.io/name: $full-db-backup"
  has "$cj" "automountServiceAccountToken: false"
  # The Jobs of the CronJob take their labels from jobTemplate.metadata, not from the CronJob.
  awk '/^  jobTemplate:/{j=1} j&&/^    metadata:/{m=1} m&&/^        app.kubernetes.io\/component: db-backup$/{f=1} j&&/^    spec:/{exit} END{exit !f}' <<<"$cj" \
    || fail "the CronJob's jobTemplate needs the label app.kubernetes.io/component: db-backup"
  local bind
  bind=$(doc Job "$full-db-backup-bind-1")
  [ -n "$bind" ] || fail "no bind Job $full-db-backup-bind-1 (the chart-made PVC needs a consumer for helm --wait)"
  has "$bind" "claimName: $full-db-backup"
  has "$bind" "mountPath: /backups"
  has "$bind" "- /bin/true"
  has "$bind" "automountServiceAccountToken: false"
  has "$bind" "runAsUser: 999"
  has "$bind" "readOnlyRootFilesystem: true"
  has "$bind" "backoffLimit: 2"
  has "$bind" "activeDeadlineSeconds: 600"
  has "$bind" "ttlSecondsAfterFinished: 300"
  has "$bind" "app.kubernetes.io/component: db-backup-bind"
  hasnt "$bind" "helm.sh/hook"
  if grep -qE "app.kubernetes.io/name: $full-db-backup\$" <<<"$bind"; then fail "the bind pod must not carry the backup selector label"; fi
  hasnt "$np" "db-backup-bind"
}

case_existing_claim() {
  render --set backup.enabled=true --set backup.persistence.existingClaim=my-claim
  [ -z "$(doc PersistentVolumeClaim "$full-db-backup")" ] || fail "the chart must not create a PVC with existingClaim"
  has "$(doc CronJob "$full-db-backup")" "claimName: my-claim"
  [ -z "$(doc Job "$full-db-backup-bind-1")" ] || fail "no bind Job with existingClaim"
}

case_image_tag() {
  render --set backup.enabled=true --set backup.image.tag=8.0.40
  has "$(doc CronJob "$full-db-backup")" 'image: "mysql:8.0.40"'
}

case_external_db() {
  render --set mysql.enabled=false --set backend.env.DB_HOST=db.example.com --set backup.enabled=true
  [ -n "$(doc CronJob "$full-db-backup")" ] || fail "no CronJob with an external database"
  [ -z "$(doc NetworkPolicy "$full-mysql")" ] || fail "no mysql NetworkPolicy without the bundled MySQL"
}

case_external_secrets() {
  render -f "$chart/tests/external-secrets-values.yaml" --set backup.enabled=true
  local cj
  cj=$(doc CronJob "$full-db-backup")
  [ -n "$cj" ] || fail "no CronJob with External Secrets"
  awk '/secretKeyRef:/{s=1} s&&/name: '"$full"'-backend$/{n=1} s&&/key: DB_PASSWORD/{k=1} END{exit !(n&&k)}' <<<"$cj" \
    || fail "DB_PASSWORD must come from the secretKeyRef $full-backend"
}

case_bad_retention() {
  if helm template "$release" "$chart" "${jwt[@]}" --set backup.enabled=true --set backup.retention.daily=0 >"$out" 2>&1; then
    fail "backup.retention.daily=0 must fail the render"
  fi
  grep -q 'retention' "$out" || { cat "$out" >&2; fail "the failure must name the retention value"; }
}

case_timezone() {
  render --set backup.enabled=true --set backup.timeZone=Europe/Stockholm
  has "$(doc CronJob "$full-db-backup")" 'timeZone: "Europe/Stockholm"'
  render --set backup.enabled=true
  hasnt "$(doc CronJob "$full-db-backup")" "timeZone:"
}

case_pre_upgrade() {
  render --set backup.enabled=true --set backup.preUpgrade.enabled=true
  local job
  job=$(doc Job "$full-db-backup-pre-upgrade")
  [ -n "$job" ] || fail "no Job $full-db-backup-pre-upgrade"
  has "$job" '"helm.sh/hook": pre-upgrade'
  has "$job" '"helm.sh/hook-weight": "-10"'
  has "$job" '"helm.sh/hook-delete-policy": before-hook-creation,hook-succeeded'
  has "$job" "backoffLimit: 0"
  awk '/name: BACKUP_KIND/{s=1;next} s&&/value: "pre-upgrade"/{f=1} {s=0} END{exit !f}' <<<"$job" \
    || fail "the Job needs the env BACKUP_KIND=pre-upgrade"
}

case_pre_upgrade_off() {
  render --set backup.enabled=true
  hasnt "$(cat "$out")" "helm.sh/hook"
  [ -z "$(doc Job "$full-db-backup-pre-upgrade")" ] || fail "no pre-upgrade Job without backup.preUpgrade.enabled"
}

case_pre_upgrade_first() {
  render --is-upgrade --set backup.enabled=true --set backup.preUpgrade.enabled=true
  [ -z "$(doc Job "$full-db-backup-pre-upgrade")" ] || fail "no hook Job when the backup volume did not exist"
  hasnt "$(cat "$out")" "helm.sh/hook"
  cp -R "$chart/." "$notes_dir/"
  # NOTES.txt is not a manifest, so helm template cannot show it. A copy in a define, quoted
  # into a ConfigMap value, renders the same text and a template error fails the render.
  { echo '{{- define "notes-copy" -}}'; cat "$notes_dir/templates/NOTES.txt"; echo '{{- end }}'; } >"$notes_dir/templates/_notes-copy.tpl"
  printf 'kind: ConfigMap\ndata:\n  notes: {{ include "notes-copy" . | quote }}\n' >"$notes_dir/templates/notes-copy.yaml"
  helm template "$release" "$notes_dir" "${jwt[@]}" --is-upgrade --set backup.enabled=true --set backup.preUpgrade.enabled=true \
    --show-only templates/notes-copy.yaml >"$out" 2>&1 \
    || { cat "$out" >&2; fail "the NOTES render failed"; }
  has "$(cat "$out")" "WARNING: No pre-upgrade backup was taken: the backup volume or scripts did not exist before this upgrade. The next upgrade takes one."
}

# Names of the Jobs and CronJobs in $out, one per line: "<kind> <name>".
job_names() {
  awk '
    /^---$/ { kind = ""; in_meta = 0; next }
    /^kind: (Job|CronJob)$/ { kind = $2 }
    /^metadata:/ { in_meta = 1; next }
    in_meta && /^  name: / { if (kind != "") print kind, $2; in_meta = 0 }
  ' "$out"
}

case_long_name() {
  # A fullname over 32 characters is shortened with a hash in the backup object names, so
  # that a CronJob name stays within 52 and a Job name within 63 characters. The second name
  # has a dash as its 23rd character, which the helper trims (trimSuffix "-").
  check_long_name a23456789012345678901234567890123456789012345678901234567890123
  check_long_name a234567890123456789012-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
}

check_long_name() { # fullnameOverride of 63 characters
  local long=$1
  [ "${#long}" = 63 ] || fail "the fixture name must have 63 characters"
  render --set fullnameOverride="$long" --set backup.enabled=true --set backup.preUpgrade.enabled=true
  local hash base kind name value n
  hash=$(printf %s "$long" | { sha256sum 2>/dev/null || shasum -a 256; } | cut -c1-8)
  base="${long:0:23}"
  base="${base%-}-$hash"
  n=0
  while read -r kind name; do
    n=$((n + 1))
    case "$kind" in
      CronJob) [ "${#name}" -le 52 ] || fail "CronJob name $name has ${#name} characters, the limit is 52" ;;
      *) [ "${#name}" -le 63 ] || fail "Job name $name has ${#name} characters, the limit is 63" ;;
    esac
  done < <(job_names)
  [ "$n" = 3 ] || fail "want a CronJob, the pre-upgrade Job and the bind Job, got $n"
  [ -n "$(doc CronJob "$base-db-backup")" ] || fail "no CronJob $base-db-backup"
  [ -n "$(doc Job "$base-db-backup-pre-upgrade")" ] || fail "no Job $base-db-backup-pre-upgrade"
  [ -n "$(doc Job "$base-db-backup-bind-1")" ] || fail "no Job $base-db-backup-bind-1"
  [ -n "$(doc ConfigMap "$base-db-scripts")" ] || fail "no ConfigMap $base-db-scripts"
  [ -n "$(doc PersistentVolumeClaim "$base-db-backup")" ] || fail "no PVC $base-db-backup"
  has "$(doc NetworkPolicy "$long-mysql")" "app.kubernetes.io/name: $base-db-backup"
  has "$(doc CronJob "$base-db-backup")" "app.kubernetes.io/name: $base-db-backup"
  has "$(doc CronJob "$base-db-backup")" "claimName: $base-db-backup"
  # Every backup label value is at most 63 characters (the other objects keep their names).
  while read -r value; do
    [ "${#value}" -le 63 ] || fail "label value $value has ${#value} characters, the limit is 63"
  done < <(grep -E '^ *app\.kubernetes\.io/[a-z-]+: .*db-' "$out" | sed -e 's/^[^:]*: *//' -e 's/"//g')
  # The restore script derives its Job names from the CronJob name: base plus 26 characters.
  [ "$((${#base} + 26))" -le 63 ] || fail "restore Job names would be too long"
}

case_instance_label() {
  # k8s-db-restore.sh finds the CronJob by these two labels.
  render --set backup.enabled=true
  local cj
  cj=$(doc CronJob "$full-db-backup")
  has "$cj" "app.kubernetes.io/instance: $release"
  has "$cj" "app.kubernetes.io/component: db-backup"
}

case_extraenv_dbname() {
  # The backend's explicit env entries win over its ConfigMap; the backup pods must use the same.
  local vals="$notes_dir/extraenv-dbname.yaml" cj name_block
  printf 'backend:\n  extraEnv:\n    - name: DB_NAME\n      value: other\n' >"$vals"
  render --set backup.enabled=true --set backup.preUpgrade.enabled=true -f "$vals"
  cj=$(doc CronJob "$full-db-backup")
  name_block=$(awk '/- name: DB_NAME$/{f=1;print;next} f&&/- name:/{exit} f{print}' <<<"$cj")
  has "$name_block" "value: other"
  hasnt "$name_block" "configMapKeyRef"
  # The other variables keep their references.
  has "$cj" "key: DB_HOST"
  has "$(doc Job "$full-db-backup-pre-upgrade")" "value: other"
}

case_extraenv_password_valuefrom() {
  local vals="$notes_dir/extraenv-pw.yaml" cj pw_block
  cat >"$vals" <<'YAML'
backend:
  extraEnv:
    - name: DB_PASSWORD
      valueFrom:
        secretKeyRef:
          name: my-db-secret
          key: pw
YAML
  render --set backup.enabled=true -f "$vals"
  cj=$(doc CronJob "$full-db-backup")
  pw_block=$(awk '/- name: DB_PASSWORD$/{f=1;print;next} f&&/- name:/{exit} f{print}' <<<"$cj")
  has "$pw_block" "name: my-db-secret"
  has "$pw_block" "key: pw"
  hasnt "$pw_block" "key: DB_PASSWORD"
  has "$cj" "key: DB_HOST"
}

# env_block <doc> <name>: the env entry of a variable (from its "- name:" line to the next entry).
env_block() {
  awk -v n="$2" '$0 ~ "^ *- name: " n "$" {f=1; print; next} f && /^ *- name:/ {exit} f {print}' <<<"$1"
}

# check_podspec <doc> <label>: the checks that CronJob and hook Job share (criterion 18).
check_podspec() {
  local d=$1 what=$2 kind=$3
  awk '/name: BACKUP_KIND/{s=1;next} s&&/value: "'"$kind"'"/{f=1} {s=0} END{exit !f}' <<<"$d" || fail "$what: BACKUP_KIND must be $kind"
  has "$(env_block "$d" KEEP_DAILY)" 'value: "7"'
  has "$(env_block "$d" KEEP_WEEKLY)" 'value: "4"'
  has "$(env_block "$d" KEEP_PRE_UPGRADE)" 'value: "5"'
  has "$d" "mountPath: /scripts"
  has "$d" "mountPath: /backups"
  has "$d" "mountPath: /tmp"
  awk '/mountPath: \/scripts/{s=1;next} s&&/readOnly: true/{f=1} {s=0} END{exit !f}' <<<"$d" || fail "$what: /scripts must be read-only"
  has "$d" "readOnlyRootFilesystem: true"
  has "$d" "- name: regcred"
}

case_podspec() {
  local vals="$notes_dir/pullsecret.yaml"
  printf 'global:\n  imagePullSecrets:\n    - name: regcred\n' >"$vals"
  render --set backup.enabled=true --set backup.preUpgrade.enabled=true -f "$vals"
  check_podspec "$(doc CronJob "$full-db-backup")" "CronJob" scheduled
  has "$(doc CronJob "$full-db-backup")" "concurrencyPolicy: Forbid"
  check_podspec "$(doc Job "$full-db-backup-pre-upgrade")" "hook Job" pre-upgrade
  has "$(doc Job "$full-db-backup-bind-1")" "- name: regcred"
  render --set backup.enabled=true --set backup.preUpgrade.enabled=true --set backup.persistence.existingClaim=my-claim -f "$vals"
  check_podspec "$(doc Job "$full-db-backup-pre-upgrade")" "hook Job with existingClaim" pre-upgrade
  has "$(doc Job "$full-db-backup-pre-upgrade")" "claimName: my-claim"
}

case_external_db_optional() {
  # An external database may rely on the backend defaults for DB_USER and DB_NAME.
  render --set mysql.enabled=false --set backend.env.DB_HOST=db.example.com --set backup.enabled=true --set backup.preUpgrade.enabled=true
  local d v
  for d in "$(doc CronJob "$full-db-backup")" "$(doc Job "$full-db-backup-pre-upgrade")"; do
    for v in DB_USER DB_NAME; do
      has "$(env_block "$d" "$v")" "optional: true"
    done
  done
}

case_deadline_env() {
  render --set backup.enabled=true --set backup.preUpgrade.enabled=true --set backup.activeDeadlineSeconds=7200
  local d
  for d in "$(doc CronJob "$full-db-backup")" "$(doc Job "$full-db-backup-pre-upgrade")"; do
    awk '/name: BACKUP_DEADLINE_SECONDS/{s=1;next} s&&/value: "7200"/{f=1} {s=0} END{exit !f}' <<<"$d" \
      || fail "the backup pods need the env BACKUP_DEADLINE_SECONDS=7200"
  done
}

case_bad_values() {
  local args msg
  for args in "backup.activeDeadlineSeconds=59|activeDeadlineSeconds" "backup.schedule=|schedule" "backup.persistence.size=ten|size" "backup.persistence.size=10GB|size" "backup.persistence.size=10K|size" "backup.persistence.size=10g|size" "backup.persistence.size=1e1.5|size" "backup.persistence.size=1e.5|size" "backup.persistence.size=1e|size"; do
    msg=${args#*|}
    if helm template "$release" "$chart" "${jwt[@]}" --set backup.enabled=true --set "${args%|*}" >"$out" 2>&1; then
      fail "${args%|*} must fail the render"
    fi
    grep -q "$msg" "$out" || { cat "$out" >&2; fail "the failure must name $msg"; }
  done
  render --set backup.enabled=true --set backup.persistence.size=1.5Ti --set backup.activeDeadlineSeconds=60
  # Valid Kubernetes quantities: binary and decimal suffixes, an exponent, a leading dot.
  local size
  for size in 10Gi 500M 1e9 2E3 .5Gi 1e+9 5.; do
    render --set backup.enabled=true --set-string "backup.persistence.size=$size"
  done
}

main() {
  local c
  for c in default enabled existing_claim image_tag external_db external_secrets bad_retention timezone pre_upgrade pre_upgrade_off pre_upgrade_first long_name instance_label extraenv_dbname extraenv_password_valuefrom podspec external_db_optional deadline_env bad_values; do
    case_name=${c//_/-}
    "case_$c"
    echo "PASS $case_name"
  done
}
case_name=""
main
