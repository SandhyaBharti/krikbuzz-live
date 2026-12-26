import { describe, expect, it } from 'vitest';
import { getAllowedOrigins, isAllowedOrigin } from '../src/config/allowedOrigins.js';

describe('allowed origins configuration', () => {
  it('supports multiple HTTP and HTTPS origins', () => {
    expect(getAllowedOrigins('https://one.example,http://two.example')).toEqual(
      new Set(['https://one.example', 'http://two.example'])
    );
  });

  it('accepts an optional trailing slash', () => {
    expect(getAllowedOrigins('https://frontend.example/')).toEqual(
      new Set(['https://frontend.example'])
    );
  });

  it('uses the local development origin by default', () => {
    expect(getAllowedOrigins(undefined)).toEqual(
      new Set(['http://localhost:5173'])
    );
  });

  it.each([
    'https://frontend.example/app',
    'https://frontend.example?mode=test',
    'https://frontend.example#section',
    'https://user:password@frontend.example',
    'ftp://frontend.example',
    'not-a-url',
    ', ,'
  ])('rejects invalid origin configuration: %s', value => {
    expect(() => getAllowedOrigins(value)).toThrow(TypeError);
  });

  it('accepts only an exact configured browser origin', () => {
    const allowed = getAllowedOrigins('https://frontend.example');

    expect(isAllowedOrigin('https://frontend.example', allowed)).toBe(true);
    expect(isAllowedOrigin('https://other.example', allowed)).toBe(false);
    expect(isAllowedOrigin('https://frontend.example/path', allowed)).toBe(false);
  });

  it('rejects missing, empty, and non-HTTP origins in direct validation', () => {
    const allowed = getAllowedOrigins('https://frontend.example');

    expect(isAllowedOrigin(undefined, allowed)).toBe(false);
    expect(isAllowedOrigin('', allowed)).toBe(false);
    expect(isAllowedOrigin('ftp://frontend.example', allowed)).toBe(false);
  });
});
