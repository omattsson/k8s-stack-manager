package handlers

import (
	"context"
	"log/slog"
	"net/http"
	"strings"

	"backend/internal/api/middleware"
	"backend/internal/models"

	"github.com/gin-gonic/gin"
)

// msgUnknownTeamID is the 400 message for a team_id of a team that does not
// exist.
const msgUnknownTeamID = "Unknown team_id"

// WithTeams attaches the team repository: team_id is checked and defaulted on
// write, and responses carry team_name (#120). Returns h for chaining.
func (h *InstanceHandler) WithTeams(repo models.TeamRepository) *InstanceHandler {
	h.teamRepo = repo
	return h
}

// WithTeams is the same for definitions.
func (h *DefinitionHandler) WithTeams(repo models.TeamRepository) *DefinitionHandler {
	h.teamRepo = repo
	return h
}

// WithTeams is the same for templates.
func (h *TemplateHandler) WithTeams(repo models.TeamRepository) *TemplateHandler {
	h.teamRepo = repo
	return h
}

// WithTeams is the same for quick deploy.
func (h *QuickDeployHandler) WithTeams(repo models.TeamRepository) *QuickDeployHandler {
	h.teamRepo = repo
	return h
}

// storedTeamID returns the ID of the team as stored, or "" when no such team
// exists. MySQL finds an ID in any case, so callers keep the stored spelling.
func storedTeamID(ctx context.Context, repo models.TeamRepository, id string) (string, error) {
	if repo == nil {
		return "", nil
	}
	t, err := repo.FindByID(ctx, id)
	if err != nil {
		if isNotFoundError(err) {
			return "", nil
		}
		return "", err
	}
	return t.ID, nil
}

// liveTeamID returns the stored ID of the team when it exists, else nil. A lookup error is
// logged and gives nil: a default never fails the request.
func liveTeamID(ctx context.Context, repo models.TeamRepository, id *string) *string {
	if id == nil || *id == "" {
		return nil
	}
	stored, err := storedTeamID(ctx, repo, *id)
	if err != nil {
		logLookupError(ctx, "failed to look up the default team", err)
		return nil
	}
	if stored == "" {
		return nil
	}
	return &stored
}

// creatorTeamID returns the only team of the user, or nil when the user is in
// no team or in more than one. A lookup error is logged and gives nil.
func creatorTeamID(ctx context.Context, repo models.TeamRepository, userID string) *string {
	if repo == nil || userID == "" {
		return nil
	}
	ids, err := repo.ListTeamIDsByUser(ctx, userID)
	if err != nil {
		slog.WarnContext(ctx, "failed to look up the teams of the caller", "error", err)
		return nil
	}
	if len(ids) != 1 {
		return nil
	}
	return &ids[0]
}

// explicitTeamID checks a team_id sent in a write body: "" is no team,
// another value must be a team. On failure it writes the response (400, or
// 500 for a lookup error) and returns ok=false.
func explicitTeamID(c *gin.Context, repo models.TeamRepository, sent string) (*string, bool) {
	if sent == "" {
		return nil, true
	}
	stored, err := storedTeamID(c.Request.Context(), repo, sent)
	if err != nil {
		status, message := mapError(err, "Team")
		c.JSON(status, gin.H{"error": message})
		return nil, false
	}
	if stored == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": msgUnknownTeamID})
		return nil, false
	}
	return &stored, true
}

// resolveTeamID returns the team of a new entity (#120). A sent team_id wins
// ("" is no team). Else inherited (the team of the definition, template or
// source) when that team still exists. Else, with creatorRule, the only team
// of the caller. Otherwise no team.
func resolveTeamID(c *gin.Context, repo models.TeamRepository, sent, inherited *string, creatorRule bool) (*string, bool) {
	if sent != nil {
		return explicitTeamID(c, repo, *sent)
	}
	ctx := c.Request.Context()
	if team := liveTeamID(ctx, repo, inherited); team != nil {
		return team, true
	}
	if creatorRule {
		return creatorTeamID(ctx, repo, middleware.GetUserIDFromContext(c)), true
	}
	return nil, true
}

// updatedTeamID returns the team of an updated entity. A missing or null
// team_id keeps the stored team. "" clears it. The stored value sent back
// unchanged is kept without a check: clients send the whole entity back, and
// the team may be deleted. Another value must be a team.
func updatedTeamID(c *gin.Context, repo models.TeamRepository, stored, sent *string) (*string, bool) {
	switch {
	case sent == nil:
		return stored, true
	case stored != nil && strings.EqualFold(*stored, *sent): // MySQL compares IDs without case
		return stored, true
	}
	return explicitTeamID(c, repo, *sent)
}

// teamLookup returns the NamesByIDs lookup of repo, or nil without one.
func teamLookup(ctx context.Context, repo models.TeamRepository) nameLookup {
	if repo == nil {
		return nil
	}
	return func(ids []string) (map[string]string, error) { return repo.NamesByIDs(ctx, ids) }
}

// teamIDValue returns the value of an optional team_id ("" for nil).
func teamIDValue(id *string) string {
	if id == nil {
		return ""
	}
	return *id
}

// teamNames returns the names of the teams of the given IDs with one query.
// A deleted team has no name.
func teamNames(ctx context.Context, repo models.TeamRepository, ids []*string) map[string]string {
	values := make([]string, len(ids))
	for i, id := range ids {
		values[i] = teamIDValue(id)
	}
	return lookupNames(ctx, teamLookup(ctx, repo), "team", values)
}

// setTeamNames sets the team name of each item with one query. f returns the
// team ID of an item and a pointer to its TeamName.
func setTeamNames[T any](ctx context.Context, repo models.TeamRepository, items []T, f func(T) (*string, *string)) {
	ids := make([]*string, len(items))
	for i, it := range items {
		ids[i], _ = f(it)
	}
	names := teamNames(ctx, repo, ids)
	for _, it := range items {
		id, name := f(it)
		*name = names[teamIDValue(id)]
	}
}

func setInstanceTeamNames(ctx context.Context, repo models.TeamRepository, xs ...*models.StackInstance) {
	setTeamNames(ctx, repo, xs, func(x *models.StackInstance) (*string, *string) { return x.TeamID, &x.TeamName })
}

func setDefinitionTeamNames(ctx context.Context, repo models.TeamRepository, xs ...*models.StackDefinition) {
	setTeamNames(ctx, repo, xs, func(x *models.StackDefinition) (*string, *string) { return x.TeamID, &x.TeamName })
}

func setTemplateTeamNames(ctx context.Context, repo models.TeamRepository, xs ...*models.StackTemplate) {
	setTeamNames(ctx, repo, xs, func(x *models.StackTemplate) (*string, *string) { return x.TeamID, &x.TeamName })
}
