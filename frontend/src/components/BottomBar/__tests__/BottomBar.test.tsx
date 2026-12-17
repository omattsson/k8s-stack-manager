import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider, getContrastRatio } from '@mui/material/styles';
import BottomBar from '../index';
import { createAppTheme } from '../../../theme';

const save = { label: 'Save and deploy', onClick: vi.fn() };
const others = [{ label: 'Discard', onClick: vi.fn() }, { label: 'Save', onClick: vi.fn() }];

const phone = () => {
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
  return () => { window.matchMedia = original; };
};

describe('BottomBar', () => {
  afterEach(() => { vi.clearAllMocks(); vi.restoreAllMocks(); });

  it('disables an action and its More menu item when disabled', async () => {
    const off = [{ label: 'Discard', onClick: vi.fn(), disabled: true }];
    const { unmount } = render(
      <BottomBar label="Unsaved changes" summary="1 change" mainAction={{ ...save, disabled: true }} actions={off} />,
    );
    expect(screen.getByRole('button', { name: 'Discard' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save and deploy' })).toBeDisabled();
    unmount();

    const restore = phone();
    try {
      render(<BottomBar label="Unsaved changes" summary="1 change" actions={off} />);
      await userEvent.click(screen.getByRole('button', { name: 'More' }));
      expect(screen.getByRole('menuitem', { name: 'Discard' })).toHaveAttribute('aria-disabled', 'true');
    } finally {
      restore();
    }
  });

  it('announces the warning in a polite live region that is there before the warning', () => {
    const { rerender } = render(<BottomBar label="Page actions" summary="1 change" mainAction={{ label: 'Save', onClick: () => {} }} />);
    const live = screen.getByRole('region', { name: 'Page actions' }).querySelector('[aria-live="polite"]');
    expect(live).not.toBeNull();
    rerender(<BottomBar label="Page actions" summary="1 change" warning="Failed to save" mainAction={{ label: 'Save', onClick: () => {} }} />);
    expect(live).toHaveTextContent('Failed to save');
  });

  it('is a named region with the summary, the warning and every action, main action last', async () => {
    render(
      <BottomBar label="Unsaved changes" summary="3 changes" warning="Deploy restarts 2 pods" mainAction={save} actions={others} />,
    );
    const bar = screen.getByRole('region', { name: 'Unsaved changes' });
    expect(bar).toHaveTextContent('3 changes');
    expect(bar).toHaveTextContent('Deploy restarts 2 pods');
    expect(within(bar).getAllByRole('button').map((b) => b.textContent)).toEqual(['Discard', 'Save', 'Save and deploy']);
    await userEvent.click(within(bar).getByRole('button', { name: 'Save' }));
    expect(others[1].onClick).toHaveBeenCalledTimes(1);
  });

  it('works with only a main action (create) and only actions (bulk)', () => {
    const { unmount } = render(<BottomBar label="New stack" summary="Ready to create" mainAction={{ label: 'Create stack', onClick: vi.fn() }} />);
    expect(screen.getByRole('button', { name: 'Create stack' })).toBeInTheDocument();
    unmount();
    render(<BottomBar label="Bulk actions" summary="4 selected" actions={[{ label: 'Delete', onClick: vi.fn() }]} />);
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
  });

  it('on a phone, keeps the summary and the main action, and moves the other actions into More', async () => {
    const restore = phone();
    try {
      render(<BottomBar label="Unsaved changes" summary="3 changes" mainAction={save} actions={others} />);
      const bar = screen.getByRole('region', { name: 'Unsaved changes' });
      expect(within(bar).getAllByRole('button').map((b) => b.textContent)).toEqual(['More', 'Save and deploy']);
      await userEvent.click(within(bar).getByRole('button', { name: 'More' }));
      await userEvent.click(screen.getByRole('menuitem', { name: 'Discard' }));
      expect(others[0].onClick).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  it('comes after the page content in the Tab order', async () => {
    render(
      <>
        <button type="button">Last row</button>
        <BottomBar label="Unsaved changes" summary="3 changes" mainAction={save} actions={others} />
      </>,
    );
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Last row' })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Discard' })).toHaveFocus();
  });

  it('sets scroll-padding-bottom to its height while it shows, so it never hides a focused control', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(64);
    const { unmount } = render(<BottomBar label="Unsaved changes" summary="3 changes" mainAction={save} />);
    expect(document.documentElement.style.scrollPaddingBottom).toBe('64px');
    unmount();
    expect(document.documentElement.style.scrollPaddingBottom).toBe('');
  });

  it('updates scroll-padding-bottom when the bar changes height', () => {
    let resized: () => void = () => {};
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: () => void) { resized = cb; }
      observe() {}
      disconnect() {}
    });
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(64);
    const { unmount } = render(<BottomBar label="Unsaved changes" summary="3 changes" mainAction={save} />);
    height.mockReturnValue(96);
    resized();
    expect(document.documentElement.style.scrollPaddingBottom).toBe('96px');
    unmount();
    vi.unstubAllGlobals();
  });

  it('keeps the padding of the tallest bar that still shows', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('aria-label') === 'Bulk actions' ? 96 : 64;
    });
    const first = render(<BottomBar label="Bulk actions" summary="2 selected" actions={others} />);
    const second = render(<BottomBar label="Unsaved changes" summary="3 changes" mainAction={save} />);
    expect(document.documentElement.style.scrollPaddingBottom).toBe('96px');
    second.unmount();
    expect(document.documentElement.style.scrollPaddingBottom).toBe('96px');
    first.unmount();
    expect(document.documentElement.style.scrollPaddingBottom).toBe('');
  });

  it('scrolls a focused field that the new bar covers into view, without moving focus', () => {
    const field = document.createElement('input');
    document.body.appendChild(field);
    field.focus();
    const scroll = vi.fn();
    field.scrollIntoView = scroll;
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(64);
    vi.spyOn(field, 'getBoundingClientRect').mockReturnValue({ top: 760, bottom: 790 } as DOMRect);
    const { unmount } = render(<BottomBar label="Unsaved changes" summary="1 change" mainAction={save} />);
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
    expect(field).toHaveFocus();
    unmount();
    field.remove();
  });

  it('leaves a focused field alone when the bar does not cover it', () => {
    const field = document.createElement('input');
    document.body.appendChild(field);
    field.focus();
    const scroll = vi.fn();
    field.scrollIntoView = scroll;
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(64);
    vi.spyOn(field, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 130 } as DOMRect);
    const { unmount } = render(<BottomBar label="Unsaved changes" summary="1 change" mainAction={save} />);
    expect(scroll).not.toHaveBeenCalled();
    unmount();
    field.remove();
  });

  it('tells a screen reader whether the More menu is open', async () => {
    const restore = phone();
    try {
      render(<BottomBar label="Unsaved changes" summary="3 changes" mainAction={save} actions={others} />);
      const more = screen.getByRole('button', { name: 'More' });
      expect(more).toHaveAttribute('aria-expanded', 'false');
      await userEvent.click(more);
      expect(more).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByRole('menu', { name: 'More' })).toBeInTheDocument();
    } finally {
      restore();
    }
  });

  it.each(['light', 'dark'] as const)('draws the focus ring in the bar text colour in %s mode', async (mode) => {
    const theme = createAppTheme(mode);
    render(
      <ThemeProvider theme={theme}>
        <BottomBar label="Unsaved changes" summary="3 changes" mainAction={save} actions={others} />
      </ThemeProvider>,
    );
    await userEvent.tab();
    const discard = screen.getByRole('button', { name: 'Discard' });
    expect(discard).toHaveFocus();
    expect(discard).toHaveClass('Mui-focusVisible');
    expect(window.getComputedStyle(discard).outlineColor).toBe(window.getComputedStyle(screen.getByText('3 changes')).color);
  });

  it.each(['light', 'dark'] as const)('reaches 4.5:1 for the summary and the warning in %s mode', (mode) => {
    render(
      <ThemeProvider theme={createAppTheme(mode)}>
        <BottomBar label="Unsaved changes" summary="3 changes" warning="Deploy restarts 2 pods" mainAction={save} />
      </ThemeProvider>,
    );
    const bg = window.getComputedStyle(screen.getByRole('region', { name: 'Unsaved changes' })).backgroundColor;
    for (const text of ['3 changes', 'Deploy restarts 2 pods']) {
      const color = window.getComputedStyle(screen.getByText(text)).color;
      expect(getContrastRatio(color, bg)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
