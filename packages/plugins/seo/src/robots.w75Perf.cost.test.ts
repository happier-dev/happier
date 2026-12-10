import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseRobots } from './robots.js';

afterEach(() => vi.restoreAllMocks());

describe('SEO robots.ts W75 perf cost contract', () => {
  it('pre-indexes agent rules and computes matchOctets once per matrix(url) without repeated group scans', () => {
    const blocks = Array.from({ length: 40 }, (_, i) => [
      `User-agent: Bot${i}`,
      `Disallow: /private-${i}/`,
      `Allow: /private-${i}/public/`,
    ].join('\n'));
    blocks.push([
      'User-agent: *',
      'Disallow: /admin/',
      'Allow: /admin/status$',
      'Disallow: /tmp/*/secret',
    ].join('\n'));
    const robots = parseRobots(blocks.join('\n\n'));

    const origEncodeURI = globalThis.encodeURI;
    let encodeCalls = 0;
    vi.spyOn(globalThis, 'encodeURI').mockImplementation((uri: string) => {
      encodeCalls += 1;
      return origEncodeURI(uri);
    });

    const origFilter = Array.prototype.filter;
    let filterCalls = 0;
    vi.spyOn(Array.prototype, 'filter').mockImplementation(function (this: unknown[], ...args: Parameters<typeof origFilter>) {
      filterCalls += 1;
      return origFilter.apply(this, args);
    });

    const url = new URL('https://example.com/admin/status');
    const matrix = robots.matrix(url);
    expect(matrix).toHaveLength(13);
    expect(matrix.every((row) => row.allowed === true)).toBe(true);
    expect(robots.allows('Bot5', new URL('https://example.com/private-5/x'))).toBe(false);
    expect(robots.allows('Bot5', new URL('https://example.com/private-5/public/x'))).toBe(true);

    expect(encodeCalls).toBeLessThanOrEqual(3);
    expect(filterCalls).toBe(0);
  });
});
