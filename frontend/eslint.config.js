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
//    so issue numbers ('Issue #123', '#404') pass. Repeated digits ('#000') are always flagged.
//  - rgb(, rgba(, hsl(, hsla( in any letter case, when not part of a longer word.
//  - Where a string is a style value (inside an object property: sx, style, a theme-like
//    object, also in a conditional or a template), there is no anchor exemption: '#f00'
//    and '#0f08' are colours.
//  - Elsewhere (a JSX attribute such as href="#add" or to="#main", a plain variable) a
//    string that is exactly '#' + word characters is an anchor and passes.
//    Gap: a bare '#abc' in a variable is read as an anchor.
//  - Under a colour-like property (color, border, background, outline, fill, stroke,
//    shadow, caret, accent, decoration, filter, by name or quoted key), any 3- or 4-digit hex is
//    a colour, digits only too ('#123', '1px solid #456'). Other properties keep the
//    issue-number exemption ({ note: 'Issue #123' }).
const HEX_LONG = String.raw`#([0-9a-fA-F]{8}|[0-9a-fA-F]{6})(?![0-9a-zA-Z_])`;
const HEX_SHORT_CORE = String.raw`#(?=[0-9a-fA-F]{0,3}[a-fA-F])[0-9a-fA-F]{3,4}(?!\w)`;
const HEX_SHORT = String.raw`^(?!#\w+$)[\s\S]*${HEX_SHORT_CORE}`;
const HEX_REPEAT = `#(${[...'0123456789abcdefABCDEF'].map((c) => `${c}{3,4}`).join('|')})(?!\\w)`;
const FUNC = String.raw`(^|[^a-zA-Z])([rR][gG][bB]|[hH][sS][lL])[aA]?\(`;
const COLOR = `(${HEX_LONG})|(${HEX_SHORT})|(${HEX_REPEAT})|(${FUNC})`;
const STYLE_COLOR = `(${HEX_LONG})|(${HEX_SHORT_CORE})|(${HEX_REPEAT})|(${FUNC})`;
const HEX_SHORT_ANY = String.raw`#[0-9a-fA-F]{3,4}(?!\w)`;
const COLOR_KEY = '[cC]olou?r|[bB]order|[bB]ackground|[oO]utline|[fF]ill|[sS]troke|[sS]hadow|[cC]aret|[aA]ccent|[dD]ecoration|[fF]ilter';
const COLOR_PROP = `:matches(Property[key.name=/${COLOR_KEY}/], Property[key.value=/${COLOR_KEY}/])`;
const MESSAGE = 'Use a theme colour (theme.palette) instead of a colour literal.';
export const noColorLiteralRules = [
  { selector: `Literal[value=/${COLOR}/]`, message: MESSAGE },
  { selector: `TemplateElement[value.raw=/${COLOR}/]`, message: MESSAGE },
  { selector: `Property Literal[value=/${STYLE_COLOR}/]`, message: MESSAGE },
  { selector: `Property TemplateElement[value.raw=/${STYLE_COLOR}/]`, message: MESSAGE },
  { selector: `${COLOR_PROP} Literal[value=/${HEX_SHORT_ANY}/]`, message: MESSAGE },
  { selector: `${COLOR_PROP} TemplateElement[value.raw=/${HEX_SHORT_ANY}/]`, message: MESSAGE },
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
