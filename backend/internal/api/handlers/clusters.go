package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"backend/internal/api/middleware"
	"backend/internal/auditlog"
	"backend/internal/cluster"
	"backend/internal/ctxutil"
	"backend/internal/k8s"
	"backend/internal/models"
	"backend/pkg/dberrors"

	"github.com/gin-gonic/gin"
	corev1 "k8s.io/api/core/v1"
	apimachineryversion "k8s.io/apimachinery/pkg/version"
)

// isPrivilegedRole returns true if the caller has admin or devops role.
func isPrivilegedRole(c *gin.Context) bool {
	role := middleware.GetRoleFromContext(c)
	return role == roleAdmin || role == roleDevOps
}

// Cluster handler message constants.
const (
	msgClusterRegistryUnavailable = "Cluster client registry is not available"
	msgFailedConnectCluster       = "Failed to connect to cluster"
	msgQuotaMgmtUnavailable       = "Resource quota management is not available"
	msgFailedGetK8sClient         = "Failed to get K8s client"
	msgClusterIDRequired          = "Cluster ID is required"
	entityResourceQuotaConfig     = "Resource quota config"
)

// Slog structured logging key constants.
const logKeyClusterID = "cluster_id"

// ClusterSummary is the reduced response for non-admin/non-devops users.
// The stream switches let the stack page show the stackctl commands to stack owners (#749).
type ClusterSummary struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	IsDefault        bool   `json:"is_default"`
	AllowPortForward bool   `json:"allow_port_forward"`
	AllowExec        bool   `json:"allow_exec"`
	// MaxInstancesPerUser is the instance limit per user on this cluster. 0 means no limit.
	MaxInstancesPerUser int `json:"max_instances_per_user"`
}

func newClusterSummary(cl *models.Cluster) ClusterSummary {
	return ClusterSummary{
		ID:                  cl.ID,
		Name:                cl.Name,
		IsDefault:           cl.IsDefault,
		AllowPortForward:    cl.AllowPortForward,
		AllowExec:           cl.AllowExec,
		MaxInstancesPerUser: cl.MaxInstancesPerUser,
	}
}

// CreateClusterRequest is the input payload for creating a cluster.
type CreateClusterRequest struct {
	Name                string `json:"name" binding:"required"`
	Description         string `json:"description"`
	APIServerURL        string `json:"api_server_url"`
	KubeconfigData      string `json:"kubeconfig_data"`
	KubeconfigPath      string `json:"kubeconfig_path"`
	Region              string `json:"region"`
	MaxNamespaces       int    `json:"max_namespaces"`
	MaxInstancesPerUser int    `json:"max_instances_per_user"`
	IsDefault           bool   `json:"is_default"`
	UseInCluster        bool   `json:"use_in_cluster"`
	AllowPortForward    bool   `json:"allow_port_forward"`
	AllowExec           bool   `json:"allow_exec"`
	RegistryURL         string `json:"registry_url"`
	RegistryUsername    string `json:"registry_username"`
	RegistryPassword    string `json:"registry_password"`
	ImagePullSecretName string `json:"image_pull_secret_name"`
}

// UpdateClusterRequest is the input payload for updating a cluster.
type UpdateClusterRequest struct {
	Name                *string `json:"name,omitempty"`
	Description         *string `json:"description,omitempty"`
	APIServerURL        *string `json:"api_server_url,omitempty"`
	KubeconfigData      *string `json:"kubeconfig_data,omitempty"`
	KubeconfigPath      *string `json:"kubeconfig_path,omitempty"`
	Region              *string `json:"region,omitempty"`
	MaxNamespaces       *int    `json:"max_namespaces,omitempty"`
	MaxInstancesPerUser *int    `json:"max_instances_per_user,omitempty"`
	IsDefault           *bool   `json:"is_default,omitempty"`
	UseInCluster        *bool   `json:"use_in_cluster,omitempty"`
	AllowPortForward    *bool   `json:"allow_port_forward,omitempty"`
	AllowExec           *bool   `json:"allow_exec,omitempty"`
	RegistryURL         *string `json:"registry_url,omitempty"`
	RegistryUsername    *string `json:"registry_username,omitempty"`
	RegistryPassword    *string `json:"registry_password,omitempty"`
	ImagePullSecretName *string `json:"image_pull_secret_name,omitempty"`
}

// ClusterHandler provides CRUD endpoints for cluster management.
type ClusterHandler struct {
	clusterRepo       models.ClusterRepository
	registry          *cluster.Registry
	instanceRepo      models.StackInstanceRepository
	quotaRepo         models.ResourceQuotaRepository
	quotaOverrideRepo models.InstanceQuotaOverrideRepository
	// quotaClients writes quotas to the stack namespaces (nil: no writes).
	quotaClients quotaClientGetter
}

// WithInstanceQuotaOverrides attaches the instance quota override repository.
// UpdateQuotas then rejects a cluster quota that conflicts with the quota
// override of an instance on the cluster. Returns h for chaining.
func (h *ClusterHandler) WithInstanceQuotaOverrides(repo models.InstanceQuotaOverrideRepository) *ClusterHandler {
	h.quotaOverrideRepo = repo
	return h
}

// maxQuotaConflictNames caps the instance names listed in a quota conflict error.
const maxQuotaConflictNames = 10

// quotaPropagationTimeout bounds the background quota write to the stack
// namespaces after a cluster quota save.
const quotaPropagationTimeout = 2 * time.Minute

