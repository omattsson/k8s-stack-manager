import { MenuItem, TextField } from '@mui/material';
import type { TextFieldProps } from '@mui/material';
import type { Team } from '../../types';

interface TeamSelectProps {
  teams: Team[];
  /** The team ID, or '' for no team. */
  value: string;
  onChange: (teamId: string) => void;
  size?: TextFieldProps['size'];
}

/** The Team field of the forms that create a stack, definition or template (#120). It gives no rights. */
const TeamSelect = ({ teams, value, onChange, size }: TeamSelectProps) => (
  <TextField
    label="Team"
    value={value}
    onChange={(e) => onChange(e.target.value)}
    select
    fullWidth
    size={size}
    slotProps={{ inputLabel: { shrink: true }, select: { displayEmpty: true } }}
    helperText="Used for filtering. It gives no extra rights."
  >
    <MenuItem value="">
      <em>No team</em>
    </MenuItem>
    {teams.map((t) => (
      <MenuItem key={t.id} value={t.id}>
        {t.name}
      </MenuItem>
    ))}
  </TextField>
);

export default TeamSelect;
