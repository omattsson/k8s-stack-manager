package database

import (
	"context"
	"errors"
	"time"

	"backend/internal/models"
	"backend/pkg/dberrors"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Compile-time interface check.
var _ models.StackTemplateRepository = (*GORMStackTemplateRepository)(nil)

// GORMStackTemplateRepository implements models.StackTemplateRepository using GORM.
type GORMStackTemplateRepository struct {
	db *gorm.DB
}

// NewGORMStackTemplateRepository creates a new GORM-backed stack template repository.
func NewGORMStackTemplateRepository(db *gorm.DB) *GORMStackTemplateRepository {
	return &GORMStackTemplateRepository{db: db}
}

// Create inserts a new stack template record.
func (r *GORMStackTemplateRepository) Create(ctx context.Context, template *models.StackTemplate) error {
	if template.ID == "" {
		template.ID = uuid.New().String()
	}
	now := time.Now().UTC()
	template.CreatedAt = now
	template.UpdatedAt = now
	if err := r.db.WithContext(ctx).Create(template).Error; err != nil {
		if isDuplicateKeyError(err) {
			return dberrors.NewDatabaseError("create", dberrors.ErrDuplicateKey)
		}
		return dberrors.NewDatabaseError("create", err)
	}
	return nil
}

// FindByIDForUpdate returns a stack template by its ID and locks the row
// (SELECT ... FOR UPDATE). Use it inside a transaction.
func (r *GORMStackTemplateRepository) FindByIDForUpdate(ctx context.Context, id string) (*models.StackTemplate, error) {
	var template models.StackTemplate
	if err := r.db.WithContext(ctx).Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ?", id).First(&template).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, dberrors.NewDatabaseError("find_by_id_for_update", dberrors.ErrNotFound)
		}
		return nil, dberrors.NewDatabaseError("find_by_id_for_update", err)
	}
	return &template, nil
}

// FindByID returns a stack template by its ID.
func (r *GORMStackTemplateRepository) FindByID(ctx context.Context, id string) (*models.StackTemplate, error) {
	var template models.StackTemplate
	if err := r.db.WithContext(ctx).Where("id = ?", id).First(&template).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, dberrors.NewDatabaseError("find_by_id", dberrors.ErrNotFound)
		}
		return nil, dberrors.NewDatabaseError("find_by_id", err)
	}
	return &template, nil
}

// Update persists changes to an existing stack template.
func (r *GORMStackTemplateRepository) Update(ctx context.Context, template *models.StackTemplate) error {
	template.UpdatedAt = time.Now().UTC()
	if err := r.db.WithContext(ctx).Save(template).Error; err != nil {
		if isDuplicateKeyError(err) {
			return dberrors.NewDatabaseError("update", dberrors.ErrDuplicateKey)
		}
		return dberrors.NewDatabaseError("update", err)
	}
	return nil
}

// Delete removes a stack template by ID.
func (r *GORMStackTemplateRepository) Delete(ctx context.Context, id string) error {
	result := r.db.WithContext(ctx).Where("id = ?", id).Delete(&models.StackTemplate{})
	if result.Error != nil {
		return dberrors.NewDatabaseError("delete", result.Error)
	}
	if result.RowsAffected == 0 {
		return dberrors.NewDatabaseError("delete", dberrors.ErrNotFound)
	}
	return nil
}

// List returns all stack templates.
func (r *GORMStackTemplateRepository) List(ctx context.Context) ([]models.StackTemplate, error) {
	var templates []models.StackTemplate
	if err := r.db.WithContext(ctx).Find(&templates).Error; err != nil {
		return nil, dberrors.NewDatabaseError("list", err)
	}
	return templates, nil
}

// templateListColumns are the columns selected for list views — omits description
// to reduce allocation pressure and network overhead.
var templateListColumns = []string{
	"id", "name", "category", "version", "owner_id",
	"default_branch", "team_id", "is_published", "created_at", "updated_at",
}

// templateFilterScope applies the name and team conditions of f.
func templateFilterScope(f models.StackTemplateFilter) func(*gorm.DB) *gorm.DB {
	return func(db *gorm.DB) *gorm.DB {
		if f.Name != "" {
			db = db.Where("name = ?", f.Name)
		}
		if f.TeamID != "" {
			db = db.Where("team_id = ?", f.TeamID)
		}
		if f.TeamMemberID != "" {
			db = db.Where("team_id IN (SELECT team_id FROM team_members WHERE user_id = ?)", f.TeamMemberID)
		}
		return db
	}
}

// ListPaged returns a page of stack templates ordered by created_at DESC.
// Each non-empty field of filter (name, team) narrows the result (AND).
func (r *GORMStackTemplateRepository) ListPaged(ctx context.Context, limit, offset int, filter models.StackTemplateFilter) ([]models.StackTemplate, int64, error) {
	var total int64
	if err := r.db.WithContext(ctx).Model(&models.StackTemplate{}).Scopes(templateFilterScope(filter)).Count(&total).Error; err != nil {
		return nil, 0, dberrors.NewDatabaseError("count", err)
	}
	var templates []models.StackTemplate
	if err := r.db.WithContext(ctx).Select(templateListColumns).Scopes(templateFilterScope(filter)).
		Order("created_at DESC").Limit(limit).Offset(offset).Find(&templates).Error; err != nil {
		return nil, 0, dberrors.NewDatabaseError("list_paged", err)
	}
	return templates, total, nil
}

// ListPublishedPaged returns a page of published stack templates ordered by
// created_at DESC. Each non-empty field of filter (name, team) narrows the result (AND).
func (r *GORMStackTemplateRepository) ListPublishedPaged(ctx context.Context, limit, offset int, filter models.StackTemplateFilter) ([]models.StackTemplate, int64, error) {
	var total int64
	if err := r.db.WithContext(ctx).Model(&models.StackTemplate{}).Where("is_published = ?", true).Scopes(templateFilterScope(filter)).Count(&total).Error; err != nil {
		return nil, 0, dberrors.NewDatabaseError("count_published", err)
	}
	var templates []models.StackTemplate
	if err := r.db.WithContext(ctx).Select(templateListColumns).Where("is_published = ?", true).Scopes(templateFilterScope(filter)).
		Order("created_at DESC").Limit(limit).Offset(offset).Find(&templates).Error; err != nil {
		return nil, 0, dberrors.NewDatabaseError("list_published_paged", err)
	}
	return templates, total, nil
}

// Count returns the total number of stack templates.
func (r *GORMStackTemplateRepository) Count(ctx context.Context) (int64, error) {
	var count int64
	if err := r.db.WithContext(ctx).Model(&models.StackTemplate{}).Count(&count).Error; err != nil {
		return 0, dberrors.NewDatabaseError("count", err)
	}
	return count, nil
}

// ListPublished returns all published stack templates.
func (r *GORMStackTemplateRepository) ListPublished(ctx context.Context) ([]models.StackTemplate, error) {
	var templates []models.StackTemplate
	if err := r.db.WithContext(ctx).Where("is_published = ?", true).Find(&templates).Error; err != nil {
		return nil, dberrors.NewDatabaseError("list_published", err)
	}
	return templates, nil
}

// ListByOwner returns all stack templates owned by the given user.
func (r *GORMStackTemplateRepository) ListByOwner(ctx context.Context, ownerID string) ([]models.StackTemplate, error) {
	var templates []models.StackTemplate
	if err := r.db.WithContext(ctx).Where("owner_id = ?", ownerID).Find(&templates).Error; err != nil {
		return nil, dberrors.NewDatabaseError("list_by_owner", err)
	}
	return templates, nil
}
