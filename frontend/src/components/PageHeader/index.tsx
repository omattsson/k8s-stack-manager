import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Box, Breadcrumbs, Link as MuiLink, Typography } from '@mui/material';

export interface Crumb {
  label: string;
  /** Leave out for the current page. */
  to?: string;
}

interface PageHeaderProps {
  title: string;
  /** One line on what the page is for. */
  description?: ReactNode;
  breadcrumbs?: Crumb[];
  actions?: ReactNode;
  /** Shown under the description, for example a status line. */
  children?: ReactNode;
}

export const PageBreadcrumbs = ({ items }: { items: Crumb[] }) => (
  <Breadcrumbs aria-label="Breadcrumb" sx={{ mb: 1 }}>
    {items.map((c, i) =>
      c.to ? (
        <MuiLink key={`${i}-${c.label}`} component={Link} to={c.to} underline="hover" color="inherit"
          // 44 px targets below md (#824).
          sx={{ display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, md: 'auto' }, minWidth: { xs: 44, md: 'auto' } }}>{c.label}</MuiLink>
      ) : (
        <Typography key={`${i}-${c.label}`} color="text.primary" aria-current="page">{c.label}</Typography>
      ),
    )}
  </Breadcrumbs>
);

const PageHeader = ({ title, description, breadcrumbs, actions, children }: PageHeaderProps) => (
  <Box component="header" sx={{ mb: 3 }}>
    {breadcrumbs?.length ? <PageBreadcrumbs items={breadcrumbs} /> : null}
    <Box
      sx={{
        display: 'flex', gap: 2, justifyContent: 'space-between',
        // Below 900 px the actions go under the title.
        flexDirection: { xs: 'column', md: 'row' }, alignItems: { xs: 'flex-start', md: 'center' },
      }}
    >
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="h4" component="h1" sx={{ overflowWrap: 'anywhere' }}>{title}</Typography>
        {description && <Typography color="text.secondary" sx={{ mt: 0.5 }}>{description}</Typography>}
        {children}
      </Box>
      {actions && <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>{actions}</Box>}
    </Box>
  </Box>
);

export default PageHeader;