// checkOverrideConflicts validates the new cluster quota merged with the
// quota override of every instance on the cluster (and, for the default
// cluster, of every instance without a cluster). It returns a non-empty,
// user-facing conflict message that lists up to maxQuotaConflictNames
// instance names and the first rule broken, or an error when a lookup fails.
func (h *ClusterHandler) checkOverrideConflicts(ctx context.Context, cl *models.Cluster, config *models.ResourceQuotaConfig) (string, error) {
	if h.quotaOverrideRepo == nil || h.instanceRepo == nil {
		return "", nil
	}
	instances, err := h.clusterInstances(ctx, cl)
	if err != nil {
		return "", err
	}
	if len(instances) == 0 {
		return "", nil
	}

	ids := make([]string, 0, len(instances))
	names := make(map[string]string, len(instances))
	for _, inst := range instances {
		ids = append(ids, inst.ID)
		names[inst.ID] = inst.Name
	}
	overrides, err := h.quotaOverrideRepo.ListByInstanceIDs(ctx, ids)
	if err != nil {
		return "", fmt.Errorf("list instance quota overrides: %w", err)
	}

	// Check in instance name order so the listed names and the first
	// conflict are deterministic.
	sort.SliceStable(overrides, func(i, j int) bool {
		return names[overrides[i].StackInstanceID] < names[overrides[j].StackInstanceID]
	})

	var conflicting []string
	var firstErr error
	var firstName string
	for i := range overrides {
		if vErr := models.ValidateEffectiveQuota(config, &overrides[i]); vErr != nil {
			name := names[overrides[i].StackInstanceID]
			conflicting = append(conflicting, name)
			if firstErr == nil {
				firstErr, firstName = vErr, name
			}
		}
	}
	if len(conflicting) == 0 {
		return "", nil
	}
	listed := conflicting
	more := ""
	if len(listed) > maxQuotaConflictNames {
		more = fmt.Sprintf(" (+%d more)", len(listed)-maxQuotaConflictNames)
		listed = listed[:maxQuotaConflictNames]
	}
	return fmt.Sprintf("the quota conflicts with the quota override of %d instance(s): %s%s; first conflict (%s): %s",
		len(conflicting), strings.Join(listed, ", "), more, firstName, firstErr.Error()), nil
}

// clusterInstances returns the instances on the cluster and, for the default
// cluster, the instances without a cluster.
func (h *ClusterHandler) clusterInstances(ctx context.Context, cl *models.Cluster) ([]models.StackInstance, error) {
	instances, err := h.instanceRepo.FindByCluster(ctx, cl.ID)
	if err != nil {
		return nil, fmt.Errorf("list cluster instances: %w", err)
	}
	if cl.IsDefault {
		unassigned, err := h.instanceRepo.FindByCluster(ctx, "")
		if err != nil {
			return nil, fmt.Errorf("list instances without cluster: %w", err)
		}
		instances = append(instances, unassigned...)
	}
	return instances, nil
}

// NewClusterHandler creates a new ClusterHandler with the given dependencies.
func NewClusterHandler(
	clusterRepo models.ClusterRepository,
	registry *cluster.Registry,
	instanceRepo models.StackInstanceRepository,
) *ClusterHandler {
	return &ClusterHandler{
		clusterRepo:  clusterRepo,
		registry:     registry,
		instanceRepo: instanceRepo,
	}
}

// NewClusterHandlerWithQuotas creates a ClusterHandler with resource quota support.
func NewClusterHandlerWithQuotas(
	clusterRepo models.ClusterRepository,
	registry *cluster.Registry,
	instanceRepo models.StackInstanceRepository,
	quotaRepo models.ResourceQuotaRepository,
) *ClusterHandler {
	return &ClusterHandler{
		clusterRepo:  clusterRepo,
		registry:     registry,
		instanceRepo: instanceRepo,
		quotaRepo:    quotaRepo,
		quotaClients: registryQuotaClients(registry),
	}
}

// ListClusters godoc
// @Summary      List all clusters
// @Description  Returns all registered clusters. Kubeconfig data is never included in responses. Admin/DevOps users receive full cluster details; other roles receive a summary (id, name, is_default, allow_port_forward, allow_exec, max_instances_per_user).
// @Tags         clusters
// @Produce      json
// @Success      200  {array}   models.Cluster         "Full details (admin/devops)"
// @Success      200  {array}   handlers.ClusterSummary "Summary (other roles)"
// @Failure      500  {object}  map[string]string
// @Router       /api/v1/clusters [get]
// @Security     BearerAuth
func (h *ClusterHandler) ListClusters(c *gin.Context) {
	clusters, err := h.clusterRepo.List(c.Request.Context())
	if err != nil {
		status, message := mapError(err, entityCluster)
		c.JSON(status, gin.H{"error": message})
		return
	}

	if !isPrivilegedRole(c) {
		summaries := make([]ClusterSummary, len(clusters))
		for i := range clusters {
			summaries[i] = newClusterSummary(&clusters[i])
		}
		c.JSON(http.StatusOK, summaries)
		return
	}

	c.JSON(http.StatusOK, clusters)
}

