package handlers

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"backend/internal/api/middleware"
	"backend/internal/auth"
	"backend/internal/config"
	"backend/internal/models"
	"backend/internal/sessionstore"
	"backend/pkg/dberrors"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

// OIDC handler message constants.
// Policy-rejection sentinels returned by provisionUser. Their Error() text is
// also used as the redirect error code, so it must stay stable. They let the
// callback classify expected rejections (disabled account, no auto-provision)
// separately from operational failures in login metrics.
var (
	errNoAccount       = errors.New("no_account")
	errAccountDisabled = errors.New("account_disabled")
)

const (
	errMsgAuthFailed = "auth_failed"
)

func redactSessionID(id string) string {
	if len(id) >= 8 {
		return id[:8] + "..."
	}
	return "***"
}

// CLITokenRequest is the request body for polling CLI auth status.
type CLITokenRequest struct {
	SessionID string `json:"session_id" binding:"required"`
}

// CLIAuthRequest is the optional body for starting CLI SSO authentication.
// When RedirectURI is a loopback URL — any IP for which net.IP.IsLoopback()
// is true (e.g. 127.0.0.1, [::1]) or the literal hostname "localhost", with
// http scheme and an explicit port in 1..65535 — the callback handler
// 302-redirects the browser directly to it with tokens in the query string
// (RFC 8252 loopback flow) instead of the HTML success page. Polling
// cli-token still works either way.
type CLIAuthRequest struct {
	RedirectURI string `json:"redirect_uri,omitempty"`
}

// isLoopbackRedirect reports whether s is a syntactically valid loopback HTTP
// URL: http://127.0.0.1:<port>, http://[::1]:<port>, or http://localhost:<port>,
// optional path and query. Port must be 1..65535. Only http (not https) — RFC
// 8252 §7.3 recommends http for native-app loopback. Userinfo and fragment are
// rejected to close two smuggling vectors.
func isLoopbackRedirect(s string) bool {
	u, err := url.Parse(s)
	if err != nil {
		return false
	}
	if u.Scheme != "http" {
		return false
	}
	if u.User != nil || u.Fragment != "" {
		return false
	}
	host := u.Hostname()
	if host == "" {
		return false
	}
	if host != "localhost" {
		ip := net.ParseIP(host)
		if ip == nil || !ip.IsLoopback() {
			return false
		}
	}
	portStr := u.Port()
	if portStr == "" {
		return false
	}
	port, err := strconv.Atoi(portStr)
	if err != nil || port < 1 || port > 65535 {
		return false
	}
	return true
}

var cliAuthSuccessPage = []byte(`<!DOCTYPE html>
<html><head><title>Authentication Successful</title></head>
<body style="font-family:system-ui,sans-serif;text-align:center;padding:60px">
<h1>Authentication successful</h1>
<p>You can close this tab and return to your terminal.</p>
</body></html>`)

// OIDCHandler handles OpenID Connect authentication endpoints.
type OIDCHandler struct {
	provider         *auth.Provider
	sessionStore     sessionstore.SessionStore
	userRepo         models.UserRepository
	refreshTokenRepo models.RefreshTokenRepository
	cfg              *config.OIDCConfig
	authCfg          *config.AuthConfig
	audit            models.AuditLogRepository // sign-in audit entries; nil writes none
	teams            models.TeamRepository     // group sync (#120); nil writes none
}

// NewOIDCHandler creates a new OIDCHandler.
func NewOIDCHandler(provider *auth.Provider, sessionStore sessionstore.SessionStore, userRepo models.UserRepository, cfg *config.OIDCConfig, authCfg *config.AuthConfig) *OIDCHandler {
	return &OIDCHandler{
		provider:     provider,
		sessionStore: sessionStore,
		userRepo:     userRepo,
		cfg:          cfg,
		authCfg:      authCfg,
	}
}

// SetAuditLogger sets the repository of the sign-in audit entries (#784).
func (h *OIDCHandler) SetAuditLogger(repo models.AuditLogRepository) {
	h.audit = repo
}

