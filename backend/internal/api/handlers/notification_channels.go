package handlers

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"backend/internal/models"
	"backend/internal/notifier"
	notifChannel "backend/internal/notifier/channel"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

// Notification channel handler constants.
const (
	entityNotificationChannel = "Notification channel"
	msgChannelIDRequired      = "Channel ID is required"
	msgWebhookURLNotHTTPS     = "Webhook URL must start with https://"
	msgWebhookURLInvalid      = "Webhook URL is not a valid URL"
	msgWebhookURLTooLong      = "Webhook URL must be at most 2048 characters"
)

// channelWriteError answers a failed create or update. A secret that the
// repository refuses (no KUBECONFIG_ENCRYPTION_KEY) gives 400 with the fixed
// message; the other errors go through mapError.
func channelWriteError(c *gin.Context, err error) {
	if errors.Is(err, models.ErrChannelSecretNoKey) {
		c.JSON(http.StatusBadRequest, gin.H{"error": models.ErrChannelSecretNoKey.Error()})
		return
	}
	status, msg := mapError(err, entityNotificationChannel)
	c.JSON(status, gin.H{"error": msg})
}

// webhookURLError checks the webhook URL of a notification channel.
// It returns an empty string for a valid URL. Otherwise it returns the error
// message for the response. The message never contains the URL, because the
// URL can hold a token. The dispatcher parses the URL with the same parser,
// so a URL that passes this check always gives a request.
func webhookURLError(raw string) string {
	if utf8.RuneCountInString(raw) > models.MaxWebhookURLLength {
		return msgWebhookURLTooLong
	}
	if !strings.HasPrefix(raw, "https://") {
		return msgWebhookURLNotHTTPS
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" {
		return msgWebhookURLInvalid
	}
	return ""
}

// NotificationChannelHandler handles CRUD operations for notification channels.
type NotificationChannelHandler struct {
	repo models.NotificationChannelRepository
	// Optional lookups for the filter warnings (unknown IDs).
	userRepo       models.UserRepository
	definitionRepo models.StackDefinitionRepository
	clusterRepo    models.ClusterRepository
	teamRepo       models.TeamRepository
}

// NewNotificationChannelHandler creates a new NotificationChannelHandler.
func NewNotificationChannelHandler(repo models.NotificationChannelRepository) *NotificationChannelHandler {
	return &NotificationChannelHandler{repo: repo}
}

// WithFilterLookups attaches the repositories that create and update use to
// check the IDs of the channel filters. An unknown ID gives a warning in the
// response, not an error. A nil repository skips its check. Returns h for
// chaining.
func (h *NotificationChannelHandler) WithFilterLookups(users models.UserRepository, definitions models.StackDefinitionRepository, clusters models.ClusterRepository, teams models.TeamRepository) *NotificationChannelHandler {
	h.userRepo = users
	h.definitionRepo = definitions
	h.clusterRepo = clusters
	h.teamRepo = teams
	return h
}

type createChannelRequest struct {
	Name       string `json:"name" binding:"required"`
	WebhookURL string `json:"webhook_url" binding:"required"`
	Secret     string `json:"secret,omitempty"`
	Enabled    *bool  `json:"enabled"`
	// Format is the body format: "generic" (the event JSON, default) or
	// "teams" (a Microsoft Teams Adaptive Card envelope).
	Format string `json:"format,omitempty" enums:"generic,teams" example:"generic"`
	// Filters limits the channel to some stack instances. Omit it or send
	// empty lists for all instances.
	Filters *models.NotificationChannelFilters `json:"filters,omitempty"`
}

type updateChannelRequest struct {
	Name       string  `json:"name,omitempty"`
	WebhookURL string  `json:"webhook_url,omitempty"`
	Secret     *string `json:"secret,omitempty"`
	Enabled    *bool   `json:"enabled,omitempty"`
	// Format replaces the body format ("generic" or "teams"). Omit it to
	// keep the format.
	Format *string `json:"format,omitempty" enums:"generic,teams"`
	// Filters replaces the filters of the channel. Omit it to keep them;
	// send {} to remove all filters.
	Filters *models.NotificationChannelFilters `json:"filters,omitempty"`
}

