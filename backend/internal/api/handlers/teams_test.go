package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"

	"backend/internal/api/middleware"
	"backend/internal/models"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const (
	teamSchema = `{"type":"object","required":["id","name","created_at","updated_at"],
		"properties":{"id":{"type":"string"},"name":{"type":"string"},"description":{"type":"string"},"oidc_group":{"type":"string"}}}`
	teamMembersSchema = `{"type":"array","items":{"type":"object","required":["user_id","username","managed_by_idp"],
		"properties":{"user_id":{"type":"string"},"username":{"type":"string"},"display_name":{"type":"string"},"managed_by_idp":{"type":"boolean"}}}}`
)

// setupTeamRouter mirrors the /teams group of routes.go (#120).
func setupTeamRouter(teams *MockTeamRepository, users *MockUserRepository, callerID, role string, groupSync bool, extra ...gin.HandlerFunc) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(injectAuthContext(callerID, role))
	r.Use(extra...)
	h := NewTeamHandler(teams, users).WithOIDCGroupSync(groupSync)
	admin := middleware.RequireAdmin()
	g := r.Group("/api/v1/teams")
	g.GET("", h.ListTeams)
	g.GET("/:id", h.GetTeam)
	g.POST("", admin, h.CreateTeam)
	g.PUT("/:id", admin, h.UpdateTeam)
	g.DELETE("/:id", admin, h.DeleteTeam)
	g.GET("/:id/members", admin, h.ListTeamMembers)
	g.PUT("/:id/members/:userId", admin, h.AddTeamMember)
	g.DELETE("/:id/members/:userId", admin, h.RemoveTeamMember)
	return r
}

func teamDo(r *gin.Engine, method, path, body string) *httptest.ResponseRecorder {
	var rd *bytes.Reader
	if body != "" {
		rd = bytes.NewReader([]byte(body))
	} else {
		rd = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, path, rd)
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func teamErrMsg(t *testing.T, w *httptest.ResponseRecorder) string {
	t.Helper()
	var b map[string]string
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &b), w.Body.String())
	return b["error"]
}

func ptr[T any](v T) *T { return &v }

// seedTeam stores a team and returns its ID.
func seedTeam(t *testing.T, repo *MockTeamRepository, name string, group *string) string {
	t.Helper()
	tm := &models.Team{Name: name, OIDCGroup: group}
	require.NoError(t, repo.Create(context.Background(), tm))
	return tm.ID
}

func seedTeamUser(t *testing.T, repo *MockUserRepository, id, name, provider string) {
	t.Helper()
	require.NoError(t, repo.Create(context.Background(), &models.User{ID: id, Username: name, DisplayName: "Disp " + name, Role: "user", AuthProvider: provider}))
}

func TestTeamHandler_RoleMatrix(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name   string
		role   string
		method string
		path   string // {t} = team ID
		body   string
		want   int
	}{
		{"user lists", "user", "GET", "/api/v1/teams", "", 200},
		{"user gets", "user", "GET", "/api/v1/teams/{t}", "", 200},
		{"user cannot create", "user", "POST", "/api/v1/teams", `{"name":"x"}`, 403},
		{"user cannot update", "user", "PUT", "/api/v1/teams/{t}", `{"name":"x"}`, 403},
		{"user cannot delete", "user", "DELETE", "/api/v1/teams/{t}", "", 403},
		{"user cannot list members", "user", "GET", "/api/v1/teams/{t}/members", "", 403},
		{"user cannot add member", "user", "PUT", "/api/v1/teams/{t}/members/u-1", "", 403},
		{"user cannot remove member", "user", "DELETE", "/api/v1/teams/{t}/members/u-1", "", 403},
		{"devops lists", "devops", "GET", "/api/v1/teams", "", 200},
		{"devops cannot create", "devops", "POST", "/api/v1/teams", `{"name":"x"}`, 403},
		{"devops cannot delete", "devops", "DELETE", "/api/v1/teams/{t}", "", 403},
		{"devops cannot list members", "devops", "GET", "/api/v1/teams/{t}/members", "", 403},
		{"admin lists", "admin", "GET", "/api/v1/teams", "", 200},
		{"admin gets", "admin", "GET", "/api/v1/teams/{t}", "", 200},
		{"admin creates", "admin", "POST", "/api/v1/teams", `{"name":"x"}`, 201},
		{"admin updates", "admin", "PUT", "/api/v1/teams/{t}", `{"name":"x"}`, 200},
		{"admin deletes", "admin", "DELETE", "/api/v1/teams/{t}", "", 204},
		{"admin lists members", "admin", "GET", "/api/v1/teams/{t}/members", "", 200},
		{"admin adds member", "admin", "PUT", "/api/v1/teams/{t}/members/u-1", "", 204},
		{"admin removes member", "admin", "DELETE", "/api/v1/teams/{t}/members/u-1", "", 204},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			teams, users := NewMockTeamRepository(), NewMockUserRepository()
			id := seedTeam(t, teams, "team-a", nil)
			seedTeamUser(t, users, "u-1", "alice", "local")
			r := setupTeamRouter(teams, users, "admin-1", tt.role, false)
			path := bytes.ReplaceAll([]byte(tt.path), []byte("{t}"), []byte(id))
			w := teamDo(r, tt.method, string(path), tt.body)
			assert.Equal(t, tt.want, w.Code, w.Body.String())
		})
	}
}

