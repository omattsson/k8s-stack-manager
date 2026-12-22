package database

import (
	"context"
	"testing"
	"time"

	"backend/internal/models"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestLatestDeliveryByChannel(t *testing.T) {
	t.Parallel()
	db := channelDB(t)
	repo := NewGORMNotificationChannelRepository(db, "")
	ctx := context.Background()
	for _, name := range []string{"one", "two", "quiet"} {
		require.NoError(t, repo.CreateChannel(ctx, newChannel(name, "")))
	}

	t0 := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	logs := []models.NotificationDeliveryLog{
		{ID: "l1", ChannelID: "ch-one", EventType: "deployment.error", Status: "failed", StatusCode: 500, CreatedAt: t0},
		{ID: "l2", ChannelID: "ch-one", EventType: "deployment.success", Status: "success", StatusCode: 200, CreatedAt: t0.Add(time.Hour)},
		{ID: "l3", ChannelID: "ch-one", EventType: "test", Status: "failed", StatusCode: 0, CreatedAt: t0.Add(2 * time.Hour)},
		{ID: "l4", ChannelID: "ch-two", EventType: "deployment.success", Status: "success", StatusCode: 204, CreatedAt: t0},
	}
	for i := range logs {
		require.NoError(t, repo.CreateDeliveryLog(ctx, &logs[i]))
	}

	got, err := repo.LatestDeliveryByChannel(ctx)
	require.NoError(t, err)
	require.Len(t, got, 2, "a channel without logs is not in the map")
	_, quiet := got["ch-quiet"]
	assert.False(t, quiet)

	one := got["ch-one"]
	assert.Equal(t, "failed", one.Status)
	assert.Equal(t, 0, one.StatusCode)
	assert.True(t, one.CreatedAt.Equal(t0.Add(2*time.Hour)), "newest row wins, got %v", one.CreatedAt)

	two := got["ch-two"]
	assert.Equal(t, "success", two.Status)
	assert.Equal(t, 204, two.StatusCode)
}

func TestLatestDeliveryByChannel_Empty(t *testing.T) {
	t.Parallel()
	repo := NewGORMNotificationChannelRepository(channelDB(t), "")
	got, err := repo.LatestDeliveryByChannel(context.Background())
	require.NoError(t, err)
	assert.Empty(t, got)
}
