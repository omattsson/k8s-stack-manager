package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"backend/internal/database"
	"backend/internal/models"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// setupTemplateRouter creates a test gin engine with TemplateHandler routes.
func setupTemplateRouter(
	templateRepo *MockStackTemplateRepository,
	chartRepo *MockTemplateChartConfigRepository,
	definitionRepo *MockStackDefinitionRepository,
	chartConfigRepo *MockChartConfigRepository,
	callerID, callerRole string,
	extra ...gin.HandlerFunc,
) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(injectAuthContext(callerID, callerRole))
	r.Use(extra...)

	h := NewTemplateHandler(templateRepo, chartRepo, definitionRepo, chartConfigRepo)
	versionRepo := newWorkingCopyReleaseRepo(templateRepo, chartRepo)
	h.versionRepo = versionRepo
	h.txRunner = &mockHandlerTxRunner{repos: database.TxRepos{
		StackTemplate:   templateRepo,
		TemplateChart:   chartRepo,
		TemplateVersion: versionRepo,
		StackDefinition: definitionRepo,
		ChartConfig:     chartConfigRepo,
	}}

	tpl := r.Group("/api/v1/templates")
	{
		tpl.GET("", h.ListTemplates)
		tpl.POST("", h.CreateTemplate)
		tpl.GET("/:id", h.GetTemplate)
		tpl.PUT("/:id", h.UpdateTemplate)
		tpl.DELETE("/:id", h.DeleteTemplate)
		tpl.POST("/:id/publish", h.PublishTemplate)
		tpl.POST("/:id/unpublish", h.UnpublishTemplate)
		tpl.POST("/:id/instantiate", h.InstantiateTemplate)
		tpl.POST("/:id/clone", h.CloneTemplate)
	}
	return r
}

// seedTemplate inserts a StackTemplate into the mock repo and returns it.
func seedTemplate(t *testing.T, repo *MockStackTemplateRepository, id, name, ownerID string, published bool) *models.StackTemplate {
	t.Helper()
	tmpl := &models.StackTemplate{
		ID:          id,
		Name:        name,
		Description: "test template",
		Category:    "Full Stack",
		Version:     "1.0.0",
		OwnerID:     ownerID,
		IsPublished: published,
		CreatedAt:   time.Now().UTC(),
		UpdatedAt:   time.Now().UTC(),
	}
	require.NoError(t, repo.Create(context.Background(), tmpl))
	return tmpl
}

// ---- ListTemplates ----

// templateListResponse is the paginated envelope returned by ListTemplates.
type templateListResponse struct {
	Data     []TemplateListItem `json:"data"`
	Total    int64              `json:"total"`
	Page     int                `json:"page"`
	PageSize int                `json:"pageSize"`
}

