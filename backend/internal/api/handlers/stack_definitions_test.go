package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"backend/internal/database"
	"backend/internal/models"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// setupDefinitionRouter creates a test gin engine with DefinitionHandler routes.
func setupDefinitionRouter(
	defRepo *MockStackDefinitionRepository,
	chartRepo *MockChartConfigRepository,
	instanceRepo *MockStackInstanceRepository,
	callerID, callerRole string,
) *gin.Engine {
	return setupDefinitionRouterWithTemplates(defRepo, chartRepo, instanceRepo, nil, nil, callerID, callerRole)
}

// setupDefinitionRouterWithTemplates creates a test gin engine with DefinitionHandler routes
// and optional template repositories for testing required-chart enforcement.
func setupDefinitionRouterWithTemplates(
	defRepo *MockStackDefinitionRepository,
	chartRepo *MockChartConfigRepository,
	instanceRepo *MockStackInstanceRepository,
	templateRepo *MockStackTemplateRepository,
	templateChartRepo *MockTemplateChartConfigRepository,
	callerID, callerRole string,
	extra ...gin.HandlerFunc,
) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(injectAuthContext(callerID, callerRole))
	r.Use(extra...)

	h := NewDefinitionHandler(defRepo, chartRepo, instanceRepo, templateRepo, templateChartRepo)
	h.txRunner = &mockHandlerTxRunner{repos: database.TxRepos{
		StackDefinition: defRepo,
		ChartConfig:     chartRepo,
	}}

	defs := r.Group("/api/v1/stack-definitions")
	{
		defs.GET("", h.ListDefinitions)
		defs.POST("", h.CreateDefinition)
		defs.POST("/import", h.ImportDefinition)
		defs.GET("/:id", h.GetDefinition)
		defs.GET("/:id/export", h.ExportDefinition)
		defs.PUT("/:id", h.UpdateDefinition)
		defs.DELETE("/:id", h.DeleteDefinition)
		defs.DELETE("/:id/charts/:chartId", h.DeleteChartConfig)
	}
	return r
}

// seedDefinition inserts a StackDefinition into the mock repo.
func seedDefinition(t *testing.T, repo *MockStackDefinitionRepository, id, name, ownerID string) *models.StackDefinition {
	t.Helper()
	def := &models.StackDefinition{
		ID:            id,
		Name:          name,
		Description:   "test definition",
		OwnerID:       ownerID,
		DefaultBranch: "master",
		CreatedAt:     time.Now().UTC(),
		UpdatedAt:     time.Now().UTC(),
	}
	require.NoError(t, repo.Create(context.Background(), def))
	return def
}

// ---- ListDefinitions ----

