package handlers

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"backend/internal/models"

	"github.com/gin-gonic/gin"
)

const maxExportLimit = 10000

// AuditLogHandler handles audit log query endpoints.
type AuditLogHandler struct {
	auditRepo models.AuditLogRepository
}

// NewAuditLogHandler creates a new AuditLogHandler.
func NewAuditLogHandler(auditRepo models.AuditLogRepository) *AuditLogHandler {
	return &AuditLogHandler{auditRepo: auditRepo}
}

// parseAuditFilters extracts common audit log filter parameters from the request.
func parseAuditFilters(c *gin.Context) (models.AuditLogFilters, error) {
	filters := models.AuditLogFilters{
		UserID:     c.Query("user_id"),
		Username:   c.Query("username"),
		APIKeyID:   c.Query("api_key_id"),
		EntityType: c.Query("entity_type"),
		EntityID:   c.Query("entity_id"),
		Action:     c.Query("action"),
		Cursor:     c.Query("cursor"),
		Limit:      25,
		Offset:     0,
	}

	if limitStr := c.Query("limit"); limitStr != "" {
		l, err := strconv.Atoi(limitStr)
		if err != nil || l < 0 {
			return filters, fmt.Errorf("Invalid limit parameter")
		}
		filters.Limit = l
	}

	if offsetStr := c.Query("offset"); offsetStr != "" {
		o, err := strconv.Atoi(offsetStr)
		if err != nil || o < 0 {
			return filters, fmt.Errorf("Invalid offset parameter")
		}
		filters.Offset = o
	}

	var err error
	if filters.StartDate, err = parseAuditDate("start_date", c.Query("start_date"), false); err != nil {
		return filters, err
	}
	if filters.EndDate, err = parseAuditDate("end_date", c.Query("end_date"), true); err != nil {
		return filters, err
	}

	return filters, nil
}

// parseAuditDate reads RFC3339 or a plain UTC date (YYYY-MM-DD, as the date
// inputs send). A plain end date includes the whole day (#865).
func parseAuditDate(name, value string, endOfDay bool) (*time.Time, error) {
	if value == "" {
		return nil, nil
	}
	if t, err := time.Parse(time.RFC3339, value); err == nil {
		return &t, nil
	}
	t, err := time.Parse(time.DateOnly, value)
	if err != nil {
		return nil, fmt.Errorf("Invalid %s format (use YYYY-MM-DD or RFC3339)", name)
	}
	if endOfDay {
		t = t.AddDate(0, 0, 1).Add(-time.Nanosecond)
	}
	return &t, nil
}

// ListAuditLogs godoc
// @Summary     List audit logs
// @Description List audit logs with optional filters and pagination. Supports cursor-based pagination for efficient large dataset traversal. Requires the devops or admin role.
// @Tags        audit-logs
// @Produce     json
// @Security    BearerAuth
// @Param       user_id     query    string false "Filter by user ID"
// @Param       username    query    string false "Filter by username (exact)"
// @Param       api_key_id  query    string false "Filter by API key ID"
// @Param       entity_type query    string false "Filter by entity type"
// @Param       entity_id   query    string false "Filter by entity ID"
// @Param       action      query    string false "Filter by action"
// @Param       start_date  query    string false "Start date: YYYY-MM-DD (start of the day, UTC) or RFC3339"
// @Param       end_date    query    string false "End date: YYYY-MM-DD (whole day, UTC) or RFC3339"
// @Param       limit       query    int    false "Page size (default 25)"
// @Param       offset      query    int    false "Offset (default 0)"
// @Param       cursor      query    string false "Cursor from previous page for cursor-based pagination (overrides offset)"
// @Success     200         {object} models.PaginatedAuditLogs
// @Failure     400         {object} map[string]string
// @Failure     401         {object} map[string]string
// @Failure     403         {object} map[string]string
// @Failure     500         {object} map[string]string
// @Router      /api/v1/audit-logs [get]
func (h *AuditLogHandler) ListAuditLogs(c *gin.Context) {
	filters, err := parseAuditFilters(c)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	result, err := h.auditRepo.List(c.Request.Context(), filters)
	if err != nil {
		status, message := mapError(err, "Audit log")
		c.JSON(status, gin.H{"error": message})
		return
	}

	c.JSON(http.StatusOK, models.PaginatedAuditLogs{
		Data:       result.Data,
		Total:      result.Total,
		Limit:      filters.Limit,
		Offset:     filters.Offset,
		NextCursor: result.NextCursor,
	})
}

