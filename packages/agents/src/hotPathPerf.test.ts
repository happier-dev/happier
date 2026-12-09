import { describe, expect, it, vi } from 'vitest';

import { resolveAgentIdFromFlavor, resolveCanonicalAgentIdFromFlavor } from './resolveAgentIdFromFlavor.js';
import { resolveAcpToolPermissionPolicy } from './acpPresets.js';

describe('@happier-dev/agents hot-path cost contracts', () => {
  it('resolveAgentIdFromFlavor resolves canonical ids and aliases in O(1) without scanning AGENT_IDS', () => {
    const toLowerSpy = vi.spyOn(String.prototype, 'toLowerCase');
    try {
      const inputs = ['claude', 'CODEX', 'oh-my-pi', 'gpt', 'open-code', 'unknown-provider', 'acp:custom-1', 'customAcp'];
      const rounds = 200;
      for (let i = 0; i < rounds; i += 1) {
        for (const input of inputs) {
          resolveAgentIdFromFlavor(input);
        }
      }

      const totalCalls = rounds * inputs.length;
      // O(N) linear scan calls .toLowerCase() ~25-40x per call (> 40,000 calls for 1,600 lookups).
      // O(1) indexed lookup normalizes the input once (plus at most one compat check).
      expect(toLowerSpy.mock.calls.length).toBeLessThanOrEqual(totalCalls * 3);

      expect(resolveAgentIdFromFlavor('claude')).toBe('claude');
      expect(resolveAgentIdFromFlavor('CODEX')).toBe('codex');
      expect(resolveAgentIdFromFlavor('oh-my-pi')).toBe('ohMyPi');
      expect(resolveAgentIdFromFlavor('gpt')).toBe('codex');
      expect(resolveAgentIdFromFlavor('open-code')).toBe('opencode');
      expect(resolveAgentIdFromFlavor('unknown-provider')).toBeNull();
      expect(resolveAgentIdFromFlavor('acp:custom-1')).toBeNull();
      expect(resolveAgentIdFromFlavor('customAcp')).toBeNull();
      expect(resolveCanonicalAgentIdFromFlavor('oh-my-pi')).toBe('ohMyPi');
    } finally {
      toLowerSpy.mockRestore();
    }
  });

  it('resolveAcpToolPermissionPolicy returns precomputed frozen policy maps without per-call allocation', () => {
    const yoloA = resolveAcpToolPermissionPolicy('yolo');
    const yoloB = resolveAcpToolPermissionPolicy('danger-full-access');
    const safeA = resolveAcpToolPermissionPolicy('safe-yolo');
    const safeB = resolveAcpToolPermissionPolicy('workspace_write');
    const roA = resolveAcpToolPermissionPolicy('read_only');
    const roB = resolveAcpToolPermissionPolicy('plan');
    const defA = resolveAcpToolPermissionPolicy('default');
    const defB = resolveAcpToolPermissionPolicy(undefined);

    expect(yoloA).toBe(yoloB);
    expect(safeA).toBe(safeB);
    expect(roA).toBe(roB);
    expect(defA).toBe(defB);
    expect(Object.isFrozen(yoloA)).toBe(true);
    expect(Object.isFrozen(safeA)).toBe(true);
    expect(Object.isFrozen(roA)).toBe(true);
    expect(Object.isFrozen(defA)).toBe(true);

    expect(yoloA['*']).toBe('allow');
    expect(safeA.edit).toBe('allow');
    expect(safeA['*']).toBe('ask');
    expect(roA['*']).toBe('deny');
    expect(roA.read).toBe('allow');
    expect(defA['*']).toBe('ask');
    expect(defA.read).toBe('allow');
  });
});
