package handlers

import (
	"context"
	"log/slog"
	"net/http"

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

// teamExists reports whether the team exists. err is a lookup error other
// than "not found".
func teamExists(ctx context.Context, repo models.TeamRepository, id string) (bool, error) {
	if repo == nil {
		return false, nil
	}
	if _, err := repo.FindByID(ctx, id); err != nil {
		if isNotFoundError(err) {
			return false, nil
		}
		return false, err
	}
	return true, nil
}

// liveTeamID returns id when that team exists, else nil. A lookup error is
// logged and gives nil: a default never fails the request.
func liveTeamID(ctx context.Context, repo models.TeamRepository, id *string) *string {
	if id == nil || *id == "" {
		return nil
	}
	ok, err := teamExists(ctx, repo, *id)
	if err != nil {
		logLookupError(ctx, "failed to look up the default team", err)
		return nil
	}
	if !ok {
		return nil
	}
	return id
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
	exists, err := teamExists(c.Request.Context(), repo, sent)
	if err != nil {
		status, message := mapError(err, "Team")
		c.JSON(status, gin.H{"error": message})
		return nil, false
	}
	if !exists {
		c.JSON(http.StatusBadRequest, gin.H{"error": msgUnknownTeamID})
		return nil, false
	}
	return &sent, true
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
	case stored != nil && *stored == *sent:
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

// setInstanceTeamNames sets TeamName on each instance with one query.
func setInstanceTeamNames(ctx context.Context, repo models.TeamRepository, instances ...*models.StackInstance) {
	ids := make([]*string, len(instances))
	for i, inst := range instances {
		ids[i] = inst.TeamID
	}
	names := teamNames(ctx, repo, ids)
	for _, inst := range instances {
		inst.TeamName = names[teamIDValue(inst.TeamID)]
	}
}

// setDefinitionTeamNames sets TeamName on each definition with one query.
func setDefinitionTeamNames(ctx context.Context, repo models.TeamRepository, defs ...*models.StackDefinition) {
	ids := make([]*string, len(defs))
	for i, d := range defs {
		ids[i] = d.TeamID
	}
	names := teamNames(ctx, repo, ids)
	for _, d := range defs {
		d.TeamName = names[teamIDValue(d.TeamID)]
	}
}

// setTemplateTeamNames sets TeamName on each template with one query.
func setTemplateTeamNames(ctx context.Context, repo models.TeamRepository, tmpls ...*models.StackTemplate) {
	ids := make([]*string, len(tmpls))
	for i, t := range tmpls {
		ids[i] = t.TeamID
	}
	names := teamNames(ctx, repo, ids)
	for _, t := range tmpls {
		t.TeamName = names[teamIDValue(t.TeamID)]
	}
}
