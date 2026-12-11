package database

import (
	"context"
	"testing"

	"backend/internal/models"
	"backend/pkg/dberrors"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func setupStackTemplateRepo(t *testing.T) *GORMStackTemplateRepository {
	t.Helper()
	db := setupTestDBWithAllTables(t)
	return NewGORMStackTemplateRepository(db)
}

func TestGORMStackTemplateRepository_CRUD(t *testing.T) {
	t.Parallel()

	repo := setupStackTemplateRepo(t)

	// Create
	tmpl := &models.StackTemplate{
		Name:          "web-app",
		Description:   "Standard web app",
		Category:      "web",
		Version:       "1.0.0",
		OwnerID:       "owner-1",
		DefaultBranch: "main",
	}
	err := repo.Create(context.Background(), tmpl)
	require.NoError(t, err)
	assert.NotEmpty(t, tmpl.ID)

	// FindByID
	found, err := repo.FindByID(context.Background(), tmpl.ID)
	require.NoError(t, err)
	assert.Equal(t, "web-app", found.Name)

	// Update
	found.Description = "Updated"
	err = repo.Update(context.Background(), found)
	require.NoError(t, err)

	updated, err := repo.FindByID(context.Background(), tmpl.ID)
	require.NoError(t, err)
	assert.Equal(t, "Updated", updated.Description)

	// Delete
	err = repo.Delete(context.Background(), tmpl.ID)
	require.NoError(t, err)
	_, err = repo.FindByID(context.Background(), tmpl.ID)
	assert.Error(t, err)
}

func TestGORMStackTemplateRepository_FindByID_NotFound(t *testing.T) {
	t.Parallel()

	repo := setupStackTemplateRepo(t)
	_, err := repo.FindByID(context.Background(), "nonexistent")
	assert.Error(t, err)
}

func TestGORMStackTemplateRepository_Delete_NotFound(t *testing.T) {
	t.Parallel()

	repo := setupStackTemplateRepo(t)
	err := repo.Delete(context.Background(), "nonexistent")
	assert.Error(t, err)
}

func TestGORMStackTemplateRepository_List(t *testing.T) {
	t.Parallel()

	repo := setupStackTemplateRepo(t)
	require.NoError(t, repo.Create(context.Background(), &models.StackTemplate{Name: "t1", OwnerID: "o1", DefaultBranch: "main"}))
	require.NoError(t, repo.Create(context.Background(), &models.StackTemplate{Name: "t2", OwnerID: "o2", DefaultBranch: "main"}))

	tmpls, err := repo.List(context.Background())
	require.NoError(t, err)
	assert.Len(t, tmpls, 2)
}

func TestGORMStackTemplateRepository_ListPublished(t *testing.T) {
	t.Parallel()

	repo := setupStackTemplateRepo(t)
	require.NoError(t, repo.Create(context.Background(), &models.StackTemplate{Name: "t1", OwnerID: "o1", DefaultBranch: "main", IsPublished: true}))
	require.NoError(t, repo.Create(context.Background(), &models.StackTemplate{Name: "t2", OwnerID: "o1", DefaultBranch: "main", IsPublished: false}))
	require.NoError(t, repo.Create(context.Background(), &models.StackTemplate{Name: "t3", OwnerID: "o1", DefaultBranch: "main", IsPublished: true}))

	tmpls, err := repo.ListPublished(context.Background())
	require.NoError(t, err)
	assert.Len(t, tmpls, 2)
}

func TestGORMStackTemplateRepository_ListByOwner(t *testing.T) {
	t.Parallel()

	repo := setupStackTemplateRepo(t)
	require.NoError(t, repo.Create(context.Background(), &models.StackTemplate{Name: "t1", OwnerID: "owner-a", DefaultBranch: "main"}))
	require.NoError(t, repo.Create(context.Background(), &models.StackTemplate{Name: "t2", OwnerID: "owner-a", DefaultBranch: "main"}))
	require.NoError(t, repo.Create(context.Background(), &models.StackTemplate{Name: "t3", OwnerID: "owner-b", DefaultBranch: "main"}))

	tmpls, err := repo.ListByOwner(context.Background(), "owner-a")
	require.NoError(t, err)
	assert.Len(t, tmpls, 2)
}

func TestGORMStackTemplateRepository_FindByIDForUpdate(t *testing.T) {
	t.Parallel()

	repo := setupStackTemplateRepo(t)
	tmpl := &models.StackTemplate{Name: "locked", Version: "1.0.0", OwnerID: "owner-1"}
	require.NoError(t, repo.Create(context.Background(), tmpl))

	tests := []struct {
		name         string
		id           string
		wantNotFound bool
	}{
		{"found", tmpl.ID, false},
		{"not found", "missing", true},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			got, err := repo.FindByIDForUpdate(context.Background(), tt.id)
			if tt.wantNotFound {
				require.Error(t, err)
				assert.ErrorIs(t, err, dberrors.ErrNotFound)
				return
			}
			require.NoError(t, err)
			assert.Equal(t, "locked", got.Name)
			assert.Equal(t, "1.0.0", got.Version)
		})
	}
}

