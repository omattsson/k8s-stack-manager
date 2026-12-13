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
	"backend/internal/deployer"
	"backend/internal/models"
	"backend/pkg/dberrors"

	"github.com/gin-gonic/gin"
)

// MaxBulkInstances is the maximum number of instances allowed per bulk operation.
const MaxBulkInstances = 50

// BulkOperationRequest is the request body for bulk operations.
type BulkOperationRequest struct {
	InstanceIDs []string `json:"instance_ids" binding:"required"`
}

// BulkOperationResultItem represents the result of a single instance in a bulk operation.
type BulkOperationResultItem struct {
	InstanceID   string `json:"instance_id"`
	InstanceName string `json:"instance_name"`
	Status       string `json:"status"`
	Error        string `json:"error,omitempty"`
	LogID        string `json:"log_id,omitempty"`
}

// BulkOperationResponse is the response body for bulk operations.
type BulkOperationResponse struct {
	Total     int                       `json:"total"`
	Succeeded int                       `json:"succeeded"`
	Failed    int                       `json:"failed"`
	Results   []BulkOperationResultItem `json:"results"`
}

// bulkLookupFailed is the result error of an instance lookup that failed
// for another reason than not found or a cancelled request.
const bulkLookupFailed = "lookup failed"

// bulkLookupError returns the result error of a failed instance lookup.
func bulkLookupError(err error) string {
	switch {
	case errors.Is(err, context.Canceled):
		return "request cancelled"
	case errors.Is(err, dberrors.ErrNotFound):
		return "not found"
	default:
		return bulkLookupFailed
	}
}

// bulkDefinitionError returns the result error of a failed definition
// lookup. The lookup runs before the first write, so a cancel changes nothing.
func bulkDefinitionError(err error, definitionID string) error {
	switch {
	case errors.Is(err, context.Canceled):
		return errors.New("request cancelled")
	case errors.Is(err, dberrors.ErrNotFound):
		return errors.New("stack definition not found")
	default:
		slog.Error("bulk operation: stack definition lookup failed", "definition_id", definitionID, "error", err)
		return errors.New(bulkLookupFailed)
	}
}

// bulkChartListError maps a failed chart list of a bulk operation to the
// per-instance error. Only a database error is logged.
func bulkChartListError(err error, definitionID string) error {
	if errors.Is(err, context.Canceled) {
		return errors.New("request cancelled")
	}
	slog.Error("bulk operation: chart config lookup failed", "definition_id", definitionID, "error", err)
	return errors.New(msgBulkChartListFailed)
}

// msgBulkChartListFailed is the per-instance error of a failed chart list.
const msgBulkChartListFailed = "failed to list chart configs"

// bulkOperationFunc is the signature for a function that operates on a single instance.
// It receives the instance and returns an optional log ID, and an error.
type bulkOperationFunc func(c *gin.Context, inst *models.StackInstance) (string, error)

// executeBulkOperation is a shared helper that validates the request, checks
// authorization per instance, and invokes the given operation for each instance.
func (h *InstanceHandler) executeBulkOperation(c *gin.Context, opName string, op bulkOperationFunc) {
	var req BulkOperationRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request format: instance_ids is required"})
		return
	}

	if len(req.InstanceIDs) == 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "instance_ids must not be empty"})
		return
	}

	if len(req.InstanceIDs) > MaxBulkInstances {
		c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("Too many instances: maximum is %d", MaxBulkInstances)})
		return
	}

	resp := BulkOperationResponse{
		Total:   len(req.InstanceIDs),
		Results: make([]BulkOperationResultItem, 0, len(req.InstanceIDs)),
	}

	for _, id := range req.InstanceIDs {
		result := BulkOperationResultItem{InstanceID: id}

		// Fetch instance.
		inst, err := h.instanceRepo.FindByID(c.Request.Context(), id)
		if err != nil {
			result.Status = "error"
			result.Error = bulkLookupError(err)
			if result.Error == bulkLookupFailed {
				slog.Error("bulk "+opName+": instance lookup failed", "instance_id", id, "error", err)
			}
			resp.Failed++
			resp.Results = append(resp.Results, result)
			continue
		}
		result.InstanceName = inst.Name

		// Authorization: same rule as the single-instance endpoints
		// (owner, admin or devops; see canModifyInstance).
		if !canModifyInstance(c, inst) {
			result.Status = "error"
			result.Error = "forbidden"
			resp.Failed++
			resp.Results = append(resp.Results, result)
			continue
		}

		// Execute the operation.
		logID, err := op(c, inst)
		if err != nil {
			result.Status = "error"
			result.Error = err.Error()
			resp.Failed++
			slog.Warn("bulk "+opName+" failed for instance",
				"instance_id", id,
				"error", err,
			)
		} else {
			result.Status = "success"
			result.LogID = logID
			resp.Succeeded++
		}

		resp.Results = append(resp.Results, result)
	}

	c.JSON(http.StatusOK, resp)
}