// SetTeamRepository sets the repository that the OIDC group sync writes to (#120).
func (h *OIDCHandler) SetTeamRepository(repo models.TeamRepository) {
	h.teams = repo
}

// SetRefreshTokenRepo sets the refresh token repository for the OIDC handler.
func (h *OIDCHandler) SetRefreshTokenRepo(repo models.RefreshTokenRepository) {
	h.refreshTokenRepo = repo
}

// GetConfig godoc
// @Summary      Get OIDC configuration
// @Description  Returns public OIDC configuration for the frontend (enabled status, provider name, local auth availability)
// @Tags         auth
// @Produce      json
// @Success      200 {object} map[string]interface{}
// @Router       /api/v1/auth/oidc/config [get]
func (h *OIDCHandler) GetConfig(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{
		"enabled":            h.cfg.Enabled,
		"provider_name":      deriveProviderName(h.cfg.ProviderURL),
		"local_auth_enabled": !h.cfg.Enabled || h.cfg.LocalAuth,
	})
}

// Authorize godoc
// @Summary      Start OIDC authorization flow
// @Description  Generates PKCE parameters and state, returns the IdP authorization URL for the frontend to redirect to
// @Tags         auth
// @Produce      json
// @Param        redirect query string false "Frontend URL to return to after authentication"
// @Success      200 {object} map[string]string
// @Failure      404 {object} map[string]string
// @Failure      500 {object} map[string]string
// @Router       /api/v1/auth/oidc/authorize [get]
func (h *OIDCHandler) Authorize(c *gin.Context) {
	if !h.cfg.Enabled {
		c.JSON(http.StatusNotFound, gin.H{"error": "OIDC is not enabled"})
		return
	}

	state, err := auth.GenerateState()
	if err != nil {
		slog.Error("Failed to generate OIDC state", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgInternalServerError})
		return
	}

	verifier, challenge, err := auth.GenerateCodeVerifier()
	if err != nil {
		slog.Error("Failed to generate PKCE code verifier", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgInternalServerError})
		return
	}

	redirectURL := c.DefaultQuery("redirect", "/")
	// Validate the redirect is a safe relative path — prevent open redirects.
	if !isSafeRedirect(redirectURL) {
		redirectURL = "/"
	}

	if err := h.sessionStore.SaveOIDCState(c.Request.Context(), state, sessionstore.OIDCStateData{
		CodeVerifier: verifier,
		RedirectURL:  redirectURL,
	}, h.cfg.StateTTL); err != nil {
		slog.Error("Failed to save OIDC state", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgInternalServerError})
		return
	}

	authURL := h.provider.AuthorizationURL(state, challenge)
	c.JSON(http.StatusOK, gin.H{"redirect_url": authURL})
}

