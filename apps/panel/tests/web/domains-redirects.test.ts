import { describe, expect, it } from 'vitest';
import { normalizeHostInput, testRedirectRule } from '../../src/web/DomainsRedirectsPanel.js';

describe('DomainsRedirectsPanel helpers', () => {
  it('normalizes pasted URLs and messy hosts to canonical hostnames', () => {
    expect(normalizeHostInput('https://WWW.Example.COM/path?a=1')).toBe('www.example.com');
    expect(normalizeHostInput('http://app.234.studio:8080/')).toBe('app.234.studio');
    expect(normalizeHostInput('  234.studio.  ')).toBe('234.studio');
  });

  it('evaluates Traefik-style redirectregex rules with ${1} capture groups', () => {
    const match = testRedirectRule(
      '^https?://www\\.234\\.studio/(.*)',
      'https://234.studio/${1}',
      'https://www.234.studio/pricing?plan=pro',
    );
    expect(match).toEqual({ status: 'match', result: 'https://234.studio/pricing?plan=pro' });

    const miss = testRedirectRule('^https?://www\\.234\\.studio/(.*)', 'https://234.studio/${1}', 'https://234.studio/about');
    expect(miss).toEqual({ status: 'miss' });

    const err = testRedirectRule('[invalid', 'https://234.studio/', 'https://234.studio/');
    expect(err.status).toBe('error');
  });
});