func TestTeamHandler_Responses(t *testing.T) {
	t.Parallel()
	teams, users := NewMockTeamRepository(), NewMockUserRepository()
	id := seedTeam(t, teams, "team-a", ptr("group-a"))
	seedTeamUser(t, users, "u-1", "alice", "local")
	_, _ = teams.AddMember(context.Background(), id, "u-1")
	r := setupTeamRouter(teams, users, "admin-1", "admin", false)

	w := teamDo(r, "GET", "/api/v1/teams/"+id, "")
	require.Equal(t, 200, w.Code)
	validateJSONSchema(t, teamSchema, w.Body.Bytes())

	w = teamDo(r, "GET", "/api/v1/teams", "")
	require.Equal(t, 200, w.Code)
	validateJSONSchema(t, `{"type":"array","items":`+teamSchema+`}`, w.Body.Bytes())

	w = teamDo(r, "GET", "/api/v1/teams/"+id+"/members", "")
	require.Equal(t, 200, w.Code)
	validateJSONSchema(t, teamMembersSchema, w.Body.Bytes())
}

func TestTeamHandler_Errors(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name    string
		role    string
		method  string
		path    string
		body    string
		repoErr error
		want    int
		wantMsg string
	}{
		{"create malformed JSON", "admin", "POST", "/api/v1/teams", `{`, nil, 400, ""},
		{"create without name", "admin", "POST", "/api/v1/teams", `{"name":"  "}`, nil, 400, ""},
		{"create long name", "admin", "POST", "/api/v1/teams", `{"name":"` + string(bytes.Repeat([]byte("a"), 101)) + `"}`, nil, 400, ""},
		{"create long group", "admin", "POST", "/api/v1/teams", `{"name":"x","oidc_group":"` + string(bytes.Repeat([]byte("g"), 256)) + `"}`, nil, 400, ""},
		{"create duplicate name", "admin", "POST", "/api/v1/teams", `{"name":"TEAM-A"}`, nil, 409, "Team name already exists"},
		{"create duplicate group", "admin", "POST", "/api/v1/teams", `{"name":"b","oidc_group":"GROUP-A"}`, nil, 409, "OIDC group already mapped"},
		{"update malformed JSON", "admin", "PUT", "/api/v1/teams/{t}", `{`, nil, 400, ""},
		{"update blank name", "admin", "PUT", "/api/v1/teams/{t}", `{"name":" "}`, nil, 400, ""},
		{"update missing team", "admin", "PUT", "/api/v1/teams/nope", `{"name":"x"}`, nil, 404, "Team not found"},
		{"update duplicate name", "admin", "PUT", "/api/v1/teams/{t2}", `{"name":"team-a"}`, nil, 409, "Team name already exists"},
		{"update duplicate group", "admin", "PUT", "/api/v1/teams/{t2}", `{"oidc_group":"group-a"}`, nil, 409, "OIDC group already mapped"},
		{"get missing team", "user", "GET", "/api/v1/teams/nope", "", nil, 404, "Team not found"},
		{"delete missing team", "admin", "DELETE", "/api/v1/teams/nope", "", nil, 404, "Team not found"},
		{"members of missing team", "admin", "GET", "/api/v1/teams/nope/members", "", nil, 404, "Team not found"},
		{"add member to missing team", "admin", "PUT", "/api/v1/teams/nope/members/u-1", "", nil, 404, "Team not found"},
		{"add missing user", "admin", "PUT", "/api/v1/teams/{t}/members/ghost", "", nil, 404, "User not found"},
		{"remove member of missing team", "admin", "DELETE", "/api/v1/teams/nope/members/u-1", "", nil, 404, "Team not found"},
		{"list repo error", "user", "GET", "/api/v1/teams", "", errors.New("db secret detail"), 500, "Internal server error"},
		{"get repo error", "user", "GET", "/api/v1/teams/{t}", "", errors.New("db secret detail"), 500, "Internal server error"},
		{"create repo error", "admin", "POST", "/api/v1/teams", `{"name":"x"}`, errors.New("db secret detail"), 500, "Internal server error"},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			teams, users := NewMockTeamRepository(), NewMockUserRepository()
			id := seedTeam(t, teams, "team-a", ptr("group-a"))
			id2 := seedTeam(t, teams, "team-b", nil)
			seedTeamUser(t, users, "u-1", "alice", "local")
			teams.SetError(tt.repoErr)
			r := setupTeamRouter(teams, users, "admin-1", tt.role, false)
			path := string(bytes.ReplaceAll(bytes.ReplaceAll([]byte(tt.path), []byte("{t2}"), []byte(id2)), []byte("{t}"), []byte(id)))
			w := teamDo(r, tt.method, path, tt.body)
			assert.Equal(t, tt.want, w.Code, w.Body.String())
			if tt.wantMsg != "" {
				assert.Equal(t, tt.wantMsg, teamErrMsg(t, w))
			}
			assert.NotContains(t, w.Body.String(), "db secret detail")
		})
	}
}

