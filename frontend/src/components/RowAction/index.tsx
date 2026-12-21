import { Link } from 'react-router-dom';
import { Button } from '@mui/material';
import { revealOnFocus } from '../../utils/visuallyHidden';

type RowActionProps = {
  /** The visible word, for example "Edit". */
  label: string;
  /** The row it acts on; the accessible name is "<label> <rowName>" (label in name, WCAG 2.5.3). */
  rowName: string;
  destructive?: boolean;
  /** Looks and acts disabled but keeps the focus (aria-disabled), for an action that is running. */
  disabled?: boolean;
} & (
  | { onClick: () => void; to?: never }
  /** A router path; renders a link instead of a button. onClick runs before the navigation. */
  | { to: string; onClick?: () => void }
);

const RowAction = ({ label, rowName, onClick, to, destructive, disabled }: RowActionProps) => (
  <Button
    variant="text"
    size="small"
    color={destructive ? 'error' : 'primary'}
    aria-label={`${label} ${rowName}`}
    onClick={disabled ? undefined : onClick}
    onFocus={revealOnFocus}
    aria-disabled={disabled || undefined}
    sx={disabled ? { color: 'text.disabled' } : undefined}
    {...(to ? { component: Link, to } : {})}
  >
    {label}
  </Button>
);

export default RowAction;
