package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"backend/internal/cluster"
	"backend/internal/database"
	"backend/internal/helm"
	"backend/internal/models"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// teamStackEnv holds the repositories of the team tests (#120). Teams "a" and
// "b" exist; "gone" is an ID of a team that was deleted.
type teamStackEnv struct {
	teams   *MockTeamRepository
	insts   *MockStackInstanceRepository
	defs    *MockStackDefinitionRepository
	tmpls   *MockStackTemplateRepository
	tcharts *MockTemplateChartConfigRepository
	charts  *MockChartConfigRepository
	a, b    string
}

func newTeamStackEnv(t *testing.T) *teamStackEnv {
	t.Helper()
	e := &teamStackEnv{
		teams:   NewMockTeamRepository(),
		insts:   NewMockStackInstanceRepository(),
		defs:    NewMockStackDefinitionRepository(),
		tmpls:   NewMockStackTemplateRepository(),
		tcharts: NewMockTemplateChartConfigRepository(),
		charts:  NewMockChartConfigRepository(),
	}
	e.a = seedTeam(t, e.teams, "team-a", nil)
	e.b = seedTeam(t, e.teams, "team-b", nil)
	return e
}

// id turns a team alias into an ID. "" stays "".
func (e *teamStackEnv) id(alias string) string {
	switch alias {
	case "a":
		return e.a
	case "b":
		return e.b
	case "gone":
		return "gone-team-id"
	}
	return alias
}

// ptr returns a pointer to the team ID of the alias, or nil for "".
func (e *teamStackEnv) ptr(alias string) *string {
	if alias == "" {
		return nil
	}
	return ptr(e.id(alias))
}

// join makes the user a member of each aliased team.
func (e *teamStackEnv) join(t *testing.T, userID string, aliases ...string) {
	t.Helper()
	for _, a := range aliases {
		_, err := e.teams.AddMember(context.Background(), e.id(a), userID)
		require.NoError(t, err)
	}
}

// body builds a JSON object from fields (the inside of the braces) and the
// team_id alias: "" omits the field, "null" sends null, "-" sends "".
func (e *teamStackEnv) body(fields, sent string) string {
	sep := ""
	if fields != "" {
		sep = ","
	}
	switch sent {
	case "":
		return "{" + fields + "}"
	case "null":
		return "{" + fields + sep + `"team_id":null}`
	case "-":
		return "{" + fields + sep + `"team_id":""}`
	}
	return "{" + fields + sep + `"team_id":"` + e.id(sent) + `"}`
}

func teamIDOf(t *testing.T, raw []byte) (teamID, teamName string) {
	t.Helper()
	var v struct {
		TeamID   *string `json:"team_id"`
		TeamName string  `json:"team_name"`
	}
	require.NoError(t, json.Unmarshal(raw, &v), string(raw))
	if v.TeamID != nil {
		teamID = *v.TeamID
	}
	return teamID, v.TeamName
}

func wantTeam(e *teamStackEnv, got *string, alias string) bool {
	if alias == "" {
		return got == nil
	}
	return got != nil && *got == e.id(alias)
}

func (e *teamStackEnv) instanceRouter(callerID, role string, extra ...gin.HandlerFunc) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set("userID", callerID)
		c.Set("username", "alice")
		c.Set("role", role)
		c.Next()
	})
	r.Use(extra...)
	overrides, branches := NewMockValueOverrideRepository(), NewMockChartBranchOverrideRepository()
	h := NewInstanceHandler(e.insts, overrides, branches, e.defs, e.charts, e.tmpls, e.tcharts,
		helm.NewValuesGenerator(), NewMockUserRepository(), 0).WithTeams(e.teams)
	h.txRunner = &mockHandlerTxRunner{repos: database.TxRepos{
		StackInstance: e.insts, ValueOverride: overrides, BranchOverride: branches,
	}}
	g := r.Group("/api/v1/stack-instances")
	g.GET("", h.ListInstances)
	g.POST("", h.CreateInstance)
	g.GET("/:id", h.GetInstance)
	g.PUT("/:id", h.UpdateInstance)
	g.POST("/:id/clone", h.CloneInstance)
	g.GET("/compare", h.CompareInstances)
	return r
}