func TestListTemplates(t *testing.T) {
	t.Parallel()

	t.Run("user sees only published templates", func(t *testing.T) {
		t.Parallel()
		repo := NewMockStackTemplateRepository()
		seedTemplate(t, repo, "t1", "Published One", "owner-1", true)
		seedTemplate(t, repo, "t2", "Draft Two", "owner-1", false)

		router := setupTemplateRouter(repo, NewMockTemplateChartConfigRepository(), NewMockStackDefinitionRepository(), NewMockChartConfigRepository(), "uid-1", "user")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/templates", nil)
		router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusOK, w.Code)
		var resp templateListResponse
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		assert.Len(t, resp.Data, 1)
		assert.Equal(t, "t1", resp.Data[0].ID)
		assert.Equal(t, int64(1), resp.Total)
		assert.Equal(t, 1, resp.Page)
		assert.Equal(t, 25, resp.PageSize)
	})

	t.Run("admin sees all templates", func(t *testing.T) {
		t.Parallel()
		repo := NewMockStackTemplateRepository()
		seedTemplate(t, repo, "t1", "Published One", "owner-1", true)
		seedTemplate(t, repo, "t2", "Draft Two", "owner-1", false)

		router := setupTemplateRouter(repo, NewMockTemplateChartConfigRepository(), NewMockStackDefinitionRepository(), NewMockChartConfigRepository(), "uid-1", "admin")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/templates", nil)
		router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusOK, w.Code)
		var resp templateListResponse
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		assert.Len(t, resp.Data, 2)
		assert.Equal(t, int64(2), resp.Total)
	})

	t.Run("devops sees all templates", func(t *testing.T) {
		t.Parallel()
		repo := NewMockStackTemplateRepository()
		seedTemplate(t, repo, "t1", "Published", "owner-1", true)
		seedTemplate(t, repo, "t2", "Draft", "owner-1", false)

		router := setupTemplateRouter(repo, NewMockTemplateChartConfigRepository(), NewMockStackDefinitionRepository(), NewMockChartConfigRepository(), "uid-1", "devops")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/templates", nil)
		router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusOK, w.Code)
		var resp templateListResponse
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		assert.Len(t, resp.Data, 2)
		assert.Equal(t, int64(2), resp.Total)
	})

	t.Run("custom page and pageSize", func(t *testing.T) {
		t.Parallel()
		repo := NewMockStackTemplateRepository()
		for i := 0; i < 5; i++ {
			seedTemplate(t, repo, fmt.Sprintf("t%d", i), fmt.Sprintf("Tmpl %d", i), "owner-1", true)
		}

		router := setupTemplateRouter(repo, NewMockTemplateChartConfigRepository(), NewMockStackDefinitionRepository(), NewMockChartConfigRepository(), "uid-1", "admin")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/templates?page=2&pageSize=2", nil)
		router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusOK, w.Code)
		var resp templateListResponse
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		assert.Len(t, resp.Data, 2)
		assert.Equal(t, int64(5), resp.Total)
		assert.Equal(t, 2, resp.Page)
		assert.Equal(t, 2, resp.PageSize)
	})

	t.Run("pageSize capped at 100", func(t *testing.T) {
		t.Parallel()
		repo := NewMockStackTemplateRepository()

		router := setupTemplateRouter(repo, NewMockTemplateChartConfigRepository(), NewMockStackDefinitionRepository(), NewMockChartConfigRepository(), "uid-1", "admin")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/templates?pageSize=999", nil)
		router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusOK, w.Code)
		var resp templateListResponse
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		assert.Equal(t, 100, resp.PageSize)
	})

	t.Run("repository error returns 500", func(t *testing.T) {
		t.Parallel()
		repo := NewMockStackTemplateRepository()
		repo.SetError(errInternal)

		router := setupTemplateRouter(repo, NewMockTemplateChartConfigRepository(), NewMockStackDefinitionRepository(), NewMockChartConfigRepository(), "uid-1", "user")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/templates", nil)
		router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusInternalServerError, w.Code)
	})
}

// ---- CreateTemplate ----

func TestCreateTemplate(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name       string
		body       string
		callerID   string
		setup      func(*MockStackTemplateRepository)
		wantStatus int
	}{
		{
			name:       "valid template",
			body:       `{"name":"My Stack","category":"Full Stack","version":"1.0.0"}`,
			callerID:   "owner-1",
			setup:      func(_ *MockStackTemplateRepository) {},
			wantStatus: http.StatusCreated,
		},
		{
			name:       "missing name returns 400",
			body:       `{"category":"Full Stack","version":"1.0.0"}`,
			callerID:   "owner-1",
			setup:      func(_ *MockStackTemplateRepository) {},
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "invalid JSON returns 400",
			body:       `{invalid`,
			callerID:   "owner-1",
			setup:      func(_ *MockStackTemplateRepository) {},
			wantStatus: http.StatusBadRequest,
		},
		{
			name:     "repository error returns 500",
			body:     `{"name":"My Stack","category":"Full Stack","version":"1.0.0"}`,
			callerID: "owner-1",
			setup: func(repo *MockStackTemplateRepository) {
				repo.SetError(errInternal)
			},
			wantStatus: http.StatusInternalServerError,
		},
	}

	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			repo := NewMockStackTemplateRepository()
			tt.setup(repo)
			router := setupTemplateRouter(repo, NewMockTemplateChartConfigRepository(), NewMockStackDefinitionRepository(), NewMockChartConfigRepository(), tt.callerID, "devops")

			w := httptest.NewRecorder()
			req, _ := http.NewRequest(http.MethodPost, "/api/v1/templates", bytes.NewBufferString(tt.body))
			req.Header.Set("Content-Type", "application/json")
			router.ServeHTTP(w, req)

			assert.Equal(t, tt.wantStatus, w.Code)
			if tt.wantStatus == http.StatusCreated {
				var resp models.StackTemplate
				require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
				assert.NotEmpty(t, resp.ID)
				assert.Equal(t, tt.callerID, resp.OwnerID)
			}
		})
	}
}

