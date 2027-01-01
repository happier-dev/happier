import { describe, expect, it } from 'vitest';
import * as specs from './actionSpecs.js';
import { describeApprovalRequestFields } from './actionApprovalPresentation.js';
import { actionSpecToActionDefinitionV1, projectActionDefinitionForExternalDiscovery } from './actionCatalog.js';
import { DATABASE_ACCESS_READ_ACTION_ID_V1, DATABASE_ACCESS_SET_ACTION_ID_V1 } from './actionIdsDatabaseV1.js';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from './approvalProfiles.js';
import { isApprovalRequiredByActionsSettings, resolveActionApprovalRouting } from './actionApprovalPolicy.js';
import { normalizeActionsSettingsV1 } from './actionSettings.js';
import { readSessionApprovalConsentActionIdV1 } from './sessionApprovalConsentPolicyV1.js';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '../approvals/approvalRequestV1.js';
import { createActionExecutorWithEmptyAutomationPort } from './executor/actionAutomationAdmission.testkit.js';
import type { ActionExecutorDeps } from './actionExecutor.js';

describe('declaration-owned permission-changing disclosure', () => {
  it('requires a person for permission changes even when automation waived the carrier Action', () => {
    for (const [actionId, input] of [
      ['settings.set', { anchor: 'actions.createSession.allowPermissionModeOverride', value: true }],
      ['settings.reset', { anchor: 'actions.createSession.allowPermissionModeOverride' }],
      ['actions.policy.set', { actionId: 'session.spawn_new', audience: 'agent', mode: 'allowed' }],
      ['actions.policy.reset', { actionId: 'session.spawn_new', audience: 'agent' }],
    ] as const) {
      const spec = specs.getActionSpec(actionId);
      const settings = { v: 1 as const, actions: {}, approvalWaivedSurfaces: { [actionId]: ['agent' as const] } };
      const args = { actionId, spec, input, settings, context: { surface: 'agent' as const, bypassApprovals: true } };
      expect(resolveActionApprovalRouting(args), actionId).toMatchObject({ required: true, deciderRequirement: 'person' });
      expect(resolveActionApprovalRouting({ ...args, context: { bypassApprovals: true } }), actionId)
        .toMatchObject({ required: true, deciderRequirement: 'person' });
      expect(resolveActionApprovalRouting({ ...args, approvalReplay: true }).required, actionId).toBe(false);
      expect(resolveActionApprovalRouting({ ...args, approvalOwner: 'receiver' }).required, actionId).toBe(false);
      expect(resolveActionApprovalRouting({ ...args, context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } }).required, actionId).toBe(false);
    }
    const actionId = 'settings.set';
    expect(resolveActionApprovalRouting({ actionId, spec: specs.getActionSpec(actionId),
      input: { anchor: 'appearance.themeMode', value: 'dark' }, context: { surface: 'agent' },
      settings: { v: 1, actions: {}, approvalWaivedSurfaces: { [actionId]: ['agent'] } } }).required).toBe(false);
  });
  it('asks a person to change a running Session using only its level', () => {
    const actionId = 'session.approval_profile.set';
    const input = { sessionId: 'session', serverId: 'home', expectedMetadataRevision: 1, approvalInvolvement: 'own' };
    const spec = specs.getActionSpec(actionId);
    expect(spec.inputSchema.safeParse(input).success).toBe(true);
    const review = resolveActionApprovalRouting({ actionId, spec, input, context: { surface: 'agent', authority: 'account_automation' },
      settings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } }) });
    expect(review).toMatchObject({ required: true, deciderRequirement: 'person' });
    expect(readSessionApprovalConsentActionIdV1({ ...review, actionId, actionArgs: input })).toBeNull();
  });

  it('names the level on a level-only running Session approval card', () => {
    const review = describeApprovalRequestFields({ actionId: 'session.approval_profile.set', status: 'open',
      actionArgs: { sessionId: 'session', serverId: 'home', expectedMetadataRevision: 1, approvalInvolvement: 'own' } });
    expect(review.unrepresentable).toBeNull();
    expect(review.rows).toContainEqual(expect.objectContaining({
      kind: 'value', path: 'approvalInvolvement', title: 'Approval involvement', value: 'own',
    }));
  });

  it.each([
    ['session.approval_profile.set', { sessionId: 'session', serverId: 'home', expectedMetadataRevision: 1, approvalProfileId: null }],
    ['settings.set', { anchor: 'delegation.approvalReviewerEnabled', value: true }],
    ['settings.reset', { anchor: 'delegation.approvalReviewerEnabled' }],
    ['settings.set', { anchor: 'agents.defaultPermission', value: { agentTargetKey: 'agent:happier.agent.claude/claude', value: 'yolo' } }],
    ['settings.reset', { anchor: 'agents.defaultPermission', key: 'agent:happier.agent.claude/claude' }],
    ['settings.invoke', { anchor: 'account.settingsHistory',
      input: { kind: 'account_settings_history_restore', historyVersion: 3, expectedSettingsVersion: 4 } }],
    ['session.approval_reviewer.set', { sessionId: 'session', enabled: true }],
    // The Account default may be on.
    ['session.approval_reviewer.set', { sessionId: 'session', enabled: null }],
    ['home.policy.set', { expectedRevision: 1, sessionDefaults: { approvalProfileId: 'permissive' } }],
    ['home.policy.set', { expectedRevision: 1, sessionDefaults: { approvalProfileId: null } }],
    ['teams.policy.set', { v: 1, teamId: 'team', managedDefaults: { team: { approvalProfileId: 'permissive' }, groups: {} } }],
    ['teams.policy.set', { v: 1, teamId: 'team', managedDefaults: { team: {}, groups: { group: { approvalProfileId: null } } } }],
    ['teams.policy.set', { v: 1, teamId: 'team',
      managedGroupDefaults: { teamGroupId: 'group', defaults: { approvalProfileId: 'permissive' } } }],
    ['teams.policy.set', { v: 1, teamId: 'team',
      managedSettings: { target: { kind: 'team' }, settings: { approvalInvolvement: 'own' }, expectedRevision: 0 } }],
    ['teams.policy.set', { v: 1, teamId: 'team',
      managedSettings: { target: { kind: 'group', groupId: 'group' }, settings: {}, expectedRevision: 0 } }],
    // Resetting the level by its name, and a save whose settings hold it beside another name.
    ['teams.policy.set', { v: 1, teamId: 'team',
      managedSettings: { target: { kind: 'team' }, settings: {}, settingId: 'approvalInvolvement', expectedRevision: 0 } }],
    ['teams.policy.set', { v: 1, teamId: 'team', managedSettings: { target: { kind: 'team' },
      settings: { automaticFixRounds: { maxRounds: 2 }, approvalInvolvement: 'own' }, settingId: 'automaticFixRounds', expectedRevision: 0 } }],
    // These saves replace the stored defaults, so a profile that is left out is removed.
    ['home.policy.set', { expectedRevision: 1, sessionDefaults: null }],
    ['home.policy.set', { expectedRevision: 1, sessionDefaults: { modelByAgentTargetKey: {} } }],
    ['teams.policy.set', { v: 1, teamId: 'team', managedDefaults: null }],
    ['teams.policy.set', { v: 1, teamId: 'team', managedTeamDefaults: {} }],
    ['teams.policy.set', { v: 1, teamId: 'team', managedDefaults: { team: { modelByAgentTargetKey: {} }, groups: { group: {} } } }],
    ['teams.policy.set', { v: 1, teamId: 'team', managedGroupDefaults: { teamGroupId: 'group', defaults: null } }],
    ['teams.policy.set', { v: 1, teamId: 'team', managedGroupDefaults: { teamGroupId: 'group', defaults: { modelByAgentTargetKey: {} } } }],
  ] as const)('asks a person when an agent changes approval rules through %s %j, whatever is waived (owner 2026-11-20)', (actionId, input) => {
    const spec = specs.getActionSpec(actionId);
    expect(spec.inputSchema.safeParse(input).success).toBe(true);
    const agent = { surface: 'agent', authority: 'account_automation' } as const;
    const settings = { v: 1 as const, actions: {}, approvalWaivedSurfaces: { [actionId]: ['agent' as const, 'mcp' as const] } };
    const args = { actionId, spec, input, settings };
    expect(resolveActionApprovalRouting({ ...args, context: agent })).toMatchObject({ required: true, deciderRequirement: 'person' });
    expect(resolveActionApprovalRouting({ ...args, context: { ...agent, approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } }))
      .toMatchObject({ required: true, deciderRequirement: 'person' });
    const mcp = { surface: 'mcp', authority: 'account_automation' } as const;
    expect(resolveActionApprovalRouting({ ...args, context: mcp }).required).toBe(false);
    // The waiver is for this Action only: without it, or with one for Agents, MCP asks too.
    for (const approvalWaivedSurfaces of [{}, { [actionId]: ['agent' as const] }]) {
      expect(resolveActionApprovalRouting({ ...args, settings: { v: 1, actions: {}, approvalWaivedSurfaces }, context: mcp }))
        .toMatchObject({ required: true, deciderRequirement: 'person' });
    }
    expect(resolveActionApprovalRouting({ ...args,
      context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } }).required).toBe(false);
  });

  it.each([
    // Turning the reviewer off only adds requests for the person.
    ['session.approval_reviewer.set', { sessionId: 'session', enabled: false }],
    ['home.policy.set', { expectedRevision: 1, teamsVisibleToMembers: true }],
    ['teams.policy.set', { v: 1, teamId: 'team', admissionMode: 'invite_only' }],
    ['teams.policy.set', { v: 1, teamId: 'team',
      managedSettings: { target: { kind: 'team' }, settings: { automaticFixRounds: { maxRounds: 2 } }, settingId: 'automaticFixRounds', expectedRevision: 0 } }],
    ['teams.policy.set', { v: 1, teamId: 'team',
      managedSettings: { target: { kind: 'group', groupId: 'group' }, settings: {}, settingId: 'automaticFixRounds', expectedRevision: 0 } }],
  ] as const)('keeps %s %j on the ordinary agent waiver', (actionId, input) => {
    const spec = specs.getActionSpec(actionId);
    const parsed = spec.inputSchema.safeParse(input);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    const route = (waived: boolean) => resolveActionApprovalRouting({ actionId, spec, input, context: { surface: 'agent' },
      settings: { v: 1, actions: {}, approvalWaivedSurfaces: waived ? { [actionId]: ['agent'] } : {} } }).required;
    expect([route(false), route(true)]).toEqual([true, false]);
  });

  it('holds an agent settings-history restore for a person and runs the approved one exactly once', async () => {
    const actionId = 'settings.invoke';
    const input = { anchor: 'account.settingsHistory',
      input: { kind: 'account_settings_history_restore', historyVersion: 3, expectedSettingsVersion: 4 } };
    // The settings owner, the approval store and result delivery are the external boundaries.
    const restores: unknown[] = [];
    let stored: ApprovalRequestV2 | null = null;
    const executor = createActionExecutorWithEmptyAutomationPort({
      settingsDeclarationAction: async (request: { input: unknown }) => { restores.push(request.input); return { anchor: 'account.settingsHistory', status: 'completed' }; },
      approvalsCreate: async ({ request }: { request: unknown }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'request' }; },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request }: { request: unknown }) => { stored = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
      isApprovalExecutionOriginCurrent: async () => true,
      sessionSendMessage: async ({ localId }: { localId: string }) => ({ status: 'accepted', localId }),
    } as unknown as ActionExecutorDeps);
    const home = { serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'owner' };
    const agent = { ...home, surface: 'agent', authority: 'account_automation', defaultSessionId: 'session',
      actionCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
      actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
        [actionId]: ['agent'], 'session.approval_profile.set': ['agent'], 'approval.request.decide': ['agent'] } }) } as const;
    const decide = { artifactId: 'request', decision: 'approve' };
    expect(await executor.execute(actionId, input, agent as never))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'request' } });
    expect(stored).toMatchObject({ status: 'open', deciderRequirement: 'person' });
    expect(await executor.execute('approval.request.decide', decide, agent as never)).toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(restores).toEqual([]);
    const person = { ...home, surface: 'ui', authority: 'present_user' } as const;
    const decided = await executor.execute('approval.request.decide', decide, person);
    expect(restores, JSON.stringify(decided)).toEqual([input]);
    expect(stored).toMatchObject({ status: 'executed' });
    await executor.execute('approval.request.decide', decide, person);
    expect(restores).toHaveLength(1);
  });

  it('keeps other settings operations on the ordinary agent waiver', () => {
    const actionId = 'settings.invoke';
    const spec = specs.getActionSpec(actionId);
    const route = (input?: unknown) => resolveActionApprovalRouting({ actionId, spec, input, context: { surface: 'agent' },
      settings: { v: 1, actions: {}, approvalWaivedSurfaces: { [actionId]: ['agent'] } } }).required;
    expect(route({ anchor: 'account.settingsHistory', input: { kind: 'account_settings_history_purge', versions: [1] } })).toBe(false);
    // The Settings row asks about the Action without an input; one operation must not lock the whole row.
    expect(route()).toBe(false);
  });

  it('requires a person when an agent requests a database access change while the mounted editor saves directly', () => {
    const actionId = 'action.invoke';
    const spec = specs.getActionSpec(actionId);
    const target = { kind: 'connection', ownerAccountId: 'owner', connectionId: 'selected' };
    const args = { actionId, spec, profileActionId: DATABASE_ACCESS_SET_ACTION_ID_V1,
      input: { target, agentAccess: 'readWriteNoApproval' }, defaultSafety: 'danger', defaultConfirmation: true,
      settings: { v: 1, actions: {}, approvalWaivedSurfaces: { [DATABASE_ACCESS_SET_ACTION_ID_V1]: ['agent'] } },
    } as const;
    const mounted = resolveActionApprovalRouting({ ...args, reviewAdmitted: true,
      context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } });
    expect(mounted.required).toBe(false);
    expect(mounted.uiConfirmationRequired).toBeUndefined();
    const agent = { surface: 'agent', authority: 'account_automation' } as const;
    expect(resolveActionApprovalRouting({ ...args, profileActionId: DATABASE_ACCESS_READ_ACTION_ID_V1,
      input: { target }, defaultSafety: 'safe', defaultConfirmation: false, context: agent }).required).toBe(false);
    expect(resolveActionApprovalRouting({ ...args, context: agent }))
      .toMatchObject({ required: true, deciderRequirement: 'person' });
  });

  it('discloses the permission-changing policy of the contributed access editor', () => {
    const carrier = actionSpecToActionDefinitionV1(specs.getActionSpec('action.invoke'));
    const write = projectActionDefinitionForExternalDiscovery({ ...carrier, id: DATABASE_ACCESS_SET_ACTION_ID_V1 });
    const read = projectActionDefinitionForExternalDiscovery({ ...carrier, id: DATABASE_ACCESS_READ_ACTION_ID_V1 });
    expect(write.permissionChanging).toBe(true);
    expect(read.permissionChanging).toBeUndefined();
  });

  it('asks a person for external MCP permission changes until the person waives MCP for that Action', () => {
    // Owner 2026-10-12 and 2026-10-29: MCP shares the Agent default; the Account's MCP row on the Action can waive it.
    for (const [actionId, input] of [
      ['settings.set', { anchor: 'actions.createSession.allowPermissionModeOverride', value: true }],
      ['actions.policy.set', { actionId: 'session.spawn_new', audience: 'agent', mode: 'allowed' }],
    ] as const) {
      const spec = specs.getActionSpec(actionId);
      const context = { surface: 'mcp', authority: 'account_automation' } as const;
      expect(spec.inputSchema.safeParse(input).success, actionId).toBe(true);
      expect(specs.resolveActionPermissionChangingV1(spec, input), actionId).toBe(true);
      expect(resolveActionApprovalRouting({ actionId, spec, input, context }), actionId)
        .toMatchObject({ required: true, deciderRequirement: 'person' });
      expect(resolveActionApprovalRouting({ actionId, spec, input, context, settings: { v: 1, actions: {} } }), actionId)
        .toMatchObject({ required: true, deciderRequirement: 'person' });
      const waived = { v: 1 as const, actions: {}, approvalWaivedSurfaces: { [actionId]: ['mcp' as const] } };
      const routing = resolveActionApprovalRouting({ actionId, spec, input, context, settings: waived });
      expect(routing.required, actionId).toBe(false);
      expect(routing.deciderRequirement, actionId).toBeUndefined();
      // The same waiver for MCP or Agent never answers an Agent request.
      const both = { v: 1 as const, actions: {}, approvalWaivedSurfaces: { [actionId]: ['mcp' as const, 'agent' as const] } };
      expect(resolveActionApprovalRouting({ actionId, spec, input, settings: both,
        context: { surface: 'agent', authority: 'account_automation' } }), actionId)
        .toMatchObject({ required: true, deciderRequirement: 'person' });
    }
  });
  it.each(['ui', 'cli', 'voice', 'plugin', 'api', 'rpc'] as const)(
    'keeps permission changes on %s under its existing configurable approval policy', surface => {
      const actionId = 'settings.set';
      const spec = specs.getActionSpec(actionId);
      const input = { anchor: 'actions.createSession.allowPermissionModeOverride', value: true };
      const context = { surface, authority: 'account_automation' } as const;
      const settings = { v: 1 as const, actions: {}, approvalWaivedSurfaces: { [actionId]: [surface] } };
      expect(resolveActionApprovalRouting({ actionId, spec, input, settings, context }))
        .toMatchObject({ required: false });
      expect(resolveActionApprovalRouting({ actionId, spec, input, context: { ...context, bypassApprovals: true } }))
        .toMatchObject({ required: false });
    },
  );
  it('admits a direct protection downgrade without classifying it as a permission mutation', () => {
    const spec = specs.getActionSpec('deployments.environments.update');
    const input = { serverId: 'home', environmentId: 'production', expectedRevision: 1,
      contentArtifactId: 'environment-content', contentHeaderVersion: 1, contentBodyVersion: 1,
      patch: { protection: 'nonProduction' } };
    // P40-Ad's static hint consumes the admitted protection edit; P44 alone
    // owns execution-Machine eligibility and exact-head approval at setup/dispatch.
    expect(spec.inputSchema.safeParse(input).success, 'the canonical closed update must admit the protection edit').toBe(true);
    expect(specs.resolveActionPermissionChangingV1(spec, input)).toBe(false);
    expect(resolveActionApprovalRouting({ actionId: spec.id, spec, input,
      context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } }).required).toBe(false);
  });
  it('projects administrator, isolation and approval mutations but not reads or ordinary preferences', () => {
    for (const id of ['machines.setup.adminAccess.set', 'machines.agentIsolation.set', 'actions.policy.set', 'actions.policy.reset', 'session.approval_profile.set'] as const) {
      const definition = actionSpecToActionDefinitionV1(specs.getActionSpec(id));
      expect(definition).toMatchObject({ permissionChanging: true });
      expect(projectActionDefinitionForExternalDiscovery(definition)).toMatchObject({ permissionChanging: true });
    }
    for (const id of ['machines.setup.adminAccess.inspect', 'machines.agentIsolation.preview', 'actions.policy.get', 'settings.get'] as const) {
      expect(actionSpecToActionDefinitionV1(specs.getActionSpec(id))).not.toMatchObject({ permissionChanging: true });
    }
  });

  it('derives mixed Settings from the admitted declaration, never a caller flag or sensitive label', () => {
    const resolve = specs.resolveActionPermissionChangingV1;
    const mixed = specs.getActionSpec('settings.set');
    expect(resolve(mixed)).toBe(true);
    expect(resolve(mixed, { anchor: 'actions.createSession.allowPermissionModeOverride', value: true })).toBe(true);
    const ordinary = { anchor: 'appearance.themeMode', value: 'dark' };
    expect(resolve(mixed, { ...ordinary, permissionChanging: true })).toBe(false);
    expect(actionSpecToActionDefinitionV1(mixed)).toMatchObject({ permissionChanging: true });
    const narrowed = actionSpecToActionDefinitionV1(mixed, { admittedInput: ordinary });
    expect(narrowed).not.toHaveProperty('permissionChanging');
    expect(projectActionDefinitionForExternalDiscovery(narrowed)).not.toHaveProperty('permissionChangingForInput');
    expect(resolve(specs.getActionSpec('settings.get'), { anchor: 'actions.createSession.allowPermissionModeOverride' })).toBe(false);
    expect(resolve({ ...mixed, permissionChanging: true, permissionChangingForInput: () => false }, {})).toBe(true);
    expect(isApprovalRequiredByActionsSettings('actions.policy.set', { v: 1, actions: {},
      approvalWaivedSurfaces: { 'actions.policy.set': ['agent'] } }, { surface: 'agent' })).toBe(false);
  });
});