// Callback godoc
// @Summary      OIDC callback
// @Description  Handles the IdP callback after user authentication. Exchanges the authorization code for tokens, provisions or updates the local user, and redirects to the frontend with a JWT.
// @Tags         auth
// @Produce      html
// @Param        code  query string true  "Authorization code from IdP"
// @Param        state query string true  "State parameter for CSRF validation"
// @Success      200   {string} string "CLI auth success page (HTML)"
// @Success      302   {string} string "Redirect to frontend with JWT"
// @Failure      302   {string} string "Redirect to login with error"
// @Failure      410   {string} string "CLI session expired (HTML)"
// @Failure      500   {string} string "Internal error (HTML, CLI flow only)"
// @Router       /api/v1/auth/oidc/callback [get]
func (h *OIDCHandler) Callback(c *gin.Context) {
	stateParam := c.Query("state")
	code := c.Query("code")

	// Validate state (one-time use — prevents CSRF and replay).
	stateData, stateErr := h.sessionStore.ConsumeOIDCState(c.Request.Context(), stateParam)
	if stateErr != nil || stateData == nil {
		// A store/decode error is an operational failure; a nil result with no
		// error means the state is missing, expired, or replayed — a rejected
		// login attempt. Count both so auth.login.total{method="oidc"} is
		// complete, but keep them in distinct outcome series.
		if stateErr != nil {
			slog.Error("OIDC state lookup failed", "error", stateErr)
			middleware.RecordLogin("oidc", "failure")
		} else {
			slog.Warn("OIDC callback with invalid or expired state")
			middleware.RecordLogin("oidc", "invalid")
		}
		c.Redirect(http.StatusFound, "/login?error=invalid_state")
		return
	}

	// Exchange authorization code for tokens.
	oidcUser, err := h.provider.Exchange(c.Request.Context(), code, stateData.CodeVerifier)
	if err != nil {
		slog.Error("OIDC token exchange failed", "error", err)
		middleware.RecordLogin("oidc", "failure")
		c.Redirect(http.StatusFound, "/login?error=auth_failed")
		return
	}

	// Provision or update local user. Detached from here on: a client cancel
	// must not leave the user sync or link half done (#656).
	ctx, cancel := detachedCtx(c)
	defer cancel()
	user, err := h.provisionUser(ctx, oidcUser)
	if err != nil {
		slog.Error("OIDC user provisioning failed", "error", err)
		// Policy rejections are expected outcomes, not operational failures;
		// keep them in distinct series to match local login.
		reason := "failure"
		switch {
		case errors.Is(err, errAccountDisabled):
			reason = "disabled"
			middleware.RecordLogin("oidc", "disabled")
		case errors.Is(err, errNoAccount):
			reason = "restricted"
			middleware.RecordLogin("oidc", "restricted")
		default:
			middleware.RecordLogin("oidc", "failure")
		}
		// A known local account names itself; else the username that
		// provisioning would give (from the verified token, not client input).
		entry := &models.AuditLog{
			Action: middleware.AuditActionLoginFailed, Username: oidcAuditName(oidcUser),
			AuthMethod: models.AuditAuthOIDC, Details: auditReason(reason),
		}
		var disabled *disabledAccountError
		if errors.As(err, &disabled) {
			entry.UserID, entry.Username = disabled.user.ID, disabled.user.Username
		}
		writeAuthAudit(c, h.audit, nil, entry)
		c.Redirect(http.StatusFound, "/login?error="+err.Error())
		return
	}

	h.syncTeamMemberships(ctx, user.ID, oidcUser.Groups)

	// The login is not complete until a token is generated and, for CLI flows,
	// the CLI session is updated. Default the outcome to "failure" and mark
	// "success" only on the real completion paths below, so JWT-generation or
	// CLI-session errors are recorded as failures rather than successes.
	loginOutcome := "failure"
	defer func() { middleware.RecordLogin("oidc", loginOutcome) }()
	defer func() {
		entry := &models.AuditLog{UserID: user.ID, Username: user.Username, AuthMethod: models.AuditAuthOIDC}
		if loginOutcome == "success" {
			entry.Action = middleware.AuditActionOIDCLogin
			if strings.HasPrefix(stateData.RedirectURL, "cli:") {
				entry.Details = `{"cli":true}`
			}
		} else {
			entry.Action = middleware.AuditActionLoginFailed
			entry.Details = auditReason(loginOutcome)
		}
		writeAuthAudit(c, h.audit, h.userRepo, entry)
	}()

	// Generate local JWT with OIDC-specific claims.
	expiration := h.authCfg.AccessTokenExpiration
	if h.refreshTokenRepo == nil {
		expiration = h.authCfg.JWTExpiration
	}

	isCLI := strings.HasPrefix(stateData.RedirectURL, "cli:")

	// With refresh tokens a browser login starts a session; the access token
	// carries its ID ("sid") for idle-timeout tracking. A CLI login gets only
	// its long-lived token: no session, no refresh cookie.
	startsSession := h.refreshTokenRepo != nil && !isCLI
	var sess refreshSession
	if startsSession {
		sess = newRefreshSession()
	}

	token, err := middleware.GenerateTokenWithOpts(middleware.GenerateTokenOptions{
		UserID:       user.ID,
		Username:     user.Username,
		DisplayName:  user.DisplayName,
		Role:         user.Role,
		Secret:       h.authCfg.JWTSecret,
		Expiration:   expiration,
		AuthProvider: "oidc",
		Email:        user.Email,
		SessionID:    sess.familyID,
	})
	if err != nil {
		slog.Error("Failed to generate JWT for OIDC user", "error", err)
		c.Redirect(http.StatusFound, "/login?error=auth_failed")
		return
	}

	// CLI can't use refresh token cookies, so issue a long-lived JWT. It is
	// signed here, before the user re-check below, so the re-check covers it.
	cliToken := token
	if isCLI && h.refreshTokenRepo != nil {
		longLived, err := middleware.GenerateTokenWithOpts(middleware.GenerateTokenOptions{
			UserID:       user.ID,
			Username:     user.Username,
			DisplayName:  user.DisplayName,
			Role:         user.Role,
			Secret:       h.authCfg.JWTSecret,
			Expiration:   h.authCfg.JWTExpiration,
			AuthProvider: "oidc",
			Email:        user.Email,
		})
		if err == nil {
			cliToken = longLived
		} else {
			slog.Warn("Failed to generate long-lived CLI token, using short-lived", "error", err)
		}
	}

	// Close the disable race: re-read the user after signing and before any
	// token is stored, returned, or a refresh token is persisted.
	if err := recheckUserActive(ctx, h.userRepo, user.ID); err != nil {
		switch {
		case errors.Is(err, errAccountDisabled):
			loginOutcome = "disabled"
			c.Redirect(http.StatusFound, "/login?error="+errAccountDisabled.Error())
		default:
			slog.Error("OIDC user re-check failed", "user_id", user.ID, "error", err)
			c.Redirect(http.StatusFound, "/login?error=auth_failed")
		}
		return
	}

	// Issue the refresh token cookie for a browser session.
	if startsSession {
		rawRefresh, refreshExpiry, issueErr := createRefreshToken(ctx, c, h.refreshTokenRepo, h.authCfg, user.ID, sess, "")
		if issueErr != nil {
			slog.Error("Failed to issue refresh token for OIDC user", "user_id", user.ID, "error", issueErr)
			// Continue — access token is still valid.
		} else {
			// Close the revoke race (same as local login): a revoke-all after
			// the issue must not leave a working session.
			if err := recheckSessionActive(ctx, h.refreshTokenRepo, sess.familyID); err != nil {
				abandonSession(ctx, h.refreshTokenRepo, sess.familyID)
				clearRefreshCookieWith(c, h.authCfg)
				if errors.Is(err, errSessionRevoked) {
					loginOutcome = "revoked"
				} else {
					slog.Error("OIDC session re-check failed", "user_id", user.ID, "family_id", sess.familyID, "error", err)
				}
				c.Redirect(http.StatusFound, "/login?error=auth_failed")
				return
			}
			writeRefreshCookie(c, h.authCfg, rawRefresh, refreshExpiry)
		}
	}

	// Check if this is a CLI auth session.
	if isCLI {
		sessionID := strings.TrimPrefix(stateData.RedirectURL, "cli:")

		if err := h.sessionStore.UpdateCLIAuth(c.Request.Context(), sessionID, sessionstore.CLIAuthData{
			Token:    cliToken,
			UserID:   user.ID,
			Username: user.Username,
			Status:   "completed",
		}); err != nil {
			if errors.Is(err, sessionstore.ErrSessionNotFound) {
				slog.Warn("CLI auth session expired or not found", "session_id", redactSessionID(sessionID))
				c.Data(http.StatusGone, "text/html; charset=utf-8", []byte(`<html><body><h1>Session Expired</h1><p>The CLI login session has expired. Please run the login command again.</p></body></html>`))
			} else {
				slog.Error("Failed to update CLI auth session", "session_id", redactSessionID(sessionID), "error", err)
				c.Data(http.StatusInternalServerError, "text/html; charset=utf-8", []byte(`<html><body><h1>Error</h1><p>Something went wrong. Please try again.</p></body></html>`))
			}
			return
		}

		// RFC 8252 loopback flow: redirect to the CLI's local server with tokens
		// as query params. The CLI's listener reads them and closes the browser
		// tab. Polling cli-token still works as a fallback for the same session
		// (UpdateCLIAuth above runs before this branch on purpose).
		if stateData.LoopbackURL != "" {
			// Merge into any existing query the CLI supplied (e.g. cli_state).
			// LoopbackURL was validated by isLoopbackRedirect at issuance time.
			loopURL, perr := url.Parse(stateData.LoopbackURL)
			if perr != nil {
				slog.Error("Stored loopback URL failed to parse", "error", perr)
				c.Data(http.StatusInternalServerError, "text/html; charset=utf-8", []byte(`<html><body><h1>Error</h1><p>Something went wrong. Please try again.</p></body></html>`))
				return
			}
			q := loopURL.Query()
			q.Set("access_token", cliToken)
			q.Set("token_type", "Bearer")
			q.Set("expires_in", strconv.Itoa(int(h.authCfg.JWTExpiration.Seconds())))
			loopURL.RawQuery = q.Encode()
			loginOutcome = "success"
			c.Redirect(http.StatusFound, loopURL.String())
			return
		}

		loginOutcome = "success"
		c.Data(http.StatusOK, "text/html; charset=utf-8", cliAuthSuccessPage)
		return
	}

	// Redirect to frontend with token.
	redirectPath := stateData.RedirectURL
	if redirectPath == "" {
		redirectPath = "/"
	}
	params := url.Values{}
	params.Set("token", token)
	params.Set("redirect", redirectPath)
	loginOutcome = "success"
	c.Redirect(http.StatusFound, "/auth/callback#"+params.Encode())
}