func (e *teamStackEnv) definitionRouter(callerID, role string, extra ...gin.HandlerFunc) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(injectAuthContext(callerID, role))
	r.Use(extra...)
	h := NewDefinitionHandler(e.defs, e.charts, e.insts, e.tmpls, e.tcharts).WithTeams(e.teams)
	h.txRunner = &mockHandlerTxRunner{repos: database.TxRepos{StackDefinition: e.defs, ChartConfig: e.charts}}
	g := r.Group("/api/v1/stack-definitions")
	g.GET("", h.ListDefinitions)
	g.POST("", h.CreateDefinition)
	g.POST("/import", h.ImportDefinition)
	g.GET("/:id", h.GetDefinition)
	g.PUT("/:id", h.UpdateDefinition)
	return r
}

func (e *teamStackEnv) templateRouter(callerID, role string, extra ...gin.HandlerFunc) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(injectAuthContext(callerID, role))
	r.Use(extra...)
	h := NewTemplateHandler(e.tmpls, e.tcharts, e.defs, e.charts).WithTeams(e.teams)
	versions := newWorkingCopyReleaseRepo(e.tmpls, e.tcharts)
	h.versionRepo = versions
	h.txRunner = &mockHandlerTxRunner{repos: database.TxRepos{
		StackTemplate: e.tmpls, TemplateChart: e.tcharts, TemplateVersion: versions,
		StackDefinition: e.defs, ChartConfig: e.charts,
	}}
	g := r.Group("/api/v1/templates")
	g.GET("", h.ListTemplates)
	g.POST("", h.CreateTemplate)
	g.GET("/:id", h.GetTemplate)
	g.PUT("/:id", h.UpdateTemplate)
	g.POST("/:id/instantiate", h.InstantiateTemplate)
	g.POST("/:id/clone", h.CloneTemplate)
	return r
}

func (e *teamStackEnv) quickDeployRouter(t *testing.T, callerID string) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set("userID", callerID)
		c.Set("username", "alice")
		c.Set("role", "user")
		c.Next()
	})
	overrides, branches := NewMockValueOverrideRepository(), NewMockChartBranchOverrideRepository()
	mgr := newTestManager(e.insts, NewMockDeploymentLogRepository())
	h, err := NewQuickDeployHandler(e.tmpls, e.tcharts, e.defs, e.charts, e.insts, branches, overrides,
		helm.NewValuesGenerator(), mgr, NewMockUserRepository(), nil, NewMockAuditLogRepository(),
		&MockBroadcastSender{}, cluster.NewRegistryForTest("test-cluster", nil, &noopHelmExecutor{}), nil, 0,
		&mockHandlerTxRunner{repos: database.TxRepos{
			StackDefinition: e.defs, ChartConfig: e.charts, StackInstance: e.insts,
			ValueOverride: overrides, BranchOverride: branches,
		}})
	require.NoError(t, err)
	h.WithTemplateVersions(newWorkingCopyReleaseRepo(e.tmpls, e.tcharts)).WithTeams(e.teams)
	r.POST("/api/v1/templates/:id/quick-deploy", h.QuickDeploy)
	return r
}

func (e *teamStackEnv) seedDefinition(t *testing.T, id, team string) {
	t.Helper()
	require.NoError(t, e.defs.Create(context.Background(), &models.StackDefinition{
		ID: id, Name: "shop-" + id, Description: "d", DefaultBranch: "main", OwnerID: "uid-1", TeamID: e.ptr(team),
	}))
}

func (e *teamStackEnv) seedInstance(t *testing.T, id, team string) {
	t.Helper()
	require.NoError(t, e.insts.Create(context.Background(), &models.StackInstance{
		ID: id, Name: "stack-" + id, Namespace: "stack-" + id + "-alice", OwnerID: "uid-1", StackDefinitionID: "d1",
		Branch: "main", Status: models.StackStatusDraft, TeamID: e.ptr(team),
		CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC(),
	}))
}

func (e *teamStackEnv) seedTemplate(t *testing.T, id, team string, published bool) {
	t.Helper()
	require.NoError(t, e.tmpls.Create(context.Background(), &models.StackTemplate{
		ID: id, Name: "tpl-" + id, Version: "1.0.0", OwnerID: "uid-1", IsPublished: published, TeamID: e.ptr(team),
		CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC(),
	}))
}

