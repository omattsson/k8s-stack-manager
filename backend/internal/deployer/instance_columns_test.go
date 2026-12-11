package deployer

import (
	"context"
	"sync"
	"testing"
	"time"

	"backend/internal/models"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A user edit (PUT /stack-instances/:id) survives the start write of an
// operation (which gets a copy read before the edit) and the final write
// (whose read comes just before the edit) (#869).
func TestOperations_KeepAConcurrentUserEdit(t *testing.T) {
	t.Parallel()

	charts := []ChartDeployInfo{{ChartConfig: models.ChartConfig{ChartName: "app", DeployOrder: 1}}}
	tests := []struct {
		name   string
		status string
		noTx   bool
		start  func(m *Manager, inst *models.StackInstance) (string, error)
		helm   func(started chan struct{}, gate chan struct{}) HelmExecutor
	}{
		{
			name: "deploy", status: models.StackStatusDraft,
			start: func(m *Manager, inst *models.StackInstance) (string, error) {
				return m.Deploy(context.Background(), DeployRequest{Instance: inst, Definition: &models.StackDefinition{ID: "def-1", Name: "d"}, Charts: charts, UserID: "u1"})
			},
			helm: func(started, gate chan struct{}) HelmExecutor {
				return &mockHelmExecutor{installStarted: started, installGate: gate}
			},
		},
		{
			name: "deploy without a transaction runner", status: models.StackStatusDraft, noTx: true,
			start: func(m *Manager, inst *models.StackInstance) (string, error) {
				return m.Deploy(context.Background(), DeployRequest{Instance: inst, Definition: &models.StackDefinition{ID: "def-1", Name: "d"}, Charts: charts, UserID: "u1"})
			},
			helm: func(started, gate chan struct{}) HelmExecutor {
				return &mockHelmExecutor{installStarted: started, installGate: gate}
			},
		},
		{
			name: "stop", status: models.StackStatusRunning,
			start: func(m *Manager, inst *models.StackInstance) (string, error) {
				return m.StopWithCharts(context.Background(), inst, charts)
			},
			helm: func(started, gate chan struct{}) HelmExecutor {
				return &mockHelmExecutor{uninstallStarted: started, uninstallGate: gate}
			},
		},
		{
			name: "rollback", status: models.StackStatusRunning,
			start: func(m *Manager, inst *models.StackInstance) (string, error) {
				return m.Rollback(context.Background(), RollbackRequest{Instance: inst, Charts: charts})
			},
			helm: func(started, gate chan struct{}) HelmExecutor {
				var once sync.Once
				return &mockHelmExecutor{
					historyFunc: func(context.Context, string, string, int) ([]ReleaseRevision, error) {
						return []ReleaseRevision{{Revision: 1, Status: "deployed"}, {Revision: 2, Status: "deployed"}}, nil
					},
					rollbackFunc: func(context.Context, string, string, int) (string, error) {
						once.Do(func() { close(started) })
						<-gate
						return "rollback complete", nil
					},
				}
			},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			ctx := context.Background()
			instanceRepo := newMockInstanceRepo()
			logRepo := newMockDeployLogRepo()
			inst := &models.StackInstance{
				ID: "inst-edit", StackDefinitionID: "def-1", Name: "before", Namespace: "stack-edit",
				OwnerID: "u1", Branch: "main", Status: tt.status, TTLMinutes: 60,
			}
			require.NoError(t, instanceRepo.Create(ctx, inst))
			stale := *inst
			userEdit(t, instanceRepo, inst.ID, func(e *models.StackInstance) { e.Name, e.Branch = "renamed", "dev" })

			gate := make(chan struct{})
			var releaseOnce sync.Once
			release := func() { releaseOnce.Do(func() { close(gate) }) }
			t.Cleanup(release)
			started := make(chan struct{})
			cfg := ManagerConfig{
				Registry:      &mockClusterResolver{helm: tt.helm(started, gate)},
				InstanceRepo:  instanceRepo,
				DeployLogRepo: logRepo,
				Hub:           &mockBroadcaster{},
				MaxConcurrent: 2,
			}
			if !tt.noTx {
				cfg.TxRunner = &mockTxRunner{instanceRepo: instanceRepo, logRepo: logRepo}
			}
			mgr := NewManager(cfg)
			t.Cleanup(mgr.Shutdown)

			logID, err := tt.start(mgr, &stale)
			require.NoError(t, err)
			select {
			case <-started:
			case <-time.After(10 * time.Second):
				release()
				require.FailNow(t, "the operation never reached Helm")
			}

			// The next read is the read of the finalizer.
			team := "team-1"
			edited := make(chan struct{})
			var once sync.Once
			instanceRepo.mu.Lock()
			instanceRepo.afterFind = func() {
				once.Do(func() {
					userEdit(t, instanceRepo, inst.ID, func(e *models.StackInstance) { e.TTLMinutes, e.TeamID = 240, &team })
					close(edited)
				})
			}
			instanceRepo.mu.Unlock()

			release()
			select {
			case <-edited:
			case <-time.After(10 * time.Second):
				require.FailNow(t, "the finalizer never read the instance")
			}
			waitForTerminalStatus(t, instanceRepo, inst.ID)
			waitForLogDone(t, logRepo, logID)

			got, err := instanceRepo.FindByID(ctx, inst.ID)
			require.NoError(t, err)
			assert.Equal(t, "renamed", got.Name)
			assert.Equal(t, "dev", got.Branch)
			assert.Equal(t, 240, got.TTLMinutes)
			assert.Equal(t, &team, got.TeamID)
		})
	}
}

// userEdit writes the settings columns as PUT /stack-instances/:id does.
func userEdit(t *testing.T, repo *mockInstanceRepo, id string, change func(*models.StackInstance)) {
	t.Helper()
	repo.mu.RLock()
	e := *repo.items[id]
	repo.mu.RUnlock()
	change(&e)
	require.NoError(t, repo.UpdateColumns(context.Background(), &e, models.InstanceSettingsColumns...))
}
