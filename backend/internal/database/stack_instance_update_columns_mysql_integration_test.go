//go:build integration

package database

import "testing"

// MySQL counts an unchanged row as not affected, so the not-found check
// must not trip on an unchanged rewrite (#869).
func TestDatabaseMySQL_UpdateColumns(t *testing.T) {
	db := setupMySQLTestDB(t)
	repo := NewGORMStackInstanceRepository(db)
	for _, tt := range updateColumnsCases {
		t.Run(tt.name, func(t *testing.T) {
			db.Exec("DELETE FROM stack_instances")
			tt.run(t, repo)
		})
	}
}
