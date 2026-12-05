import type { PaletteOptions } from '@mui/material';

/** Design A colour tokens (#821). One set per mode; read them from `theme.palette.tokens`. */
export interface DesignTokens {
  paper: string;
  /** Page background. */
  field: string;
  codeBg: string;
  ink: string;
  ink2: string;
  ink3: string;
  muted: string;
  /** Disabled text: exempt from 4.5:1. */
  disabledInk: string;
  primary: string;
  primaryDark: string;
  primaryBg: string;
  selectedRow: string;
  line: string;
  /** Control borders: 3:1 on paper. */
  lineStrong: string;
  lineFaint: string;
  tabLine: string;
  tagLine: string;
  bar: string;
  barLine: string;
  /** Text on the bottom bar. */
  onBar: string;
  onDark2: string;
  okInk: string;
  okBg: string;
  errInk: string;
  errBg: string;
  errWash: string;
  errLine: string;
  danger: string;
  diffDel: string;
  dangerOffBg: string;
  dangerOffInk: string;
  warnInk: string;
  warnInk2: string;
  warnInk3: string;
  warnBg: string;
  warnWash: string;
  warnLine: string;
  warnLine2: string;
  warnLine3: string;
  warnLine4: string;
  warnOnDark: string;
  infoInk: string;
  infoBg: string;
  neutralBg: string;
  skeleton: string;
  skeleton2: string;
  shadow1: string;
  shadow2: string;
  shadow3: string;
  shadow4: string;
  scrim: string;
}

declare module '@mui/material/styles' {
  interface Palette {
    tokens: DesignTokens;
  }
  interface PaletteOptions {
    tokens?: DesignTokens;
  }
}

export const lightTokens: DesignTokens = {
  paper: '#ffffff',
  field: '#f4f5f7',
  codeBg: '#f6f8fa',
  ink: '#1b1f24',
  ink2: '#4a525c',
  ink3: '#3b4048',
  muted: '#5a636e',
  disabledInk: '#8b929b',
  primary: '#0b5cad',
  primaryDark: '#083f78',
  primaryBg: '#eaf2fb',
  selectedRow: '#f2f7fd',
  line: '#e1e4e8',
  // Design value #c4c9d0 is 1.66:1 on paper; a control border needs 3:1 (WCAG 1.4.11)
  // on both paper and field (the page), where a control can sit.
  lineStrong: '#898e95',
  lineFaint: '#eef0f3',
  tabLine: '#d5d9df',
  // Decorative (the tag text carries the meaning): never use it as a control border.
  tagLine: '#b9c0c8',
  bar: '#1f2933',
  barLine: '#6b7785',
  onBar: '#ffffff',
  onDark2: '#e3e6ea',
  okInk: '#1d6b35',
  okBg: '#e3f4e8',
  errInk: '#8a1c14',
  errBg: '#fde7e6',
  errWash: '#fff6f5',
  errLine: '#f1b9b4',
  danger: '#b3261e',
  diffDel: '#8a2b2b',
  dangerOffBg: '#e4c3c1',
  dangerOffInk: '#6e3a37',
  warnInk: '#6b3600',
  warnInk2: '#8a4600',
  warnInk3: '#b25b00',
  warnBg: '#fdecd3',
  warnWash: '#fffaf2',
  warnLine: '#d98a2b',
  warnLine2: '#e8b56f',
  warnLine3: '#ecc48e',
  warnLine4: '#b07a35',
  warnOnDark: '#f5c27a',
  infoInk: '#0b4a8a',
  infoBg: '#e3eefb',
  neutralBg: '#ececf0',
  skeleton: '#e6e9ed',
  skeleton2: '#f1f3f5',
  shadow1: 'rgba(0, 0, 0, 0.08)',
  shadow2: 'rgba(0, 0, 0, 0.15)',
  shadow3: 'rgba(0, 0, 0, 0.2)',
  shadow4: 'rgba(0, 0, 0, 0.25)',
  scrim: 'rgba(20, 24, 30, 0.35)',
};