// CreateCluster godoc
// @Summary      Register a new cluster
// @Description  Registers a new Kubernetes cluster with the provided kubeconfig data.
// @Tags         clusters
// @Accept       json
// @Produce      json
// @Param        cluster  body  CreateClusterRequest  true  "Cluster registration payload"
// @Success      201  {object}  models.Cluster
// @Failure      400  {object}  map[string]string
// @Failure      409  {object}  map[string]string
// @Failure      500  {object}  map[string]string
// @Router       /api/v1/clusters [post]
// @Security     BearerAuth
func (h *ClusterHandler) CreateCluster(c *gin.Context) {
	var req CreateClusterRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": msgInvalidRequestFormat})
		return
	}

	cl := &models.Cluster{
		Name:                req.Name,
		Description:         req.Description,
		APIServerURL:        req.APIServerURL,
		KubeconfigData:      req.KubeconfigData,
		KubeconfigPath:      req.KubeconfigPath,
		Region:              req.Region,
		MaxNamespaces:       req.MaxNamespaces,
		MaxInstancesPerUser: req.MaxInstancesPerUser,
		IsDefault:           false,
		HealthStatus:        models.ClusterUnreachable,
		UseInCluster:        req.UseInCluster,
		AllowPortForward:    req.AllowPortForward,
		AllowExec:           req.AllowExec,
		RegistryURL:         req.RegistryURL,
		RegistryUsername:    req.RegistryUsername,
		RegistryPassword:    req.RegistryPassword,
		ImagePullSecretName: req.ImagePullSecretName,
	}

	if err := cl.Validate(); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	// Detached from the first write on: a client that leaves cannot skip the
	// default or the registry refresh (#656).
	wctx, cancel := detachedCtx(c)
	defer cancel()
	if err := h.clusterRepo.Create(wctx, cl); err != nil {
		status, message := mapError(err, entityCluster)
		c.JSON(status, gin.H{"error": message})
		return
	}

	if req.IsDefault {
		if err := h.clusterRepo.SetDefault(wctx, cl.ID); err != nil {
			slog.Error("Failed to set new cluster as default", logKeyClusterID, cl.ID, "error", err)
			// Return 201 with consistent schema; surface warning via header.
			cl.KubeconfigData = ""
			cl.KubeconfigPath = ""
			c.Header("Warning", `199 - "Cluster created but could not be set as default; it remains non-default"`)
			c.JSON(http.StatusCreated, cl)
			return
		}
		cl.IsDefault = true
		if h.registry != nil {
			h.registry.InvalidateDefault()
		}
	} else {
		// Auto-default: if no default cluster exists yet, make this one the default
		// so that instance creation (which resolves empty cluster_id to the default)
		// doesn't fail with a 400.
		_, err := h.clusterRepo.FindDefault(wctx)
		if err != nil && !errors.Is(err, dberrors.ErrNotFound) {
			slog.WarnContext(wctx, "Failed to check the default cluster; the new cluster stays non-default", logKeyClusterID, cl.ID, "error", err)
		}
		if err != nil && errors.Is(err, dberrors.ErrNotFound) {
			if setErr := h.clusterRepo.SetDefault(wctx, cl.ID); setErr != nil {
				slog.Error("Failed to auto-set first cluster as default", logKeyClusterID, cl.ID, "error", setErr)
			} else {
				cl.IsDefault = true
				if h.registry != nil {
					h.registry.InvalidateDefault()
				}
			}
		}
	}

	// Clear kubeconfig from the response (json:"-" already handles this,
	// but be explicit for defense in depth).
	cl.KubeconfigData = ""
	cl.KubeconfigPath = ""

	c.JSON(http.StatusCreated, cl)
}

// GetCluster godoc
// @Summary      Get cluster details
// @Description  Returns a single cluster by ID. Kubeconfig data is never included. Admin/DevOps users receive full cluster details; other roles receive a summary (id, name, is_default, allow_port_forward, allow_exec, max_instances_per_user).
// @Tags         clusters
// @Produce      json
// @Param        id  path  string  true  "Cluster ID"
// @Success      200  {object}  models.Cluster         "Full details (admin/devops)"
// @Success      200  {object}  handlers.ClusterSummary "Summary (other roles)"
// @Failure      404  {object}  map[string]string
// @Failure      500  {object}  map[string]string
// @Router       /api/v1/clusters/{id} [get]
// @Security     BearerAuth
func (h *ClusterHandler) GetCluster(c *gin.Context) {
	id := c.Param("id")

	cl, err := h.clusterRepo.FindByID(c.Request.Context(), id)
	if err != nil {
		status, message := mapError(err, entityCluster)
		c.JSON(status, gin.H{"error": message})
		return
	}

	if !isPrivilegedRole(c) {
		c.JSON(http.StatusOK, newClusterSummary(cl))
		return
	}

	c.JSON(http.StatusOK, cl)
}