// TestCreateTemplate_WithInlineCharts locks the contract that POST
// /api/v1/templates accepts a `charts: [...]` array and persists every
// entry as a TemplateChartConfig in the same transaction. This is the
// behaviour stackctl's CreateTemplateRequest assumes and that seed scripts
// rely on — without this the array was being
// silently dropped by gin's bind, leaving a chartless template behind.
func TestCreateTemplate_WithInlineCharts(t *testing.T) {
	t.Parallel()

	body := `{
	  "name": "Inline Stack",
	  "category": "Full Stack",
	  "version": "1.0.0",
	  "default_branch": "main",
	  "charts": [
	    {"chart_name": "app-mysql", "chart_path": "/charts/mysql", "chart_version": "0.1.0", "deploy_order": 1, "required": true},
	    {"chart_name": "app-redis", "chart_path": "/charts/redis", "chart_version": "0.1.0", "deploy_order": 2, "required": true}
	  ]
	}`

	tmplRepo := NewMockStackTemplateRepository()
	chartRepo := NewMockTemplateChartConfigRepository()
	router := setupTemplateRouter(tmplRepo, chartRepo, NewMockStackDefinitionRepository(), NewMockChartConfigRepository(), "owner-1", "devops")

	w := httptest.NewRecorder()
	req, _ := http.NewRequest(http.MethodPost, "/api/v1/templates", bytes.NewBufferString(body))
	req.Header.Set("Content-Type", "application/json")
	router.ServeHTTP(w, req)

	require.Equal(t, http.StatusCreated, w.Code, "body=%s", w.Body.String())

	var resp TemplateDetailResponse
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
	assert.Equal(t, "Inline Stack", resp.Name)
	assert.NotEmpty(t, resp.ID)

	// Response body echoes the persisted charts back.
	require.Len(t, resp.Charts, 2)
	assert.Equal(t, "app-mysql", resp.Charts[0].ChartName)
	assert.Equal(t, resp.ID, resp.Charts[0].StackTemplateID, "chart must be stamped with new template ID")
	assert.NotEmpty(t, resp.Charts[0].ID, "chart ID must be assigned server-side")
	assert.Equal(t, "app-redis", resp.Charts[1].ChartName)

	// And the chart repo actually contains them — guards against future
	// refactors that satisfy the response but skip persistence.
	persisted, err := chartRepo.ListByTemplate(context.Background(), resp.ID)
	require.NoError(t, err)
	require.Len(t, persisted, 2, "both charts must be persisted under the new template ID")
}

// TestCreateTemplate_InvalidChartRollsBack ensures a bad chart in the
// payload fails the whole create — we don't leave a chartless template
// orphaned in the DB after rejecting the request.
func TestCreateTemplate_InvalidChartRollsBack(t *testing.T) {
	t.Parallel()

	// Second chart has chart_name="" which trips TemplateChartConfig.Validate.
	body := `{
	  "name": "Half-baked",
	  "category": "Full Stack",
	  "version": "1.0.0",
	  "charts": [
	    {"chart_name": "app-mysql", "chart_path": "/charts/mysql", "chart_version": "0.1.0", "deploy_order": 1},
	    {"chart_name": "", "chart_path": "/charts/bad", "chart_version": "0.1.0", "deploy_order": 2}
	  ]
	}`

	tmplRepo := NewMockStackTemplateRepository()
	chartRepo := NewMockTemplateChartConfigRepository()
	router := setupTemplateRouter(tmplRepo, chartRepo, NewMockStackDefinitionRepository(), NewMockChartConfigRepository(), "owner-1", "devops")

	w := httptest.NewRecorder()
	req, _ := http.NewRequest(http.MethodPost, "/api/v1/templates", bytes.NewBufferString(body))
	req.Header.Set("Content-Type", "application/json")
	router.ServeHTTP(w, req)

	assert.Equal(t, http.StatusBadRequest, w.Code)
	assert.Contains(t, w.Body.String(), "charts[1]")

	// No template should have been written — we validate every chart before
	// opening the transaction.
	templates, err := tmplRepo.List(context.Background())
	require.NoError(t, err)
	assert.Empty(t, templates, "no template must be persisted when a chart fails validation")
}

