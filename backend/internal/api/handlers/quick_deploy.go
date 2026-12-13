package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"backend/internal/api/middleware"
	"backend/internal/cluster"
	"backend/internal/ctxutil"
	"backend/internal/database"
	"backend/internal/deployer"
	"backend/internal/helm"
	"backend/internal/imagedigest"
	"backend/internal/k8s"
	"backend/internal/models"
	"backend/internal/websocket"
	"backend/pkg/dberrors"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

// QuickDeployHandler composes template instantiation, instance creation,
// optional branch overrides, and deployment into a single API call.
type QuickDeployHandler struct {
	templateRepo       models.StackTemplateRepository
	templateChartRepo  models.TemplateChartConfigRepository
	definitionRepo     models.StackDefinitionRepository
	chartConfigRepo    models.ChartConfigRepository
	instanceRepo       models.StackInstanceRepository
	branchOverrideRepo models.ChartBranchOverrideRepository
	overrideRepo       models.ValueOverrideRepository
	valuesGen          *helm.ValuesGenerator
	deployManager      *deployer.Manager
	userRepo           models.UserRepository
	deployLogRepo      models.DeploymentLogRepository
	auditRepo          models.AuditLogRepository
	hub                websocket.BroadcastSender
	registry           *cluster.Registry
	k8sWatcher         *k8s.Watcher
	defaultTTLMinutes  int
	maxTTLMinutes      int
	txRunner           database.TxRunner
	sharedValuesRepo   models.SharedValuesRepository
	versionRepo        models.TemplateVersionRepository
	notifier           deployer.LifecycleNotifier
	clusterRepo        models.ClusterRepository
	teamRepo           models.TeamRepository
	// imageDigests resolves the imageDigest values template function (nil:
	// it renders "").
	imageDigests *imagedigest.Service
	uniqueNames  bool
}

// WithImageDigests attaches the image digest service: quick deploy resolves
// {{ imageDigest "<repo>" .ImageTag }} against the registry of the target
// cluster. Without it imageDigest renders "". Returns h for chaining.
func (h *QuickDeployHandler) WithImageDigests(svc *imagedigest.Service) *QuickDeployHandler {
	h.imageDigests = svc
	return h
}

// WithClusterRepo attaches the cluster repository: quick deploy then applies
// the per-user instance limit of the cluster (max_instances_per_user, #682).
// Returns h for chaining.
func (h *QuickDeployHandler) WithClusterRepo(repo models.ClusterRepository) *QuickDeployHandler {
	h.clusterRepo = repo
	return h
}

// WithMaxTTLDays sets MAX_INSTANCE_TTL_DAYS: the maximum TTL and the maximum
// distance of a stop time from now. A value below 1 keeps the default (30
// days). Returns h for chaining.
func (h *QuickDeployHandler) WithMaxTTLDays(days int) *QuickDeployHandler {
	h.maxTTLMinutes = maxTTLMinutesFromDays(days)
	return h
}

// WithUniqueInstanceNames turns on UNIQUE_INSTANCE_NAMES: quick deploy refuses
// a name that another instance uses on the same cluster (409). Returns h for
// chaining.
func (h *QuickDeployHandler) WithUniqueInstanceNames(enabled bool) *QuickDeployHandler {
	h.uniqueNames = enabled
	return h
}

// WithTemplateVersions attaches the template version repository. Quick deploy
// applies the latest published snapshot of the template; without the
// repository every quick deploy fails with 409 (no published version).
// Returns h for chaining.
func (h *QuickDeployHandler) WithTemplateVersions(repo models.TemplateVersionRepository) *QuickDeployHandler {
	h.versionRepo = repo
	return h
}

// WithNotifier attaches the lifecycle notifier: quick deploy sends
// instance.created to the owner and the notification channels (#650). Nil
// sends nothing. Returns h for chaining.
func (h *QuickDeployHandler) WithNotifier(n deployer.LifecycleNotifier) *QuickDeployHandler {
	h.notifier = n
	return h
}