export const darkTokens: DesignTokens = {
  paper: '#16191d',
  field: '#1d2126',
  codeBg: '#1b1f24',
  ink: '#e6e8eb',
  ink2: '#b4bac2',
  ink3: '#c9ced4',
  muted: '#9aa3ad',
  disabledInk: '#6b737d',
  primary: '#6cb0f5',
  primaryDark: '#9ccbfa',
  primaryBg: '#12304f',
  selectedRow: '#13233a',
  line: '#2b3138',
  // Design value #46505a is 2.15:1 on paper; a control border needs 3:1 (WCAG 1.4.11)
  // on both paper and field (the page), where a control can sit.
  lineStrong: '#626c76',
  lineFaint: '#22272d',
  tabLine: '#333a42',
  // Decorative (the tag text carries the meaning): never use it as a control border.
  tagLine: '#56606b',
  bar: '#e6e8eb',
  barLine: '#5a636e',
  onBar: '#16191d',
  onDark2: '#3b4048',
  okInk: '#7ee2a0',
  okBg: '#12301d',
  errInk: '#ffa198',
  errBg: '#3b1513',
  errWash: '#2a1412',
  errLine: '#7a2f29',
  danger: '#ff8a80',
  diffDel: '#ffa198',
  dangerOffBg: '#3a2523',
  dangerOffInk: '#c79a96',
  warnInk: '#f5c27a',
  warnInk2: '#f0b45e',
  warnInk3: '#e8a33d',
  warnBg: '#3a2a10',
  warnWash: '#221a0e',
  warnLine: '#b07a35',
  warnLine2: '#8a5f26',
  warnLine3: '#6e4c20',
  warnLine4: '#b07a35',
  warnOnDark: '#7a4a00',
  infoInk: '#8fc1f7',
  infoBg: '#12304f',
  neutralBg: '#262b31',
  skeleton: '#262b31',
  skeleton2: '#1f2328',
  shadow1: 'rgba(0, 0, 0, 0.4)',
  shadow2: 'rgba(0, 0, 0, 0.5)',
  shadow3: 'rgba(0, 0, 0, 0.55)',
  shadow4: 'rgba(0, 0, 0, 0.6)',
  scrim: 'rgba(0, 0, 0, 0.6)',
};

// Standard MUI colours map onto the tokens. contrastText is the surface colour,
// so text on a strong fill stays readable when the fill turns light in dark mode.
// `dark` is the hover of a contained button and the background of a filled Alert
// (a toast) in dark mode; contrast.test.ts checks the text on it.
export const lightPalette: PaletteOptions = {
  mode: 'light',
  tokens: lightTokens,
  primary: {
    main: lightTokens.primary,
    dark: lightTokens.primaryDark,
    light: lightTokens.primaryBg,
    contrastText: lightTokens.paper,
  },
  secondary: {
    main: '#7b1fa2',
  },
  success: {
    main: lightTokens.okInk,
  },
  warning: {
    main: lightTokens.warnInk,
  },
  error: {
    main: lightTokens.danger,
  },
  info: {
    main: lightTokens.infoInk,
  },
  text: {
    primary: lightTokens.ink,
    secondary: lightTokens.ink2,
    disabled: lightTokens.disabledInk,
  },
  background: {
    default: lightTokens.field,
    paper: lightTokens.paper,
  },
  divider: lightTokens.line,
};

export const darkPalette: PaletteOptions = {
  mode: 'dark',
  tokens: darkTokens,
  primary: {
    main: darkTokens.primary,
    dark: darkTokens.primaryDark,
    light: darkTokens.primaryBg,
    contrastText: darkTokens.paper,
  },
  secondary: {
    main: '#ce93d8',
    dark: '#ba68c8',
  },
  success: {
    main: darkTokens.okInk,
  },
  warning: {
    main: darkTokens.warnInk,
  },
  error: {
    main: darkTokens.danger,
    // The automatic shade gives 4.29:1 for the text on it (hover, filled Alert).
    dark: '#f44336',
  },
  info: {
    main: darkTokens.infoInk,
  },
  text: {
    primary: darkTokens.ink,
    secondary: darkTokens.ink2,
    disabled: darkTokens.disabledInk,
  },
  background: {
    default: darkTokens.field,
    paper: darkTokens.paper,
  },
  divider: darkTokens.line,
};