func TestListDefinitions(t *testing.T) {
	t.Parallel()

	t.Run("returns paginated definitions with defaults", func(t *testing.T) {
		t.Parallel()
		defRepo := NewMockStackDefinitionRepository()
		seedDefinition(t, defRepo, "d1", "Def One", "owner-1")
		seedDefinition(t, defRepo, "d2", "Def Two", "owner-2")

		router := setupDefinitionRouter(defRepo, NewMockChartConfigRepository(), NewMockStackInstanceRepository(), "uid-1", "user")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/stack-definitions", nil)
		router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusOK, w.Code)
		var resp map[string]json.RawMessage
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))

		var data []models.StackDefinition
		require.NoError(t, json.Unmarshal(resp["data"], &data))
		assert.Len(t, data, 2)

		var total float64
		require.NoError(t, json.Unmarshal(resp["total"], &total))
		assert.Equal(t, float64(2), total)

		var page float64
		require.NoError(t, json.Unmarshal(resp["page"], &page))
		assert.Equal(t, float64(1), page)

		var pageSize float64
		require.NoError(t, json.Unmarshal(resp["pageSize"], &pageSize))
		assert.Equal(t, float64(25), pageSize)
	})

	t.Run("returns chart_count per definition", func(t *testing.T) {
		t.Parallel()
		defRepo := NewMockStackDefinitionRepository()
		seedDefinition(t, defRepo, "d1", "Def One", "owner-1")
		seedDefinition(t, defRepo, "d2", "Def Two", "owner-1")
		chartRepo := NewMockChartConfigRepository()
		for i, name := range []string{"api", "web"} {
			require.NoError(t, chartRepo.Create(context.Background(), &models.ChartConfig{ID: fmt.Sprintf("c%d", i), StackDefinitionID: "d1", ChartName: name}))
		}

		router := setupDefinitionRouter(defRepo, chartRepo, NewMockStackInstanceRepository(), "uid-1", "user")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/stack-definitions", nil)
		router.ServeHTTP(w, req)

		require.Equal(t, http.StatusOK, w.Code)
		var resp struct {
			Data []map[string]any `json:"data"`
		}
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		counts := map[string]any{}
		for _, d := range resp.Data {
			counts[d["id"].(string)] = d["chart_count"]
		}
		assert.Equal(t, map[string]any{"d1": float64(2), "d2": float64(0)}, counts)
	})

	t.Run("omits chart_count when the count fails", func(t *testing.T) {
		t.Parallel()
		defRepo := NewMockStackDefinitionRepository()
		seedDefinition(t, defRepo, "d1", "Def One", "owner-1")
		chartRepo := NewMockChartConfigRepository()
		chartRepo.SetError(assert.AnError)

		router := setupDefinitionRouter(defRepo, chartRepo, NewMockStackInstanceRepository(), "uid-1", "user")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/stack-definitions", nil)
		router.ServeHTTP(w, req)

		require.Equal(t, http.StatusOK, w.Code)
		assert.NotContains(t, w.Body.String(), "chart_count")
	})

	t.Run("returns instance_count per definition", func(t *testing.T) {
		t.Parallel()
		defRepo := NewMockStackDefinitionRepository()
		seedDefinition(t, defRepo, "d1", "Def One", "owner-1")
		seedDefinition(t, defRepo, "d2", "Def Two", "owner-1")
		instRepo := NewMockStackInstanceRepository()
		for i := 0; i < 2; i++ {
			require.NoError(t, instRepo.Create(context.Background(), &models.StackInstance{ID: fmt.Sprintf("i%d", i), Name: fmt.Sprintf("inst-%d", i), StackDefinitionID: "d1", OwnerID: "owner-1"}))
		}

		router := setupDefinitionRouter(defRepo, NewMockChartConfigRepository(), instRepo, "uid-1", "user")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/stack-definitions", nil)
		router.ServeHTTP(w, req)

		require.Equal(t, http.StatusOK, w.Code)
		var resp struct {
			Data []map[string]any `json:"data"`
		}
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		counts := map[string]any{}
		for _, d := range resp.Data {
			counts[d["id"].(string)] = d["instance_count"]
		}
		assert.Equal(t, map[string]any{"d1": float64(2), "d2": float64(0)}, counts)
	})

	t.Run("omits instance_count when the count fails", func(t *testing.T) {
		t.Parallel()
		defRepo := NewMockStackDefinitionRepository()
		seedDefinition(t, defRepo, "d1", "Def One", "owner-1")
		instRepo := NewMockStackInstanceRepository()
		instRepo.SetError(assert.AnError)

		router := setupDefinitionRouter(defRepo, NewMockChartConfigRepository(), instRepo, "uid-1", "user")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/stack-definitions", nil)
		router.ServeHTTP(w, req)

		require.Equal(t, http.StatusOK, w.Code)
		assert.NotContains(t, w.Body.String(), "instance_count")
		assert.Contains(t, w.Body.String(), "chart_count")
	})

	t.Run("respects page and pageSize params", func(t *testing.T) {
		t.Parallel()
		defRepo := NewMockStackDefinitionRepository()
		for i := 0; i < 5; i++ {
			seedDefinition(t, defRepo, fmt.Sprintf("d%d", i), fmt.Sprintf("Def %d", i), "owner-1")
		}

		router := setupDefinitionRouter(defRepo, NewMockChartConfigRepository(), NewMockStackInstanceRepository(), "uid-1", "user")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/stack-definitions?page=2&pageSize=2", nil)
		router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusOK, w.Code)
		var resp map[string]json.RawMessage
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))

		var data []models.StackDefinition
		require.NoError(t, json.Unmarshal(resp["data"], &data))
		assert.Len(t, data, 2)

		var total float64
		require.NoError(t, json.Unmarshal(resp["total"], &total))
		assert.Equal(t, float64(5), total)

		var page float64
		require.NoError(t, json.Unmarshal(resp["page"], &page))
		assert.Equal(t, float64(2), page)

		var pageSize float64
		require.NoError(t, json.Unmarshal(resp["pageSize"], &pageSize))
		assert.Equal(t, float64(2), pageSize)
	})

	t.Run("clamps pageSize to 100", func(t *testing.T) {
		t.Parallel()
		defRepo := NewMockStackDefinitionRepository()

		router := setupDefinitionRouter(defRepo, NewMockChartConfigRepository(), NewMockStackInstanceRepository(), "uid-1", "user")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/stack-definitions?pageSize=999", nil)
		router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusOK, w.Code)
		var resp map[string]json.RawMessage
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))

		var pageSize float64
		require.NoError(t, json.Unmarshal(resp["pageSize"], &pageSize))
		assert.Equal(t, float64(100), pageSize)
	})

	t.Run("returns empty data array for out-of-range page", func(t *testing.T) {
		t.Parallel()
		defRepo := NewMockStackDefinitionRepository()
		seedDefinition(t, defRepo, "d1", "Def One", "owner-1")

		router := setupDefinitionRouter(defRepo, NewMockChartConfigRepository(), NewMockStackInstanceRepository(), "uid-1", "user")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/stack-definitions?page=100", nil)
		router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusOK, w.Code)
		var resp map[string]json.RawMessage
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))

		var data []models.StackDefinition
		require.NoError(t, json.Unmarshal(resp["data"], &data))
		assert.Empty(t, data)

		var total float64
		require.NoError(t, json.Unmarshal(resp["total"], &total))
		assert.Equal(t, float64(1), total)
	})

	t.Run("repository error returns 500", func(t *testing.T) {
		t.Parallel()
		defRepo := NewMockStackDefinitionRepository()
		defRepo.SetError(errInternal)

		router := setupDefinitionRouter(defRepo, NewMockChartConfigRepository(), NewMockStackInstanceRepository(), "uid-1", "user")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/stack-definitions", nil)
		router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusInternalServerError, w.Code)
	})

	t.Run("filters by name query param", func(t *testing.T) {
		t.Parallel()
		defRepo := NewMockStackDefinitionRepository()
		seedDefinition(t, defRepo, "d1", "example-dev", "owner-1")
		seedDefinition(t, defRepo, "d2", "example-staging", "owner-1")

		router := setupDefinitionRouter(defRepo, NewMockChartConfigRepository(), NewMockStackInstanceRepository(), "uid-1", "user")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/stack-definitions?name=example-dev", nil)
		router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusOK, w.Code)
		var resp map[string]json.RawMessage
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))

		var data []models.StackDefinition
		require.NoError(t, json.Unmarshal(resp["data"], &data))
		assert.Len(t, data, 1)
		assert.Equal(t, "example-dev", data[0].Name)
	})

	t.Run("name filter returns empty when no match", func(t *testing.T) {
		t.Parallel()
		defRepo := NewMockStackDefinitionRepository()
		seedDefinition(t, defRepo, "d1", "example-dev", "owner-1")

		router := setupDefinitionRouter(defRepo, NewMockChartConfigRepository(), NewMockStackInstanceRepository(), "uid-1", "user")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/stack-definitions?name=nonexistent", nil)
		router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusOK, w.Code)
		var resp map[string]json.RawMessage
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))

		var data []models.StackDefinition
		require.NoError(t, json.Unmarshal(resp["data"], &data))
		assert.Empty(t, data)
	})

	t.Run("name filter with repository error returns 500", func(t *testing.T) {
		t.Parallel()
		defRepo := NewMockStackDefinitionRepository()
		defRepo.SetError(errInternal)

		router := setupDefinitionRouter(defRepo, NewMockChartConfigRepository(), NewMockStackInstanceRepository(), "uid-1", "user")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/stack-definitions?name=example-dev", nil)
		router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusInternalServerError, w.Code)
	})
}

