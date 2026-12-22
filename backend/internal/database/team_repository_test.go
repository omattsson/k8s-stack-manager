package database

import (
	"context"
	"errors"
	"testing"
	"time"

	"backend/internal/models"
	"backend/pkg/dberrors"

	"github.com/go-sql-driver/mysql"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func seedTeamUsers(t *testing.T, db *gorm.DB, ids ...string) {
	t.Helper()
	for _, id := range ids {
		require.NoError(t, db.Create(&models.User{ID: id, Username: id, Role: models.RoleUser}).Error)
	}
}

func newTeam(t *testing.T, r *GORMTeamRepository, name string, group string) *models.Team {
	t.Helper()
	team := &models.Team{Name: name}
	if group != "" {
		team.OIDCGroup = &group
	}
	require.NoError(t, r.Create(context.Background(), team))
	return team
}

func memberIDs(t *testing.T, r *GORMTeamRepository, teamID string) []string {
	t.Helper()
	ids, err := r.ListMemberIDs(context.Background(), teamID)
	require.NoError(t, err)
	return ids
}

func TestGORMTeamRepository_CRUD(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	db := setupTestDBWithAllTables(t)
	r := NewGORMTeamRepository(db)

	b := newTeam(t, r, "  beta ", "group-b")
	a := newTeam(t, r, "alpha", "")
	assert.NotEmpty(t, a.ID)
	assert.Equal(t, "beta", b.Name, "name is trimmed")

	got, err := r.FindByID(ctx, b.ID)
	require.NoError(t, err)
	assert.Equal(t, "beta", got.Name)
	require.NotNil(t, got.OIDCGroup)
	assert.Equal(t, "group-b", *got.OIDCGroup)

	list, err := r.List(ctx)
	require.NoError(t, err)
	require.Len(t, list, 2)
	assert.Equal(t, []string{"alpha", "beta"}, []string{list[0].Name, list[1].Name}, "sorted by name")

	b.Name, b.Description, b.OIDCGroup = "gamma", "d", nil
	require.NoError(t, r.Update(ctx, b))
	got, err = r.FindByID(ctx, b.ID)
	require.NoError(t, err)
	assert.Equal(t, "gamma", got.Name)
	assert.Equal(t, "d", got.Description)
	assert.Nil(t, got.OIDCGroup, "update clears the mapping")

	_, err = r.FindByID(ctx, "missing")
	assert.ErrorIs(t, err, dberrors.ErrNotFound)
	assert.ErrorIs(t, r.Update(ctx, &models.Team{ID: "missing", Name: "x"}), dberrors.ErrNotFound)
	assert.Error(t, r.Create(ctx, &models.Team{Name: " "}), "validation")
}

func TestGORMTeamRepository_Duplicates(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	db := setupTestDBWithAllTables(t)
	r := NewGORMTeamRepository(db)
	a := newTeam(t, r, "Alpha", "Group-A")
	b := newTeam(t, r, "Beta", "")

	g := func(s string) *string { return &s }
	tests := []struct {
		name string
		run  func() error
		want error
	}{
		{"create same name", func() error { return r.Create(ctx, &models.Team{Name: "Alpha"}) }, models.ErrTeamNameExists},
		{"create name with other case", func() error { return r.Create(ctx, &models.Team{Name: "aLPHA"}) }, models.ErrTeamNameExists},
		{"create group with other case", func() error { return r.Create(ctx, &models.Team{Name: "C", OIDCGroup: g("GROUP-a")}) }, models.ErrTeamGroupExists},
		{"update to name of another team", func() error { return r.Update(ctx, &models.Team{ID: b.ID, Name: "alpha"}) }, models.ErrTeamNameExists},
		{"update to group of another team", func() error { return r.Update(ctx, &models.Team{ID: b.ID, Name: "Beta", OIDCGroup: g("group-a")}) }, models.ErrTeamGroupExists},
		{"update keeps own name and group", func() error { return r.Update(ctx, &models.Team{ID: a.ID, Name: "ALPHA", OIDCGroup: g("group-A")}) }, nil},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			err := tt.run()
			if tt.want == nil {
				assert.NoError(t, err)
			} else {
				assert.ErrorIs(t, err, tt.want)
			}
		})
	}
}

