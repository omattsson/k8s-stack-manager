package ttl

import (
	"context"
	"errors"
	"testing"
	"time"

	"backend/internal/models"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// renamingStopper renames the instance (a user edit), records a deploy result
// and then fails, so the reaper marks its stale copy stopped.
type renamingStopper struct {
	repo     *mockInstanceRepo
	deployed time.Time
}

func (s renamingStopper) StopInstance(ctx context.Context, inst *models.StackInstance) error {
	s.repo.mu.Lock()
	s.repo.items[inst.ID].Name = "renamed"
	s.repo.items[inst.ID].LastDeployedAt = &s.deployed
	s.repo.mu.Unlock()
	return errors.New("helm down")
}

// The direct stop of the reaper writes only the columns it sets, so a user
// edit or a deploy result after its read survives (#869).
func TestReaper_DirectStopKeepsConcurrentWrites(t *testing.T) {
	t.Parallel()
	repo := newMockInstanceRepo()
	past := time.Now().Add(-time.Minute)
	require.NoError(t, repo.Create(context.Background(), &models.StackInstance{
		ID: "i1", Name: "before", Status: models.StackStatusRunning, ExpiresAt: &past,
	}))

	deployed := time.Now().UTC()
	NewReaper(repo, nil, nil, renamingStopper{repo: repo, deployed: deployed}, time.Hour).processExpired(context.Background())

	repo.mu.RLock()
	defer repo.mu.RUnlock()
	assert.Equal(t, models.StackStatusStopped, repo.items["i1"].Status)
	assert.Equal(t, "renamed", repo.items["i1"].Name)
	require.NotNil(t, repo.items["i1"].LastDeployedAt)
	assert.Equal(t, deployed, *repo.items["i1"].LastDeployedAt)
}