// UpdateCluster godoc
// @Summary      Update a cluster
// @Description  Updates cluster metadata and/or kubeconfig. If kubeconfig is updated, the cached client is invalidated.
// @Tags         clusters
// @Accept       json
// @Produce      json
// @Param        id       path  string                true  "Cluster ID"
// @Param        cluster  body  UpdateClusterRequest  true  "Cluster update payload"
// @Success      200  {object}  models.Cluster
// @Failure      400  {object}  map[string]string
// @Failure      404  {object}  map[string]string
// @Failure      500  {object}  map[string]string
// @Router       /api/v1/clusters/{id} [put]
// @Security     BearerAuth
func (h *ClusterHandler) UpdateCluster(c *gin.Context) {
	id := c.Param("id")

	existing, err := h.clusterRepo.FindByID(c.Request.Context(), id)
	if err != nil {
		status, message := mapError(err, entityCluster)
		c.JSON(status, gin.H{"error": message})
		return
	}
	before := *existing

	var req UpdateClusterRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": msgInvalidRequestFormat})
		return
	}

	kubeconfigChanged := false
	if req.Name != nil {
		existing.Name = *req.Name
	}
	if req.Description != nil {
		existing.Description = *req.Description
	}
	if req.APIServerURL != nil {
		existing.APIServerURL = *req.APIServerURL
	}
	if req.KubeconfigData != nil {
		existing.KubeconfigData = *req.KubeconfigData
		existing.KubeconfigPath = "" // mutual exclusion
		kubeconfigChanged = true
	}
	if req.KubeconfigPath != nil {
		existing.KubeconfigPath = *req.KubeconfigPath
		existing.KubeconfigData = "" // mutual exclusion
		kubeconfigChanged = true
	}
	if req.Region != nil {
		existing.Region = *req.Region
	}
	if req.MaxNamespaces != nil {
		existing.MaxNamespaces = *req.MaxNamespaces
	}
	if req.MaxInstancesPerUser != nil {
		existing.MaxInstancesPerUser = *req.MaxInstancesPerUser
	}
	if req.UseInCluster != nil {
		existing.UseInCluster = *req.UseInCluster
		if *req.UseInCluster {
			existing.KubeconfigData = ""
			existing.KubeconfigPath = ""
			kubeconfigChanged = true
		}
	}
	if req.AllowPortForward != nil {
		existing.AllowPortForward = *req.AllowPortForward
	}
	if req.AllowExec != nil {
		existing.AllowExec = *req.AllowExec
	}
	if req.RegistryURL != nil {
		existing.RegistryURL = *req.RegistryURL
	}
	if req.RegistryUsername != nil {
		existing.RegistryUsername = *req.RegistryUsername
	}
	if req.RegistryPassword != nil {
		existing.RegistryPassword = *req.RegistryPassword
	}
	if req.ImagePullSecretName != nil {
		existing.ImagePullSecretName = *req.ImagePullSecretName
	}
	makeDefault := false
	if req.IsDefault != nil {
		if *req.IsDefault && !existing.IsDefault {
			makeDefault = true
		} else if !*req.IsDefault && existing.IsDefault {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Cannot unset default cluster via update; use SetDefault to change the default cluster"})
			return
		}
	}

	if existing.RegistryPasswordUnreadable && existing.RegistryPassword == "" && existing.RegistryURL != "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "The stored registry password cannot be read. Set registry_password again, or remove the registry (registry_url and registry_username empty)."})
		return
	}

	// Re-validate after applying updates (e.g. kubeconfig mutual exclusion),
	// before the first write.
	if err := existing.Validate(); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	// Detached from the first write on, so the registry refresh always runs (#656).
	wctx, cancel := detachedCtx(c)
	defer cancel()
	// Refuse credentials without a key before any write, so a failed request
	// does not change the default cluster.
	if checker, ok := h.clusterRepo.(models.ClusterCredentialChecker); ok {
		if err := checker.CheckCredentialsStorable(wctx, existing); err != nil {
			status, message := mapError(err, entityCluster)
			c.JSON(status, gin.H{"error": message})
			return
		}
	}
	if makeDefault {
		// Use SetDefault to atomically unset the old default and set the new one.
		if err := h.clusterRepo.SetDefault(wctx, id); err != nil {
			status, message := mapError(err, entityCluster)
			c.JSON(status, gin.H{"error": message})
			return
		}
		existing.IsDefault = true
		// The default changed even when the update below fails.
		if h.registry != nil {
			h.registry.InvalidateDefault()
		}
	}

	if err := h.clusterRepo.Update(wctx, existing); err != nil {
		status, message := mapError(err, entityCluster)
		c.JSON(status, gin.H{"error": message})
		return
	}
	changes := auditlog.Fields(before, *existing)
	// The credentials, not kubeconfigChanged: that flag also follows a
	// use_in_cluster request that changes no credential.
	if before.KubeconfigData != existing.KubeconfigData || before.KubeconfigPath != existing.KubeconfigPath {
		changes = append(changes, auditlog.Redacted("kubeconfig"))
	}
	if req.RegistryPassword != nil && *req.RegistryPassword != before.RegistryPassword {
		changes = append(changes, auditlog.Redacted("registry_password"))
	}
	middleware.SetAuditChanges(c, changes)

	// Invalidate cached clients as needed.
	if h.registry != nil {
		if kubeconfigChanged {
			h.registry.InvalidateClient(id)
		}
		if req.IsDefault != nil {
			h.registry.InvalidateDefault()
		}
	}

	// Clear kubeconfig from the response.
	existing.KubeconfigData = ""
	existing.KubeconfigPath = ""

	c.JSON(http.StatusOK, existing)
}

// DeleteCluster godoc
// @Summary      Delete a cluster
// @Description  Removes a cluster registration. Blocked (409) if any stack instances reference this cluster. For the default cluster, instances without a cluster ID block it too: they run on the default cluster.
// @Tags         clusters
// @Produce      json
// @Param        id  path  string  true  "Cluster ID"
// @Success      204
// @Failure      404  {object}  map[string]string
// @Failure      409  {object}  map[string]string
// @Failure      500  {object}  map[string]string
// @Router       /api/v1/clusters/{id} [delete]
// @Security     BearerAuth
func (h *ClusterHandler) DeleteCluster(c *gin.Context) {
	id := c.Param("id")

	cl, err := h.clusterRepo.FindByID(c.Request.Context(), id)
	if err != nil {
		status, message := mapError(err, entityCluster)
		c.JSON(status, gin.H{"error": message})
		return
	}

	// Instances without a cluster run on the default cluster, so they block
	// its delete too (#679).
	instances, err := h.clusterInstances(c.Request.Context(), cl)
	if err != nil {
		if respondCancelled(c, err) {
			return
		}
		slog.Error("Failed to check cluster instances", logKeyClusterID, id, "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgInternalServerError})
		return
	}
	if len(instances) > 0 {
		c.JSON(http.StatusConflict, gin.H{"error": "Cannot delete cluster: stack instances still reference this cluster"})
		return
	}

	// Detached: a client that leaves cannot skip the registry refresh (#656).
	wctx, cancel := detachedCtx(c)
	defer cancel()
	if err := h.clusterRepo.Delete(wctx, id); err != nil {
		status, message := mapError(err, entityCluster)
		c.JSON(status, gin.H{"error": message})
		return
	}

	// Invalidate cached client and default routing.
	if h.registry != nil {
		h.registry.InvalidateClient(id)
		h.registry.InvalidateDefault()
	}

	middleware.SetAuditEntityName(c, cl.Name)
	c.Status(http.StatusNoContent)
}

// TestClusterConnection godoc
// @Summary      Test cluster connectivity
// @Description  Tests connectivity to a cluster by attempting to reach the Kubernetes API server.
// @Tags         clusters
// @Produce      json
// @Param        id  path  string  true  "Cluster ID"
// @Success      200  {object}  map[string]string
// @Failure      404  {object}  map[string]string
// @Failure      502  {object}  map[string]string
// @Failure      503  {object}  map[string]string
// @Router       /api/v1/clusters/{id}/test [post]
// @Security     BearerAuth
func (h *ClusterHandler) TestClusterConnection(c *gin.Context) {
	id := c.Param("id")

	// Verify cluster exists.
	if _, err := h.clusterRepo.FindByID(c.Request.Context(), id); err != nil {
		status, message := mapError(err, entityCluster)
		c.JSON(status, gin.H{"error": message})
		return
	}

	if h.registry == nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": msgClusterRegistryUnavailable})
		return
	}

	k8sClient, err := h.registry.GetK8sClient(id)
	if err != nil {
		slog.Error("Failed to build k8s client for cluster", logKeyClusterID, id, "error", err)
		c.JSON(http.StatusBadGateway, gin.H{"error": msgFailedConnectCluster})
		return
	}

	// Attempt a lightweight API call to verify connectivity with a timeout
	// so that hung network calls don't block the request goroutine indefinitely.
	ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()

	var version *apimachineryversion.Info
	if restClient := k8sClient.Clientset().Discovery().RESTClient(); restClient != nil {
		result := restClient.Get().AbsPath("/version").Do(ctx)
		if err := result.Error(); err != nil {
			slog.Error("Cluster connectivity test failed", logKeyClusterID, id, "error", err)
			h.registry.InvalidateClient(id)
			c.JSON(http.StatusBadGateway, gin.H{"status": "error", "message": "Cluster is unreachable"})
			return
		}
		raw, _ := result.Raw()
		v := &apimachineryversion.Info{}
		if jsonErr := json.Unmarshal(raw, v); jsonErr == nil {
			version = v
		}
	} else {
		// Fallback for test fakes that don't implement RESTClient.
		v, err := k8sClient.Clientset().Discovery().ServerVersion()
		if err != nil {
			slog.Error("Cluster connectivity test failed", logKeyClusterID, id, "error", err)
			h.registry.InvalidateClient(id)
			c.JSON(http.StatusBadGateway, gin.H{"status": "error", "message": "Cluster is unreachable"})
			return
		}
		version = v
	}

	// Invalidate so next access rebuilds from (possibly updated) kubeconfig.
	h.registry.InvalidateClient(id)

	gitVersion := ""
	if version != nil {
		gitVersion = version.GitVersion
	}
	c.JSON(http.StatusOK, gin.H{"status": "success", "message": "Connection successful", "server_version": gitVersion})
}

