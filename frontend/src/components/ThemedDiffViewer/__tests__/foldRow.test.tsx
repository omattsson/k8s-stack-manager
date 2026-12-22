import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ThemeProvider } from '@mui/material';
import { createAppTheme } from '../../../theme';
import ThemedDiffViewer from '../index';

const lines = (n: number, last: string) => [...Array.from({ length: n }, (_, i) => `line ${i}`), last].join('\n');

const renderDiff = () =>
  render(
    <ThemeProvider theme={createAppTheme('light')}>
      <ThemedDiffViewer oldValue={lines(30, 'old')} newValue={lines(30, 'new')} />
    </ThemeProvider>,
  );

describe('ThemedDiffViewer fold row', () => {
  it('has one control per folded block: the row is not a second, nested button (axe nested-interactive)', async () => {
    const { container } = renderDiff();
    await waitFor(() => expect(container.querySelector('tr[class*="code-fold"]')).not.toBeNull());
    expect(container.querySelectorAll('tr[role="button"], tr[tabindex]')).toHaveLength(0);
    expect(screen.getByRole('button', { name: /@@/ })).toBeInTheDocument();
  });

  it('the fold button still expands the hidden lines', async () => {
    const { container } = renderDiff();
    fireEvent.click(await screen.findByRole('button', { name: /@@/ }));
    await waitFor(() => expect(screen.getAllByText('line 0').length).toBeGreaterThan(0));
    expect(container.querySelectorAll('tr[role="button"]')).toHaveLength(0);
  });
});
