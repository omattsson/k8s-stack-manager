# Backup and Restore

How to back up the database of K8s Stack Manager and restore it. The Helm chart can run the backups for you. This page also covers external databases and local development.

## 1. What a backup contains

A backup is a `mysqldump` of the whole application database, compressed with gzip. It holds all tables, the routines, the triggers and the events.

The dump contains password hashes, hashed refresh tokens, audit logs, and deploy logs with snapshots of the values. Protect a backup like the database itself. The stored cluster credentials are encrypted with `KUBECONFIG_ENCRYPTION_KEY` (see [The encryption key](#4-the-encryption-key)).

A backup file is named `<DB_NAME>-<kind>-<YYYYMMDDTHHMMSSZ>.sql.gz`. The time is UTC. The kind is `scheduled` or `pre-upgrade`. The dump has no database name in it, so it restores into a database with any name.

## 2. Turn on backups

Backups are off by default. Turn them on in your values file:

```yaml
backup:
  enabled: true
```

The chart then creates:

- a CronJob that makes a backup every day at 02:00 (`backup.schedule`, with `backup.timeZone` empty for the controller default, usually UTC);
- a PersistentVolumeClaim of 10Gi (`backup.persistence.size`), or your own claim in `backup.persistence.existingClaim`;
- a ConfigMap with the backup and restore scripts;
- a small Job `<fullname>-db-backup-bind-<revision>` that mounts the new volume once and exits. On a StorageClass with `WaitForFirstConsumer` the volume stays `Pending` until a pod uses it, and `helm upgrade --wait` fails while a volume is `Pending`. Helm makes a new Job on each revision, and Kubernetes removes the finished one after 5 minutes. The chart makes no such Job when you set `backup.persistence.existingClaim`.

The names of these objects start with the chart's full name (`<fullname>-db-backup`). When the full name is longer than 32 characters (a long release name), the chart shortens the name in these objects and adds a hash of the full name to it, so that the CronJob and Job names stay within the Kubernetes limits. `kubectl get cronjob -l app.kubernetes.io/component=db-backup` shows the real names. `scripts/k8s-db-restore.sh` finds them by label, so you need not know them. Use the real name wherever this page says `<fullname>-db-backup`.

The backup pod uses the MySQL image of the chart (`mysql.image`). Set `backup.image.repository` and `backup.image.tag` to use another one.

Retention of the scheduled backups (`backup.retention`):

- `daily: 7` keeps the 7 newest backups;
- `weekly: 4` also keeps the newest backup of each of the last 4 weeks (ISO weeks);
- `preUpgrade: 5` keeps the 5 newest pre-upgrade backups.

The volume has the annotation `helm.sh/resource-policy: keep`. It stays after `helm uninstall`, with all backups on it. Delete it yourself when you no longer need it.

The volume is `ReadWriteOnce`. Backups and restores use the same volume. If two of them run at the same time on different nodes, one cannot start and waits for the other. A hook Job that cannot start fails the upgrade when Helm reaches its `--timeout`. Do not run a restore while a backup or an upgrade is running.

The bind Job and the pre-upgrade hook Job mount this volume too. If a backup runs on another node when one of them starts, it cannot start and waits until the backup ends or the Job reaches its deadline (600 s for the bind Job, `backup.activeDeadlineSeconds` for the hook Job). The bind Job fails the upgrade then, and so does the hook Job. Run the upgrade at a time when no backup runs, or run it again once the backup is done. The chart makes no bind Job when it finds the chart-made volume `Bound` while it renders (`helm upgrade`); `helm template` has no cluster to ask and still renders it.

### Watch the backups

A failed backup does not alert you. The CronJob keeps the 3 newest failed Jobs (`failedJobsHistoryLimit`). Look at them now and then, or alert on them:

```bash
kubectl -n stack-manager get jobs -l app.kubernetes.io/component=db-backup
kubectl -n stack-manager get cronjob -l app.kubernetes.io/component=db-backup
```

The first command lists the scheduled and the pre-upgrade backup Jobs. The list and restore Jobs of `scripts/k8s-db-restore.sh` carry `app.kubernetes.io/component=db-list` and `db-restore`, so they are not in it.

A full volume makes every later backup fail until you free space or make the volume larger (`backup.persistence.size`). Check the free space of the volume from time to time. With kube-state-metrics, alert on failed backup Jobs by name, since it does not put Job labels on its Job metrics by default. The names start with the name of the backup CronJob, which the second command above prints (with a long release name the chart shortens it, so do not build it from the release name). The CronJob names its Jobs `<cronjob>-<number>`, and the pre-upgrade Job is `<cronjob>-pre-upgrade`. Put the real CronJob name in place of `<cronjob>`:

```promql
kube_job_failed{namespace="stack-manager", condition="true", job_name=~"<cronjob>-([0-9]+|pre-upgrade)"} > 0
```

`kube_job_failed{condition="true"}` is set only when the whole Job failed. `kube_job_status_failed` counts failed Pods, so it would also fire when the first try fails and the retry succeeds. The pattern leaves out the bind Job (`<cronjob>-bind-<n>`) and the list and restore Jobs.

### Argo CD and Flux

- **First sync.** If you turn on `backup.enabled` and `backup.preUpgrade.enabled` in the same sync that makes the stack, Argo CD runs the `PreSync` hook before the volume exists, and the hook Job cannot start. Sync once with only `backup.enabled=true`, and turn on `backup.preUpgrade.enabled` in the next sync. Flux has the same problem when its first release turns on both: turn on `backup.preUpgrade.enabled` in a later change.
- **Self-heal during a restore.** `scripts/k8s-db-restore.sh` scales the backend to 0 and suspends the CronJob. Self-heal of Argo CD (or the reconcile of Flux) can scale the backend up again while the restore runs, and then the restore refuses to go on or runs against a live backend. Pause the sync of the application (turn off automated sync, or suspend the Flux release) before the restore, and turn it on again after you have checked the result.

## 3. Before an upgrade

Set this to take a backup before each `helm upgrade`:

```yaml
backup:
  enabled: true
  preUpgrade:
    enabled: true
```

The chart then runs a Helm `pre-upgrade` hook Job. It makes a backup of kind `pre-upgrade` and the upgrade goes on only if the backup works. If the backup fails, the upgrade stops and nothing changes. The Job has no retries.

Helm waits for the hook Job within `--timeout`, and the default is 5 minutes. Give `helm upgrade` a longer timeout than the dump needs:

```bash
helm upgrade stack-manager k8s-stack-manager/k8s-stack-manager \
  --namespace stack-manager --values stack-manager-values.yaml --timeout 30m
```

The Job stops after `backup.activeDeadlineSeconds` (3600 s by default).

On the first upgrade that turns backups on, no backup is taken before the upgrade. The volume and the scripts do not exist yet, and the hook runs before the chart creates them. The notes after the upgrade print this warning:

```text
WARNING: No pre-upgrade backup was taken: the backup volume or scripts did not exist before this upgrade. The next upgrade takes one.
```

If you need a backup of the current state before that upgrade, take one by hand. For the bundled MySQL, run this (the database name is `mysql.auth.database`, `app` by default; the password comes from the environment of the MySQL pod):

```bash
(
  set -o pipefail
  umask 077
  kubectl -n stack-manager exec deploy/stack-manager-k8s-stack-manager-mysql -- \
    sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysqldump -uroot --single-transaction --routines --triggers --events --no-tablespaces --set-gtid-purged=OFF --default-character-set=utf8mb4 app' |
    gzip -6 > stack-manager-manual-backup.sql.gz
) || { rm -f stack-manager-manual-backup.sql.gz; echo "dump failed" >&2; }
```

`mysqldump` runs in the pod and writes plain SQL to the output. `gzip` runs on your computer. With `pipefail`, a failed `mysqldump` fails the command (`kubectl exec` passes the exit code of the remote command through), so you do not keep a valid gzip file of a cut dump. The file is readable by you only. The password stays in the pod.

This works only for the bundled MySQL. With an external database, take a snapshot with your database provider instead. Another way is to turn on `backup.enabled` in a first upgrade and `backup.preUpgrade.enabled` in the next one.

## 4. The encryption key

Kubeconfigs, registry passwords and notification channel secrets are stored encrypted with `KUBECONFIG_ENCRYPTION_KEY` (`backend.secrets.KUBECONFIG_ENCRYPTION_KEY`). A backup holds them encrypted. Without the key they are useless.

- Keep a copy of the key apart from the backups, for example in your secret store.
- Restore with the same key. A restore never changes the key. Do not replace it when you restore.

## 5. Restore on Kubernetes

Use `scripts/k8s-db-restore.sh`. It needs `bash` and `kubectl`. List the backups:

```bash
scripts/k8s-db-restore.sh -n stack-manager -r stack-manager --list
```

Restore one of them:

```bash
scripts/k8s-db-restore.sh -n stack-manager -r stack-manager \
  --backup k8s-stack-manager-scheduled-20261205T020000Z.sql.gz
```

`--deadline <seconds>` sets the time limit of the restore Job (`activeDeadlineSeconds`). Without it the Job keeps the limit of the backup CronJob (`backup.activeDeadlineSeconds`, 3600 s by default), and the script prints one line before the restore that names that limit. Use `--deadline` when a restore of a large database needs more time than a backup. A Job that reaches its deadline is stopped in the middle of the load and leaves a partly loaded database, so set it high enough:

```bash
scripts/k8s-db-restore.sh -n stack-manager -r stack-manager \
  --backup k8s-stack-manager-scheduled-20261205T020000Z.sql.gz --deadline 14400
```

`-n` is the namespace and `-r` is the Helm release. The script finds the backup CronJob by its labels (the release and `app.kubernetes.io/component=db-backup`) and names its Jobs after it. When more than one CronJob matches, it lists them and exits with 2. It finds the backend by the chart's full name (`<release>-k8s-stack-manager`, or the release name if it already contains `k8s-stack-manager`). If your chart uses another name, add `--fullname <name>`. The script asks you to type the file name to confirm. `--yes` skips the question.

What the script does:

1. Starts a Job that lists the backup volume, and checks that the file is on it. If it is not, the script stops with exit 2 and changes nothing. A wrong name or a file that retention has removed never takes the backend down.
2. Reads the number of replicas of the backend and saves it.
3. Suspends the backup CronJob, so that no scheduled backup runs during the restore. If a backup Job of the CronJob is not finished (it has no `Complete` or `Failed` condition yet, also while a retry after a failed Pod is pending), the script waits for it. When it does not finish within the deadline of the CronJob's Jobs (`backup.activeDeadlineSeconds`) plus 60 s, the script puts the CronJob back, changes nothing and exits with 2.
4. Scales the backend to 0 and waits until its pods are gone.
5. Starts a Job made from the backup CronJob. The Job runs `db-restore.sh` on the chosen file.
6. Waits for the Job and prints its log.
7. On success, scales the backend back to the saved number of replicas, puts the CronJob back as it was, and prints the next steps. If that last step fails, the script prints a `WARNING` with the command to run by hand, after the next steps, and exits with 1.

What `db-restore.sh` does in the Job:

1. Checks the file with `gzip -t`. If it is not a good gzip file, nothing changes (exit 2).
2. Refuses to go on while another connection uses the database (exit 3, nothing changed). It sees only the connections of the same MySQL user (`DB_USER`), unless that user has the `PROCESS` privilege. The script has scaled the backend to 0 first, so this check passes.
3. Drops all tables, views, stored routines and events of the database.
4. Loads the dump.
5. Ends the sessions (see [After a restore](#6-after-a-restore)).

If something goes wrong:

- **The load fails.** Step 3 has dropped the tables already, so the database is empty or partly loaded. Restore again from the same file or from an earlier one.
- **The Job fails before it changes anything.** The script reads the exit code of `db-restore.sh`. With exit 2 (not a usable file, or wrong usage) or exit 3 (other connections use the database) it scales the backend back to the saved number of replicas, resumes the CronJob, prints `Nothing was changed`, and exits with an error.
- **The Job fails in another way.** A restore Job does not retry by itself (`backoffLimit: 0`). The backend stays at 0 replicas and the CronJob stays suspended, so that no scheduled backup of a half-restored database replaces a good one. The message gives the command to run the restore again, and the command to resume the CronJob (`kubectl -n stack-manager patch cronjob <name> -p '{"spec":{"suspend":false}}'`) once the database is right. Because the backend has 0 replicas then, add `--replicas N` to the new run. `--replicas N` also sets the number of replicas to restore to in other cases. The script requires it when the backend already has 0 replicas.
- **The script times out.** It waits for the time in `backup.activeDeadlineSeconds` plus 60 s. After that the Job may still be running. Check it with `kubectl -n stack-manager get job` before you try again, so that two restores do not run together.
- **You press Ctrl-C.** Before the script submits the Job, it scales the backend back and resumes the CronJob. From the submission on (also when the answer of the API was lost), the backend stays at 0, the CronJob stays suspended and the Job may go on. The script prints the Job name and the commands to scale the backend back and to resume the CronJob. Run them when the Job has finished.

### Recover from a failed upgrade

When `helm upgrade` fails because the new backend version cannot migrate the database, the failing backend is what runs. A restore with `scripts/k8s-db-restore.sh` scales that same backend back up, so the failing migration runs again. Every new `helm upgrade` also takes another pre-upgrade backup, now of the half-migrated schema. `--list` shows these first, and with `backup.retention.preUpgrade: 5`, five retries remove the only good dump. Do this instead:

1. Do not run `helm upgrade` again.
2. Roll back to the revision before the failed upgrade: `helm rollback stack-manager <previous revision> --namespace stack-manager`. See the revisions with `helm history`. A rollback runs no pre-upgrade hook, so it makes no backup. The old backend may log errors against the half-migrated schema until the restore.
3. List the backups with `scripts/k8s-db-restore.sh -n stack-manager -r stack-manager --list`. Pick the `pre-upgrade` file whose time is just before the failed upgrade. It is not always the newest file.
4. Restore it: `scripts/k8s-db-restore.sh -n stack-manager -r stack-manager --backup <that file>`. The script scales the old backend to 0, restores the database and scales it back.

Then follow [After a restore](#6-after-a-restore).

### Restore a file from outside the cluster

`k8s-db-restore.sh` restores only files on the backup volume. To restore another file, for example the manual dump from [Before an upgrade](#3-before-an-upgrade) or an off-cluster copy (see [Off-cluster copies](#8-off-cluster-copies)), put the file on the volume first.

1. Check that no backup Job runs. The volume is `ReadWriteOnce`: a pod on another node cannot mount it while a Job uses it.
2. Start a temporary pod that mounts the volume. Save this as `backup-shell.yaml`. Use the claim `<fullname>-db-backup` (or your `backup.persistence.existingClaim`) and the image of the backup pods (`mysql.image`, or `backup.image`):

   ```yaml
   apiVersion: v1
   kind: Pod
   metadata:
     name: backup-shell
   spec:
     restartPolicy: Never
     automountServiceAccountToken: false
     securityContext:
       runAsUser: 999
       runAsGroup: 999
       fsGroup: 999
       runAsNonRoot: true
       seccompProfile:
         type: RuntimeDefault
     containers:
       - name: shell
         image: mysql:8.4.13
         command: ["sleep", "3600"]
         securityContext:
           allowPrivilegeEscalation: false
           readOnlyRootFilesystem: true
           capabilities:
             drop: ["ALL"]
         volumeMounts:
           - name: backups
             mountPath: /backups
     volumes:
       - name: backups
         persistentVolumeClaim:
           claimName: stack-manager-k8s-stack-manager-db-backup
   ```

   ```bash
   kubectl -n stack-manager apply -f backup-shell.yaml
   kubectl -n stack-manager wait --for=condition=Ready pod/backup-shell --timeout=120s
   ```

3. Copy the file in. Do not use `kubectl cp`: it needs `tar` in the image. The name must match `^[A-Za-z0-9._-]+\.sql\.gz$`:

   ```bash
   kubectl -n stack-manager exec -i backup-shell -- \
     sh -c 'umask 077; cat > /backups/app-manual-20261205T101500Z.sql.gz' < stack-manager-manual-backup.sql.gz
   ```

4. Delete the pod, so the volume is free: `kubectl -n stack-manager delete pod backup-shell`.
5. Restore the file: `scripts/k8s-db-restore.sh -n stack-manager -r stack-manager --backup app-manual-20261205T101500Z.sql.gz`.

Name the file `<DB_NAME>-manual-<YYYYMMDDTHHMMSSZ>.sql.gz`, for example `app-manual-20261205T101500Z.sql.gz`, with the UTC time of the dump. The retention in `db-backup.sh` touches only `<DB_NAME>-scheduled-*` and `<DB_NAME>-pre-upgrade-*`, so a `manual` file stays until you delete it. `db-restore.sh --list` sorts by the time at the end of the name, so a file named like this appears in the right place. A name without such a time is listed by whatever follows its last `-`, which can put it at the wrong place.

## 6. After a restore

- Sessions are ended. The restore revokes every refresh token and empties the tables `ws_events` and `replica_heartbeats`. Users sign in again.
- Access tokens are not stored, so a restore cannot revoke them. They stay valid until they expire (`ACCESS_TOKEN_EXPIRATION`, 15 minutes by default). A restore also rolls back the sessions and the token blocklist to the backup time. A logout made after that time is undone until the access token of that session expires. (`JWT_EXPIRATION`, 24 hours by default, is the lifetime of the long-lived SSO CLI token, which the restore does not revoke either.) Rotate `JWT_SECRET` (`backend.secrets.JWT_SECRET`), run `helm upgrade` and restart the backend. Then the old access tokens stop working.
- Keep `KUBECONFIG_ENCRYPTION_KEY` the same (see [The encryption key](#4-the-encryption-key)).
- Users, API keys, clusters and definitions are now as they were at the time of the backup. Review the users and the API keys that were created or changed after that time.

## 7. External databases

The backup pods read `DB_HOST`, `DB_PORT`, `DB_USER` and `DB_NAME` from the ConfigMap `<fullname>-backend`, and `DB_PASSWORD` from the Secret `<fullname>-backend`. A `DB_*` entry in `backend.extraEnv` (a `value` or a `valueFrom`) replaces that reference, as it does for the backend, so that backups always use the same database as the backend. With `mysql.enabled=false` the chart sets these only if you set them:

- `backend.env.DB_HOST`, and `backend.env.DB_PORT` if the port is not 3306;
- `backend.env.DB_USER` and `backend.env.DB_NAME`, unless you use the backend defaults (`root` and `app`);
- `backend.secrets.DB_PASSWORD`, or the external secret.

The backup pods read only the ConfigMap, the Secret `<fullname>-backend` and `backend.extraEnv`. A `DB_*` key that exists only in another Secret (for example an external secret that the backend reads through `envFrom`) is not seen by them. Set such keys in `backend.env`, or as `backend.extraEnv` entries (a `secretKeyRef` works there). A `DB_USER` or `DB_NAME` that is missing falls back to the default without an error, so check that the backup file name holds the right database name.

The backup pod does not start without `DB_HOST` and `DB_PASSWORD`. The backend needs them too. `DB_USER` and `DB_NAME` are optional in the backup pod: when they are not set, the scripts use `root` and `app`, as the backend does.

Choose one of these:

- Use the snapshots or the backups of your database provider. This is often the simplest way.
- Use the CronJob of the chart. Set `backup.image.tag` to the version of your MySQL server, so that `mysqldump` and the server match. The database user needs `SELECT`, `SHOW VIEW`, `TRIGGER`, `EVENT` and `LOCK TABLES` on the database to make a dump. Upgrade note: the dump includes the events of the database, so the backup user needs `EVENT`. If your external database user was set up for an earlier backup without it, grant `EVENT` before the next backup. A restore also needs the rights to drop and create tables, views, stored routines (`CREATE ROUTINE`, `ALTER ROUTINE`) and events (`EVENT`). The user must be able to drop every routine in the database: a routine whose definer has the `SYSTEM_USER` privilege (for example `root`) cannot be dropped by a restricted user, and the restore then fails after the tables are dropped.

## 8. Off-cluster copies

The chart does not copy backups out of the cluster. A backup on the volume is lost with the cluster or the storage. Copy the files of the volume to object storage or another system with your own tooling, for example a CronJob that mounts the same volume. Because the volume is `ReadWriteOnce`, that job must run on the node that uses the volume, or at another time.

## 9. RPO and RTO

- RPO (how much data you can lose) is the time between two backups: 24 hours with the default schedule. An upgrade with `backup.preUpgrade.enabled` adds a backup point.
- RTO (how long a restore takes) depends on the size of the database. Measure it in a test restore.

## 10. Test restores

Restore a backup on a staging cluster each quarter, and check that you can sign in and that the stacks, the clusters and the definitions are there.

`make test-db-backup` tests the backup and restore scripts in CI. It tests the retention rules and a round trip of a dump and a restore against MySQL in Docker Compose.

## 11. Local development

Docker Compose has a `db-tools` service (profile `tools`) that runs the same scripts against the Compose MySQL.

```bash
make backup
make restore FILE=app-scheduled-20261205T020000Z.sql.gz
```

`make backup` writes to `backups/` (git-ignored) and applies the retention rules. It sets the kind to `scheduled`, so the files are named `<DB_NAME>-scheduled-...`. `make restore` stops the backend first, restores the file in `backups/`, and prints a reminder. `make restore` refuses (exit 3) while the backend runs on the host (`make dev-local`): stop it first, because the script cannot stop a process outside Docker. Start the backend again with `docker compose start backend`, and rotate `JWT_SECRET` in your environment.
