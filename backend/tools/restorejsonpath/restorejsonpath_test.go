package restorejsonpath

import (
	"bytes"
	"encoding/json"
	"os"
	"regexp"
	"sort"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"k8s.io/client-go/util/jsonpath"
)

const scriptPath = "../../../scripts/k8s-db-restore.sh"

// wantOccurrences is the number of jsonpath expressions in the script (the replicas lookup is
// there twice, for a Deployment and for a Rollout). A change of the script must change this
// number and the table below.
const wantOccurrences = 8

// Expressions of the script, as the script passes them to kubectl.
const (
	exprCronJobNames   = `{range .items[*]}{.metadata.name}{"\n"}{end}`
	exprJobStatus      = `{.status.succeeded},{.status.failed}`
	exprSuspend        = `{.spec.suspend}`
	exprCronDeadline   = `{.spec.jobTemplate.spec.activeDeadlineSeconds}`
	exprJobsOfCronJob  = `{range .items[*]}{.metadata.ownerReferences[*].name}|{range .status.conditions[?(@.status=="True")]}{.type},{end}{"\n"}{end}`
	exprReplicas       = `{.spec.replicas}`
	exprPodExitCode    = `{.items[0].status.containerStatuses[0].state.terminated.exitCode}`
	jsonpathArgPattern = `'jsonpath=([^']*)'`
)

// scriptExpressions reads every '...jsonpath=<expression>' argument of the script.
func scriptExpressions(t *testing.T) []string {
	t.Helper()
	src, err := os.ReadFile(scriptPath)
	require.NoError(t, err)
	var out []string
	for _, m := range regexp.MustCompile(jsonpathArgPattern).FindAllStringSubmatch(string(src), -1) {
		out = append(out, m[1])
	}
	// Every "jsonpath=" in the script must be a single-quoted argument that the pattern finds;
	// another form would be neither tested nor counted.
	assert.Equal(t, strings.Count(string(src), "jsonpath="), len(out), "a jsonpath= in the script is not a single-quoted argument")
	for _, e := range out {
		assert.NotContains(t, e, "$", "the shell would expand a $ in double quotes; keep expressions free of it")
	}
	return out
}

// run evaluates an expression as kubectl does: AllowMissingKeys(true), the object as decoded JSON.
func run(t *testing.T, expr, fixture string) (string, error) {
	t.Helper()
	var data interface{}
	require.NoError(t, json.Unmarshal([]byte(fixture), &data), "fixture is not JSON")
	jp := jsonpath.New("restore").AllowMissingKeys(true)
	require.NoError(t, jp.Parse(expr))
	var buf bytes.Buffer
	err := jp.Execute(&buf, data)
	return buf.String(), err
}

func TestScriptExpressionsAreCovered(t *testing.T) {
	t.Parallel()

	found := scriptExpressions(t)
	assert.Len(t, found, wantOccurrences, "the number of jsonpath expressions in the script changed: update wantOccurrences and the table")

	covered := map[string]bool{}
	for _, c := range cases {
		covered[c.expr] = true
	}
	seen := map[string]bool{}
	for _, e := range found {
		seen[e] = true
		assert.True(t, covered[e], "no test case for the expression in the script: %s", e)
	}
	var stale []string
	for e := range covered {
		if !seen[e] {
			stale = append(stale, e)
		}
	}
	sort.Strings(stale)
	assert.Empty(t, stale, "test cases for expressions that are not in the script")
}

type testCase struct {
	name    string
	expr    string
	fixture string
	want    string
	wantErr bool
}