func TestCreateInstance_Team(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name        string
		defTeam     string
		callerTeams []string
		sent        string
		teamErr     bool
		wantStatus  int
		want        string
	}{
		{name: "definition team", defTeam: "a", wantStatus: 201, want: "a"},
		{name: "definition without team, caller in one team", callerTeams: []string{"b"}, wantStatus: 201, want: "b"},
		{name: "definition team wins over the caller team", defTeam: "a", callerTeams: []string{"b"}, wantStatus: 201, want: "a"},
		{name: "caller in no team", wantStatus: 201},
		{name: "caller in two teams", callerTeams: []string{"a", "b"}, wantStatus: 201},
		{name: "empty team_id gives no team", defTeam: "a", sent: "-", wantStatus: 201},
		{name: "explicit team wins over the definition", defTeam: "a", sent: "b", wantStatus: 201, want: "b"},
		{name: "null team_id uses the default", defTeam: "a", sent: "null", wantStatus: 201, want: "a"},
		{name: "unknown team", sent: "gone", wantStatus: 400},
		{name: "lookup error gives no team", defTeam: "a", callerTeams: []string{"b"}, teamErr: true, wantStatus: 201},
		{name: "deleted definition team uses the creator rule", defTeam: "gone", callerTeams: []string{"b"}, wantStatus: 201, want: "b"},
		{name: "deleted definition team, no creator team", defTeam: "gone", wantStatus: 201},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newTeamStackEnv(t)
			e.seedDefinition(t, "d1", tt.defTeam)
			e.join(t, "uid-1", tt.callerTeams...)
			if tt.teamErr {
				e.teams.SetError(assert.AnError)
			}
			w := teamDo(e.instanceRouter("uid-1", "user"), http.MethodPost, "/api/v1/stack-instances",
				e.body(`"stack_definition_id":"d1","name":"inst-a"`, tt.sent))
			require.Equal(t, tt.wantStatus, w.Code, w.Body.String())
			if tt.wantStatus != http.StatusCreated {
				assert.Equal(t, "Unknown team_id", teamErrMsg(t, w))
				return
			}
			got, name := teamIDOf(t, w.Body.Bytes())
			assert.Equal(t, tt.want != "", got != "")
			if tt.want != "" {
				assert.Equal(t, e.id(tt.want), got)
				if !tt.teamErr {
					assert.Equal(t, map[string]string{"a": "team-a", "b": "team-b"}[tt.want], name)
				}
			}
			stored, err := e.insts.FindByNamespace(context.Background(), "stack-inst-a-alice")
			require.NoError(t, err)
			assert.True(t, wantTeam(e, stored.TeamID, tt.want))
		})
	}
}

func TestCloneInstance_Team(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name        string
		srcTeam     string
		callerTeams []string
		sent        string
		wantStatus  int
		want        string
	}{
		{name: "keeps the source team", srcTeam: "a", wantStatus: 201, want: "a"},
		{name: "explicit team wins", srcTeam: "a", sent: "b", wantStatus: 201, want: "b"},
		{name: "empty team_id gives no team", srcTeam: "a", sent: "-", wantStatus: 201},
		{name: "deleted source team gives no team", srcTeam: "gone", callerTeams: []string{"b"}, wantStatus: 201},
		{name: "no source team and no creator rule", callerTeams: []string{"b"}, wantStatus: 201},
		{name: "unknown team", srcTeam: "a", sent: "gone", wantStatus: 400},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newTeamStackEnv(t)
			e.seedInstance(t, "src", tt.srcTeam)
			e.join(t, "uid-1", tt.callerTeams...)
			w := teamDo(e.instanceRouter("uid-1", "user"), http.MethodPost, "/api/v1/stack-instances/src/clone",
				e.body(`"name":"copy-a"`, tt.sent))
			require.Equal(t, tt.wantStatus, w.Code, w.Body.String())
			if tt.wantStatus != http.StatusCreated {
				assert.Equal(t, "Unknown team_id", teamErrMsg(t, w))
				return
			}
			got, _ := teamIDOf(t, w.Body.Bytes())
			assert.Equal(t, tt.want != "", got != "")
			stored, err := e.insts.FindByNamespace(context.Background(), "stack-copy-a-alice")
			require.NoError(t, err)
			assert.True(t, wantTeam(e, stored.TeamID, tt.want))
		})
	}
}

