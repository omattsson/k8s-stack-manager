package database

import (
	"context"
	"errors"
	"testing"
	"time"

	"backend/internal/models"
	"backend/pkg/dberrors"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func strPtr(s string) *string { return &s }

// createColumnsInstance creates an instance with every edited column set and
// returns the stored copy.
func createColumnsInstance(t *testing.T, repo *GORMStackInstanceRepository, name string) *models.StackInstance {
	t.Helper()
	exp := time.Now().UTC().Add(time.Hour)
	stopped := time.Now().UTC().Add(-time.Hour)
	inst := &models.StackInstance{
		Name: name, StackDefinitionID: "d1", Namespace: "stack-" + name, OwnerID: "o1",
		Branch: "main", Status: models.StackStatusDeploying, ErrorMessage: "boom",
		TeamID: strPtr("t1"), TTLMinutes: 60, ExpiresAt: &exp, StoppedAt: &stopped, ClusterID: "c1",
	}
	require.NoError(t, repo.Create(context.Background(), inst))
	stored, err := repo.FindByID(context.Background(), inst.ID)
	require.NoError(t, err)
	return stored
}

func findInstance(t *testing.T, repo *GORMStackInstanceRepository, id string) *models.StackInstance {
	t.Helper()
	got, err := repo.FindByID(context.Background(), id)
	require.NoError(t, err)
	return got
}

// updateColumnsCases run on SQLite and on MySQL (#869).
var updateColumnsCases = []struct {
	name string
	run  func(t *testing.T, repo *GORMStackInstanceRepository)
}{
	{name: "a lifecycle write from a stale copy keeps a settings edit", run: func(t *testing.T, repo *GORMStackInstanceRepository) {
		ctx := context.Background()
		stored := createColumnsInstance(t, repo, "stale-lifecycle")
		stale := *stored

		edit := *stored
		exp := time.Now().UTC().Add(3 * time.Hour)
		edit.Name, edit.Branch, edit.TeamID, edit.TTLMinutes, edit.ExpiresAt = "renamed", "dev", strPtr("t2"), 180, &exp
		require.NoError(t, repo.UpdateColumns(ctx, &edit, models.InstanceSettingsColumns...))

		deployed := time.Now().UTC()
		stale.Status, stale.ErrorMessage, stale.LastDeployedValues, stale.LastDeployedAt = models.StackStatusRunning, "", "v2", &deployed
		require.NoError(t, repo.UpdateColumns(ctx, &stale, models.InstanceLifecycleColumns...))

		got := findInstance(t, repo, stored.ID)
		assert.Equal(t, "renamed", got.Name)
		assert.Equal(t, "dev", got.Branch)
		assert.Equal(t, strPtr("t2"), got.TeamID)
		assert.Equal(t, 180, got.TTLMinutes)
		require.NotNil(t, got.ExpiresAt)
		assert.WithinDuration(t, exp, *got.ExpiresAt, time.Second)
		assert.Equal(t, models.StackStatusRunning, got.Status)
		assert.Equal(t, "v2", got.LastDeployedValues)
		assert.NotNil(t, got.LastDeployedAt)
	}},
	{name: "a settings write from a stale copy keeps the status", run: func(t *testing.T, repo *GORMStackInstanceRepository) {
		ctx := context.Background()
		stored := createColumnsInstance(t, repo, "stale-settings")
		stale := *stored

		done := *stored
		done.Status, done.ErrorMessage, done.LastDeployedValues = models.StackStatusRunning, "", "v2"
		require.NoError(t, repo.UpdateColumns(ctx, &done, models.InstanceLifecycleColumns...))

		stale.Name = "renamed"
		require.NoError(t, repo.UpdateColumns(ctx, &stale, models.InstanceSettingsColumns...))

		got := findInstance(t, repo, stored.ID)
		assert.Equal(t, "renamed", got.Name)
		assert.Equal(t, models.StackStatusRunning, got.Status)
		assert.Empty(t, got.ErrorMessage)
		assert.Equal(t, "v2", got.LastDeployedValues)
	}},
	{name: "zero values are written", run: func(t *testing.T, repo *GORMStackInstanceRepository) {
		ctx := context.Background()
		stored := createColumnsInstance(t, repo, "zero")
		inst := *stored
		inst.Status, inst.ErrorMessage, inst.StoppedAt = models.StackStatusRunning, "", nil
		inst.TeamID, inst.TTLMinutes, inst.ExpiresAt = nil, 0, nil
		require.NoError(t, repo.UpdateColumns(ctx, &inst, models.InstanceLifecycleColumns...))
		require.NoError(t, repo.UpdateColumns(ctx, &inst, models.InstanceSettingsColumns...))

		got := findInstance(t, repo, stored.ID)
		assert.Empty(t, got.ErrorMessage)
		assert.Nil(t, got.StoppedAt)
		assert.Nil(t, got.TeamID)
		assert.Zero(t, got.TTLMinutes)
		assert.Nil(t, got.ExpiresAt)
	}},
	{name: "only an expiry change clears the expiry warning", run: func(t *testing.T, repo *GORMStackInstanceRepository) {
		ctx := context.Background()
		stored := createColumnsInstance(t, repo, "warned")
		marked, err := repo.MarkExpiryWarned(ctx, stored.ID, *stored.ExpiresAt, time.Now().UTC())
		require.NoError(t, err)
		require.True(t, marked)

		inst := *stored
		inst.Status = models.StackStatusRunning
		require.NoError(t, repo.UpdateColumns(ctx, &inst, models.InstanceLifecycleColumns...))
		assert.True(t, isWarned(t, repo, stored.ID), "a lifecycle write keeps the warning")

		inst.Name = "renamed"
		require.NoError(t, repo.UpdateColumns(ctx, &inst, models.InstanceSettingsColumns...))
		assert.True(t, isWarned(t, repo, stored.ID), "the same expiry keeps the warning")

		later := stored.ExpiresAt.Add(time.Hour)
		inst.ExpiresAt = &later
		require.NoError(t, repo.UpdateColumns(ctx, &inst, "expires_at"))
		assert.False(t, isWarned(t, repo, stored.ID), "a new expiry clears the warning")
	}},
	{name: "updated_at moves and an unchanged rewrite succeeds", run: func(t *testing.T, repo *GORMStackInstanceRepository) {
		ctx := context.Background()
		stored := createColumnsInstance(t, repo, "unchanged")
		inst := *stored
		require.NoError(t, repo.UpdateColumns(ctx, &inst, models.InstanceSettingsColumns...))
		require.NoError(t, repo.UpdateColumns(ctx, &inst, models.InstanceSettingsColumns...))
		got := findInstance(t, repo, stored.ID)
		assert.False(t, got.UpdatedAt.Before(stored.UpdatedAt))
	}},
	{name: "cluster_id is written alone", run: func(t *testing.T, repo *GORMStackInstanceRepository) {
		ctx := context.Background()
		stored := createColumnsInstance(t, repo, "cluster")
		inst := *stored
		inst.ClusterID, inst.Name = "c2", "not-written"
		require.NoError(t, repo.UpdateColumns(ctx, &inst, "cluster_id"))
		got := findInstance(t, repo, stored.ID)
		assert.Equal(t, "c2", got.ClusterID)
		assert.Equal(t, "cluster", got.Name)
	}},
	{name: "a missing row is not found and is not inserted", run: func(t *testing.T, repo *GORMStackInstanceRepository) {
		ctx := context.Background()
		inst := &models.StackInstance{ID: "missing", Name: "ghost", Namespace: "stack-ghost", Status: models.StackStatusRunning}
		err := repo.UpdateColumns(ctx, inst, models.InstanceLifecycleColumns...)
		require.Error(t, err)
		assert.True(t, errors.Is(err, dberrors.ErrNotFound), err.Error())
		_, err = repo.FindByID(ctx, "missing")
		assert.Error(t, err)
	}},
	{name: "an empty or unknown column list is refused", run: func(t *testing.T, repo *GORMStackInstanceRepository) {
		ctx := context.Background()
		stored := createColumnsInstance(t, repo, "refused")
		inst := *stored
		inst.Namespace, inst.Status = "stack-other", models.StackStatusRunning
		assert.Error(t, repo.UpdateColumns(ctx, &inst))
		for _, col := range []string{"namespace", "expiry_warned_at", "delete_after_clean", "updated_at", "Status"} {
			assert.Error(t, repo.UpdateColumns(ctx, &inst, "status", col), col)
		}
		got := findInstance(t, repo, stored.ID)
		assert.Equal(t, stored.Namespace, got.Namespace)
		assert.Equal(t, models.StackStatusDeploying, got.Status, "a refused list writes nothing")
	}},
}

func TestUpdateColumns(t *testing.T) {
	t.Parallel()
	for _, tt := range updateColumnsCases {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			tt.run(t, setupStackInstanceRepo(t))
		})
	}
}
