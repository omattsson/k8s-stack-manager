import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ConfirmDialog from '../index';

describe('ConfirmDialog', () => {
  const defaultProps = {
    open: true,
    title: 'Delete Item',
    message: 'Are you sure you want to delete this item?',
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
  };

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('renders title and message when open', () => {
    render(<ConfirmDialog {...defaultProps} />);
    expect(screen.getByText('Delete Item')).toBeInTheDocument();
    expect(screen.getByText('Are you sure you want to delete this item?')).toBeInTheDocument();
  });

  it('renders a message with markup as the dialog description', () => {
    render(<ConfirmDialog {...defaultProps} message={<>Deletes the namespace <code>stack-a</code>.</>} />);
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription('Deletes the namespace stack-a.');
    expect(screen.getByText('stack-a').tagName).toBe('CODE');
  });

  it('renders default confirm and cancel button text', () => {
    render(<ConfirmDialog {...defaultProps} />);
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('renders custom confirm and cancel button text', () => {
    render(
      <ConfirmDialog {...defaultProps} confirmText="Yes, delete" cancelText="No, keep" />,
    );
    expect(screen.getByRole('button', { name: 'Yes, delete' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'No, keep' })).toBeInTheDocument();
  });

  it('calls onConfirm when confirm button is clicked', async () => {
    const user = userEvent.setup();
    render(<ConfirmDialog {...defaultProps} />);
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(defaultProps.onConfirm).toHaveBeenCalledTimes(1);
  });

  it('calls onCancel when cancel button is clicked', async () => {
    const user = userEvent.setup();
    render(<ConfirmDialog {...defaultProps} />);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(defaultProps.onCancel).toHaveBeenCalledTimes(1);
  });

  it('disables confirm while busy', () => {
    render(<ConfirmDialog {...defaultProps} busy />);
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it('does not render dialog content when open is false', () => {
    render(<ConfirmDialog {...defaultProps} open={false} />);
    expect(screen.queryByText('Delete Item')).not.toBeInTheDocument();
    expect(screen.queryByText('Are you sure you want to delete this item?')).not.toBeInTheDocument();
  });

  it('confirm button has error color (destructive variant)', () => {
    render(<ConfirmDialog {...defaultProps} />);
    const confirmButton = screen.getByRole('button', { name: 'Confirm' });
    expect(confirmButton).toHaveClass('MuiButton-contained');
    expect(confirmButton).toHaveClass('MuiButton-colorError');
  });

  describe('requireText', () => {
    const typed = { ...defaultProps, requireText: 'dev-east', confirmText: 'Delete' };
    const field = () => screen.getByRole('textbox', { name: 'Type "dev-east" to confirm' });
    const confirm = () => screen.getByRole('button', { name: 'Delete' });

    it('keeps confirm disabled until the text matches exactly', async () => {
      const user = userEvent.setup();
      render(<ConfirmDialog {...typed} />);
      expect(confirm()).toBeDisabled();
      await user.type(field(), 'dev-eas');
      expect(confirm()).toBeDisabled();
      await user.clear(field());
      await user.type(field(), 'DEV-EAST');
      expect(confirm()).toBeDisabled();
      await user.clear(field());
      await user.type(field(), 'dev-east');
      expect(confirm()).toBeEnabled();
      await user.click(confirm());
      expect(typed.onConfirm).toHaveBeenCalledTimes(1);
    });

    it('clears the text after cancel, so a reopened dialog starts disabled', async () => {
      const user = userEvent.setup();
      const { rerender } = render(<ConfirmDialog {...typed} />);
      await user.type(field(), 'dev-east');
      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      rerender(<ConfirmDialog {...typed} open={false} />);
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      rerender(<ConfirmDialog {...typed} open />);
      expect(field()).toHaveValue('');
      expect(confirm()).toBeDisabled();
    });

    it('clears the text when the parent closes the dialog', async () => {
      const user = userEvent.setup();
      const { rerender } = render(<ConfirmDialog {...typed} />);
      await user.type(field(), 'dev-east');
      rerender(<ConfirmDialog {...typed} open={false} />);
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      rerender(<ConfirmDialog {...typed} open />);
      expect(field()).toHaveValue('');
    });

    it('clears the text when the dialog reopens before its exit ends', async () => {
      const user = userEvent.setup();
      const { rerender } = render(<ConfirmDialog {...typed} />);
      await user.type(field(), 'dev-east');
      rerender(<ConfirmDialog {...typed} open={false} />);
      rerender(<ConfirmDialog {...typed} open />);
      expect(field()).toHaveValue('');
      expect(confirm()).toBeDisabled();
    });

    it('keeps the text while a confirm that leaves the dialog open runs', async () => {
      const user = userEvent.setup();
      render(<ConfirmDialog {...typed} />);
      await user.type(field(), 'dev-east');
      await user.click(confirm());
      expect(field()).toHaveValue('dev-east');
      expect(confirm()).toBeEnabled();
    });

    it('shows no text field without requireText', () => {
      render(<ConfirmDialog {...defaultProps} />);
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    });
  });

  it('is full screen below 900 px', () => {
    // MUI useMediaQuery(theme.breakpoints.down('md')) asks for max-width.
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes('max-width'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia;
    try {
      render(<ConfirmDialog {...defaultProps} />);
      expect(document.querySelector('.MuiDialog-paperFullScreen')).toBeInTheDocument();
    } finally {
      window.matchMedia = original;
    }
  });

  it('is not full screen on a wide screen', () => {
    render(<ConfirmDialog {...defaultProps} />);
    expect(document.querySelector('.MuiDialog-paperFullScreen')).not.toBeInTheDocument();
  });
});