// ---- GetTemplate ----

func TestGetTemplate(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name       string
		id         string
		setup      func(*MockStackTemplateRepository)
		wantStatus int
	}{
		{
			name: "found template",
			id:   "t1",
			setup: func(repo *MockStackTemplateRepository) {
				seedTemplate(t, repo, "t1", "My Template", "owner-1", true)
			},
			wantStatus: http.StatusOK,
		},
		{
			name:       "not found returns 404",
			id:         "missing-id",
			setup:      func(_ *MockStackTemplateRepository) {},
			wantStatus: http.StatusNotFound,
		},
	}

	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			repo := NewMockStackTemplateRepository()
			tt.setup(repo)
			router := setupTemplateRouter(repo, NewMockTemplateChartConfigRepository(), NewMockStackDefinitionRepository(), NewMockChartConfigRepository(), "uid-1", "user")

			w := httptest.NewRecorder()
			req, _ := http.NewRequest(http.MethodGet, "/api/v1/templates/"+tt.id, nil)
			router.ServeHTTP(w, req)

			assert.Equal(t, tt.wantStatus, w.Code)
		})
	}

	t.Run("response is flat with charts array", func(t *testing.T) {
		t.Parallel()
		repo := NewMockStackTemplateRepository()
		seedTemplate(t, repo, "t1", "My Template", "owner-1", true)
		chartRepo := NewMockTemplateChartConfigRepository()
		require.NoError(t, chartRepo.Create(context.Background(), &models.TemplateChartConfig{
			ID:              "tc1",
			StackTemplateID: "t1",
			ChartName:       "backend",
		}))

		router := setupTemplateRouter(repo, chartRepo, NewMockStackDefinitionRepository(), NewMockChartConfigRepository(), "uid-1", "user")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/templates/t1", nil)
		router.ServeHTTP(w, req)

		require.Equal(t, http.StatusOK, w.Code)
		var resp TemplateDetailResponse
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		assert.Equal(t, "t1", resp.ID)
		assert.Equal(t, "My Template", resp.Name)
		assert.Len(t, resp.Charts, 1)
		assert.Equal(t, "backend", resp.Charts[0].ChartName)
	})

	t.Run("response has empty array not null when no charts", func(t *testing.T) {
		t.Parallel()
		repo := NewMockStackTemplateRepository()
		seedTemplate(t, repo, "t2", "Empty Template", "owner-1", false)

		router := setupTemplateRouter(repo, NewMockTemplateChartConfigRepository(), NewMockStackDefinitionRepository(), NewMockChartConfigRepository(), "uid-1", "user")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/v1/templates/t2", nil)
		router.ServeHTTP(w, req)

		require.Equal(t, http.StatusOK, w.Code)
		assert.Contains(t, w.Body.String(), `"charts":[]`)
	})
}

// ---- UpdateTemplate ----

func TestUpdateTemplate(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name       string
		id         string
		body       string
		setup      func(*MockStackTemplateRepository)
		wantStatus int
	}{
		{
			name: "valid update",
			id:   "t1",
			body: `{"name":"Updated Name","version":"2.0.0","category":"Backend Only"}`,
			setup: func(repo *MockStackTemplateRepository) {
				seedTemplate(t, repo, "t1", "Old Name", "owner-1", false)
			},
			wantStatus: http.StatusOK,
		},
		{
			name:       "not found returns 404",
			id:         "missing",
			body:       `{"name":"X","version":"1.0.0","category":"Custom"}`,
			setup:      func(_ *MockStackTemplateRepository) {},
			wantStatus: http.StatusNotFound,
		},
		{
			name: "invalid JSON returns 400",
			id:   "t1",
			body: `{invalid`,
			setup: func(repo *MockStackTemplateRepository) {
				seedTemplate(t, repo, "t1", "My Template", "owner-1", false)
			},
			wantStatus: http.StatusBadRequest,
		},
	}

	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			repo := NewMockStackTemplateRepository()
			tt.setup(repo)
			router := setupTemplateRouter(repo, NewMockTemplateChartConfigRepository(), NewMockStackDefinitionRepository(), NewMockChartConfigRepository(), "owner-1", "devops")

			w := httptest.NewRecorder()
			req, _ := http.NewRequest(http.MethodPut, "/api/v1/templates/"+tt.id, bytes.NewBufferString(tt.body))
			req.Header.Set("Content-Type", "application/json")
			router.ServeHTTP(w, req)

			assert.Equal(t, tt.wantStatus, w.Code)
		})
	}
}

