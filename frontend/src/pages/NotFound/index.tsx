import { Box, Button, Link } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import PageHeader from '../../components/PageHeader';
import EmptyState from '../../components/EmptyState';
import { useAuth } from '../../context/AuthContext';

const NotFound = () => {
  const { isAuthenticated, isLoading } = useAuth();
  return (
    <Box>
      <PageHeader title="Page not found" />
      <EmptyState
        title="This page does not exist"
        description="The link may be old, or the stack or template was deleted. Check the address, or start again from your stacks."
        // No links until the sign-in check ends: "Search all stacks" would appear later and move the row.
        action={!isLoading && (
          <Box sx={{ display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'center' }}>
            <Button variant="contained" component={RouterLink} to="/">
              Go to your stacks
            </Button>
            {isAuthenticated && (
              <Link component={RouterLink} to="/?scope=all&focus=search">
                Search all stacks
              </Link>
            )}
          </Box>
        )}
      />
    </Box>
  );
};

export default NotFound;
