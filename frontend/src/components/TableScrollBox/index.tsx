import type { ReactNode } from 'react';
import { TableContainer } from '@mui/material';
import { scrollBoxFocusSx } from '../../utils/visuallyHidden';

interface TableScrollBoxProps {
  /** The name of the table, for the region. */
  label: string;
  /** For a control that changes the table (aria-controls). */
  id?: string;
  children: ReactNode;
}

/** Scrolls a wide table sideways inside its own box; a Tab stop so keyboard users can scroll it. */
const TableScrollBox = ({ label, id, children }: TableScrollBoxProps) => (
  // relative: a visually hidden header (position absolute) stays inside the box and does not widen the page (#835).
  <TableContainer id={id} tabIndex={0} role="region" aria-label={label} sx={{ maxWidth: '100%', position: 'relative', ...scrollBoxFocusSx }}>
    {children}
  </TableContainer>
);

export default TableScrollBox;
