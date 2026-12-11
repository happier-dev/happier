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

  it('matches pre-#522 Zod 4.6.7 boundary acceptance for code points, plain objects, proto stripping, and explicit undefined tools', () => {
    const baseTool = { name: 't', description: 'd', parameters: {} };
    const tts = { voiceId: 'v', modelId: null, voiceSettings: { stability: null, similarityBoost: null, speed: null } };

    // Unicode code-point length boundaries for tool name (max 128 code points = 256 UTF-16 code units for emoji)
    expect(ElevenLabsProvisionToolSchema.safeParse({ ...baseTool, name: '😀'.repeat(64) }).success).toBe(true);
    expect(ElevenLabsProvisionToolSchema.safeParse({ ...baseTool, name: '😀'.repeat(65) }).success).toBe(true);
    expect(ElevenLabsProvisionToolSchema.safeParse({ ...baseTool, name: '😀'.repeat(128) }).success).toBe(true);
    expect(ElevenLabsProvisionToolSchema.safeParse({ ...baseTool, name: '😀'.repeat(129) }).success).toBe(false);

    // Unicode code-point length boundaries for agentId (max 256 code points)
    expect(ElevenLabsAgentIdSchema.safeParse('😀'.repeat(256)).success).toBe(true);
    expect(ElevenLabsAgentIdSchema.safeParse('😀'.repeat(257)).success).toBe(false);

    // Unicode code-point length boundaries for create prompt (max 100,000 code points)
    expect(ElevenLabsProvisionRequestSchema.safeParse({ kind: 'create', prompt: '😀'.repeat(50_000), tools: [baseTool], tts }).success).toBe(true);
    expect(ElevenLabsProvisionRequestSchema.safeParse({ kind: 'create', prompt: '😀'.repeat(50_001), tools: [baseTool], tts }).success).toBe(true);
    expect(ElevenLabsProvisionRequestSchema.safeParse({ kind: 'create', prompt: '😀'.repeat(100_000), tools: [baseTool], tts }).success).toBe(true);
    expect(ElevenLabsProvisionRequestSchema.safeParse({ kind: 'create', prompt: '😀'.repeat(100_001), tools: [baseTool], tts }).success).toBe(false);

    // Plain objects only for parameters (reject Date, RegExp, Map, Set, custom prototype, class instance)
    expect(ElevenLabsProvisionToolSchema.safeParse({ ...baseTool, parameters: new Date(0) }).success).toBe(false);
    expect(ElevenLabsProvisionToolSchema.safeParse({ ...baseTool, parameters: /abc/ }).success).toBe(false);
    expect(ElevenLabsProvisionToolSchema.safeParse({ ...baseTool, parameters: new Map() }).success).toBe(false);
    expect(ElevenLabsProvisionToolSchema.safeParse({ ...baseTool, parameters: new Set() }).success).toBe(false);
    expect(ElevenLabsProvisionToolSchema.safeParse({ ...baseTool, parameters: Object.create({ baseline: 1 }) }).success).toBe(false);
    expect(ElevenLabsProvisionToolSchema.safeParse({ ...baseTool, parameters: new (class Dto {})() }).success).toBe(false);
    expect(ElevenLabsProvisionToolSchema.safeParse({ ...baseTool, parameters: Object.create(null) }).success).toBe(true);

    // Nested __proto__ own-key stripping inside parameters
    const protoRes = ElevenLabsProvisionToolSchema.safeParse({
      ...baseTool,
      parameters: JSON.parse('{"properties":{"__proto__":{"title":"fixture"}}}'),
    });
    expect(protoRes.success).toBe(true);
    if (protoRes.success) {
      const properties = protoRes.data.parameters.properties as Record<string, unknown>;
      expect(Object.hasOwn(properties, '__proto__')).toBe(false);
      expect(properties).toEqual({});
    }

    // Explicit undefined tools on list request must be rejected; omitted tools accepted
    expect(ElevenLabsProvisionRequestSchema.safeParse({ kind: 'list' }).success).toBe(true);
    expect(ElevenLabsProvisionRequestSchema.safeParse({ kind: 'list', tools: undefined }).success).toBe(false);

    // Inherited agentId on response matches z.strictObject property lookup
    const inheritedResp = ElevenLabsProvisionResponseSchema.safeParse(Object.create({ ok: true, agentId: ' a ' }));
    expect(inheritedResp.success).toBe(true);
    if (inheritedResp.success) {
      expect(inheritedResp.data).toEqual({ ok: true, agentId: 'a' });
    }
  });
});