func TestGORMTeamRepository_NoMappingStoresNull(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	db := setupTestDBWithAllTables(t)
	r := NewGORMTeamRepository(db)
	blank := "  "
	require.NoError(t, r.Create(ctx, &models.Team{Name: "a", OIDCGroup: &blank}))
	require.NoError(t, r.Create(ctx, &models.Team{Name: "b", OIDCGroup: &blank}), "two teams with no mapping")
	var n int64
	require.NoError(t, db.Model(&models.Team{}).Where("oidc_group IS NULL").Count(&n).Error)
	assert.Equal(t, int64(2), n)
}

func TestGORMTeamRepository_Members(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	db := setupTestDBWithAllTables(t)
	r := NewGORMTeamRepository(db)
	seedTeamUsers(t, db, "u1", "u2")
	t1 := newTeam(t, r, "t1", "")
	t2 := newTeam(t, r, "t2", "")

	changed, err := r.AddMember(ctx, t1.ID, "u1")
	require.NoError(t, err)
	assert.True(t, changed)
	changed, err = r.AddMember(ctx, t1.ID, "u1")
	require.NoError(t, err)
	assert.False(t, changed, "second add is a no-op")
	_, err = r.AddMember(ctx, "missing", "u1")
	assert.ErrorIs(t, err, dberrors.ErrNotFound)
	_, err = r.AddMember(ctx, t1.ID, "missing")
	assert.ErrorIs(t, err, models.ErrTeamUserNotFound)
	assert.NotErrorIs(t, err, dberrors.ErrNotFound)

	_, err = r.AddMember(ctx, t1.ID, "u2")
	require.NoError(t, err)
	_, err = r.AddMember(ctx, t2.ID, "u1")
	require.NoError(t, err)
	assert.Equal(t, []string{"u1", "u2"}, memberIDs(t, r, t1.ID))

	ids, err := r.ListTeamIDsByUser(ctx, "u1")
	require.NoError(t, err)
	assert.ElementsMatch(t, []string{t1.ID, t2.ID}, ids)
	ids, err = r.ListTeamIDsByUser(ctx, "nobody")
	require.NoError(t, err)
	assert.Empty(t, ids)

	changed, err = r.RemoveMember(ctx, t1.ID, "u2")
	require.NoError(t, err)
	assert.True(t, changed)
	changed, err = r.RemoveMember(ctx, t1.ID, "u2")
	require.NoError(t, err)
	assert.False(t, changed, "removing a non-member is a no-op")
}

func TestGORMTeamRepository_NamesByIDs(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	r := NewGORMTeamRepository(setupTestDBWithAllTables(t))
	a := newTeam(t, r, "alpha", "")
	got, err := r.NamesByIDs(ctx, []string{a.ID, "missing"})
	require.NoError(t, err)
	assert.Equal(t, map[string]string{a.ID: "alpha"}, got)
	got, err = r.NamesByIDs(ctx, nil)
	require.NoError(t, err)
	assert.Empty(t, got)
}

