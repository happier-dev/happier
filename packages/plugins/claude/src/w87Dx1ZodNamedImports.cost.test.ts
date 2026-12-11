import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ClaudeSessionRetentionPolicyV1Schema, ClaudeSessionRetentionSettingV1Schema } from './protocol/sessionRetention.js';

const here = dirname(fileURLToPath(import.meta.url));
const FILES = [
  'agent/auth/services/cloud/refreshBridge.ts',
  'agent/runtime/issues/providerFailureDetails.ts',
  'agent/runtime/issues/runtimeIssues.ts',
  'agent/runtime/providerEvents.ts',
  'agent/surfaces/sessions/external/transcript.ts',
  'agent/surfaces/sessions/handoff/types.ts',
  'protocol/sessionRetention.ts',
];

describe('claude DX-1 named zod/mini import contract', () => {
  it('uses tree-shakeable named zod/mini imports with zero namespace import { z }', () => {
    for (const rel of FILES) {
      const source = readFileSync(join(here, rel), 'utf8');
      expect(source, rel).not.toMatch(/import\s+(?:type\s+)?\{\s*z\b[^}]*\}\s+from\s+['"]zod/u);
      expect(source, rel).not.toMatch(/from\s+['"]zod(?:\/v4(?:-mini)?)?['"]/u);
    }
  });

  it('preserves strict validation on session retention settings', () => {
    expect(ClaudeSessionRetentionSettingV1Schema.safeParse({ mode: 'invalid' }).success).toBe(false);
    expect(ClaudeSessionRetentionSettingV1Schema.safeParse(null).success).toBe(true);
    expect(ClaudeSessionRetentionSettingV1Schema.safeParse(123).success).toBe(false);
    expect(ClaudeSessionRetentionPolicyV1Schema.safeParse(null).success).toBe(false);
  });
});