func TestQuickDeploy_Team(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name        string
		tmplTeam    string
		callerTeams []string
		sent        string
		wantStatus  int
		want        string
	}{
		{name: "template team", tmplTeam: "a", wantStatus: 202, want: "a"},
		{name: "caller rule without a template team", callerTeams: []string{"b"}, wantStatus: 202, want: "b"},
		{name: "explicit team wins", tmplTeam: "a", sent: "b", wantStatus: 202, want: "b"},
		{name: "empty team_id gives no team", tmplTeam: "a", callerTeams: []string{"b"}, sent: "-", wantStatus: 202},
		{name: "deleted template team uses the caller rule", tmplTeam: "gone", callerTeams: []string{"b"}, wantStatus: 202, want: "b"},
		{name: "no team at all", wantStatus: 202},
		{name: "unknown team", tmplTeam: "a", sent: "gone", wantStatus: 400},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newTeamStackEnv(t)
			e.seedTemplate(t, "t1", tt.tmplTeam, true)
			e.join(t, "uid-1", tt.callerTeams...)
			w := teamDo(e.quickDeployRouter(t, "uid-1"), http.MethodPost, "/api/v1/templates/t1/quick-deploy",
				e.body(`"instance_name":"qd-a"`, tt.sent))
			require.Equal(t, tt.wantStatus, w.Code, w.Body.String())
			if tt.wantStatus != http.StatusAccepted {
				assert.Equal(t, "Unknown team_id", teamErrMsg(t, w))
				return
			}
			var resp struct {
				Instance   json.RawMessage `json:"instance"`
				Definition json.RawMessage `json:"definition"`
			}
			require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
			for _, raw := range []json.RawMessage{resp.Instance, resp.Definition} {
				got, name := teamIDOf(t, raw)
				assert.Equal(t, tt.want != "", got != "")
				if tt.want != "" {
					assert.Equal(t, e.id(tt.want), got)
					assert.Equal(t, map[string]string{"a": "team-a", "b": "team-b"}[tt.want], name)
				}
			}
			inst, err := e.insts.FindByNamespace(context.Background(), "stack-qd-a-alice")
			require.NoError(t, err)
			assert.True(t, wantTeam(e, inst.TeamID, tt.want))
			def, err := e.defs.FindByID(context.Background(), inst.StackDefinitionID)
			require.NoError(t, err)
			assert.True(t, wantTeam(e, def.TeamID, tt.want))
		})
	}
}

// teamTarget describes one entity for the update tests.
type teamTarget struct {
	name string
	path string
	// seed stores the entity with the aliased team and returns the router.
	seed func(t *testing.T, e *teamStackEnv, stored string, extra ...gin.HandlerFunc) *gin.Engine
	// fields is the base of the PUT body.
	fields string
	// stored reads the team of the entity back.
	stored func(e *teamStackEnv) *string
}

var teamTargets = []teamTarget{
	{
		name: "instance",
		path: "/api/v1/stack-instances/i-1",
		seed: func(t *testing.T, e *teamStackEnv, stored string, extra ...gin.HandlerFunc) *gin.Engine {
			e.seedInstance(t, "i-1", stored)
			return e.instanceRouter("uid-1", "user", extra...)
		},
		stored: func(e *teamStackEnv) *string {
			i, _ := e.insts.FindByID(context.Background(), "i-1")
			return i.TeamID
		},
	},
	{
		name:   "definition",
		path:   "/api/v1/stack-definitions/d-1",
		fields: `"name":"shop-d-1","description":"d","default_branch":"main"`,
		seed: func(t *testing.T, e *teamStackEnv, stored string, extra ...gin.HandlerFunc) *gin.Engine {
			e.seedDefinition(t, "d-1", stored)
			return e.definitionRouter("uid-1", "user", extra...)
		},
		stored: func(e *teamStackEnv) *string {
			d, _ := e.defs.FindByID(context.Background(), "d-1")
			return d.TeamID
		},
	},
	{
		name: "template",
		path: "/api/v1/templates/t-1",
		seed: func(t *testing.T, e *teamStackEnv, stored string, extra ...gin.HandlerFunc) *gin.Engine {
			e.seedTemplate(t, "t-1", stored, false)
			return e.templateRouter("uid-1", "devops", extra...)
		},
		stored: func(e *teamStackEnv) *string {
			tm, _ := e.tmpls.FindByID(context.Background(), "t-1")
			return tm.TeamID
		},
	},
}