var cases = []testCase{
	// get cronjob -l ...: names of the backup CronJobs, one per line
	{"cronjobs/two", exprCronJobNames, `{"kind":"CronJobList","items":[
		{"metadata":{"name":"rel-k8s-stack-manager-db-backup"}},
		{"metadata":{"name":"other-db-backup"}}]}`, "rel-k8s-stack-manager-db-backup\nother-db-backup\n", false},
	{"cronjobs/empty", exprCronJobNames, `{"kind":"CronJobList","items":[]}`, "", false},

	// get job/<name>: <succeeded>,<failed>
	{"status/succeeded", exprJobStatus, `{"kind":"Job","status":{"succeeded":1,"conditions":[{"type":"SuccessCriteriaMet","status":"True"},{"type":"Complete","status":"True"}]}}`, "1,", false},
	{"status/failed", exprJobStatus, `{"kind":"Job","status":{"failed":1,"conditions":[{"type":"FailureTarget","status":"True"},{"type":"Failed","status":"True"}]}}`, ",1", false},
	{"status/running", exprJobStatus, `{"kind":"Job","status":{"active":1,"startTime":"2026-12-05T02:00:00Z"}}`, ",", false},
	{"status/empty", exprJobStatus, `{"kind":"Job","status":{}}`, ",", false},
	{"status/absent", exprJobStatus, `{"kind":"Job"}`, ",", false},
	{"status/zero", exprJobStatus, `{"kind":"Job","status":{"succeeded":0,"failed":0}}`, "0,0", false},

	// get cronjob/<name>: spec.suspend
	{"suspend/true", exprSuspend, `{"kind":"CronJob","spec":{"suspend":true,"schedule":"0 2 * * *"}}`, "true", false},
	{"suspend/false", exprSuspend, `{"kind":"CronJob","spec":{"suspend":false}}`, "false", false},
	{"suspend/absent", exprSuspend, `{"kind":"CronJob","spec":{"schedule":"0 2 * * *"}}`, "", false},

	// get cronjob/<name>: the deadline of its Jobs
	{"deadline/set", exprCronDeadline, `{"kind":"CronJob","spec":{"jobTemplate":{"spec":{"activeDeadlineSeconds":3600,"backoffLimit":1}}}}`, "3600", false},
	{"deadline/absent", exprCronDeadline, `{"kind":"CronJob","spec":{"jobTemplate":{"spec":{"backoffLimit":1}}}}`, "", false},

	// get jobs: <owner names>|<True condition types>, per Job
	{"jobs/mixed", exprJobsOfCronJob, `{"kind":"JobList","items":[
		{"metadata":{"name":"b-1","ownerReferences":[{"kind":"CronJob","name":"rel-db-backup"}]},
		 "status":{"succeeded":1,"conditions":[{"type":"SuccessCriteriaMet","status":"True"},{"type":"Complete","status":"True"}]}},
		{"metadata":{"name":"b-2","ownerReferences":[{"kind":"CronJob","name":"rel-db-backup"}]},
		 "status":{"failed":1,"conditions":[{"type":"FailureTarget","status":"True"},{"type":"Failed","status":"True"}]}},
		{"metadata":{"name":"b-3","ownerReferences":[{"kind":"CronJob","name":"rel-db-backup"}]},
		 "status":{"active":1,"conditions":[{"type":"Suspended","status":"False"}]}},
		{"metadata":{"name":"b-4","ownerReferences":[{"kind":"CronJob","name":"rel-db-backup"}]},
		 "status":{"conditions":[{"type":"FailureTarget","status":"True"}]}},
		{"metadata":{"name":"manual"}},
		{"metadata":{"name":"two","ownerReferences":[{"name":"a"},{"name":"b"}]},"status":{"conditions":[{"type":"Failed","status":"True"}]}}]}`,
		"rel-db-backup|SuccessCriteriaMet,Complete,\n" +
			"rel-db-backup|FailureTarget,Failed,\n" +
			"rel-db-backup|\n" +
			"rel-db-backup|FailureTarget,\n" +
			"|\n" +
			"a b|Failed,\n", false},
	{"jobs/empty", exprJobsOfCronJob, `{"kind":"JobList","items":[]}`, "", false},

	// get deployment/<name> and get rollout.argoproj.io/<name>: spec.replicas
	{"replicas/deployment", exprReplicas, `{"kind":"Deployment","spec":{"replicas":3,"selector":{}}}`, "3", false},
	{"replicas/deployment-zero", exprReplicas, `{"kind":"Deployment","spec":{"replicas":0}}`, "0", false},
	{"replicas/rollout", exprReplicas, `{"apiVersion":"argoproj.io/v1alpha1","kind":"Rollout","spec":{"replicas":2}}`, "2", false},
	{"replicas/absent", exprReplicas, `{"kind":"Deployment","spec":{"selector":{}}}`, "", false},

	// get pods -l job-name=<job>: exit code of the first container of the first Pod
	{"exitcode/3", exprPodExitCode, `{"kind":"PodList","items":[{"status":{"containerStatuses":[{"name":"db-restore","state":{"terminated":{"exitCode":3,"reason":"Error"}}}]}}]}`, "3", false},
	{"exitcode/0", exprPodExitCode, `{"kind":"PodList","items":[{"status":{"containerStatuses":[{"state":{"terminated":{"exitCode":0,"reason":"Completed"}}}]}}]}`, "0", false},
	{"exitcode/running", exprPodExitCode, `{"kind":"PodList","items":[{"status":{"containerStatuses":[{"state":{"running":{"startedAt":"2026-12-05T02:00:00Z"}}}]}}]}`, "", false},
	{"exitcode/pending", exprPodExitCode, `{"kind":"PodList","items":[{"status":{"phase":"Pending"}}]}`, "", false},
	// No Pod: kubectl fails (index out of range), and the script retries and then takes the safe path.
	{"exitcode/no-pod", exprPodExitCode, `{"kind":"PodList","items":[]}`, "", true},
}

func TestExpressionsAgainstFixtures(t *testing.T) {
	t.Parallel()

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			got, err := run(t, tc.expr, tc.fixture)
			if tc.wantErr {
				assert.Error(t, err)
			} else {
				assert.NoError(t, err)
			}
			assert.Equal(t, tc.want, got)
		})
	}
}
