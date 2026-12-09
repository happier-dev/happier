import { describe, expect, it, vi } from 'vitest';

import * as projectSchemaModule from '@/mcp/server/projectMcpToolInputJsonSchema';
import { resolveSessionNativeToolDescriptors } from './resolveSessionNativeToolBridge';

describe('resolveSessionNativeToolDescriptors schema caching cost contract', () => {
  it('caches projected native tool JSON schemas across repeated Session starts instead of reconverting every tool', () => {
    const projectSpy = vi.spyOn(projectSchemaModule, 'projectMcpToolInputJsonSchema');
    try {
      // Warm one Session start (populates static WeakMap cache for each distinct schema + bound-field key).
      const first = resolveSessionNativeToolDescriptors({
        accountSettings: {},
        sessionId: 'session-warm-0',
        sessionMachineId: 'machine-a',
        sessionRootPath: '/repo-a',
        memoryRecallGuidanceEnabled: false,
        sessionMemoryEnabled: true,
        isServerFeatureEnabled: () => true,
      });
      expect(first.length).toBeGreaterThan(0);

      projectSpy.mockClear();

      // 20 subsequent Session starts / resumes with different Session ids and paths
      // share the exact same bound contextual field-name set and must do 0 schema reconversions.
      for (let i = 1; i <= 20; i += 1) {
        const next = resolveSessionNativeToolDescriptors({
          accountSettings: {},
          sessionId: `session-next-${i}`,
          sessionMachineId: `machine-${i}`,
          sessionRootPath: `/repo-${i}`,
          memoryRecallGuidanceEnabled: false,
          sessionMemoryEnabled: true,
          isServerFeatureEnabled: () => true,
        });
        expect(next.map(tool => tool.name)).toEqual(first.map(tool => tool.name));
        expect(next[0]?.inputSchema).toEqual(first[0]?.inputSchema);
      }

      // BEFORE: 20 * N full Zod->JSON-Schema + projectMcpToolInputJsonSchema + AgentRuntimeJsonValueV1Schema.parse calls.
      // AFTER: 0 reconversions on cached schemas.
      expect(projectSpy.mock.calls.length).toBe(0);
    } finally {
      projectSpy.mockRestore();
    }
  });
});
