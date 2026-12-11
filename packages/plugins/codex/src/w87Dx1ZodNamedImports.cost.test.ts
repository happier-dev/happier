import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CodexProviderBindingEngineConfigV1Schema } from './agent/providerBinding/runtimeConfig.js';

const here = dirname(fileURLToPath(import.meta.url));
const FILES = [
  'agent/auth/services/openai/cloud/refreshBridge.ts',
  'agent/auth/services/quota/subscription.ts',
  'agent/providerBinding/runtimeConfig.ts',
  'agent/rollout/discovery/preparation.ts',
  'agent/runtime/appServer/work/goalCodec.ts',
  'agent/surfaces/sessions/external/models.ts',
  'agent/surfaces/sessions/external/nativeTranscript.ts',
  'agent/surfaces/sessions/external/transcript.ts',
  'agent/surfaces/sessions/external/transcriptSource.ts',
  'agent/surfaces/sessions/handoff/bundle.ts',
];

describe('codex DX-1 named zod/mini import contract', () => {
  it('uses tree-shakeable named zod/mini imports with zero namespace import { z }', () => {
    for (const rel of FILES) {
      const source = readFileSync(join(here, rel), 'utf8');
      expect(source, rel).not.toMatch(/import\s+(?:type\s+)?\{\s*z\b[^}]*\}\s+from\s+['"]zod/u);
      expect(source, rel).not.toMatch(/from\s+['"]zod(?:\/v4(?:-mini)?)?['"]/u);
    }
  });

  it('preserves strict validation on provider binding runtime config', () => {
    expect(CodexProviderBindingEngineConfigV1Schema.safeParse({ unknownKey: true }).success).toBe(false);
    expect(CodexProviderBindingEngineConfigV1Schema.safeParse('bad').success).toBe(false);
  });
});