// ---- CreateDefinition ----

func TestCreateDefinition(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name       string
		body       string
		callerID   string
		setup      func(*MockStackDefinitionRepository)
		wantStatus int
	}{
		{
			name:       "valid definition",
			body:       `{"name":"My Stack","description":"desc"}`,
			callerID:   "uid-1",
			setup:      func(_ *MockStackDefinitionRepository) {},
			wantStatus: http.StatusCreated,
		},
		{
			name:       "missing name returns 400",
			body:       `{"description":"desc"}`,
			callerID:   "uid-1",
			setup:      func(_ *MockStackDefinitionRepository) {},
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "invalid JSON returns 400",
			body:       `{bad`,
			callerID:   "uid-1",
			setup:      func(_ *MockStackDefinitionRepository) {},
			wantStatus: http.StatusBadRequest,
		},
		{
			name:     "repository error returns 500",
			body:     `{"name":"My Stack"}`,
			callerID: "uid-1",
			setup: func(repo *MockStackDefinitionRepository) {
				repo.SetError(errInternal)
			},
			wantStatus: http.StatusInternalServerError,
		},
	}

	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			defRepo := NewMockStackDefinitionRepository()
			tt.setup(defRepo)
			router := setupDefinitionRouter(defRepo, NewMockChartConfigRepository(), NewMockStackInstanceRepository(), tt.callerID, "user")

			w := httptest.NewRecorder()
			req, _ := http.NewRequest(http.MethodPost, "/api/v1/stack-definitions", bytes.NewBufferString(tt.body))
			req.Header.Set("Content-Type", "application/json")
			router.ServeHTTP(w, req)

			assert.Equal(t, tt.wantStatus, w.Code)
			if tt.wantStatus == http.StatusCreated {
				var resp models.StackDefinition
				require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
				assert.NotEmpty(t, resp.ID)
				assert.Equal(t, tt.callerID, resp.OwnerID)
				assert.Equal(t, "master", resp.DefaultBranch)
			}
		})
	}
}