// WithSharedValues attaches the cluster shared values repository so quick
// deploy merges the shared values of the target cluster as the lowest values
// layer. Returns h for chaining. Without it no shared values are applied.
func (h *QuickDeployHandler) WithSharedValues(repo models.SharedValuesRepository) *QuickDeployHandler {
	h.sharedValuesRepo = repo
	return h
}

// NewQuickDeployHandler creates a new QuickDeployHandler with all required dependencies.
func NewQuickDeployHandler(
	templateRepo models.StackTemplateRepository,
	templateChartRepo models.TemplateChartConfigRepository,
	definitionRepo models.StackDefinitionRepository,
	chartConfigRepo models.ChartConfigRepository,
	instanceRepo models.StackInstanceRepository,
	branchOverrideRepo models.ChartBranchOverrideRepository,
	overrideRepo models.ValueOverrideRepository,
	valuesGen *helm.ValuesGenerator,
	deployManager *deployer.Manager,
	userRepo models.UserRepository,
	deployLogRepo models.DeploymentLogRepository,
	auditRepo models.AuditLogRepository,
	hub websocket.BroadcastSender,
	registry *cluster.Registry,
	k8sWatcher *k8s.Watcher,
	defaultTTLMinutes int,
	txRunner database.TxRunner,
) (*QuickDeployHandler, error) {
	if txRunner == nil {
		return nil, fmt.Errorf("txRunner must not be nil")
	}
	return &QuickDeployHandler{
		templateRepo:       templateRepo,
		templateChartRepo:  templateChartRepo,
		definitionRepo:     definitionRepo,
		chartConfigRepo:    chartConfigRepo,
		instanceRepo:       instanceRepo,
		branchOverrideRepo: branchOverrideRepo,
		overrideRepo:       overrideRepo,
		valuesGen:          valuesGen,
		deployManager:      deployManager,
		userRepo:           userRepo,
		deployLogRepo:      deployLogRepo,
		auditRepo:          auditRepo,
		hub:                hub,
		registry:           registry,
		k8sWatcher:         k8sWatcher,
		defaultTTLMinutes:  defaultTTLMinutes,
		txRunner:           txRunner,
	}, nil
}

// quickDeployRequest is the request body for Quick Deploy.
type quickDeployRequest struct {
	// ExpiresAt is a fixed stop time (RFC 3339 with a time zone). It sets
	// ttl_minutes to 0. Do not send it with ttl_minutes.
	ExpiresAt           *time.Time        `json:"expires_at" example:"2026-10-17T18:00:00+02:00"`
	InstanceName        string            `json:"instance_name"`
	InstanceDescription string            `json:"instance_description"`
	Branch              string            `json:"branch"`
	ClusterID           string            `json:"cluster_id"`
	TTLMinutes          *int              `json:"ttl_minutes"`
	BranchOverrides     map[string]string `json:"branch_overrides"`
	// TeamID is the team of the instance and its definition. Omitted: the
	// team of the template, else the only team of the caller. Empty: no team.
	TeamID *string `json:"team_id"`
}

// quickDeployResponse is the response for a successful Quick Deploy.
type quickDeployResponse struct {
	Instance   *models.StackInstance   `json:"instance"`
	Definition *models.StackDefinition `json:"definition"`
	LogID      string                  `json:"log_id"`
}