// notificationChannelResponse is the create and update response.
type notificationChannelResponse struct {
	models.NotificationChannel
	// Warnings lists filter IDs that point to no existing user, stack
	// definition, cluster or team. The channel is saved with them.
	Warnings []string `json:"warnings,omitempty"`
}

// filterWarnings returns a warning for each filter ID that points to no
// existing user, definition, cluster or team. Each kind takes one batch
// lookup. A lookup error is logged and skips that check.
func (h *NotificationChannelHandler) filterWarnings(ctx context.Context, f models.NotificationChannelFilters) []string {
	var warnings []string
	if h.userRepo != nil && len(f.OwnerIDs) > 0 {
		if users, err := h.userRepo.FindByIDs(ctx, f.OwnerIDs); errors.Is(err, context.Canceled) {
			slog.DebugContext(ctx, "Channel filter owner check cancelled", "error", err)
		} else if err != nil {
			slog.Error("Failed to check channel filter owners", "error", err)
		} else {
			for _, id := range f.OwnerIDs {
				if _, ok := users[id]; !ok {
					warnings = append(warnings, fmt.Sprintf("owner_ids: user %s does not exist", id))
				}
			}
		}
	}
	if h.definitionRepo != nil && len(f.DefinitionIDs) > 0 {
		if names, err := h.definitionRepo.NamesByIDs(ctx, f.DefinitionIDs); errors.Is(err, context.Canceled) {
			slog.DebugContext(ctx, "Channel filter definition check cancelled", "error", err)
		} else if err != nil {
			slog.Error("Failed to check channel filter definitions", "error", err)
		} else {
			for _, id := range f.DefinitionIDs {
				if _, ok := names[id]; !ok {
					warnings = append(warnings, fmt.Sprintf("definition_ids: stack definition %s does not exist", id))
				}
			}
		}
	}
	if h.clusterRepo != nil && len(f.ClusterIDs) > 0 {
		if names, err := h.clusterRepo.NamesByIDs(ctx, f.ClusterIDs); errors.Is(err, context.Canceled) {
			slog.DebugContext(ctx, "Channel filter cluster check cancelled", "error", err)
		} else if err != nil {
			slog.Error("Failed to check channel filter clusters", "error", err)
		} else {
			for _, id := range f.ClusterIDs {
				if _, ok := names[id]; !ok {
					warnings = append(warnings, fmt.Sprintf("cluster_ids: cluster %s does not exist", id))
				}
			}
		}
	}
	if h.teamRepo != nil && len(f.TeamIDs) > 0 {
		if names, err := h.teamRepo.NamesByIDs(ctx, f.TeamIDs); errors.Is(err, context.Canceled) {
			slog.DebugContext(ctx, "Channel filter team check cancelled", "error", err)
		} else if err != nil {
			slog.Error("Failed to check channel filter teams", "error", err)
		} else {
			for _, id := range f.TeamIDs {
				if _, ok := names[id]; !ok {
					warnings = append(warnings, fmt.Sprintf("team_ids: team %s does not exist", id))
				}
			}
		}
	}
	return warnings
}

type updateSubscriptionsRequest struct {
	EventTypes []string `json:"event_types"`
}

// notificationChannelWithCount is the list response DTO.
type notificationChannelWithCount struct {
	models.NotificationChannel
	SubscriptionCount      int        `json:"subscription_count"`
	LastDeliveryStatus     *string    `json:"last_delivery_status"`
	LastDeliveryStatusCode *int       `json:"last_delivery_status_code"`
	LastDeliveryAt         *time.Time `json:"last_delivery_at"`
	// LastDeliveryUnknown is true when the lookup failed, so null does not mean "never".
	LastDeliveryUnknown bool `json:"last_delivery_unknown,omitempty"`
}

