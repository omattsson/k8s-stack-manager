import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Box, Breadcrumbs, Link as MuiLink, Typography } from '@mui/material';

interface Crumb {
  label: string;
  /** Leave out for the current page. */
  to?: string;
}

interface PageHeaderProps {
  title: string;
  /** One line on what the page is for. */
  description?: string;
  breadcrumbs?: Crumb[];
  actions?: ReactNode;
}

const PageHeader = ({ title, description, breadcrumbs, actions }: PageHeaderProps) => (
  <Box component="header" sx={{ mb: 3 }}>
    {breadcrumbs && (
      <Breadcrumbs aria-label="Breadcrumb" sx={{ mb: 1 }}>
        {breadcrumbs.map((c) =>
          c.to ? (
            <MuiLink key={c.label} component={Link} to={c.to} underline="hover" color="inherit">{c.label}</MuiLink>
          ) : (
            <Typography key={c.label} color="text.primary" aria-current="page">{c.label}</Typography>
          ),
        )}
      </Breadcrumbs>
    )}
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 2 }}>
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="h4" component="h1" sx={{ overflowWrap: 'anywhere' }}>{title}</Typography>
        {description && <Typography color="text.secondary" sx={{ mt: 0.5 }}>{description}</Typography>}
      </Box>
      {actions && <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>{actions}</Box>}
    </Box>
  </Box>
);

export default PageHeader;
