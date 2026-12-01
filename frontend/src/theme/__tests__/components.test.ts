import { describe, it, expect } from 'vitest';
import { getComponentOverrides } from '../components';
import { createAppTheme } from '../index';

describe('getComponentOverrides', () => {
  it('returns component overrides for light mode', () => {
    const overrides = getComponentOverrides('light');
    expect(overrides).toBeDefined();
    expect(overrides?.MuiButton?.styleOverrides?.root).toEqual(
      expect.objectContaining({ borderRadius: 8, textTransform: 'none' }),
    );
    expect(overrides?.MuiButton?.defaultProps?.disableElevation).toBe(true);
    expect(overrides?.MuiCard?.defaultProps?.elevation).toBe(0);
    expect(overrides?.MuiTextField?.defaultProps?.variant).toBe('outlined');
    expect(overrides?.MuiTextField?.defaultProps?.size).toBe('small');
  });

  it('returns component overrides for dark mode', () => {
    const overrides = getComponentOverrides('dark');
    expect(overrides).toBeDefined();
    expect(overrides?.MuiButton).toBeDefined();
    expect(overrides?.MuiCard).toBeDefined();
  });

  it('uses light divider color in light mode', () => {
    const overrides = getComponentOverrides('light');
    const cardRoot = overrides?.MuiCard?.styleOverrides?.root as Record<string, string>;
    expect(cardRoot.border).toContain('rgba(0, 0, 0, 0.12)');
  });

  it('uses dark divider color in dark mode', () => {
    const overrides = getComponentOverrides('dark');
    const cardRoot = overrides?.MuiCard?.styleOverrides?.root as Record<string, string>;
    expect(cardRoot.border).toContain('rgba(255, 255, 255, 0.12)');
  });

  it('includes all expected component overrides', () => {
    const overrides = getComponentOverrides('light');
    expect(overrides?.MuiPaper).toBeDefined();
    expect(overrides?.MuiChip).toBeDefined();
    expect(overrides?.MuiDialog).toBeDefined();
    expect(overrides?.MuiButtonBase).toBeDefined();
    expect(overrides?.MuiListItemButton).toBeDefined();
    expect(overrides?.MuiTooltip).toBeDefined();
    expect(overrides?.MuiLinearProgress).toBeDefined();
    expect(overrides?.MuiTableContainer?.styleOverrides?.root).toEqual({ scrollPaddingInline: '48px' });
  });
});

describe('input and button theme colours (#821)', () => {
  it.each(['light', 'dark'] as const)('%s: InputBase uses text and paper from the theme', (mode) => {
    const theme = createAppTheme(mode);
    const root = theme.components?.MuiInputBase?.styleOverrides?.root;
    expect(typeof root).toBe('function');
    const style = (root as (p: { theme: typeof theme }) => Record<string, string>)({ theme });
    expect(style.color).toBe(theme.palette.text.primary);
    expect(style.backgroundColor).toBe(theme.palette.background.paper);
  });

  it.each(['light', 'dark'] as const)('%s: inherit button uses the theme text colour', (mode) => {
    const theme = createAppTheme(mode);
    const inherit = theme.components?.MuiButton?.styleOverrides?.colorInherit;
    const style = (inherit as (p: { theme: typeof theme }) => Record<string, string>)({ theme });
    expect(style.color).toBe(theme.palette.text.primary);
  });
});
