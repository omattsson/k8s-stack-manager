import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

// A colour literal in a component: use a theme value instead (#821).
// Rule (esquery regex on string and template parts):
//  - 6- and 8-digit hex (#rrggbb, #rrggbbaa): flagged anywhere, no separator needed
//    ('color:#fff000', 'solid#aabbcc').
//  - 3- and 4-digit hex: flagged only if it contains a letter a-f ('#1a2', 'color:#fff'),
//    so issue numbers ('Issue #123', '#404') pass; and not when the whole string is
//    '#' + word characters ('#add', '#main'): that is an anchor. Gap: a bare string such
//    as '#abc' is read as an anchor, except repeated digits ('#fff', '#000'), which are
//    always flagged.
//  - rgb(, rgba(, hsl(, hsla( in any letter case, when not part of a longer word.
const HEX_LONG = String.raw`#([0-9a-fA-F]{8}|[0-9a-fA-F]{6})(?![0-9a-zA-Z_])`;
const HEX_SHORT = String.raw`^(?!#\w+$)[\s\S]*#(?=[0-9a-fA-F]{0,3}[a-fA-F])[0-9a-fA-F]{3,4}(?!\w)`;
const HEX_REPEAT = `#(${[...'0123456789abcdefABCDEF'].map((c) => `${c}{3,4}`).join('|')})(?!\\w)`;
const FUNC = String.raw`(^|[^a-zA-Z])([rR][gG][bB]|[hH][sS][lL])[aA]?\(`;
const COLOR = `(${HEX_LONG})|(${HEX_SHORT})|(${HEX_REPEAT})|(${FUNC})`;
export const noColorLiteralRules = [
  {
    selector: `Literal[value=/${COLOR}/]`,
    message: 'Use a theme colour (theme.palette) instead of a colour literal.',
  },
  {
    selector: `TemplateElement[value.raw=/${COLOR}/]`,
    message: 'Use a theme colour (theme.palette) instead of a colour literal.',
  },
];

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  jsxA11y.flatConfigs.recommended,
  {
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  {
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.es2020,
      },
    },
    rules: {
      // TypeScript handles these better
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'warn',
      // autoFocus is used intentionally in dialogs and login — warn, not error
      'jsx-a11y/no-autofocus': 'warn',
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/theme/**', '**/__tests__/**', '**/*.test.*'],
    rules: {
      'no-restricted-syntax': ['error', ...noColorLiteralRules],
    },
  },
  {
    ignores: ['dist/**', 'node_modules/**', '*.config.*'],
  },
);