func TestUpdateTeam_Semantics(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name       string
		stored     string
		sent       string
		wantStatus int
		want       string
	}{
		{name: "missing keeps the team", stored: "a", wantStatus: 200, want: "a"},
		{name: "null keeps the team", stored: "a", sent: "null", wantStatus: 200, want: "a"},
		{name: "empty clears the team", stored: "a", sent: "-", wantStatus: 200},
		{name: "another team", stored: "a", sent: "b", wantStatus: 200, want: "b"},
		{name: "set a team on a stack without one", sent: "b", wantStatus: 200, want: "b"},
		{name: "unknown team", stored: "a", sent: "gone", wantStatus: 400, want: "a"},
		{name: "echo of a deleted team", stored: "gone", sent: "gone", wantStatus: 200, want: "gone"},
		{name: "missing keeps a deleted team", stored: "gone", wantStatus: 200, want: "gone"},
		{name: "change from a deleted team", stored: "gone", sent: "b", wantStatus: 200, want: "b"},
	}
	for _, target := range teamTargets {
		for _, tt := range tests {
			target, tt := target, tt
			t.Run(target.name+"/"+tt.name, func(t *testing.T) {
				t.Parallel()
				e := newTeamStackEnv(t)
				r := target.seed(t, e, tt.stored)
				w := teamDo(r, http.MethodPut, target.path, e.body(target.fields, tt.sent))
				require.Equal(t, tt.wantStatus, w.Code, w.Body.String())
				if tt.wantStatus == http.StatusBadRequest {
					assert.Equal(t, "Unknown team_id", teamErrMsg(t, w))
				} else {
					got, _ := teamIDOf(t, w.Body.Bytes())
					assert.Equal(t, tt.want != "", got != "", "response")
				}
				assert.True(t, wantTeam(e, target.stored(e), tt.want), "stored team")
			})
		}
	}
}

func TestUpdateTeam_AuditChanges(t *testing.T) {
	t.Parallel()
	for _, target := range teamTargets {
		target := target
		t.Run(target.name, func(t *testing.T) {
			t.Parallel()
			e := newTeamStackEnv(t)
			details, _ := auditedPut(t, func(mw gin.HandlerFunc) *gin.Engine {
				return target.seed(t, e, "a", mw)
			}, target.path, e.body(target.fields, "b"))
			assert.Equal(t, map[string]any{"field": "team_id", "old": e.a, "new": e.b}, changeMap(t, details)["team_id"])
		})
	}
}

func TestUpdateTemplate_TeamAccess(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name       string
		callerID   string
		role       string
		wantStatus int
	}{
		{name: "owner", callerID: "uid-1", role: "devops", wantStatus: 200},
		{name: "admin", callerID: "uid-9", role: "admin", wantStatus: 200},
		{name: "devops who does not own the template", callerID: "uid-9", role: "devops", wantStatus: 403},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newTeamStackEnv(t)
			e.seedTemplate(t, "t-1", "", false)
			w := teamDo(e.templateRouter(tt.callerID, tt.role), http.MethodPut, "/api/v1/templates/t-1", e.body("", "a"))
			require.Equal(t, tt.wantStatus, w.Code, w.Body.String())
			stored, _ := e.tmpls.FindByID(context.Background(), "t-1")
			assert.True(t, wantTeam(e, stored.TeamID, map[bool]string{true: "a", false: ""}[tt.wantStatus == 200]))
		})
	}
}

func TestCreateDefinition_Team(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name        string
		callerTeams []string
		sent        string
		teamErr     bool
		wantStatus  int
		want        string
	}{
		{name: "sent team", sent: "a", wantStatus: 201, want: "a"},
		{name: "creator rule", callerTeams: []string{"b"}, wantStatus: 201, want: "b"},
		{name: "sent team wins over the creator rule", callerTeams: []string{"b"}, sent: "a", wantStatus: 201, want: "a"},
		{name: "caller in two teams", callerTeams: []string{"a", "b"}, wantStatus: 201},
		{name: "empty team_id gives no team", callerTeams: []string{"b"}, sent: "-", wantStatus: 201},
		{name: "unknown team", sent: "gone", wantStatus: 400},
		{name: "lookup error gives no team", callerTeams: []string{"b"}, teamErr: true, wantStatus: 201},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newTeamStackEnv(t)
			e.join(t, "uid-1", tt.callerTeams...)
			if tt.teamErr {
				e.teams.SetError(assert.AnError)
			}
			w := teamDo(e.definitionRouter("uid-1", "devops"), http.MethodPost, "/api/v1/stack-definitions",
				e.body(`"name":"shop","description":"d","default_branch":"main"`, tt.sent))
			require.Equal(t, tt.wantStatus, w.Code, w.Body.String())
			if tt.wantStatus != http.StatusCreated {
				assert.Equal(t, "Unknown team_id", teamErrMsg(t, w))
				return
			}
			got, _ := teamIDOf(t, w.Body.Bytes())
			assert.Equal(t, tt.want != "", got != "")
			defs, err := e.defs.FindByName(context.Background(), "shop")
			require.NoError(t, err)
			require.Len(t, defs, 1)
			assert.True(t, wantTeam(e, defs[0].TeamID, tt.want))
		})
	}
}

