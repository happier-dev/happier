import { describe, expect, it } from 'vitest';

import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '../../profiles/v2/schema.js';
import { capturePresetSecretBindingsV1 } from '../../profiles/secretReferenceOverlayV1.js';
import { projectSessionStartPresetV1, resolveSessionStartV1, startsDirectBySavedChoiceV1, type ResolveSessionStartV1Input } from './resolveSessionStartV1.js';

const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
const routing = { target, key: buildBackendTargetKeyV2(target) };
const savedPreset = projectSessionStartPresetV1(LaunchProfileV2Schema.parse({
  v: SESSION_PRESET_BODY_VERSION, id: 'preset', name: 'Preset', createdAt: 1, updatedAt: 1,
  defaultPersistenceModeByTargetKey: { [routing.key]: 'direct' },
}));

function startStorage(choices: Partial<ResolveSessionStartV1Input>) {
  const start = resolveSessionStartV1({ composer: { target: routing }, account: {}, managed: {}, routingFor: () => routing, ...choices });
  if (!start.ok) throw new Error('start refused');
  return start.fields.transcriptStorage;
}

describe('the transcript storage of a new Session', () => {
  const cursor = { kind: 'agent', identity: { pluginId: 'happier.agent.cursor', localId: 'cursor' } } as const;
  const cursorRouting = { target: cursor, key: buildBackendTargetKeyV2(cursor) };

  it('is what the start itself asks for, and stays open when only its Preset saved a choice', () => {
    expect(startStorage({ composer: { target: cursorRouting, transcriptStorage: 'direct' }, routingFor: () => cursorRouting })).toBe('direct');
    expect(startStorage({ preset: savedPreset })).toBeUndefined();
  });

  it('is Direct by a saved choice only for the Agent it was saved for, when that Agent can do it', () => {
    const captured = capturePresetSecretBindingsV1({ savedStorage: { [routing.key]: 'direct', [cursorRouting.key]: 'direct' } });
    if (!captured.ok) throw new Error('Preset refused');
    expect(['codex', 'claude', 'cursor', null].map(agentId => startsDirectBySavedChoiceV1(captured.admitted, agentId)))
      .toEqual([true, false, false, false]);
    const saysHome = capturePresetSecretBindingsV1({ savedStorage: { [routing.key]: 'persisted' } });
    expect(saysHome).toEqual({ ok: true, admitted: { requirements: [], bindings: {} } });
  });
});

describe('Preset starts without Workflow defaults', () => {
  const claude = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
  const claudeRouting = { target: claude, key: buildBackendTargetKeyV2(claude) };
  const unset = { value: null, updatedAtMs: 0 };
  const capabilitySelection = {
    skills: { v: 1 as const, forceIncludeSkillIds: [], forceExcludeSkillIds: ['deploy'], excludeNativeSkillNames: [] },
  };
  const configuration = {
    mode: { value: 'plan', updatedAtMs: 1 }, model: unset, permissionIntent: { value: 'yolo' as const, updatedAtMs: 1 },
    options: { reasoning_effort: { value: 'high', updatedAtMs: 1 } }, allowedTools: ['Read'],
  };
  const deny = { unlistedTools: 'deny' as const };
  const limitsOnly = { mode: unset, model: unset, permissionIntent: unset, options: {}, allowedTools: ['Read'], ...deny };

  it.each([
    { name: 'Claude with deny', selected: claudeRouting, policy: deny, permission: 'yolo', expected: { ...configuration, ...deny } },
    { name: 'Codex with deny', selected: routing, policy: deny, permission: 'default', expected: limitsOnly },
    { name: 'Claude with only an allow list', selected: claudeRouting, policy: {}, permission: 'yolo', expected: configuration },
    { name: 'Codex with only an allow list', selected: routing, policy: {}, permission: 'default', expected: undefined },
  ])('keeps the existing permission and tool choices for $name', ({ selected, policy, permission, expected }) => {
    const approvalProfileId = 'profile:setup';
    const preset = projectSessionStartPresetV1(LaunchProfileV2Schema.parse({
      v: SESSION_PRESET_BODY_VERSION, id: 'claude-preset', name: 'Claude Preset', createdAt: 1, updatedAt: 1,
      preferredAgentTargetKey: claudeRouting.key, defaultPermissionModeByTargetKey: { [claudeRouting.key]: 'yolo' },
      approvalProfileId, configuration: { ...configuration, ...policy }, capabilitySelection,
    }));
    const start = resolveSessionStartV1({
      composer: { target: selected }, account: { permissionMode: 'default' }, managed: {}, preset,
      routingFor: key => [routing, claudeRouting].find(candidate => candidate.key === key),
    });
    if (!start.ok) throw new Error(JSON.stringify(start.refusal));
    expect(start.fields).toMatchObject({
      agentTarget: selected.target, permissionMode: permission, approvalProfileId, capabilitySelection,
    });
    expect(start.fields.configuration).toStrictEqual(expected);
  });
});
