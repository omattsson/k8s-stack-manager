import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import RowAction from '../index';

describe('RowAction', () => {
  it('has a name that starts with the visible label and names the row', async () => {
    const onClick = vi.fn();
    render(<RowAction label="Edit" rowName="dev-east" onClick={onClick} />);
    const button = screen.getByRole('button', { name: 'Edit dev-east' });
    expect(button).toHaveTextContent(/^Edit$/);
    await userEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('uses the error colour for a destructive action', () => {
    render(<RowAction label="Delete" rowName="dev-east" onClick={vi.fn()} destructive />);
    expect(screen.getByRole('button', { name: 'Delete dev-east' })).toHaveClass('MuiButton-colorError');
  });

  it('keeps the focus when disabled and ignores the click', async () => {
    const onClick = vi.fn();
    const { rerender } = render(<RowAction label="Test" rowName="dev-east" onClick={onClick} />);
    const button = screen.getByRole('button', { name: 'Test dev-east' });
    button.focus();
    rerender(<RowAction label="Test" rowName="dev-east" onClick={onClick} disabled />);
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('renders a link with `to`', () => {
    render(<RowAction label="Open" rowName="dev-east" to="/stack-instances/42" />, { wrapper: MemoryRouter });
    expect(screen.getByRole('link', { name: 'Open dev-east' })).toHaveAttribute('href', '/stack-instances/42');
  });

  it('calls onClick on a link with `to`', async () => {
    const onClick = vi.fn();
    render(<RowAction label="Open" rowName="dev-east" to="/stack-instances/42" onClick={onClick} />, { wrapper: MemoryRouter });
    await userEvent.click(screen.getByRole('link', { name: 'Open dev-east' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