func TestGORMTeamRepository_Delete(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	db := setupTestDBWithAllTables(t)
	r := NewGORMTeamRepository(db)
	seedTeamUsers(t, db, "u1")
	doomed := newTeam(t, r, "doomed", "")
	other := newTeam(t, r, "other", "")
	_, err := r.AddMember(ctx, doomed.ID, "u1")
	require.NoError(t, err)
	_, err = r.AddMember(ctx, other.ID, "u1")
	require.NoError(t, err)

	old := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	tables := []string{"stack_instances", "stack_definitions", "stack_templates"}
	for _, tbl := range tables {
		require.NoError(t, db.Table(tbl).Create(map[string]interface{}{"id": tbl + "-d", "name": "d", "team_id": doomed.ID, "updated_at": old}).Error)
		require.NoError(t, db.Table(tbl).Create(map[string]interface{}{"id": tbl + "-o", "name": "o", "team_id": other.ID, "updated_at": old}).Error)
	}

	require.NoError(t, r.Delete(ctx, doomed.ID))

	_, err = r.FindByID(ctx, doomed.ID)
	assert.ErrorIs(t, err, dberrors.ErrNotFound)
	assert.Empty(t, memberIDs(t, r, doomed.ID))
	assert.Equal(t, []string{"u1"}, memberIDs(t, r, other.ID), "other team keeps its member")
	for _, tbl := range tables {
		var row struct {
			TeamID    *string
			UpdatedAt time.Time
		}
		require.NoError(t, db.Table(tbl).Select("team_id, updated_at").Where("id = ?", tbl+"-d").Scan(&row).Error)
		assert.Nil(t, row.TeamID, tbl)
		assert.True(t, row.UpdatedAt.Equal(old), "%s keeps updated_at, got %v", tbl, row.UpdatedAt)
		require.NoError(t, db.Table(tbl).Select("team_id").Where("id = ?", tbl+"-o").Scan(&row).Error)
		require.NotNil(t, row.TeamID, tbl)
		assert.Equal(t, other.ID, *row.TeamID, "%s keeps the other team", tbl)
	}
	assert.ErrorIs(t, r.Delete(ctx, "missing"), dberrors.ErrNotFound)
}

// A team delete removes the team from channel filters (#849). A channel left
// with no filter values is disabled and marked emptied.
func TestGORMTeamRepository_DeleteCleansChannelFilters(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	db := setupTestDBWithAllTables(t)
	r := NewGORMTeamRepository(db)
	channels := NewGORMNotificationChannelRepository(db, "")
	doomed := newTeam(t, r, "doomed", "")
	other := newTeam(t, r, "other", "")

	seed := map[string]models.NotificationChannelFilters{
		"both":     {TeamIDs: []string{doomed.ID, other.ID}},
		"only":     {TeamIDs: []string{doomed.ID}},
		"mixed":    {TeamIDs: []string{doomed.ID}, ClusterIDs: []string{"c1"}},
		"unteamed": {OwnerIDs: []string{doomed.ID}},
	}
	for id, f := range seed {
		require.NoError(t, channels.CreateChannel(ctx, &models.NotificationChannel{
			ID: id, Name: id, WebhookURL: "https://hooks.example.com/" + id, Enabled: true, Filters: f,
		}))
	}

	require.NoError(t, r.Delete(ctx, doomed.ID))

	tests := []struct {
		id          string
		wantFilters models.NotificationChannelFilters
		wantEnabled bool
	}{
		{"both", models.NotificationChannelFilters{TeamIDs: []string{other.ID}}, true},
		{"only", models.NotificationChannelFilters{Emptied: true}, false},
		{"mixed", models.NotificationChannelFilters{ClusterIDs: []string{"c1"}}, true},
		{"unteamed", models.NotificationChannelFilters{OwnerIDs: []string{doomed.ID}}, true},
	}
	for _, tt := range tests {
		ch, err := channels.GetChannel(ctx, tt.id)
		require.NoError(t, err, tt.id)
		assert.Equal(t, tt.wantFilters, ch.Filters, tt.id)
		assert.Equal(t, tt.wantEnabled, ch.Enabled, tt.id)
	}
}