// SetDefaultCluster godoc
// @Summary      Set a cluster as the default
// @Description  Sets the specified cluster as the default cluster for deployments.
// @Tags         clusters
// @Produce      json
// @Param        id  path  string  true  "Cluster ID"
// @Success      200  {object}  map[string]string
// @Failure      404  {object}  map[string]string
// @Failure      500  {object}  map[string]string
// @Router       /api/v1/clusters/{id}/default [post]
// @Security     BearerAuth
func (h *ClusterHandler) SetDefaultCluster(c *gin.Context) {
	id := c.Param("id")

	// Detached: a cancel during the commit must not skip the registry refresh (#656).
	wctx, cancel := detachedCtx(c)
	defer cancel()
	if err := h.clusterRepo.SetDefault(wctx, id); err != nil {
		status, message := mapError(err, entityCluster)
		c.JSON(status, gin.H{"error": message})
		return
	}

	if h.registry != nil {
		h.registry.InvalidateDefault()
	}

	c.JSON(http.StatusOK, gin.H{"message": "Default cluster updated"})
}

// GetClusterHealthSummary godoc
// @Summary      Get cluster health summary
// @Description  Returns node count, CPU/memory totals, and namespace count for a cluster. requested_cpu and requested_memory are the sums of the pod requests of scheduled, unfinished pods (not real use); omitted when the pod list fails.
// @Tags         clusters
// @Produce      json
// @Security     BearerAuth
// @Param        id  path  string  true  "Cluster ID"
// @Success      200  {object}  k8s.ClusterSummary
// @Failure      400  {object}  map[string]string
// @Failure      404  {object}  map[string]string
// @Failure      500  {object}  map[string]string
// @Router       /api/v1/clusters/{id}/health/summary [get]
func (h *ClusterHandler) GetClusterHealthSummary(c *gin.Context) {
	id := c.Param("id")
	if id == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": msgClusterIDRequired})
		return
	}

	if _, err := h.clusterRepo.FindByID(c.Request.Context(), id); err != nil {
		status, message := mapError(err, entityCluster)
		c.JSON(status, gin.H{"error": message})
		return
	}

	if h.registry == nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgClusterRegistryUnavailable})
		return
	}

	k8sClient, err := h.registry.GetK8sClient(id)
	if err != nil {
		slog.Error(msgFailedGetK8sClient, "error", err, logKeyClusterID, id)
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgFailedConnectCluster})
		return
	}

	summary, err := k8sClient.GetClusterSummary(c.Request.Context())
	if err != nil {
		slog.Error("Failed to get cluster summary", "error", err, logKeyClusterID, id)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to retrieve cluster health"})
		return
	}

	// Best-effort: the pod requests need a list of all pods, so only this
	// endpoint reads them (not the dashboard).
	if requests, reqErr := k8sClient.GetClusterRequests(c.Request.Context()); reqErr != nil {
		slog.Warn("Failed to sum cluster pod requests", "error", reqErr, logKeyClusterID, id)
	} else {
		summary.RequestedCPU = k8s.FormatCPUMillis(requests.CPUMillis)
		summary.RequestedMemory = k8s.FormatMemoryBytes(requests.MemoryBytes)
	}

	c.JSON(http.StatusOK, summary)
}

