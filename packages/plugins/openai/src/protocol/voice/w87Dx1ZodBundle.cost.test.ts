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

  it('matches pre-#522 Zod 4.6.7 boundary acceptance for code points, looseObject proto stripping, and legacy authentication undefined', () => {
    const baseAuth = {
      value: 'token',
      expires_at: 1,
      session: { type: 'realtime', object: 'realtime.session', id: 's', model: 'm' },
    };

    // Unicode code-point length boundaries for session.model (max 128 code points)
    expect(OpenAiRealtimeClientAuthProviderResponseSchema.safeParse({ ...baseAuth, session: { ...baseAuth.session, model: '😀'.repeat(64) } }).success).toBe(true);
    expect(OpenAiRealtimeClientAuthProviderResponseSchema.safeParse({ ...baseAuth, session: { ...baseAuth.session, model: '😀'.repeat(65) } }).success).toBe(true);
    expect(OpenAiRealtimeClientAuthProviderResponseSchema.safeParse({ ...baseAuth, session: { ...baseAuth.session, model: '😀'.repeat(128) } }).success).toBe(true);
    expect(OpenAiRealtimeClientAuthProviderResponseSchema.safeParse({ ...baseAuth, session: { ...baseAuth.session, model: '😀'.repeat(129) } }).success).toBe(false);

    // __proto__ own-key stripping on looseObject session
    const protoSession = { ...baseAuth.session, ...JSON.parse('{"__proto__":{"label":"fixture"}}') };
    const protoRes = OpenAiRealtimeClientAuthProviderResponseSchema.safeParse({ ...baseAuth, session: protoSession });
    expect(protoRes.success).toBe(true);
    if (protoRes.success) {
      expect(Object.hasOwn(protoRes.data.session, '__proto__')).toBe(false);
      expect(protoRes.data.session).toEqual({ type: 'realtime', object: 'realtime.session', id: 's', model: 'm' });
    }

    // Inherited extra properties preserved on looseObject session
    const inheritedSession = Object.create({ ...baseAuth.session, future: { enabled: true } });
    const inheritedRes = OpenAiRealtimeClientAuthProviderResponseSchema.safeParse({ ...baseAuth, session: inheritedSession });
    expect(inheritedRes.success).toBe(true);
    if (inheritedRes.success) {
      expect(inheritedRes.data.session.future).toEqual({ enabled: true });
    }

    // OpenAI settings code-point length boundaries & explicit undefined legacy authentication
    expect(OpenAiRealtimeSettingsV1Schema.safeParse({ model: { kind: 'pinned', id: '😀'.repeat(128) } }).success).toBe(true);
    expect(OpenAiRealtimeSettingsV1Schema.safeParse({ model: { kind: 'pinned', id: '😀'.repeat(129) } }).success).toBe(false);
    expect(OpenAiRealtimeSettingsV1Schema.safeParse({ voice: '😀'.repeat(128) }).success).toBe(true);
    expect(OpenAiRealtimeSettingsV1Schema.safeParse({ voice: '😀'.repeat(129) }).success).toBe(false);
    expect(OpenAiRealtimeSettingsV1Schema.safeParse({ authentication: undefined }).success).toBe(true);
  });
});