// ---- GetDefinition ----

func TestGetDefinition(t *testing.T) {
	t.Parallel()

	t.Run("returns definition with charts", func(t *testing.T) {
		t.Parallel()
		defRepo := NewMockStackDefinitionRepository()
		ccRepo := NewMockChartConfigRepository()
		seedDefinition(t, defRepo, "d1", "My Stack", "uid-1")
		require.NoError(t, ccRepo.Create(context.Background(), &models.ChartConfig{
			ID:                "c1",
			StackDefinitionID: "d1",
			ChartName:         "backend",
		}))

		router := setupDefinitionRouter(defRepo, ccRepo, NewMockStackInstanceRepository(), "uid-1", "user")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/stack-definitions/d1", nil)
		router.ServeHTTP(w, req)

		require.Equal(t, http.StatusOK, w.Code)
		var resp DefinitionWithChartsResponse
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		assert.Equal(t, "d1", resp.ID)
		assert.Equal(t, "My Stack", resp.Name)
		assert.Len(t, resp.Charts, 1)
		assert.Equal(t, "backend", resp.Charts[0].ChartName)
	})

	getOne := func(t *testing.T, instRepo *MockStackInstanceRepository) *httptest.ResponseRecorder {
		t.Helper()
		defRepo := NewMockStackDefinitionRepository()
		seedDefinition(t, defRepo, "d1", "My Stack", "uid-1")
		router := setupDefinitionRouter(defRepo, NewMockChartConfigRepository(), instRepo, "uid-1", "user")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/stack-definitions/d1", nil)
		router.ServeHTTP(w, req)
		return w
	}

	t.Run("returns instance_count (#830)", func(t *testing.T) {
		t.Parallel()
		instRepo := NewMockStackInstanceRepository()
		for i := 0; i < 2; i++ {
			require.NoError(t, instRepo.Create(context.Background(), &models.StackInstance{ID: fmt.Sprintf("i%d", i), Name: fmt.Sprintf("inst-%d", i), StackDefinitionID: "d1", OwnerID: "uid-1"}))
		}
		require.NoError(t, instRepo.Create(context.Background(), &models.StackInstance{ID: "other", Name: "other", StackDefinitionID: "d2", OwnerID: "uid-1"}))
		w := getOne(t, instRepo)

		require.Equal(t, http.StatusOK, w.Code)
		var resp map[string]any
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		assert.Equal(t, float64(2), resp["instance_count"])
	})

	t.Run("returns instance_count 0 when no stack uses the definition", func(t *testing.T) {
		t.Parallel()
		w := getOne(t, NewMockStackInstanceRepository())

		require.Equal(t, http.StatusOK, w.Code)
		var resp map[string]any
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		assert.Equal(t, float64(0), resp["instance_count"])
	})

	t.Run("omits instance_count when the count fails, and still returns the definition", func(t *testing.T) {
		t.Parallel()
		instRepo := NewMockStackInstanceRepository()
		instRepo.SetError(assert.AnError)
		w := getOne(t, instRepo)

		require.Equal(t, http.StatusOK, w.Code)
		assert.NotContains(t, w.Body.String(), "instance_count")
		assert.Contains(t, w.Body.String(), `"name":"My Stack"`)
	})

	t.Run("not found returns 404", func(t *testing.T) {
		t.Parallel()
		defRepo := NewMockStackDefinitionRepository()
		router := setupDefinitionRouter(defRepo, NewMockChartConfigRepository(), NewMockStackInstanceRepository(), "uid-1", "user")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/stack-definitions/missing", nil)
		router.ServeHTTP(w, req)
		assert.Equal(t, http.StatusNotFound, w.Code)
	})
}

// ---- UpdateDefinition ----

