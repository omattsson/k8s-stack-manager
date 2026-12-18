package database

import (
	"context"
	"fmt"
	"testing"

	"backend/internal/models"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// TestGORMTemplateChartConfigRepository_CountByTemplateIDs checks the grouped
// chart count of the template list (#826).
func TestGORMTemplateChartConfigRepository_CountByTemplateIDs(t *testing.T) {
	t.Parallel()
	db := setupTestDBWithAllTables(t)
	repo := NewGORMTemplateChartConfigRepository(db)

	for i, tmplID := range []string{"t1", "t1", "t2", "t3"} {
		require.NoError(t, repo.Create(context.Background(), &models.TemplateChartConfig{
			ID:              fmt.Sprintf("tc%d", i),
			StackTemplateID: tmplID,
			ChartName:       fmt.Sprintf("chart-%d", i),
		}))
	}

	got, err := repo.CountByTemplateIDs(context.Background(), []string{"t1", "t2", "empty"})
	require.NoError(t, err)
	assert.Equal(t, map[string]int{"t1": 2, "t2": 1}, got)

	none, err := repo.CountByTemplateIDs(context.Background(), nil)
	require.NoError(t, err)
	assert.Empty(t, none)
}
