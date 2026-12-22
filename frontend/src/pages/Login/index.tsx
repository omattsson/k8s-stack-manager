import { useState, useEffect, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Box,
  TextField,
  Button,
  Typography,
  Paper,
  Alert,
  Divider,
  CircularProgress,
  FormLabel,
} from '@mui/material';
import SecurityOutlinedIcon from '@mui/icons-material/SecurityOutlined';
import { useAuth } from '../../context/AuthContext';
import { useBranding } from '../../context/BrandingContext';
import BrandLogo from '../../components/BrandLogo';
import { describeLoginError, describeSsoError } from './loginError';

const Login = () => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [ssoLoading, setSsoLoading] = useState(false);
  const { login, isAuthenticated, oidcConfig, oidcLoading, loginWithOIDC } = useAuth();
  const { title: appTitle } = useBranding();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const forceLocal = useMemo(() => searchParams.get('local') === 'true', [searchParams]);

  useEffect(() => {
    if (isAuthenticated) {
      navigate('/', { replace: true });
    }
  }, [isAuthenticated, navigate]);

  const handleSsoLogin = async () => {
    setSsoLoading(true);
    setError(null);
    try {
      await loginWithOIDC();
    } catch (err: unknown) {
      setError(describeSsoError(err));
      setSsoLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await login(username, password);
    } catch (err: unknown) {
      // Only a 401 means wrong credentials: a 5xx, the rate limiter (429) or a
      // network error must not send the user back to retype the password.
      setError(describeLoginError(err));
    } finally {
      setLoading(false);
    }
  };

  const showSso = oidcConfig?.enabled === true && !forceLocal;
  const showLocalAuth = forceLocal || !oidcConfig?.enabled || oidcConfig.local_auth_enabled !== false;

  if (oidcLoading) {
    return (
      <Box
        sx={{
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          minHeight: '60vh',
        }}
      >
        <CircularProgress />
      </Box>
    );
  }

  return (
    <Box
      sx={{
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        minHeight: '60vh',
        px: 2,
      }}
    >
      <Paper sx={{ p: 3.5, maxWidth: 380, width: '100%', display: 'flex', flexDirection: 'column', gap: 2 }}>
        <Box data-testid="login-branding" sx={{ display: 'flex', alignItems: 'center', gap: 1.25 }}>
          <BrandLogo size={32} />
          <Typography variant="h6" component="p" sx={{ fontWeight: 700 }}>
            {appTitle}
          </Typography>
        </Box>
        <Typography variant="h5" component="h1">
          Sign in
        </Typography>

        {error && <Alert severity="error">{error}</Alert>}

        {showSso && !showLocalAuth && (
          <Typography variant="body2" color="text.secondary">
            Sign in with your organization account
          </Typography>
        )}

        {showSso && (
          <Button
            variant="contained"
            fullWidth
            size="large"
            startIcon={ssoLoading ? undefined : <SecurityOutlinedIcon />}
            onClick={handleSsoLogin}
            disabled={ssoLoading}
            aria-label={ssoLoading ? `Signing in with ${oidcConfig?.provider_name || 'SSO'}` : undefined}
          >
            {ssoLoading ? (
              <CircularProgress size={24} color="inherit" />
            ) : (
              `Sign in with ${oidcConfig?.provider_name || 'SSO'}`
            )}
          </Button>
        )}

        {showSso && showLocalAuth && (
          <Divider>
            <Typography variant="body2" color="text.secondary">
              or with a local account
            </Typography>
          </Divider>
        )}

        {showLocalAuth && (
          <Box component="form" onSubmit={handleSubmit} sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
              <FormLabel htmlFor="login-username" required>Username</FormLabel>
              <TextField
                id="login-username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                fullWidth
                required
                autoComplete="username"
                autoFocus={!showSso}
              />
            </Box>
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
              <FormLabel htmlFor="login-password" required>Password</FormLabel>
              <TextField
                id="login-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                fullWidth
                required
                autoComplete="current-password"
              />
            </Box>
            <Button
              type="submit"
              variant={showSso ? 'outlined' : 'contained'}
              fullWidth
              disabled={loading}
              size="large"
            >
              {loading ? 'Signing in...' : 'Sign in'}
            </Button>
          </Box>
        )}
      </Paper>
    </Box>
  );
};

export default Login;
