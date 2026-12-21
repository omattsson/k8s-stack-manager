package database

import (
	"backend/internal/database/schema"
	"backend/internal/models"

	"gorm.io/gorm"
)

// deliveryLogLatestIndexName is the index of the newest-delivery-per-channel query.
const deliveryLogLatestIndexName = "idx_ndl_channel_created"

// deliveryLogLatestIndexMigration is migration 72 (#834). The channel list
// reads MAX(created_at) per channel; this index answers it without a table
// scan. Up and Down are idempotent.
func deliveryLogLatestIndexMigration() schema.Migration {
	return schema.Migration{
		Version:     "20261221000072",
		Name:        "add_delivery_logs_channel_created_index",
		Description: "Add an index on notification_delivery_logs (channel_id, created_at) for the channel list",
		Up: func(tx *gorm.DB) error {
			m := tx.Migrator()
			if !m.HasTable(&models.NotificationDeliveryLog{}) || m.HasIndex(&models.NotificationDeliveryLog{}, deliveryLogLatestIndexName) {
				return nil
			}
			return tx.Exec("CREATE INDEX " + deliveryLogLatestIndexName + " ON notification_delivery_logs (channel_id, created_at)").Error // #nosec G202 -- index name is a constant
		},
		Down: func(tx *gorm.DB) error {
			m := tx.Migrator()
			if m.HasIndex(&models.NotificationDeliveryLog{}, deliveryLogLatestIndexName) {
				return m.DropIndex(&models.NotificationDeliveryLog{}, deliveryLogLatestIndexName)
			}
			return nil
		},
	}
}