// CLIAuth godoc
// @Summary      Start CLI SSO authentication flow
// @Description  Generates a session ID and OIDC authorization URL for CLI-based SSO login. The CLI opens the returned login_url in a browser and polls cli-token until authentication completes. Optionally accepts a loopback `redirect_uri` (http scheme, any loopback IP such as 127.0.0.1 or [::1], or hostname "localhost", with an explicit port) for the RFC 8252 native-app flow — the callback then 302-redirects the browser directly to that URL with tokens in the query string, no polling needed.
// @Tags         auth
// @Accept       json
// @Produce      json
// @Param        request body CLIAuthRequest false "Optional loopback redirect_uri"
// @Success      200 {object} map[string]interface{} "session_id, login_url, expires_in"
// @Failure      400 {object} map[string]string "invalid redirect_uri"
// @Failure      404 {object} map[string]string
// @Failure      500 {object} map[string]string
// @Router       /api/v1/auth/oidc/cli-auth [post]
func (h *OIDCHandler) CLIAuth(c *gin.Context) {
	if !h.cfg.Enabled {
		c.JSON(http.StatusNotFound, gin.H{"error": "OIDC is not enabled"})
		return
	}

	// Optional body — accept empty / chunked / unknown-length bodies for
	// backward compatibility. Body==nil (from raw http.NewRequest with nil
	// body) is skipped; io.EOF (empty http.NoBody) is tolerated; any other
	// JSON error is a real malformed request.
	var req CLIAuthRequest
	if c.Request.Body != nil {
		if err := c.ShouldBindJSON(&req); err != nil && !errors.Is(err, io.EOF) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid request body"})
			return
		}
	}
	if req.RedirectURI != "" && !isLoopbackRedirect(req.RedirectURI) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "redirect_uri must be a loopback http URL (e.g. http://127.0.0.1:<port>, http://[::1]:<port>, or http://localhost:<port>) with port 1..65535"})
		return
	}

	sessionID := uuid.New().String()

	state, err := auth.GenerateState()
	if err != nil {
		slog.Error("Failed to generate OIDC state for CLI auth", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgInternalServerError})
		return
	}

	verifier, challenge, err := auth.GenerateCodeVerifier()
	if err != nil {
		slog.Error("Failed to generate PKCE code verifier for CLI auth", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgInternalServerError})
		return
	}

	cliTTL := h.cfg.StateTTL
	if cliTTL <= 0 {
		cliTTL = 5 * time.Minute
	}

	if err := h.sessionStore.SaveOIDCState(c.Request.Context(), state, sessionstore.OIDCStateData{
		CodeVerifier: verifier,
		RedirectURL:  "cli:" + sessionID,
		LoopbackURL:  req.RedirectURI,
	}, cliTTL); err != nil {
		slog.Error("Failed to save OIDC state for CLI auth", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgInternalServerError})
		return
	}

	if err := h.sessionStore.SaveCLIAuth(c.Request.Context(), sessionID, sessionstore.CLIAuthData{
		Status: "pending",
	}, cliTTL); err != nil {
		slog.Error("Failed to save CLI auth session", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgInternalServerError})
		return
	}

	authURL := h.provider.AuthorizationURL(state, challenge)
	c.JSON(http.StatusOK, gin.H{
		"session_id": sessionID,
		"login_url":  authURL,
		"expires_in": int(cliTTL.Seconds()),
	})
}

