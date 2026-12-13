package ttl

import (
	"context"
	"sync"
	"testing"
	"time"

	"backend/internal/hooks"
	"backend/internal/models"
	testhelpers "backend/internal/test"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type mockInstanceRepo struct {
	mu    sync.RWMutex
	items map[string]*models.StackInstance
	err   error
}

func newMockInstanceRepo() *mockInstanceRepo {
	return &mockInstanceRepo{items: make(map[string]*models.StackInstance)}
}

func (m *mockInstanceRepo) Create(ctx context.Context, i *models.StackInstance) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.items[i.ID] = i
	return nil
}

func (m *mockInstanceRepo) FindByID(ctx context.Context, id string) (*models.StackInstance, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	i, ok := m.items[id]
	if !ok {
		return nil, nil
	}
	cp := *i
	return &cp, nil
}

func (m *mockInstanceRepo) FindByNamespace(ctx context.Context, _ string) (*models.StackInstance, error) {
	return nil, ctx.Err()
}

func (m *mockInstanceRepo) NamespaceShared(context.Context, string, string) (bool, error) {
	return false, nil
}

func (m *mockInstanceRepo) Update(ctx context.Context, i *models.StackInstance) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	m.items[i.ID] = i
	return nil
}

func (m *mockInstanceRepo) UpdateColumns(ctx context.Context, inst *models.StackInstance, columns ...string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	return testhelpers.UpdateInstanceColumns(m.items, inst, columns)
}

func (m *mockInstanceRepo) Delete(ctx context.Context, _ string) error { return ctx.Err() }

func (m *mockInstanceRepo) List(ctx context.Context) ([]models.StackInstance, error) {
	return nil, ctx.Err()
}

func (m *mockInstanceRepo) ListByOwner(ctx context.Context, _ string) ([]models.StackInstance, error) {
	return nil, ctx.Err()
}

func (m *mockInstanceRepo) FindByCluster(ctx context.Context, _ string) ([]models.StackInstance, error) {
	return nil, ctx.Err()
}

func (m *mockInstanceRepo) CountForInstanceLimit(ctx context.Context, _ string, _ string, _ bool) (int, error) {
	return 0, ctx.Err()
}

func (m *mockInstanceRepo) ListPaged(ctx context.Context, _ models.StackInstanceFilter, _, _ int) ([]models.StackInstance, int, error) {
	return nil, 0, ctx.Err()
}
func (m *mockInstanceRepo) CountAll(ctx context.Context) (int, error) { return 0, ctx.Err() }
func (m *mockInstanceRepo) CountByStatus(ctx context.Context, _ string) (int, error) {
	return 0, ctx.Err()
}
func (m *mockInstanceRepo) ExistsByDefinitionAndStatus(ctx context.Context, _, _ string) (bool, error) {
	return false, ctx.Err()
}
func (m *mockInstanceRepo) CountByDefinitionIDs(ctx context.Context, _ []string) (map[string]int, error) {
	return nil, ctx.Err()
}
func (m *mockInstanceRepo) CountByOwnerIDs(ctx context.Context, _ []string) (map[string]int, error) {
	return nil, ctx.Err()
}
func (m *mockInstanceRepo) ListIDsByDefinitionIDs(ctx context.Context, _ []string) (map[string][]string, error) {
	return nil, ctx.Err()
}
func (m *mockInstanceRepo) ListIDsByOwnerIDs(ctx context.Context, _ []string) (map[string][]string, error) {
	return nil, ctx.Err()
}

func (m *mockInstanceRepo) FindByName(ctx context.Context, _ string) ([]models.StackInstance, error) {
	return nil, ctx.Err()
}

func (m *mockInstanceRepo) ListExpired(ctx context.Context) ([]*models.StackInstance, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	now := time.Now()
	var out []*models.StackInstance
	for _, i := range m.items {
		if i.Status == models.StackStatusRunning && i.ExpiresAt != nil && i.ExpiresAt.Before(now) {
			cp := *i
			out = append(out, &cp)
		}
	}
	return out, nil
}

func (*mockInstanceRepo) FindByIDs(ctx context.Context, _ []string) (map[string]*models.StackInstance, error) {
	return nil, ctx.Err()
}

func (m *mockInstanceRepo) ListExpiringSoon(ctx context.Context, _ time.Duration) ([]*models.StackInstance, error) {
	return nil, ctx.Err()
}
func (*mockInstanceRepo) MarkExpiryWarned(ctx context.Context, _ string, _, _ time.Time) (bool, error) {
	return false, ctx.Err()
}
func (m *mockInstanceRepo) ListByStatus(ctx context.Context, _ string, _ int) ([]*models.StackInstance, error) {
	return nil, ctx.Err()
}

func (m *mockInstanceRepo) get(id string) *models.StackInstance {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.items[id]
}

