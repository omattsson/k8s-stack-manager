package database

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"backend/internal/models"
	"backend/pkg/dberrors"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Compile-time interface check.
var _ models.TeamRepository = (*GORMTeamRepository)(nil)

// GORMTeamRepository implements models.TeamRepository using GORM (#120).
type GORMTeamRepository struct {
	db *gorm.DB
}

// NewGORMTeamRepository creates a GORM-backed team repository.
func NewGORMTeamRepository(db *gorm.DB) *GORMTeamRepository {
	return &GORMTeamRepository{db: db}
}

// checkTeamDuplicates looks for another team with the same name or
// oidc_group, without case: MySQL unique indexes ignore case, SQLite does
// not. The unique indexes stay as the guard for a race (see teamWriteError).
func checkTeamDuplicates(tx *gorm.DB, team *models.Team) error {
	var n int64
	if err := tx.Model(&models.Team{}).
		Where("LOWER(name) = LOWER(?) AND id <> ?", team.Name, team.ID).Count(&n).Error; err != nil {
		return err
	}
	if n > 0 {
		return models.ErrTeamNameExists
	}
	if team.OIDCGroup == nil {
		return nil
	}
	if err := tx.Model(&models.Team{}).
		Where("LOWER(oidc_group) = LOWER(?) AND id <> ?", *team.OIDCGroup, team.ID).Count(&n).Error; err != nil {
		return err
	}
	if n > 0 {
		return models.ErrTeamGroupExists
	}
	return nil
}

// teamWriteError maps the error of a team write: a unique-index violation
// (a race past the pre-check) becomes the duplicate error of the column.
func teamWriteError(op string, err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, models.ErrTeamNameExists) || errors.Is(err, models.ErrTeamGroupExists):
		return err
	case isDuplicateKeyError(err):
		// The message ends with the MySQL index or the SQLite column; it also echoes the value.
		if msg := strings.TrimSuffix(err.Error(), "'"); strings.HasSuffix(msg, "idx_teams_oidc_group") || strings.HasSuffix(msg, "teams.oidc_group") {
			return models.ErrTeamGroupExists
		}
		return models.ErrTeamNameExists
	}
	return dberrors.NewDatabaseError(op, err)
}

// Create sets ID and stores the team.
func (r *GORMTeamRepository) Create(ctx context.Context, team *models.Team) error {
	if err := team.Validate(); err != nil {
		return dberrors.NewDatabaseError("create_team", fmt.Errorf("%w: %s", dberrors.ErrValidation, err))
	}
	team.ID = uuid.New().String()
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := checkTeamDuplicates(tx, team); err != nil {
			return err
		}
		return tx.Create(team).Error
	})
	return teamWriteError("create_team", err)
}

// FindByID returns the team with this ID.
func (r *GORMTeamRepository) FindByID(ctx context.Context, id string) (*models.Team, error) {
	var team models.Team
	if err := r.db.WithContext(ctx).Where("id = ?", id).First(&team).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, dberrors.NewDatabaseError("find_team", dberrors.ErrNotFound)
		}
		return nil, dberrors.NewDatabaseError("find_team", err)
	}
	return &team, nil
}

// Update writes name, description and oidc_group (nil clears the mapping).
func (r *GORMTeamRepository) Update(ctx context.Context, team *models.Team) error {
	if err := team.Validate(); err != nil {
		return dberrors.NewDatabaseError("update_team", fmt.Errorf("%w: %s", dberrors.ErrValidation, err))
	}
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// FOR UPDATE: a delete that commits after this read would leave the
		// UPDATE with 0 rows, which a plain re-read cannot see (repeatable read).
		var ids []string
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Model(&models.Team{}).Where("id = ?", team.ID).Pluck("id", &ids).Error; err != nil {
			return err
		}
		if len(ids) == 0 {
			return dberrors.NewDatabaseError("update_team", dberrors.ErrNotFound)
		}
		if err := checkTeamDuplicates(tx, team); err != nil {
			return err
		}
		team.UpdatedAt = time.Now().UTC()
		return tx.Model(&models.Team{}).Where("id = ?", team.ID).Updates(map[string]interface{}{
			"name":        team.Name,
			"description": team.Description,
			"oidc_group":  team.OIDCGroup,
			"updated_at":  team.UpdatedAt,
		}).Error
	})
	if errors.Is(err, dberrors.ErrNotFound) {
		return err
	}
	return teamWriteError("update_team", err)
}

