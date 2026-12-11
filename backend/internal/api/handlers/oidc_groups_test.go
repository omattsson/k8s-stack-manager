package handlers

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"backend/internal/config"
	"backend/internal/models"
	"backend/internal/sessionstore"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// oidcGroupsLogin runs one callback and returns the Location header.
func oidcGroupsLogin(t *testing.T, h *OIDCHandler, store sessionstore.SessionStore) string {
	t.Helper()
	require.NoError(t, store.SaveOIDCState(context.Background(), "groups-state", sessionstore.OIDCStateData{
		CodeVerifier: "test-verifier", RedirectURL: "/",
	}, 5*time.Minute))
	r := setupOIDCRouter(h.Callback, http.MethodGet, "/api/v1/auth/oidc/callback")
	w := httptest.NewRecorder()
	req, err := http.NewRequest(http.MethodGet, "/api/v1/auth/oidc/callback?code=c&state=groups-state", nil)
	require.NoError(t, err)
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusFound, w.Code)
	return w.Header().Get("Location")
}

func withGroupsClaim(claim string) func(*config.OIDCConfig) {
	return func(c *config.OIDCConfig) { c.GroupsClaim = claim }
}

func mappedTeam(t *testing.T, repo *MockTeamRepository, name string, group *string) string {
	t.Helper()
	team := &models.Team{Name: name, OIDCGroup: group}
	require.NoError(t, repo.Create(context.Background(), team))
	return team.ID
}

func TestOIDCCallback_GroupsSync(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name       string
		claims     map[string]any
		groupsCfg  string
		noRepo     bool
		repoErr    error
		wantCalls  int
		wantGroups []string
	}{
		{"groups in the claim are synced", map[string]any{"groups": []string{"group-a", "group-b"}}, "groups", false, nil, 1, []string{"group-a", "group-b"}},
		{"missing claim does not call the sync", nil, "groups", false, nil, 0, nil},
		{"empty claim calls the sync with an empty list", map[string]any{"groups": []string{}}, "groups", false, nil, 1, []string{}},
		{"sync off: no call even when the token has groups", map[string]any{"groups": []string{"group-a"}}, "", false, nil, 0, nil},
		{"sync error does not block the login", map[string]any{"groups": []string{"group-a"}}, "groups", false, errors.New("db down"), 1, []string{"group-a"}},
		{"no team repository set: login works", map[string]any{"groups": []string{"group-a"}}, "groups", true, nil, 0, nil},
	}

	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			h, store, userRepo := newOIDCHandlerSetupClaims(t, false, tt.claims, withGroupsClaim(tt.groupsCfg))
			teams := NewMockTeamRepository()
			if !tt.noRepo {
				h.SetTeamRepository(teams)
			}
			teams.SetError(tt.repoErr)

			loc := oidcGroupsLogin(t, h, store)
			assert.Contains(t, loc, "token=", "the login succeeds")

			require.Len(t, teams.SyncCalls, tt.wantCalls)
			if tt.wantCalls == 1 {
				users, err := userRepo.List(context.Background())
				require.NoError(t, err)
				require.Len(t, users, 1)
				assert.Equal(t, users[0].ID, teams.SyncCalls[0].UserID)
				assert.Equal(t, tt.wantGroups, teams.SyncCalls[0].Groups)
			}
		})
	}
}

// Not parallel: it shortens the package-level teamSyncTimeout.
func TestOIDCCallback_GroupsSync_StalledSyncKeepsTheLoginBudget(t *testing.T) {
	saved := teamSyncTimeout
	teamSyncTimeout = 50 * time.Millisecond
	t.Cleanup(func() { teamSyncTimeout = saved })

	h, store, _ := newOIDCHandlerSetupClaims(t, false, map[string]any{"groups": []string{"group-a"}}, withGroupsClaim("groups"))
	teams := NewMockTeamRepository()
	teams.SyncBlock = true
	h.SetTeamRepository(teams)

	loc := oidcGroupsLogin(t, h, store)
	assert.Contains(t, loc, "token=", "a stalled sync must not use up the budget of the later login steps")
}

func TestOIDCCallback_GroupsSync_ExistingUser(t *testing.T) {
	t.Parallel()

	h, store, userRepo := newOIDCHandlerSetupClaims(t, false, map[string]any{"groups": []string{"Group-A"}}, withGroupsClaim("groups"))
	teams := NewMockTeamRepository()
	h.SetTeamRepository(teams)
	ctx := context.Background()

	require.NoError(t, userRepo.Create(ctx, &models.User{
		ID: "sso-1", Username: "oidcuser@example.com", AuthProvider: "oidc", ExternalID: stringPtr("oidc-user-001"),
	}))
	inGroup := mappedTeam(t, teams, "team-a", stringPtr("group-a"))
	left := mappedTeam(t, teams, "team-b", stringPtr("group-b"))
	_, _ = teams.AddMember(ctx, left, "sso-1")

	oidcGroupsLogin(t, h, store)

	ids, err := teams.ListTeamIDsByUser(ctx, "sso-1")
	require.NoError(t, err)
	assert.Equal(t, []string{inGroup}, ids, "joined the mapped team, left the other one")
}

func TestOIDCCallback_GroupsSync_LinkedLocalUser(t *testing.T) {
	t.Parallel()

	h, store, userRepo := newOIDCHandlerSetupClaims(t, false, map[string]any{"groups": []string{"other-group"}}, withGroupsClaim("groups"))
	teams := NewMockTeamRepository()
	h.SetTeamRepository(teams)
	ctx := context.Background()

	require.NoError(t, userRepo.Create(ctx, &models.User{
		ID: "local-1", Username: "oidcuser@example.com", AuthProvider: "local",
	}))
	mapped := mappedTeam(t, teams, "team-a", stringPtr("group-a"))
	plain := mappedTeam(t, teams, "team-plain", nil)
	_, _ = teams.AddMember(ctx, mapped, "local-1")
	_, _ = teams.AddMember(ctx, plain, "local-1")

	oidcGroupsLogin(t, h, store)

	u, err := userRepo.FindByUsername(ctx, "oidcuser@example.com")
	require.NoError(t, err)
	require.Equal(t, "oidc", u.AuthProvider, "the local user is linked at this login")
	ids, err := teams.ListTeamIDsByUser(ctx, "local-1")
	require.NoError(t, err)
	assert.Equal(t, []string{plain}, ids, "mapped-team row deleted, unmapped-team row stays")
}
