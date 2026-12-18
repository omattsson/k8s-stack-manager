import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Table, TableBody, TableCell, TableRow } from '@mui/material';
import TableScrollBox from '../index';

describe('TableScrollBox', () => {
  it('is a named region that Tab reaches', async () => {
    render(
      <TableScrollBox label="Clusters">
        <Table><TableBody><TableRow><TableCell>dev-east</TableCell></TableRow></TableBody></Table>
      </TableScrollBox>,
    );
    const region = screen.getByRole('region', { name: 'Clusters' });
    await userEvent.tab();
    expect(region).toHaveFocus();
    expect(region).toContainElement(screen.getByText('dev-east'));
  });
});