// Delete removes the team row first, then clears team_id on the stacks,
// definitions and templates, deletes the members and removes the team from
// channel filters, in one transaction. A channel left with no filter values
// is disabled and marked emptied (#849). The row goes first so that
// AddMember and the OIDC sync, which lock it FOR SHARE, leave no member row
// without a team. UpdateColumn keeps updated_at.
func (r *GORMTeamRepository) Delete(ctx context.Context, id string) error {
	err := retryOnDeadlock(ctx, "delete_team", func() error {
		return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			result := tx.Where("id = ?", id).Delete(&models.Team{})
			if result.Error != nil {
				return dberrors.NewDatabaseError("delete_team", result.Error)
			}
			if result.RowsAffected == 0 {
				return dberrors.NewDatabaseError("delete_team", dberrors.ErrNotFound)
			}
			for _, model := range []interface{}{&models.StackInstance{}, &models.StackDefinition{}, &models.StackTemplate{}} {
				if err := tx.Model(model).Where("team_id = ?", id).UpdateColumn("team_id", nil).Error; err != nil {
					return dberrors.NewDatabaseError("delete_team_clear", err)
				}
			}
			if err := tx.Where("team_id = ?", id).Delete(&models.TeamMember{}).Error; err != nil {
				return dberrors.NewDatabaseError("delete_team_members", err)
			}
			return removeTeamFromChannels(tx, id)
		})
	})
	return withContextErr(ctx, "delete_team", err)
}

// removeTeamFromChannels removes id from the team filter of each channel. The
// LIKE only preselects rows; the decoded filters decide. FOR UPDATE keeps a
// concurrent channel write from being overwritten.
func removeTeamFromChannels(tx *gorm.DB, id string) error {
	var chs []models.NotificationChannel
	if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Select("id", "filters").Where("filters LIKE ?", "%\""+id+"\"%").Find(&chs).Error; err != nil {
		return dberrors.NewDatabaseError("delete_team_channels", err)
	}
	for _, ch := range chs {
		f := ch.Filters
		kept := make([]string, 0, len(f.TeamIDs))
		for _, t := range f.TeamIDs {
			if t != id {
				kept = append(kept, t)
			}
		}
		if len(kept) == len(f.TeamIDs) {
			continue
		}
		f.TeamIDs = nil
		if len(kept) > 0 {
			f.TeamIDs = kept
		}
		cols := map[string]interface{}{}
		if f.IsEmpty() {
			f.Emptied = true
			cols["enabled"] = false
		}
		cols["filters"] = f
		if err := tx.Model(&models.NotificationChannel{}).Where("id = ?", ch.ID).UpdateColumns(cols).Error; err != nil {
			return dberrors.NewDatabaseError("delete_team_channels", err)
		}
	}
	return nil
}

// List returns all teams sorted by name.
func (r *GORMTeamRepository) List(ctx context.Context) ([]models.Team, error) {
	var teams []models.Team
	if err := r.db.WithContext(ctx).Order("name").Find(&teams).Error; err != nil {
		return nil, dberrors.NewDatabaseError("list_teams", err)
	}
	return teams, nil
}

// lockExists reads the row with a shared lock and reports whether it exists.
func lockExists(tx *gorm.DB, model interface{}, id string) (bool, error) {
	var ids []string
	if err := tx.Clauses(clause.Locking{Strength: "SHARE"}).
		Model(model).Where("id = ?", id).Pluck("id", &ids).Error; err != nil {
		return false, err
	}
	return len(ids) > 0, nil
}

// AddMember adds the pair. It locks the team row, then the user row, FOR
// SHARE before the insert, so a delete of either cannot leave an orphan row.
func (r *GORMTeamRepository) AddMember(ctx context.Context, teamID, userID string) (bool, error) {
	changed := false
	err := retryOnDeadlock(ctx, "add_team_member", func() error {
		changed = false
		return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			ok, err := lockExists(tx, &models.Team{}, teamID)
			if err != nil {
				return dberrors.NewDatabaseError("add_team_member", err)
			}
			if !ok {
				return dberrors.NewDatabaseError("add_team_member", dberrors.ErrNotFound)
			}
			if ok, err = lockExists(tx, &models.User{}, userID); err != nil {
				return dberrors.NewDatabaseError("add_team_member", err)
			}
			if !ok {
				return models.ErrTeamUserNotFound
			}
			res := tx.Clauses(clause.OnConflict{DoNothing: true}).
				Create(&models.TeamMember{TeamID: teamID, UserID: userID, CreatedAt: time.Now().UTC()})
			if res.Error != nil {
				return dberrors.NewDatabaseError("add_team_member", res.Error)
			}
			changed = res.RowsAffected > 0
			return nil
		})
	})
	return changed, withContextErr(ctx, "add_team_member", err)
}

