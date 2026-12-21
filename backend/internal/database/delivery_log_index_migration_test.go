package database

import (
	"testing"

	"backend/internal/models"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// TestMigration_DeliveryLogLatestIndex checks migration 72 (#834): the index
// exists after the migrations, and Up and Down can run again.
func TestMigration_DeliveryLogLatestIndex(t *testing.T) {
	t.Parallel()
	db := setupMigrationTestDB(t)
	require.NoError(t, db.AutoMigrate())

	m := db.DB.Migrator()
	assert.True(t, m.HasIndex(&models.NotificationDeliveryLog{}, deliveryLogLatestIndexName))

	mig := deliveryLogLatestIndexMigration()
	assert.Equal(t, "20261221000072", mig.Version)
	require.NoError(t, mig.Up(db.DB), "Up on an existing index")
	require.NoError(t, mig.Down(db.DB))
	assert.False(t, m.HasIndex(&models.NotificationDeliveryLog{}, deliveryLogLatestIndexName))
	require.NoError(t, mig.Down(db.DB), "Down without the index")
	require.NoError(t, mig.Up(db.DB))
	assert.True(t, m.HasIndex(&models.NotificationDeliveryLog{}, deliveryLogLatestIndexName))
}

func TestMigration_DeliveryLogLatestIndexWithoutTable(t *testing.T) {
	t.Parallel()
	db := setupMigrationTestDB(t)
	mig := deliveryLogLatestIndexMigration()
	require.NoError(t, mig.Up(db.DB), "Up without the table")
	require.NoError(t, mig.Down(db.DB), "Down without the table")
}