func TestUpdateDefinition(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name       string
		id         string
		body       string
		setup      func(*MockStackDefinitionRepository)
		wantStatus int
	}{
		{
			name: "valid update",
			id:   "d1",
			body: `{"name":"Updated Stack","default_branch":"develop"}`,
			setup: func(repo *MockStackDefinitionRepository) {
				seedDefinition(t, repo, "d1", "Old Name", "uid-1")
			},
			wantStatus: http.StatusOK,
		},
		{
			name:       "not found returns 404",
			id:         "missing",
			body:       `{"name":"X"}`,
			setup:      func(_ *MockStackDefinitionRepository) {},
			wantStatus: http.StatusNotFound,
		},
		{
			name: "empty name after update returns 400",
			id:   "d1",
			body: `{"name":""}`,
			setup: func(repo *MockStackDefinitionRepository) {
				seedDefinition(t, repo, "d1", "Old Name", "uid-1")
			},
			wantStatus: http.StatusBadRequest,
		},
		{
			name: "invalid JSON returns 400",
			id:   "d1",
			body: `{invalid`,
			setup: func(repo *MockStackDefinitionRepository) {
				seedDefinition(t, repo, "d1", "Old Name", "uid-1")
			},
			wantStatus: http.StatusBadRequest,
		},
	}

	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			defRepo := NewMockStackDefinitionRepository()
			tt.setup(defRepo)
			router := setupDefinitionRouter(defRepo, NewMockChartConfigRepository(), NewMockStackInstanceRepository(), "uid-1", "user")

			w := httptest.NewRecorder()
			req, _ := http.NewRequest(http.MethodPut, "/api/v1/stack-definitions/"+tt.id, bytes.NewBufferString(tt.body))
			req.Header.Set("Content-Type", "application/json")
			router.ServeHTTP(w, req)

			assert.Equal(t, tt.wantStatus, w.Code)
		})
	}
}

// ---- DeleteDefinition ----

func TestDeleteDefinition(t *testing.T) {
	t.Parallel()

	t.Run("deletes definition with no running instances", func(t *testing.T) {
		t.Parallel()
		defRepo := NewMockStackDefinitionRepository()
		instanceRepo := NewMockStackInstanceRepository()
		seedDefinition(t, defRepo, "d1", "My Stack", "uid-1")
		// Stopped instance — should not block deletion.
		require.NoError(t, instanceRepo.Create(context.Background(), &models.StackInstance{
			ID:                "i1",
			StackDefinitionID: "d1",
			Name:              "stopped-instance",
			OwnerID:           "uid-1",
			Status:            models.StackStatusStopped,
		}))

		router := setupDefinitionRouter(defRepo, NewMockChartConfigRepository(), instanceRepo, "uid-1", "user")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodDelete, "/api/v1/stack-definitions/d1", nil)
		router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusNoContent, w.Code)
	})

	t.Run("blocked when running instances exist", func(t *testing.T) {
		t.Parallel()
		defRepo := NewMockStackDefinitionRepository()
		instanceRepo := NewMockStackInstanceRepository()
		seedDefinition(t, defRepo, "d1", "My Stack", "uid-1")
		require.NoError(t, instanceRepo.Create(context.Background(), &models.StackInstance{
			ID:                "i1",
			StackDefinitionID: "d1",
			Name:              "running-instance",
			OwnerID:           "uid-1",
			Status:            models.StackStatusRunning,
		}))

		router := setupDefinitionRouter(defRepo, NewMockChartConfigRepository(), instanceRepo, "uid-1", "user")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodDelete, "/api/v1/stack-definitions/d1", nil)
		router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusConflict, w.Code)
	})

	t.Run("blocked when deploying instances exist", func(t *testing.T) {
		t.Parallel()
		defRepo := NewMockStackDefinitionRepository()
		instanceRepo := NewMockStackInstanceRepository()
		seedDefinition(t, defRepo, "d1", "My Stack", "uid-1")
		require.NoError(t, instanceRepo.Create(context.Background(), &models.StackInstance{
			ID:                "i1",
			StackDefinitionID: "d1",
			Name:              "deploying-instance",
			OwnerID:           "uid-1",
			Status:            models.StackStatusDeploying,
		}))

		router := setupDefinitionRouter(defRepo, NewMockChartConfigRepository(), instanceRepo, "uid-1", "user")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodDelete, "/api/v1/stack-definitions/d1", nil)
		router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusConflict, w.Code)
	})

	t.Run("not found returns 404", func(t *testing.T) {
		t.Parallel()
		defRepo := NewMockStackDefinitionRepository()
		router := setupDefinitionRouter(defRepo, NewMockChartConfigRepository(), NewMockStackInstanceRepository(), "uid-1", "user")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodDelete, "/api/v1/stack-definitions/missing", nil)
		router.ServeHTTP(w, req)
		assert.Equal(t, http.StatusNotFound, w.Code)
	})
}