// RemoveMember removes the pair.
func (r *GORMTeamRepository) RemoveMember(ctx context.Context, teamID, userID string) (bool, error) {
	res := r.db.WithContext(ctx).Where("team_id = ? AND user_id = ?", teamID, userID).Delete(&models.TeamMember{})
	if res.Error != nil {
		return false, dberrors.NewDatabaseError("remove_team_member", res.Error)
	}
	return res.RowsAffected > 0, nil
}

// ListMemberIDs returns the user IDs of the team, sorted.
func (r *GORMTeamRepository) ListMemberIDs(ctx context.Context, teamID string) ([]string, error) {
	var ids []string
	if err := r.db.WithContext(ctx).Model(&models.TeamMember{}).
		Where("team_id = ?", teamID).Order("user_id").Pluck("user_id", &ids).Error; err != nil {
		return nil, dberrors.NewDatabaseError("list_team_members", err)
	}
	return ids, nil
}

// ListTeamIDsByUser returns the IDs of the teams of the user, sorted.
func (r *GORMTeamRepository) ListTeamIDsByUser(ctx context.Context, userID string) ([]string, error) {
	var ids []string
	if err := r.db.WithContext(ctx).Model(&models.TeamMember{}).
		Where("user_id = ?", userID).Order("team_id").Pluck("team_id", &ids).Error; err != nil {
		return nil, dberrors.NewDatabaseError("list_teams_by_user", err)
	}
	return ids, nil
}

// NamesByIDs returns the names of the teams that exist, keyed by ID.
func (r *GORMTeamRepository) NamesByIDs(ctx context.Context, ids []string) (map[string]string, error) {
	return namesByIDs(r.db.WithContext(ctx), &models.Team{}, ids)
}

// SyncOIDCMemberships makes the user's rows in mapped teams match groups.
// It locks the user row, then the mapped team rows, FOR SHARE. The match
// runs in Go with EqualFold, so it does not depend on the column collation.
func (r *GORMTeamRepository) SyncOIDCMemberships(ctx context.Context, userID string, groups []string) error {
	err := retryOnDeadlock(ctx, "sync_oidc_memberships", func() error {
		return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			ok, err := lockExists(tx, &models.User{}, userID)
			if err != nil {
				return dberrors.NewDatabaseError("sync_oidc_memberships", err)
			}
			if !ok {
				return models.ErrTeamUserNotFound
			}
			var mapped []models.Team
			if err := tx.Clauses(clause.Locking{Strength: "SHARE"}).
				Select("id", "oidc_group").Where("oidc_group IS NOT NULL").Order("id").Find(&mapped).Error; err != nil {
				return dberrors.NewDatabaseError("sync_oidc_memberships", err)
			}
			var drop []string
			for _, team := range mapped {
				wanted := false
				for _, g := range groups {
					if strings.EqualFold(g, *team.OIDCGroup) {
						wanted = true
						break
					}
				}
				if !wanted {
					drop = append(drop, team.ID)
					continue
				}
				if err := tx.Clauses(clause.OnConflict{DoNothing: true}).
					Create(&models.TeamMember{TeamID: team.ID, UserID: userID, CreatedAt: time.Now().UTC()}).Error; err != nil {
					return dberrors.NewDatabaseError("sync_oidc_memberships", err)
				}
			}
			if len(drop) > 0 {
				if err := tx.Where("user_id = ? AND team_id IN ?", userID, drop).Delete(&models.TeamMember{}).Error; err != nil {
					return dberrors.NewDatabaseError("sync_oidc_memberships", err)
				}
			}
			return nil
		})
	})
	return withContextErr(ctx, "sync_oidc_memberships", err)
}
