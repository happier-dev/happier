import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { OpenAiRealtimeClientAuthProviderResponseSchema } from './clientAuth.js';
import { OpenAiRealtimeSettingsV1Schema } from './settings.js';
import { encodeOpenAiRealtimeClientEvent } from '../../ui/voice/protocol.js';

const here = dirname(fileURLToPath(import.meta.url));

describe('openai voice DX-1 zero-zod contract', () => {
  it('imports zero zod modules across daemon protocol/voice + ui/voice/operations and named zod/mini only in ui/voice/protocol', () => {
    for (const file of ['clientAuth.ts', 'settings.ts', '../../ui/voice/operations.ts']) {
      const source = readFileSync(join(here, file), 'utf8');
      expect(source).not.toMatch(/from\s+['"]zod(?:\/[^'"]+)?['"]/u);
    }
    const protocolSource = readFileSync(join(here, '../../ui/voice/protocol.ts'), 'utf8');
    expect(protocolSource).not.toMatch(/import\s+(?:type\s+)?\{\s*z\b[^}]*\}\s+from\s+['"]zod/u);
    expect(protocolSource).not.toMatch(/from\s+['"]zod(?:\/v4(?:-mini)?)?['"]/u);
  });

  it('strictly rejects malformed OpenAI clientAuth, settings, and client event payloads', () => {
    expect(OpenAiRealtimeClientAuthProviderResponseSchema.safeParse({
      value: 'tok', expires_at: 1.5, session: { type: 'realtime', object: 'realtime.session', id: 's1', model: 'm1' },
    }).success).toBe(false);
    expect(OpenAiRealtimeClientAuthProviderResponseSchema.safeParse({
      value: 'tok', expires_at: 0, session: { type: 'realtime', object: 'realtime.session', id: 's1', model: 'm1' },
    }).success).toBe(false);
    expect(OpenAiRealtimeClientAuthProviderResponseSchema.safeParse({
      value: 'tok', expires_at: 100, extra: 1, session: { type: 'realtime', object: 'realtime.session', id: 's1', model: 'm1' },
    }).success).toBe(false);
    expect(OpenAiRealtimeClientAuthProviderResponseSchema.safeParse({
      value: 'tok', expires_at: 100, session: { type: 'wrong', object: 'realtime.session', id: 's1', model: 'm1' },
    }).success).toBe(false);

    expect(OpenAiRealtimeSettingsV1Schema.safeParse({ extraKey: true }).success).toBe(false);
    expect(OpenAiRealtimeSettingsV1Schema.safeParse({ authentication: { source: 'bogus' } }).success).toBe(false);
    expect(OpenAiRealtimeSettingsV1Schema.safeParse({ authentication: { source: 'voice_saved_secret' } }).success).toBe(true);
    expect(OpenAiRealtimeSettingsV1Schema.safeParse({ model: { kind: 'moving_alias', id: 'other' } }).success).toBe(false);
    expect(OpenAiRealtimeSettingsV1Schema.safeParse({ turnDetection: 'invalid' }).success).toBe(false);

    expect(() => encodeOpenAiRealtimeClientEvent({ type: 'response.cancel', extra: 1 })).toThrow();
    expect(() => encodeOpenAiRealtimeClientEvent({
      type: 'conversation.item.create',
      item: { type: 'message', role: 'user', content: [] },
    })).toThrow();
  });
});