// CLIToken godoc
// @Summary      Poll CLI SSO authentication status
// @Description  Returns the current status of a CLI auth session. Returns pending while waiting for the user to complete browser authentication, or completed with a JWT token once done.
// @Tags         auth
// @Accept       json
// @Produce      json
// @Param        request body CLITokenRequest true "CLI token poll request"
// @Success      200 {object} map[string]interface{} "status, token (when completed), username, user_id"
// @Failure      400 {object} map[string]string
// @Failure      410 {object} map[string]string "session expired or not found"
// @Failure      500 {object} map[string]string
// @Router       /api/v1/auth/oidc/cli-token [post]
func (h *OIDCHandler) CLIToken(c *gin.Context) {
	var req CLITokenRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "session_id is required"})
		return
	}

	// Peek first to check for pending status without consuming.
	data, err := h.sessionStore.GetCLIAuth(c.Request.Context(), req.SessionID)
	if err != nil {
		slog.Error("Failed to look up CLI auth session", "session_id", redactSessionID(req.SessionID), "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgInternalServerError})
		return
	}
	if data == nil {
		c.JSON(http.StatusGone, gin.H{"error": "session expired or not found"})
		return
	}
	if data.Status == "pending" {
		c.JSON(http.StatusOK, gin.H{"status": "pending"})
		return
	}

	// Atomically consume the completed session — only one poll gets the token.
	consumed, err := h.sessionStore.ConsumeCLIAuth(c.Request.Context(), req.SessionID)
	if err != nil {
		slog.Error("Failed to consume CLI auth session", "session_id", redactSessionID(req.SessionID), "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": msgInternalServerError})
		return
	}
	if consumed == nil || consumed.Token == "" {
		c.JSON(http.StatusGone, gin.H{"error": "session expired or already consumed"})
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"status":   "completed",
		"token":    consumed.Token,
		"username": consumed.Username,
		"user_id":  consumed.UserID,
	})
}

