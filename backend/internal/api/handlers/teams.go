package handlers

import (
	"errors"
	"net/http"
	"sort"

	"backend/internal/api/middleware"
	"backend/internal/auditlog"
	"backend/internal/models"

	"github.com/gin-gonic/gin"
)

const (
	entityTeam         = "Team"
	entityTeamUser     = "User"
	msgTeamNameExists  = "Team name already exists"
	msgTeamGroupExists = "OIDC group already mapped"
	msgTeamIdPManaged  = "Team membership is managed by the identity provider"
	authProviderOIDC   = "oidc"
)

// TeamHandler handles teams and their members (#120). A team gives no
// rights. GET is open to all users; writes and the member list are admin
// only (set in routes.go).
type TeamHandler struct {
	teams models.TeamRepository
	users models.UserRepository
	// groupSync is true while OIDC_GROUPS_CLAIM is set.
	groupSync bool
}

// NewTeamHandler creates a TeamHandler.
func NewTeamHandler(teams models.TeamRepository, users models.UserRepository) *TeamHandler {
	return &TeamHandler{teams: teams, users: users}
}

// WithOIDCGroupSync tells the handler whether the OIDC group sync is on.
func (h *TeamHandler) WithOIDCGroupSync(on bool) *TeamHandler {
	h.groupSync = on
	return h
}

// teamError maps a repository error. The duplicate errors are 409.
func teamError(err error) (int, string) {
	switch {
	case errors.Is(err, models.ErrTeamNameExists):
		return http.StatusConflict, msgTeamNameExists
	case errors.Is(err, models.ErrTeamGroupExists):
		return http.StatusConflict, msgTeamGroupExists
	case errors.Is(err, models.ErrTeamUserNotFound):
		return http.StatusNotFound, entityTeamUser + " not found"
	}
	return mapError(err, entityTeam)
}

func respondTeamError(c *gin.Context, err error) {
	status, msg := teamError(err)
	c.JSON(status, gin.H{"error": msg})
}

// teamView returns the team as the caller may see it: oidc_group is admin data.
func teamView(c *gin.Context, t models.Team) models.Team {
	if middleware.GetRoleFromContext(c) != roleAdmin {
		t.OIDCGroup = nil
	}
	return t
}

// ListTeams godoc
// @Summary     List teams
// @Description Returns all teams sorted by name. member=me returns only the teams of the caller. oidc_group is returned to admins only.
// @Tags        teams
// @Produce     json
// @Param       member query    string false "Only \"me\" is allowed"
// @Success     200    {array}  models.Team
// @Failure     400    {object} map[string]string
// @Failure     401    {object} map[string]string
// @Failure     403    {object} map[string]string
// @Failure     404    {object} map[string]string
// @Failure     500    {object} map[string]string
// @Router      /api/v1/teams [get]
// @Security    BearerAuth
func (h *TeamHandler) ListTeams(c *gin.Context) {
	member := c.Query("member")
	if member != "" && member != "me" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "member must be \"me\""})
		return
	}
	var mine map[string]bool
	if member == "me" {
		uid := middleware.GetUserIDFromContext(c)
		if uid == "" {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "Unauthorized"})
			return
		}
		ids, err := h.teams.ListTeamIDsByUser(c.Request.Context(), uid)
		if err != nil {
			respondTeamError(c, err)
			return
		}
		mine = make(map[string]bool, len(ids))
		for _, id := range ids {
			mine[id] = true
		}
	}
	all, err := h.teams.List(c.Request.Context())
	if err != nil {
		respondTeamError(c, err)
		return
	}
	out := make([]models.Team, 0, len(all))
	for _, t := range all {
		if mine == nil || mine[t.ID] {
			out = append(out, teamView(c, t))
		}
	}
	c.JSON(http.StatusOK, out)
}

// GetTeam godoc
// @Summary     Get a team
// @Description Returns one team. oidc_group is returned to admins only.
// @Tags        teams
// @Produce     json
// @Param       id  path     string true "Team ID"
// @Success     200 {object} models.Team
// @Failure     400 {object} map[string]string
// @Failure     401 {object} map[string]string
// @Failure     403 {object} map[string]string
// @Failure     404 {object} map[string]string
// @Failure     500 {object} map[string]string
// @Router      /api/v1/teams/{id} [get]
// @Security    BearerAuth
func (h *TeamHandler) GetTeam(c *gin.Context) {
	t, err := h.teams.FindByID(c.Request.Context(), c.Param("id"))
	if err != nil {
		respondTeamError(c, err)
		return
	}
	c.JSON(http.StatusOK, teamView(c, *t))
}

// createTeamRequest is the body of POST /teams.
type createTeamRequest struct {
	Name        string  `json:"name"`
	Description string  `json:"description"`
	OIDCGroup   *string `json:"oidc_group"`
}