func TestTeamHandler_BlankOIDCGroupStoresNull(t *testing.T) {
	t.Parallel()
	for _, group := range []string{`""`, `"   "`} {
		group := group
		t.Run("post "+group, func(t *testing.T) {
			t.Parallel()
			teams := NewMockTeamRepository()
			r := setupTeamRouter(teams, NewMockUserRepository(), "admin-1", "admin", false)
			// Two unmapped teams must both pass.
			for _, n := range []string{"a", "b"} {
				w := teamDo(r, "POST", "/api/v1/teams", `{"name":"`+n+`","oidc_group":`+group+`}`)
				require.Equal(t, 201, w.Code, w.Body.String())
				assert.NotContains(t, w.Body.String(), "oidc_group")
			}
			list, _ := teams.List(context.Background())
			require.Len(t, list, 2)
			assert.Nil(t, list[0].OIDCGroup)
			assert.Nil(t, list[1].OIDCGroup)
		})
		t.Run("put "+group, func(t *testing.T) {
			t.Parallel()
			teams := NewMockTeamRepository()
			id := seedTeam(t, teams, "a", ptr("group-a"))
			r := setupTeamRouter(teams, NewMockUserRepository(), "admin-1", "admin", false)
			w := teamDo(r, "PUT", "/api/v1/teams/"+id, `{"oidc_group":`+group+`}`)
			require.Equal(t, 200, w.Code, w.Body.String())
			got, _ := teams.FindByID(context.Background(), id)
			assert.Nil(t, got.OIDCGroup)
		})
	}
}

func TestTeamHandler_PutKeepsMissingFields(t *testing.T) {
	t.Parallel()
	teams := NewMockTeamRepository()
	id := seedTeam(t, teams, "a", ptr("group-a"))
	r := setupTeamRouter(teams, NewMockUserRepository(), "admin-1", "admin", false)
	w := teamDo(r, "PUT", "/api/v1/teams/"+id, `{"description":"d"}`)
	require.Equal(t, 200, w.Code, w.Body.String())
	got, _ := teams.FindByID(context.Background(), id)
	assert.Equal(t, "a", got.Name)
	assert.Equal(t, "d", got.Description)
	require.NotNil(t, got.OIDCGroup)
	assert.Equal(t, "group-a", *got.OIDCGroup)
}