type mockAuditRepo struct {
	mu   sync.Mutex
	logs []*models.AuditLog
}

func (m *mockAuditRepo) Create(ctx context.Context, log *models.AuditLog) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.logs = append(m.logs, log)
	return nil
}

func (m *mockAuditRepo) List(_ context.Context, _ models.AuditLogFilters) (*models.AuditLogResult, error) {
	return &models.AuditLogResult{}, nil
}

func (m *mockAuditRepo) count() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.logs)
}

type mockHub struct {
	mu       sync.Mutex
	messages [][]byte
}

func (m *mockHub) Broadcast(msg []byte) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.messages = append(m.messages, msg)
}

func (m *mockHub) count() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.messages)
}

func TestReaper_ExpiredInstancesGetStopped(t *testing.T) {
	t.Parallel()

	repo := newMockInstanceRepo()
	auditRepo := &mockAuditRepo{}
	hub := &mockHub{}

	past := time.Now().Add(-10 * time.Minute)
	future := time.Now().Add(10 * time.Minute)

	expired := &models.StackInstance{
		ID:         "expired-1",
		Name:       "expired",
		Status:     models.StackStatusRunning,
		TTLMinutes: 60,
		ExpiresAt:  &past,
	}
	require.NoError(t, repo.Create(context.Background(), expired))

	active := &models.StackInstance{
		ID:         "active-1",
		Name:       "active",
		Status:     models.StackStatusRunning,
		TTLMinutes: 60,
		ExpiresAt:  &future,
	}
	require.NoError(t, repo.Create(context.Background(), active))

	alreadyStopped := &models.StackInstance{
		ID:         "stopped-1",
		Name:       "stopped",
		Status:     models.StackStatusStopped,
		TTLMinutes: 60,
		ExpiresAt:  &past,
	}
	require.NoError(t, repo.Create(context.Background(), alreadyStopped))

	reaper := NewReaper(repo, auditRepo, hub, nil, 50*time.Millisecond)
	go reaper.Start()
	time.Sleep(200 * time.Millisecond)
	reaper.Stop()

	got := repo.get("expired-1")
	assert.Equal(t, models.StackStatusStopped, got.Status)
	assert.Equal(t, "Expired (TTL)", got.ErrorMessage)
	// The cleanup condition stopped_days measures from StoppedAt.
	if assert.NotNil(t, got.StoppedAt) {
		assert.WithinDuration(t, time.Now(), *got.StoppedAt, 5*time.Second)
	}

	gotActive := repo.get("active-1")
	assert.Equal(t, models.StackStatusRunning, gotActive.Status)

	gotStopped := repo.get("stopped-1")
	assert.Equal(t, models.StackStatusStopped, gotStopped.Status)
	assert.Equal(t, "", gotStopped.ErrorMessage)

	assert.Equal(t, 1, auditRepo.count())
	assert.Equal(t, 1, hub.count())
	auditRepo.mu.Lock()
	assert.Equal(t, models.AuditAuthSystem, auditRepo.logs[0].AuthMethod)
	assert.Equal(t, "expired", auditRepo.logs[0].EntityName)
	auditRepo.mu.Unlock()
}

func TestReaper_NoExpiredInstances(t *testing.T) {
	t.Parallel()

	repo := newMockInstanceRepo()
	auditRepo := &mockAuditRepo{}

	future := time.Now().Add(10 * time.Minute)
	inst := &models.StackInstance{
		ID:         "active-1",
		Name:       "active",
		Status:     models.StackStatusRunning,
		TTLMinutes: 60,
		ExpiresAt:  &future,
	}
	require.NoError(t, repo.Create(context.Background(), inst))

	reaper := NewReaper(repo, auditRepo, nil, nil, 50*time.Millisecond)
	go reaper.Start()
	time.Sleep(200 * time.Millisecond)
	reaper.Stop()

	got := repo.get("active-1")
	assert.Equal(t, models.StackStatusRunning, got.Status)
	assert.Equal(t, 0, auditRepo.count())
}

func TestReaper_GracefulShutdown(t *testing.T) {
	t.Parallel()

	repo := newMockInstanceRepo()
	reaper := NewReaper(repo, nil, nil, nil, 1*time.Second)
	go reaper.Start()

	done := make(chan struct{})
	go func() {
		reaper.Stop()
		close(done)
	}()

	select {
	case <-done:
		// OK
	case <-time.After(2 * time.Second):
		t.Fatal("Reaper.Stop() did not return promptly")
	}
}

func TestReaper_NilOptionalDeps(t *testing.T) {
	t.Parallel()

	repo := newMockInstanceRepo()
	past := time.Now().Add(-10 * time.Minute)
	expired := &models.StackInstance{
		ID:         "expired-1",
		Name:       "expired",
		Status:     models.StackStatusRunning,
		TTLMinutes: 60,
		ExpiresAt:  &past,
	}
	require.NoError(t, repo.Create(context.Background(), expired))

	reaper := NewReaper(repo, nil, nil, nil, 50*time.Millisecond)
	go reaper.Start()
	time.Sleep(200 * time.Millisecond)
	reaper.Stop()

	got := repo.get("expired-1")
	assert.Equal(t, models.StackStatusStopped, got.Status)
}

