import { describe, expect, it } from 'vitest';

import { AGENT_IDS } from './types.js';
import type { AgentId } from './types.js';
import {
  AGENT_SESSION_MODE_DESCRIPTORS,
  AGENT_SESSION_MODES,
  getAgentSessionModeDescriptor,
  getAgentSessionModesKind,
} from './sessionModes.js';
import { getAgentAdvancedModeCapabilities } from './advancedModes.js';
import { BUILT_IN_ACP_CONFIG } from './acp.js';
import { resolveAgentNativeSpawnDefinitiveRejection } from './nativeLaunchSelection.js';

const cursorAgentId = 'cursor' as AgentId;

describe('sessionModes', () => {
  it('admits an advertised Antigravity mode as an initial launch selection', () => {
    expect(resolveAgentNativeSpawnDefinitiveRejection({
      agentId: 'agy',
      selection: { acpSessionModeId: 'auto_edit' },
    })).toEqual({ ok: true });
  });

  it('treats the default mode as a no-op for agents without session modes', () => {
    expect(resolveAgentNativeSpawnDefinitiveRejection({
      agentId: 'gemini',
      selection: { acpSessionModeId: 'default' },
    })).toEqual({ ok: true });
    expect(resolveAgentNativeSpawnDefinitiveRejection({
      agentId: 'gemini',
      selection: { acpSessionModeId: 'plan' },
    })).toEqual({ ok: false });
  });

  it('does not suppress negotiated modes for built-in ACP transports that allow them', () => {
    for (const config of Object.values(BUILT_IN_ACP_CONFIG)) {
      if (config.supportsModes === 'no') continue;
      expect(getAgentSessionModeDescriptor(config.agentId).source, config.agentId).toBe('acp');
      expect(getAgentSessionModesKind(config.agentId), config.agentId).not.toBe('none');
    }
  });
  it('exposes structured session mode descriptors for representative agents', () => {
    expect(getAgentSessionModeDescriptor('claude')).toEqual({
      source: 'provider-native',
      semantics: 'agent-modes',
      runtimeSwitch: 'provider-native',
    });

    expect(getAgentSessionModeDescriptor('opencode')).toEqual({
      source: 'acp',
      semantics: 'agent-modes',
      runtimeSwitch: 'acp-setSessionMode',
    });

    expect(getAgentSessionModeDescriptor('codex')).toEqual({
      source: 'acp',
      semantics: 'policy-presets',
      runtimeSwitch: 'metadata-gating',
    });

    expect(getAgentSessionModeDescriptor('gemini')).toEqual({
      source: 'none',
      semantics: 'none',
      runtimeSwitch: 'none',
    });

    expect(getAgentSessionModeDescriptor('qwen')).toEqual({
      source: 'acp',
      semantics: 'agent-modes',
      runtimeSwitch: 'acp-setSessionMode',
    });
  });

  it('keeps flat compatibility shims aligned with the structured descriptor', () => {
    expect(getAgentSessionModesKind('kimi')).toBe('acpAgentModes');
    expect(getAgentSessionModesKind('claude')).toBe('staticAgentModes');
    expect(getAgentSessionModesKind('opencode')).toBe('acpAgentModes');
    expect(getAgentSessionModesKind('codex')).toBe('acpPolicyPresets');
    expect(getAgentSessionModesKind('gemini')).toBe('none');
    expect(getAgentSessionModesKind('qwen')).toBe('acpAgentModes');
  });

  it('drives advanced mode runtime-switch capabilities from the shared descriptor', () => {
    expect(getAgentAdvancedModeCapabilities('claude').supportsRuntimeModeSwitch).toBe('provider-native');
    expect(getAgentAdvancedModeCapabilities('opencode').supportsRuntimeModeSwitch).toBe('acp-setSessionMode');
    expect(getAgentAdvancedModeCapabilities('codex').supportsRuntimeModeSwitch).toBe('metadata-gating');
    expect(getAgentAdvancedModeCapabilities('gemini').supportsRuntimeModeSwitch).toBe('none');
    expect(getAgentAdvancedModeCapabilities('qwen').supportsRuntimeModeSwitch).toBe('acp-setSessionMode');
  });

  it('declares Cursor as an ACP agent-mode provider', () => {
    expect(getAgentSessionModeDescriptor(cursorAgentId)).toEqual({
      source: 'acp',
      semantics: 'agent-modes',
      runtimeSwitch: 'acp-config-option',
      acpModeConfigOptionId: 'mode',
      acpModeSetMethod: 'config_option',
    });
    expect(getAgentSessionModesKind(cursorAgentId)).toBe('acpAgentModes');
    expect(getAgentAdvancedModeCapabilities(cursorAgentId).supportsPlanMode).toBe(true);
    expect(getAgentAdvancedModeCapabilities(cursorAgentId).supportsRuntimeModeSwitch).toBe('acp-config-option');
  });

  it('does not infer Grok agent modes from an empty ACP config-options list', () => {
    expect(getAgentSessionModeDescriptor('grok')).toEqual({
      source: 'none',
      semantics: 'none',
      runtimeSwitch: 'none',
    });
    expect(getAgentSessionModesKind('grok')).toBe('none');
    expect(getAgentAdvancedModeCapabilities('grok').supportsRuntimeModeSwitch).toBe('none');
  });

  it('keeps the structured descriptor defined for every canonical agent', () => {
    expect(Object.keys(AGENT_SESSION_MODE_DESCRIPTORS).sort()).toEqual([...AGENT_IDS].sort());
    expect(Object.keys(AGENT_SESSION_MODES).sort()).toEqual([...AGENT_IDS].sort());
    for (const agentId of AGENT_IDS) {
      expect(getAgentSessionModeDescriptor(agentId)).toBeDefined();
    }
  });
});
