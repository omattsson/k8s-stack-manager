// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { ESLint } from 'eslint';

const eslint = new ESLint({ cwd: process.cwd() });

async function messages(code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.filter((m) => m.ruleId === 'no-restricted-syntax').map((m) => m.message);
}

const COMPONENT = `${process.cwd()}/src/components/Example.tsx`;

describe('no colour literal outside the theme (#821)', () => {
  it.each([
    ['hex6', `export const a = { color: '#1565c0' };`],
    ['hex3', `export const a = { color: '#fff' };`],
    ['hex4', `export const a = { color: '#ffff' };`],
    ['hex8', `export const a = { color: '#1565c0cc' };`],
    ['hex in a border', `export const a = '1px solid #e1e4e8';`],
    ['rgb', `export const a = 'rgb(0, 0, 0)';`],
    ['rgba', `export const a = 'rgba(0, 0, 0, 0.5)';`],
    ['hsl', `export const a = 'hsl(10, 20%, 30%)';`],
    ['hsla', `export const a = 'hsla(10, 20%, 30%, 0.5)';`],
    ['hex after a colon', `export const a = 'color:#fff';`],
    ['hex after a letter', `export const a = 'solid#fff';`],
    ['hex after a name and colon', `export const a = 'a:#fff';`],
    ['hex6 without separator', `export const a = 'solid#aabbcc';`],
    ['short hex with a letter in a sentence', `export const a = 'border 1px #e1e';`],
    ['bare repeated hex', `export const a = '#000';`],
    ['RGB upper case', `export const a = 'RGB(0,0,0)';`],
    ['Rgba mixed case', `export const a = 'Rgba(0,0,0,.5)';`],
    ['HSL upper case', `export const a = 'HSL(10, 20%, 30%)';`],
    ['short hex as a style value', `export const a = { color: '#f00' };`],
    ['short hex8 style value', `export const a = { backgroundColor: '#0f08' };`],
    ['short hex in sx', `export const A = () => <Box sx={{ borderColor: '#abc' }} />;`],
    ['short hex in a conditional style value', `export const a = (x: boolean) => ({ color: x ? '#abc' : 'red' });`],
    ['short hex in a template style value', 'export const a = { border: `1px solid #abc` };'],
    ['digit-only short hex as a colour value', `export const a = { color: '#123' };`],
    ['digit-only hex4 as a background', `export const a = { backgroundColor: '#1234' };`],
    ['digit-only short hex in a border', `export const a = { border: '1px solid #456' };`],
    ['digit-only short hex under a quoted key', `export const a = { 'border-color': '#789' };`],
    ['digit-only short hex in sx', `export const A = () => <Box sx={{ '&:hover': { borderColor: '#123' } }} />;`],
    ['digit-only short hex in a template colour', 'export const a = (w: number) => ({ outline: `${w}px solid #345` });'],
    ['digit-only short hex in a filter', `export const A = () => <Box sx={{ filter: 'drop-shadow(0 0 2px #123)' }} />;`],
    ['digit-only hex4 in a backdrop filter', `export const a = { backdropFilter: 'drop-shadow(0 0 2px #1234)' };`],
    ['template literal', 'export const a = (x: string) => `1px solid #aabbcc ${x}`;'],
    ['template rgba', 'export const a = (x: number) => `rgba(0, 0, 0, ${x})`;'],
  ])('flags %s in a component', async (_name, code) => {
    expect((await messages(code, COMPONENT)).length).toBeGreaterThan(0);
  });

  it.each([
    ['Issue #123', `export const a = 'Issue #123';`],
    ['see #404 page', `export const a = 'see #404 page';`],
    ['anchor #add', `export const a = '#add';`],
    ['anchor #bad', `export const a = '#bad';`],
    ['anchor #fed', `export const a = '#fed';`],
    ['an issue number #754', `export const a = 'fix #754';`],
    ['a longer word', `export const a = 'srgb-value';`],
    ['href attribute #add', `export const A = () => <a href="#add">x</a>;`],
    ['router to #main', `export const A = () => <Link to="#main">x</Link>;`],
    ['an issue number as a style-object value', `export const a = { note: 'Issue #123' };`],
    ['an issue number under a label key', `export const a = { label: 'Fixes #123' };`],
    ['href #', `export const a = '#';`],
    ['an anchor id', `export const a = '#main-content';`],
    ['an issue number in a comment', `// fix for #754\nexport const a = 1;`],
    ['theme colour', `export const a = { color: 'primary.main' };`],
    ['a url', `export const a = 'https://example.com/#abc12';`],
  ])('does not flag %s', async (_name, code) => {
    expect(await messages(code, COMPONENT)).toEqual([]);
  });

  it('allows literals in the theme and in tests', async () => {
    const code = `export const a = '#1565c0';`;
    expect(await messages(code, `${process.cwd()}/src/theme/palette.ts`)).toEqual([]);
    expect(await messages(code, `${process.cwd()}/src/components/__tests__/X.test.tsx`)).toEqual([]);
  });
});

describe('lint of today\'s code', () => {
  it('has no colour literal in src outside the theme and tests', async () => {
    const results = await eslint.lintFiles(['src']);
    const hits = results.flatMap((r) =>
      r.messages
        .filter((m) => m.ruleId === 'no-restricted-syntax')
        .map((m) => `${r.filePath}:${m.line} ${m.message}`),
    );
    expect(hits).toEqual([]);
  }, 60000);
});