// CreateTeam godoc
// @Summary     Create a team
// @Description Creates a team (admin). A blank oidc_group means no mapping. Names and groups are unique without case.
// @Tags        teams
// @Accept      json
// @Produce     json
// @Param       team body     createTeamRequest true "Team"
// @Success     201  {object} models.Team
// @Failure     400  {object} map[string]string
// @Failure     401  {object} map[string]string
// @Failure     403  {object} map[string]string
// @Failure     404  {object} map[string]string
// @Failure     409  {object} map[string]string
// @Failure     500  {object} map[string]string
// @Router      /api/v1/teams [post]
// @Security    BearerAuth
func (h *TeamHandler) CreateTeam(c *gin.Context) {
	var req createTeamRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": msgInvalidRequestFormat})
		return
	}
	t := models.Team{Name: req.Name, Description: req.Description, OIDCGroup: req.OIDCGroup}
	if err := t.Validate(); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	wctx, cancel := detachedCtx(c)
	defer cancel()
	if err := h.teams.Create(wctx, &t); err != nil {
		respondTeamError(c, err)
		return
	}
	c.JSON(http.StatusCreated, teamView(c, t))
}

// updateTeamRequest is the body of PUT /teams/:id. A missing field keeps its
// value; a blank oidc_group removes the mapping.
type updateTeamRequest struct {
	Name        *string `json:"name"`
	Description *string `json:"description"`
	OIDCGroup   *string `json:"oidc_group"`
}

// UpdateTeam godoc
// @Summary     Update a team
// @Description Updates a team (admin). Partial update: only the fields in the body change. A blank oidc_group removes the mapping.
// @Tags        teams
// @Accept      json
// @Produce     json
// @Param       id   path     string            true "Team ID"
// @Param       team body     updateTeamRequest true "Fields to change"
// @Success     200  {object} models.Team
// @Failure     400  {object} map[string]string
// @Failure     401  {object} map[string]string
// @Failure     403  {object} map[string]string
// @Failure     404  {object} map[string]string
// @Failure     409  {object} map[string]string
// @Failure     500  {object} map[string]string
// @Router      /api/v1/teams/{id} [put]
// @Security    BearerAuth
func (h *TeamHandler) UpdateTeam(c *gin.Context) {
	existing, err := h.teams.FindByID(c.Request.Context(), c.Param("id"))
	if err != nil {
		respondTeamError(c, err)
		return
	}
	var req updateTeamRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": msgInvalidRequestFormat})
		return
	}
	merged := *existing
	if req.Name != nil {
		merged.Name = *req.Name
	}
	if req.Description != nil {
		merged.Description = *req.Description
	}
	if req.OIDCGroup != nil {
		merged.OIDCGroup = req.OIDCGroup
	}
	if err := merged.Validate(); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	wctx, cancel := detachedCtx(c)
	defer cancel()
	if err := h.teams.Update(wctx, &merged); err != nil {
		respondTeamError(c, err)
		return
	}
	if changes := auditlog.Fields(existing, &merged); len(changes) > 0 {
		middleware.SetAuditChanges(c, changes)
	} else {
		middleware.SkipAudit(c)
	}
	c.JSON(http.StatusOK, teamView(c, merged))
}

// DeleteTeam godoc
// @Summary     Delete a team
// @Description Deletes a team (admin), removes its members, and clears the team of the stacks, definitions and templates that use it.
// @Tags        teams
// @Param       id  path string true "Team ID"
// @Success     204
// @Failure     400 {object} map[string]string
// @Failure     401 {object} map[string]string
// @Failure     403 {object} map[string]string
// @Failure     404 {object} map[string]string
// @Failure     500 {object} map[string]string
// @Router      /api/v1/teams/{id} [delete]
// @Security    BearerAuth
func (h *TeamHandler) DeleteTeam(c *gin.Context) {
	t, err := h.teams.FindByID(c.Request.Context(), c.Param("id"))
	if err != nil {
		respondTeamError(c, err)
		return
	}
	wctx, cancel := detachedCtx(c)
	defer cancel()
	if err := h.teams.Delete(wctx, t.ID); err != nil {
		respondTeamError(c, err)
		return
	}
	middleware.SetAuditEntityName(c, t.Name)
	c.Status(http.StatusNoContent)
}

// teamMember is one row of GET /teams/:id/members.
type teamMember struct {
	UserID      string `json:"user_id"`
	Username    string `json:"username"`
	DisplayName string `json:"display_name"`
	// ManagedByIdP is true when the next SSO login can change this row.
	ManagedByIdP bool `json:"managed_by_idp"`
}

// idpManaged is true when the sync owns the membership of the user in the
// team.
func (h *TeamHandler) idpManaged(t *models.Team, u *models.User) bool {
	return h.groupSync && t.OIDCGroup != nil && u != nil && u.AuthProvider == authProviderOIDC
}