// ---- DeleteTemplate ----

func TestDeleteTemplate(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name       string
		id         string
		setup      func(*MockStackTemplateRepository)
		wantStatus int
	}{
		{
			name: "deletes existing template",
			id:   "t1",
			setup: func(repo *MockStackTemplateRepository) {
				seedTemplate(t, repo, "t1", "My Template", "owner-1", false)
			},
			wantStatus: http.StatusNoContent,
		},
		{
			name:       "not found returns 404",
			id:         "missing",
			setup:      func(_ *MockStackTemplateRepository) {},
			wantStatus: http.StatusNotFound,
		},
	}

	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			repo := NewMockStackTemplateRepository()
			tt.setup(repo)
			router := setupTemplateRouter(repo, NewMockTemplateChartConfigRepository(), NewMockStackDefinitionRepository(), NewMockChartConfigRepository(), "owner-1", "devops")

			w := httptest.NewRecorder()
			req, _ := http.NewRequest(http.MethodDelete, "/api/v1/templates/"+tt.id, nil)
			router.ServeHTTP(w, req)

			assert.Equal(t, tt.wantStatus, w.Code)
		})
	}
}

// ---- PublishTemplate ----

func TestPublishTemplate(t *testing.T) {
	t.Parallel()

	t.Run("publishes existing template", func(t *testing.T) {
		t.Parallel()
		repo := NewMockStackTemplateRepository()
		seedTemplate(t, repo, "t1", "My Template", "owner-1", false)

		router := setupTemplateRouter(repo, NewMockTemplateChartConfigRepository(), NewMockStackDefinitionRepository(), NewMockChartConfigRepository(), "owner-1", "devops")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodPost, "/api/v1/templates/t1/publish", nil)
		router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusOK, w.Code)
		var resp models.StackTemplate
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		assert.True(t, resp.IsPublished)
	})

	t.Run("not found returns 404", func(t *testing.T) {
		t.Parallel()
		repo := NewMockStackTemplateRepository()
		router := setupTemplateRouter(repo, NewMockTemplateChartConfigRepository(), NewMockStackDefinitionRepository(), NewMockChartConfigRepository(), "owner-1", "devops")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodPost, "/api/v1/templates/missing/publish", nil)
		router.ServeHTTP(w, req)
		assert.Equal(t, http.StatusNotFound, w.Code)
	})
}

// ---- UnpublishTemplate ----

func TestUnpublishTemplate(t *testing.T) {
	t.Parallel()

	t.Run("unpublishes existing template", func(t *testing.T) {
		t.Parallel()
		repo := NewMockStackTemplateRepository()
		seedTemplate(t, repo, "t1", "My Template", "owner-1", true)

		router := setupTemplateRouter(repo, NewMockTemplateChartConfigRepository(), NewMockStackDefinitionRepository(), NewMockChartConfigRepository(), "owner-1", "devops")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodPost, "/api/v1/templates/t1/unpublish", nil)
		router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusOK, w.Code)
		var resp models.StackTemplate
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		assert.False(t, resp.IsPublished)
	})

	t.Run("not found returns 404", func(t *testing.T) {
		t.Parallel()
		repo := NewMockStackTemplateRepository()
		router := setupTemplateRouter(repo, NewMockTemplateChartConfigRepository(), NewMockStackDefinitionRepository(), NewMockChartConfigRepository(), "owner-1", "devops")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodPost, "/api/v1/templates/missing/unpublish", nil)
		router.ServeHTTP(w, req)
		assert.Equal(t, http.StatusNotFound, w.Code)
	})
}

