import { describe, it, expect } from 'vitest';
import { decodeJwtPayload } from '../jwt';

const b64url = (s: string) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(s)))
    .replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const token = (payload: object) => `h.${b64url(JSON.stringify(payload))}.s`;

describe('decodeJwtPayload', () => {
  it('decodes UTF-8 claims (#844)', () => {
    expect(decodeJwtPayload(token({ display_name: 'Björn Ångström' }))?.display_name).toBe('Björn Ångström');
  });

  it('decodes ASCII claims', () => {
    expect(decodeJwtPayload(token({ username: 'alice', exp: 1 }))).toEqual({ username: 'alice', exp: 1 });
  });

  it('returns null for a malformed token', () => {
    expect(decodeJwtPayload('not-a-jwt')).toBeNull();
  });
});