// GetClusterNodes godoc
// @Summary      Get cluster node statuses
// @Description  Returns per-node health, conditions, and capacity for a cluster.
// @Tags         clusters
// @Produce      json
// @Security     BearerAuth
// @Param        id  path  string  true  "Cluster ID"
// @Success      200  {array}   k8s.NodeStatus
// @Failure      400  {object}  map[string]string
// @Failure      404  {object}  map[string]string
// @Failure      500  {object}  map[string]string
// @Router       /api/v1/clusters/{id}/health/nodes [get]
func (h *ClusterHandler) GetClusterNodes(c *gin.Context) {
	id := c.Param("id")
	if id == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": msgClusterIDRequired})
		return
	}

	if _, err := h.clusterRepo.FindByID(c.Request.Context(), id); err != nil {
		status, message := mapError(err, entityCluster)
		c.JSON(status, gin.H{"error": message})
		return
	}

	if h.registry == nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgClusterRegistryUnavailable})
		return
	}

	k8sClient, err := h.registry.GetK8sClient(id)
	if err != nil {
		slog.Error(msgFailedGetK8sClient, "error", err, logKeyClusterID, id)
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgFailedConnectCluster})
		return
	}

	nodes, err := k8sClient.GetNodeStatuses(c.Request.Context())
	if err != nil {
		slog.Error("Failed to get node statuses", "error", err, logKeyClusterID, id)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to retrieve node statuses"})
		return
	}

	c.JSON(http.StatusOK, nodes)
}

// GetClusterNamespaces godoc
// @Summary      Get cluster namespaces
// @Description  Returns all stack-* namespaces in the cluster.
// @Tags         clusters
// @Produce      json
// @Security     BearerAuth
// @Param        id  path  string  true  "Cluster ID"
// @Success      200  {array}   k8s.NamespaceInfo
// @Failure      400  {object}  map[string]string
// @Failure      404  {object}  map[string]string
// @Failure      500  {object}  map[string]string
// @Router       /api/v1/clusters/{id}/namespaces [get]
func (h *ClusterHandler) GetClusterNamespaces(c *gin.Context) {
	id := c.Param("id")
	if id == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": msgClusterIDRequired})
		return
	}

	if _, err := h.clusterRepo.FindByID(c.Request.Context(), id); err != nil {
		status, message := mapError(err, entityCluster)
		c.JSON(status, gin.H{"error": message})
		return
	}

	if h.registry == nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgClusterRegistryUnavailable})
		return
	}

	k8sClient, err := h.registry.GetK8sClient(id)
	if err != nil {
		slog.Error(msgFailedGetK8sClient, "error", err, logKeyClusterID, id)
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgFailedConnectCluster})
		return
	}

	namespaces, err := k8sClient.ListStackNamespaces(c.Request.Context())
	if err != nil {
		slog.Error("Failed to list cluster namespaces", "error", err, logKeyClusterID, id)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to retrieve namespaces"})
		return
	}

	c.JSON(http.StatusOK, namespaces)
}

// UpdateQuotaRequest is the input payload for creating or updating resource quotas.
type UpdateQuotaRequest struct {
	CPURequest    string `json:"cpu_request"`
	CPULimit      string `json:"cpu_limit"`
	MemoryRequest string `json:"memory_request"`
	MemoryLimit   string `json:"memory_limit"`
	StorageLimit  string `json:"storage_limit"`
	PodLimit      int    `json:"pod_limit"`
	// Per-container LimitRange values and the namespace ephemeral-storage total.
	ContainerCPURequest              string `json:"container_cpu_request" example:"100m"`
	ContainerCPULimit                string `json:"container_cpu_limit" example:"500m"`
	ContainerCPUMax                  string `json:"container_cpu_max" example:"2"`
	ContainerMemoryRequest           string `json:"container_memory_request" example:"128Mi"`
	ContainerMemoryLimit             string `json:"container_memory_limit" example:"512Mi"`
	ContainerMemoryMax               string `json:"container_memory_max" example:"4Gi"`
	EphemeralStorageLimit            string `json:"ephemeral_storage_limit" example:"20Gi"`
	ContainerEphemeralStorageRequest string `json:"container_ephemeral_storage_request" example:"128Mi"`
	ContainerEphemeralStorageLimit   string `json:"container_ephemeral_storage_limit" example:"1Gi"`
}

// GetQuotas godoc
// @Summary      Get resource quota config for a cluster
// @Description  Returns the resource quota configuration for a cluster, or 404 if not set.
// @Tags         clusters
// @Produce      json
// @Param        id  path  string  true  "Cluster ID"
// @Success      200  {object}  models.ResourceQuotaConfig
// @Failure      404  {object}  map[string]string
// @Failure      500  {object}  map[string]string
// @Router       /api/v1/clusters/{id}/quotas [get]
// @Security     BearerAuth
func (h *ClusterHandler) GetQuotas(c *gin.Context) {
	id := c.Param("id")

	// Verify cluster exists.
	if _, err := h.clusterRepo.FindByID(c.Request.Context(), id); err != nil {
		status, message := mapError(err, entityCluster)
		c.JSON(status, gin.H{"error": message})
		return
	}

	if h.quotaRepo == nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgQuotaMgmtUnavailable})
		return
	}

	quota, err := h.quotaRepo.GetByClusterID(c.Request.Context(), id)
	if err != nil {
		status, message := mapError(err, entityResourceQuotaConfig)
		c.JSON(status, gin.H{"error": message})
		return
	}

	c.JSON(http.StatusOK, quota)
}