func TestTeamHandler_OIDCGroupVisibility(t *testing.T) {
	t.Parallel()
	tests := []struct {
		role        string
		wantVisible bool
	}{{"user", false}, {"devops", false}, {"admin", true}}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.role, func(t *testing.T) {
			t.Parallel()
			teams := NewMockTeamRepository()
			id := seedTeam(t, teams, "a", ptr("group-a"))
			r := setupTeamRouter(teams, NewMockUserRepository(), "u-9", tt.role, false)

			w := teamDo(r, "GET", "/api/v1/teams/"+id, "")
			require.Equal(t, 200, w.Code)
			assert.Equal(t, tt.wantVisible, bytes.Contains(w.Body.Bytes(), []byte(`"oidc_group":"group-a"`)))
			if !tt.wantVisible {
				assert.NotContains(t, w.Body.String(), "group-a")
			}

			w = teamDo(r, "GET", "/api/v1/teams", "")
			require.Equal(t, 200, w.Code)
			assert.Equal(t, tt.wantVisible, bytes.Contains(w.Body.Bytes(), []byte("group-a")))
		})
	}
}

func TestTeamHandler_AddMemberMatrix(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name      string
		provider  string
		group     *string
		groupSync bool
		want      int
	}{
		{"SSO user, mapped team, sync on", "oidc", ptr("group-a"), true, 409},
		{"SSO user, mapped team, sync off", "oidc", ptr("group-a"), false, 204},
		{"local user, mapped team, sync on", "local", ptr("group-a"), true, 204},
		{"SSO user, unmapped team, sync on", "oidc", nil, true, 204},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			teams, users := NewMockTeamRepository(), NewMockUserRepository()
			id := seedTeam(t, teams, "a", tt.group)
			seedTeamUser(t, users, "u-1", "alice", tt.provider)
			r := setupTeamRouter(teams, users, "admin-1", "admin", tt.groupSync)
			w := teamDo(r, "PUT", "/api/v1/teams/"+id+"/members/u-1", "")
			assert.Equal(t, tt.want, w.Code, w.Body.String())
			ids, _ := teams.ListMemberIDs(context.Background(), id)
			if tt.want == 409 {
				assert.Equal(t, "Team membership is managed by the identity provider", teamErrMsg(t, w))
				assert.Empty(t, ids)
			} else {
				assert.Equal(t, []string{"u-1"}, ids)
			}
		})
	}
}

func TestTeamHandler_RemoveSSOMemberFromMappedTeam(t *testing.T) {
	t.Parallel()
	for _, sync := range []bool{true, false} {
		sync := sync
		t.Run("", func(t *testing.T) {
			t.Parallel()
			teams, users := NewMockTeamRepository(), NewMockUserRepository()
			id := seedTeam(t, teams, "a", ptr("group-a"))
			seedTeamUser(t, users, "u-1", "alice", "oidc")
			_, _ = teams.AddMember(context.Background(), id, "u-1")
			r := setupTeamRouter(teams, users, "admin-1", "admin", sync)
			w := teamDo(r, "DELETE", "/api/v1/teams/"+id+"/members/u-1", "")
			assert.Equal(t, 204, w.Code, w.Body.String())
			ids, _ := teams.ListMemberIDs(context.Background(), id)
			assert.Empty(t, ids)
		})
	}
}

func TestTeamHandler_MemberFilter(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name     string
		query    string
		callerID string
		want     int
		wantN    int
	}{
		{"all teams", "", "u-1", 200, 2},
		{"member=me", "?member=me", "u-1", 200, 1},
		{"member=me without membership", "?member=me", "u-2", 200, 0},
		{"member=other", "?member=other", "u-1", 400, 0},
		{"member=me without user", "?member=me", "", 401, 0},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			teams := NewMockTeamRepository()
			a := seedTeam(t, teams, "a", nil)
			seedTeam(t, teams, "b", nil)
			_, _ = teams.AddMember(context.Background(), a, "u-1")
			r := setupTeamRouter(teams, NewMockUserRepository(), tt.callerID, "user", false)
			w := teamDo(r, "GET", "/api/v1/teams"+tt.query, "")
			require.Equal(t, tt.want, w.Code, w.Body.String())
			if tt.want == 200 {
				var got []models.Team
				require.NoError(t, json.Unmarshal(w.Body.Bytes(), &got))
				assert.Len(t, got, tt.wantN)
				assert.NotNil(t, got)
			}
		})
	}
}