// ListChannels godoc
// @Summary     List all notification channels
// @Description Returns all notification channels with subscription counts and the newest delivery (status, status code, time; null when the channel has no deliveries). last_delivery_unknown is true when the delivery lookup failed.
// @Tags        notification-channels
// @Produce     json
// @Success     200 {array}  notificationChannelWithCount
// @Failure     500 {object} map[string]string
// @Router      /api/v1/admin/notification-channels [get]
// @Security    BearerAuth
func (h *NotificationChannelHandler) ListChannels(c *gin.Context) {
	channels, err := h.repo.ListChannels(c.Request.Context())
	if err != nil {
		slog.Error("Failed to list notification channels", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgInternalServerError})
		return
	}

	counts, err := h.repo.CountSubscriptionsByChannel(c.Request.Context())
	if err != nil {
		slog.Error("Failed to count subscriptions", "error", err)
		counts = make(map[string]int)
	}

	latest, latestErr := h.repo.LatestDeliveryByChannel(c.Request.Context())
	if latestErr != nil {
		slog.Error("Failed to load latest deliveries", "error", latestErr)
	}

	result := make([]notificationChannelWithCount, len(channels))
	for i, ch := range channels {
		result[i].NotificationChannel = ch
		result[i].SubscriptionCount = counts[ch.ID]
		result[i].LastDeliveryUnknown = latestErr != nil
		if log, ok := latest[ch.ID]; ok {
			result[i].LastDeliveryStatus = &log.Status
			result[i].LastDeliveryStatusCode = &log.StatusCode
			result[i].LastDeliveryAt = &log.CreatedAt
		}
	}
	c.JSON(http.StatusOK, result)
}

// CreateChannel godoc
// @Summary     Create a notification channel
// @Description Creates a new notification channel. A secret needs KUBECONFIG_ENCRYPTION_KEY: without the key a non-empty secret gives 400. With the key the secret and the webhook URL are encrypted at rest; without the key the URL is stored in plaintext. The webhook URL is at most 2048 characters. format sets the body of the webhook request: "generic" (default, the event JSON) or "teams" (a Microsoft Teams Adaptive Card envelope for a Teams workflow made from the template "Post to a channel when a webhook request is received"). An unknown format gives 400. Optional filters limit the channel to some stack instances: instance_name_patterns (globs, path.Match syntax, case-insensitive), owner_ids, definition_ids and cluster_ids. Each set filter must match (AND); one value of a filter is enough (OR); empty filters match all instances. Events without an instance go only to channels without filters; a cleanup policy run goes to a channel when at least one affected instance matches. An invalid pattern gives 400. An ID that does not exist gives a warning in the response; the channel is saved.
// @Tags        notification-channels
// @Accept      json
// @Produce     json
// @Param       channel body     createChannelRequest true "Channel"
// @Success     201     {object} notificationChannelResponse
// @Failure     400     {object} map[string]string
// @Failure     401     {object} map[string]string
// @Failure     403     {object} map[string]string
// @Failure     409     {object} map[string]string
// @Failure     500     {object} map[string]string
// @Router      /api/v1/admin/notification-channels [post]
// @Security    BearerAuth
func (h *NotificationChannelHandler) CreateChannel(c *gin.Context) {
	var req createChannelRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": msgInvalidRequestFormat})
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	req.WebhookURL = strings.TrimSpace(req.WebhookURL)
	if req.Name == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Channel name is required"})
		return
	}
	if msg := webhookURLError(req.WebhookURL); msg != "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": msg})
		return
	}
	var filters models.NotificationChannelFilters
	if req.Filters != nil {
		filters = *req.Filters
		if err := filters.Normalize(); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid filters: " + err.Error()})
			return
		}
	}
	format, err := models.NormalizeNotificationChannelFormat(req.Format)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid format: " + err.Error()})
		return
	}

	now := time.Now().UTC()
	channel := models.NotificationChannel{
		ID:         uuid.New().String(),
		Name:       req.Name,
		WebhookURL: req.WebhookURL,
		Secret:     req.Secret,
		Format:     format,
		Filters:    filters,
		Enabled:    true,
		CreatedAt:  now,
		UpdatedAt:  now,
	}
	if req.Enabled != nil {
		channel.Enabled = *req.Enabled
	}

	if err := h.repo.CreateChannel(c.Request.Context(), &channel); err != nil {
		channelWriteError(c, err)
		return
	}

	c.JSON(http.StatusCreated, notificationChannelResponse{
		NotificationChannel: channel,
		Warnings:            h.filterWarnings(c.Request.Context(), channel.Filters),
	})
}