// ExportAuditLogs godoc
// @Summary     Export audit logs
// @Description Export audit logs as CSV or JSON file download
// @Tags        audit-logs
// @Produce     octet-stream
// @Security    BearerAuth
// @Param       format      query    string false "Export format: csv or json (default: json)"
// @Param       user_id     query    string false "Filter by user ID"
// @Param       username    query    string false "Filter by username (exact)"
// @Param       api_key_id  query    string false "Filter by API key ID"
// @Param       entity_type query    string false "Filter by entity type"
// @Param       entity_id   query    string false "Filter by entity ID"
// @Param       action      query    string false "Filter by action"
// @Param       start_date  query    string false "Start date: YYYY-MM-DD (start of the day, UTC) or RFC3339"
// @Param       end_date    query    string false "End date: YYYY-MM-DD (whole day, UTC) or RFC3339"
// @Success     200         {file}   file
// @Failure     400         {object} map[string]string
// @Failure     500         {object} map[string]string
// @Router      /api/v1/audit-logs/export [get]
func (h *AuditLogHandler) ExportAuditLogs(c *gin.Context) {
	format := c.DefaultQuery("format", "json")
	if format != "json" && format != "csv" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid format parameter (use 'json' or 'csv')"})
		return
	}

	filters, err := parseAuditFilters(c)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	// Override pagination for export: fetch from beginning, up to hard max.
	filters.Limit = maxExportLimit
	filters.Offset = 0

	result, err := h.auditRepo.List(c.Request.Context(), filters)
	if err != nil {
		if respondCancelled(c, err) {
			return
		}
		slog.Error("failed to export audit logs", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgInternalServerError})
		return
	}
	logs := result.Data

	timestamp := time.Now().UTC().Format("20060102-150405")

	switch format {
	case "csv":
		var buf bytes.Buffer
		w := csv.NewWriter(&buf)
		if err := w.Write([]string{"ID", "Timestamp", "UserID", "Username", "AuthMethod", "APIKeyID", "ClientIP", "Action",
			"EntityType", "EntityID", "EntityName", "RequestID", "TraceID", "Details"}); err != nil {
			slog.Error("failed to write CSV header", "error", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": msgInternalServerError})
			return
		}
		for _, l := range logs {
			row := []string{
				l.ID, l.Timestamp.Format(time.RFC3339), l.UserID, l.Username, l.AuthMethod, l.APIKeyID, l.ClientIP,
				l.Action, l.EntityType, l.EntityID, l.EntityName, l.RequestID, l.TraceID, l.Details,
			}
			for i := range row {
				row[i] = csvSafe(row[i])
			}
			if err := w.Write(row); err != nil {
				slog.Error("failed to write CSV row", "error", err)
				c.JSON(http.StatusInternalServerError, gin.H{"error": msgInternalServerError})
				return
			}
		}
		w.Flush()
		if err := w.Error(); err != nil {
			slog.Error("CSV flush error", "error", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": msgInternalServerError})
			return
		}

		filename := fmt.Sprintf("audit-logs-%s.csv", timestamp)
		c.Header("Content-Type", "text/csv")
		c.Header("Content-Disposition", fmt.Sprintf("attachment; filename=%s", filename))
		c.Data(http.StatusOK, "text/csv", buf.Bytes())
	default: // json
		filename := fmt.Sprintf("audit-logs-%s.json", timestamp)
		c.Header("Content-Type", "application/json")
		c.Header("Content-Disposition", fmt.Sprintf("attachment; filename=%s", filename))

		if err := json.NewEncoder(c.Writer).Encode(logs); err != nil && c.Request.Context().Err() == nil {
			slog.Error("failed to encode audit logs JSON", "error", err)
		}
	}
}

// csvSafe stops a spreadsheet from running a cell as a formula: entity
// names and usernames are user input.
func csvSafe(s string) string {
	if s == "" {
		return s
	}
	switch s[0] {
	case '=', '+', '-', '@', '\t', '\r':
		return "'" + s
	}
	return s
}