func TestImportDefinition_Team(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name        string
		callerTeams []string
		teamErr     bool
		want        string
	}{
		{name: "creator rule", callerTeams: []string{"b"}, want: "b"},
		{name: "caller in no team"},
		{name: "caller in two teams", callerTeams: []string{"a", "b"}},
		{name: "lookup error gives no team", callerTeams: []string{"b"}, teamErr: true},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newTeamStackEnv(t)
			e.join(t, "uid-1", tt.callerTeams...)
			if tt.teamErr {
				e.teams.SetError(assert.AnError)
			}
			w := teamDo(e.definitionRouter("uid-1", "devops"), http.MethodPost, "/api/v1/stack-definitions/import",
				`{"schema_version":"1.0","definition":{"name":"imp","default_branch":"main"},"charts":[]}`)
			require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
			defs, err := e.defs.FindByName(context.Background(), "imp")
			require.NoError(t, err)
			require.Len(t, defs, 1)
			assert.True(t, wantTeam(e, defs[0].TeamID, tt.want))
		})
	}
}

func TestCreateTemplate_Team(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name        string
		callerTeams []string
		sent        string
		wantStatus  int
		want        string
	}{
		{name: "sent team", sent: "a", wantStatus: 201, want: "a"},
		{name: "no default from the creator", callerTeams: []string{"b"}, wantStatus: 201},
		{name: "empty team_id gives no team", sent: "-", wantStatus: 201},
		{name: "unknown team", sent: "gone", wantStatus: 400},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newTeamStackEnv(t)
			e.join(t, "uid-1", tt.callerTeams...)
			w := teamDo(e.templateRouter("uid-1", "devops"), http.MethodPost, "/api/v1/templates", e.body(`"name":"tpl"`, tt.sent))
			require.Equal(t, tt.wantStatus, w.Code, w.Body.String())
			if tt.wantStatus != http.StatusCreated {
				assert.Equal(t, "Unknown team_id", teamErrMsg(t, w))
				return
			}
			got, _ := teamIDOf(t, w.Body.Bytes())
			assert.Equal(t, tt.want != "", got != "")
			list, _, err := e.tmpls.ListPaged(context.Background(), 10, 0, models.StackTemplateFilter{})
			require.NoError(t, err)
			require.Len(t, list, 1)
			assert.True(t, wantTeam(e, list[0].TeamID, tt.want))
		})
	}
}

func TestCloneAndInstantiateTemplate_Team(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name        string
		srcTeam     string
		callerTeams []string
		want        string
	}{
		{name: "copies the source team", srcTeam: "a", want: "a"},
		{name: "deleted source team gives no team", srcTeam: "gone", callerTeams: []string{"b"}},
		{name: "no creator rule", callerTeams: []string{"b"}},
	}
	for _, tt := range tests {
		tt := tt
		t.Run("clone/"+tt.name, func(t *testing.T) {
			t.Parallel()
			e := newTeamStackEnv(t)
			e.seedTemplate(t, "t-1", tt.srcTeam, true)
			e.join(t, "uid-1", tt.callerTeams...)
			w := teamDo(e.templateRouter("uid-1", "devops"), http.MethodPost, "/api/v1/templates/t-1/clone", `{"name":"copy"}`)
			require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
			got, _ := teamIDOf(t, w.Body.Bytes())
			assert.Equal(t, tt.want != "", got != "")
			list, _, err := e.tmpls.ListPaged(context.Background(), 10, 0, models.StackTemplateFilter{Name: "copy"})
			require.NoError(t, err)
			require.Len(t, list, 1)
			assert.True(t, wantTeam(e, list[0].TeamID, tt.want))
		})
		t.Run("instantiate/"+tt.name, func(t *testing.T) {
			t.Parallel()
			e := newTeamStackEnv(t)
			e.seedTemplate(t, "t-1", tt.srcTeam, true)
			e.join(t, "uid-1", tt.callerTeams...)
			w := teamDo(e.templateRouter("uid-1", "user"), http.MethodPost, "/api/v1/templates/t-1/instantiate", `{"name":"inst-def"}`)
			require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
			got, _ := teamIDOf(t, w.Body.Bytes())
			assert.Equal(t, tt.want != "", got != "")
			defs, err := e.defs.FindByName(context.Background(), "inst-def")
			require.NoError(t, err)
			require.Len(t, defs, 1)
			assert.True(t, wantTeam(e, defs[0].TeamID, tt.want))
		})
	}
}