// TestDeleteDefinition_InstanceCheckFails checks that a failed
// running-instance check stops the delete: 500 for a database error, 499
// for a cancelled request (#656).
func TestDeleteDefinition_InstanceCheckFails(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name       string
		err        error
		wantStatus int
		wantBody   string
	}{
		{name: "database error", err: errors.New("connection reset"),
			wantStatus: http.StatusInternalServerError, wantBody: msgInternalServerError},
		{name: "connection failed", err: database.NewDatabaseError("exists_by_definition_and_status", database.ErrConnectionFailed),
			wantStatus: http.StatusInternalServerError, wantBody: msgInternalServerError},
		{name: "deadline exceeded", err: database.NewDatabaseError("exists_by_definition_and_status", context.DeadlineExceeded),
			wantStatus: http.StatusInternalServerError, wantBody: msgInternalServerError},
		{name: "request cancelled", err: database.NewDatabaseError("exists_by_definition_and_status", context.Canceled),
			wantStatus: statusClientClosedRequest, wantBody: msgClientClosedRequest},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			defRepo := NewMockStackDefinitionRepository()
			instanceRepo := NewMockStackInstanceRepository()
			seedDefinition(t, defRepo, "d1", "My Stack", "uid-1")
			instanceRepo.SetError(tt.err)

			router := setupDefinitionRouter(defRepo, NewMockChartConfigRepository(), instanceRepo, "uid-1", "user")
			w := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodDelete, "/api/v1/stack-definitions/d1", nil)
			router.ServeHTTP(w, req)

			assert.Equal(t, tt.wantStatus, w.Code)
			assert.JSONEq(t, fmt.Sprintf(`{"error":%q}`, tt.wantBody), w.Body.String())
			_, err := defRepo.FindByID(context.Background(), "d1")
			assert.NoError(t, err, "the definition is kept")
		})
	}
}

// ---- ExportDefinition ----

func TestExportDefinition(t *testing.T) {
	t.Parallel()

	t.Run("exports definition with charts", func(t *testing.T) {
		t.Parallel()
		defRepo := NewMockStackDefinitionRepository()
		ccRepo := NewMockChartConfigRepository()
		seedDefinition(t, defRepo, "d1", "My Stack", "uid-1")
		require.NoError(t, ccRepo.Create(context.Background(), &models.ChartConfig{
			ID:                "c1",
			StackDefinitionID: "d1",
			ChartName:         "backend",
			RepositoryURL:     "https://charts.example.com",
			SourceRepoURL:     "https://git.example.com/repo",
			ChartPath:         "charts/backend",
			ChartVersion:      "1.0.0",
			DefaultValues:     "replicas: 1",
			DeployOrder:       1,
			CreatedAt:         time.Now().UTC(),
		}))
		require.NoError(t, ccRepo.Create(context.Background(), &models.ChartConfig{
			ID:                "c2",
			StackDefinitionID: "d1",
			ChartName:         "frontend",
			DeployOrder:       2,
			CreatedAt:         time.Now().UTC(),
		}))

		router := setupDefinitionRouter(defRepo, ccRepo, NewMockStackInstanceRepository(), "uid-1", "devops")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/stack-definitions/d1/export", nil)
		router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusOK, w.Code)
		var bundle DefinitionExportBundle
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &bundle))
		assert.Equal(t, "1.0", bundle.SchemaVersion)
		assert.False(t, bundle.ExportedAt.IsZero())
		assert.Equal(t, "My Stack", bundle.Definition.Name)
		assert.Equal(t, "test definition", bundle.Definition.Description)
		assert.Equal(t, "master", bundle.Definition.DefaultBranch)
		assert.Len(t, bundle.Charts, 2)

		// Verify chart fields are exported correctly.
		var backendChart *ChartConfigExportData
		for i := range bundle.Charts {
			if bundle.Charts[i].ChartName == "backend" {
				backendChart = &bundle.Charts[i]
				break
			}
		}
		require.NotNil(t, backendChart)
		assert.Equal(t, "https://charts.example.com", backendChart.RepositoryURL)
		assert.Equal(t, "https://git.example.com/repo", backendChart.SourceRepoURL)
		assert.Equal(t, "charts/backend", backendChart.ChartPath)
		assert.Equal(t, "1.0.0", backendChart.ChartVersion)
		assert.Equal(t, "replicas: 1", backendChart.DefaultValues)
		assert.Equal(t, 1, backendChart.DeployOrder)
	})

	t.Run("exports definition with no charts", func(t *testing.T) {
		t.Parallel()
		defRepo := NewMockStackDefinitionRepository()
		ccRepo := NewMockChartConfigRepository()
		seedDefinition(t, defRepo, "d1", "Empty Stack", "uid-1")

		router := setupDefinitionRouter(defRepo, ccRepo, NewMockStackInstanceRepository(), "uid-1", "devops")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/stack-definitions/d1/export", nil)
		router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusOK, w.Code)
		var bundle DefinitionExportBundle
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &bundle))
		assert.Empty(t, bundle.Charts)
	})

	t.Run("not found returns 404", func(t *testing.T) {
		t.Parallel()
		defRepo := NewMockStackDefinitionRepository()
		router := setupDefinitionRouter(defRepo, NewMockChartConfigRepository(), NewMockStackInstanceRepository(), "uid-1", "devops")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/stack-definitions/missing/export", nil)
		router.ServeHTTP(w, req)
		assert.Equal(t, http.StatusNotFound, w.Code)
	})

	t.Run("chart list error returns 500", func(t *testing.T) {
		t.Parallel()
		defRepo := NewMockStackDefinitionRepository()
		ccRepo := NewMockChartConfigRepository()
		seedDefinition(t, defRepo, "d1", "My Stack", "uid-1")
		ccRepo.SetError(errInternal)

		router := setupDefinitionRouter(defRepo, ccRepo, NewMockStackInstanceRepository(), "uid-1", "devops")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/stack-definitions/d1/export", nil)
		router.ServeHTTP(w, req)
		assert.Equal(t, http.StatusInternalServerError, w.Code)
	})
}