// ---- InstantiateTemplate ----

func TestInstantiateTemplate(t *testing.T) {
	t.Parallel()

	t.Run("creates definition from template", func(t *testing.T) {
		t.Parallel()
		tmplRepo := NewMockStackTemplateRepository()
		chartRepo := NewMockTemplateChartConfigRepository()
		defRepo := NewMockStackDefinitionRepository()
		ccRepo := NewMockChartConfigRepository()

		seedTemplate(t, tmplRepo, "t1", "My Template", "owner-1", true)
		// Add a chart to the template so it gets copied.
		require.NoError(t, chartRepo.Create(context.Background(), &models.TemplateChartConfig{
			ID:              "c1",
			StackTemplateID: "t1",
			ChartName:       "my-service",
			RepositoryURL:   "https://charts.example.com",
		}))

		router := setupTemplateRouter(tmplRepo, chartRepo, defRepo, ccRepo, "uid-1", "user")
		body := `{"name":"my-def","description":"my stack"}`
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodPost, "/api/v1/templates/t1/instantiate", bytes.NewBufferString(body))
		req.Header.Set("Content-Type", "application/json")
		router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusCreated, w.Code)
		var resp DefinitionWithChartsResponse
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		assert.Equal(t, "my-def", resp.Name)
		assert.Equal(t, "t1", resp.SourceTemplateID)
		assert.Equal(t, "uid-1", resp.OwnerID)

		// Verify that created chart configs are returned (non-empty).
		assert.Len(t, resp.Charts, 1, "response should contain the copied chart config")
		assert.Equal(t, "my-service", resp.Charts[0].ChartName)
		assert.Equal(t, resp.ID, resp.Charts[0].StackDefinitionID)
	})

	t.Run("template not found returns 404", func(t *testing.T) {
		t.Parallel()
		router := setupTemplateRouter(
			NewMockStackTemplateRepository(),
			NewMockTemplateChartConfigRepository(),
			NewMockStackDefinitionRepository(),
			NewMockChartConfigRepository(),
			"uid-1", "user",
		)
		body := `{"name":"my-def"}`
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodPost, "/api/v1/templates/missing/instantiate", bytes.NewBufferString(body))
		req.Header.Set("Content-Type", "application/json")
		router.ServeHTTP(w, req)
		assert.Equal(t, http.StatusNotFound, w.Code)
	})

	// Two charts, "db" required by the template (#829).
	setupExclude := func(t *testing.T) (http.Handler, *MockStackDefinitionRepository) {
		tmplRepo := NewMockStackTemplateRepository()
		chartRepo := NewMockTemplateChartConfigRepository()
		defRepo := NewMockStackDefinitionRepository()
		seedTemplate(t, tmplRepo, "t1", "My Template", "owner-1", true)
		require.NoError(t, chartRepo.Create(context.Background(), &models.TemplateChartConfig{
			ID: "c1", StackTemplateID: "t1", ChartName: "my-service", DeployOrder: 1,
		}))
		require.NoError(t, chartRepo.Create(context.Background(), &models.TemplateChartConfig{
			ID: "c2", StackTemplateID: "t1", ChartName: "db", DeployOrder: 2, Required: true,
		}))
		return setupTemplateRouter(tmplRepo, chartRepo, defRepo, NewMockChartConfigRepository(), "uid-1", "user"), defRepo
	}
	instantiate := func(router http.Handler, body string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodPost, "/api/v1/templates/t1/instantiate", bytes.NewBufferString(body))
		req.Header.Set("Content-Type", "application/json")
		router.ServeHTTP(w, req)
		return w
	}

	t.Run("excluded_charts leaves those charts out", func(t *testing.T) {
		t.Parallel()
		router, _ := setupExclude(t)
		w := instantiate(router, `{"name":"my-def","excluded_charts":["my-service","not-in-release"]}`)

		require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
		var resp DefinitionWithChartsResponse
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		require.Len(t, resp.Charts, 1)
		assert.Equal(t, "db", resp.Charts[0].ChartName)
	})

	t.Run("excluding a required chart returns 400 and creates nothing", func(t *testing.T) {
		t.Parallel()
		router, defRepo := setupExclude(t)
		w := instantiate(router, `{"name":"my-def","excluded_charts":["db"]}`)

		assert.Equal(t, http.StatusBadRequest, w.Code)
		assert.Contains(t, w.Body.String(), `Chart \"db\" is required by the template`)
		defs, err := defRepo.List(context.Background())
		require.NoError(t, err)
		assert.Empty(t, defs)
	})

	t.Run("missing name returns 400", func(t *testing.T) {
		t.Parallel()
		tmplRepo := NewMockStackTemplateRepository()
		seedTemplate(t, tmplRepo, "t1", "My Template", "owner-1", true)

		router := setupTemplateRouter(tmplRepo, NewMockTemplateChartConfigRepository(), NewMockStackDefinitionRepository(), NewMockChartConfigRepository(), "uid-1", "user")
		body := `{"description":"missing name"}`
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodPost, "/api/v1/templates/t1/instantiate", bytes.NewBufferString(body))
		req.Header.Set("Content-Type", "application/json")
		router.ServeHTTP(w, req)
		assert.Equal(t, http.StatusBadRequest, w.Code)
	})
}