// teamSyncTimeout bounds the OIDC team sync, so a stalled sync cannot use up
// the budget of the later login steps (#120).
var teamSyncTimeout = 5 * time.Second

// syncTeamMemberships applies the groups claim to the team rows of the user
// (#120). A nil list means the claim was missing: no change. A failure does not
// block the login, because teams give no rights.
func (h *OIDCHandler) syncTeamMemberships(ctx context.Context, userID string, groups []string) {
	if h.teams == nil || h.cfg.GroupsClaim == "" || groups == nil {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, teamSyncTimeout)
	defer cancel()
	if err := h.teams.SyncOIDCMemberships(ctx, userID, groups); err != nil {
		slog.Error("OIDC team sync failed", "user_id", userID, "error", err)
		return
	}
	slog.Info("OIDC team sync done", "user_id", userID, "groups", len(groups))
}

func (h *OIDCHandler) provisionUser(ctx context.Context, oidcUser *auth.OIDCUser) (*models.User, error) {
	// Try to find existing user by external ID.
	user, err := h.userRepo.FindByExternalID(ctx, "oidc", oidcUser.Subject)
	if err == nil && user != nil {
		return h.updateExistingOIDCUser(ctx, user, oidcUser)
	}

	// Distinguish "not found" from unexpected DB errors — only proceed
	// to user creation when the user genuinely doesn't exist.
	if err != nil && !isNotFoundError(err) {
		slog.Error("Failed to look up OIDC user", "external_id", oidcUser.Subject, "error", err)
		return nil, fmt.Errorf(errMsgAuthFailed)
	}

	// Check if a local user with the same username already exists — link it to OIDC.
	username := deriveOIDCUsername(oidcUser)
	existing, err := h.userRepo.FindByUsername(ctx, username)
	if err == nil && existing != nil {
		return h.linkLocalUserToOIDC(ctx, existing, oidcUser)
	}
	if err != nil && !isNotFoundError(err) {
		slog.Error("Failed to look up user by username", "username", username, "error", err)
		return nil, fmt.Errorf(errMsgAuthFailed)
	}

	// User not found — check auto-provisioning.
	if !h.cfg.AutoProvision {
		return nil, errNoAccount
	}

	return h.createOIDCUser(ctx, oidcUser)
}