func TestGORMStackTemplateRepository_ListPagedNameFilter(t *testing.T) {
	t.Parallel()

	repo := setupStackTemplateRepo(t)
	for _, tmpl := range []*models.StackTemplate{
		{Name: "web", OwnerID: "o", IsPublished: true},
		{Name: "web", OwnerID: "o", IsPublished: false},
		{Name: "web-2", OwnerID: "o", IsPublished: true},
	} {
		require.NoError(t, repo.Create(context.Background(), tmpl))
	}

	tests := []struct {
		name      string
		published bool
		filter    string
		want      int64
	}{
		{"all, exact name", false, "web", 2},
		{"published, exact name", true, "web", 1},
		{"no partial match", false, "we", 0},
		{"no filter", false, "", 3},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			list := repo.ListPaged
			if tt.published {
				list = repo.ListPublishedPaged
			}
			got, total, err := list(context.Background(), 10, 0, models.StackTemplateFilter{Name: tt.filter})
			require.NoError(t, err)
			assert.Equal(t, tt.want, total)
			assert.Len(t, got, int(tt.want))
		})
	}
}

func TestGORMStackTemplateRepository_ListPagedTeamFilter(t *testing.T) {
	t.Parallel()

	repo := setupStackTemplateRepo(t)
	for _, tmpl := range []*models.StackTemplate{
		{ID: "a", Name: "a", OwnerID: "o", IsPublished: true, TeamID: teamPtr("t1")},
		{ID: "b", Name: "b", OwnerID: "o", IsPublished: false, TeamID: teamPtr("t1")},
		{ID: "c", Name: "c", OwnerID: "o", IsPublished: true, TeamID: teamPtr("t2")},
		{ID: "d", Name: "d", OwnerID: "o", IsPublished: true},
	} {
		require.NoError(t, repo.Create(context.Background(), tmpl))
	}
	seedTeamMembers(t, repo.db)

	tests := []struct {
		name      string
		published bool
		filter    models.StackTemplateFilter
		wantIDs   []string
	}{
		{"all, team", false, models.StackTemplateFilter{TeamID: "t1"}, []string{"a", "b"}},
		{"published, team", true, models.StackTemplateFilter{TeamID: "t1"}, []string{"a"}},
		{"all, member in 2 teams", false, models.StackTemplateFilter{TeamMemberID: "m1"}, []string{"a", "b", "c"}},
		{"published, member in 2 teams", true, models.StackTemplateFilter{TeamMemberID: "m1"}, []string{"a", "c"}},
		{"member in 1 team", false, models.StackTemplateFilter{TeamMemberID: "m2"}, []string{"c"}},
		{"member in no team", false, models.StackTemplateFilter{TeamMemberID: "m3"}, nil},
		{"team and name", false, models.StackTemplateFilter{TeamID: "t1", Name: "b"}, []string{"b"}},
		{"unknown team", false, models.StackTemplateFilter{TeamID: "nope"}, nil},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			list := repo.ListPaged
			if tt.published {
				list = repo.ListPublishedPaged
			}
			got, total, err := list(context.Background(), 10, 0, tt.filter)
			require.NoError(t, err)
			assert.Equal(t, int64(len(tt.wantIDs)), total)
			ids := []string{}
			for _, tmpl := range got {
				ids = append(ids, tmpl.ID)
				assert.Equal(t, tmpl.ID != "d", tmpl.TeamID != nil, "list rows carry team_id")
			}
			assert.ElementsMatch(t, append([]string{}, tt.wantIDs...), ids)
		})
	}

	t.Run("total counts past a small page", func(t *testing.T) {
		t.Parallel()
		got, total, err := repo.ListPaged(context.Background(), 1, 0, models.StackTemplateFilter{TeamMemberID: "m1"})
		require.NoError(t, err)
		assert.Equal(t, int64(3), total)
		assert.Len(t, got, 1)
	})
}
