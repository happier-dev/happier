import { describe, expect, it } from 'vitest';

import { AGENT_IDS, type AgentId } from './types.js';
import { writeAcpSessionModeIntentToMetadata } from './session/state/bindings/intent.js';
import { BUNDLED_AGENT_DEFINITIONS_BY_ID } from './generated/bundledAgentDefinitions.js';
import * as legacyCustomAcpCompat from './compat/customAcp.js';
import {
  AGENT_SESSION_MODE_DESCRIPTORS,
  AGENT_SESSION_MODES,
  CANONICAL_AGENT_SESSION_MODE_DESCRIPTORS,
  CANONICAL_AGENT_SESSION_MODES,
  getAgentSessionModeDescriptor,
  getAgentSessionModesKind,
  resolveSessionAgentModeId,
  resolveSessionModeKind,
} from './sessionModes.js';
import { getAgentAdvancedModeCapabilities } from './advancedModes.js';

describe('sessionModes', () => {
  it('classifies only the selected mode declared by the Session Agent', () => {
    const metadata = { flavor: 'claude' };
    const plan = writeAcpSessionModeIntentToMetadata(metadata, { modeId: 'plan', updatedAt: 1 });
    expect(resolveSessionModeKind(plan)).toBe('plan');
    const cleared = writeAcpSessionModeIntentToMetadata(plan, { modeId: null, updatedAt: 2 });
    expect(resolveSessionModeKind(cleared)).toBeNull();

    const sameIdOnMuse = writeAcpSessionModeIntentToMetadata({ flavor: 'muse' }, { modeId: 'plan', updatedAt: 1 });
    expect(resolveSessionModeKind(sameIdOnMuse)).toBeNull();
    const unknownMode = writeAcpSessionModeIntentToMetadata(metadata, { modeId: 'planning', updatedAt: 1 });
    expect(resolveSessionModeKind(unknownMode)).toBeNull();
  });

  // The Plan id each Agent announces itself. Droid and Kiro only announce their modes after a sign-in, so theirs
  // isn't known yet; the others without an id announce no Plan.
  it('knows the Plan mode of every Agent, chosen in Happier or entered in the Agent', () => {
    const planIds: Partial<Record<AgentId, string>> = {
      antigravity: 'plan', claude: 'plan', codebuddy: 'plan', codex: 'plan', cursor: 'plan', devin: 'plan', gemini: 'plan',
      grok: 'plan', kilo: 'plan', kimi: 'plan', ohMyPi: 'plan', opencode: 'plan', qwen: 'plan',
      copilot: 'https://agentclientprotocol.com/protocol/session-modes#plan',
    };
    expect(Object.fromEntries(AGENT_IDS.flatMap((id) => {
      const planModeId = getAgentSessionModeDescriptor(id).planModeId;
      return planModeId ? [[id, planModeId]] : [];
    }))).toEqual(planIds);

    for (const [agentId, planId] of Object.entries(planIds)) {
      const session = (choice: string | null, chosenAt: number, report: string, reportedAt: number) => resolveSessionModeKind(
        writeAcpSessionModeIntentToMetadata({ flavor: agentId, sessionModesV2: { v: 2, agentId, updatedAt: reportedAt,
          currentModeId: report, availableModes: [{ id: planId, name: 'Plan' }, { id: 'build', name: 'Build' }] } },
        { modeId: choice, updatedAt: chosenAt }));
      expect({
        agentId,
        chosen: session(planId, 2, 'build', 1),
        enteredInAgentAfterBuild: session('build', 1, planId, 2),
        enteredInAgentAfterAcceptedPlan: session(null, 1, planId, 2),
        chosenAndLeftOnlyInAgent: session(planId, 1, 'build', 2),
        buildChosenAfterPlan: session('build', 2, planId, 1),
      }).toEqual({
        agentId, chosen: 'plan', enteredInAgentAfterBuild: 'plan', enteredInAgentAfterAcceptedPlan: 'plan',
        chosenAndLeftOnlyInAgent: 'plan', buildChosenAfterPlan: null,
      });
    }
  });

  it('separates Antigravity agent modes from its native approval levels', () => {
    const descriptor = getAgentSessionModeDescriptor('antigravity');
    expect(descriptor).toMatchObject({ agentModeIds: ['plan'] });
    expect(resolveSessionAgentModeId(descriptor, 'plan', 'default')).toBe('plan');
    for (const approvalOrClear of ['default', 'accept-edits', 'auto', '', null]) {
      expect(resolveSessionAgentModeId(descriptor, approvalOrClear, 'default')).toBeNull();
    }
    // Agents without the declaration keep raw native mode ids.
    expect(resolveSessionAgentModeId(getAgentSessionModeDescriptor('cursor'), 'acceptEdits', 'default')).toBe('acceptEdits');
  });

  it('lets a mode that approves actions count only while the permission mode is at least as permissive', () => {
    const counts = (agentId: AgentId, modeId: string) => ['read-only', 'plan', null, 'default', 'safe-yolo', 'yolo', 'unknown']
      .filter(permissionMode => resolveSessionAgentModeId(getAgentSessionModeDescriptor(agentId), modeId, permissionMode) === modeId);
    expect(counts('qwen', 'auto')).toEqual(['safe-yolo', 'yolo']);
    expect(counts('devin', 'smart')).toEqual(['safe-yolo', 'yolo']);
    expect(counts('devin', 'bypass')).toEqual(['yolo']);
    expect(counts('fx', 'full-access')).toEqual(['yolo']);
    // Approval levels a permission mode selects are no Mode; Plan always is, and Devin's other ids stay as announced.
    expect(['default', 'auto-edit', 'yolo'].flatMap(id => counts('qwen', id))).toEqual([]);
    expect(['auto', 'ask', 'code'].flatMap(id => counts('fx', id))).toEqual([]);
    expect(counts('qwen', 'plan')).toHaveLength(7);
    expect(counts('devin', 'announced-later')).toHaveLength(7);
  });

  it('exposes structured session mode descriptors for representative agents', () => {
    expect(getAgentSessionModeDescriptor('claude')).toEqual({
      source: 'provider-native',
      semantics: 'agent-modes',
      runtimeSwitch: 'provider-native',
      planModeId: 'plan',
    });

    expect(getAgentSessionModeDescriptor('opencode')).toEqual({
      source: 'acp',
      semantics: 'agent-modes',
      runtimeSwitch: 'acp-setSessionMode',
      planModeId: 'plan',
    });

    expect(getAgentSessionModeDescriptor('codex')).toEqual({
      source: 'acp',
      semantics: 'policy-presets',
      runtimeSwitch: 'metadata-gating',
      planModeId: 'plan',
    });

    expect(getAgentSessionModeDescriptor('auggie')).toEqual({
      source: 'none',
      semantics: 'none',
      runtimeSwitch: 'none',
    });
  });

  it('sources canonical provider session-mode facts from bundled provider definitions', () => {
    for (const providerId of AGENT_IDS) {
      expect(CANONICAL_AGENT_SESSION_MODE_DESCRIPTORS[providerId]).toBe(
        BUNDLED_AGENT_DEFINITIONS_BY_ID[providerId].sessionModeDescriptor,
      );
    }
  });

  it('keeps flat compatibility shims aligned with the structured descriptor', () => {
    expect(getAgentSessionModesKind('claude')).toBe('staticAgentModes');
    expect(getAgentSessionModesKind('opencode')).toBe('acpAgentModes');
    expect(getAgentSessionModesKind('codex')).toBe('acpPolicyPresets');
    expect(getAgentSessionModesKind('auggie')).toBe('none');
  });

  it('drives advanced mode runtime-switch capabilities from the shared descriptor', () => {
    expect(getAgentAdvancedModeCapabilities('claude').supportsRuntimeModeSwitch).toBe('provider-native');
    expect(getAgentAdvancedModeCapabilities('opencode').supportsRuntimeModeSwitch).toBe('acp-setSessionMode');
    expect(getAgentAdvancedModeCapabilities('codex').supportsRuntimeModeSwitch).toBe('metadata-gating');
    expect(getAgentAdvancedModeCapabilities('auggie').supportsRuntimeModeSwitch).toBe('none');
  });

  it('keeps the shared session-mode artifacts canonical-only while serving compat lookups explicitly', () => {
    expect(Object.keys(AGENT_SESSION_MODE_DESCRIPTORS).sort()).toEqual([...AGENT_IDS].sort());
    expect(Object.keys(AGENT_SESSION_MODES).sort()).toEqual([...AGENT_IDS].sort());
    for (const agentId of AGENT_IDS) {
      expect(getAgentSessionModeDescriptor(agentId)).toBeDefined();
    }
  });

  it('keeps legacy customAcp out of the canonical session-mode artifacts', () => {
    expect(Object.keys(CANONICAL_AGENT_SESSION_MODE_DESCRIPTORS).sort()).toEqual([...AGENT_IDS].sort());
    expect(Object.keys(CANONICAL_AGENT_SESSION_MODES).sort()).toEqual([...AGENT_IDS].sort());
    expect(CANONICAL_AGENT_SESSION_MODE_DESCRIPTORS).not.toHaveProperty('customAcp');
    expect(CANONICAL_AGENT_SESSION_MODES).not.toHaveProperty('customAcp');
    expect(AGENT_SESSION_MODE_DESCRIPTORS).not.toHaveProperty('customAcp');
    expect(legacyCustomAcpCompat.getLegacyCustomAcpSessionModeDescriptor()).toEqual({
      source: 'acp',
      semantics: 'agent-modes',
      runtimeSwitch: 'acp-setSessionMode',
    });
  });
});