// updateExistingOIDCUser syncs changed fields (email, display name, role) from the
// IdP response into the local user record.
func (h *OIDCHandler) updateExistingOIDCUser(ctx context.Context, user *models.User, oidcUser *auth.OIDCUser) (*models.User, error) {
	if user.Disabled {
		return nil, &disabledAccountError{user: user}
	}
	// Write only the changed profile columns: a full-row save would
	// overwrite a concurrent change of other columns (for example disabled).
	var upd models.UserProfileUpdate
	changed := false
	if oidcUser.Email != "" && user.Email != oidcUser.Email {
		user.Email = oidcUser.Email
		upd.Email = &user.Email
		changed = true
	}
	if oidcUser.Name != "" && user.DisplayName != oidcUser.Name {
		user.DisplayName = oidcUser.Name
		upd.DisplayName = &user.DisplayName
		changed = true
	}
	newRole := h.provider.MapRole(oidcUser.Roles)
	if newRole != user.Role {
		user.Role = newRole
		upd.Role = &user.Role
		changed = true
	}
	if changed {
		if updateErr := h.userRepo.UpdateProfile(ctx, user.ID, upd); updateErr != nil {
			slog.Error("Failed to update OIDC user", "user_id", user.ID, "error", updateErr)
			// Abort authentication to avoid issuing a token with
			// unpersisted changes (e.g., elevated role or new email).
			return nil, fmt.Errorf(errMsgAuthFailed)
		}
	}
	return user, nil
}

// linkLocalUserToOIDC converts a local user to an OIDC-linked user.
func (h *OIDCHandler) linkLocalUserToOIDC(ctx context.Context, user *models.User, oidcUser *auth.OIDCUser) (*models.User, error) {
	if user.Disabled {
		return nil, &disabledAccountError{user: user}
	}
	user.AuthProvider = "oidc"
	user.ExternalID = &oidcUser.Subject
	upd := models.UserProfileUpdate{LinkProvider: &user.AuthProvider, ExternalID: user.ExternalID}
	if oidcUser.Email != "" {
		user.Email = oidcUser.Email
		upd.Email = &user.Email
	}
	if oidcUser.Name != "" {
		user.DisplayName = oidcUser.Name
		upd.DisplayName = &user.DisplayName
	}
	user.Role = h.provider.MapRole(oidcUser.Roles)
	upd.Role = &user.Role
	user.PasswordHash = ""

	if err := h.userRepo.UpdateProfile(ctx, user.ID, upd); err != nil {
		slog.Error("Failed to link local user to OIDC", "user_id", user.ID, "error", err)
		return nil, fmt.Errorf(errMsgAuthFailed)
	}
	slog.Info("Local user linked to OIDC", "user_id", user.ID, "username", user.Username)
	return user, nil
}

