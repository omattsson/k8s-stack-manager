package models

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode/utf8"
)

// Team groups users and stacks (#120). A team gives no rights; it only
// scopes lists and sets defaults.
type Team struct {
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
	ID          string    `json:"id" gorm:"primaryKey;size:36"`
	Name        string    `json:"name" gorm:"size:100;not null;uniqueIndex:idx_teams_name"`
	Description string    `json:"description" gorm:"size:500"`
	// OIDCGroup is the identity-provider group that maps to the team. NULL
	// means no mapping. The unique index lets one group map to one team;
	// MySQL allows many NULLs in it.
	OIDCGroup *string `json:"oidc_group,omitempty" gorm:"column:oidc_group;size:255;uniqueIndex:idx_teams_oidc_group"`
}

// TeamMember records that a user belongs to a team. The pair is the primary
// key. The index on user_id serves the lookup of the teams of a user.
type TeamMember struct {
	CreatedAt time.Time `json:"created_at"`
	TeamID    string    `json:"team_id" gorm:"primaryKey;size:36"`
	UserID    string    `json:"user_id" gorm:"primaryKey;size:36;index:idx_team_members_user"`
}

// Validate trims the name and the group, turns a blank oidc_group into nil
// (NULL), and checks the lengths.
func (t *Team) Validate() error {
	t.Name = strings.TrimSpace(t.Name)
	if n := utf8.RuneCountInString(t.Name); n < 1 || n > 100 {
		return errors.New("name must be 1 to 100 characters")
	}
	if utf8.RuneCountInString(t.Description) > 500 {
		return errors.New("description must be at most 500 characters")
	}
	if t.OIDCGroup != nil {
		g := strings.TrimSpace(*t.OIDCGroup)
		if g == "" {
			t.OIDCGroup = nil
		} else {
			if utf8.RuneCountInString(g) > 255 {
				return errors.New("oidc_group must be at most 255 characters")
			}
			t.OIDCGroup = &g
		}
	}
	return nil
}

// TeamRepository defines data access operations for teams and their members.
type TeamRepository interface {
	// Create sets ID and stores the team. A duplicate name or oidc_group
	// (compared without case) is an error.
	Create(ctx context.Context, team *Team) error
	FindByID(ctx context.Context, id string) (*Team, error)
	Update(ctx context.Context, team *Team) error
	// Delete removes the team and its members, clears team_id on the stacks,
	// definitions and templates that use it, and removes it from channel
	// filters, in one transaction. A channel left with no filter values is
	// disabled.
	Delete(ctx context.Context, id string) error
	// List returns all teams sorted by name.
	List(ctx context.Context) ([]Team, error)
	// AddMember adds the pair; changed is false when it existed.
	AddMember(ctx context.Context, teamID, userID string) (changed bool, err error)
	// RemoveMember removes the pair; changed is false when it did not exist.
	RemoveMember(ctx context.Context, teamID, userID string) (changed bool, err error)
	// ListMemberIDs returns the user IDs of the team.
	ListMemberIDs(ctx context.Context, teamID string) ([]string, error)
	// ListTeamIDsByUser returns the IDs of the teams of the user.
	ListTeamIDsByUser(ctx context.Context, userID string) ([]string, error)
	// NamesByIDs returns the names of the teams that exist, keyed by ID.
	NamesByIDs(ctx context.Context, ids []string) (map[string]string, error)
	// SyncOIDCMemberships makes the rows of the user in teams that have an
	// oidc_group match groups (compared without case). Rows in teams
	// without an oidc_group stay.
	SyncOIDCMemberships(ctx context.Context, userID string, groups []string) error
}

var (
	// ErrTeamNameExists is returned for a team name that another team has
	// (compared without case).
	ErrTeamNameExists = errors.New("team name already exists")
	// ErrTeamGroupExists is returned for an oidc_group that another team
	// has (compared without case).
	ErrTeamGroupExists = errors.New("oidc group already mapped")
	// ErrTeamUserNotFound is returned when the user of a membership change
	// does not exist. A missing team gives dberrors.ErrNotFound.
	ErrTeamUserNotFound = errors.New("user not found")
)