// QuickDeploy godoc
// @Summary     Quick deploy from a template
// @Description Instantiate a template, create an instance, set branch overrides, and trigger deployment in a single call.
// @Description instance_name must be a DNS label (lowercase a-z, 0-9, '-', start and end alphanumeric, at most 50 characters).
// @Description Expiry: ttl_minutes (omitted: DEFAULT_INSTANCE_TTL_MINUTES; 0: no expiry) or expires_at, a fixed stop time (RFC 3339 with a time zone, in the future, not later than now + MAX_INSTANCE_TTL_DAYS). Do not send both (400).
// @Description The template content comes from the latest published snapshot, not the working copy. A template that is not published, or has no snapshot, gives 409 "Template has no published version".
// @Description The new stack definition is owned by the instance (owner_instance_id): deleting the instance deletes the definition when no other instance uses it. The definition is named after the instance; when the caller already has a definition with that name, the name gets the suffix " (2)", " (3)", ...
// @Description The owner and the subscribed notification channels get the notification instance.created, with the caller as the trigger.
// @Description team_id sets the team of the instance and its definition. Omitted: the team of the template (read from the template, not the snapshot) when it still exists, else the only team of the caller. "" means no team. An unknown team_id gives 400.
// @Tags        templates
// @Accept      json
// @Produce     json
// @Param       id   path     string             true "Template ID"
// @Param       body body     quickDeployRequest  true "Quick deploy options"
// @Success     202  {object} quickDeployResponse
// @Failure     400  {object} map[string]string
// @Failure     401  {object} map[string]string
// @Failure     403  {object} map[string]string
// @Failure     404  {object} map[string]string
// @Failure     409  {object} NamespaceConflictResponse "Namespace already exists, the name is taken on the cluster (UNIQUE_INSTANCE_NAMES), the template has no published version, or the per-user instance limit of the cluster is reached ({error})"
// @Failure     500  {object} map[string]string
// @Security    BearerAuth
// @Router      /api/v1/templates/{id}/quick-deploy [post]
func (h *QuickDeployHandler) QuickDeploy(c *gin.Context) {
	templateID := c.Param("id")
	if templateID == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Template ID is required"})
		return
	}

	var req quickDeployRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": msgInvalidRequestFormat})
		return
	}

	if req.InstanceName == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "instance_name is required"})
		return
	}
	if err := models.ValidateInstanceName(req.InstanceName); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "instance_" + err.Error()})
		return
	}

	// 1. Fetch and verify template.
	tmpl, err := h.templateRepo.FindByID(c.Request.Context(), templateID)
	if err != nil {
		status, message := mapError(err, entityTemplate)
		c.JSON(status, gin.H{"error": message})
		return
	}

	// Use the latest published snapshot, never the working copy.
	release, err := usableTemplateRelease(c.Request.Context(), tmpl, h.versionRepo, h.templateChartRepo)
	if err != nil {
		if errors.Is(err, errNoPublishedVersion) {
			c.JSON(http.StatusConflict, gin.H{"error": msgNoPublishedVersion})
			return
		}
		if respondCancelled(c, err) {
			return
		}
		slog.Error("Quick deploy: failed to read published template version", "template_id", tmpl.ID, "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgInternalServerError})
		return
	}
	releasedDefaultBranch := release.Snapshot.Template.DefaultBranch

	// Resolve branch: use request branch, fall back to template default.
	branch := req.Branch
	if branch == "" {
		branch = releasedDefaultBranch
	}
	if branch == "" {
		branch = "master"
	}

	userID := middleware.GetUserIDFromContext(c)
	username := middleware.GetUsernameFromContext(c)
	now := time.Now().UTC()

	// The team comes from the live template row: a snapshot has no team.
	teamID, teamOK := resolveTeamID(c, h.teamRepo, req.TeamID, tmpl.TeamID, true)
	if !teamOK {
		return
	}

	// 2. Build definition and instance models up front for validation before persistence.
	def := &models.StackDefinition{
		ID:                    uuid.New().String(),
		Name:                  req.InstanceName,
		Description:           req.InstanceDescription,
		OwnerID:               userID,
		SourceTemplateID:      tmpl.ID,
		SourceTemplateVersion: release.Version.Version,
		DefaultBranch:         releasedDefaultBranch,
		TeamID:                teamID,
		CreatedAt:             now,
		UpdatedAt:             now,
	}

	// Template charts of the published snapshot.
	templateCharts := release.Charts

	// Pre-build chart config models.
	chartConfigs := make([]models.ChartConfig, 0, len(templateCharts))
	for _, tc := range templateCharts {
		chartConfigs = append(chartConfigs, models.ChartConfig{
			ID:                uuid.New().String(),
			StackDefinitionID: def.ID,
			ChartName:         tc.ChartName,
			RepositoryURL:     tc.RepositoryURL,
			SourceRepoURL:     tc.SourceRepoURL,
			BuildPipelineID:   tc.BuildPipelineID,
			ChartPath:         tc.ChartPath,
			ChartVersion:      tc.ChartVersion,
			DefaultValues:     tc.DefaultValues,
			DeployOrder:       tc.DeployOrder,
			CreatedAt:         now,
		})
	}

	// 3. Build and validate stack instance (no DB writes yet).
	inst := &models.StackInstance{
		ID:                uuid.New().String(),
		StackDefinitionID: def.ID,
		Name:              req.InstanceName,
		OwnerID:           userID,
		Branch:            branch,
		ClusterID:         req.ClusterID,
		Status:            models.StackStatusDeploying,
		TeamID:            teamID,
		CreatedAt:         now,
		UpdatedAt:         now,
	}

	// Apply TTL — nil means "use default", explicit 0 means "no expiry",
	// expires_at is a fixed stop time.
	maxTTL := h.maxTTLMinutes
	if maxTTL <= 0 {
		maxTTL = MaxTTLMinutes
	}
	ttl, expiresAt, ttlMsg := requestedExpiry(req.TTLMinutes, req.ExpiresAt, h.defaultTTLMinutes, maxTTL, now)
	if ttlMsg != "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": ttlMsg})
		return
	}
	inst.TTLMinutes = ttl
	inst.ExpiresAt = expiresAt

	// Resolve cluster ID via registry.
	if h.registry != nil {
		if inst.ClusterID == "" {
			resolved, resolveErr := h.registry.ResolveClusterID("")
			if resolveErr != nil {
				respondDefaultClusterError(c, resolveErr)
				return
			}
			inst.ClusterID = resolved
		} else if !h.registry.ClusterExists(inst.ClusterID) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Unknown cluster_id"})
			return
		}
	}

	// Auto-generate namespace.
	inst.Namespace = buildNamespace(inst.Name, username)

	if err := inst.Validate(); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	// Check namespace uniqueness.
	existingInst, nsErr := h.instanceRepo.FindByNamespace(c.Request.Context(), inst.Namespace)
	if nsErr != nil && !errors.Is(nsErr, dberrors.ErrNotFound) {
		if respondCancelled(c, nsErr) {
			return
		}
		slog.Error("Failed to check namespace uniqueness",
			"namespace", inst.Namespace,
			"error", nsErr,
		)
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgInternalServerError})
		return
	}
	guard := instanceNameGuard{instanceRepo: h.instanceRepo, userRepo: h.userRepo, registry: h.registry}
	if existingInst != nil {
		suggestions := generateNameSuggestions(inst.Name)
		if h.uniqueNames {
			suggestions = guard.freeSuggestions(c.Request.Context(), inst.Name, inst.ClusterID, username)
		}
		c.JSON(http.StatusConflict, NamespaceConflictResponse{
			Error:       "namespace already exists",
			Message:     fmt.Sprintf("Namespace %q is already in use", inst.Namespace),
			Suggestions: suggestions,
		})
		return
	}
	if h.uniqueNames && guard.check(c, inst.Name, inst.ClusterID, "", username) {
		return
	}
	limit, ok := instanceLimitFor(c, h.clusterRepo, inst.ClusterID, unknownClusterID)
	if !ok {
		return
	}

	// The definition belongs to this instance: deleting the instance deletes
	// it when no other instance uses it. Its name is unique for the owner:
	// an existing name gets the suffix " (2)", " (3)", ...
	def.OwnerInstanceID = inst.ID
	defName, nameErr := uniqueDefinitionName(c.Request.Context(), h.definitionRepo, userID, numberedDefinitionName(req.InstanceName))
	if nameErr != nil {
		if !errors.Is(nameErr, context.Canceled) {
			slog.Error("Quick deploy: no free definition name", "instance_name", req.InstanceName, "error", nameErr)
		}
		if errors.Is(nameErr, errNoFreeDefinitionName) {
			c.JSON(http.StatusConflict, gin.H{"error": fmt.Sprintf("A stack definition named %q already exists for this owner", req.InstanceName)})
			return
		}
		status, message := mapError(nameErr, entityStackDefinition)
		c.JSON(status, gin.H{"error": message})
		return
	}
	def.Name = defName

	// Persist definition + chart configs + instance. From here on a client
	// that leaves must not stop the create, the deploy or the audit entry.
	wctx, cancel := writeCtx(c)
	defer cancel()
	txErr := h.txRunner.RunInTx(wctx, func(repos database.TxRepos) error {
		if err := checkInstanceLimit(wctx, repos.StackInstance, limit, inst.OwnerID); err != nil {
			return err
		}
		if err := repos.StackDefinition.Create(wctx, def); err != nil {
			return err
		}
		for i := range chartConfigs {
			if err := repos.ChartConfig.Create(wctx, &chartConfigs[i]); err != nil {
				return err
			}
		}
		return repos.StackInstance.Create(wctx, inst)
	})
	if txErr != nil {
		if respondInstanceLimit(c, txErr, limit) {
			return
		}
		slog.Error("Quick deploy transaction failed", "error", txErr)
		status, message := mapError(txErr, entityStackInstance)
		c.JSON(status, gin.H{"error": message})
		return
	}

	notifyInstanceCreated(wctx, h.notifier, inst)

	// Open dashboards reload their list (the deploy below also sends
	// deployment.status, which they treat the same way).
	h.deployManager.BroadcastInstanceCreated(inst.ID)

	// 4. Set branch overrides.
	if len(req.BranchOverrides) > 0 && h.branchOverrideRepo != nil {
		for chartConfigID, branchName := range req.BranchOverrides {
			bo := &models.ChartBranchOverride{
				ID:              uuid.New().String(),
				StackInstanceID: inst.ID,
				ChartConfigID:   chartConfigID,
				Branch:          branchName,
				UpdatedAt:       now,
			}
			if err := h.branchOverrideRepo.Set(wctx, bo); err != nil {
				slog.Error("Failed to set branch override during quick deploy",
					"instance_id", inst.ID,
					"chart_config_id", chartConfigID,
					"error", err,
				)
			}
		}
	}

	// 5. Trigger deploy.
	logID, deployErr := h.triggerDeploy(wctx, c, inst, def, chartConfigs, username)

	// The error status and the audit entry get a budget of their own: a slow
	// transaction or deploy start must not leave them without time (#674).
	finalCtx, cancelFinal := ctxutil.Detach(wctx, ctxutil.WriteTimeout)
	defer cancelFinal()
	if deployErr != nil {
		slog.Error("Quick deploy failed during deployment phase",
			"instance_id", inst.ID,
			"error", deployErr,
		)
		inst.Status = models.StackStatusError
		inst.ErrorMessage = "Deployment failed"
		// A namespace that is still terminating (the clean or delete of a
		// stack with the same namespace has not finished) is the common
		// cause, and its text is user-safe.
		var nsErr *deployer.NamespaceTerminatingError
		if errors.As(deployErr, &nsErr) {
			inst.ErrorMessage = "Deployment failed: " + nsErr.Error()
		}
		_ = h.instanceRepo.UpdateColumns(finalCtx, inst, models.InstanceLifecycleColumns...)
	}

	// 6. Audit log.
	if h.auditRepo != nil {
		entry := &models.AuditLog{
			ID:         uuid.New().String(),
			UserID:     userID,
			Username:   username,
			Action:     "quick_deploy",
			EntityType: "stack_instance",
			EntityID:   inst.ID,
			EntityName: middleware.TruncateUTF8(inst.Name, models.MaxAuditEntityNameLen),
			Details:    fmt.Sprintf("Quick deployed from template %s", tmpl.Name),
			Timestamp:  now,
		}
		middleware.ApplyRequestContext(c, entry)
		if auditErr := h.auditRepo.Create(finalCtx, entry); auditErr != nil {
			slog.Error("Failed to create audit log for quick deploy", "instance_id", inst.ID, "error", auditErr)
		}
	}

	setInstanceTeamNames(c.Request.Context(), h.teamRepo, inst)
	setDefinitionTeamNames(c.Request.Context(), h.teamRepo, def)
	c.JSON(http.StatusAccepted, quickDeployResponse{
		Instance:   inst,
		Definition: def,
		LogID:      logID,
	})
}

