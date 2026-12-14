import { Box, Chip, type SxProps, type Theme } from '@mui/material';
import GroupsOutlinedIcon from '@mui/icons-material/GroupsOutlined';
import { visuallyHidden } from '../../utils/visuallyHidden';

interface TeamBadgeProps {
  teamName?: string;
  sx?: SxProps<Theme>;
}

/** The team of a stack, definition or template (#120). Nothing when there is no team. */
const TeamBadge = ({ teamName, sx }: TeamBadgeProps) =>
  teamName ? (
    <Chip
      size="small"
      variant="outlined"
      icon={<GroupsOutlinedIcon />}
      // A team name has up to 100 characters; the label ends in an ellipsis.
      sx={[{ maxWidth: 200 }, ...(Array.isArray(sx) ? sx : [sx])]}
      label={
        <>
          <Box component="span" sx={visuallyHidden}>
            Team:{' '}
          </Box>
          {teamName}
        </>
      }
    />
  ) : null;

export default TeamBadge;