// UpdateQuotas godoc
// @Summary      Create or update resource quota config for a cluster
// @Description  Creates or updates the resource quota configuration for a cluster. Admin only. Each non-empty quantity must be a valid Kubernetes quantity (for example 500m, 2, 512Mi, 10Gi) and not negative; cpu_request must not exceed cpu_limit and memory_request must not exceed memory_limit; pod_limit must not be negative. The container_* fields set the LimitRange of each stack namespace (defaultRequest, default, max per container); per container, request <= limit <= max, and a container default must not exceed the namespace value of the same resource. ephemeral_storage_limit sets requests.ephemeral-storage and limits.ephemeral-storage of the namespace ResourceQuota. Without container defaults, the LimitRange uses fallback defaults (CPU 100m request / 500m limit, memory 128Mi / 512Mi, ephemeral storage 128Mi / 1Gi), capped at the namespace value and the container max; never the namespace total. Values are trimmed. Invalid input returns 400 with the field name. The quota is also checked merged with the quota override of every instance on the cluster (for the default cluster also instances without a cluster); a conflict returns 400 listing up to 10 instance names and the first rule broken. After the save, the backend applies the quota to every stack namespace on the cluster in the background: the namespace of an instance with a quota override gets the effective quota (the cluster quota merged with the override); other stack namespaces get the cluster quota. A namespace whose merged quota is not valid is skipped.
// @Tags         clusters
// @Accept       json
// @Produce      json
// @Param        id     path  string              true  "Cluster ID"
// @Param        quota  body  UpdateQuotaRequest   true  "Quota configuration"
// @Success      200  {object}  models.ResourceQuotaConfig
// @Failure      400  {object}  map[string]string
// @Failure      401  {object}  map[string]string
// @Failure      403  {object}  map[string]string
// @Failure      404  {object}  map[string]string
// @Failure      500  {object}  map[string]string
// @Router       /api/v1/clusters/{id}/quotas [put]
// @Security     BearerAuth
func (h *ClusterHandler) UpdateQuotas(c *gin.Context) {
	id := c.Param("id")

	// Verify cluster exists.
	cl, err := h.clusterRepo.FindByID(c.Request.Context(), id)
	if err != nil {
		status, message := mapError(err, entityCluster)
		c.JSON(status, gin.H{"error": message})
		return
	}

	if h.quotaRepo == nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgQuotaMgmtUnavailable})
		return
	}

	var req UpdateQuotaRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": msgInvalidRequestFormat})
		return
	}

	// Trim the quantities: Kubernetes rejects " 1Gi" at deploy time.
	config := &models.ResourceQuotaConfig{
		ClusterID:     id,
		CPURequest:    strings.TrimSpace(req.CPURequest),
		CPULimit:      strings.TrimSpace(req.CPULimit),
		MemoryRequest: strings.TrimSpace(req.MemoryRequest),
		MemoryLimit:   strings.TrimSpace(req.MemoryLimit),
		StorageLimit:  strings.TrimSpace(req.StorageLimit),
		PodLimit:      req.PodLimit,

		ContainerCPURequest:              strings.TrimSpace(req.ContainerCPURequest),
		ContainerCPULimit:                strings.TrimSpace(req.ContainerCPULimit),
		ContainerCPUMax:                  strings.TrimSpace(req.ContainerCPUMax),
		ContainerMemoryRequest:           strings.TrimSpace(req.ContainerMemoryRequest),
		ContainerMemoryLimit:             strings.TrimSpace(req.ContainerMemoryLimit),
		ContainerMemoryMax:               strings.TrimSpace(req.ContainerMemoryMax),
		EphemeralStorageLimit:            strings.TrimSpace(req.EphemeralStorageLimit),
		ContainerEphemeralStorageRequest: strings.TrimSpace(req.ContainerEphemeralStorageRequest),
		ContainerEphemeralStorageLimit:   strings.TrimSpace(req.ContainerEphemeralStorageLimit),
	}

	if err := config.Validate(); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	// Reject a quota that breaks an existing instance quota override.
	conflict, err := h.checkOverrideConflicts(c.Request.Context(), cl, config)
	if err != nil {
		if respondCancelled(c, err) {
			return
		}
		slog.Error("Failed to check instance quota overrides", logKeyClusterID, id, "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgInternalServerError})
		return
	}
	if conflict != "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": conflict})
		return
	}

	// Detached from the write on: a client that leaves cannot skip the
	// namespace quota writes (#656).
	wctx, cancel := detachedCtx(c)
	defer cancel()
	if err := h.quotaRepo.Upsert(wctx, config); err != nil {
		status, message := mapError(err, entityResourceQuotaConfig)
		c.JSON(status, gin.H{"error": message})
		return
	}

	// Propagate quotas to all existing stack namespaces in this cluster. It
	// reads the stored quota itself, so a failed read-back below does not skip it.
	if h.quotaClients != nil {
		// Detached before the goroutine: it keeps the request ID and trace,
		// never the request context, and ends after quotaPropagationTimeout.
		pctx, pcancel := ctxutil.Detach(c.Request.Context(), quotaPropagationTimeout)
		go func() {
			defer pcancel()
			h.propagateQuotasToNamespaces(pctx, cl)
		}()
	}

	// Re-read the saved config so timestamps and ID are populated.
	saved, err := h.quotaRepo.GetByClusterID(wctx, id)
	if err != nil {
		slog.Error("Failed to read back saved quota config", logKeyClusterID, id, "error", err)
		c.JSON(http.StatusOK, config)
		return
	}

	c.JSON(http.StatusOK, saved)
}

// propagateQuotasToNamespaces applies the stored cluster quota to all
// existing stack namespaces in the cluster. The namespace of an instance gets
// its effective quota (the cluster quota merged with the instance quota
// override); other stack namespaces get the cluster quota. A namespace whose
// merged quota is not valid is skipped. Each write reads the stored quotas
// again (writeNamespaceQuota), so a quota override change during the loop is
// not undone. Runs in a background goroutine so the API response is not
// delayed. Errors are logged but do not affect the response.
//
// ctx is a detached context with a deadline (the caller uses ctxutil.Detach
// with quotaPropagationTimeout): it runs after the response, so never the
// request context.
func (h *ClusterHandler) propagateQuotasToNamespaces(ctx context.Context, cl *models.Cluster) {
	clusterID := cl.ID

	k8sClient, err := h.quotaClients(clusterID)
	if err != nil {
		slog.Error("Failed to get K8s client for quota propagation", logKeyClusterID, clusterID, "error", err)
		return
	}

	// Without the instance list a namespace of an instance with an
	// override would get the plain cluster quota.
	instanceIDs, err := h.instanceNamespaces(ctx, cl)
	if err != nil {
		slog.Error("Failed to list instances for quota propagation", logKeyClusterID, clusterID, "error", err)
		return
	}

	namespaces, err := k8sClient.ListStackNamespaces(ctx)
	if err != nil {
		slog.Error("Failed to list namespaces for quota propagation", logKeyClusterID, clusterID, "error", err)
		return
	}

	src := quotaSources{clusterQuotas: h.quotaRepo, overrides: h.quotaOverrideRepo}
	for _, ns := range namespaces {
		if ns.Phase == string(corev1.NamespaceTerminating) {
			continue
		}
		instanceID := instanceIDs[ns.Name]
		wrote, err := writeNamespaceQuota(ctx, k8sClient, src, clusterID, instanceID, ns.Name)
		if err != nil {
			slog.Warn("Failed to apply resource quota to namespace", "namespace", ns.Name, logKeyClusterID, clusterID, "instance_id", instanceID, "error", err)
			continue
		}
		if wrote {
			slog.Info("Applied resource quota to namespace", "namespace", ns.Name, logKeyClusterID, clusterID, "instance_id", instanceID)
		}
	}
}

