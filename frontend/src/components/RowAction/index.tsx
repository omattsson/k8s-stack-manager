import { Link } from 'react-router-dom';
import { Button } from '@mui/material';

interface RowActionProps {
  /** The visible word, for example "Edit". */
  label: string;
  /** The row it acts on; the accessible name is "<label> <rowName>" (label in name, WCAG 2.5.3). */
  rowName: string;
  onClick?: () => void;
  /** A router path; renders a link instead of a button. */
  to?: string;
  destructive?: boolean;
}

const RowAction = ({ label, rowName, onClick, to, destructive }: RowActionProps) => (
  <Button
    variant="text"
    size="small"
    color={destructive ? 'error' : 'primary'}
    aria-label={`${label} ${rowName}`}
    onClick={onClick}
    {...(to ? { component: Link, to } : {})}
  >
    {label}
  </Button>
);

export default RowAction;