// triggerDeploy generates values with the shared values pipeline
// (valuesBuilder, as DeployInstance) and starts the deployment. Any lookup
// error (shared values, value or branch overrides, locked values) fails the
// quick deploy; the caller then marks the instance as error. ctx is the
// write context of the caller: the instance exists already.
func (h *QuickDeployHandler) triggerDeploy(
	ctx context.Context,
	c *gin.Context,
	inst *models.StackInstance,
	def *models.StackDefinition,
	chartConfigs []models.ChartConfig,
	ownerName string,
) (string, error) {
	if h.deployManager == nil {
		return "", fmt.Errorf("deployment service not configured")
	}

	if len(chartConfigs) == 0 {
		return "", fmt.Errorf("no charts configured for this stack definition")
	}

	// The build (with its image digest lookups, bounded by
	// imagedigest.BuildBudget) runs on its own budget, so slow lookups cannot
	// use up the write budget that Deploy needs below.
	buildCtx, cancelBuild := ctxutil.Detach(ctx, imagedigest.BuildBudget+ctxutil.WriteTimeout)
	vb := h.values().withDigests(h.imageDigests, h.clusterRepo, h.deployLogRepo, inst)
	valuesMap, branchMap, err := vb.build(buildCtx, inst, def, chartConfigs, ownerName)
	cancelBuild()
	if err != nil {
		return "", fmt.Errorf("build chart values: %w", err)
	}

	chartInfos := make([]deployer.ChartDeployInfo, 0, len(chartConfigs))
	for _, ch := range chartConfigs {
		chartInfos = append(chartInfos, deployer.ChartDeployInfo{
			ChartConfig: ch,
			ValuesYAML:  []byte(valuesMap[ch.ChartName]),
			Branch:      branchMap[ch.ID],
		})
	}

	// Record the rendered values like DeployInstance, so deploy preview
	// compares against what this deploy applied.
	var lastDeployedValues string
	if encoded, encErr := json.Marshal(valuesMap); encErr == nil {
		lastDeployedValues = string(encoded)
	}

	req := deployer.DeployRequest{
		Instance:           inst,
		Definition:         def,
		Charts:             chartInfos,
		LastDeployedValues: lastDeployedValues,
		ImageDigests:       vb.renderedDigests(),
		UserID:             middleware.GetUserIDFromContext(c),
	}

	// A fresh write budget: the values build may have taken most of ctx's.
	deployCtx, cancelDeploy := ctxutil.Detach(ctx, ctxutil.WriteTimeout)
	defer cancelDeploy()
	return h.deployManager.Deploy(deployCtx, req)
}

// values returns the values pipeline over the handler's repositories.
func (h *QuickDeployHandler) values() *valuesBuilder {
	b := &valuesBuilder{
		overrideRepo:       h.overrideRepo,
		branchOverrideRepo: h.branchOverrideRepo,
		templateChartRepo:  h.templateChartRepo,
		versionRepo:        h.versionRepo,
		userRepo:           h.userRepo,
		valuesGen:          h.valuesGen,
		sharedValuesRepo:   h.sharedValuesRepo,
	}
	if h.registry != nil {
		b.resolver = h.registry
	}
	return b
}

// truncate shortens a string to maxLen runes, preserving UTF-8 boundaries.
func truncate(s string, maxLen int) string {
	runes := []rune(s)
	if len(runes) <= maxLen {
		return s
	}
	return string(runes[:maxLen])
}