// ListTeamMembers godoc
// @Summary     List the members of a team
// @Description Returns the members of a team (admin). managed_by_idp is true when the OIDC group sync is on, the team has an oidc_group and the user signs in with SSO: the next login can change that row.
// @Tags        teams
// @Produce     json
// @Param       id  path     string true "Team ID"
// @Success     200 {array}  teamMember
// @Failure     400 {object} map[string]string
// @Failure     401 {object} map[string]string
// @Failure     403 {object} map[string]string
// @Failure     404 {object} map[string]string
// @Failure     500 {object} map[string]string
// @Router      /api/v1/teams/{id}/members [get]
// @Security    BearerAuth
func (h *TeamHandler) ListTeamMembers(c *gin.Context) {
	ctx := c.Request.Context()
	t, err := h.teams.FindByID(ctx, c.Param("id"))
	if err != nil {
		respondTeamError(c, err)
		return
	}
	ids, err := h.teams.ListMemberIDs(ctx, t.ID)
	if err != nil {
		respondTeamError(c, err)
		return
	}
	out := make([]teamMember, 0, len(ids))
	if len(ids) > 0 {
		found, err := h.users.FindByIDs(ctx, ids)
		if err != nil {
			respondTeamError(c, err)
			return
		}
		for _, id := range ids {
			u := found[id]
			m := teamMember{UserID: id, ManagedByIdP: h.idpManaged(t, u)}
			if u != nil {
				m.Username, m.DisplayName = u.Username, u.DisplayName
			}
			out = append(out, m)
		}
		sort.Slice(out, func(i, j int) bool {
			if out[i].Username != out[j].Username {
				return out[i].Username < out[j].Username
			}
			return out[i].UserID < out[j].UserID
		})
	}
	c.JSON(http.StatusOK, out)
}

// AddTeamMember godoc
// @Summary     Add a member to a team
// @Description Adds a user to a team (admin). Idempotent: 204 when the user is already a member. Returns 409 for an SSO user and a team with an oidc_group while the OIDC group sync is on: the sync owns that membership.
// @Tags        teams
// @Param       id     path string true "Team ID"
// @Param       userId path string true "User ID"
// @Success     204
// @Failure     400 {object} map[string]string
// @Failure     401 {object} map[string]string
// @Failure     403 {object} map[string]string
// @Failure     404 {object} map[string]string
// @Failure     409 {object} map[string]string
// @Failure     500 {object} map[string]string
// @Router      /api/v1/teams/{id}/members/{userId} [put]
// @Security    BearerAuth
func (h *TeamHandler) AddTeamMember(c *gin.Context) {
	ctx := c.Request.Context()
	t, err := h.teams.FindByID(ctx, c.Param("id"))
	if err != nil {
		respondTeamError(c, err)
		return
	}
	userID := c.Param("userId")
	u, err := h.users.FindByID(ctx, userID)
	if err != nil {
		status, msg := mapError(err, entityTeamUser)
		c.JSON(status, gin.H{"error": msg})
		return
	}
	if h.idpManaged(t, u) {
		c.JSON(http.StatusConflict, gin.H{"error": msgTeamIdPManaged})
		return
	}
	wctx, cancel := detachedCtx(c)
	defer cancel()
	changed, err := h.teams.AddMember(wctx, t.ID, userID)
	if err != nil {
		respondTeamError(c, err)
		return
	}
	middleware.SetAuditEntityName(c, t.Name)
	if !changed {
		middleware.SkipAudit(c)
	}
	c.Status(http.StatusNoContent)
}

// RemoveTeamMember godoc
// @Summary     Remove a member from a team
// @Description Removes a user from a team (admin). Idempotent: 204 when the user is not a member. An admin can always remove a member; the OIDC group sync adds the row again at the next login of a user who is still in the group.
// @Tags        teams
// @Param       id     path string true "Team ID"
// @Param       userId path string true "User ID"
// @Success     204
// @Failure     400 {object} map[string]string
// @Failure     401 {object} map[string]string
// @Failure     403 {object} map[string]string
// @Failure     404 {object} map[string]string
// @Failure     500 {object} map[string]string
// @Router      /api/v1/teams/{id}/members/{userId} [delete]
// @Security    BearerAuth
func (h *TeamHandler) RemoveTeamMember(c *gin.Context) {
	t, err := h.teams.FindByID(c.Request.Context(), c.Param("id"))
	if err != nil {
		respondTeamError(c, err)
		return
	}
	wctx, cancel := detachedCtx(c)
	defer cancel()
	changed, err := h.teams.RemoveMember(wctx, t.ID, c.Param("userId"))
	if err != nil {
		respondTeamError(c, err)
		return
	}
	middleware.SetAuditEntityName(c, t.Name)
	if !changed {
		middleware.SkipAudit(c)
	}
	c.Status(http.StatusNoContent)
}
