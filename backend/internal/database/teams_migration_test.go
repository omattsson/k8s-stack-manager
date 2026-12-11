package database

import (
	"testing"

	"backend/internal/models"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestTeamsMigration_UpDown(t *testing.T) {
	t.Parallel()
	db := setupTestDBWithAllTables(t)
	m := db.Migrator()
	create, addCol := createTeamsMigration(), addTeamIDMigration()
	assert.Equal(t, "20261211000070", create.Version)
	assert.Equal(t, "20261211000071", addCol.Version)

	stacks := []interface{}{&models.StackInstance{}, &models.StackDefinition{}, &models.StackTemplate{}}
	state := func(want bool) {
		t.Helper()
		assert.Equal(t, want, m.HasTable(&models.Team{}), "teams table")
		assert.Equal(t, want, m.HasTable(&models.TeamMember{}), "team_members table")
		assert.Equal(t, want, m.HasColumn(&models.Team{}, "oidc_group"), "column teams.oidc_group")
		assert.Equal(t, want, m.HasIndex(&models.Team{}, "idx_teams_name"), "unique index on teams.name")
		assert.Equal(t, want, m.HasIndex(&models.Team{}, "idx_teams_oidc_group"), "unique index on teams.oidc_group")
		assert.Equal(t, want, m.HasIndex(&models.TeamMember{}, "idx_team_members_user"), "index on team_members.user_id")
		for _, s := range stacks {
			assert.Equal(t, want, m.HasColumn(s, "TeamID"), "team_id column of %T", s)
			assert.Equal(t, want, m.HasIndex(s, "TeamID"), "team_id index of %T", s)
		}
	}

	// Start from the schema before the migrations.
	require.NoError(t, addCol.Down(db))
	require.NoError(t, create.Down(db))
	state(false)
	require.NoError(t, addCol.Down(db), "Down must be idempotent")
	require.NoError(t, create.Down(db), "Down must be idempotent")

	// Rows from before the migration keep NULL.
	require.NoError(t, db.Table("stack_instances").Create(map[string]interface{}{"id": "i1", "name": "i1"}).Error)
	require.NoError(t, db.Table("stack_definitions").Create(map[string]interface{}{"id": "d1", "name": "d1"}).Error)
	require.NoError(t, db.Table("stack_templates").Create(map[string]interface{}{"id": "t1", "name": "t1"}).Error)

	require.NoError(t, create.Up(db))
	require.NoError(t, addCol.Up(db))
	require.NoError(t, create.Up(db), "Up must be idempotent")
	require.NoError(t, addCol.Up(db), "Up must be idempotent")
	state(true)

	for _, table := range []string{"stack_instances", "stack_definitions", "stack_templates"} {
		var n int64
		require.NoError(t, db.Table(table).Where("team_id IS NULL").Count(&n).Error)
		assert.Equal(t, int64(1), n, "%s keeps team_id NULL", table)
	}

	require.NoError(t, addCol.Down(db))
	require.NoError(t, create.Down(db))
	state(false)
}