// GetChannel godoc
// @Summary     Get a notification channel
// @Description Returns a notification channel by ID, with its filters
// @Tags        notification-channels
// @Produce     json
// @Param       id path string true "Channel ID"
// @Success     200 {object} models.NotificationChannel
// @Failure     400 {object} map[string]string
// @Failure     404 {object} map[string]string
// @Failure     500 {object} map[string]string
// @Router      /api/v1/admin/notification-channels/{id} [get]
// @Security    BearerAuth
func (h *NotificationChannelHandler) GetChannel(c *gin.Context) {
	id := c.Param("id")
	if id == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": msgChannelIDRequired})
		return
	}

	channel, err := h.repo.GetChannel(c.Request.Context(), id)
	if err != nil {
		status, msg := mapError(err, entityNotificationChannel)
		c.JSON(status, gin.H{"error": msg})
		return
	}

	c.JSON(http.StatusOK, channel)
}

// UpdateChannel godoc
// @Summary     Update a notification channel
// @Description Updates an existing notification channel. Only the fields in the body change. A new non-empty secret needs KUBECONFIG_ENCRYPTION_KEY (400 without it); "secret": "" removes the secret. A secret_unreadable or webhook_url_unreadable channel (stored value that cannot be decrypted) sends nothing until a PUT sets the value again. format ("generic" or "teams") replaces the body format; omit it to keep the format; an unknown format gives 400. filters replaces the channel filters (omit it to keep them, send {} to remove them); the rules are the same as for create. An ID that does not exist gives a warning in the response.
// @Tags        notification-channels
// @Accept      json
// @Produce     json
// @Param       id      path     string               true "Channel ID"
// @Param       channel body     updateChannelRequest  true "Channel updates"
// @Success     200     {object} notificationChannelResponse
// @Failure     400     {object} map[string]string
// @Failure     401     {object} map[string]string
// @Failure     403     {object} map[string]string
// @Failure     404     {object} map[string]string
// @Failure     409     {object} map[string]string
// @Failure     500     {object} map[string]string
// @Router      /api/v1/admin/notification-channels/{id} [put]
// @Security    BearerAuth
func (h *NotificationChannelHandler) UpdateChannel(c *gin.Context) {
	id := c.Param("id")
	if id == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": msgChannelIDRequired})
		return
	}

	existing, err := h.repo.GetChannel(c.Request.Context(), id)
	if err != nil {
		status, msg := mapError(err, entityNotificationChannel)
		c.JSON(status, gin.H{"error": msg})
		return
	}

	var req updateChannelRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": msgInvalidRequestFormat})
		return
	}

	req.Name = strings.TrimSpace(req.Name)
	req.WebhookURL = strings.TrimSpace(req.WebhookURL)
	if req.Name != "" {
		existing.Name = req.Name
	}
	if req.WebhookURL != "" {
		if msg := webhookURLError(req.WebhookURL); msg != "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": msg})
			return
		}
		existing.WebhookURL = req.WebhookURL
	}
	secretChanged := false
	if req.Secret != nil {
		existing.Secret = *req.Secret
		secretChanged = true
	}
	if req.Enabled != nil {
		existing.Enabled = *req.Enabled
	}
	if req.Filters != nil {
		filters := *req.Filters
		if err := filters.Normalize(); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid filters: " + err.Error()})
			return
		}
		existing.Filters = filters
	}
	if req.Format != nil {
		format, err := models.NormalizeNotificationChannelFormat(*req.Format)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid format: " + err.Error()})
			return
		}
		existing.Format = format
	}

	if err := h.repo.UpdateChannel(c.Request.Context(), existing, secretChanged); err != nil {
		channelWriteError(c, err)
		return
	}

	c.JSON(http.StatusOK, notificationChannelResponse{
		NotificationChannel: *existing,
		Warnings:            h.filterWarnings(c.Request.Context(), existing.Filters),
	})
}

// DeleteChannel godoc
// @Summary     Delete a notification channel
// @Description Deletes a notification channel and its subscriptions
// @Tags        notification-channels
// @Param       id path string true "Channel ID"
// @Success     204
// @Failure     404 {object} map[string]string
// @Failure     500 {object} map[string]string
// @Router      /api/v1/admin/notification-channels/{id} [delete]
// @Security    BearerAuth
func (h *NotificationChannelHandler) DeleteChannel(c *gin.Context) {
	id := c.Param("id")
	if id == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": msgChannelIDRequired})
		return
	}

	if err := h.repo.DeleteChannel(c.Request.Context(), id); err != nil {
		status, msg := mapError(err, entityNotificationChannel)
		c.JSON(status, gin.H{"error": msg})
		return
	}

	c.Status(http.StatusNoContent)
}

