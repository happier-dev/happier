import { describe, expect, it } from 'vitest';
import type { ActionExecuteFailure } from '../actions/actionExecutionResult.js';
import { qualifiedPurposeKey } from '../connect/connectedAccountPurposeBindings.js';
import { readMachineIsolationV1 } from '../machines/machineIsolationV1.js';
import { ManagedDefaultsV1Schema, projectManagedSessionDefaultsLayers, readManagedDefaultsV1, resolveInheritedManagedSessionDefaults, resolveLeveledSettingV1, resolveManagedSessionDefaults } from './managedDefaults.js';
import * as managedDefaults from './managedDefaults.js';
import { buildBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';

const key = 'agent:example.agent/example';
const mode = (permissionMode: 'read-only' | 'safe-yolo' | 'yolo') => ({ permissionModeByAgentTargetKey: { [key]: permissionMode } });
const isolatedMachine = readMachineIsolationV1({ isolationV1: { environment: 'managed-guest', provisionerId: 'example.machine/guest' } });

describe('managed Session defaults', () => {
  it('holds a Project choice when the unread Source also leaves the Team lock unknown', () => {
    const failure: ActionExecuteFailure = { ok: false, effectAttempted: false, errorCode: 'source_unavailable', error: 'source_unavailable' };
    const result = resolveLeveledSettingV1({
      readFailures: { team: failure },
      personalProjectDefaults: { settings: { coordinationHelperQuietReport: { afterMinutes: 5 } } },
      nearer: [{ source: 'request', settings: { coordinationHelperQuietReport: { afterMinutes: 1 } } }],
      id: 'coordinationHelperQuietReport',
    });
    expect(result).toMatchObject({ status: 'unavailable', source: 'team', failure });
    const companyLocked = resolveLeveledSettingV1({
      readFailures: { team: failure },
      policyDefaults: { locked: true, organization: 'Example Company', values: {
        settings: { coordinationHelperQuietReport: { afterMinutes: 15 } },
      } },
      personalProjectDefaults: { settings: { coordinationHelperQuietReport: { afterMinutes: 5 } } },
      nearer: [{ source: 'request', settings: { coordinationHelperQuietReport: { afterMinutes: 1 } } }],
      id: 'coordinationHelperQuietReport',
    });
    expect(companyLocked).toMatchObject({ status: 'available', source: 'policy', value: { afterMinutes: 15 } });
  });

  it('selects Project Start as and the closest unlocked Subagents reference with provenance', () => {
    const teamDefaults = ManagedDefaultsV1Schema.parse({
      team: { subagentsCrewId: 'team-crew' },
      groups: { engineering: { subagentsCrewId: 'group-crew' }, release: { subagentsCrewId: 'release-crew' } },
    });
    const input = {
      agentTargetKey: key,
      personalProjectDefaults: { startAsPresetId: 'private-preset', subagentsCrewId: 'private-crew' },
      projectDefaults: { startAsPresetId: 'shared-preset', subagentsCrewId: 'shared-crew' },
      memberDefaults: { subagentsCrewId: 'member-crew' },
      teamDefaults,
      groupIds: ['engineering'],
      homeDefaults: { subagentsCrewId: 'home-crew' },
      policyDefaults: { values: { subagentsCrewId: 'policy-crew' }, locked: true, organization: 'Acme' },
    };
    expect(resolveManagedSessionDefaults(input)).toMatchObject({
      startAsPresetId: { value: 'private-preset', source: 'personal-project' },
      subagentsCrewId: { value: 'private-crew', source: 'personal-project', lock: null },
    });
    expect(resolveInheritedManagedSessionDefaults({ ...input, scope: 'personal-project', names: {} })).toMatchObject({
      startAsPresetId: { value: 'shared-preset', source: 'project' },
      subagentsCrewId: { value: 'shared-crew', source: 'project' },
    });
    const belowProject = { ...input, inheritBelowProjectScope: 'project' as const };
    expect(resolveManagedSessionDefaults(belowProject)).toMatchObject({
      startAsPresetId: { source: 'none' },
      subagentsCrewId: { value: 'member-crew', source: 'member' },
    });
    const belowMember = { ...belowProject, memberDefaults: null };
    expect(resolveManagedSessionDefaults(belowMember).subagentsCrewId).toMatchObject({ value: 'group-crew', source: 'group' });
    expect(resolveManagedSessionDefaults({ ...belowMember, groupIds: ['engineering', 'release'] }).subagentsCrewId)
      .toMatchObject({ value: 'team-crew', source: 'team', groupConflict: true });
    expect(resolveManagedSessionDefaults({ ...belowMember, teamDefaults: null }).subagentsCrewId)
      .toMatchObject({ value: 'home-crew', source: 'home' });
    expect(resolveManagedSessionDefaults({ ...belowMember, teamDefaults: null, homeDefaults: null }).subagentsCrewId)
      .toMatchObject({ source: 'none' });
  });

  it('chooses the project Agent before per-Agent facets and preserves an explicit Agent', () => {
    const personalAgent = { kind: 'agent' as const, identity: { pluginId: 'example.agent', localId: 'personal' } };
    const sharedAgent = { kind: 'agent' as const, identity: { pluginId: 'example.agent', localId: 'shared' } };
    const input = { agentTargetKey: key, personalProjectDefaults: { defaultAgentTarget: personalAgent,
      permissionModeByAgentTargetKey: { [buildBackendTargetKeyV2(personalAgent)]: 'read-only' as const } },
      projectDefaults: { defaultAgentTarget: sharedAgent } };
    expect(resolveManagedSessionDefaults(input).agentTarget).toMatchObject({ value: personalAgent, source: 'personal-project' });
    expect(resolveManagedSessionDefaults(input).permissionMode).toMatchObject({ value: 'read-only', source: 'personal-project' });
    expect(resolveManagedSessionDefaults({ ...input, personalProjectDefaults: {} }).agentTarget)
      .toMatchObject({ value: sharedAgent, source: 'project' });
    expect(resolveManagedSessionDefaults({ ...input, explicitChoices: { defaultAgentTarget: sharedAgent } }).agentTarget)
      .toMatchObject({ value: sharedAgent, source: 'explicit' });
  });
  it('builds one Team context and fills only an absent member approval choice from the Machine', () => {
    const team = { id: 'team-a', policy: { managedDefaults: { team: mode('safe-yolo'), groups: {} } }, managedDefaultsGroupIds: [] };
    const context = managedDefaults.buildManagedSessionDefaultsContext({ team,
      memberDefaults: mode('read-only'), creationMachineApprovalProfileId: 'machine-profile',
      projectSourceDefaults: { sourceId: 'source-a', owner: { kind: 'team', teamId: 'team-a' }, defaults: { approvalProfileId: 'project-profile' } },
    });
    expect(context.primaryTeamId).toBe('team-a');
    expect(context.memberDefaults).toEqual({ ...mode('read-only'), approvalProfileId: 'machine-profile' });
    expect(resolveManagedSessionDefaults({ ...context, agentTargetKey: key }).approvalProfileId)
      .toMatchObject({ value: 'project-profile', source: 'project', teamOrGroupDerived: true });
    const machine = managedDefaults.buildManagedSessionDefaultsContext({ memberDefaults: mode('read-only'), creationMachineApprovalProfileId: 'machine-profile' });
    expect(resolveManagedSessionDefaults({ ...machine, agentTargetKey: key })).toMatchObject({
      permissionMode: { value: 'read-only', source: 'member' },
      approvalProfileId: { value: 'machine-profile', source: 'machine', teamOrGroupDerived: false },
    });
    expect(managedDefaults.buildManagedSessionDefaultsContext({ memberDefaults: { approvalProfileId: null }, creationMachineApprovalProfileId: 'machine-profile' }).memberDefaults?.approvalProfileId).toBeNull();
    const mismatched = managedDefaults.buildManagedSessionDefaultsContext({ team, primaryTeamId: 'team-b',
      projectSourceDefaults: { sourceId: 'source-a', owner: { kind: 'team', teamId: 'team-a' }, defaults: mode('yolo') } });
    expect(mismatched.projectDefaults).toEqual(mode('yolo'));
    expect(mismatched.teamDefaults).toBeNull();
    const personalSource = managedDefaults.buildManagedSessionDefaultsContext({
      projectSourceDefaults: { sourceId: 'personal-source', owner: { kind: 'account', accountId: 'owner' }, defaults: { approvalProfileId: 'shared-profile' } },
    });
    expect(personalSource.primaryTeamId).toBeNull();
    expect(resolveManagedSessionDefaults({ ...personalSource, agentTargetKey: key }).approvalProfileId)
      .toMatchObject({ value: 'shared-profile', source: 'project', teamOrGroupDerived: true });
  });
  it('completes the captured context with the chosen Machine without losing selected scopes or member facets', () => {
    const captured = managedDefaults.buildManagedSessionDefaultsContext({ primaryTeamId: 'team-a',
      team: { id: 'team-a', policy: { managedDefaults: { team: mode('safe-yolo'), groups: {} }, homeDefaults: mode('yolo') } },
      memberDefaults: mode('read-only'), personalDefaultsRow: {},
      projectSourceDefaults: { sourceId: 'source-a', owner: { kind: 'account', accountId: 'source-owner' }, defaults: {} },
    });
    const completed = managedDefaults.buildManagedSessionDefaultsContext({ context: captured,
      creationMachineApprovalProfileId: 'machine-profile' });
    expect(completed).toMatchObject({ ...captured,
      memberDefaults: { ...mode('read-only'), approvalProfileId: 'machine-profile' }, memberApprovalProfileSource: 'machine' });
    expect(resolveManagedSessionDefaults({ ...completed, agentTargetKey: key }).approvalProfileId)
      .toMatchObject({ value: 'machine-profile', source: 'machine' });
    const retained = managedDefaults.buildManagedSessionDefaultsContext({ context: completed });
    expect(retained.memberApprovalProfileSource).toBe('machine');
    expect(managedDefaults.buildManagedSessionDefaultsContext({ context: completed,
      memberDefaults: { approvalProfileId: null }, creationMachineApprovalProfileId: 'other-profile' }).memberDefaults)
      .toEqual({ approvalProfileId: null });
  });
  it('sessionDefaults.memberSlotProfileSource preserves member fields and reports the winning approval source', () => {
    const input = {
      agentTargetKey: key,
      memberDefaults: { ...mode('read-only'), approvalProfileId: 'member-profile' },
      projectDefaults: { approvalProfileId: 'project-profile' },
      teamDefaults: { team: { ...mode('safe-yolo'), approvalProfileId: 'team-profile' }, groups: {} },
    };
    expect(resolveManagedSessionDefaults(input)).toMatchObject({
      permissionMode: { value: 'read-only', source: 'member' },
      approvalProfileId: { value: 'project-profile', source: 'project', teamOrGroupDerived: true },
    });
    expect(resolveManagedSessionDefaults({ ...input, projectDefaults: {} })).toMatchObject({
      approvalProfileId: { value: 'member-profile', source: 'member', teamOrGroupDerived: false },
    });
    const explicitInput = { ...input, explicitChoices: { ...mode('yolo'), approvalProfileId: null } };
    expect(resolveManagedSessionDefaults(explicitInput)).toMatchObject({
      approvalProfileId: { value: null, source: 'explicit', teamOrGroupDerived: false },
    });
  });

  // TEAM-SETUP-1116 F: project-specific intent precedes general member preferences.
  it('selects personal project then Team project per field before member defaults', () => {
    const model = { v: 1 as const, updatedAt: 1,
      ref: { agentTargetKey: key, providerConnectionId: null, modelId: 'team-project-model' } };
    const input = {
      agentTargetKey: key,
      personalProjectDefaults: mode('read-only'),
      projectDefaults: { ...mode('safe-yolo'), modelByAgentTargetKey: { [key]: model } },
      memberDefaults: mode('yolo'),
    };
    const resolved = resolveManagedSessionDefaults(input);
    expect(resolved.permissionMode).toMatchObject({ value: 'read-only', source: 'personal-project' });
    expect(resolved.model).toMatchObject({ value: model, source: 'project' });
    expect(resolveManagedSessionDefaults({ ...input, personalProjectDefaults: {} }).permissionMode)
      .toMatchObject({ value: 'safe-yolo', source: 'project' });
    expect(resolveManagedSessionDefaults({ ...input, personalProjectDefaults: {}, projectDefaults: {} }).permissionMode)
      .toMatchObject({ value: 'yolo', source: 'member' });
  });

  it('preserves explicit Automatic and locked policy above both project layers', () => {
    const model = { v: 1 as const, updatedAt: 1,
      ref: { agentTargetKey: key, providerConnectionId: null, modelId: 'project-model' } };
    const input = {
      agentTargetKey: key,
      personalProjectDefaults: { ...mode('read-only'), modelByAgentTargetKey: { [key]: model } },
      projectDefaults: mode('safe-yolo'),
      explicitChoices: { ...mode('yolo'), modelByAgentTargetKey: { [key]: null } },
    };
    expect(resolveManagedSessionDefaults(input).model).toMatchObject({ value: null, source: 'explicit' });
    expect(resolveManagedSessionDefaults(input).permissionMode).toMatchObject({ value: 'yolo', source: 'explicit' });
    expect(resolveManagedSessionDefaults({ ...input,
      policyDefaults: { values: mode('safe-yolo'), locked: true, organization: 'Policy owner' },
    }).permissionMode).toMatchObject({ value: 'safe-yolo', source: 'policy', lock: { organization: 'Policy owner' } });
  });

  it('excludes edited project layers for inheritance without changing canonical locks or explicit Automatic', () => {
    const input = { agentTargetKey: key, personalProjectDefaults: mode('read-only'),
      projectDefaults: mode('safe-yolo'), memberDefaults: mode('yolo'),
      inheritBelowProjectScope: 'personal-project' as const };
    expect(resolveManagedSessionDefaults(input).permissionMode).toMatchObject({ value: 'safe-yolo', source: 'project' });
    expect(resolveManagedSessionDefaults({ ...input, inheritBelowProjectScope: 'project' as const }).permissionMode)
      .toMatchObject({ value: 'yolo', source: 'member' });
    expect(resolveManagedSessionDefaults({ ...input, explicitChoices: { modelByAgentTargetKey: { [key]: null } } }).model)
      .toMatchObject({ value: null, source: 'explicit' });
    expect(resolveManagedSessionDefaults({ ...input, policyDefaults: { locked: true, organization: 'Acme', values: mode('read-only') } }).permissionMode)
      .toMatchObject({ value: 'read-only', source: 'policy', lock: { organization: 'Acme' } });
  });

  it('returns named inherited decisions for the exact Agent row despite another inherited project Agent', () => {
    const rowAgent = { kind: 'agent' as const, identity: { pluginId: 'example.agent', localId: 'example' } };
    const otherAgent = { kind: 'agent' as const, identity: { pluginId: 'example.agent', localId: 'other' } };
    const names = { teamName: 'Acme', projectName: 'acme/web' };
    const projectDefaults = { ...mode('safe-yolo'), defaultAgentTarget: otherAgent };
    const inherited = resolveInheritedManagedSessionDefaults({ scope: 'personal-project', names,
      agentTarget: rowAgent, personalProjectDefaults: mode('read-only'), projectDefaults });
    expect(inherited.permissionMode).toMatchObject({ value: 'safe-yolo', source: 'project', names });
    expect(inherited.permissionMode.names).toBe(names);
    expect(resolveInheritedManagedSessionDefaults({ scope: 'personal-project', names, projectDefaults }).agentTarget)
      .toMatchObject({ value: otherAgent, source: 'project', names });
    expect(resolveInheritedManagedSessionDefaults({ scope: 'project', names, projectDefaults,
      personalProjectDefaults: { defaultAgentTarget: rowAgent } }).agentTarget)
      .toMatchObject({ value: undefined, source: 'none', names });
    expect(resolveInheritedManagedSessionDefaults({ scope: 'project', names,
      machineIsolation: isolatedMachine, nativeSandboxAvailable: true }).agentSandbox)
      .toMatchObject({ value: 'off', source: 'machine', availability: { status: 'disabled' }, names });
  });

  it('defaults an isolated Machine native sandbox off without changing approval intent', () => {
    const result = resolveManagedSessionDefaults({ agentTargetKey: key, nativeSandboxAvailable: true,
      machineIsolation: isolatedMachine,
      memberDefaults: { permissionModeByAgentTargetKey: { [key]: 'default' } },
    });
    expect(result.agentSandbox).toMatchObject({ value: 'off', source: 'machine' });
    expect(result.permissionMode.value).toBe('default');
  });

  it('preserves host defaults and explicit sandbox choices, including Agents without a sandbox', () => {
    const base = { agentTargetKey: key, nativeSandboxAvailable: true };
    expect(resolveManagedSessionDefaults(base).agentSandbox.value).toBeUndefined();
    expect(resolveManagedSessionDefaults({ ...base, machineIsolation: readMachineIsolationV1({ isolationV1: { environment: 'native' } }) }).agentSandbox.value).toBeUndefined();
    expect(resolveManagedSessionDefaults({ ...base, machineIsolation: isolatedMachine, explicitAgentSandbox: 'on' }).agentSandbox)
      .toMatchObject({ value: 'on', source: 'explicit' });
    expect(resolveManagedSessionDefaults({ ...base, explicitAgentSandbox: 'off' }).agentSandbox.value).toBe('off');
    expect(resolveManagedSessionDefaults({ ...base, nativeSandboxAvailable: false, machineIsolation: isolatedMachine }).agentSandbox.value).toBeUndefined();
  });

  it('preserves a retained native profile unless the person explicitly replaces the sandbox choice', () => {
    const input = { agentTargetKey: key, nativeSandboxAvailable: true, retainedNativeProfile: true,
      machineIsolation: isolatedMachine };
    expect(resolveManagedSessionDefaults(input).agentSandbox.value).toBeUndefined();
    expect(resolveManagedSessionDefaults({ ...input, explicitAgentSandbox: 'off' }).agentSandbox)
      .toMatchObject({ value: 'off', source: 'explicit' });
    expect(resolveManagedSessionDefaults({ ...input, explicitAgentSandbox: 'on' }).agentSandbox)
      .toMatchObject({ value: 'on', source: 'explicit' });
  });

  it('reports Machine policy sandbox availability before launch without changing approval intent', () => {
    const base = { agentTargetKey: key, nativeSandboxAvailable: true,
      machineIsolation: isolatedMachine,
      memberDefaults: { permissionModeByAgentTargetKey: { [key]: 'default' as const } },
    };
    expect(resolveManagedSessionDefaults(base).agentSandbox).toMatchObject({
      value: 'off', availability: { status: 'disabled' },
    });
    const enabled = { ...base, machineIsolationPolicy: { agentNativeSandboxEnabled: true },
      sandboxTypeSupportsNativeSandbox: true };
    const capable = resolveManagedSessionDefaults(enabled);
    expect(capable.agentSandbox).toMatchObject({ value: 'on', source: 'machine', availability: { status: 'enabled' } });
    expect(capable.permissionMode.value).toBe('default');
    expect(resolveManagedSessionDefaults({ ...enabled, sandboxTypeSupportsNativeSandbox: false }).agentSandbox)
      .toMatchObject({ value: 'on', availability: { status: 'unavailable', reason: 'not_available_in_sandbox_type' } });
    expect(resolveManagedSessionDefaults({ ...enabled, explicitAgentSandbox: 'off' }).agentSandbox)
      .toMatchObject({ value: 'off', source: 'explicit', availability: { status: 'disabled' } });
    expect(resolveManagedSessionDefaults({ ...base, explicitAgentSandbox: 'on' }).agentSandbox)
      .toMatchObject({ value: 'on', source: 'explicit', availability: { status: 'unavailable', reason: 'not_available_in_sandbox_type' } });
    expect(resolveManagedSessionDefaults({ ...enabled, nativeSandboxAvailable: false }).agentSandbox)
      .toMatchObject({ value: 'on', availability: { status: 'unavailable', reason: 'not_available_in_sandbox_type' } });
    expect(resolveManagedSessionDefaults({ ...enabled, machineIsolation: null }).agentSandbox)
      .toMatchObject({ value: undefined, availability: undefined });
  });

  it('selects one precedence, preserves explicit choices and applies policy locks', () => {
    const input = {
      agentTargetKey: key,
      memberDefaults: mode('yolo'),
      teamDefaults: { team: mode('safe-yolo'), groups: { reviewers: mode('read-only') } },
      groupIds: ['reviewers'], homeDefaults: mode('yolo'),
      policyDefaults: { values: mode('yolo'), locked: false, organization: 'Example' },
    };
    expect(resolveManagedSessionDefaults(input).permissionMode).toMatchObject({ value: 'yolo', source: 'member', lock: null });
    expect(resolveManagedSessionDefaults({ ...input, explicitChoices: mode('yolo') }).permissionMode)
      .toMatchObject({ value: 'yolo', source: 'explicit' });
    expect(resolveManagedSessionDefaults({ ...input, explicitChoices: mode('read-only'), policyDefaults: { ...input.policyDefaults, locked: true } }).permissionMode)
      .toMatchObject({ value: 'yolo', source: 'policy', lock: { organization: 'Example' } });
    expect(input.teamDefaults.team).toEqual(mode('safe-yolo'));
  });

  it('lets Team fill an unset member facet while an explicit choice wins', () => {
    const input = { agentTargetKey: key, memberDefaults: {}, teamDefaults: {
      team: mode('safe-yolo'), groups: {},
    } };
    expect(resolveManagedSessionDefaults(input).permissionMode)
      .toMatchObject({ value: 'safe-yolo', source: 'team' });
    expect(resolveManagedSessionDefaults({ ...input, explicitChoices: mode('read-only') }).permissionMode)
      .toMatchObject({ value: 'read-only', source: 'explicit' });
  });

  it('preserves explicit Automatic while a locked policy can still select a model', () => {
    const model = { v: 1 as const, updatedAt: 1,
      ref: { agentTargetKey: key, providerConnectionId: null, modelId: 'managed-model' } };
    const input = { agentTargetKey: key, explicitChoices: { modelByAgentTargetKey: { [key]: null } },
      teamDefaults: { team: { modelByAgentTargetKey: { [key]: model } }, groups: {} } };
    expect(resolveManagedSessionDefaults(input).model).toMatchObject({ value: null, source: 'explicit', lock: null });
    expect(resolveManagedSessionDefaults({ ...input,
      policyDefaults: { values: { modelByAgentTargetKey: { [key]: model } }, locked: true, organization: 'Example' },
    }).model).toMatchObject({ value: model, source: 'policy', lock: { organization: 'Example' } });
  });

  it('lets a locked policy override the member default', () => {
    const result = resolveManagedSessionDefaults({ agentTargetKey: key, memberDefaults: mode('read-only'),
      policyDefaults: { values: mode('yolo'), locked: true, organization: 'Example' } });
    expect(result.permissionMode).toMatchObject({ value: 'yolo', source: 'policy', lock: { organization: 'Example' } });
  });

  it('falls through conflicting Groups per field, independently of iteration order', () => {
    const input = { agentTargetKey: key, teamDefaults: {
      team: mode('safe-yolo'), groups: { first: mode('read-only'), second: mode('yolo'), third: {} },
    } };
    for (const groupIds of [['first', 'second', 'third'], ['third', 'second', 'first']]) {
      expect(resolveManagedSessionDefaults({ ...input, groupIds }).permissionMode)
        .toMatchObject({ value: 'safe-yolo', source: 'team', groupConflict: true });
    }
    expect(resolveManagedSessionDefaults({ ...input, groupIds: ['first', 'third'] }).permissionMode)
      .toMatchObject({ value: 'read-only', source: 'group', groupConflict: false });
  });

  it('uses Team, then Home, then unlocked policy and never another Agent target', () => {
    const input = { agentTargetKey: key, groupIds: [], policyDefaults: { values: mode('yolo'), locked: false, organization: 'Example' } };
    expect(resolveManagedSessionDefaults({ ...input, homeDefaults: mode('safe-yolo') }).permissionMode)
      .toMatchObject({ value: 'safe-yolo', source: 'home' });
    expect(resolveManagedSessionDefaults(input).permissionMode).toMatchObject({ value: 'yolo', source: 'policy' });
    expect(resolveManagedSessionDefaults({ ...input, agentTargetKey: 'agent:other/agent' }).permissionMode.value).toBeUndefined();
  });

  it('exports the resolver-owned layer order and purpose projection including Home', () => {
    const projection = projectManagedSessionDefaultsLayers({
      agentTargetKey: key,
      teamDefaults: { team: {}, groups: {} },
      groupIds: [],
      homeDefaults: { connectedServicesByAgentTargetKey: { [key]: [{
        purpose: { consumer: { pluginId: 'example.agent', localId: 'agent' }, purpose: 'z-purpose' },
        service: { pluginId: 'example.service', localId: 'service' }, target: null, teamResource: null,
      }, {
        purpose: { consumer: { pluginId: 'example.agent', localId: 'agent' }, purpose: 'a-purpose' },
        service: { pluginId: 'example.service', localId: 'service' }, target: null, teamResource: null,
      }] } },
    });
    expect(projection.layers.map(layer => layer.source)).toEqual(['explicit', 'member', 'team', 'home', 'policy']);
    expect(projection.purposeKeys).toEqual([
      qualifiedPurposeKey({ consumer: { pluginId: 'example.agent', localId: 'agent' }, purpose: 'a-purpose' }),
      qualifiedPurposeKey({ consumer: { pluginId: 'example.agent', localId: 'agent' }, purpose: 'z-purpose' }),
    ]);
  });

  it('compares model identity without mistaking authoring timestamps for Group disagreement', () => {
    const model = { v: 1 as const, ref: { agentTargetKey: key, providerConnectionId: null, modelId: 'model-a' }, updatedAt: 1 };
    const result = resolveManagedSessionDefaults({ agentTargetKey: key, groupIds: ['a', 'b'], teamDefaults: {
      team: {}, groups: { a: { modelByAgentTargetKey: { [key]: model } }, b: { modelByAgentTargetKey: { [key]: { ...model, updatedAt: 2 } } } },
    } });
    expect(result.model).toMatchObject({ source: 'group', groupConflict: false, value: { ref: model.ref } });
  });

  it('keeps distinct qualified purposes independent', () => {
    const binding = { purpose: { consumer: { pluginId: 'example.agent', localId: 'agent' }, purpose: 'main' },
      service: { pluginId: 'example.service', localId: 'service' }, target: null, teamResource: null };
    const result = resolveManagedSessionDefaults({ agentTargetKey: key, groupIds: ['a'], teamDefaults: {
      team: { connectedServicesByAgentTargetKey: { [key]: [binding] } },
      groups: { a: { connectedServicesByAgentTargetKey: { [key]: [{ ...binding, purpose: { ...binding.purpose, purpose: 'review' } }] } } },
    } });
    expect(result.connectedServices.map(entry => [entry.value?.purpose.purpose, entry.source]))
      .toEqual([['main', 'team'], ['review', 'group']]);
  });

  it('treats representable V1 and V2 model carriers as the same Group choice', () => {
    const result = resolveManagedSessionDefaults({ agentTargetKey: key, groupIds: ['a', 'b'], teamDefaults: {
      team: {}, groups: {
        a: { modelByAgentTargetKey: { [key]: { v: 1, ref: { agentTargetKey: key, providerConnectionId: null, modelId: 'model-a' }, updatedAt: 1 } } },
        b: { modelByAgentTargetKey: { [key]: { v: 2, ref: { source: 'native', agentTargetKey: key, modelId: 'model-a' }, updatedAt: 2 } } },
      },
    } });
    expect(result.model).toMatchObject({ source: 'group', groupConflict: false, value: { ref: { modelId: 'model-a' } } });
  });

  it('admits only the shared typed payload and exposes malformed stored data for repair', () => {
    expect(ManagedDefaultsV1Schema.parse({ team: mode('read-only'), groups: {} }).team).toEqual(mode('read-only'));
    expect(readManagedDefaultsV1(null)).toEqual({ status: 'available', defaults: null });
    expect(readManagedDefaultsV1({ team: { permissionModeByAgentTargetKey: { [key]: 'bogus' } }, groups: {} }))
      .toEqual({ status: 'repair_required', defaults: null });
  });

  it.each(['duplicate purpose', 'personal and Team target', 'wrong service'] as const)('rejects %s at the persisted input boundary', (ambiguity) => {
    const binding = { purpose: { consumer: { pluginId: 'example.agent', localId: 'agent' }, purpose: 'main' },
      service: { pluginId: 'example.service', localId: 'service' },
      target: { kind: 'group', service: { pluginId: 'example.service', localId: 'service' }, groupId: 'group-a' },
      teamResource: null };
    const bindings = ambiguity === 'duplicate purpose' ? [binding, binding]
      : ambiguity === 'personal and Team target' ? [{ ...binding, teamResource: {
        teamId: 'team-a', selection: { source: 'team_resource', resourceId: 'resource-a', deliveryMode: 'brokered' },
      } }]
      : [{ ...binding, target: { ...binding.target, service: { ...binding.service, localId: 'other-service' } } }];
    expect(ManagedDefaultsV1Schema.safeParse({ team: { connectedServicesByAgentTargetKey: { [key]: bindings } }, groups: {} }).success).toBe(false);
  });
});