// instanceNamespaces maps the namespace of each instance on the cluster to
// the instance ID. It is empty without an instance repository.
func (h *ClusterHandler) instanceNamespaces(ctx context.Context, cl *models.Cluster) (map[string]string, error) {
	result := map[string]string{}
	if h.instanceRepo == nil {
		return result, nil
	}
	instances, err := h.clusterInstances(ctx, cl)
	if err != nil {
		return nil, err
	}
	for _, inst := range instances {
		if inst.Namespace != "" {
			result[inst.Namespace] = inst.ID
		}
	}
	return result, nil
}

// DeleteQuotas godoc
// @Summary      Delete resource quota config for a cluster
// @Description  Removes the resource quota configuration for a cluster. Admin only.
// @Tags         clusters
// @Produce      json
// @Param        id  path  string  true  "Cluster ID"
// @Success      204
// @Failure      404  {object}  map[string]string
// @Failure      500  {object}  map[string]string
// @Router       /api/v1/clusters/{id}/quotas [delete]
// @Security     BearerAuth
func (h *ClusterHandler) DeleteQuotas(c *gin.Context) {
	id := c.Param("id")

	// Verify cluster exists.
	if _, err := h.clusterRepo.FindByID(c.Request.Context(), id); err != nil {
		status, message := mapError(err, entityCluster)
		c.JSON(status, gin.H{"error": message})
		return
	}

	if h.quotaRepo == nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgQuotaMgmtUnavailable})
		return
	}

	wctx, cancel := detachedCtx(c)
	defer cancel()
	if err := h.quotaRepo.Delete(wctx, id); err != nil {
		status, message := mapError(err, entityResourceQuotaConfig)
		c.JSON(status, gin.H{"error": message})
		return
	}

	c.Status(http.StatusNoContent)
}

// NamespaceResourceUsage represents resource usage for a single namespace.
type NamespaceResourceUsage struct {
	Namespace   string `json:"namespace"`
	CPUUsed     string `json:"cpu_used"`
	CPULimit    string `json:"cpu_limit"`
	MemoryUsed  string `json:"memory_used"`
	MemoryLimit string `json:"memory_limit"`
	PodCount    int    `json:"pod_count"`
	PodLimit    int    `json:"pod_limit"`
}

// ClusterUtilization represents aggregated resource utilization for a cluster.
type ClusterUtilization struct {
	ClusterID  string                   `json:"cluster_id"`
	Namespaces []NamespaceResourceUsage `json:"namespaces"`
}

// GetUtilization godoc
// @Summary      Get cluster-wide resource utilization
// @Description  Returns per-namespace resource usage for all stack namespaces in the cluster.
// @Tags         clusters
// @Produce      json
// @Param        id  path  string  true  "Cluster ID"
// @Success      200  {object}  ClusterUtilization
// @Failure      404  {object}  map[string]string
// @Failure      500  {object}  map[string]string
// @Router       /api/v1/clusters/{id}/utilization [get]
// @Security     BearerAuth
func (h *ClusterHandler) GetUtilization(c *gin.Context) {
	id := c.Param("id")

	// Verify cluster exists.
	if _, err := h.clusterRepo.FindByID(c.Request.Context(), id); err != nil {
		status, message := mapError(err, entityCluster)
		c.JSON(status, gin.H{"error": message})
		return
	}

	if h.registry == nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgClusterRegistryUnavailable})
		return
	}

	k8sClient, err := h.registry.GetK8sClient(id)
	if err != nil {
		slog.Error("Failed to get K8s client for utilization", "error", err, logKeyClusterID, id)
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgFailedConnectCluster})
		return
	}

	ctx := c.Request.Context()
	namespaces, err := k8sClient.ListStackNamespaces(ctx)
	if err != nil {
		slog.Error("Failed to list namespaces for utilization", "error", err, logKeyClusterID, id)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to retrieve namespaces"})
		return
	}

	var usages []NamespaceResourceUsage
	var mu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, 10) // bound concurrency to 10
	usages = make([]NamespaceResourceUsage, len(namespaces))

	for i, ns := range namespaces {
		wg.Add(1)
		go func(idx int, nsName string) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()

			usage, err := k8sClient.GetNamespaceResourceUsage(ctx, nsName)
			if err != nil {
				slog.Warn("Failed to get resource usage for namespace", "namespace", nsName, "error", err)
				mu.Lock()
				usages[idx] = NamespaceResourceUsage{Namespace: nsName}
				mu.Unlock()
				return
			}
			mu.Lock()
			usages[idx] = NamespaceResourceUsage{
				Namespace:   nsName,
				CPUUsed:     usage.CPUUsed,
				CPULimit:    usage.CPULimit,
				MemoryUsed:  usage.MemoryUsed,
				MemoryLimit: usage.MemoryLimit,
				PodCount:    usage.PodCount,
				PodLimit:    usage.PodLimit,
			}
			mu.Unlock()
		}(i, ns.Name)
	}
	wg.Wait()

	c.JSON(http.StatusOK, ClusterUtilization{
		ClusterID:  id,
		Namespaces: usages,
	})
}