func TestReaper_DoubleStopDoesNotPanic(t *testing.T) {
	t.Parallel()

	repo := newMockInstanceRepo()
	reaper := NewReaper(repo, nil, nil, nil, 1*time.Second)
	go reaper.Start()

	// First stop
	reaper.Stop()

	// Second stop should not panic or hang.
	done := make(chan struct{})
	go func() {
		reaper.Stop()
		close(done)
	}()

	select {
	case <-done:
		// OK
	case <-time.After(2 * time.Second):
		t.Fatal("Second Stop() call did not return promptly")
	}
}

func TestReaper_InitialCheckOnStart(t *testing.T) {
	t.Parallel()

	repo := newMockInstanceRepo()
	auditRepo := &mockAuditRepo{}
	hub := &mockHub{}

	past := time.Now().Add(-10 * time.Minute)
	expired := &models.StackInstance{
		ID:         "expired-init",
		Name:       "expired-init",
		Status:     models.StackStatusRunning,
		TTLMinutes: 60,
		ExpiresAt:  &past,
	}
	require.NoError(t, repo.Create(context.Background(), expired))

	// Use a very long interval so only the initial check fires.
	reaper := NewReaper(repo, auditRepo, hub, nil, 10*time.Minute)
	go reaper.Start()

	// Give Start() a moment to run the initial processExpired().
	time.Sleep(100 * time.Millisecond)
	reaper.Stop()

	got := repo.get("expired-init")
	assert.Equal(t, models.StackStatusStopped, got.Status)
	assert.Equal(t, "Expired (TTL)", got.ErrorMessage)
	assert.Equal(t, 1, auditRepo.count())
}

func (*mockInstanceRepo) CountByStatuses(ctx context.Context, statuses []string) (int, error) {
	return 0, ctx.Err()
}

// fakeStopper is an InstanceStopper that returns err.
type fakeStopper struct{ err error }

func (f fakeStopper) StopInstance(context.Context, *models.StackInstance) error { return f.err }

func TestReaper_NotifiesStackExpired(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name        string
		stopper     InstanceStopper
		noNotifier  bool
		fixedStop   bool
		wantCalls   int
		wantMessage string
	}{
		{
			name:        "stop through the deployer",
			stopper:     fakeStopper{},
			wantCalls:   1,
			wantMessage: `Stack "exp" expired after its TTL and is being stopped`,
		},
		{
			name:        "no stopper marks the instance stopped",
			stopper:     nil,
			wantCalls:   1,
			wantMessage: `Stack "exp" expired after its TTL and was stopped`,
		},
		{
			name:        "failed stop marks the instance stopped",
			stopper:     fakeStopper{err: assert.AnError},
			wantCalls:   1,
			wantMessage: `Stack "exp" expired after its TTL and was stopped`,
		},
		{
			name:        "a fixed stop time (no TTL) has its own text",
			stopper:     fakeStopper{},
			fixedStop:   true,
			wantCalls:   1,
			wantMessage: `Stack "exp" reached its stop time and is being stopped`,
		},
		{
			name:       "no notifier sends nothing",
			stopper:    nil,
			noNotifier: true,
		},
	}

	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			repo := newMockInstanceRepo()
			past := time.Now().Add(-time.Minute)
			ttl := 30
			if tt.fixedStop {
				ttl = 0
			}
			require.NoError(t, repo.Create(context.Background(), &models.StackInstance{
				ID: "exp-1", Name: "exp", OwnerID: "owner-1",
				Status: models.StackStatusRunning, TTLMinutes: ttl, ExpiresAt: &past,
			}))

			notifier := &mockExpiryNotifier{}
			reaper := NewReaper(repo, nil, nil, tt.stopper, time.Hour)
			if !tt.noNotifier {
				reaper.WithNotifier(notifier)
			}
			reaper.processExpired(context.Background())

			calls := notifier.getCalls()
			require.Len(t, calls, tt.wantCalls)
			if tt.wantCalls == 0 {
				return
			}
			assert.Equal(t, "stack.expired", calls[0].notifType)
			assert.Equal(t, "Stack expired", calls[0].title)
			assert.Equal(t, tt.wantMessage, calls[0].message)
			assert.Equal(t, "owner-1", calls[0].userID)
			assert.Equal(t, "exp-1", calls[0].entityID)
			require.NotNil(t, calls[0].trigger, "the card says Triggered by: TTL expiry")
			assert.Equal(t, hooks.Trigger{Type: hooks.TriggerTTL}, *calls[0].trigger)
		})
	}
}