func TestTeamHandler_MemberListFields(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name      string
		group     *string
		groupSync bool
		wantIdP   map[string]bool // username -> managed_by_idp
	}{
		{"sync on, mapped", ptr("group-a"), true, map[string]bool{"alice": true, "bob": false}},
		{"sync off, mapped", ptr("group-a"), false, map[string]bool{"alice": false, "bob": false}},
		{"sync on, unmapped", nil, true, map[string]bool{"alice": false, "bob": false}},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			teams, users := NewMockTeamRepository(), NewMockUserRepository()
			id := seedTeam(t, teams, "a", tt.group)
			seedTeamUser(t, users, "u-1", "alice", "oidc")
			seedTeamUser(t, users, "u-2", "bob", "local")
			_, _ = teams.AddMember(context.Background(), id, "u-1")
			_, _ = teams.AddMember(context.Background(), id, "u-2")
			r := setupTeamRouter(teams, users, "admin-1", "admin", tt.groupSync)
			w := teamDo(r, "GET", "/api/v1/teams/"+id+"/members", "")
			require.Equal(t, 200, w.Code, w.Body.String())
			var got []struct {
				UserID       string `json:"user_id"`
				Username     string `json:"username"`
				DisplayName  string `json:"display_name"`
				ManagedByIdP bool   `json:"managed_by_idp"`
			}
			require.NoError(t, json.Unmarshal(w.Body.Bytes(), &got))
			require.Len(t, got, 2)
			assert.Equal(t, int32(1), users.findByIDsCalls.Load(), "one batch lookup")
			for _, m := range got {
				assert.Equal(t, tt.wantIdP[m.Username], m.ManagedByIdP, m.Username)
				assert.Equal(t, "Disp "+m.Username, m.DisplayName)
			}
		})
	}
}