// ---- CloneTemplate ----

func TestCloneTemplate(t *testing.T) {
	t.Parallel()

	t.Run("clones existing template", func(t *testing.T) {
		t.Parallel()
		tmplRepo := NewMockStackTemplateRepository()
		chartRepo := NewMockTemplateChartConfigRepository()
		seedTemplate(t, tmplRepo, "t1", "Original", "owner-1", true)
		require.NoError(t, chartRepo.Create(context.Background(), &models.TemplateChartConfig{
			ID:              "c1",
			StackTemplateID: "t1",
			ChartName:       "frontend",
		}))

		router := setupTemplateRouter(tmplRepo, chartRepo, NewMockStackDefinitionRepository(), NewMockChartConfigRepository(), "uid-2", "devops")
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodPost, "/api/v1/templates/t1/clone", nil)
		router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusCreated, w.Code)
		var resp models.StackTemplate
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		assert.NotEqual(t, "t1", resp.ID, "clone should have a new ID")
		assert.False(t, resp.IsPublished, "clone should start as unpublished")
		assert.Equal(t, "uid-2", resp.OwnerID, "clone owner should be the caller")
	})

	nameTests := []struct {
		name     string
		body     string
		wantCode int
		wantName string
	}{
		{name: "no body uses default name", body: "", wantCode: http.StatusCreated, wantName: "Original (Copy)"},
		{name: "empty object uses default name", body: `{}`, wantCode: http.StatusCreated, wantName: "Original (Copy)"},
		{name: "name from body", body: `{"name":"retest-template"}`, wantCode: http.StatusCreated, wantName: "retest-template"},
		{name: "name is trimmed", body: `{"name":"  spaced  "}`, wantCode: http.StatusCreated, wantName: "spaced"},
		{name: "empty name is rejected", body: `{"name":"   "}`, wantCode: http.StatusBadRequest},
		{name: "invalid JSON is rejected", body: `{"name":`, wantCode: http.StatusBadRequest},
	}
	for _, tt := range nameTests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			tmplRepo := NewMockStackTemplateRepository()
			seedTemplate(t, tmplRepo, "t1", "Original", "owner-1", true)
			router := setupTemplateRouter(tmplRepo, NewMockTemplateChartConfigRepository(), NewMockStackDefinitionRepository(), NewMockChartConfigRepository(), "uid-2", "devops")

			w := httptest.NewRecorder()
			var req *http.Request
			if tt.body == "" {
				req, _ = http.NewRequest(http.MethodPost, "/api/v1/templates/t1/clone", nil)
			} else {
				req, _ = http.NewRequest(http.MethodPost, "/api/v1/templates/t1/clone", bytes.NewBufferString(tt.body))
				req.Header.Set("Content-Type", "application/json")
			}
			router.ServeHTTP(w, req)

			require.Equal(t, tt.wantCode, w.Code, w.Body.String())
			if tt.wantCode != http.StatusCreated {
				return
			}
			var resp models.StackTemplate
			require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
			assert.Equal(t, tt.wantName, resp.Name)
			stored, err := tmplRepo.FindByID(context.Background(), resp.ID)
			require.NoError(t, err)
			assert.Equal(t, tt.wantName, stored.Name)
		})
	}

	t.Run("template not found returns 404", func(t *testing.T) {
		t.Parallel()
		router := setupTemplateRouter(
			NewMockStackTemplateRepository(),
			NewMockTemplateChartConfigRepository(),
			NewMockStackDefinitionRepository(),
			NewMockChartConfigRepository(),
			"uid-1", "devops",
		)
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodPost, "/api/v1/templates/missing/clone", nil)
		router.ServeHTTP(w, req)
		assert.Equal(t, http.StatusNotFound, w.Code)
	})
}

