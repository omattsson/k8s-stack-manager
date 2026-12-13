package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"backend/internal/models"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// writeAfterRead runs a concurrent write of columns once, right after the
// first read of the instance by the handler.
func writeAfterRead(t *testing.T, f *writeCtxFixture, id string, change func(*models.StackInstance), columns ...string) *bool {
	t.Helper()
	var once sync.Once
	fired := new(bool)
	f.inst.setHook(func(point string, _ context.Context) {
		if point != "after:FindByID" {
			return
		}
		once.Do(func() {
			inst, err := f.inst.MockStackInstanceRepository.FindByID(context.Background(), id)
			require.NoError(t, err)
			change(inst)
			require.NoError(t, f.inst.MockStackInstanceRepository.UpdateColumns(context.Background(), inst, columns...))
			*fired = true
		})
	})
	return fired
}

// A user edit writes only its own columns, so a concurrent write of another
// column survives (#869).
func TestInstanceUserWrites_KeepAConcurrentWrite(t *testing.T) {
	t.Parallel()
	setStatus := func(s string) func(*models.StackInstance) {
		return func(i *models.StackInstance) { i.Status = s }
	}
	rename := func(i *models.StackInstance) { i.Name = "renamed" }
	later := time.Now().UTC().Add(10 * time.Hour).Truncate(time.Second)
	setExpiry := func(at time.Time) func(*models.StackInstance) {
		return func(i *models.StackInstance) { i.ExpiresAt = &at }
	}

	tests := []struct {
		change     func(*models.StackInstance)
		check      func(t *testing.T, f *writeCtxFixture, w *httptest.ResponseRecorder)
		name       string
		method     string
		path       string
		body       string
		id         string
		column     string
		wantStatus int
	}{
		{
			name: "update keeps a finalize", method: http.MethodPut, path: "/api/v1/stack-instances/draft-1",
			body: `{"branch":"feature-x"}`, id: "draft-1", change: setStatus(models.StackStatusRunning), column: "status",
			wantStatus: http.StatusOK,
			check: func(t *testing.T, f *writeCtxFixture, w *httptest.ResponseRecorder) {
				got := f.instance(t, "draft-1")
				assert.Equal(t, "feature-x", got.Branch)
				assert.Equal(t, models.StackStatusRunning, got.Status)
				assert.Equal(t, models.StackStatusRunning, responseInstance(t, w).Status, "the response shows the stored status")
			},
		},
		{
			name: "extend keeps a finalize", method: http.MethodPost, path: "/api/v1/stack-instances/ttl-1/extend",
			body: `{"minutes":30}`, id: "ttl-1", change: setStatus(models.StackStatusStopped), column: "status",
			wantStatus: http.StatusOK,
			check: func(t *testing.T, f *writeCtxFixture, w *httptest.ResponseRecorder) {
				got := f.instance(t, "ttl-1")
				require.NotNil(t, got.ExpiresAt)
				assert.True(t, got.ExpiresAt.After(time.Now().Add(55*time.Minute)), "the expiry moved: %s", got.ExpiresAt)
				assert.Equal(t, models.StackStatusStopped, got.Status)
				assert.Equal(t, models.StackStatusStopped, responseInstance(t, w).Status, "the response shows the stored status")
			},
		},
		{
			name: "branch update keeps a concurrent extend", method: http.MethodPut, path: "/api/v1/stack-instances/ttl-1",
			body: `{"branch":"feature-x"}`, id: "ttl-1", change: setExpiry(later), column: "expires_at",
			wantStatus: http.StatusOK,
			check: func(t *testing.T, f *writeCtxFixture, _ *httptest.ResponseRecorder) {
				got := f.instance(t, "ttl-1")
				assert.Equal(t, "feature-x", got.Branch)
				require.NotNil(t, got.ExpiresAt)
				assert.True(t, got.ExpiresAt.Equal(later), "the extend survives: %s", got.ExpiresAt)
			},
		},
		{
			name: "extend keeps a concurrent TTL change", method: http.MethodPost, path: "/api/v1/stack-instances/ttl-1/extend",
			body: `{"minutes":30}`, id: "ttl-1", change: func(i *models.StackInstance) { i.TTLMinutes = 120 }, column: "ttl_minutes",
			wantStatus: http.StatusOK,
			check: func(t *testing.T, f *writeCtxFixture, _ *httptest.ResponseRecorder) {
				assert.Equal(t, 120, f.instance(t, "ttl-1").TTLMinutes)
			},
		},
		{
			name: "deploy keeps a rename", method: http.MethodPost, path: "/api/v1/stack-instances/draft-1/deploy",
			id: "draft-1", change: rename, column: "name", wantStatus: http.StatusAccepted,
			check: func(t *testing.T, f *writeCtxFixture, _ *httptest.ResponseRecorder) {
				got := f.instance(t, "draft-1")
				assert.Equal(t, "renamed", got.Name)
				assert.NotNil(t, got.ExpiresAt, "the TTL expiry is written")
			},
		},
		{
			name: "bulk deploy keeps a rename", method: http.MethodPost, path: "/api/v1/stack-instances/bulk/deploy",
			body: `{"instance_ids":["draft-1"]}`, id: "draft-1", change: rename, column: "name", wantStatus: http.StatusOK,
			check: func(t *testing.T, f *writeCtxFixture, w *httptest.ResponseRecorder) {
				results := bulkResults(t, w)
				require.Len(t, results, 1)
				assert.Equal(t, "success", results[0].Status, results[0].Error)
				got := f.instance(t, "draft-1")
				assert.Equal(t, "renamed", got.Name)
				assert.NotNil(t, got.ExpiresAt, "the TTL expiry is written")
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			f := newWriteCtxFixture(t)
			fired := writeAfterRead(t, f, tt.id, tt.change, tt.column)
			req, _ := liveRequest(t, tt.method, tt.path, tt.body)
			w := httptest.NewRecorder()

			f.router.ServeHTTP(w, req)

			require.Equal(t, tt.wantStatus, w.Code, w.Body.String())
			require.True(t, *fired, "the concurrent write ran")
			tt.check(t, f, w)
		})
	}
}

