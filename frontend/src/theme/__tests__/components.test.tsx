import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MenuItem, Select, TextField, ThemeProvider, type Theme } from '@mui/material';
import { getComponentOverrides } from '../components';
import { createAppTheme } from '../index';

describe('getComponentOverrides', () => {
  it('returns component overrides for light mode', () => {
    const overrides = getComponentOverrides('light');
    expect(overrides).toBeDefined();
    const buttonRoot = overrides?.MuiButton?.styleOverrides?.root as (props: { theme: Theme }) => object;
    expect(buttonRoot({ theme: createAppTheme('light') })).toEqual(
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

// Outlined inputs draw their border on .MuiOutlinedInput-notchedOutline. The border
// is lineStrong (3:1 on paper and field: see contrast.test.ts) instead of MUI's translucent default.
describe('outlined input border (#821)', () => {
  const borderOf = (container: HTMLElement): string =>
    getComputedStyle(container.querySelector('.MuiOutlinedInput-notchedOutline') as HTMLElement).borderColor;
  const hex = (c: string): string => {
    const [r, g, b] = c.match(/\d+/g)!.map(Number);
    return `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
  };

  // Any hex or rgb()/rgba() colour as [r, g, b, a], so values in different notations compare.
  const rgba = (c: string): number[] => {
    if (c.startsWith('#')) {
      const h = c.slice(1);
      const full = h.length <= 4 ? [...h].map((x) => x + x).join('') : h;
      const n = full.match(/../g)!.map((x) => parseInt(x, 16));
      return [n[0], n[1], n[2], n.length > 3 ? Math.round((n[3] / 255) * 100) / 100 : 1];
    }
    const n = c.match(/[\d.]+/g)!.map(Number);
    return [n[0], n[1], n[2], n.length > 3 ? Math.round(n[3] * 100) / 100 : 1];
  };

  it.each(['light', 'dark'] as const)('%s: TextField and Select borders are lineStrong at rest', (mode) => {
    const theme = createAppTheme(mode);
    const { container } = render(
      <ThemeProvider theme={theme}>
        <TextField label="Name" />
        <TextField label="Pick" select defaultValue="a"><MenuItem value="a">A</MenuItem></TextField>
        <Select value="a"><MenuItem value="a">A</MenuItem></Select>
      </ThemeProvider>,
    );
    const outlines = container.querySelectorAll('.MuiOutlinedInput-notchedOutline');
    expect(outlines.length).toBe(3);
    outlines.forEach((el) => {
      expect(hex(getComputedStyle(el).borderColor)).toBe(theme.palette.tokens.lineStrong);
    });
    expect(screen.getByLabelText('Name')).toBeInTheDocument();
  });

  it.each(['light', 'dark'] as const)('%s: error and disabled keep their own border colour', (mode) => {
    const theme = createAppTheme(mode);
    const err = render(<ThemeProvider theme={theme}><TextField label="E" error /></ThemeProvider>);
    expect(hex(borderOf(err.container))).toBe(theme.palette.error.main);
    err.unmount();
    const off = render(<ThemeProvider theme={theme}><TextField label="D" disabled /></ThemeProvider>);
    expect(rgba(borderOf(off.container))).toEqual(rgba(theme.palette.action.disabled));
    expect(rgba(borderOf(off.container))).not.toEqual(rgba(theme.palette.tokens.lineStrong));
  });
});

describe('44 px targets below md (#823)', () => {
  const theme = createAppTheme('light');
  const phone = theme.breakpoints.down('md');
  const style = (name: string, slot = 'root') => {
    const overrides = (theme.components as Record<string, { styleOverrides?: Record<string, unknown> }>)[name]
      ?.styleOverrides?.[slot];
    return (typeof overrides === 'function' ? overrides({ theme, ownerState: {} }) : overrides) as
      Record<string, Record<string, unknown>> | undefined;
  };

  it.each(['MuiButton', 'MuiToggleButton', 'MuiListItemButton', 'MuiInputBase'])(
    '%s is at least 44 px high',
    (name) => {
      expect(style(name)?.[phone]).toEqual(expect.objectContaining({ minHeight: 44 }));
    },
  );

  it('a clickable MuiChip is at least 44 px high (Stacks scope and summary chips)', () => {
    expect(style('MuiChip', 'clickable')?.[phone]).toEqual(expect.objectContaining({ minHeight: 44 }));
  });

  it('MuiMenuItem is at least 44 px high from sm to md (MUI gives 48 px below sm)', () => {
    expect(style('MuiMenuItem')?.[theme.breakpoints.between('sm', 'md')]).toEqual({ minHeight: 44 });
  });

  it('MuiIconButton is at least 44 x 44 px, except the Autocomplete buttons', () => {
    expect(style('MuiIconButton')?.[phone]).toEqual({
      '&:not(.MuiAutocomplete-clearIndicator):not(.MuiAutocomplete-popupIndicator)': { minHeight: 44, minWidth: 44 },
    });
  });

  it('centres the label of a small field in the taller field', () => {
    expect(style('MuiInputLabel', 'sizeSmall')?.[phone]).toEqual(
      expect.objectContaining({ '&:not(.MuiInputLabel-shrink)': { transform: 'translate(14px, 11px) scale(1)' } }),
    );
  });

  it('gives a switch a 44 x 44 px target', () => {
    expect(style('MuiSwitch')?.[phone]?.['&:not(.MuiSwitch-sizeSmall)']).toEqual(
      expect.objectContaining({ width: 64, height: 44, padding: 15 }),
    );
    expect(style('MuiSwitch', 'sizeSmall')?.[phone]).toEqual(expect.objectContaining({ width: 44, height: 44 }));
  });

  it('pads a checkbox to 44 px and draws a small one at 22 px', () => {
    expect(style('MuiCheckbox')?.[phone]).toEqual({ padding: 10 });
    expect(style('MuiCheckbox', 'sizeSmall')?.[phone]).toEqual({
      padding: 11,
      '& .MuiSvgIcon-root': { fontSize: '1.375rem' },
    });
  });
});