func TestGORMTeamRepository_SyncOIDCMemberships(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	tests := []struct {
		name   string
		groups []string
		want   []string // names of the teams of u1 after the sync
	}{
		{"adds the wanted mapped teams", []string{"group-a", "group-b"}, []string{"a", "b", "manual"}},
		{"matches without case", []string{"GROUP-A"}, []string{"a", "manual"}},
		{"removes mapped rows not in the claim", []string{"group-b"}, []string{"b", "manual"}},
		{"empty list removes all mapped rows", []string{}, []string{"manual"}},
		{"unknown group changes nothing but removals", []string{"other"}, []string{"manual"}},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			db := setupTestDBWithAllTables(t)
			r := NewGORMTeamRepository(db)
			seedTeamUsers(t, db, "u1", "u2")
			a := newTeam(t, r, "a", "group-a")
			newTeam(t, r, "b", "group-b")
			manual := newTeam(t, r, "manual", "")
			_, err := r.AddMember(ctx, a.ID, "u1")
			require.NoError(t, err)
			_, err = r.AddMember(ctx, manual.ID, "u1")
			require.NoError(t, err)
			_, err = r.AddMember(ctx, a.ID, "u2")
			require.NoError(t, err)

			require.NoError(t, r.SyncOIDCMemberships(ctx, "u1", tt.groups))

			ids, err := r.ListTeamIDsByUser(ctx, "u1")
			require.NoError(t, err)
			names, err := r.NamesByIDs(ctx, ids)
			require.NoError(t, err)
			got := []string{}
			for _, n := range names {
				got = append(got, n)
			}
			assert.ElementsMatch(t, tt.want, got)
			assert.Equal(t, []string{"u2"}, filterIDs(memberIDs(t, r, a.ID), "u2"), "other users keep their rows")
		})
	}

	t.Run("missing user adds nothing", func(t *testing.T) {
		t.Parallel()
		db := setupTestDBWithAllTables(t)
		r := NewGORMTeamRepository(db)
		a := newTeam(t, r, "a", "group-a")
		assert.ErrorIs(t, r.SyncOIDCMemberships(ctx, "ghost", []string{"group-a"}), models.ErrTeamUserNotFound)
		assert.Empty(t, memberIDs(t, r, a.ID))
	})
}

func filterIDs(ids []string, keep string) []string {
	out := []string{}
	for _, id := range ids {
		if id == keep {
			out = append(out, id)
		}
	}
	return out
}

func TestGORMUserRepository_DeleteRemovesTeamMembers(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	tests := []struct {
		name   string
		delete func(r *GORMUserRepository, id string) error
	}{
		{"Delete", func(r *GORMUserRepository, id string) error { return r.Delete(ctx, id) }},
		{"DeleteGuarded", func(r *GORMUserRepository, id string) error { return r.DeleteGuarded(ctx, "adm", id) }},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			db := setupTestDBWithAllTables(t)
			teams := NewGORMTeamRepository(db)
			users := NewGORMUserRepository(db)
			require.NoError(t, db.Create(&models.User{ID: "adm", Username: "adm", Role: models.RoleAdmin}).Error)
			seedTeamUsers(t, db, "u1", "u2")
			team := newTeam(t, teams, "t", "")
			for _, u := range []string{"u1", "u2"} {
				_, err := teams.AddMember(ctx, team.ID, u)
				require.NoError(t, err)
			}
			require.NoError(t, tt.delete(users, "u1"))
			assert.Equal(t, []string{"u2"}, memberIDs(t, teams, team.ID))
		})
	}
}

func TestTeamWriteError_ClassifiesByIndex(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name string
		err  error
		want error
	}{
		{"mysql name index, value contains oidc_group", &mysql.MySQLError{Number: mysqlErrDuplicateEntry, Message: "Duplicate entry 'my oidc_group' for key 'teams.idx_teams_name'"}, models.ErrTeamNameExists},
		{"mysql name index, value contains the group index name", &mysql.MySQLError{Number: mysqlErrDuplicateEntry, Message: "Duplicate entry 'idx_teams_oidc_group' for key 'teams.idx_teams_name'"}, models.ErrTeamNameExists},
		{"mysql group index", &mysql.MySQLError{Number: mysqlErrDuplicateEntry, Message: "Duplicate entry 'group-a' for key 'teams.idx_teams_oidc_group'"}, models.ErrTeamGroupExists},
		{"sqlite name", errors.New("UNIQUE constraint failed: teams.name"), models.ErrTeamNameExists},
		{"sqlite group", errors.New("UNIQUE constraint failed: teams.oidc_group"), models.ErrTeamGroupExists},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			assert.ErrorIs(t, teamWriteError("op", tt.err), tt.want)
		})
	}
}