// failFirstInstanceWrite fails the first instance write of the request and
// lets later writes pass.
func failFirstInstanceWrite(f *writeCtxFixture) {
	var once sync.Once
	f.inst.setHook(func(point string, _ context.Context) {
		switch point {
		case "before:Update", "before:UpdateColumns":
			once.Do(func() {
				f.inst.MockStackInstanceRepository.mu.Lock()
				f.inst.err = errors.New("db down")
				f.inst.MockStackInstanceRepository.mu.Unlock()
			})
		case "after:Update", "after:UpdateColumns":
			f.inst.MockStackInstanceRepository.mu.Lock()
			f.inst.err = nil
			f.inst.MockStackInstanceRepository.mu.Unlock()
		}
	})
}

// A deploy whose TTL restart cannot be written does not start: the reaper
// would stop the instance at the old expiry (#869).
func TestDeploy_FailedTTLRestartStopsTheDeploy(t *testing.T) {
	t.Parallel()
	t.Run("deploy", func(t *testing.T) {
		t.Parallel()
		f := newWriteCtxFixture(t)
		failFirstInstanceWrite(f)
		req, _ := liveRequest(t, http.MethodPost, "/api/v1/stack-instances/draft-1/deploy", "")
		w := httptest.NewRecorder()

		f.router.ServeHTTP(w, req)

		assert.Equal(t, http.StatusInternalServerError, w.Code, w.Body.String())
		assert.Empty(t, f.logActions(t, "draft-1"))
	})
	t.Run("bulk deploy", func(t *testing.T) {
		t.Parallel()
		f := newWriteCtxFixture(t)
		failFirstInstanceWrite(f)
		req, _ := liveRequest(t, http.MethodPost, "/api/v1/stack-instances/bulk/deploy", `{"instance_ids":["draft-1"]}`)
		w := httptest.NewRecorder()

		f.router.ServeHTTP(w, req)

		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		results := bulkResults(t, w)
		require.Len(t, results, 1)
		assert.Equal(t, "error", results[0].Status)
		assert.Empty(t, f.logActions(t, "draft-1"))
	})
}

// A deploy of an instance that was deleted after the read answers 404.
func TestDeploy_InstanceDeletedAfterReadIsNotFound(t *testing.T) {
	t.Parallel()
	f := newWriteCtxFixture(t)
	var once sync.Once
	f.inst.setHook(func(point string, _ context.Context) {
		if point == "after:FindByID" {
			once.Do(func() {
				require.NoError(t, f.inst.MockStackInstanceRepository.Delete(context.Background(), "draft-1"))
			})
		}
	})
	req, _ := liveRequest(t, http.MethodPost, "/api/v1/stack-instances/draft-1/deploy", "")
	w := httptest.NewRecorder()

	f.router.ServeHTTP(w, req)

	assert.Equal(t, http.StatusNotFound, w.Code, w.Body.String())
}

func responseInstance(t *testing.T, w *httptest.ResponseRecorder) models.StackInstance {
	t.Helper()
	var inst models.StackInstance
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &inst))
	return inst
}

// A PUT that changes nothing writes nothing, returns the stored row and
// writes no audit entry.
func TestUpdateInstance_NoChangeWritesNothing(t *testing.T) {
	t.Parallel()
	f := newWriteCtxFixture(t)
	writeAfterRead(t, f, "draft-1", func(i *models.StackInstance) { i.Status = models.StackStatusRunning }, "status")
	req, _ := liveRequest(t, http.MethodPut, "/api/v1/stack-instances/draft-1", `{"name":"draft-1","branch":"master"}`)
	w := httptest.NewRecorder()

	f.router.ServeHTTP(w, req)

	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	stored := f.instance(t, "draft-1")
	got := responseInstance(t, w)
	assert.True(t, got.UpdatedAt.Equal(stored.UpdatedAt), "updated_at is the stored value")
	assert.Equal(t, models.StackStatusRunning, got.Status, "the response shows the stored status")
	// Not WaitAuditWrites: it closes the global tracker and deadlocks the
	// parallel login tests that block their audit write.
	assert.Never(t, func() bool {
		logs, err := f.audit.List(context.Background(), models.AuditLogFilters{})
		return err != nil || len(logs.Data) > 0
	}, 200*time.Millisecond, 10*time.Millisecond, "no audit entry")
}
