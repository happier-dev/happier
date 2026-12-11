import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { XaiRealtimeSettingsV1Schema } from './settings.js';
import { createXaiRealtimeCredentialOperations } from '../../ui/voice/operations.js';

const here = dirname(fileURLToPath(import.meta.url));

describe('xai voice DX-1 zero-zod contract', () => {
  it('imports zero zod modules across protocol/voice and ui/voice', () => {
    for (const file of ['settings.ts', '../../ui/voice/operations.ts', '../../ui/voice/protocol.ts']) {
      const source = readFileSync(join(here, file), 'utf8');
      expect(source).not.toMatch(/from\s+['"]zod(?:\/[^'"]+)?['"]/u);
    }
  });

  it('strictly rejects malformed xAI voice settings and credential audience payloads', async () => {
    expect(XaiRealtimeSettingsV1Schema.safeParse({ unknownField: true }).success).toBe(false);
    expect(XaiRealtimeSettingsV1Schema.safeParse({ outputSpeed: Number.NaN }).success).toBe(false);
    expect(XaiRealtimeSettingsV1Schema.safeParse({ outputSpeed: 1.51 }).success).toBe(false);
    expect(XaiRealtimeSettingsV1Schema.safeParse({ transcription: { languageHint: 'xx-YY' } }).success).toBe(false);
    expect(XaiRealtimeSettingsV1Schema.safeParse({ transcription: { keyterms: ['Alpha', 'alpha'] } }).success).toBe(false);
    expect(XaiRealtimeSettingsV1Schema.safeParse({ turnDetection: { silenceDurationMs: 1.5 } }).success).toBe(false);
    expect(XaiRealtimeSettingsV1Schema.safeParse({ turnDetection: { idleTimeoutMs: 0 } }).success).toBe(false);
    expect(XaiRealtimeSettingsV1Schema.safeParse({ turnDetection: { threshold: 0.95 } }).success).toBe(false);
    expect(XaiRealtimeSettingsV1Schema.safeParse({ model: { kind: 'moving_alias', id: 'bad' } }).success).toBe(false);

    const ops = createXaiRealtimeCredentialOperations();
    await expect(ops.mintClientAuthWithAccountOperations({
      accountOperations: { request: async () => { throw new Error('should not call'); } },
      audience: JSON.stringify({ platform: 'web', extra: true }),
      signal: new AbortController().signal,
    })).rejects.toThrow();
  });

  it('counts Unicode code points for xAI keyterms and model id length bounds', () => {
    expect(XaiRealtimeSettingsV1Schema.safeParse({ transcription: { keyterms: ['😀'.repeat(50)] } }).success).toBe(true);
    expect(XaiRealtimeSettingsV1Schema.safeParse({ transcription: { keyterms: ['😀'.repeat(51)] } }).success).toBe(false);
    expect(XaiRealtimeSettingsV1Schema.safeParse({ model: { kind: 'pinned', id: '😀'.repeat(128) } }).success).toBe(true);
    expect(XaiRealtimeSettingsV1Schema.safeParse({ model: { kind: 'pinned', id: '😀'.repeat(129) } }).success).toBe(false);
  });
});
