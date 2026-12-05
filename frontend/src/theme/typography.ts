import type { TypographyVariantsOptions } from '@mui/material/styles';

/** Monospace stack. JetBrains Mono is not loaded: it applies only where installed. */
export const FONT_FAMILY_MONO =
  '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

declare module '@mui/material/styles' {
  interface TypographyVariants {
    fontFamilyMono: string;
  }
  interface TypographyVariantsOptions {
    fontFamilyMono?: string;
  }
}

export const typography: TypographyVariantsOptions = {
  fontFamilyMono: FONT_FAMILY_MONO,
  fontFamily: '"Inter", "Roboto", "Helvetica", "Arial", sans-serif',
  h1: {
    fontSize: '2rem',
    fontWeight: 700,
  },
  h2: {
    fontSize: '1.75rem',
    fontWeight: 600,
  },
  h3: {
    fontSize: '1.5rem',
    fontWeight: 600,
  },
  h4: {
    fontSize: '1.25rem',
    fontWeight: 600,
  },
  h5: {
    fontSize: '1.125rem',
    fontWeight: 500,
  },
  h6: {
    fontSize: '1rem',
    fontWeight: 500,
  },
  body1: {
    fontSize: '0.875rem',
  },
  body2: {
    fontSize: '0.8125rem',
  },
  subtitle1: {
    fontSize: '0.875rem',
    fontWeight: 500,
  },
  subtitle2: {
    fontSize: '0.8125rem',
    fontWeight: 500,
  },
  caption: {
    fontSize: '0.75rem',
  },
  overline: {
    fontSize: '0.625rem',
    fontWeight: 700,
    letterSpacing: '0.08em',
    textTransform: 'uppercase',
  },
  button: {
    textTransform: 'none',
  },
};
