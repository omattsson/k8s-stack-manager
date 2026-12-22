import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ThemeProvider, getContrastRatio } from '@mui/material/styles';
import Note from '../index';
import { createAppTheme } from '../../../theme';

describe('Note', () => {
  it.each([
    ['warning', 'Warning: The cluster is near its quota.'],
    ['error', 'Error: The cluster is near its quota.'],
    ['neutral', 'The cluster is near its quota.'],
  ] as const)('says its %s tone in text', (tone, text) => {
    render(<Note tone={tone}>The cluster is near its quota.</Note>);
    expect(screen.getByTestId('note')).toHaveTextContent(text);
  });

  it.each(['light', 'dark'] as const)('reaches 4.5:1 text contrast for each tone in %s mode', (mode) => {
    for (const tone of ['neutral', 'warning', 'error'] as const) {
      const { unmount } = render(
        <ThemeProvider theme={createAppTheme(mode)}><Note tone={tone}>Text</Note></ThemeProvider>,
      );
      const style = window.getComputedStyle(screen.getByTestId('note'));
      expect(getContrastRatio(style.color, style.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      unmount();
    }
  });
});