// GetSubscriptions godoc
// @Summary     Get channel subscriptions
// @Description Returns event type subscriptions for a channel
// @Tags        notification-channels
// @Produce     json
// @Param       id path string true "Channel ID"
// @Success     200 {object} map[string]interface{}
// @Failure     400 {object} map[string]string
// @Failure     500 {object} map[string]string
// @Router      /api/v1/admin/notification-channels/{id}/subscriptions [get]
// @Security    BearerAuth
func (h *NotificationChannelHandler) GetSubscriptions(c *gin.Context) {
	id := c.Param("id")
	if id == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": msgChannelIDRequired})
		return
	}

	if _, err := h.repo.GetChannel(c.Request.Context(), id); err != nil {
		status, msg := mapError(err, entityNotificationChannel)
		c.JSON(status, gin.H{"error": msg})
		return
	}

	subs, err := h.repo.GetSubscriptions(c.Request.Context(), id)
	if err != nil {
		slog.Error("Failed to get subscriptions", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgInternalServerError})
		return
	}

	eventTypes := make([]string, len(subs))
	for i, s := range subs {
		eventTypes[i] = s.EventType
	}

	c.JSON(http.StatusOK, gin.H{"event_types": eventTypes})
}

// UpdateSubscriptions godoc
// @Summary     Update channel subscriptions
// @Description Replaces all event type subscriptions for a channel
// @Tags        notification-channels
// @Accept      json
// @Produce     json
// @Param       id           path     string                    true "Channel ID"
// @Param       subscriptions body    updateSubscriptionsRequest true "Event types"
// @Success     200 {object} map[string]interface{}
// @Failure     400 {object} map[string]string
// @Failure     500 {object} map[string]string
// @Router      /api/v1/admin/notification-channels/{id}/subscriptions [put]
// @Security    BearerAuth
func (h *NotificationChannelHandler) UpdateSubscriptions(c *gin.Context) {
	id := c.Param("id")
	if id == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": msgChannelIDRequired})
		return
	}

	// Verify channel exists.
	if _, err := h.repo.GetChannel(c.Request.Context(), id); err != nil {
		status, msg := mapError(err, entityNotificationChannel)
		c.JSON(status, gin.H{"error": msg})
		return
	}

	var req updateSubscriptionsRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": msgInvalidRequestFormat})
		return
	}

	// Deduplicate and validate event types.
	known := make(map[string]bool)
	for _, et := range notifier.AllEventTypes() {
		known[et] = true
	}
	seen := make(map[string]bool)
	unique := make([]string, 0, len(req.EventTypes))
	for _, et := range req.EventTypes {
		if !known[et] {
			c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("unknown event type: %s", et)})
			return
		}
		if !seen[et] {
			seen[et] = true
			unique = append(unique, et)
		}
	}

	if err := h.repo.SetSubscriptions(c.Request.Context(), id, unique); err != nil {
		status, msg := mapError(err, entityNotificationChannel)
		c.JSON(status, gin.H{"error": msg})
		return
	}

	c.JSON(http.StatusOK, gin.H{"event_types": unique})
}

