import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ThemeProvider, getContrastRatio } from '@mui/material/styles';
import StatusChip from '../index';
import { createAppTheme } from '../../../theme';

const renderChip = (ui: React.ReactElement, mode: 'light' | 'dark' = 'light') =>
  render(<ThemeProvider theme={createAppTheme(mode)}>{ui}</ThemeProvider>);

const chipOf = (word: string) => screen.getByText(word).closest('.MuiChip-root') as HTMLElement;

describe('StatusChip', () => {
  it.each([
    ['draft', 'Draft', 'neutral'],
    ['deploying', 'Deploying', 'info'],
    ['stabilizing', 'Stabilizing', 'info'],
    ['running', 'Running', 'ok'],
    ['partial', 'Partly running', 'warning'],
    ['error', 'Failed', 'error'],
    ['stopping', 'Stopping', 'info'],
    ['stopped', 'Stopped', 'neutral'],
    ['cleaning', 'Cleaning', 'info'],
  ])('shows the stack status "%s" as "%s" with the %s tone', (status, word, tone) => {
    renderChip(<StatusChip status={status} />);
    expect(chipOf(word)).toHaveAttribute('data-tone', tone);
  });

  it.each([
    ['running', 'Running', 'info'],
    ['success', 'Success', 'ok'],
    ['partial', 'Partial', 'warning'],
    ['error', 'Failed', 'error'],
  ])('shows the deploy status "%s" as "%s" with the %s tone', (status, word, tone) => {
    renderChip(<StatusChip kind="deploy" status={status} />);
    expect(chipOf(word)).toHaveAttribute('data-tone', tone);
  });

  it('shows a clean that deletes the stack as "Deleting…" (#755)', () => {
    renderChip(<StatusChip status="cleaning" deleting />);
    expect(chipOf('Deleting…')).toHaveAttribute('data-tone', 'info');
  });

  it('keeps the status word when deleting is set outside a clean', () => {
    renderChip(<StatusChip status="running" deleting />);
    expect(chipOf('Running')).toHaveAttribute('data-tone', 'ok');
  });

  it('shows an unknown status as its raw text with the neutral tone', () => {
    renderChip(<StatusChip status="mystery" />);
    expect(chipOf('mystery')).toHaveAttribute('data-tone', 'neutral');
  });

  it.each(['light', 'dark'] as const)('gives every tone 4.5:1 text contrast in %s mode', (mode) => {
    renderChip(
      <>
        {['draft', 'deploying', 'running', 'partial', 'error'].map((s) => <StatusChip key={s} status={s} />)}
      </>,
      mode,
    );
    for (const word of ['Draft', 'Deploying', 'Running', 'Partly running', 'Failed']) {
      const style = window.getComputedStyle(chipOf(word));
      expect(getContrastRatio(style.color, style.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
