import { readRoleInlineInstructionsV1, roleInstructionsFromTextV1 } from './roleInstructionsV1.js';
import { describe, expect, it } from 'vitest';
import { readStoredRoleBodyV1, RoleArtifactV1Schema, type RoleArtifactV1 } from './roleArtifactV1.js';
import { WorkflowRoleV1Schema } from './rolesV1.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { resolveRoleDefinitionV1, resolveRoleSelectionV1, readSessionWorkspaceWritesV1 } from './resolveRoleSelectionV1.js';
import { WorkflowActionFailureV1Schema } from '../../workflows/workflowProgressV1.js';
import { createSessionOwnerMetadataV1, projectSessionOwnerCompatibilityViewV1,
  projectSessionSharedMetadataV1 } from '../../sessions/metadata/sessionMetadataEnvelopesV1.js';

const role: RoleArtifactV1 = { name: 'UI work', instructions: roleInstructionsFromTextV1('Settings instructions'), engine: { agentTargetKey: 'agent:claude', modelId: 'settings-model' }, runsAs: { kind: 'session' }, workspaceWrites: 'allow', secondOpinion: 'off', enabled: true };

describe('resolveRoleSelectionV1', () => {
  it.each(['orchestrator', 'builder'] as const)('uses current shipped instructions and Independent check for %s while honoring sparse overrides', roleId => {
    const customized = roleInstructionsFromTextV1('Before opening a pull request, run my chosen Workflow.');
    const resolve = (override?: { instructionsOverride?: typeof customized; secondOpinion?: 'off' }) =>
      resolveRoleSelectionV1({ roleId, settingsOverrides: override ? { [roleId]: { roleId, ...override } } : {} });
    const opening = roleId === 'orchestrator'
      ? 'Lead one piece of work. While hands-off, delegate instead of editing.'
      : 'Implement the brief in the workspace and verify before claiming done.';
    const shipped = resolve();
    expect(shipped).toMatchObject({ ok: true, selection: {
      roleId, name: roleId === 'orchestrator' ? 'Lead' : 'Builder', secondOpinion: 'encouraged',
    } });
    if (!shipped.ok) throw new Error('Expected the shipped role');
    const instructions = readRoleInlineInstructionsV1(shipped.selection.instructions);
    expect(instructions.startsWith(opening)).toBe(true);
    expect(instructions).not.toContain('builtin:open-a-pull-request');
    expect(resolve({ instructionsOverride: customized })).toMatchObject({ ok: true, selection: {
      instructions: customized, secondOpinion: 'encouraged',
    } });
    expect(resolve({ secondOpinion: 'off' })).toMatchObject({ ok: true, selection: {
      instructions: shipped.selection.instructions, secondOpinion: 'off',
    } });
  });

  it('keeps the instructions from a retained Role whose Profile link was retired', () => {
    const retained = { ...role, instructions: 'Settings instructions', profileId: 'earlier-profile' };
    expect(readStoredRoleBodyV1(JSON.stringify(retained))).toEqual(role);
    expect(RoleArtifactV1Schema.safeParse({ ...role, profileId: retained.profileId }).success).toBe(false);
  });

  it('resolves disabled declarations through the same layers while execution admission still refuses them', () => {
    const roleId = 'plugin:acme/disabled';
    const engine = { agentTargetKey: 'agent:example.agents/external', modelId: 'session-model' };
    const input = { roleId, pluginRoles: [{ pluginId: 'acme', localId: 'disabled', role: { ...role, enabled: false } }],
      settingsOverrides: { [roleId]: { roleId, instructionsOverride: roleInstructionsFromTextV1('Reader instructions') } },
      sessionRoles: { overrides: { [roleId]: { roleId, engine } }, sessionRoles: {}, notes: '' },
    };
    expect(resolveRoleDefinitionV1(input)).toEqual({ ok: true, selection: {
      ...role, roleId, enabled: false, instructions: roleInstructionsFromTextV1('Reader instructions'), engine, changedAt: 'session',
    } });
    expect(resolveRoleSelectionV1(input)).toEqual({ ok: false, refusal: { code: 'role_target_unavailable', roleId } });
    expect(resolveRoleDefinitionV1({ roleId: 'missing' })).toEqual({ ok: false,
      refusal: { code: 'role_target_unavailable', roleId: 'missing' } });
  });

  it('preserves declaration and plugin delegation traits and merges explicit false independently at every layer', () => {
    const declared = { ...role, canDelegateToOtherRoles: true };
    expect(RoleArtifactV1Schema.safeParse(declared).success).toBe(true);
    expect(createStoredReadSchema(RoleArtifactV1Schema).safeParse({ ...declared, future: true })).toMatchObject({
      success: true, data: declared,
    });
    expect(RoleArtifactV1Schema.safeParse({ ...declared, canDelegateToOtherRoles: 'yes' }).success).toBe(false);
    expect(resolveRoleSelectionV1({ roleId: 'plugin:acme/lead', pluginRoles: [{ pluginId: 'acme', localId: 'lead', role: declared }] }))
      .toMatchObject({ ok: true, selection: { canDelegateToOtherRoles: true } });
    const input = { roleId: 'ui', settingsRoles: { ui: declared },
      settingsOverrides: { ui: { roleId: 'ui', canDelegateToOtherRoles: false } } };
    expect(resolveRoleSelectionV1(input)).toMatchObject({ ok: true, selection: { canDelegateToOtherRoles: false } });
    const session = { ...input, sessionRoles: { overrides: { ui: { roleId: 'ui', canDelegateToOtherRoles: true } }, sessionRoles: {}, notes: '' } };
    expect(resolveRoleSelectionV1(session)).toMatchObject({ ok: true, selection: { canDelegateToOtherRoles: true } });
    const workflow = { ...session, workflowRoles: [WorkflowRoleV1Schema.parse({ roleId: 'ui', canDelegateToOtherRoles: false })] };
    expect(resolveRoleSelectionV1(workflow)).toMatchObject({ ok: true, selection: { canDelegateToOtherRoles: false } });
    expect(resolveRoleSelectionV1({ ...workflow, runOverrides: [{ roleId: 'ui', canDelegateToOtherRoles: true }] }))
      .toMatchObject({ ok: true, selection: { canDelegateToOtherRoles: true } });
  });
  it('preserves the authored Session ceiling without a Role and never relaxes it through a Role', () => {
    expect(readSessionWorkspaceWritesV1({ workspaceWrites: 'allow' })).toBeUndefined();
    expect(readSessionWorkspaceWritesV1({ workspaceWrites: 'deny' })).toBe('deny');
    const metadata = { workspaceWrites: 'deny' as const };
    const stored = createSessionOwnerMetadataV1({ metadata });
    expect(stored).toMatchObject({ ok: true, ownerMetadata: { runtime: metadata } });
    if (!stored.ok) throw new Error('Authored workspace ceiling was not retained');
    const sharedMetadata = projectSessionSharedMetadataV1({ metadata });
    expect(sharedMetadata).not.toHaveProperty('workspaceWrites');
    expect(readSessionWorkspaceWritesV1(projectSessionOwnerCompatibilityViewV1({
      sharedMetadata, ownerMetadata: stored.ownerMetadata,
    }))).toBe('deny');
    expect(readSessionWorkspaceWritesV1({ workspaceWrites: 'deny', work: { sessionRolesV1: {
      roleId: 'builder', overrides: {}, sessionRoles: {}, notes: '',
    } } })).toBe('deny');
    expect(readSessionWorkspaceWritesV1({ workspaceWrites: 'allow', work: { sessionRolesV1: {
      roleId: 'orchestrator', overrides: {}, sessionRoles: {}, notes: '',
    } } })).toBe('deny');
  });
  it('admits known selected sources but refuses unknown origins from a partial inventory', () => {
    const roleSourceInventory = { status: 'partial' as const, entries: [], diagnostics: [{ source: 'legacy-guidance' as const, reason: 'unavailable' as const }] };
    expect(resolveRoleSelectionV1({ roleId: 'builder', roleSourceInventory, defaultEngine: { agentTargetKey: 'agent:codex' } })).toMatchObject({ ok: true });
    expect(resolveRoleSelectionV1({ roleId: 'unknown', roleSourceInventory, settingsRoles: { unknown: role }, defaultEngine: { agentTargetKey: 'agent:codex' } })).toEqual({ ok: false, refusal: { code: 'role_source_incomplete', roleId: 'unknown' } });
    expect(resolveRoleSelectionV1({ roleId: 'ui', roleSourceInventory, sessionRoles: { sessionRoles: { ui: { ...role, roleId: 'ui' } }, overrides: {}, notes: '' } })).toMatchObject({ ok: true, selection: { instructions: role.instructions } });
    expect(resolveRoleSelectionV1({ roleId: 'ui', roleSourceInventory: { ...roleSourceInventory, entries: [{ roleId: 'ui', role: { ...role, enabled: false }, shared: false, viewOnly: false, migratedFromV0_2: false }] } })).toEqual({ ok: false, refusal: { code: 'role_target_unavailable', roleId: 'ui' } });
  });
  it('reads the current workspace policy through the role owner and fails closed for unavailable or malformed roles', () => {
    const metadata = (roleId: string) => ({ work: { sessionRolesV1: { roleId, overrides: {}, sessionRoles: {}, notes: '' } } });
    expect(readSessionWorkspaceWritesV1(metadata('orchestrator'))).toBe('deny');
    expect(readSessionWorkspaceWritesV1(metadata('builder'))).toBe('allow');
    expect(readSessionWorkspaceWritesV1(metadata('builder'), { settingsOverrides: { builder: { roleId: 'builder', workspaceWrites: 'deny' } } })).toBe('deny');
    expect(readSessionWorkspaceWritesV1(metadata('missing'))).toBe('deny');
    expect(readSessionWorkspaceWritesV1({ work: { sessionRolesV1: { roleId: 'builder', notes: '' } } })).toBe('deny');
    expect(readSessionWorkspaceWritesV1({ work: { roleId: 'orchestrator' } })).toBeUndefined();
  });
  it('resolves each role field independently across all four layers', () => {
    const result = resolveRoleSelectionV1({
      roleId: 'ui', settingsRoles: { ui: role },
      settingsOverrides: { ui: { roleId: 'ui', workspaceWrites: 'deny', instructionsOverride: roleInstructionsFromTextV1('Settings override') } },
      sessionRoles: { overrides: { ui: { roleId: 'ui', engine: { agentTargetKey: 'agent:codex', modelId: 'session-model' }, secondOpinion: 'encouraged' } }, sessionRoles: {}, notes: '' },
      workflowRoles: [{ roleId: 'ui', name: 'Pinned UI', instructions: roleInstructionsFromTextV1('Pinned instructions'), runsAs: { kind: 'session' } }],
      runOverrides: [{ roleId: 'ui', workspaceWrites: 'allow' }, { roleId: 'unrelated', engine: { agentTargetKey: 'agent:wrong' } }],
    });
    expect(result).toEqual({ ok: true, selection: { ...role, name: 'Pinned UI', instructions: roleInstructionsFromTextV1('Pinned instructions'), engine: { agentTargetKey: 'agent:codex', modelId: 'session-model' }, workspaceWrites: 'allow', secondOpinion: 'encouraged', roleId: 'ui', changedAt: 'run' } });
    expect(resolveRoleSelectionV1({ roleId: 'ui', settingsRoles: { ui: role }, workflowRoles: [{ roleId: 'ui', engine: { agentTargetKey: 'agent:pin' } }], runOverrides: [{ roleId: 'ui', engine: { agentTargetKey: 'agent:run' } }] })).toMatchObject({ ok: true, selection: { engine: { agentTargetKey: 'agent:run' }, instructions: role.instructions } });
  });

  // U2 retires the Role to Profile link. Workflow pins carry their instructions directly.
  it('runs a portable full Workflow Role with its own instructions', () => {
    const pinned = WorkflowRoleV1Schema.parse({ roleId: 'portable', name: 'Portable', instructions: roleInstructionsFromTextV1('Portable instructions'), runsAs: { kind: 'background_run', intent: 'plan' }, engine: { agentTargetKey: 'agent:codex' }, workspaceWrites: 'deny' });
    expect(resolveRoleSelectionV1({ roleId: 'portable', workflowRoles: [pinned] })).toEqual({ ok: true, selection: { roleId: 'portable', name: 'Portable', instructions: roleInstructionsFromTextV1('Portable instructions'), runsAs: { kind: 'background_run', intent: 'plan' }, engine: { agentTargetKey: 'agent:codex' }, workspaceWrites: 'deny', secondOpinion: 'off', enabled: true, changedAt: 'workflow' } });
  });

  it('applies local overrides to shared Artifact and read-only plugin sources', () => {
    expect(resolveRoleSelectionV1({ roleId: 'shared', settingsRoles: { shared: role }, settingsOverrides: { shared: { roleId: 'shared', instructionsOverride: roleInstructionsFromTextV1('Local') } } })).toMatchObject({ ok: true, selection: { instructions: roleInstructionsFromTextV1('Local'), changedAt: 'settings' } });
    expect(resolveRoleSelectionV1({ roleId: 'plugin:acme/reviewer', pluginRoles: [{ pluginId: 'acme', localId: 'reviewer', role }], settingsOverrides: { 'plugin:acme/reviewer': { roleId: 'plugin:acme/reviewer', instructionsOverride: roleInstructionsFromTextV1('Reader guidance'), engine: { agentTargetKey: 'agent:codex' } } } })).toMatchObject({ ok: true, selection: { name: role.name, instructions: roleInstructionsFromTextV1('Reader guidance'), engine: { agentTargetKey: 'agent:codex' }, changedAt: 'settings' } });
    expect(role.instructions).toEqual(roleInstructionsFromTextV1('Settings instructions'));
  });

  it('distinguishes unknown/disabled roles from unavailable engines', () => {
    expect(resolveRoleSelectionV1({ roleId: 'unknown' })).toEqual({ ok: false, refusal: { code: 'role_target_unavailable', roleId: 'unknown' } });
    expect(resolveRoleSelectionV1({ roleId: 'disabled', settingsRoles: { disabled: { ...role, enabled: false } } })).toEqual({ ok: false, refusal: { code: 'role_target_unavailable', roleId: 'disabled' } });
    const unavailable = resolveRoleSelectionV1({ roleId: 'ui', settingsRoles: { ui: role }, availableAgentTargetKeys: ['agent:codex'] });
    expect(unavailable).toEqual({ ok: false, refusal: { code: 'target_unavailable', reason: 'engine_unavailable', roleId: 'ui', agentTargetKey: 'agent:claude' } });
    if (unavailable.ok) throw new Error('expected unavailable engine');
    expect(WorkflowActionFailureV1Schema.safeParse({ ok: false, errorCode: 'target_unavailable',
      error: 'target_unavailable', details: unavailable.refusal }).success).toBe(true);
    expect(resolveRoleSelectionV1({ roleId: 'builder', defaultEngine: { agentTargetKey: 'agent:codex' }, availableAgentTargetKeys: ['agent:codex'] })).toMatchObject({ ok: true, selection: { engine: { agentTargetKey: 'agent:codex' } } });
    expect(resolveRoleSelectionV1({ roleId: 'builder', availableAgentTargetKeys: [] })).toEqual({ ok: false, refusal: { code: 'target_unavailable', reason: 'engine_unavailable', roleId: 'builder' } });
  });

  it('falls through unset fields without letting another role id override the selection', () => {
    expect(resolveRoleSelectionV1({
      roleId: 'ui', settingsRoles: { ui: role },
      settingsOverrides: { ui: { roleId: 'another-role', instructionsOverride: roleInstructionsFromTextV1('Wrong role') } },
      sessionRoles: { overrides: { ui: { roleId: 'ui', workspaceWrites: 'deny' } }, sessionRoles: {}, notes: '' },
      workflowRoles: [{ roleId: 'unrelated', engine: { agentTargetKey: 'agent:wrong' } }],
      runOverrides: [{ roleId: 'ui', engine: undefined }],
    })).toEqual({ ok: true, selection: { ...role, roleId: 'ui', workspaceWrites: 'deny', changedAt: 'session' } });
  });

  it('treats an inherited full snapshot as the session source and applies its local override', () => {
    expect(resolveRoleSelectionV1({
      roleId: 'ui', settingsRoles: { ui: role },
      sessionRoles: { overrides: { ui: { roleId: 'ui', instructionsOverride: roleInstructionsFromTextV1('') } }, sessionRoles: { ui: { ...role, roleId: 'ui', name: 'Inherited UI', workspaceWrites: 'deny' } }, notes: '' },
      workflowRoles: [{ roleId: 'ui', secondOpinion: 'encouraged' }],
    })).toEqual({ ok: true, selection: { ...role, roleId: 'ui', name: 'Inherited UI', instructions: roleInstructionsFromTextV1(''), workspaceWrites: 'deny', secondOpinion: 'encouraged', changedAt: 'workflow' } });
  });

  it('rejects unknown executable fields recursively', () => {
    expect(RoleArtifactV1Schema.safeParse({ ...role, projectOverrides: {} }).success).toBe(false);
    expect(RoleArtifactV1Schema.safeParse({ ...role, engine: { ...role.engine, credential: 'secret' } }).success).toBe(false);
    expect(RoleArtifactV1Schema.safeParse({ ...role, runsAs: { kind: 'session', intent: 'plan' } }).success).toBe(false);
  });
});