func TestTeamHandler_Audit(t *testing.T) {
	t.Parallel()

	t.Run("no-op member changes write no entry", func(t *testing.T) {
		t.Parallel()
		teams, users := NewMockTeamRepository(), NewMockUserRepository()
		id := seedTeam(t, teams, "a", nil)
		seedTeamUser(t, users, "u-1", "alice", "local")
		_, _ = teams.AddMember(context.Background(), id, "u-1")
		rec := &auditRecorder{}
		r := setupTeamRouter(teams, users, "admin-1", "admin", false, middleware.NewAuditMiddleware(rec))
		require.Equal(t, 204, teamDo(r, "PUT", "/api/v1/teams/"+id+"/members/u-1", "").Code)    // already a member
		require.Equal(t, 204, teamDo(r, "DELETE", "/api/v1/teams/"+id+"/members/u-9", "").Code) // not a member
		require.NoError(t, middleware.WaitAuditWrites(context.Background()))
		assert.Empty(t, rec.all())
	})

	t.Run("update without a change writes no entry", func(t *testing.T) {
		t.Parallel()
		teams := NewMockTeamRepository()
		id := seedTeam(t, teams, "team-a", ptr("group-a"))
		rec := &auditRecorder{}
		r := setupTeamRouter(teams, NewMockUserRepository(), "admin-1", "admin", false, middleware.NewAuditMiddleware(rec))
		require.Equal(t, 200, teamDo(r, "PUT", "/api/v1/teams/"+id, `{"name":"team-a","oidc_group":" group-a "}`).Code)
		require.NoError(t, middleware.WaitAuditWrites(context.Background()))
		assert.Empty(t, rec.all())
	})

	t.Run("add and remove member", func(t *testing.T) {
		t.Parallel()
		teams, users := NewMockTeamRepository(), NewMockUserRepository()
		id := seedTeam(t, teams, "a", nil)
		seedTeamUser(t, users, "u-1", "alice", "local")
		for _, tc := range []struct{ method, action string }{{"PUT", "add_member"}, {"DELETE", "remove_member"}} {
			rec := &auditRecorder{}
			r := setupTeamRouter(teams, users, "admin-1", "admin", false, middleware.NewAuditMiddleware(rec))
			require.Equal(t, 204, teamDo(r, tc.method, "/api/v1/teams/"+id+"/members/u-1", "").Code)
			e := rec.waitOne(t)
			assert.Equal(t, tc.action, e.Action)
			assert.Equal(t, "team", e.EntityType)
			assert.Equal(t, id, e.EntityID)
			assert.Equal(t, "a", e.EntityName)
			assert.Contains(t, e.Details, `"user_id":"u-1"`)
		}
	})

	t.Run("delete names the team", func(t *testing.T) {
		t.Parallel()
		teams := NewMockTeamRepository()
		id := seedTeam(t, teams, "team-a", nil)
		rec := &auditRecorder{}
		r := setupTeamRouter(teams, NewMockUserRepository(), "admin-1", "admin", false, middleware.NewAuditMiddleware(rec))
		require.Equal(t, 204, teamDo(r, "DELETE", "/api/v1/teams/"+id, "").Code)
		e := rec.waitOne(t)
		assert.Equal(t, "delete", e.Action)
		assert.Equal(t, "team", e.EntityType)
		assert.Equal(t, "team-a", e.EntityName)
	})

	t.Run("update holds changes", func(t *testing.T) {
		t.Parallel()
		teams := NewMockTeamRepository()
		id := seedTeam(t, teams, "team-a", ptr("group-a"))
		rec := &auditRecorder{}
		r := setupTeamRouter(teams, NewMockUserRepository(), "admin-1", "admin", false, middleware.NewAuditMiddleware(rec))
		require.Equal(t, 200, teamDo(r, "PUT", "/api/v1/teams/"+id, `{"name":"team-b","oidc_group":"group-b"}`).Code)
		e := rec.waitOne(t)
		assert.Equal(t, "update", e.Action)
		assert.Equal(t, "team", e.EntityType)
		var d struct {
			Changes []models.AuditChange `json:"changes"`
		}
		require.NoError(t, json.Unmarshal([]byte(e.Details), &d))
		byField := map[string]models.AuditChange{}
		for _, c := range d.Changes {
			byField[c.Field] = c
		}
		require.Contains(t, byField, "name")
		require.Contains(t, byField, "oidc_group")
		assert.Equal(t, "team-a", byField["name"].Old)
		// Devops users read the audit log; the group is admin data (#120).
		assert.Nil(t, byField["oidc_group"].Old)
		assert.Nil(t, byField["oidc_group"].New)
	})
}

// caseFoldUserRepo finds a user without case, as MySQL compares IDs.
type caseFoldUserRepo struct{ *MockUserRepository }

func (r caseFoldUserRepo) FindByID(ctx context.Context, id string) (*models.User, error) {
	if u, err := r.MockUserRepository.FindByID(ctx, strings.ToLower(id)); err == nil {
		return u, nil
	}
	return r.MockUserRepository.FindByID(ctx, id)
}

func TestTeamHandler_AddMemberStoresTheStoredUserID(t *testing.T) {
	t.Parallel()
	teams, users := NewMockTeamRepository(), NewMockUserRepository()
	id := seedTeam(t, teams, "a", nil)
	seedTeamUser(t, users, "user-abc", "alice", "local")

	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(injectAuthContext("admin-1", "admin"))
	r.PUT("/api/v1/teams/:id/members/:userId", NewTeamHandler(teams, caseFoldUserRepo{users}).AddTeamMember)

	w := teamDo(r, "PUT", "/api/v1/teams/"+id+"/members/USER-ABC", "")
	require.Equal(t, 204, w.Code)
	members, err := teams.ListMemberIDs(context.Background(), id)
	require.NoError(t, err)
	assert.Equal(t, []string{"user-abc"}, members, "the member list joins on the stored user ID")
}