// BulkDeploy godoc
// @Summary     Bulk deploy stack instances
// @Description Deploy multiple stack instances in a single request. Processes instances sequentially.
// @Tags        stack-instances
// @Accept      json
// @Produce     json
// @Param       request body     BulkOperationRequest true "Instance IDs to deploy"
// @Success     200     {object} BulkOperationResponse
// @Failure     400     {object} map[string]string
// @Failure     401     {object} map[string]string
// @Failure     403     {object} map[string]string
// @Router      /api/v1/stack-instances/bulk/deploy [post]
func (h *InstanceHandler) BulkDeploy(c *gin.Context) {
	// One digest session for the whole request: the instances share one
	// resolver per cluster registry (each reference looked up once, a host
	// that timed out is skipped) and one lookup time budget
	// (imagedigest.BuildBudget from the first request), so N instances on a
	// slow registry cost about one timeout, not N.
	digests := h.imageDigests.NewSession()
	h.executeBulkOperation(c, "deploy", func(c *gin.Context, inst *models.StackInstance) (string, error) {
		if h.deployManager == nil {
			return "", fmt.Errorf("deployment service not configured")
		}

		// Status check — same as single DeployInstance.
		switch inst.Status {
		case models.StackStatusDraft, models.StackStatusStopped, models.StackStatusError, models.StackStatusRunning:
			// OK
		default:
			return "", fmt.Errorf("cannot deploy: instance is currently %s", inst.Status)
		}

		// Same rule as DeployInstance: a passed fixed stop time blocks the deploy.
		if stopTimePassed(inst.TTLMinutes, inst.ExpiresAt, time.Now().UTC()) {
			return "", fmt.Errorf("%s", msgStopTimePassed)
		}

		def, err := h.definitionRepo.FindByID(c.Request.Context(), inst.StackDefinitionID)
		if err != nil {
			return "", bulkDefinitionError(err, inst.StackDefinitionID)
		}

		charts, err := h.chartConfigRepo.ListByDefinition(c.Request.Context(), def.ID)
		if err != nil {
			return "", bulkChartListError(err, def.ID)
		}

		if len(charts) == 0 {
			return "", fmt.Errorf("no charts configured for this stack definition")
		}

		if inst.Namespace == "" {
			return "", fmt.Errorf("instance namespace is empty")
		}

		// Same values pipeline as DeployInstance: shared values, defaults,
		// overrides, locked values and branch overrides. Fail closed. The
		// build runs before the first write, so a cancel changes nothing (#656).
		valuesMap, branchMap, imageDigests, err := h.buildDeployValuesIn(c.Request.Context(), digests, inst, def, charts)
		if err != nil {
			if errors.Is(err, context.Canceled) {
				slog.Debug("bulk deploy: request cancelled during the values build", logKeyInstanceID, inst.ID, "error", err)
				return "", fmt.Errorf("request cancelled")
			}
			slog.Error("bulk deploy: failed to build chart values", logKeyInstanceID, inst.ID, "error", err)
			return "", fmt.Errorf("failed to generate values")
		}

		var chartInfos []deployer.ChartDeployInfo
		for _, ch := range charts {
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

		// Restart the TTL clock like DeployInstance (never earlier). Without
		// it, a bulk deploy of an expired instance kept the old expiry and the
		// TTL reaper stopped the instance right after the deploy.
		wctx, cancel := writeCtx(c)
		defer cancel()
		if inst.TTLMinutes > 0 {
			inst.ExpiresAt = deployExpiry(inst.ExpiresAt, inst.TTLMinutes, h.maxTTL(), time.Now().UTC())
			if err := h.instanceRepo.UpdateColumns(wctx, inst, "expires_at"); err != nil {
				slog.Error("bulk deploy: failed to restart the TTL", logKeyInstanceID, inst.ID, "error", err)
				return "", fmt.Errorf("failed to start deployment")
			}
		}

		req := deployer.DeployRequest{
			Instance:           inst,
			Definition:         def,
			Charts:             chartInfos,
			LastDeployedValues: lastDeployedValues,
			ImageDigests:       imageDigests,
			UserID:             middleware.GetUserIDFromContext(c),
		}

		logID, err := h.deployManager.Deploy(wctx, req)
		var nsErr *deployer.NamespaceTerminatingError
		if errors.As(err, &nsErr) {
			return "", nsErr
		}
		if err != nil {
			return "", fmt.Errorf("failed to start deployment")
		}

		return logID, nil
	})
}

// BulkStop godoc
// @Summary     Bulk stop stack instances
// @Description Stop multiple stack instances in a single request. Processes instances sequentially.
// @Tags        stack-instances
// @Accept      json
// @Produce     json
// @Param       request body     BulkOperationRequest true "Instance IDs to stop"
// @Success     200     {object} BulkOperationResponse
// @Failure     400     {object} map[string]string
// @Failure     401     {object} map[string]string
// @Failure     403     {object} map[string]string
// @Router      /api/v1/stack-instances/bulk/stop [post]
func (h *InstanceHandler) BulkStop(c *gin.Context) {
	h.executeBulkOperation(c, "stop", func(c *gin.Context, inst *models.StackInstance) (string, error) {
		if h.deployManager == nil {
			return "", fmt.Errorf("deployment service not configured")
		}

		// Status check — same as single StopInstance.
		switch inst.Status {
		case models.StackStatusRunning, models.StackStatusDeploying:
			// OK
		default:
			return "", fmt.Errorf("cannot stop: instance is currently %s", inst.Status)
		}

		def, err := h.definitionRepo.FindByID(c.Request.Context(), inst.StackDefinitionID)
		if err != nil {
			return "", bulkDefinitionError(err, inst.StackDefinitionID)
		}

		charts, err := h.chartConfigRepo.ListByDefinition(c.Request.Context(), def.ID)
		if err != nil {
			return "", bulkChartListError(err, def.ID)
		}

		if len(charts) == 0 {
			return "", fmt.Errorf("no charts configured for this stack definition")
		}

		var chartInfos []deployer.ChartDeployInfo
		for _, ch := range charts {
			chartInfos = append(chartInfos, deployer.ChartDeployInfo{
				ChartConfig: ch,
			})
		}

		wctx, cancel := writeCtx(c)
		defer cancel()
		logID, err := h.deployManager.StopWithCharts(wctx, inst, chartInfos)
		if err != nil {
			return "", fmt.Errorf("failed to start stop operation")
		}

		h.revokeStreams(inst.ID)
		return logID, nil
	})
}

// BulkClean godoc
// @Summary     Bulk clean stack instances
// @Description Clean multiple stack instances in a single request. Uninstalls Helm releases and deletes namespaces.
// @Tags        stack-instances
// @Accept      json
// @Produce     json
// @Param       request body     BulkOperationRequest true "Instance IDs to clean"
// @Success     200     {object} BulkOperationResponse
// @Failure     400     {object} map[string]string
// @Failure     401     {object} map[string]string
// @Failure     403     {object} map[string]string
// @Router      /api/v1/stack-instances/bulk/clean [post]
func (h *InstanceHandler) BulkClean(c *gin.Context) {
	h.executeBulkOperation(c, "clean", func(c *gin.Context, inst *models.StackInstance) (string, error) {
		if h.deployManager == nil {
			return "", fmt.Errorf("deployment service not configured")
		}

		// Status check — same as single CleanInstance.
		switch inst.Status {
		case models.StackStatusRunning, models.StackStatusStopped, models.StackStatusError:
			// OK
		default:
			return "", fmt.Errorf("cannot clean: instance is currently %s", inst.Status)
		}

		def, err := h.definitionRepo.FindByID(c.Request.Context(), inst.StackDefinitionID)
		if err != nil {
			return "", bulkDefinitionError(err, inst.StackDefinitionID)
		}

		charts, err := h.chartConfigRepo.ListByDefinition(c.Request.Context(), def.ID)
		if err != nil {
			return "", bulkChartListError(err, def.ID)
		}

		wctx, cancel := writeCtx(c)
		defer cancel()
		logID, err := h.deployManager.Clean(wctx, inst, charts)
		if errors.Is(err, models.ErrCleanConflict) {
			return "", errors.New(msgCleanConflict)
		}
		if err != nil {
			return "", fmt.Errorf("failed to start clean operation")
		}

		h.revokeStreams(inst.ID)
		return logID, nil
	})
}

// BulkDelete godoc
// @Summary     Bulk delete stack instances
// @Description Delete multiple stack instances in a single request. Processes instances sequentially with the rules of DELETE /stack-instances/{id}: an instance with cluster resources (running, partial, stopped, error) is cleaned first (Helm uninstall and namespace delete) and deleted when the clean completes — its result has status "success" and the log_id of the clean. "success" with a log_id means that the clean started; the row is removed when the clean finishes (WebSocket message instance.deleted). A failed clean keeps the instance with status error. A draft instance is deleted at once. An instance with an operation in progress (checked before pre-instance-delete fires), one that a concurrent delete already started, or one that a pre-instance-delete hook rejects, gets status "error".
// @Tags        stack-instances
// @Accept      json
// @Produce     json
// @Param       request body     BulkOperationRequest true "Instance IDs to delete"
// @Success     200     {object} BulkOperationResponse
// @Failure     400     {object} map[string]string
// @Failure     401     {object} map[string]string
// @Failure     403     {object} map[string]string
// @Router      /api/v1/stack-instances/bulk/delete [post]
func (h *InstanceHandler) BulkDelete(c *gin.Context) {
	h.executeBulkOperation(c, "delete", func(c *gin.Context, inst *models.StackInstance) (string, error) {
		// The same code path as the single delete (status rules, clean
		// first, hooks, followers, notifications).
		logID, delErr := h.deleteInstance(c, inst)
		if delErr != nil {
			return "", delErr
		}
		return logID, nil
	})
}