// ---- ImportDefinition ----

func TestImportDefinition(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name           string
		body           string
		callerID       string
		setupDef       func(*MockStackDefinitionRepository)
		setupChart     func(*MockChartConfigRepository)
		wantStatus     int
		wantErrContain string
	}{
		{
			name: "valid import with charts",
			body: `{
				"schema_version": "1.0",
				"exported_at": "2024-01-01T00:00:00Z",
				"definition": {
					"name": "Imported Stack",
					"description": "imported desc",
					"default_branch": "develop"
				},
				"charts": [
					{
						"chart_name": "backend",
						"repository_url": "https://charts.example.com",
						"source_repo_url": "https://git.example.com/repo",
						"chart_path": "charts/backend",
						"chart_version": "1.0.0",
						"default_values": "replicas: 2",
						"deploy_order": 1
					},
					{
						"chart_name": "frontend",
						"deploy_order": 2
					}
				]
			}`,
			callerID:   "uid-1",
			setupDef:   func(_ *MockStackDefinitionRepository) {},
			setupChart: func(_ *MockChartConfigRepository) {},
			wantStatus: http.StatusCreated,
		},
		{
			name: "valid import with no charts",
			body: `{
				"schema_version": "1.0",
				"definition": {"name": "No Charts Stack"},
				"charts": []
			}`,
			callerID:   "uid-1",
			setupDef:   func(_ *MockStackDefinitionRepository) {},
			setupChart: func(_ *MockChartConfigRepository) {},
			wantStatus: http.StatusCreated,
		},
		{
			name: "valid import defaults branch to master",
			body: `{
				"schema_version": "1.0",
				"definition": {"name": "Default Branch"},
				"charts": []
			}`,
			callerID:   "uid-1",
			setupDef:   func(_ *MockStackDefinitionRepository) {},
			setupChart: func(_ *MockChartConfigRepository) {},
			wantStatus: http.StatusCreated,
		},
		{
			name:           "missing schema_version returns 400",
			body:           `{"definition": {"name": "X"}, "charts": []}`,
			callerID:       "uid-1",
			setupDef:       func(_ *MockStackDefinitionRepository) {},
			setupChart:     func(_ *MockChartConfigRepository) {},
			wantStatus:     http.StatusBadRequest,
			wantErrContain: "schema_version is required",
		},
		{
			name:           "unsupported schema_version returns 400",
			body:           `{"schema_version": "99.0", "definition": {"name": "X"}, "charts": []}`,
			callerID:       "uid-1",
			setupDef:       func(_ *MockStackDefinitionRepository) {},
			setupChart:     func(_ *MockChartConfigRepository) {},
			wantStatus:     http.StatusBadRequest,
			wantErrContain: "unsupported schema_version",
		},
		{
			name:           "missing definition name returns 400",
			body:           `{"schema_version": "1.0", "definition": {"description": "no name"}, "charts": []}`,
			callerID:       "uid-1",
			setupDef:       func(_ *MockStackDefinitionRepository) {},
			setupChart:     func(_ *MockChartConfigRepository) {},
			wantStatus:     http.StatusBadRequest,
			wantErrContain: "definition name is required",
		},
		{
			name: "chart with empty name returns 400",
			body: `{
				"schema_version": "1.0",
				"definition": {"name": "My Stack"},
				"charts": [{"chart_name": "", "deploy_order": 1}]
			}`,
			callerID:       "uid-1",
			setupDef:       func(_ *MockStackDefinitionRepository) {},
			setupChart:     func(_ *MockChartConfigRepository) {},
			wantStatus:     http.StatusBadRequest,
			wantErrContain: "chart_name is required",
		},
		{
			name:       "invalid JSON returns 400",
			body:       `{bad json`,
			callerID:   "uid-1",
			setupDef:   func(_ *MockStackDefinitionRepository) {},
			setupChart: func(_ *MockChartConfigRepository) {},
			wantStatus: http.StatusBadRequest,
		},
		{
			name: "definition repo error returns 500",
			body: `{
				"schema_version": "1.0",
				"definition": {"name": "My Stack"},
				"charts": []
			}`,
			callerID: "uid-1",
			setupDef: func(repo *MockStackDefinitionRepository) {
				repo.SetError(errInternal)
			},
			setupChart: func(_ *MockChartConfigRepository) {},
			wantStatus: http.StatusInternalServerError,
		},
		{
			name: "chart repo error returns 500",
			body: `{
				"schema_version": "1.0",
				"definition": {"name": "My Stack"},
				"charts": [{"chart_name": "backend"}]
			}`,
			callerID: "uid-1",
			setupDef: func(_ *MockStackDefinitionRepository) {},
			setupChart: func(repo *MockChartConfigRepository) {
				repo.SetError(errInternal)
			},
			wantStatus: http.StatusInternalServerError,
		},
	}

	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			defRepo := NewMockStackDefinitionRepository()
			ccRepo := NewMockChartConfigRepository()
			tt.setupDef(defRepo)
			tt.setupChart(ccRepo)
			router := setupDefinitionRouter(defRepo, ccRepo, NewMockStackInstanceRepository(), tt.callerID, "devops")

			w := httptest.NewRecorder()
			req, _ := http.NewRequest(http.MethodPost, "/api/v1/stack-definitions/import", bytes.NewBufferString(tt.body))
			req.Header.Set("Content-Type", "application/json")
			router.ServeHTTP(w, req)

			assert.Equal(t, tt.wantStatus, w.Code)

			if tt.wantErrContain != "" {
				var resp map[string]string
				require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
				assert.Contains(t, resp["error"], tt.wantErrContain)
			}

			if tt.wantStatus == http.StatusCreated {
				var resp DefinitionWithChartsResponse
				require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
				assert.NotEmpty(t, resp.ID)
				assert.Equal(t, tt.callerID, resp.OwnerID)
				assert.NotEmpty(t, resp.CreatedAt)
				assert.NotEmpty(t, resp.UpdatedAt)
			}
		})
	}
}

