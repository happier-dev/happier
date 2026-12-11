import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { decodeDataForSeoResponse } from './provider.js';
import { keywordRow, readBacklinks, readRow } from './reads.js';
import { measureMentions } from './research.js';

const here = dirname(fileURLToPath(import.meta.url));
const enc = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

describe('seo-dataforseo DX-1 zero-zod contract', () => {
  it('imports zero zod modules in provider.ts, reads.ts, and research.ts', () => {
    for (const file of ['provider.ts', 'reads.ts', 'research.ts']) {
      const source = readFileSync(join(here, file), 'utf8');
      expect(source).not.toMatch(/from\s+['"]zod(?:\/[^'"]+)?['"]/u);
    }
  });

  it('strictly rejects malformed DataForSEO provider envelopes, rows, and mention totals', async () => {
    expect(() => decodeDataForSeoResponse({ status: 200, body: enc({ status_code: '20000' }) })).toThrow();
    expect(() => decodeDataForSeoResponse({ status: 200, body: enc({ status_code: 20000, tasks: [{ status_code: 20000, result: 'bad' }] }) })).toThrow();
    expect(() => decodeDataForSeoResponse({ status: 200, body: enc({ status_code: 20000, tasks: [] }) })).toThrow();
    expect(() => readRow(keywordRow, { keyword: 123 })).toThrow();
    expect(() => readRow(keywordRow, { keyword: 'ok', keyword_info: { cpc: 'free' } })).toThrow();
    expect(() => readRow(keywordRow, { keyword: 'ok', keyword_info: { cpc: Number.NaN } })).toThrow();
    await expect(readBacklinks({ target: 'example.com' }, async () => [{ referring_domains: '1', backlinks: 2 }])).rejects.toThrow();
    const res = await measureMentions(
      { domain: 'example.com', locationCode: 2840, languageCode: 'en', queries: ['q1', 'q2'], platform: 'chat_gpt' },
      async (_path, body) => (body.question === 'q1' ? [{ total_count: -1 }] : [{ total_count: 1.5 }]),
      new AbortController().signal,
    );
    expect(res.runs.every((m) => m.status === 'failed')).toBe(true);
  });
});
