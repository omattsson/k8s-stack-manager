import { describe, it, expect } from 'vitest';
import type { Theme } from '@mui/material';
import { createAppTheme } from '../index';

type Mode = 'light' | 'dark';
type Rgba = { r: number; g: number; b: number; a: number };

const COLORS = ['primary', 'secondary', 'success', 'warning', 'error', 'info'] as const;
type ColorName = (typeof COLORS)[number];

function parseColor(value: string): Rgba {
  const v = value.trim();
  if (v.startsWith('#')) {
    const hex = v.length === 4 ? v.slice(1).replace(/./g, (c) => c + c) : v.slice(1);
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
      a: 1,
    };
  }
  const m = /^rgba?\(([^)]+)\)$/.exec(v);
  if (!m) throw new Error(`unsupported colour: ${value}`);
  const parts = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 };
}

function luminance({ r, g, b }: Pick<Rgba, 'r' | 'g' | 'b'>): number {
  const [lr, lg, lb] = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

/**
 * WCAG contrast ratio. A translucent foreground is composited over the
 * opaque background first (MUI's getContrastRatio ignores alpha).
 */
function contrast(foreground: string, background: string): number {
  const bg = parseColor(background);
  const fg = parseColor(foreground);
  const blended = {
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
  };
  const l1 = luminance(blended);
  const l2 = luminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** The opaque colour of a translucent `top` over an opaque `under`. */
function over(top: string, under: string): string {
  const t = parseColor(top);
  const u = parseColor(under);
  const mix = (a: number, b: number) => a * t.a + b * (1 - t.a);
  return `rgb(${mix(t.r, u.r)}, ${mix(t.g, u.g)}, ${mix(t.b, u.b)})`;
}

/** A palette colour at the opacity of a hover tint (text and outlined buttons). */
function tint(color: string, opacity: number): string {
  const { r, g, b } = parseColor(color);
  return `rgba(${r}, ${g}, ${b}, ${opacity})`;
}

const AA = 4.5;
const themes: Record<Mode, Theme> = { light: createAppTheme('light'), dark: createAppTheme('dark') };
const modes: Mode[] = ['light', 'dark'];

describe('contrast helper', () => {
  it('computes known ratios', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 1);
    expect(contrast('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
    // Close to the limit: #767676 on white is about 4.54.
    expect(contrast('#767676', '#ffffff')).toBeCloseTo(4.54, 1);
    // Alpha is composited: black at 87% on white is lighter than pure black.
    expect(contrast('rgba(0, 0, 0, 0.87)', '#ffffff')).toBeLessThan(21);
    expect(contrast('rgba(0, 0, 0, 0.87)', '#ffffff')).toBeGreaterThan(15);
  });
});

describe('theme contrast (WCAG AA, 4.5:1)', () => {
  it.each(modes)('keeps contrastThreshold at 4.5 in %s mode', (mode) => {
    expect(themes[mode].palette.contrastThreshold).toBe(4.5);
  });

  const allCases = modes.flatMap((m) => COLORS.map((c): [Mode, ColorName] => [m, c]));

  it.each(allCases)('%s %s: contrastText on main', (mode, color) => {
    const p = themes[mode].palette[color];
    expect(contrast(p.contrastText, p.main)).toBeGreaterThanOrEqual(AA);
  });

  it.each(allCases)('%s %s: contrastText on dark (contained button on hover)', (mode, color) => {
    const p = themes[mode].palette[color];
    expect(contrast(p.contrastText, p.dark)).toBeGreaterThanOrEqual(AA);
  });

  it.each(allCases)('%s %s: the hover of a contained button changes the colour', (mode, color) => {
    const p = themes[mode].palette[color];
    expect(p.dark.toLowerCase()).not.toBe(p.main.toLowerCase());
  });

  // A filled Alert (a toast) has the `dark` shade in dark mode and `main` in light mode.
  it.each(allCases)('%s %s: filled Alert text', (mode, color) => {
    const { palette } = themes[mode];
    const background = mode === 'dark' ? palette[color].dark : palette[color].main;
    expect(contrast(palette.getContrastText(palette[color].main), background)).toBeGreaterThanOrEqual(AA);
  });

  it.each(allCases)('%s %s: main as text on the page and paper backgrounds', (mode, color) => {
    const { palette } = themes[mode];
    expect(contrast(palette[color].main, palette.background.default)).toBeGreaterThanOrEqual(AA);
    expect(contrast(palette[color].main, palette.background.paper)).toBeGreaterThanOrEqual(AA);
  });

  // A text or outlined button tints itself on hover, which takes contrast from its
  // own text. Dialogs use the paper background: see surfaces.test.tsx for the overlay.
  it.each(allCases)('%s %s: text or outlined button on hover, on page and paper', (mode, color) => {
    const { palette } = themes[mode];
    const main = palette[color].main;
    const hover = tint(main, palette.action.hoverOpacity);
    expect(contrast(main, over(hover, palette.background.default))).toBeGreaterThanOrEqual(AA);
    expect(contrast(main, over(hover, palette.background.paper))).toBeGreaterThanOrEqual(AA);
  });

  // MUI colours a menu item with the action colours, and focus is the stronger one.
  // Menus use the paper background: see surfaces.test.tsx for the overlay.
  it.each(modes)('%s error main: Delete and Clean menu items at rest, on hover and on focus', (mode) => {
    const { palette } = themes[mode];
    const surface = palette.background.paper;
    expect(contrast(palette.error.main, surface)).toBeGreaterThanOrEqual(AA);
    expect(contrast(palette.error.main, over(palette.action.hover, surface))).toBeGreaterThanOrEqual(AA);
    expect(contrast(palette.error.main, over(palette.action.focus, surface))).toBeGreaterThanOrEqual(AA);
  });

  // The selection toolbars of the dashboard and the template gallery.
  it.each(modes)('%s selection toolbar: contrastText on primary.dark', (mode) => {
    const { primary } = themes[mode].palette;
    expect(contrast(primary.contrastText, primary.dark)).toBeGreaterThanOrEqual(AA);
  });

  it.each([
    ['elevation 1 Paper', '#292929'],
    ['elevation 8 menu', '#383838'],
    ['elevation 8 menu (rounded up)', '#393939'],
  ])('dark error main as text on %s', (_name, background) => {
    expect(contrast(themes.dark.palette.error.main, background)).toBeGreaterThanOrEqual(AA);
  });
});

// A bar and its track (WCAG 1.4.11, 3:1). The track is neutral, so no bar colour sets it (#760).
describe('progress bars on their track (3:1)', () => {
  const barColors = ['primary', 'success', 'warning', 'error', 'info'] as const;
  const cases = modes.flatMap((m) => barColors.map((c): [Mode, (typeof barColors)[number]] => [m, c]));

  it.each(cases)('%s %s bar against the track on a card', (mode, color) => {
    const { palette } = themes[mode];
    const track = over(palette.action.disabledBackground, palette.background.paper);
    expect(contrast(palette[color].main, track)).toBeGreaterThanOrEqual(3);
  });
});

// Design A tokens (#821): the colour pairs the tokens are made for.
describe('design tokens contrast (WCAG 2.2 AA)', () => {
  const t = (mode: Mode) => themes[mode].palette.tokens;

  it.each(modes)('%s: every token is a colour string', (mode) => {
    for (const [name, value] of Object.entries(t(mode))) {
      expect(typeof value, name).toBe('string');
      expect(() => parseColor(value), name).not.toThrow();
    }
  });

  it.each(modes)('%s: standard palette maps onto the tokens', (mode) => {
    const { palette } = themes[mode];
    const k = palette.tokens;
    expect(palette.primary.main).toBe(k.primary);
    expect(palette.primary.dark).toBe(k.primaryDark);
    expect(palette.primary.light).toBe(k.primaryBg);
    expect(palette.primary.contrastText).toBe(k.paper);
    expect(palette.error.main).toBe(k.danger);
    expect(palette.success.main).toBe(k.okInk);
    expect(palette.warning.main).toBe(k.warnInk);
    expect(palette.info.main).toBe(k.infoInk);
    expect(palette.text.primary).toBe(k.ink);
    expect(palette.text.secondary).toBe(k.ink2);
    expect(palette.text.disabled).toBe(k.disabledInk);
    expect(palette.background.default).toBe(k.field);
    expect(palette.background.paper).toBe(k.paper);
    expect(palette.divider).toBe(k.line);
  });

  it('has a monospace font token', () => {
    expect(themes.light.typography.fontFamilyMono).toContain('monospace');
  });

  const textPairs: Array<[string, (k: Theme['palette']['tokens']) => [string, string]]> = [
    ['ink on paper', (k) => [k.ink, k.paper]],
    ['ink on field', (k) => [k.ink, k.field]],
    ['ink2 on paper', (k) => [k.ink2, k.paper]],
    ['ink2 on field', (k) => [k.ink2, k.field]],
    ['ink3 on paper', (k) => [k.ink3, k.paper]],
    ['ink3 on field', (k) => [k.ink3, k.field]],
    ['muted on paper', (k) => [k.muted, k.paper]],
    ['muted on field', (k) => [k.muted, k.field]],
    ['okInk on okBg', (k) => [k.okInk, k.okBg]],
    ['errInk on errBg', (k) => [k.errInk, k.errBg]],
    ['warnInk on warnBg', (k) => [k.warnInk, k.warnBg]],
    ['infoInk on infoBg', (k) => [k.infoInk, k.infoBg]],
    ['ink2 on neutralBg', (k) => [k.ink2, k.neutralBg]],
    ['danger on paper', (k) => [k.danger, k.paper]],
    ['primary on paper', (k) => [k.primary, k.paper]],
    ['contrastText (paper) on primary', (k) => [k.paper, k.primary]],
    ['onBar on bar', (k) => [k.onBar, k.bar]],
  ];

  describe.each(modes)('%s mode', (mode) => {
    it.each(textPairs)('%s reaches 4.5:1', (_name, pick) => {
      const [fg, bg] = pick(t(mode));
      expect(contrast(fg, bg)).toBeGreaterThanOrEqual(AA);
    });

    // Control borders (WCAG 1.4.11).
    it('lineStrong on paper reaches 3:1', () => {
      expect(contrast(t(mode).lineStrong, t(mode).paper)).toBeGreaterThanOrEqual(3);
    });

    it('lineStrong on field reaches 3:1', () => {
      expect(contrast(t(mode).lineStrong, t(mode).field)).toBeGreaterThanOrEqual(3);
    });

    // The bottom bar: its border is a control-like edge (3:1), its texts are text (4.5:1).
    it('barLine on bar reaches 3:1', () => {
      expect(contrast(t(mode).barLine, t(mode).bar)).toBeGreaterThanOrEqual(3);
    });

    it.each(['onDark2', 'warnOnDark'] as const)('%s on bar reaches 4.5:1', (name) => {
      expect(contrast(t(mode)[name], t(mode).bar)).toBeGreaterThanOrEqual(AA);
    });

    // disabledInk is disabled text: WCAG exempts it from 4.5:1. Only check it differs from ink.
    it('disabledInk is weaker than ink (exempt from 4.5:1)', () => {
      expect(contrast(t(mode).disabledInk, t(mode).paper)).toBeLessThan(contrast(t(mode).ink, t(mode).paper));
    });
  });

  // Rows of a list on paper (the bell popover): hovered, focused or selected, with
  // the text colours of a row. The popover has no dark overlay: see surfaces.test.tsx.
  describe.each(modes)('%s row states on paper', (mode) => {
    const states = ['hover', 'focus', 'selected'] as const;
    it.each(states.flatMap((s) => (['primary', 'secondary'] as const).map((c): [string, string] => [s, c])))(
      'action.%s: text.%s on paper reaches 4.5:1',
      (state, text) => {
        const { palette } = themes[mode];
        const bg = over(palette.action[state as 'hover' | 'focus' | 'selected'], palette.background.paper);
        const fg = palette.text[text as 'primary' | 'secondary'];
        expect(contrast(fg, bg)).toBeGreaterThanOrEqual(AA);
      },
    );
  });
});
