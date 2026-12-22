import { Fragment, useState } from 'react';
import { Box, Button, Chip, Collapse, TableCell, TableRow, Typography } from '@mui/material';
import type { AuditLog } from '../../types';
import EntityLink from '../EntityLink';
import { toneChipProps, type Tone } from '../StatusChip';
import { detailRows, entityTypeLabel } from './auditFormat';

const ACTION_TONE: Record<string, Tone> = { deploy: 'info', delete: 'error' };

interface AuditEntryRowProps {
  log: AuditLog;
  /** Show the entity column (the audit log page). */
  showEntity?: boolean;
  /** Show the entity type column only (the history of one entity). */
  showType?: boolean;
  isAdmin?: boolean;
}

/** One audit entry as a table row that expands to its details. */
const AuditEntryRow = ({ log, showEntity = false, showType = false, isAdmin = false }: AuditEntryRowProps) => {
  const [open, setOpen] = useState(false);
  const rows = detailRows(log, showEntity);
  const columns = 4 + (showEntity ? 1 : 0) + (showType ? 1 : 0);
  const tone = ACTION_TONE[log.action];
  return (
    <Fragment>
      <TableRow sx={{ '& > *': { borderBottom: open ? 'unset' : undefined } }}>
        <TableCell sx={{ whiteSpace: 'nowrap' }}>{new Date(log.timestamp).toLocaleString()}</TableCell>
        <TableCell>{log.username}</TableCell>
        <TableCell>{tone ? <Chip size="small" label={log.action} {...toneChipProps(tone)} /> : log.action}</TableCell>
        {showType && <TableCell>{log.entity_type}</TableCell>}
        {showEntity && (
          <TableCell>
            {entityTypeLabel(log.entity_type)}{' '}
            <EntityLink
              entityType={log.entity_type}
              entityId={log.entity_id}
              entityName={log.entity_name}
              action={log.action}
              isAdmin={isAdmin}
            />
          </TableCell>
        )}
        <TableCell align="right">
          <Button
            size="small"
            aria-label={open ? 'Hide details' : 'Show details'}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            disabled={rows.length === 0}
            sx={{ minHeight: { xs: 44, md: 'auto' } }}
          >
            {open ? 'Hide' : 'Details'}
          </Button>
        </TableCell>
      </TableRow>
      <TableRow>
        <TableCell sx={{ py: 0 }} colSpan={columns}>
          <Collapse in={open} timeout="auto" unmountOnExit>
            <Box component="dl" sx={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', columnGap: 2, rowGap: 0.5, my: 1 }}>
              {rows.map((r, i) => (
                <Fragment key={`${r.label}-${i}`}>
                  <Typography component="dt" variant="body2" color="text.secondary">{r.label}</Typography>
                  <Typography component="dd" variant="body2" sx={{ m: 0, wordBreak: 'break-word' }}>{r.value}</Typography>
                </Fragment>
              ))}
            </Box>
          </Collapse>
        </TableCell>
      </TableRow>
    </Fragment>
  );
};

export default AuditEntryRow;