// TestChannel godoc
// @Summary     Test a notification channel
// @Description Sends a test payload (event type "test") to the channel's webhook URL with one attempt, in the format of the channel (generic event JSON or a Teams Adaptive Card envelope). Redirects are not followed. A disabled channel can be tested too; channel_enabled in the response tells whether the channel gets events. Each test send is written to the delivery log of the channel with event_type "test".
// @Tags        notification-channels
// @Produce     json
// @Param       id path string true "Channel ID"
// @Success     200 {object} map[string]interface{} "success (bool), message, status_code (0 when no answer), channel_enabled (bool)"
// @Failure     400 {object} map[string]string
// @Failure     401 {object} map[string]string
// @Failure     403 {object} map[string]string
// @Failure     404 {object} map[string]string
// @Failure     500 {object} map[string]string
// @Router      /api/v1/admin/notification-channels/{id}/test [post]
// @Security    BearerAuth
func (h *NotificationChannelHandler) TestChannel(c *gin.Context) {
	id := c.Param("id")
	if id == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": msgChannelIDRequired})
		return
	}

	channel, err := h.repo.GetChannel(c.Request.Context(), id)
	if err != nil {
		status, msg := mapError(err, entityNotificationChannel)
		c.JSON(status, gin.H{"error": msg})
		return
	}

	testPayload := notifChannel.EventPayload{
		EventType:       models.NotificationChannelTestEvent,
		Timestamp:       time.Now().UTC(),
		Title:           "Test notification",
		Message:         "This is a test notification from k8s-stack-manager.",
		UserDisplayName: "System",
		EntityType:      "notification_channel",
		EntityID:        channel.ID,
	}

	// The same sender as the event dispatch (signature, no redirects), with
	// one attempt so the admin gets the result at once.
	status, statusCode, errMsg := notifChannel.NewDispatcher(h.repo).DeliverOnce(c.Request.Context(), *channel, testPayload)

	// Each test send goes to the delivery log, also for a disabled channel.
	// The event type "test" marks it.
	if logErr := h.repo.CreateDeliveryLog(c.Request.Context(), &models.NotificationDeliveryLog{
		ID:           uuid.New().String(),
		ChannelID:    channel.ID,
		ChannelName:  channel.Name,
		EventType:    models.NotificationChannelTestEvent,
		Status:       status,
		StatusCode:   statusCode,
		ErrorMessage: errMsg,
		CreatedAt:    time.Now().UTC(),
	}); logErr != nil {
		slog.Error("notification channel test: failed to create delivery log", "channel_id", channel.ID, "error", logErr)
	}

	success := status == "success"
	msg := "Test notification sent successfully"
	switch {
	case success:
	case channel.UnreadableMessage() != "":
		// The stored secret or URL cannot be decrypted: the fixed message.
		msg = errMsg
	case statusCode == 0 && webhookURLError(channel.WebhookURL) != "":
		// A URL stored before the check (or written to the database directly).
		msg = "Invalid webhook URL"
	case statusCode == 0:
		msg = "Connection failed"
	default:
		msg = fmt.Sprintf("HTTP %d", statusCode)
	}
	c.JSON(http.StatusOK, gin.H{
		"success":         success,
		"message":         msg,
		"status_code":     statusCode,
		"channel_enabled": channel.Enabled,
	})
}

// ListDeliveryLogs godoc
// @Summary     List delivery logs for a channel
// @Description Returns paginated delivery logs for a notification channel
// @Tags        notification-channels
// @Produce     json
// @Param       id     path  string true  "Channel ID"
// @Param       limit  query int    false "Page size (default 20)"
// @Param       offset query int    false "Offset (default 0)"
// @Success     200 {object} map[string]interface{}
// @Failure     400 {object} map[string]string
// @Failure     404 {object} map[string]string
// @Failure     500 {object} map[string]string
// @Router      /api/v1/admin/notification-channels/{id}/delivery-logs [get]
// @Security    BearerAuth
func (h *NotificationChannelHandler) ListDeliveryLogs(c *gin.Context) {
	id := c.Param("id")
	if id == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": msgChannelIDRequired})
		return
	}

	if _, err := h.repo.GetChannel(c.Request.Context(), id); err != nil {
		status, msg := mapError(err, entityNotificationChannel)
		c.JSON(status, gin.H{"error": msg})
		return
	}

	limit := 20
	offset := 0
	if l := c.Query("limit"); l != "" {
		if v, err := strconv.Atoi(l); err == nil && v > 0 {
			limit = v
		}
	}
	if limit > 100 {
		limit = 100
	}
	if o := c.Query("offset"); o != "" {
		if v, err := strconv.Atoi(o); err == nil && v >= 0 {
			offset = v
		}
	}

	logs, total, err := h.repo.ListDeliveryLogs(c.Request.Context(), id, limit, offset)
	if err != nil {
		slog.Error("Failed to list delivery logs", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgInternalServerError})
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"logs":   logs,
		"total":  total,
		"limit":  limit,
		"offset": offset,
	})
}

// ListEventTypes godoc
// @Summary     List all event types
// @Description Returns all known event types that channels can subscribe to
// @Tags        notification-channels
// @Produce     json
// @Success     200 {object} map[string]interface{}
// @Router      /api/v1/admin/notification-channels/event-types [get]
// @Security    BearerAuth
func (h *NotificationChannelHandler) ListEventTypes(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{"event_types": notifier.AllEventTypes()})
}