// createOIDCUser provisions a new local user from the OIDC identity.
func (h *OIDCHandler) createOIDCUser(ctx context.Context, oidcUser *auth.OIDCUser) (*models.User, error) {
	username := deriveOIDCUsername(oidcUser)

	newUser := &models.User{
		ID:           uuid.New().String(),
		Username:     username,
		DisplayName:  oidcUser.Name,
		Role:         h.provider.MapRole(oidcUser.Roles),
		AuthProvider: "oidc",
		ExternalID:   &oidcUser.Subject,
		Email:        oidcUser.Email,
	}

	if createErr := h.userRepo.Create(ctx, newUser); createErr != nil {
		// Race condition: another request created the user between our check and create.
		// Retry the lookup to return the existing user.
		if isDuplicateError(createErr) {
			user, err := h.userRepo.FindByExternalID(ctx, "oidc", oidcUser.Subject)
			if err == nil && user != nil {
				return user, nil
			}
		}
		slog.Error("Failed to create OIDC user", "username", username, "error", createErr)
		return nil, fmt.Errorf(errMsgAuthFailed)
	}

	slog.Info("OIDC user provisioned", "user_id", newUser.ID, "username", username)
	return newUser, nil
}

// deriveOIDCUsername picks a stable username from the OIDC user info, preferring
// email, then preferred_username, then subject as a fallback. Display name
// (Name field) is never used as a username since it can contain spaces and change.
func deriveOIDCUsername(oidcUser *auth.OIDCUser) string {
	if oidcUser.Email != "" {
		return oidcUser.Email
	}
	if oidcUser.PreferredUsername != "" {
		return oidcUser.PreferredUsername
	}
	return oidcUser.Subject
}

func deriveProviderName(providerURL string) string {
	lower := strings.ToLower(providerURL)
	switch {
	case strings.Contains(lower, "login.microsoftonline.com"):
		return "Microsoft"
	case strings.Contains(lower, ".okta.com"):
		return "Okta"
	case strings.Contains(lower, "accounts.google.com"):
		return "Google"
	case strings.Contains(lower, "keycloak"):
		return "Keycloak"
	default:
		return "SSO Provider"
	}
}

// isSafeRedirect checks that the redirect target is a relative path,
// preventing open-redirect attacks via absolute URLs or protocol-relative URLs.
func isSafeRedirect(target string) bool {
	if target == "" {
		return false
	}
	// Must start with "/" and must not start with "//" (protocol-relative).
	if !strings.HasPrefix(target, "/") || strings.HasPrefix(target, "//") {
		return false
	}
	// Parse to reject paths containing scheme-like constructs (e.g., "/\evil.com").
	u, err := url.Parse(target)
	if err != nil {
		return false
	}
	return u.Scheme == "" && u.Host == ""
}

// isNotFoundError checks whether an error represents a "not found" condition,
// using the typed dberrors system with string fallback for legacy callers.
func isNotFoundError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, dberrors.ErrNotFound) {
		return true
	}
	return strings.Contains(err.Error(), "not found")
}

// isDuplicateError checks whether an error represents a duplicate key violation,
// using the typed dberrors system with string fallback for legacy callers.
func isDuplicateError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, dberrors.ErrDuplicateKey) {
		return true
	}
	msg := err.Error()
	return strings.Contains(msg, "duplicate key") || strings.Contains(msg, "Duplicate entry")
}

// oidcAuditName returns the username that provisioning gives a verified OIDC
// identity (deriveOIDCUsername), cut to the column size.
func oidcAuditName(u *auth.OIDCUser) string {
	if u == nil {
		return ""
	}
	return middleware.TruncateUTF8(deriveOIDCUsername(u), 100)
}

// disabledAccountError is errAccountDisabled with the local account, so the
// audit entry names the stored user, not only the token identity.
type disabledAccountError struct{ user *models.User }

func (e *disabledAccountError) Error() string        { return errAccountDisabled.Error() }
func (e *disabledAccountError) Is(target error) bool { return target == errAccountDisabled }
