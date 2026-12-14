import { describe, expect, it } from 'vitest';
import * as specs from './actionSpecs.js';
import { actionSpecToActionDefinitionV1, projectActionDefinitionForExternalDiscovery } from './actionCatalog.js';
import { DATABASE_ACCESS_READ_ACTION_ID_V1, DATABASE_ACCESS_SET_ACTION_ID_V1 } from './actionIdsDatabaseV1.js';
import { isApprovalRequiredByActionsSettings, resolveActionApprovalRouting } from './actionApprovalPolicy.js';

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
    for (const id of ['machines.setup.adminAccess.set', 'machines.agentIsolation.set', 'actions.policy.set', 'actions.policy.reset'] as const) {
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
