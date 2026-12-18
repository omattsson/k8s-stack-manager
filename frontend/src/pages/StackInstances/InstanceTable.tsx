import { Box, Checkbox, Link, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import TableScrollBox from '../../components/TableScrollBox';
import StatusChip from '../../components/StatusChip';
import ExpiryChip from './ExpiryChip';
import PodHealthIcon from './PodHealthIcon';
import FavoriteButton from '../../components/FavoriteButton';
import InstanceQuickActions from './InstanceQuickActions';
import { timeAgo } from '../../utils/timeAgo';
import { visuallyHidden } from '../../utils/visuallyHidden';
import type { NamespaceStatus, StackInstance } from '../../types';

interface InstanceTableProps {
  instances: StackInstance[];
  selectedIds: ReadonlySet<string>;
  selectableIds: ReadonlySet<string>;
  clusterNames: ReadonlyMap<string, string>;
  urls: Record<string, string>;
  canModify: (instance: StackInstance) => boolean;
  busyIds: ReadonlySet<string>;
  favoriteIds: ReadonlySet<string>;
  health: Record<string, NamespaceStatus['status']>;
  onFavoriteChange: (id: string, favorited: boolean) => void;
  onToggleSelect: (id: string) => void;
  onDeploy: (instance: StackInstance) => void;
  onStop: (instance: StackInstance) => void;
  onExtended: (id: string, expiresAt: string) => void;
}

/** The stack list as a table: one row per stack, with the actions of the cards. */
const InstanceTable = ({
  instances, selectedIds, selectableIds, clusterNames, urls, canModify, busyIds, favoriteIds, health, onFavoriteChange, onToggleSelect, onDeploy, onStop, onExtended,
}: InstanceTableProps) => {
  const selectable = selectableIds.size > 0;
  return (
    <TableScrollBox label="Stacks">
      <Table size="small">
        <TableHead>
          <TableRow>
            {selectable && <TableCell padding="checkbox"><Box component="span" sx={visuallyHidden}>Select</Box></TableCell>}
            <TableCell>Name</TableCell>
            <TableCell>Status</TableCell>
            <TableCell>Branch</TableCell>
            <TableCell>Owner</TableCell>
            <TableCell>Cluster</TableCell>
            <TableCell>Expiry</TableCell>
            <TableCell>Deployed</TableCell>
            <TableCell>Actions</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {instances.map((instance) => (
            <TableRow key={instance.id} hover selected={selectedIds.has(instance.id)}>
              {selectable && (
                <TableCell padding="checkbox">
                  {selectableIds.has(instance.id) && (
                    <Checkbox
                      size="small"
                      checked={selectedIds.has(instance.id)}
                      onChange={() => onToggleSelect(instance.id)}
                      slotProps={{ input: { 'aria-label': `Select ${instance.name}` } }}
                    />
                  )}
                </TableCell>
              )}
              <TableCell sx={{ maxWidth: 280 }}>
                <FavoriteButton
                  entityType="instance"
                  entityId={instance.id}
                  initialFavorited={favoriteIds.has(instance.id)}
                  onChange={(favorited) => onFavoriteChange(instance.id, favorited)}
                />
                <Link component={RouterLink} to={`/stack-instances/${instance.id}`} underline="hover" sx={{ fontWeight: 500 }}>
                  {instance.name}
                </Link>
                {instance.status === 'error' && instance.error_message && (
                  <Typography variant="body2" color="error" noWrap title={instance.error_message}>
                    {instance.error_message}
                  </Typography>
                )}
              </TableCell>
              <TableCell sx={{ whiteSpace: 'nowrap' }}>
                <StatusChip status={instance.status} deleting={instance.delete_after_clean} />
                <PodHealthIcon status={health[instance.id]} instanceStatus={instance.status} />
              </TableCell>
              <TableCell sx={{ fontFamily: (t) => t.typography.fontFamilyMono }}>{instance.branch}</TableCell>
              <TableCell>{instance.owner_username}</TableCell>
              <TableCell>{instance.cluster_id ? clusterNames.get(instance.cluster_id) : undefined}</TableCell>
              <TableCell><ExpiryChip instance={instance} sx={{ mt: 0 }} /></TableCell>
              <TableCell sx={{ whiteSpace: 'nowrap' }}>
                {instance.last_deployed_at && (
                  <span title={new Date(instance.last_deployed_at).toLocaleString()}>{timeAgo(instance.last_deployed_at)}</span>
                )}
              </TableCell>
              <TableCell>
                <InstanceQuickActions
                  instance={instance}
                  canModify={canModify(instance)}
                  url={urls[instance.id]}
                  busy={busyIds.has(instance.id)}
                  sx={{ flexWrap: 'nowrap' }}
                  onDeploy={onDeploy}
                  onStop={onStop}
                  onExtended={onExtended}
                />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableScrollBox>
  );
};

export default InstanceTable;