// TestListTemplates_ChartCount checks chart_count on the template list (#826):
// one batch count, 0 for a template without charts, and a failed count keeps
// the list without chart_count (-1 below).
func TestListTemplates_ChartCount(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name     string
		countErr error
		want     map[string]int
	}{
		{name: "counts per template", want: map[string]int{"t1": 2, "t2": 0}},
		{name: "failed count keeps the list", countErr: fmt.Errorf("db down"), want: map[string]int{"t1": -1, "t2": -1}},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			gin.SetMode(gin.TestMode)
			tmplRepo := NewMockStackTemplateRepository()
			seedTemplate(t, tmplRepo, "t1", "With charts", "uid-1", true)
			seedTemplate(t, tmplRepo, "t2", "No charts", "uid-1", true)
			charts := NewMockTemplateChartConfigRepository()
			for _, id := range []string{"c1", "c2"} {
				require.NoError(t, charts.Create(context.Background(), &models.TemplateChartConfig{ID: id, StackTemplateID: "t1", ChartName: id}))
			}
			if tt.countErr != nil {
				charts.SetError(tt.countErr)
			}
			h := NewTemplateHandler(tmplRepo, charts, NewMockStackDefinitionRepository(), NewMockChartConfigRepository())
			r := gin.New()
			r.Use(injectAuthContext("uid-1", "admin"))
			r.GET("/api/v1/templates", h.ListTemplates)

			w := httptest.NewRecorder()
			r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/templates", nil))

			require.Equal(t, http.StatusOK, w.Code, w.Body.String())
			var resp templateListResponse
			require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
			got := map[string]int{}
			for _, item := range resp.Data {
				got[item.ID] = -1
				if item.ChartCount != nil {
					got[item.ID] = *item.ChartCount
				}
			}
			assert.Equal(t, tt.countErr == nil, strings.Contains(w.Body.String(), `"chart_count"`))
			assert.Equal(t, tt.want, got)
		})
	}
}

// TestGetTemplate_DefinitionCount checks definition_count on the template page
// (#827): the count of definitions made from the template, and no count when
// the count fails.
func TestGetTemplate_DefinitionCount(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name     string
		id       string
		countErr error
		want     int // -1: no definition_count in the response
	}{
		{name: "counts the definitions", id: "t1", want: 2},
		{name: "0 without definitions", id: "t2", want: 0},
		{name: "failed count leaves it out", id: "t1", countErr: fmt.Errorf("db down"), want: -1},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			repo := NewMockStackTemplateRepository()
			seedTemplate(t, repo, "t1", "Used", "owner-1", true)
			seedTemplate(t, repo, "t2", "Unused", "owner-1", true)
			defs := NewMockStackDefinitionRepository()
			for _, id := range []string{"d1", "d2"} {
				require.NoError(t, defs.Create(context.Background(), &models.StackDefinition{ID: id, Name: id, OwnerID: "owner-1", SourceTemplateID: "t1"}))
			}
			if tt.countErr != nil {
				defs.SetError(tt.countErr)
			}
			router := setupTemplateRouter(repo, NewMockTemplateChartConfigRepository(), defs, NewMockChartConfigRepository(), "uid-1", "user")

			w := httptest.NewRecorder()
			req, _ := http.NewRequest(http.MethodGet, "/api/v1/templates/"+tt.id, nil)
			router.ServeHTTP(w, req)

			require.Equal(t, http.StatusOK, w.Code, w.Body.String())
			var resp TemplateDetailResponse
			require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
			got := -1
			if resp.DefinitionCount != nil {
				got = *resp.DefinitionCount
			}
			assert.Equal(t, tt.want, got)
		})
	}
}