func TestCloneAndInstantiateTemplate_SentTeam(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name       string
		sent       string
		wantStatus int
		want       string
	}{
		{name: "sent team wins", sent: "b", wantStatus: 201, want: "b"},
		{name: "empty team_id gives no team", sent: "-", wantStatus: 201},
		{name: "null keeps the default", sent: "null", wantStatus: 201, want: "a"},
		{name: "unknown team", sent: "gone", wantStatus: 400},
	}
	for _, tt := range tests {
		tt := tt
		t.Run("clone/"+tt.name, func(t *testing.T) {
			t.Parallel()
			e := newTeamStackEnv(t)
			e.seedTemplate(t, "t-1", "a", true)
			e.join(t, "uid-1", "b")
			w := teamDo(e.templateRouter("uid-1", "devops"), http.MethodPost, "/api/v1/templates/t-1/clone", e.body(`"name":"copy"`, tt.sent))
			require.Equal(t, tt.wantStatus, w.Code, w.Body.String())
			if tt.wantStatus != http.StatusCreated {
				assert.Equal(t, "Unknown team_id", teamErrMsg(t, w))
				return
			}
			list, _, err := e.tmpls.ListPaged(context.Background(), 10, 0, models.StackTemplateFilter{Name: "copy"})
			require.NoError(t, err)
			require.Len(t, list, 1)
			assert.True(t, wantTeam(e, list[0].TeamID, tt.want))
		})
		t.Run("instantiate/"+tt.name, func(t *testing.T) {
			t.Parallel()
			e := newTeamStackEnv(t)
			e.seedTemplate(t, "t-1", "a", true)
			e.join(t, "uid-1", "b")
			w := teamDo(e.templateRouter("uid-1", "user"), http.MethodPost, "/api/v1/templates/t-1/instantiate", e.body(`"name":"inst-def"`, tt.sent))
			require.Equal(t, tt.wantStatus, w.Code, w.Body.String())
			if tt.wantStatus != http.StatusCreated {
				assert.Equal(t, "Unknown team_id", teamErrMsg(t, w))
				defs, err := e.defs.FindByName(context.Background(), "inst-def")
				require.NoError(t, err)
				assert.Empty(t, defs, "a rejected request must not create a definition")
				return
			}
			defs, err := e.defs.FindByName(context.Background(), "inst-def")
			require.NoError(t, err)
			require.Len(t, defs, 1)
			assert.True(t, wantTeam(e, defs[0].TeamID, tt.want))
		})
	}
}

