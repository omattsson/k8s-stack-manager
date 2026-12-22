package deployer

import (
	"log/slog"

	"backend/internal/models"
	"backend/internal/notifier"
	"backend/internal/websocket"
)

// deploymentStatusPayload is the WebSocket payload for deployment status updates.
type deploymentStatusPayload struct {
	InstanceID   string `json:"instance_id"`
	Status       string `json:"status"`
	LogID        string `json:"log_id"`
	ErrorMessage string `json:"error_message,omitempty"`
	// Action is the operation of the log: deploy, stop, clean or rollback.
	// Omitted when unknown (older clients ignore the field).
	Action string `json:"action,omitempty"`
	// DeleteAfterClean is true on the cleaning status of a clean that starts a delete.
	DeleteAfterClean bool `json:"delete_after_clean,omitempty"`
}

// deploymentLogPayload is the WebSocket payload for real-time log streaming.
type deploymentLogPayload struct {
	InstanceID string `json:"instance_id"`
	LogID      string `json:"log_id"`
	Line       string `json:"line"`
}

// broadcastStatus sends a deployment status update via WebSocket.
func (m *Manager) broadcastStatus(instanceID, status, logID string) {
	m.broadcastStatusWithError(instanceID, status, logID, "")
}

// broadcastStatusWithError sends a deployment status update with an optional error message.
func (m *Manager) broadcastStatusWithError(instanceID, status, logID, errorMessage string) {
	m.sendStatus(deploymentStatusPayload{
		InstanceID:   instanceID,
		Status:       status,
		LogID:        logID,
		ErrorMessage: errorMessage,
		Action:       m.logAction(logID, status),
	})
}

// sendStatus sends a deployment status payload via WebSocket.
func (m *Manager) sendStatus(p deploymentStatusPayload) {
	if m.hub == nil {
		return
	}

	msg, err := websocket.NewMessage("deployment.status", p)
	if err != nil {
		slog.Error("failed to create deployment status message", "error", err)
		return
	}

	data, err := msg.Bytes()
	if err != nil {
		slog.Error("failed to serialize deployment status message", "error", err)
		return
	}

	m.hub.Broadcast(data)
}

// broadcastLog sends a deployment log line via WebSocket for real-time log streaming.
// Uses targeted broadcast when the hub supports it, so only clients subscribed to
// the instance receive the high-volume log output.
func (m *Manager) broadcastLog(instanceID, logID, line string) {
	// Keep the line for the stored output of the running operation, so a
	// page that loads the deploy log during the operation shows it.
	m.appendLiveOutput(logID, line)
	if m.hub == nil {
		return
	}
	// A panic in the hub must not stop the deploy goroutine or the process.
	// The log line is lost; the deploy log in the database still has it.
	defer func() {
		if r := recover(); r != nil {
			slog.Error("Panic in deployment log broadcast", "instance_id", instanceID, "recover", r)
		}
	}()

	msg, err := websocket.NewMessage("deployment.log", deploymentLogPayload{
		InstanceID: instanceID,
		LogID:      logID,
		Line:       line,
	})
	if err != nil {
		slog.Error("failed to create deployment log message", "error", err)
		return
	}

	data, err := msg.Bytes()
	if err != nil {
		slog.Error("failed to serialize deployment log message", "error", err)
		return
	}

	if targeted, ok := m.hub.(websocket.TargetedSender); ok {
		targeted.BroadcastToInstance(instanceID, data)
	} else {
		m.hub.Broadcast(data)
	}
}

// notifyInstance sends the in-app notification of an instance event to the
// owner and the followers of the instance. Silently returns if no notifier
// is configured. m.shutdownCtx carries no trigger, so the caller passes it
// in opts (notifier.WithTrigger(m.triggerFor(logID))).
func (m *Manager) notifyInstance(target models.NotificationTarget, notifType, title, message string, opts ...notifier.InstanceOption) {
	if m.notifier == nil {
		return
	}

	if err := m.notifier.NotifyInstance(m.shutdownCtx, target, notifType, title, message, opts...); err != nil {
		slog.Error("failed to create lifecycle notification",
			"instance_id", target.InstanceID, "type", notifType, "error", err)
	}
}

// followerIDs returns the followers of the instance, or nil without a
// notifier. Call it before the instance is deleted.
func (m *Manager) followerIDs(instanceID string) []string {
	if m.notifier == nil {
		return nil
	}
	return m.notifier.FollowerIDs(m.shutdownCtx, instanceID)
}

// logAction returns the action of logID for the status payload. A final
// status (not one of the in-progress statuses) removes the entry.
func (m *Manager) logAction(logID, status string) string {
	var v any
	var ok bool
	switch status {
	case models.StackStatusQueued, models.StackStatusDeploying, models.StackStatusStabilizing,
		models.StackStatusStopping, models.StackStatusCleaning:
		v, ok = m.logActions.Load(logID)
	default:
		v, ok = m.logActions.LoadAndDelete(logID)
	}
	if !ok {
		return ""
	}
	action, _ := v.(string)
	return action
}

// instanceCreatedPayload is the WebSocket payload of "instance.created".
type instanceCreatedPayload struct {
	InstanceID string `json:"instance_id"`
}

// BroadcastInstanceCreated tells all clients (all replicas through the hub
// fan-out) that a new instance row exists (create, clone, quick deploy), so
// an open dashboard reloads its list. The payload has only the ID: a client
// reads the instance through the API, with its own access rules. Safe on a
// nil Manager or a Manager without a hub.
func (m *Manager) BroadcastInstanceCreated(instanceID string) {
	if m == nil || m.hub == nil || instanceID == "" {
		return
	}
	msg, err := websocket.NewMessage("instance.created", instanceCreatedPayload{InstanceID: instanceID})
	if err != nil {
		slog.Error("failed to create instance created message", "error", err)
		return
	}
	data, err := msg.Bytes()
	if err != nil {
		slog.Error("failed to serialize instance created message", "error", err)
		return
	}
	m.hub.Broadcast(data)
}

// instanceDeletedPayload is the WebSocket payload of "instance.deleted".
type instanceDeletedPayload struct {
	InstanceID string `json:"instance_id"`
	LogID      string `json:"log_id,omitempty"`
}

// BroadcastInstanceDeleted tells all clients that an instance row was deleted
// without a clean (a direct delete through the API or a cleanup policy), so an
// open stack list removes it. Safe on a nil Manager or a Manager without a hub.
func (m *Manager) BroadcastInstanceDeleted(instanceID string) {
	if m == nil || instanceID == "" {
		return
	}
	m.broadcastInstanceDeleted(instanceID, "")
}

// broadcastInstanceDeleted tells all clients (all replicas through the hub
// fan-out) that the instance row was deleted after its clean, so a
// dashboard removes the row.
func (m *Manager) broadcastInstanceDeleted(instanceID, logID string) {
	if m.hub == nil {
		return
	}
	msg, err := websocket.NewMessage("instance.deleted", instanceDeletedPayload{InstanceID: instanceID, LogID: logID})
	if err != nil {
		slog.Error("failed to create instance deleted message", "error", err)
		return
	}
	data, err := msg.Bytes()
	if err != nil {
		slog.Error("failed to serialize instance deleted message", "error", err)
		return
	}
	m.hub.Broadcast(data)
}