// ---- Export/Import round-trip ----

func TestExportImportRoundTrip(t *testing.T) {
	t.Parallel()

	t.Run("exported bundle can be imported", func(t *testing.T) {
		t.Parallel()
		defRepo := NewMockStackDefinitionRepository()
		ccRepo := NewMockChartConfigRepository()
		seedDefinition(t, defRepo, "d1", "Round Trip Stack", "uid-1")
		require.NoError(t, ccRepo.Create(context.Background(), &models.ChartConfig{
			ID:                "c1",
			StackDefinitionID: "d1",
			ChartName:         "api",
			RepositoryURL:     "https://charts.example.com",
			DefaultValues:     "port: 8080",
			DeployOrder:       1,
			CreatedAt:         time.Now().UTC(),
		}))

		router := setupDefinitionRouter(defRepo, ccRepo, NewMockStackInstanceRepository(), "uid-2", "devops")

		// Export
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/stack-definitions/d1/export", nil)
		router.ServeHTTP(w, req)
		require.Equal(t, http.StatusOK, w.Code)

		exportBody := w.Body.Bytes()

		// Import using the exported bundle
		w2 := httptest.NewRecorder()
		req2, _ := http.NewRequest(http.MethodPost, "/api/v1/stack-definitions/import", bytes.NewBuffer(exportBody))
		req2.Header.Set("Content-Type", "application/json")
		router.ServeHTTP(w2, req2)

		require.Equal(t, http.StatusCreated, w2.Code)

		var resp DefinitionWithChartsResponse
		require.NoError(t, json.Unmarshal(w2.Body.Bytes(), &resp))

		// Fresh ID, different from original.
		assert.NotEqual(t, "d1", resp.ID)
		assert.Equal(t, "Round Trip Stack", resp.Name)
		// Owner is the importing user.
		assert.Equal(t, "uid-2", resp.OwnerID)

		assert.Len(t, resp.Charts, 1)
		assert.NotEqual(t, "c1", resp.Charts[0].ID)
		assert.Equal(t, resp.ID, resp.Charts[0].StackDefinitionID)
		assert.Equal(t, "api", resp.Charts[0].ChartName)
		assert.Equal(t, "https://charts.example.com", resp.Charts[0].RepositoryURL)
		assert.Equal(t, "port: 8080", resp.Charts[0].DefaultValues)
	})
}
