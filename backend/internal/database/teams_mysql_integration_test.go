//go:build integration

package database

import (
	"context"
	"sync"
	"testing"
	"time"

	"backend/internal/models"
	"backend/pkg/dberrors"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// TestDatabaseMySQL_Teams checks the MySQL SQL of the team repository: the
// case-insensitive duplicates, FOR SHARE, the clear of team_id without a
// change of updated_at, and the sync (#120).
func TestDatabaseMySQL_Teams(t *testing.T) {
	db := setupMySQLTestDB(t)
	ctx := context.Background()
	r := NewGORMTeamRepository(db)
	seedTeamUsers(t, db, "u1", "u2")

	a := newTeam(t, r, "Alpha", "Group-A")
	b := newTeam(t, r, "Beta", "")
	newTeam(t, r, "Gamma", "")
	assert.ErrorIs(t, r.Create(ctx, &models.Team{Name: "alpha"}), models.ErrTeamNameExists)
	g := "GROUP-a"
	assert.ErrorIs(t, r.Create(ctx, &models.Team{Name: "Delta", OIDCGroup: &g}), models.ErrTeamGroupExists)

	changed, err := r.AddMember(ctx, a.ID, "u1")
	require.NoError(t, err)
	assert.True(t, changed)
	changed, err = r.AddMember(ctx, a.ID, "u1")
	require.NoError(t, err)
	assert.False(t, changed)
	_, err = r.AddMember(ctx, a.ID, "nobody")
	assert.ErrorIs(t, err, models.ErrTeamUserNotFound)
	_, err = r.AddMember(ctx, "missing", "u1")
	assert.ErrorIs(t, err, dberrors.ErrNotFound)
	_, err = r.AddMember(ctx, b.ID, "u1")
	require.NoError(t, err)

	require.NoError(t, r.SyncOIDCMemberships(ctx, "u1", []string{"other"}))
	ids, err := r.ListTeamIDsByUser(ctx, "u1")
	require.NoError(t, err)
	assert.Equal(t, []string{b.ID}, ids, "the mapped row goes, the manual row stays")
	require.NoError(t, r.SyncOIDCMemberships(ctx, "u2", []string{"group-A"}))
	assert.Equal(t, []string{"u2"}, memberIDs(t, r, a.ID))

	old := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	require.NoError(t, db.Table("stack_instances").Create(map[string]interface{}{"id": "i1", "name": "i1", "team_id": b.ID, "updated_at": old}).Error)
	require.NoError(t, r.Delete(ctx, b.ID))
	var row struct {
		TeamID    *string
		UpdatedAt time.Time
	}
	require.NoError(t, db.Table("stack_instances").Select("team_id, updated_at").Where("id = ?", "i1").Scan(&row).Error)
	assert.Nil(t, row.TeamID)
	assert.True(t, row.UpdatedAt.Equal(old), "got %v", row.UpdatedAt)
	assert.Empty(t, memberIDs(t, r, b.ID))
}

// TestDatabaseMySQL_TeamsConcurrentDeletes checks that a delete racing with
// AddMember or the sync leaves no member row without its team or user.
func TestDatabaseMySQL_TeamsConcurrentDeletes(t *testing.T) {
	db := setupMySQLTestDB(t)
	ctx := context.Background()
	r := NewGORMTeamRepository(db)
	users := NewGORMUserRepository(db)

	for i := 0; i < 20; i++ {
		seedTeamUsers(t, db, "ru")
		team := newTeam(t, r, "race", "race-group")
		var wg sync.WaitGroup
		wg.Add(4)
		go func() { defer wg.Done(); _, _ = r.AddMember(ctx, team.ID, "ru") }()
		go func() { defer wg.Done(); _ = r.SyncOIDCMemberships(ctx, "ru", []string{"race-group"}) }()
		go func() { defer wg.Done(); _ = r.Delete(ctx, team.ID) }()
		go func() { defer wg.Done(); _ = users.Delete(ctx, "ru") }()
		wg.Wait()

		var orphans int64
		require.NoError(t, db.Model(&models.TeamMember{}).
			Where("team_id NOT IN (SELECT id FROM teams) OR user_id NOT IN (SELECT id FROM users)").
			Count(&orphans).Error)
		require.Zero(t, orphans, "round %d", i)
		db.Exec("DELETE FROM team_members")
		db.Exec("DELETE FROM teams")
		db.Exec("DELETE FROM users")
	}
}

// TestDatabaseMySQL_TeamUpdateWithoutChange checks that an update that changes
// no value is not reported as "not found": MySQL counts changed rows.
func TestDatabaseMySQL_TeamUpdateWithoutChange(t *testing.T) {
	db := setupMySQLTestDB(t)
	r := NewGORMTeamRepository(db)
	team := newTeam(t, r, "Same", "")
	fixed := team.UpdatedAt
	require.NoError(t, db.Model(&models.Team{}).Where("id = ?", team.ID).UpdateColumn("updated_at", fixed).Error)
	// Same values and the same updated_at as stored: 0 changed rows.
	require.NoError(t, db.Callback().Update().Before("gorm:update").Register("test:fixed_updated_at", func(tx *gorm.DB) {
		if m, ok := tx.Statement.Dest.(map[string]interface{}); ok {
			m["updated_at"] = fixed
		}
	}))
	defer func() { _ = db.Callback().Update().Remove("test:fixed_updated_at") }()
	assert.NoError(t, r.Update(context.Background(), team))
}

// TestDatabaseMySQL_TeamFilter checks the team and team-member conditions of
// the three paged lists on MySQL, with the total of a small page (#120).
func TestDatabaseMySQL_TeamFilter(t *testing.T) {
	db := setupMySQLTestDB(t)
	ctx := context.Background()
	seedTeamMembers(t, db)
	t1, t2 := "t1", "t2"

	instances := NewGORMStackInstanceRepository(db)
	for _, i := range []models.StackInstance{
		{Name: "a1", Namespace: "ns-a1", OwnerID: "o", StackDefinitionID: "d", Status: models.StackStatusDraft, TeamID: &t1},
		{Name: "a2", Namespace: "ns-a2", OwnerID: "o", StackDefinitionID: "d", Status: models.StackStatusDraft, TeamID: &t2},
		{Name: "a3", Namespace: "ns-a3", OwnerID: "o", StackDefinitionID: "d", Status: models.StackStatusDraft},
	} {
		i := i
		require.NoError(t, instances.Create(ctx, &i))
	}
	gotI, totalI, err := instances.ListPaged(ctx, models.StackInstanceFilter{TeamMemberID: "m1"}, 1, 0)
	require.NoError(t, err)
	assert.Equal(t, 2, totalI)
	require.Len(t, gotI, 1)
	require.NotNil(t, gotI[0].TeamID)
	_, totalI, err = instances.ListPaged(ctx, models.StackInstanceFilter{TeamMemberID: "m2"}, 10, 0)
	require.NoError(t, err)
	assert.Equal(t, 1, totalI)
	_, totalI, err = instances.ListPaged(ctx, models.StackInstanceFilter{TeamMemberID: "m3"}, 10, 0)
	require.NoError(t, err)
	assert.Equal(t, 0, totalI)

	defs := NewGORMStackDefinitionRepository(db)
	for _, d := range []models.StackDefinition{
		{ID: "d1", Name: "d1", OwnerID: "o", TeamID: &t1},
		{ID: "d2", Name: "d2", OwnerID: "o", TeamID: &t2},
		{ID: "d3", Name: "d3", OwnerID: "o"},
	} {
		d := d
		require.NoError(t, defs.Create(ctx, &d))
	}
	gotD, totalD, err := defs.ListPaged(ctx, models.StackDefinitionFilter{TeamMemberID: "m1"}, 1, 0)
	require.NoError(t, err)
	assert.Equal(t, int64(2), totalD)
	require.Len(t, gotD, 1)
	require.NotNil(t, gotD[0].TeamID)
	_, totalD, err = defs.ListPaged(ctx, models.StackDefinitionFilter{TeamID: t2}, 10, 0)
	require.NoError(t, err)
	assert.Equal(t, int64(1), totalD)

	templates := NewGORMStackTemplateRepository(db)
	for _, tpl := range []models.StackTemplate{
		{ID: "x1", Name: "x1", OwnerID: "o", IsPublished: true, TeamID: &t1},
		{ID: "x2", Name: "x2", OwnerID: "o", IsPublished: false, TeamID: &t2},
		{ID: "x3", Name: "x3", OwnerID: "o", IsPublished: true},
	} {
		tpl := tpl
		require.NoError(t, templates.Create(ctx, &tpl))
	}
	_, totalT, err := templates.ListPaged(ctx, 1, 0, models.StackTemplateFilter{TeamMemberID: "m1"})
	require.NoError(t, err)
	assert.Equal(t, int64(2), totalT)
	gotT, totalT, err := templates.ListPublishedPaged(ctx, 10, 0, models.StackTemplateFilter{TeamMemberID: "m1"})
	require.NoError(t, err)
	assert.Equal(t, int64(1), totalT)
	require.Len(t, gotT, 1)
	require.NotNil(t, gotT[0].TeamID)
}

// TestDatabaseMySQL_TeamUpdateDuringDelete checks that Update reports not
// found when a delete of the team commits while Update runs.
func TestDatabaseMySQL_TeamUpdateDuringDelete(t *testing.T) {
	db := setupMySQLTestDB(t)
	r := NewGORMTeamRepository(db)
	team := newTeam(t, r, "Doomed", "")

	del := db.Begin()
	require.NoError(t, del.Exec("DELETE FROM teams WHERE id = ?", team.ID).Error)
	done := make(chan error, 1)
	go func() {
		team.Name = "Renamed"
		done <- r.Update(context.Background(), team)
	}()
	require.Eventually(t, func() bool { // commit only once Update waits on the row lock
		var waiting int64
		db.Raw("SELECT COUNT(*) FROM performance_schema.data_lock_waits").Scan(&waiting)
		return waiting > 0
	}, 10*time.Second, 20*time.Millisecond)
	require.NoError(t, del.Commit().Error)

	select {
	case err := <-done:
		assert.ErrorIs(t, err, dberrors.ErrNotFound)
	case <-time.After(10 * time.Second):
		t.Fatal("Update did not return")
	}
}

// A team delete locks the channel rows it changes (#849): a channel write
// that commits while the delete waits is not overwritten.
func TestDatabaseMySQL_TeamDeleteDuringChannelUpdate(t *testing.T) {
	db := setupMySQLTestDB(t)
	r := NewGORMTeamRepository(db)
	team := newTeam(t, r, "Doomed", "")
	channels := NewGORMNotificationChannelRepository(db, "")
	require.NoError(t, channels.CreateChannel(context.Background(), &models.NotificationChannel{
		ID: "ch-race", Name: "race", WebhookURL: "https://hooks.example.com/race", Enabled: true,
		Filters: models.NotificationChannelFilters{TeamIDs: []string{team.ID, "t-old"}},
	}))

	upd := db.Begin()
	require.NoError(t, upd.Model(&models.NotificationChannel{}).Where("id = ?", "ch-race").
		UpdateColumn("filters", models.NotificationChannelFilters{TeamIDs: []string{team.ID, "t-new"}}).Error)
	done := make(chan error, 1)
	go func() { done <- r.Delete(context.Background(), team.ID) }()
	require.Eventually(t, func() bool { // commit only once Delete waits on the channel row
		var waiting int64
		db.Raw("SELECT COUNT(*) FROM performance_schema.data_lock_waits").Scan(&waiting)
		return waiting > 0
	}, 10*time.Second, 20*time.Millisecond)
	require.NoError(t, upd.Commit().Error)

	select {
	case err := <-done:
		require.NoError(t, err)
	case <-time.After(10 * time.Second):
		t.Fatal("Delete did not return")
	}
	ch, err := channels.GetChannel(context.Background(), "ch-race")
	require.NoError(t, err)
	assert.Equal(t, []string{"t-new"}, ch.Filters.TeamIDs)
}
