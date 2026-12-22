package handlers

// mock_domain_repositories_test.go provides in-memory mock implementations of
// all domain-specific repository interfaces for use in handler tests.
// All mocks are thread-safe and support configuring errors for negative-path tests.

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"backend/internal/models"
	testhelpers "backend/internal/test"
	"backend/pkg/dberrors"

	"github.com/google/uuid"
)

// ---- UserRepository mock ----

type MockUserRepository struct {
	mu         sync.RWMutex
	users      map[string]*models.User // by ID
	byName     map[string]*models.User // by Username
	createErr  error
	findErr    error
	updateErr  error
	createFunc func(user *models.User) error // optional override for Create; called under lock
	// findByIDsCalls counts FindByIDs calls (batch lookup checks).
	findByIDsCalls atomic.Int32
}

func NewMockUserRepository() *MockUserRepository {
	return &MockUserRepository{
		users:  make(map[string]*models.User),
		byName: make(map[string]*models.User),
	}
}

func (m *MockUserRepository) Create(ctx context.Context, user *models.User) error {
	if err := ctxDone(ctx, "create"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.createFunc != nil {
		return m.createFunc(user)
	}
	if m.createErr != nil {
		return m.createErr
	}
	if _, exists := m.byName[user.Username]; exists {
		return errors.New("already exists")
	}
	m.users[user.ID] = user
	m.byName[user.Username] = user
	return nil
}

func (m *MockUserRepository) FindByID(ctx context.Context, id string) (*models.User, error) {
	if err := ctxDone(ctx, "find_by_id"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.findErr != nil {
		return nil, m.findErr
	}
	u, ok := m.lookupLocked(id)
	if !ok {
		return nil, errors.New("not found")
	}
	cp := *u
	return &cp, nil
}

// lookupLocked finds a user by ID without case, as the MySQL collation does.
// The caller holds m.mu.
func (m *MockUserRepository) lookupLocked(id string) (*models.User, bool) {
	if u, ok := m.users[id]; ok {
		return u, true
	}
	for key, u := range m.users {
		if strings.EqualFold(key, id) {
			return u, true
		}
	}
	return nil, false
}

func (m *MockUserRepository) FindByIDs(ctx context.Context, ids []string) (map[string]*models.User, error) {
	m.findByIDsCalls.Add(1)
	if err := ctxDone(ctx, "find_by_ids"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.findErr != nil {
		return nil, m.findErr
	}
	result := make(map[string]*models.User, len(ids))
	for _, id := range ids {
		if u, ok := m.users[id]; ok {
			cp := *u
			result[id] = &cp
		}
	}
	return result, nil
}

func (m *MockUserRepository) FindByUsername(ctx context.Context, username string) (*models.User, error) {
	if err := ctxDone(ctx, "find_by_username"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.findErr != nil {
		return nil, m.findErr
	}
	u, ok := m.byName[username]
	if !ok {
		return nil, errors.New("not found")
	}
	cp := *u
	return &cp, nil
}

func (m *MockUserRepository) FindByExternalID(ctx context.Context, provider, externalID string) (*models.User, error) {
	if err := ctxDone(ctx, "find_by_external_id"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.findErr != nil {
		return nil, m.findErr
	}
	for _, u := range m.users {
		if u.AuthProvider == provider && u.ExternalID != nil && *u.ExternalID == externalID {
			cp := *u
			return &cp, nil
		}
	}
	return nil, errors.New("not found")
}

func (m *MockUserRepository) Update(user *models.User) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.updateErr != nil {
		return m.updateErr
	}
	if _, ok := m.users[user.ID]; !ok {
		return errors.New("not found")
	}
	// Remove old username mapping.
	for uname, u := range m.byName {
		if u.ID == user.ID {
			delete(m.byName, uname)
			break
		}
	}
	m.users[user.ID] = user
	m.byName[user.Username] = user
	return nil
}

// UpdatePassword mirrors GORMUserRepository.UpdatePassword: only the hash.
func (m *MockUserRepository) UpdatePassword(ctx context.Context, id, passwordHash string) error {
	if err := ctxDone(ctx, "update_password"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.updateErr != nil {
		return m.updateErr
	}
	u, ok := m.lookupLocked(id)
	if !ok {
		return dberrors.NewDatabaseError("update_password", dberrors.ErrNotFound)
	}
	u.PasswordHash = passwordHash
	return nil
}

// UpdateProfile mirrors GORMUserRepository.UpdateProfile: only the listed
// columns; the role only for an SSO user.
func (m *MockUserRepository) UpdateProfile(ctx context.Context, id string, upd models.UserProfileUpdate) error {
	if err := ctxDone(ctx, "update_profile"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.updateErr != nil {
		return m.updateErr
	}
	u, ok := m.lookupLocked(id)
	if !ok {
		return dberrors.NewDatabaseError("update_profile", dberrors.ErrNotFound)
	}
	if upd.Email != nil {
		u.Email = *upd.Email
	}
	if upd.DisplayName != nil {
		u.DisplayName = *upd.DisplayName
	}
	if upd.LinkProvider != nil {
		u.AuthProvider = *upd.LinkProvider
		u.ExternalID = upd.ExternalID
		u.PasswordHash = ""
	}
	if upd.Role != nil && u.AuthProvider != "" && u.AuthProvider != "local" {
		u.Role = *upd.Role
	}
	return nil
}

func (m *MockUserRepository) Delete(ctx context.Context, id string) error {
	if err := ctxDone(ctx, "delete"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	u, ok := m.users[id]
	if !ok {
		return errors.New("not found")
	}
	delete(m.byName, u.Username)
	delete(m.users, id)
	return nil
}

func (m *MockUserRepository) List(ctx context.Context) ([]models.User, error) {
	if err := ctxDone(ctx, "list"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]models.User, 0, len(m.users))
	for _, u := range m.users {
		out = append(out, *u)
	}
	return out, nil
}

func (m *MockUserRepository) Count(ctx context.Context) (int64, error) {
	if err := ctxDone(ctx, "count"); err != nil {
		return 0, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	return int64(len(m.users)), nil
}

func (m *MockUserRepository) ListByRoles(ctx context.Context, roles []string) ([]models.User, error) {
	if err := ctxDone(ctx, "list_by_roles"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	roleSet := make(map[string]struct{}, len(roles))
	for _, r := range roles {
		roleSet[r] = struct{}{}
	}
	var out []models.User
	for _, u := range m.users {
		if _, ok := roleSet[u.Role]; ok {
			out = append(out, *u)
		}
	}
	return out, nil
}

// guardLocked mirrors GORMUserRepository.guardedAdminChange: the caller must
// be an enabled admin; it returns the target and the number of other enabled
// admins. The caller holds m.mu.
func (m *MockUserRepository) guardLocked(callerID, id string) (*models.User, int, error) {
	if m.updateErr != nil {
		return nil, 0, m.updateErr
	}
	caller, ok := m.lookupLocked(callerID)
	if !ok || caller.Role != models.RoleAdmin || caller.Disabled {
		return nil, 0, models.ErrCallerNotAdmin
	}
	target, ok := m.lookupLocked(id)
	if !ok {
		return nil, 0, dberrors.NewDatabaseError("guarded", dberrors.ErrNotFound)
	}
	others := 0
	for _, u := range m.users {
		if !strings.EqualFold(u.ID, target.ID) && u.Role == models.RoleAdmin && !u.Disabled {
			others++
		}
	}
	return target, others, nil
}

func removesLastAdmin(target *models.User, others int) bool {
	return target.Role == models.RoleAdmin && !target.Disabled && others == 0
}

func (m *MockUserRepository) UpdateRole(ctx context.Context, callerID, id, role string) (string, error) {
	if err := ctxDone(ctx, "update_role"); err != nil {
		return "", err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	target, others, err := m.guardLocked(callerID, id)
	if err != nil {
		return "", err
	}
	oldRole := target.Role
	if oldRole == role {
		return oldRole, nil
	}
	if role != models.RoleAdmin && removesLastAdmin(target, others) {
		return "", models.ErrLastAdmin
	}
	target.Role = role
	return oldRole, nil
}

func (m *MockUserRepository) SetDisabled(ctx context.Context, callerID, id string, disabled bool) error {
	if err := ctxDone(ctx, "set_disabled"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	target, others, err := m.guardLocked(callerID, id)
	if err != nil {
		return err
	}
	if disabled && removesLastAdmin(target, others) {
		return models.ErrLastAdmin
	}
	target.Disabled = disabled
	return nil
}

func (m *MockUserRepository) DeleteGuarded(ctx context.Context, callerID, id string) error {
	if err := ctxDone(ctx, "delete"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	target, others, err := m.guardLocked(callerID, id)
	if err != nil {
		return err
	}
	if removesLastAdmin(target, others) {
		return models.ErrLastAdmin
	}
	delete(m.byName, target.Username)
	delete(m.users, target.ID)
	return nil
}

func (m *MockUserRepository) SetCreateError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.createErr = err
}

func (m *MockUserRepository) SetFindError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.findErr = err
}

func (m *MockUserRepository) SetCreateFunc(fn func(user *models.User) error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.createFunc = fn
}

// ---- StackTemplateRepository mock ----

type MockStackTemplateRepository struct {
	mu       sync.RWMutex
	items    map[string]*models.StackTemplate
	err      error
	fetchErr error
	// teams answers the TeamMemberID filter of the paged lists.
	teams *MockTeamRepository
}

func NewMockStackTemplateRepository() *MockStackTemplateRepository {
	return &MockStackTemplateRepository{items: make(map[string]*models.StackTemplate)}
}

func (m *MockStackTemplateRepository) Create(ctx context.Context, t *models.StackTemplate) error {
	if err := ctxDone(ctx, "create"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	m.items[t.ID] = t
	return nil
}

func (m *MockStackTemplateRepository) FindByID(ctx context.Context, id string) (*models.StackTemplate, error) {
	if err := ctxDone(ctx, "find_by_id"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.fetchErr != nil {
		return nil, m.fetchErr
	}
	t, ok := m.items[id]
	if !ok {
		return nil, dberrors.NewDatabaseError("FindByID", dberrors.ErrNotFound)
	}
	cp := *t
	return &cp, nil
}

func (m *MockStackTemplateRepository) FindByIDForUpdate(ctx context.Context, id string) (*models.StackTemplate, error) {
	if err := ctxDone(ctx, "find_by_id_for_update"); err != nil {
		return nil, err
	}
	return m.FindByID(ctx, id)
}

func (m *MockStackTemplateRepository) Update(ctx context.Context, t *models.StackTemplate) error {
	if err := ctxDone(ctx, "update"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	if _, ok := m.items[t.ID]; !ok {
		return errors.New("not found")
	}
	m.items[t.ID] = t
	return nil
}

func (m *MockStackTemplateRepository) Delete(ctx context.Context, id string) error {
	if err := ctxDone(ctx, "delete"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	if _, ok := m.items[id]; !ok {
		return errors.New("not found")
	}
	delete(m.items, id)
	return nil
}

func (m *MockStackTemplateRepository) List(ctx context.Context) ([]models.StackTemplate, error) {
	if err := ctxDone(ctx, "list"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	out := make([]models.StackTemplate, 0, len(m.items))
	for _, t := range m.items {
		out = append(out, *t)
	}
	return out, nil
}

func (m *MockStackTemplateRepository) ListPaged(ctx context.Context, limit, offset int, filter models.StackTemplateFilter) ([]models.StackTemplate, int64, error) {
	if err := ctxDone(ctx, "list_paged"); err != nil {
		return nil, 0, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, 0, m.err
	}
	all := make([]models.StackTemplate, 0, len(m.items))
	for _, t := range m.items {
		if (filter.Name == "" || t.Name == filter.Name) && teamMatches(m.teams, t.TeamID, filter.TeamID, filter.TeamMemberID) {
			all = append(all, *t)
		}
	}
	sort.Slice(all, func(i, j int) bool {
		if !all[i].CreatedAt.Equal(all[j].CreatedAt) {
			return all[i].CreatedAt.After(all[j].CreatedAt)
		}
		return all[i].ID < all[j].ID
	})
	total := int64(len(all))
	if offset >= len(all) {
		return []models.StackTemplate{}, total, nil
	}
	all = all[offset:]
	if limit < len(all) {
		all = all[:limit]
	}
	return all, total, nil
}

func (m *MockStackTemplateRepository) ListPublishedPaged(ctx context.Context, limit, offset int, filter models.StackTemplateFilter) ([]models.StackTemplate, int64, error) {
	if err := ctxDone(ctx, "list_published_paged"); err != nil {
		return nil, 0, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, 0, m.err
	}
	var all []models.StackTemplate
	for _, t := range m.items {
		if t.IsPublished && (filter.Name == "" || t.Name == filter.Name) && teamMatches(m.teams, t.TeamID, filter.TeamID, filter.TeamMemberID) {
			all = append(all, *t)
		}
	}
	sort.Slice(all, func(i, j int) bool {
		if !all[i].CreatedAt.Equal(all[j].CreatedAt) {
			return all[i].CreatedAt.After(all[j].CreatedAt)
		}
		return all[i].ID < all[j].ID
	})
	total := int64(len(all))
	if offset >= len(all) {
		return []models.StackTemplate{}, total, nil
	}
	all = all[offset:]
	if limit < len(all) {
		all = all[:limit]
	}
	return all, total, nil
}

func (m *MockStackTemplateRepository) ListPublished(ctx context.Context) ([]models.StackTemplate, error) {
	if err := ctxDone(ctx, "list_published"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	var out []models.StackTemplate
	for _, t := range m.items {
		if t.IsPublished {
			out = append(out, *t)
		}
	}
	return out, nil
}

func (m *MockStackTemplateRepository) ListByOwner(ctx context.Context, ownerID string) ([]models.StackTemplate, error) {
	if err := ctxDone(ctx, "list_by_owner"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	var out []models.StackTemplate
	for _, t := range m.items {
		if t.OwnerID == ownerID {
			out = append(out, *t)
		}
	}
	return out, nil
}

func (m *MockStackTemplateRepository) Count(ctx context.Context) (int64, error) {
	if err := ctxDone(ctx, "count"); err != nil {
		return 0, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return 0, m.err
	}
	return int64(len(m.items)), nil
}

func (m *MockStackTemplateRepository) SetError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.err = err
}

func (m *MockStackTemplateRepository) SetFetchError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.fetchErr = err
}

// ---- TemplateChartConfigRepository mock ----

type MockTemplateChartConfigRepository struct {
	mu    sync.RWMutex
	items map[string]*models.TemplateChartConfig
	err   error
}

func NewMockTemplateChartConfigRepository() *MockTemplateChartConfigRepository {
	return &MockTemplateChartConfigRepository{items: make(map[string]*models.TemplateChartConfig)}
}

func (m *MockTemplateChartConfigRepository) Create(ctx context.Context, c *models.TemplateChartConfig) error {
	if err := ctxDone(ctx, "create"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	m.items[c.ID] = c
	return nil
}

func (m *MockTemplateChartConfigRepository) FindByID(ctx context.Context, id string) (*models.TemplateChartConfig, error) {
	if err := ctxDone(ctx, "find_by_id"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	c, ok := m.items[id]
	if !ok {
		return nil, errors.New("not found")
	}
	cp := *c
	return &cp, nil
}

func (m *MockTemplateChartConfigRepository) Update(ctx context.Context, c *models.TemplateChartConfig) error {
	if err := ctxDone(ctx, "update"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	if _, ok := m.items[c.ID]; !ok {
		return errors.New("not found")
	}
	m.items[c.ID] = c
	return nil
}

func (m *MockTemplateChartConfigRepository) Delete(ctx context.Context, id string) error {
	if err := ctxDone(ctx, "delete"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.items[id]; !ok {
		return errors.New("not found")
	}
	delete(m.items, id)
	return nil
}

func (m *MockTemplateChartConfigRepository) ListByTemplate(ctx context.Context, templateID string) ([]models.TemplateChartConfig, error) {
	if err := ctxDone(ctx, "list_by_template"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	var out []models.TemplateChartConfig
	for _, c := range m.items {
		if c.StackTemplateID == templateID {
			out = append(out, *c)
		}
	}
	return out, nil
}

func (m *MockTemplateChartConfigRepository) CountByTemplateIDs(ctx context.Context, templateIDs []string) (map[string]int, error) {
	if err := ctxDone(ctx, "count_by_template_ids"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	want := make(map[string]bool, len(templateIDs))
	for _, id := range templateIDs {
		want[id] = true
	}
	out := make(map[string]int)
	for _, c := range m.items {
		if want[c.StackTemplateID] {
			out[c.StackTemplateID]++
		}
	}
	return out, nil
}

func (m *MockTemplateChartConfigRepository) SetError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.err = err
}

// ---- StackDefinitionRepository mock ----

type MockStackDefinitionRepository struct {
	mu       sync.RWMutex
	items    map[string]*models.StackDefinition
	err      error
	fetchErr error
	// namesCalls counts NamesByIDs calls (batch lookup checks).
	namesCalls atomic.Int32
	// teams answers the TeamMemberID filter of ListPaged.
	teams *MockTeamRepository
}

func NewMockStackDefinitionRepository() *MockStackDefinitionRepository {
	return &MockStackDefinitionRepository{items: make(map[string]*models.StackDefinition)}
}

func (m *MockStackDefinitionRepository) Create(ctx context.Context, d *models.StackDefinition) error {
	if err := ctxDone(ctx, "create"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	m.items[d.ID] = d
	return nil
}

func (m *MockStackDefinitionRepository) FindByID(ctx context.Context, id string) (*models.StackDefinition, error) {
	if err := ctxDone(ctx, "find_by_id"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.fetchErr != nil {
		return nil, m.fetchErr
	}
	d, ok := m.items[id]
	if !ok {
		return nil, dberrors.NewDatabaseError("find_by_id", dberrors.ErrNotFound)
	}
	cp := *d
	return &cp, nil
}

func (m *MockStackDefinitionRepository) FindByIDForUpdate(ctx context.Context, id string) (*models.StackDefinition, error) {
	if err := ctxDone(ctx, "find_by_id_for_update"); err != nil {
		return nil, err
	}
	return m.FindByID(ctx, id)
}

func (m *MockStackDefinitionRepository) FindByName(ctx context.Context, name string) ([]models.StackDefinition, error) {
	if err := ctxDone(ctx, "find_by_name"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	var result []models.StackDefinition
	for _, d := range m.items {
		if d.Name == name {
			result = append(result, *d)
		}
	}
	return result, nil
}

func (m *MockStackDefinitionRepository) Update(ctx context.Context, d *models.StackDefinition) error {
	if err := ctxDone(ctx, "update"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	if _, ok := m.items[d.ID]; !ok {
		return errors.New("not found")
	}
	m.items[d.ID] = d
	return nil
}

func (m *MockStackDefinitionRepository) SetTemplateLink(ctx context.Context, id, templateID, version string) error {
	if err := ctxDone(ctx, "set_template_link"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	d, ok := m.items[id]
	if !ok {
		return dberrors.NewDatabaseError("set_template_link", dberrors.ErrNotFound)
	}
	cp := *d
	cp.SourceTemplateID, cp.SourceTemplateVersion = templateID, version
	cp.UpdatedAt = time.Now().UTC()
	m.items[id] = &cp
	return nil
}

func (m *MockStackDefinitionRepository) Delete(ctx context.Context, id string) error {
	if err := ctxDone(ctx, "delete"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	if _, ok := m.items[id]; !ok {
		return errors.New("not found")
	}
	delete(m.items, id)
	return nil
}

func (m *MockStackDefinitionRepository) List(ctx context.Context) ([]models.StackDefinition, error) {
	if err := ctxDone(ctx, "list"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	out := make([]models.StackDefinition, 0, len(m.items))
	for _, d := range m.items {
		out = append(out, *d)
	}
	return out, nil
}

func (m *MockStackDefinitionRepository) ListPaged(ctx context.Context, filter models.StackDefinitionFilter, limit, offset int) ([]models.StackDefinition, int64, error) {
	if err := ctxDone(ctx, "list_paged"); err != nil {
		return nil, 0, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, 0, m.err
	}
	all := make([]models.StackDefinition, 0, len(m.items))
	for _, d := range m.items {
		if filter.Name != "" && d.Name != filter.Name {
			continue
		}
		if filter.OwnerID != "" && d.OwnerID != filter.OwnerID {
			continue
		}
		if !teamMatches(m.teams, d.TeamID, filter.TeamID, filter.TeamMemberID) {
			continue
		}
		all = append(all, *d)
	}
	// Newest first, like the GORM repository; ID breaks ties.
	sort.Slice(all, func(i, j int) bool {
		if !all[i].CreatedAt.Equal(all[j].CreatedAt) {
			return all[i].CreatedAt.After(all[j].CreatedAt)
		}
		return all[i].ID < all[j].ID
	})
	total := int64(len(all))
	if offset >= len(all) {
		return []models.StackDefinition{}, total, nil
	}
	all = all[offset:]
	if limit < len(all) {
		all = all[:limit]
	}
	return all, total, nil
}

func (m *MockStackDefinitionRepository) ListByOwner(ctx context.Context, ownerID string) ([]models.StackDefinition, error) {
	if err := ctxDone(ctx, "list_by_owner"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	var out []models.StackDefinition
	for _, d := range m.items {
		if d.OwnerID == ownerID {
			out = append(out, *d)
		}
	}
	return out, nil
}

func (m *MockStackDefinitionRepository) ListByTemplate(ctx context.Context, templateID string) ([]models.StackDefinition, error) {
	if err := ctxDone(ctx, "list_by_template"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	var out []models.StackDefinition
	for _, d := range m.items {
		if d.SourceTemplateID == templateID {
			out = append(out, *d)
		}
	}
	return out, nil
}

func (m *MockStackDefinitionRepository) CountByTemplateIDs(ctx context.Context, templateIDs []string) (map[string]int, error) {
	if err := ctxDone(ctx, "count_by_template_ids"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	wanted := make(map[string]struct{}, len(templateIDs))
	for _, id := range templateIDs {
		wanted[id] = struct{}{}
	}
	result := make(map[string]int, len(templateIDs))
	for _, d := range m.items {
		if _, ok := wanted[d.SourceTemplateID]; ok {
			result[d.SourceTemplateID]++
		}
	}
	return result, nil
}

func (m *MockStackDefinitionRepository) Count(ctx context.Context) (int64, error) {
	if err := ctxDone(ctx, "count"); err != nil {
		return 0, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return 0, m.err
	}
	return int64(len(m.items)), nil
}

func (m *MockStackDefinitionRepository) NamesByIDs(ctx context.Context, ids []string) (map[string]string, error) {
	if err := ctxDone(ctx, "names_by_ids"); err != nil {
		return nil, err
	}
	m.namesCalls.Add(1)
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	out := make(map[string]string, len(ids))
	for _, id := range ids {
		if d, ok := m.items[id]; ok {
			out[id] = d.Name
		}
	}
	return out, nil
}

// TemplateRefsByIDs returns the template ID of each stored definition with a
// SourceTemplateID (no name or category: the mock holds no templates).
func (m *MockStackDefinitionRepository) TemplateRefsByIDs(ctx context.Context, ids []string) (map[string]models.DefinitionTemplateRef, error) {
	if err := ctxDone(ctx, "template_refs_by_ids"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	out := make(map[string]models.DefinitionTemplateRef, len(ids))
	for _, id := range ids {
		if d, ok := m.items[id]; ok && d.SourceTemplateID != "" {
			out[id] = models.DefinitionTemplateRef{TemplateID: d.SourceTemplateID}
		}
	}
	return out, nil
}

func (m *MockStackDefinitionRepository) ListIDsByTemplateIDs(ctx context.Context, templateIDs []string) (map[string][]string, error) {
	if err := ctxDone(ctx, "list_ids_by_template_ids"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	wanted := make(map[string]struct{}, len(templateIDs))
	for _, id := range templateIDs {
		wanted[id] = struct{}{}
	}
	result := make(map[string][]string, len(templateIDs))
	for _, d := range m.items {
		if _, ok := wanted[d.SourceTemplateID]; ok {
			result[d.SourceTemplateID] = append(result[d.SourceTemplateID], d.ID)
		}
	}
	return result, nil
}

func (m *MockStackDefinitionRepository) SetError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.err = err
}

func (m *MockStackDefinitionRepository) SetFetchError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.fetchErr = err
}

// ---- ChartConfigRepository mock ----

type MockChartConfigRepository struct {
	mu    sync.RWMutex
	items map[string]*models.ChartConfig
	err   error
}

func NewMockChartConfigRepository() *MockChartConfigRepository {
	return &MockChartConfigRepository{items: make(map[string]*models.ChartConfig)}
}

func (m *MockChartConfigRepository) Create(ctx context.Context, c *models.ChartConfig) error {
	if err := ctxDone(ctx, "create"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	m.items[c.ID] = c
	return nil
}

func (m *MockChartConfigRepository) FindByID(ctx context.Context, id string) (*models.ChartConfig, error) {
	if err := ctxDone(ctx, "find_by_id"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	c, ok := m.items[id]
	if !ok {
		return nil, errors.New("not found")
	}
	cp := *c
	return &cp, nil
}

func (m *MockChartConfigRepository) Update(ctx context.Context, c *models.ChartConfig) error {
	if err := ctxDone(ctx, "update"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	if _, ok := m.items[c.ID]; !ok {
		return errors.New("not found")
	}
	m.items[c.ID] = c
	return nil
}

func (m *MockChartConfigRepository) Delete(ctx context.Context, id string) error {
	if err := ctxDone(ctx, "delete"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.items[id]; !ok {
		return errors.New("not found")
	}
	delete(m.items, id)
	return nil
}

func (m *MockChartConfigRepository) DeleteByDefinition(ctx context.Context, definitionID string) error {
	if err := ctxDone(ctx, "delete_by_definition"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	for id, c := range m.items {
		if c.StackDefinitionID == definitionID {
			delete(m.items, id)
		}
	}
	return nil
}

func (m *MockChartConfigRepository) ListByDefinition(ctx context.Context, definitionID string) ([]models.ChartConfig, error) {
	if err := ctxDone(ctx, "list_by_definition"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	var out []models.ChartConfig
	for _, c := range m.items {
		if c.StackDefinitionID == definitionID {
			out = append(out, *c)
		}
	}
	return out, nil
}

func (m *MockChartConfigRepository) CountByDefinitionIDs(ctx context.Context, definitionIDs []string) (map[string]int, error) {
	if err := ctxDone(ctx, "count_by_definition_ids"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	out := make(map[string]int)
	for _, c := range m.items {
		for _, id := range definitionIDs {
			if c.StackDefinitionID == id {
				out[id]++
			}
		}
	}
	return out, nil
}

func (m *MockChartConfigRepository) SetError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.err = err
}

// ---- StackInstanceRepository mock ----

type MockStackInstanceRepository struct {
	mu        sync.RWMutex
	items     map[string]*models.StackInstance
	err       error
	fetchErr  error
	createErr error
	// nameLookupErr fails only FindByNameOnCluster (UNIQUE_INSTANCE_NAMES).
	nameLookupErr error
	// namespaceSharedErr fails only NamespaceShared (port-forward).
	namespaceSharedErr error
	// findByIDsCalls counts FindByIDs calls (batch lookup checks).
	findByIDsCalls atomic.Int32
	// followers answers the FollowerID filter of ListPaged.
	followers *MockInstanceFollowerRepository
	// teams answers the TeamMemberID filter of ListPaged.
	teams *MockTeamRepository
}

func NewMockStackInstanceRepository() *MockStackInstanceRepository {
	return &MockStackInstanceRepository{items: make(map[string]*models.StackInstance)}
}

func (m *MockStackInstanceRepository) Create(ctx context.Context, i *models.StackInstance) error {
	if err := ctxDone(ctx, "create"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.createErr != nil {
		return m.createErr
	}
	if m.err != nil {
		return m.err
	}
	m.items[i.ID] = i
	return nil
}

func (m *MockStackInstanceRepository) FindByID(ctx context.Context, id string) (*models.StackInstance, error) {
	if err := ctxDone(ctx, "find_by_id"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.fetchErr != nil {
		return nil, m.fetchErr
	}
	i, ok := m.items[id]
	if !ok {
		return nil, dberrors.NewDatabaseError("find_by_id", dberrors.ErrNotFound)
	}
	cp := *i
	return &cp, nil
}

func (m *MockStackInstanceRepository) FindByIDs(ctx context.Context, ids []string) (map[string]*models.StackInstance, error) {
	m.findByIDsCalls.Add(1)
	if err := ctxDone(ctx, "find_by_ids"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.fetchErr != nil {
		return nil, m.fetchErr
	}
	out := make(map[string]*models.StackInstance, len(ids))
	for _, id := range ids {
		if i, ok := m.items[id]; ok {
			cp := models.StackInstance{ID: i.ID, OwnerID: i.OwnerID, Status: i.Status, Namespace: i.Namespace, ClusterID: i.ClusterID}
			out[id] = &cp
		}
	}
	return out, nil
}

func (m *MockStackInstanceRepository) FindByNamespace(ctx context.Context, namespace string) (*models.StackInstance, error) {
	if err := ctxDone(ctx, "find_by_namespace"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.fetchErr != nil {
		return nil, m.fetchErr
	}
	for _, i := range m.items {
		if i.Namespace == namespace {
			cp := *i
			return &cp, nil
		}
	}
	return nil, dberrors.NewDatabaseError("FindByNamespace", dberrors.ErrNotFound)
}

func (m *MockStackInstanceRepository) NamespaceShared(ctx context.Context, namespace, id string) (bool, error) {
	if err := ctxDone(ctx, "namespace_shared"); err != nil {
		return false, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.fetchErr != nil {
		return false, m.fetchErr
	}
	if m.namespaceSharedErr != nil {
		return false, m.namespaceSharedErr
	}
	for _, i := range m.items {
		if i.Namespace == namespace && i.ID != id {
			return true, nil
		}
	}
	return false, nil
}

func (m *MockStackInstanceRepository) Update(ctx context.Context, i *models.StackInstance) error {
	if err := ctxDone(ctx, "update"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	if _, ok := m.items[i.ID]; !ok {
		return errors.New("not found")
	}
	m.items[i.ID] = i
	return nil
}

func (m *MockStackInstanceRepository) UpdateColumns(ctx context.Context, inst *models.StackInstance, columns ...string) error {
	if err := ctxDone(ctx, "update_columns"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	return testhelpers.UpdateInstanceColumns(m.items, inst, columns)
}

// MarkCleanStart implements models.CleanStartMarker with the conditional
// semantics of the GORM repository. It stores a copy, so a caller's pointer
// is not changed.
func (m *MockStackInstanceRepository) MarkCleanStart(ctx context.Context, id string, fromStatuses []string, deleteAfterClean bool) error {
	if err := ctxDone(ctx, "mark_clean_start"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	conflict := models.ErrDeleteConflict
	if !deleteAfterClean {
		conflict = models.ErrCleanConflict
	}
	i, ok := m.items[id]
	if !ok || (!deleteAfterClean && i.DeleteAfterClean) {
		return conflict
	}
	for _, st := range fromStatuses {
		if i.Status == st {
			cp := *i
			cp.Status = models.StackStatusCleaning
			cp.ErrorMessage = ""
			if deleteAfterClean {
				cp.DeleteAfterClean = true
			}
			m.items[id] = &cp
			return nil
		}
	}
	return conflict
}

// ClearDeleteAfterClean implements models.CleanStartMarker.
func (m *MockStackInstanceRepository) ClearDeleteAfterClean(ctx context.Context, id string) error {
	if err := ctxDone(ctx, "clear_delete_after_clean"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if i, ok := m.items[id]; ok {
		cp := *i
		cp.DeleteAfterClean = false
		m.items[id] = &cp
	}
	return nil
}

func (m *MockStackInstanceRepository) Delete(ctx context.Context, id string) error {
	if err := ctxDone(ctx, "delete"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	if _, ok := m.items[id]; !ok {
		return errors.New("not found")
	}
	delete(m.items, id)
	return nil
}

func (m *MockStackInstanceRepository) List(ctx context.Context) ([]models.StackInstance, error) {
	if err := ctxDone(ctx, "list"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	out := make([]models.StackInstance, 0, len(m.items))
	for _, i := range m.items {
		out = append(out, *i)
	}
	return out, nil
}

func (m *MockStackInstanceRepository) ListByOwner(ctx context.Context, ownerID string) ([]models.StackInstance, error) {
	if err := ctxDone(ctx, "list_by_owner"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	var out []models.StackInstance
	for _, i := range m.items {
		if i.OwnerID == ownerID {
			out = append(out, *i)
		}
	}
	return out, nil
}

func (m *MockStackInstanceRepository) FindByName(ctx context.Context, name string) ([]models.StackInstance, error) {
	if err := ctxDone(ctx, "find_by_name"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	var out []models.StackInstance
	for _, i := range m.items {
		if i.Name == name {
			out = append(out, *i)
		}
	}
	return out, nil
}

func (m *MockStackInstanceRepository) FindByNameOnCluster(ctx context.Context, name, clusterID string, includeUnassigned bool) ([]models.StackInstance, error) {
	if err := ctxDone(ctx, "find_by_name_on_cluster"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	if m.nameLookupErr != nil {
		return nil, m.nameLookupErr
	}
	var out []models.StackInstance
	for _, i := range m.items {
		if !strings.EqualFold(i.Name, name) {
			continue
		}
		if i.ClusterID == clusterID || (includeUnassigned && i.ClusterID == "") {
			out = append(out, *i)
		}
	}
	return out, nil
}

func (m *MockStackInstanceRepository) DuplicateInstanceNames(ctx context.Context, defaultClusterID string) ([]models.DuplicateInstanceName, error) {
	if err := ctxDone(ctx, "duplicate_instance_names"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	counts := map[[2]string]int{}
	for _, i := range m.items {
		cid := i.ClusterID
		if cid == "" {
			cid = defaultClusterID
		}
		counts[[2]string{cid, strings.ToLower(i.Name)}]++
	}
	var out []models.DuplicateInstanceName
	for k, n := range counts {
		if n > 1 {
			out = append(out, models.DuplicateInstanceName{ClusterID: k[0], Name: k[1], Count: n})
		}
	}
	return out, nil
}

func (m *MockStackInstanceRepository) FindByCluster(ctx context.Context, clusterID string) ([]models.StackInstance, error) {
	if err := ctxDone(ctx, "find_by_cluster"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	var out []models.StackInstance
	for _, i := range m.items {
		if i.ClusterID == clusterID {
			out = append(out, *i)
		}
	}
	return out, nil
}

func (m *MockStackInstanceRepository) CountForInstanceLimit(ctx context.Context, clusterID, ownerID string, includeUnassigned bool) (int, error) {
	if err := ctxDone(ctx, "count_for_instance_limit"); err != nil {
		return 0, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return 0, m.err
	}
	count := 0
	for _, i := range m.items {
		onCluster := i.ClusterID == clusterID || (includeUnassigned && i.ClusterID == "")
		if onCluster && i.OwnerID == ownerID {
			count++
		}
	}
	return count, nil
}

func (m *MockStackInstanceRepository) ListPaged(ctx context.Context, filter models.StackInstanceFilter, limit, offset int) ([]models.StackInstance, int, error) {
	if err := ctxDone(ctx, "list_paged"); err != nil {
		return nil, 0, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, 0, m.err
	}
	all := make([]models.StackInstance, 0, len(m.items))
	for _, i := range m.items {
		if !instanceMatchesFilter(i, filter) || !m.followedBy(filter.FollowerID, i.ID) ||
			!teamMatches(m.teams, i.TeamID, filter.TeamID, filter.TeamMemberID) {
			continue
		}
		all = append(all, *i)
	}
	// Newest first, like the GORM repository; ID breaks ties.
	sort.Slice(all, func(a, b int) bool {
		if !all[a].CreatedAt.Equal(all[b].CreatedAt) {
			return all[a].CreatedAt.After(all[b].CreatedAt)
		}
		return all[a].ID < all[b].ID
	})
	total := len(all)
	if offset > 0 && offset < total {
		all = all[offset:]
	} else if offset >= total {
		return []models.StackInstance{}, total, nil
	}
	if limit > 0 && limit < len(all) {
		all = all[:limit]
	}
	return all, total, nil
}

// followedBy reports whether userID follows the instance. An empty userID
// does not filter.
func (m *MockStackInstanceRepository) followedBy(userID, instanceID string) bool {
	if userID == "" {
		return true
	}
	if m.followers == nil {
		return false
	}
	m.followers.mu.RLock()
	defer m.followers.mu.RUnlock()
	return m.followers.pairs[instanceID][userID]
}

// instanceMatchesFilter applies the ListPaged filter like the GORM repository.
func instanceMatchesFilter(i *models.StackInstance, f models.StackInstanceFilter) bool {
	return (f.Name == "" || i.Name == f.Name) &&
		(f.Status == "" || i.Status == f.Status) &&
		(f.ClusterID == "" || i.ClusterID == f.ClusterID) &&
		(f.DefinitionID == "" || i.StackDefinitionID == f.DefinitionID) &&
		(f.OwnerID == "" || i.OwnerID == f.OwnerID)
}

func (m *MockStackInstanceRepository) CountAll(ctx context.Context) (int, error) {
	if err := ctxDone(ctx, "count_all"); err != nil {
		return 0, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return 0, m.err
	}
	return len(m.items), nil
}

func (m *MockStackInstanceRepository) CountByStatus(ctx context.Context, status string) (int, error) {
	if err := ctxDone(ctx, "count_by_status"); err != nil {
		return 0, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return 0, m.err
	}
	count := 0
	for _, i := range m.items {
		if i.Status == status {
			count++
		}
	}
	return count, nil
}

func (m *MockStackInstanceRepository) CountByStatuses(ctx context.Context, statuses []string) (int, error) {
	if err := ctxDone(ctx, "count_by_statuses"); err != nil {
		return 0, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return 0, m.err
	}
	set := make(map[string]struct{}, len(statuses))
	for _, s := range statuses {
		set[s] = struct{}{}
	}
	count := 0
	for _, i := range m.items {
		if _, ok := set[i.Status]; ok {
			count++
		}
	}
	return count, nil
}

func (m *MockStackInstanceRepository) ExistsByDefinitionAndStatus(ctx context.Context, definitionID, status string) (bool, error) {
	if err := ctxDone(ctx, "exists_by_definition_and_status"); err != nil {
		return false, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return false, m.err
	}
	for _, i := range m.items {
		if i.StackDefinitionID == definitionID && i.Status == status {
			return true, nil
		}
	}
	return false, nil
}

func (m *MockStackInstanceRepository) ListExpired(ctx context.Context) ([]*models.StackInstance, error) {
	if err := ctxDone(ctx, "list_expired"); err != nil {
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

func (m *MockStackInstanceRepository) ListExpiringSoon(ctx context.Context, threshold time.Duration) ([]*models.StackInstance, error) {
	if err := ctxDone(ctx, "list_expiring_soon"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	now := time.Now()
	deadline := now.Add(threshold)
	var out []*models.StackInstance
	for _, i := range m.items {
		if i.Status == models.StackStatusRunning && i.ExpiresAt != nil && i.ExpiresAt.After(now) && !i.ExpiresAt.After(deadline) && i.ExpiryWarnedAt == nil {
			cp := *i
			out = append(out, &cp)
		}
	}
	return out, nil
}

// MarkExpiryWarned sets ExpiryWarnedAt when it is nil and ExpiresAt still
// equals expiresAt, like the conditional update of the GORM repository.
func (m *MockStackInstanceRepository) MarkExpiryWarned(ctx context.Context, id string, expiresAt, warnedAt time.Time) (bool, error) {
	if err := ctxDone(ctx, "mark_expiry_warned"); err != nil {
		return false, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return false, m.err
	}
	i, ok := m.items[id]
	if !ok || i.ExpiryWarnedAt != nil || i.ExpiresAt == nil || !i.ExpiresAt.Equal(expiresAt) {
		return false, nil
	}
	i.ExpiryWarnedAt = &warnedAt
	return true, nil
}

func (m *MockStackInstanceRepository) CountByDefinitionIDs(ctx context.Context, definitionIDs []string) (map[string]int, error) {
	if err := ctxDone(ctx, "count_by_definition_ids"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	wanted := make(map[string]struct{}, len(definitionIDs))
	for _, id := range definitionIDs {
		wanted[id] = struct{}{}
	}
	result := make(map[string]int, len(definitionIDs))
	for _, i := range m.items {
		if _, ok := wanted[i.StackDefinitionID]; ok {
			result[i.StackDefinitionID]++
		}
	}
	return result, nil
}

func (m *MockStackInstanceRepository) CountByOwnerIDs(ctx context.Context, ownerIDs []string) (map[string]int, error) {
	if err := ctxDone(ctx, "count_by_owner_ids"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	wanted := make(map[string]struct{}, len(ownerIDs))
	for _, id := range ownerIDs {
		wanted[id] = struct{}{}
	}
	result := make(map[string]int, len(ownerIDs))
	for _, i := range m.items {
		if _, ok := wanted[i.OwnerID]; ok {
			result[i.OwnerID]++
		}
	}
	return result, nil
}

func (m *MockStackInstanceRepository) ListIDsByDefinitionIDs(ctx context.Context, definitionIDs []string) (map[string][]string, error) {
	if err := ctxDone(ctx, "list_ids_by_definition_ids"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	wanted := make(map[string]struct{}, len(definitionIDs))
	for _, id := range definitionIDs {
		wanted[id] = struct{}{}
	}
	result := make(map[string][]string, len(definitionIDs))
	for _, i := range m.items {
		if _, ok := wanted[i.StackDefinitionID]; ok {
			result[i.StackDefinitionID] = append(result[i.StackDefinitionID], i.ID)
		}
	}
	return result, nil
}

func (m *MockStackInstanceRepository) ListIDsByOwnerIDs(ctx context.Context, ownerIDs []string) (map[string][]string, error) {
	if err := ctxDone(ctx, "list_ids_by_owner_ids"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	wanted := make(map[string]struct{}, len(ownerIDs))
	for _, id := range ownerIDs {
		wanted[id] = struct{}{}
	}
	result := make(map[string][]string, len(ownerIDs))
	for _, i := range m.items {
		if _, ok := wanted[i.OwnerID]; ok {
			result[i.OwnerID] = append(result[i.OwnerID], i.ID)
		}
	}
	return result, nil
}

func (m *MockStackInstanceRepository) ListByStatus(ctx context.Context, status string, limit int) ([]*models.StackInstance, error) {
	if err := ctxDone(ctx, "list_by_status"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	var result []*models.StackInstance
	for _, inst := range m.items {
		if inst.Status == status {
			result = append(result, inst)
		}
	}
	sort.Slice(result, func(i, j int) bool {
		return result[i].UpdatedAt.After(result[j].UpdatedAt)
	})
	if limit > 0 && len(result) > limit {
		result = result[:limit]
	}
	return result, nil
}

func (m *MockStackInstanceRepository) SetError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.err = err
}

func (m *MockStackInstanceRepository) SetFetchError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.fetchErr = err
}

func (m *MockStackInstanceRepository) SetCreateError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.createErr = err
}

// ---- ValueOverrideRepository mock ----

type MockValueOverrideRepository struct {
	mu    sync.RWMutex
	items map[string]*models.ValueOverride
	err   error
}

func NewMockValueOverrideRepository() *MockValueOverrideRepository {
	return &MockValueOverrideRepository{items: make(map[string]*models.ValueOverride)}
}

func (m *MockValueOverrideRepository) Create(ctx context.Context, v *models.ValueOverride) error {
	if err := ctxDone(ctx, "create"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	m.items[v.ID] = v
	return nil
}

func (m *MockValueOverrideRepository) FindByID(ctx context.Context, id string) (*models.ValueOverride, error) {
	if err := ctxDone(ctx, "find_by_id"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	v, ok := m.items[id]
	if !ok {
		return nil, errors.New("not found")
	}
	cp := *v
	return &cp, nil
}

func (m *MockValueOverrideRepository) FindByInstanceAndChart(ctx context.Context, instanceID, chartConfigID string) (*models.ValueOverride, error) {
	if err := ctxDone(ctx, "find_by_instance_and_chart"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	for _, v := range m.items {
		if v.StackInstanceID == instanceID && v.ChartConfigID == chartConfigID {
			cp := *v
			return &cp, nil
		}
	}
	return nil, errors.New("not found")
}

func (m *MockValueOverrideRepository) Update(ctx context.Context, v *models.ValueOverride) error {
	if err := ctxDone(ctx, "update"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	if _, ok := m.items[v.ID]; !ok {
		return errors.New("not found")
	}
	m.items[v.ID] = v
	return nil
}

func (m *MockValueOverrideRepository) Delete(ctx context.Context, id string) error {
	if err := ctxDone(ctx, "delete"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.items[id]; !ok {
		return errors.New("not found")
	}
	delete(m.items, id)
	return nil
}

func (m *MockValueOverrideRepository) DeleteByInstance(ctx context.Context, instanceID string) error {
	if err := ctxDone(ctx, "delete_by_instance"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for id, v := range m.items {
		if v.StackInstanceID == instanceID {
			delete(m.items, id)
		}
	}
	return nil
}

func (m *MockValueOverrideRepository) ListByInstance(ctx context.Context, instanceID string) ([]models.ValueOverride, error) {
	if err := ctxDone(ctx, "list_by_instance"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	var out []models.ValueOverride
	for _, v := range m.items {
		if v.StackInstanceID == instanceID {
			out = append(out, *v)
		}
	}
	return out, nil
}

func (m *MockValueOverrideRepository) SetError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.err = err
}

// ---- AuditLogRepository mock ----

type MockAuditLogRepository struct {
	mu      sync.RWMutex
	entries []models.AuditLog
	err     error
}

func NewMockAuditLogRepository() *MockAuditLogRepository {
	return &MockAuditLogRepository{}
}

func (m *MockAuditLogRepository) Create(ctx context.Context, log *models.AuditLog) error {
	if err := ctxDone(ctx, "create"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	m.entries = append(m.entries, *log)
	return nil
}

func (m *MockAuditLogRepository) List(ctx context.Context, filters models.AuditLogFilters) (*models.AuditLogResult, error) {
	if err := ctxDone(ctx, "list"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	var out []models.AuditLog
	for _, e := range m.entries {
		if filters.UserID != "" && e.UserID != filters.UserID {
			continue
		}
		if filters.EntityType != "" && e.EntityType != filters.EntityType {
			continue
		}
		if filters.EntityID != "" && e.EntityID != filters.EntityID {
			continue
		}
		if filters.Username != "" && e.Username != filters.Username {
			continue
		}
		if filters.APIKeyID != "" && e.APIKeyID != filters.APIKeyID {
			continue
		}
		if filters.Action != "" && e.Action != filters.Action {
			continue
		}
		if filters.StartDate != nil && e.Timestamp.Before(*filters.StartDate) {
			continue
		}
		if filters.EndDate != nil && e.Timestamp.After(*filters.EndDate) {
			continue
		}
		out = append(out, e)
	}
	total := int64(len(out))

	// Cursor-based pagination: decode opaque cursor and skip entries until we pass the cursor ID.
	if filters.Cursor != "" {
		cursorID := filters.Cursor
		// Try to decode as base64 opaque token (pk|rk format where rk is the ID).
		if data, err := base64.StdEncoding.DecodeString(filters.Cursor); err == nil {
			parts := strings.SplitN(string(data), "|", 2)
			if len(parts) == 2 {
				cursorID = parts[1]
			}
		}
		found := false
		for i, e := range out {
			if e.ID == cursorID {
				out = out[i+1:]
				found = true
				break
			}
		}
		if !found {
			out = nil
		}
		total = -1 // unknown total in cursor mode
	} else {
		// Apply offset.
		offset := filters.Offset
		if offset > len(out) {
			offset = len(out)
		}
		out = out[offset:]
	}

	// Detect next page and apply limit.
	var nextCursor string
	if filters.Limit > 0 && filters.Limit < len(out) {
		out = out[:filters.Limit]
		if filters.Cursor != "" {
			lastID := out[filters.Limit-1].ID
			nextCursor = base64.StdEncoding.EncodeToString([]byte("mock|" + lastID))
		}
	}

	return &models.AuditLogResult{
		Data:       out,
		Total:      total,
		NextCursor: nextCursor,
	}, nil
}

func (m *MockAuditLogRepository) SetError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.err = err
}

// snapshot returns a copy of the stored entries.
func (m *MockAuditLogRepository) snapshot() []models.AuditLog {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return append([]models.AuditLog(nil), m.entries...)
}

// ---- APIKeyRepository mock ----

// ctxDone returns the error of a done ctx as the GORM repository does
// (WithContext), so the tests see a cancelled request.
func ctxDone(ctx context.Context, op string) error {
	if err := ctx.Err(); err != nil {
		return dberrors.NewDatabaseError(op, err)
	}
	return nil
}

type MockAPIKeyRepository struct {
	mu        sync.RWMutex
	keys      map[string]*models.APIKey   // by ID
	byPrefix  map[string][]*models.APIKey // by Prefix (slice for collision support)
	createErr error
	findErr   error
	deleteErr error
	listErr   error
}

func NewMockAPIKeyRepository() *MockAPIKeyRepository {
	return &MockAPIKeyRepository{
		keys:     make(map[string]*models.APIKey),
		byPrefix: make(map[string][]*models.APIKey),
	}
}

func (m *MockAPIKeyRepository) Create(ctx context.Context, key *models.APIKey) error {
	if err := ctxDone(ctx, "create"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.createErr != nil {
		return m.createErr
	}
	if key.ID == "" {
		key.ID = fmt.Sprintf("key-%d", len(m.keys)+1)
	}
	cp := *key
	m.keys[key.ID] = &cp
	m.byPrefix[key.Prefix] = append(m.byPrefix[key.Prefix], &cp)
	return nil
}

func (m *MockAPIKeyRepository) FindByID(ctx context.Context, userID, keyID string) (*models.APIKey, error) {
	if err := ctxDone(ctx, "find_by_id"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.findErr != nil {
		return nil, m.findErr
	}
	k, ok := m.keys[keyID]
	if !ok || k.UserID != userID {
		return nil, errors.New("not found")
	}
	cp := *k
	return &cp, nil
}

func (m *MockAPIKeyRepository) FindByIDs(ctx context.Context, keyIDs []string) ([]*models.APIKey, error) {
	if err := ctxDone(ctx, "find_by_ids"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.findErr != nil {
		return nil, m.findErr
	}
	var out []*models.APIKey
	for _, id := range keyIDs {
		if k, ok := m.keys[id]; ok {
			cp := *k
			out = append(out, &cp)
		}
	}
	return out, nil
}

func (m *MockAPIKeyRepository) FindByPrefix(ctx context.Context, prefix string) ([]*models.APIKey, error) {
	if err := ctxDone(ctx, "find_by_prefix"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.findErr != nil {
		return nil, m.findErr
	}
	ks, ok := m.byPrefix[prefix]
	if !ok || len(ks) == 0 {
		return nil, errors.New("not found")
	}
	out := make([]*models.APIKey, len(ks))
	for i, k := range ks {
		cp := *k
		out[i] = &cp
	}
	return out, nil
}

func (m *MockAPIKeyRepository) ListByUser(ctx context.Context, userID string) ([]*models.APIKey, error) {
	if err := ctxDone(ctx, "list_by_user"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.listErr != nil {
		return nil, m.listErr
	}
	var out []*models.APIKey
	for _, k := range m.keys {
		if k.UserID == userID {
			cp := *k
			out = append(out, &cp)
		}
	}
	return out, nil
}

func (m *MockAPIKeyRepository) UpdateLastUsed(ctx context.Context, userID, keyID string, t time.Time) error {
	if err := ctxDone(ctx, "update_last_used"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	k, ok := m.keys[keyID]
	if !ok || k.UserID != userID {
		return errors.New("not found")
	}
	k.LastUsedAt = &t
	return nil
}

func (m *MockAPIKeyRepository) Delete(ctx context.Context, userID, keyID string) error {
	if err := ctxDone(ctx, "delete"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.deleteErr != nil {
		return m.deleteErr
	}
	k, ok := m.keys[keyID]
	if !ok || k.UserID != userID {
		return errors.New("not found")
	}
	// Remove from byPrefix slice.
	if ks, exists := m.byPrefix[k.Prefix]; exists {
		for i, entry := range ks {
			if entry.ID == keyID {
				m.byPrefix[k.Prefix] = append(ks[:i], ks[i+1:]...)
				break
			}
		}
		if len(m.byPrefix[k.Prefix]) == 0 {
			delete(m.byPrefix, k.Prefix)
		}
	}
	delete(m.keys, keyID)
	return nil
}

// DeleteAllForUser removes every key of the user; honours deleteErr.
func (m *MockAPIKeyRepository) DeleteAllForUser(ctx context.Context, userID string) (int64, error) {
	if err := ctxDone(ctx, "delete_all_for_user"); err != nil {
		return 0, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.deleteErr != nil {
		return 0, m.deleteErr
	}
	var n int64
	for id, k := range m.keys {
		if k.UserID != userID {
			continue
		}
		if ks, exists := m.byPrefix[k.Prefix]; exists {
			kept := ks[:0]
			for _, entry := range ks {
				if entry.ID != id {
					kept = append(kept, entry)
				}
			}
			if len(kept) == 0 {
				delete(m.byPrefix, k.Prefix)
			} else {
				m.byPrefix[k.Prefix] = kept
			}
		}
		delete(m.keys, id)
		n++
	}
	return n, nil
}

func (m *MockAPIKeyRepository) SetCreateError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.createErr = err
}

func (m *MockAPIKeyRepository) SetFindError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.findErr = err
}

func (m *MockAPIKeyRepository) SetDeleteError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.deleteErr = err
}

func (m *MockAPIKeyRepository) SetListError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.listErr = err
}

// ---- ClusterRepository mock ----

type MockClusterRepository struct {
	mu         sync.RWMutex
	clusters   map[string]*models.Cluster
	defaultID  string
	err        error
	fetchErr   error
	defaultErr error
	// namesCalls counts NamesByIDs calls (batch lookup checks).
	namesCalls atomic.Int32
	// streamFlagCalls counts StreamFlagsByIDs calls; streamFlagIDs holds the
	// IDs of the last call.
	streamFlagCalls atomic.Int32
	streamFlagIDs   []string
}

func NewMockClusterRepository() *MockClusterRepository {
	return &MockClusterRepository{clusters: make(map[string]*models.Cluster)}
}

func (m *MockClusterRepository) Create(ctx context.Context, cl *models.Cluster) error {
	if err := ctxDone(ctx, "create"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	if cl.ID == "" {
		cl.ID = fmt.Sprintf("cluster-%d", len(m.clusters)+1)
	}
	cl.CreatedAt = time.Now()
	cl.UpdatedAt = time.Now()
	m.clusters[cl.ID] = cl
	if cl.IsDefault {
		m.defaultID = cl.ID
	}
	return nil
}

func (m *MockClusterRepository) FindByID(ctx context.Context, id string) (*models.Cluster, error) {
	if err := ctxDone(ctx, "find_by_id"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.fetchErr != nil {
		return nil, m.fetchErr
	}
	cl, ok := m.clusters[id]
	if !ok {
		return nil, dberrors.NewDatabaseError("FindByID", dberrors.ErrNotFound)
	}
	cp := *cl
	return &cp, nil
}

func (m *MockClusterRepository) Update(ctx context.Context, cl *models.Cluster) error {
	if err := ctxDone(ctx, "update"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	stored, ok := m.clusters[cl.ID]
	if !ok {
		return dberrors.NewDatabaseError("Update", dberrors.ErrNotFound)
	}
	cl.UpdatedAt = time.Now()
	// Like the GORM repository (#678): SetDefault and UpdateHealthStatus own
	// is_default and health_status.
	cp := *cl
	cp.IsDefault, cp.HealthStatus = stored.IsDefault, stored.HealthStatus
	m.clusters[cl.ID] = &cp
	return nil
}

func (m *MockClusterRepository) UpdateHealthStatus(ctx context.Context, id, status string) error {
	if err := ctxDone(ctx, "update_health_status"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	cl, ok := m.clusters[id]
	if !ok {
		return dberrors.NewDatabaseError("UpdateHealthStatus", dberrors.ErrNotFound)
	}
	cl.HealthStatus = status
	cl.UpdatedAt = time.Now()
	return nil
}

func (m *MockClusterRepository) Delete(ctx context.Context, id string) error {
	if err := ctxDone(ctx, "delete"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	if _, ok := m.clusters[id]; !ok {
		return dberrors.NewDatabaseError("Delete", dberrors.ErrNotFound)
	}
	delete(m.clusters, id)
	return nil
}

func (m *MockClusterRepository) List(ctx context.Context) ([]models.Cluster, error) {
	if err := ctxDone(ctx, "list"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	out := make([]models.Cluster, 0, len(m.clusters))
	for _, cl := range m.clusters {
		out = append(out, *cl)
	}
	return out, nil
}

func (m *MockClusterRepository) CountAll(ctx context.Context) (int, error) {
	if err := ctxDone(ctx, "count_all"); err != nil {
		return 0, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return 0, m.err
	}
	return len(m.clusters), nil
}

func (m *MockClusterRepository) NamesByIDs(ctx context.Context, ids []string) (map[string]string, error) {
	m.namesCalls.Add(1)
	if err := ctxDone(ctx, "names_by_ids"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	out := make(map[string]string, len(ids))
	for _, id := range ids {
		if cl, ok := m.clusters[id]; ok {
			out[id] = cl.Name
		}
	}
	return out, nil
}

func (m *MockClusterRepository) StreamFlagsByIDs(ctx context.Context, ids []string, includeDefault bool) (map[string]models.ClusterStreamFlags, error) {
	m.streamFlagCalls.Add(1)
	if err := ctxDone(ctx, "stream_flags_by_ids"); err != nil {
		return nil, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.streamFlagIDs = append([]string(nil), ids...)
	if m.err != nil {
		return nil, m.err
	}
	out := make(map[string]models.ClusterStreamFlags, len(ids)+1)
	for _, id := range ids {
		if cl, ok := m.clusters[id]; ok {
			out[id] = models.ClusterStreamFlags{PortForward: cl.AllowPortForward, Exec: cl.AllowExec}
		}
	}
	if includeDefault {
		for id, cl := range m.clusters {
			if cl.IsDefault || id == m.defaultID {
				out[models.DefaultClusterKey] = models.ClusterStreamFlags{PortForward: cl.AllowPortForward, Exec: cl.AllowExec}
				break
			}
		}
	}
	return out, nil
}

func (m *MockClusterRepository) CountByHealthStatus(ctx context.Context, status string) (int, error) {
	if err := ctxDone(ctx, "count_by_health_status"); err != nil {
		return 0, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return 0, m.err
	}
	count := 0
	for _, cl := range m.clusters {
		if cl.HealthStatus == status {
			count++
		}
	}
	return count, nil
}

func (m *MockClusterRepository) FindDefault(ctx context.Context) (*models.Cluster, error) {
	if err := ctxDone(ctx, "find_default"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.defaultErr != nil {
		return nil, m.defaultErr
	}
	if m.defaultID == "" {
		return nil, dberrors.NewDatabaseError("FindDefault", dberrors.ErrNotFound)
	}
	cl, ok := m.clusters[m.defaultID]
	if !ok {
		return nil, dberrors.NewDatabaseError("FindDefault", dberrors.ErrNotFound)
	}
	cp := *cl
	return &cp, nil
}

func (m *MockClusterRepository) SetDefault(ctx context.Context, id string) error {
	if err := ctxDone(ctx, "set_default"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	if _, ok := m.clusters[id]; !ok {
		return dberrors.NewDatabaseError("SetDefault", dberrors.ErrNotFound)
	}
	m.defaultID = id
	for cid, cl := range m.clusters {
		cp := *cl
		cp.IsDefault = cid == id
		m.clusters[cid] = &cp
	}
	return nil
}

func (m *MockClusterRepository) SetError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.err = err
}

func (m *MockClusterRepository) SetFetchError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.fetchErr = err
}

// ---- helpers ----

// ensure unused import doesn't cause compile error
var _ = fmt.Sprintf

// ---- UserFavoriteRepository mock ----

type MockUserFavoriteRepository struct {
	mu    sync.RWMutex
	items map[string]*models.UserFavorite // key = userID + ":" + entityType + ":" + entityID
	err   error
}

func NewMockUserFavoriteRepository() *MockUserFavoriteRepository {
	return &MockUserFavoriteRepository{items: make(map[string]*models.UserFavorite)}
}

func favKey(userID, entityType, entityID string) string {
	return userID + ":" + entityType + ":" + entityID
}

func (m *MockUserFavoriteRepository) Add(ctx context.Context, fav *models.UserFavorite) error {
	if err := ctxDone(ctx, "add"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	if fav.ID == "" {
		fav.ID = fmt.Sprintf("fav-%d", len(m.items)+1)
	}
	key := favKey(fav.UserID, fav.EntityType, fav.EntityID)
	// Idempotent — overwrite if exists.
	m.items[key] = fav
	return nil
}

func (m *MockUserFavoriteRepository) Remove(ctx context.Context, userID, entityType, entityID string) error {
	if err := ctxDone(ctx, "remove"); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	key := favKey(userID, entityType, entityID)
	if _, ok := m.items[key]; !ok {
		return errors.New("not found")
	}
	delete(m.items, key)
	return nil
}

func (m *MockUserFavoriteRepository) List(ctx context.Context, userID string) ([]*models.UserFavorite, error) {
	if err := ctxDone(ctx, "list"); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	var out []*models.UserFavorite
	for _, fav := range m.items {
		if fav.UserID == userID {
			cp := *fav
			out = append(out, &cp)
		}
	}
	return out, nil
}

func (m *MockUserFavoriteRepository) IsFavorite(ctx context.Context, userID, entityType, entityID string) (bool, error) {
	if err := ctxDone(ctx, "is_favorite"); err != nil {
		return false, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return false, m.err
	}
	key := favKey(userID, entityType, entityID)
	_, ok := m.items[key]
	return ok, nil
}

func (m *MockUserFavoriteRepository) SetError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.err = err
}

// ---- TemplateVersionRepository mock ----

type MockTemplateVersionRepository struct {
	mu       sync.RWMutex
	items    map[string]*models.TemplateVersion
	err      error
	fetchErr error
}

func NewMockTemplateVersionRepository() *MockTemplateVersionRepository {
	return &MockTemplateVersionRepository{items: make(map[string]*models.TemplateVersion)}
}

func (m *MockTemplateVersionRepository) Create(_ context.Context, v *models.TemplateVersion) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	m.items[v.ID] = v
	return nil
}

func (m *MockTemplateVersionRepository) ListByTemplate(_ context.Context, templateID string) ([]models.TemplateVersion, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	var out []models.TemplateVersion
	for _, v := range m.items {
		if v.TemplateID == templateID {
			out = append(out, *v)
		}
	}
	// Sort by CreatedAt descending.
	sort.Slice(out, func(i, j int) bool {
		if !out[i].CreatedAt.Equal(out[j].CreatedAt) {
			return out[i].CreatedAt.After(out[j].CreatedAt)
		}
		return out[i].ID > out[j].ID
	})
	return out, nil
}

func (m *MockTemplateVersionRepository) GetByID(_ context.Context, templateID, id string) (*models.TemplateVersion, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.fetchErr != nil {
		return nil, m.fetchErr
	}
	v, ok := m.items[id]
	if !ok || v.TemplateID != templateID {
		return nil, dberrors.NewDatabaseError("find", dberrors.ErrNotFound)
	}
	cp := *v
	return &cp, nil
}

func (m *MockTemplateVersionRepository) GetLatestByTemplate(_ context.Context, templateID string) (*models.TemplateVersion, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.fetchErr != nil {
		return nil, m.fetchErr
	}
	var latest *models.TemplateVersion
	for _, v := range m.items {
		if v.TemplateID == templateID {
			if latest == nil || v.CreatedAt.After(latest.CreatedAt) ||
				(v.CreatedAt.Equal(latest.CreatedAt) && v.ID > latest.ID) {
				cp := *v
				latest = &cp
			}
		}
	}
	if latest == nil {
		return nil, dberrors.NewDatabaseError("find", dberrors.ErrNotFound)
	}
	return latest, nil
}

func (m *MockTemplateVersionRepository) SetError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.err = err
}

func (m *MockTemplateVersionRepository) SetFetchError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.fetchErr = err
}

// ---- MockInstanceQuotaOverrideRepository ----

// MockInstanceQuotaOverrideRepository is an in-memory mock for models.InstanceQuotaOverrideRepository.
type MockInstanceQuotaOverrideRepository struct {
	mu    sync.RWMutex
	items map[string]*models.InstanceQuotaOverride // keyed by StackInstanceID
	err   error
}

func NewMockInstanceQuotaOverrideRepository() *MockInstanceQuotaOverrideRepository {
	return &MockInstanceQuotaOverrideRepository{items: make(map[string]*models.InstanceQuotaOverride)}
}

func (m *MockInstanceQuotaOverrideRepository) ListByInstanceIDs(_ context.Context, instanceIDs []string) ([]models.InstanceQuotaOverride, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	var out []models.InstanceQuotaOverride
	for _, id := range instanceIDs {
		if o, ok := m.items[id]; ok {
			out = append(out, *o)
		}
	}
	return out, nil
}

func (m *MockInstanceQuotaOverrideRepository) GetByInstanceID(_ context.Context, instanceID string) (*models.InstanceQuotaOverride, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	o, ok := m.items[instanceID]
	if !ok {
		return nil, dberrors.NewDatabaseError("GetByInstanceID", dberrors.ErrNotFound)
	}
	cp := *o
	return &cp, nil
}

func (m *MockInstanceQuotaOverrideRepository) Upsert(_ context.Context, override *models.InstanceQuotaOverride) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	if override.ID == "" {
		override.ID = "iqo-" + override.StackInstanceID
	}
	now := time.Now().UTC()
	if override.CreatedAt.IsZero() {
		override.CreatedAt = now
	}
	override.UpdatedAt = now
	cp := *override
	m.items[override.StackInstanceID] = &cp
	return nil
}

func (m *MockInstanceQuotaOverrideRepository) Delete(_ context.Context, instanceID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	if _, ok := m.items[instanceID]; !ok {
		return dberrors.NewDatabaseError("Delete", dberrors.ErrNotFound)
	}
	delete(m.items, instanceID)
	return nil
}

func (m *MockInstanceQuotaOverrideRepository) SetError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.err = err
}

// ---- InstanceFollowerRepository mock ----

// MockInstanceFollowerRepository is an in-memory InstanceFollowerRepository.
type MockInstanceFollowerRepository struct {
	mu sync.RWMutex
	// pairs maps instance ID -> set of user IDs.
	pairs map[string]map[string]bool
	err   error
}

func NewMockInstanceFollowerRepository() *MockInstanceFollowerRepository {
	return &MockInstanceFollowerRepository{pairs: make(map[string]map[string]bool)}
}

func (m *MockInstanceFollowerRepository) SetError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.err = err
}

func (m *MockInstanceFollowerRepository) Follow(_ context.Context, userID, instanceID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	if m.pairs[instanceID] == nil {
		m.pairs[instanceID] = make(map[string]bool)
	}
	m.pairs[instanceID][userID] = true
	return nil
}

func (m *MockInstanceFollowerRepository) Unfollow(_ context.Context, userID, instanceID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	delete(m.pairs[instanceID], userID)
	return nil
}

func (m *MockInstanceFollowerRepository) FollowState(_ context.Context, userID, instanceID string) (bool, int64, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return false, 0, m.err
	}
	users := m.pairs[instanceID]
	return users[userID], int64(len(users)), nil
}

func (m *MockInstanceFollowerRepository) ListUserIDsByInstance(_ context.Context, instanceID string) ([]string, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	ids := make([]string, 0, len(m.pairs[instanceID]))
	for id := range m.pairs[instanceID] {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids, nil
}

func (m *MockInstanceFollowerRepository) DeleteByInstance(_ context.Context, instanceID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	delete(m.pairs, instanceID)
	return nil
}

func (m *MockInstanceFollowerRepository) DeleteByUser(_ context.Context, userID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	for _, users := range m.pairs {
		delete(users, userID)
	}
	return nil
}

// ---- TeamRepository mock ----

// MockTeamRepository is an in-memory TeamRepository. It does not check that
// users exist.
type MockTeamRepository struct {
	mu      sync.RWMutex
	teams   map[string]models.Team
	members map[string]map[string]bool // team ID -> user IDs
	err     error
	// NamesCalls counts NamesByIDs calls (batch lookup checks).
	NamesCalls atomic.Int32
	// SyncBlock makes SyncOIDCMemberships wait for its context to end, as a
	// stalled database would.
	SyncBlock bool
	// SyncCalls records the SyncOIDCMemberships calls: user ID -> groups.
	SyncCalls []struct {
		UserID string
		Groups []string
	}
}

func NewMockTeamRepository() *MockTeamRepository {
	return &MockTeamRepository{teams: map[string]models.Team{}, members: map[string]map[string]bool{}}
}

func (m *MockTeamRepository) SetError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.err = err
}

func (m *MockTeamRepository) Create(_ context.Context, team *models.Team) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	if err := m.checkTeam(team); err != nil {
		return err
	}
	team.ID = uuid.New().String()
	m.teams[team.ID] = *team
	return nil
}

// checkTeam validates the team and rejects a name or group that another team
// has (without case), as the GORM repository does. The caller holds m.mu.
func (m *MockTeamRepository) checkTeam(team *models.Team) error {
	if err := team.Validate(); err != nil {
		return dberrors.NewDatabaseError("team", fmt.Errorf("%w: %s", dberrors.ErrValidation, err))
	}
	for id, t := range m.teams {
		if id == team.ID {
			continue
		}
		if strings.EqualFold(t.Name, team.Name) {
			return models.ErrTeamNameExists
		}
		if team.OIDCGroup != nil && t.OIDCGroup != nil && strings.EqualFold(*t.OIDCGroup, *team.OIDCGroup) {
			return models.ErrTeamGroupExists
		}
	}
	return nil
}

func (m *MockTeamRepository) FindByID(_ context.Context, id string) (*models.Team, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	t, ok := m.teams[id]
	if !ok {
		return nil, dberrors.NewDatabaseError("find_team", dberrors.ErrNotFound)
	}
	return &t, nil
}

func (m *MockTeamRepository) Update(_ context.Context, team *models.Team) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	if _, ok := m.teams[team.ID]; !ok {
		return dberrors.NewDatabaseError("update_team", dberrors.ErrNotFound)
	}
	if err := m.checkTeam(team); err != nil {
		return err
	}
	m.teams[team.ID] = *team
	return nil
}

func (m *MockTeamRepository) Delete(_ context.Context, id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return m.err
	}
	if _, ok := m.teams[id]; !ok {
		return dberrors.NewDatabaseError("delete_team", dberrors.ErrNotFound)
	}
	delete(m.teams, id)
	delete(m.members, id)
	return nil
}

func (m *MockTeamRepository) List(_ context.Context) ([]models.Team, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	out := make([]models.Team, 0, len(m.teams))
	for _, t := range m.teams {
		out = append(out, t)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

func (m *MockTeamRepository) AddMember(_ context.Context, teamID, userID string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return false, m.err
	}
	if _, ok := m.teams[teamID]; !ok {
		return false, dberrors.NewDatabaseError("add_team_member", dberrors.ErrNotFound)
	}
	if m.members[teamID] == nil {
		m.members[teamID] = map[string]bool{}
	}
	changed := !m.members[teamID][userID]
	m.members[teamID][userID] = true
	return changed, nil
}

func (m *MockTeamRepository) RemoveMember(_ context.Context, teamID, userID string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return false, m.err
	}
	changed := m.members[teamID][userID]
	delete(m.members[teamID], userID)
	return changed, nil
}

func (m *MockTeamRepository) ListMemberIDs(_ context.Context, teamID string) ([]string, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	ids := []string{}
	for id := range m.members[teamID] {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids, nil
}

func (m *MockTeamRepository) ListTeamIDsByUser(_ context.Context, userID string) ([]string, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	ids := []string{}
	for teamID, users := range m.members {
		if users[userID] {
			ids = append(ids, teamID)
		}
	}
	sort.Strings(ids)
	return ids, nil
}

func (m *MockTeamRepository) NamesByIDs(_ context.Context, ids []string) (map[string]string, error) {
	m.NamesCalls.Add(1)
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.err != nil {
		return nil, m.err
	}
	out := map[string]string{}
	for _, id := range ids {
		if t, ok := m.teams[id]; ok {
			out[id] = t.Name
		}
	}
	return out, nil
}

func (m *MockTeamRepository) SyncOIDCMemberships(ctx context.Context, userID string, groups []string) error {
	if m.SyncBlock {
		<-ctx.Done()
		return ctx.Err()
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.SyncCalls = append(m.SyncCalls, struct {
		UserID string
		Groups []string
	}{userID, groups})
	if m.err != nil {
		return m.err
	}
	for id, t := range m.teams {
		if t.OIDCGroup == nil {
			continue
		}
		wanted := false
		for _, g := range groups {
			wanted = wanted || strings.EqualFold(g, *t.OIDCGroup)
		}
		if m.members[id] == nil {
			m.members[id] = map[string]bool{}
		}
		if wanted {
			m.members[id][userID] = true
		} else {
			delete(m.members[id], userID)
		}
	}
	return nil
}

var _ models.TeamRepository = (*MockTeamRepository)(nil)

// teamMatches applies the team and team-member filters of a list like the
// GORM repositories. Empty filters match every row.
func teamMatches(teams *MockTeamRepository, teamID *string, filterTeam, memberID string) bool {
	if filterTeam != "" && (teamID == nil || *teamID != filterTeam) {
		return false
	}
	if memberID == "" {
		return true
	}
	if teamID == nil || teams == nil {
		return false
	}
	teams.mu.RLock()
	defer teams.mu.RUnlock()
	return teams.members[*teamID][memberID]
}

// ---- ActionRunRepository mock ----

// finalStatusCall is one SetJobFinalStatus call of MockActionRunRepository.
type finalStatusCall struct {
	InstanceID, Action, JobID, Status string
}

type MockActionRunRepository struct {
	mu         sync.Mutex
	runs       []models.ActionRun
	createErr  error
	listErr    error
	finalErr   error
	finalCalls []finalStatusCall
	// createCtxErrs holds ctx.Err() of each Create call.
	createCtxErrs []error
	lastLimit     int
}

func NewMockActionRunRepository() *MockActionRunRepository {
	return &MockActionRunRepository{}
}

func (m *MockActionRunRepository) Create(ctx context.Context, run *models.ActionRun) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.createCtxErrs = append(m.createCtxErrs, ctx.Err())
	if m.createErr != nil {
		return m.createErr
	}
	if run.ID == "" {
		run.ID = fmt.Sprintf("run-%03d", len(m.runs)+1)
	}
	if run.StartedAt.IsZero() {
		run.StartedAt = time.Now().UTC()
	}
	m.runs = append(m.runs, *run)
	return nil
}

// ListByInstance sorts newest first. The cursor is "after:<id>"; another
// value gives ErrValidation, as the GORM repository does for a bad cursor.
func (m *MockActionRunRepository) ListByInstance(_ context.Context, instanceID, cursor string, limit int) ([]models.ActionRun, string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.lastLimit = limit
	if m.listErr != nil {
		return nil, "", m.listErr
	}
	var rows []models.ActionRun
	for _, r := range m.runs {
		if r.InstanceID == instanceID {
			rows = append(rows, r)
		}
	}
	sort.Slice(rows, func(i, j int) bool {
		if !rows[i].StartedAt.Equal(rows[j].StartedAt) {
			return rows[i].StartedAt.After(rows[j].StartedAt)
		}
		return rows[i].ID > rows[j].ID
	})
	if cursor != "" {
		after, ok := strings.CutPrefix(cursor, "after:")
		if !ok {
			return nil, "", dberrors.NewDatabaseError("list_action_runs", fmt.Errorf("%w: invalid cursor", dberrors.ErrValidation))
		}
		for i, r := range rows {
			if r.ID == after {
				rows = rows[i+1:]
				break
			}
		}
	}
	if limit <= 0 {
		limit = models.DefaultActionRunPageSize
	}
	limit = min(limit, models.MaxActionRunPageSize)
	next := ""
	if len(rows) > limit {
		rows = rows[:limit]
		next = "after:" + rows[limit-1].ID
	}
	return rows, next, nil
}

func (m *MockActionRunRepository) SetJobFinalStatus(_ context.Context, instanceID, action, jobID, status string, finishedAt time.Time) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.finalCalls = append(m.finalCalls, finalStatusCall{InstanceID: instanceID, Action: action, JobID: jobID, Status: status})
	if m.finalErr != nil {
		return false, m.finalErr
	}
	for i := range m.runs {
		r := &m.runs[i]
		if r.InstanceID == instanceID && r.Action == action && r.JobID == jobID && r.JobStatus == "" && r.FinishedAt == nil {
			r.JobStatus = status
			at := finishedAt
			r.FinishedAt = &at
			return true, nil
		}
	}
	return false, nil
}

func (m *MockActionRunRepository) DeleteByInstance(_ context.Context, instanceID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	kept := m.runs[:0]
	for _, r := range m.runs {
		if r.InstanceID != instanceID {
			kept = append(kept, r)
		}
	}
	m.runs = kept
	return nil
}

// Runs returns a copy of the stored runs in insert order.
func (m *MockActionRunRepository) Runs() []models.ActionRun {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]models.ActionRun(nil), m.runs...)
}

// FinalCalls returns the SetJobFinalStatus calls.
func (m *MockActionRunRepository) FinalCalls() []finalStatusCall {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]finalStatusCall(nil), m.finalCalls...)
}

// CreateCtxErrs returns ctx.Err() of each Create call.
func (m *MockActionRunRepository) CreateCtxErrs() []error {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]error(nil), m.createCtxErrs...)
}

// LastLimit returns the limit of the last ListByInstance call.
func (m *MockActionRunRepository) LastLimit() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.lastLimit
}
