import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ElevenLabsAgentIdSchema,
  ElevenLabsProvisionRequestSchema,
  ElevenLabsProvisionResponseSchema,
  ElevenLabsProvisionToolSchema,
  ElevenLabsTtsConfigSchema,
  ElevenLabsVoiceProviderSettingsLegacySchema,
} from './index.js';

const here = dirname(fileURLToPath(import.meta.url));

describe('elevenlabs DX-1 zero-zod contract', () => {
  it('imports zero zod modules in protocol/voice/index.ts, ui/voice/autoprovision.ts, and ui/voice/operations.ts', () => {
    for (const file of ['index.ts', '../../ui/voice/autoprovision.ts', '../../ui/voice/operations.ts']) {
      const source = readFileSync(join(here, file), 'utf8');
      expect(source).not.toMatch(/from\s+['"]zod(?:\/[^'"]+)?['"]/u);
    }
  });

  it('strictly rejects malformed ElevenLabs provisioning and legacy settings payloads', () => {
    expect(ElevenLabsAgentIdSchema.safeParse('   ').success).toBe(false);
    expect(ElevenLabsAgentIdSchema.safeParse('a'.repeat(257)).success).toBe(false);
    expect(ElevenLabsProvisionToolSchema.safeParse({ name: 't', description: 'd', parameters: { fn: () => 1 } }).success).toBe(false);
    expect(ElevenLabsProvisionToolSchema.safeParse({ name: 't', description: 'd', parameters: {}, extra: 1 }).success).toBe(false);
    expect(ElevenLabsTtsConfigSchema.safeParse({
      voiceId: 'v1', modelId: null, voiceSettings: { stability: Number.NaN, similarityBoost: null, speed: null },
    }).success).toBe(false);
    expect(ElevenLabsTtsConfigSchema.safeParse({
      voiceId: 'v1', modelId: null, voiceSettings: { stability: 0.5, similarityBoost: 0.5, speed: 1.25 },
    }).success).toBe(false);
    expect(ElevenLabsProvisionRequestSchema.safeParse({ kind: 'list', tools: [] }).success).toBe(false);
    expect(ElevenLabsProvisionRequestSchema.safeParse({ kind: 'list', extra: 1 }).success).toBe(false);
    expect(ElevenLabsProvisionResponseSchema.safeParse({ ok: false, errorCode: 'unknown_code' }).success).toBe(false);
    expect(ElevenLabsProvisionResponseSchema.safeParse({ ok: true, agentId: 'a1', extra: true }).success).toBe(false);
    expect(ElevenLabsVoiceProviderSettingsLegacySchema.safeParse({ billingMode: 'other' }).success).toBe(false);
    expect(ElevenLabsVoiceProviderSettingsLegacySchema.safeParse({ tts: { voiceSettings: { speed: 2.5 } } }).success).toBe(false);
  });
});
