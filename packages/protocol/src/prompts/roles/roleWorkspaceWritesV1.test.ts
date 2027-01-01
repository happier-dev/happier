import { describe, expect, it } from 'vitest';
import { RoleArtifactV1Schema } from './roleArtifactV1.js';
import { resolveWorkspaceWritesV1 } from './roleWorkspaceWritesV1.js';

describe('Role workspace writes ask policy', () => {
  it('accepts ask as the third workspaceWrites value', () => {
    const result = RoleArtifactV1Schema.safeParse({ name: 'Ask', instructions: [], runsAs: { kind: 'session' }, workspaceWrites: 'ask', secondOpinion: 'off', enabled: true });
    expect(result.success).toBe(true);
  });
  it('resolves the strictest workspace write ceiling once', () => {
    expect(resolveWorkspaceWritesV1('allow', 'ask')).toBe('ask');
    expect(resolveWorkspaceWritesV1('ask', 'deny')).toBe('deny');
    expect(resolveWorkspaceWritesV1('deny', 'allow')).toBe('deny');
    expect(resolveWorkspaceWritesV1(undefined, 'allow')).toBe('allow');
  });
});
