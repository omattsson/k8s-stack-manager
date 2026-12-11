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