func TestCompareInstances_TeamNames(t *testing.T) {
	t.Parallel()
	e := newTeamStackEnv(t)
	e.seedDefinition(t, "d1", "")
	e.seedInstance(t, "i-a", "a")
	e.seedInstance(t, "i-none", "")
	e.seedInstance(t, "i-gone", "gone")
	w := teamDo(e.instanceRouter("uid-1", "user"), http.MethodGet, "/api/v1/stack-instances/compare?left=i-a&right=i-none", "")
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	var resp struct {
		Left, Right map[string]any
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
	assert.Equal(t, e.a, resp.Left["team_id"])
	assert.Equal(t, "team-a", resp.Left["team_name"])
	assert.NotContains(t, resp.Right, "team_id")
	assert.NotContains(t, resp.Right, "team_name")

	// A deleted team has no name; the ID stays.
	w = teamDo(e.instanceRouter("uid-1", "user"), http.MethodGet, "/api/v1/stack-instances/compare?left=i-gone&right=i-none", "")
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	resp.Left, resp.Right = nil, nil
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
	assert.Equal(t, e.id("gone"), resp.Left["team_id"])
	assert.NotContains(t, resp.Left, "team_name")
}

// teamNamesByID maps the id of each list item to its team_name ("" when the
// field is absent).
func teamNamesByID(t *testing.T, w *httptest.ResponseRecorder) map[string]string {
	t.Helper()
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	var resp struct {
		Data []map[string]any `json:"data"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
	out := map[string]string{}
	for _, item := range resp.Data {
		name, _ := item["team_name"].(string)
		out[item["id"].(string)] = name
	}
	return out
}

func TestTeamName_ListAndDetail(t *testing.T) {
	t.Parallel()
	wantNames := func(e *teamStackEnv, prefix string) map[string]string {
		return map[string]string{prefix + "1": "team-a", prefix + "2": "team-a", prefix + "3": "team-b", prefix + "4": "", prefix + "5": ""}
	}
	seedAll := func(e *teamStackEnv, seed func(id, team string)) {
		for id, team := range map[string]string{"1": "a", "2": "a", "3": "b", "4": "gone", "5": ""} {
			seed(id, team)
		}
	}

	t.Run("instances", func(t *testing.T) {
		t.Parallel()
		e := newTeamStackEnv(t)
		seedAll(e, func(id, team string) { e.seedInstance(t, "i"+id, team) })
		r := e.instanceRouter("uid-1", "user")
		w := teamDo(r, http.MethodGet, "/api/v1/stack-instances", "")
		assert.Equal(t, wantNames(e, "i"), teamNamesByID(t, w))
		assert.EqualValues(t, 1, e.teams.NamesCalls.Load())

		_, name := teamIDOf(t, teamDo(r, http.MethodGet, "/api/v1/stack-instances/i3", "").Body.Bytes())
		assert.Equal(t, "team-b", name)
		_, name = teamIDOf(t, teamDo(r, http.MethodGet, "/api/v1/stack-instances/i4", "").Body.Bytes())
		assert.Empty(t, name)
	})
	t.Run("definitions", func(t *testing.T) {
		t.Parallel()
		e := newTeamStackEnv(t)
		seedAll(e, func(id, team string) { e.seedDefinition(t, "d"+id, team) })
		r := e.definitionRouter("uid-1", "user")
		w := teamDo(r, http.MethodGet, "/api/v1/stack-definitions", "")
		assert.Equal(t, wantNames(e, "d"), teamNamesByID(t, w))
		assert.EqualValues(t, 1, e.teams.NamesCalls.Load())

		_, name := teamIDOf(t, teamDo(r, http.MethodGet, "/api/v1/stack-definitions/d3", "").Body.Bytes())
		assert.Equal(t, "team-b", name)
		_, name = teamIDOf(t, teamDo(r, http.MethodGet, "/api/v1/stack-definitions/d4", "").Body.Bytes())
		assert.Empty(t, name)
	})
	t.Run("templates", func(t *testing.T) {
		t.Parallel()
		e := newTeamStackEnv(t)
		seedAll(e, func(id, team string) { e.seedTemplate(t, "t"+id, team, true) })
		r := e.templateRouter("uid-1", "devops")
		w := teamDo(r, http.MethodGet, "/api/v1/templates", "")
		assert.Equal(t, wantNames(e, "t"), teamNamesByID(t, w))
		assert.EqualValues(t, 1, e.teams.NamesCalls.Load())

		_, name := teamIDOf(t, teamDo(r, http.MethodGet, "/api/v1/templates/t3", "").Body.Bytes())
		assert.Equal(t, "team-b", name)
		_, name = teamIDOf(t, teamDo(r, http.MethodGet, "/api/v1/templates/t4", "").Body.Bytes())
		assert.Empty(t, name)
	})
}

// caseFoldTeamRepo finds a team without case, as MySQL compares IDs.
type caseFoldTeamRepo struct{ *MockTeamRepository }

func (r caseFoldTeamRepo) FindByID(ctx context.Context, id string) (*models.Team, error) {
	teams, err := r.List(ctx)
	if err != nil {
		return nil, err
	}
	for i := range teams {
		if strings.EqualFold(teams[i].ID, id) {
			return &teams[i], nil
		}
	}
	return r.MockTeamRepository.FindByID(ctx, id)
}

func TestExplicitTeamID_StoresTheStoredSpelling(t *testing.T) {
	t.Parallel()
	repo := caseFoldTeamRepo{NewMockTeamRepository()}
	team := &models.Team{Name: "team-a"}
	require.NoError(t, repo.Create(context.Background(), team))

	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodPost, "/", nil)
	got, ok := explicitTeamID(c, repo, strings.ToUpper(team.ID))
	require.True(t, ok)
	require.NotNil(t, got)
	assert.Equal(t, team.ID, *got, "team_name lookups key on the stored ID")
}

func TestUpdatedTeamID_UnchangedInAnotherCaseKeepsTheStoredValue(t *testing.T) {
	t.Parallel()
	repo := caseFoldTeamRepo{NewMockTeamRepository()} // the stored team was deleted: the repo is empty
	stored, sent := "9e796495-02f9-4b28-81ad-19818080ef50", "9E796495-02F9-4B28-81AD-19818080EF50"

	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodPut, "/", nil)
	got, ok := updatedTeamID(c, repo, &stored, &sent)
	require.True(t, ok, "an echoed stored value is kept without a check")
	assert.Equal(t, &stored, got)
}
