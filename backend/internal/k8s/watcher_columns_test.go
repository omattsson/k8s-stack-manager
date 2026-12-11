package k8s

import (
	"context"
	"testing"
	"time"

	"backend/internal/models"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The error write of the watcher fallback keeps a deploy result that landed
// after the poll read the instance (#869).
func TestWatcherErrorWrite_KeepsAConcurrentDeployResult(t *testing.T) {
	t.Parallel()
	repo := newMockInstanceRepo()
	stale := &models.StackInstance{ID: "i1", Namespace: "ns", Status: models.StackStatusRunning}
	require.NoError(t, repo.Create(context.Background(), stale))
	deployed := time.Now().UTC().Truncate(time.Second)
	fresh := *stale
	fresh.LastDeployedAt = &deployed
	require.NoError(t, repo.UpdateColumns(context.Background(), &fresh, "last_deployed_at"))
	w := NewWatcher(&mockClientProvider{}, repo, &mockBroadcaster{}, time.Second)

	w.handleStatusTransition(context.Background(), stale, &NamespaceStatus{Status: StatusError})

	got, err := repo.FindByID(context.Background(), "i1")
	require.NoError(t, err)
	assert.Equal(t, models.StackStatusError, got.Status)
	require.NotNil(t, got.LastDeployedAt)
	assert.Equal(t, deployed, *got.LastDeployedAt)
}
