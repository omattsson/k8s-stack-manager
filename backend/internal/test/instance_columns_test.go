package test

import (
	"errors"
	"testing"
	"time"

	"backend/internal/models"
	"backend/pkg/dberrors"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestUpdateInstanceColumns(t *testing.T) {
	t.Parallel()
	team := "t2"
	old := time.Now().Add(-time.Hour)
	stored := &models.StackInstance{ID: "i1", Name: "old", Status: "deploying", TTLMinutes: 60, Namespace: "ns", UpdatedAt: old}
	rows := map[string]*models.StackInstance{"i1": stored}
	src := &models.StackInstance{ID: "i1", Name: "new", Status: "running", TTLMinutes: 0, TeamID: &team, Namespace: "other", UpdatedAt: old}

	require.NoError(t, UpdateInstanceColumns(rows, src, []string{"status", "ttl_minutes", "team_id"}))

	assert.Equal(t, "running", stored.Status)
	assert.Zero(t, stored.TTLMinutes)
	assert.Equal(t, &team, stored.TeamID)
	assert.True(t, stored.UpdatedAt.After(old), "updated_at is stamped as the repository does")
	assert.Equal(t, "old", stored.Name)
	assert.Equal(t, "ns", stored.Namespace)
}

func TestUpdateInstanceColumns_Refused(t *testing.T) {
	t.Parallel()
	rows := map[string]*models.StackInstance{"i1": {ID: "i1", Namespace: "ns", Status: "deploying"}}
	src := &models.StackInstance{ID: "i1", Namespace: "other", Status: "running"}

	assert.Error(t, UpdateInstanceColumns(rows, src, nil))
	assert.Error(t, UpdateInstanceColumns(rows, src, []string{"status", "namespace"}))
	assert.Error(t, UpdateInstanceColumns(rows, src, []string{"stauts"}))
	assert.Equal(t, "deploying", rows["i1"].Status, "a refused list writes nothing")

	err := UpdateInstanceColumns(rows, &models.StackInstance{ID: "missing"}, []string{"status"})
	assert.True(t, errors.Is(err, dberrors.ErrNotFound))
}
