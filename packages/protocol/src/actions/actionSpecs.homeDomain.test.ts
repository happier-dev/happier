import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  HOME_DOMAIN_ACTION_IDS_V1,
  HomeDomainActionIdV1Schema,
  bindHomeDomainActionHttpRequestV1,
  homeDomainActionInputSchemaV1,
  homeDomainActionOutputSchemaV1,
  homeDomainActionTransportV1,
  readHomeDomainActionErrorV1,
  type HomeDomainActionErrorCodeV1,
} from './homeDomainActionFamily.js';
import { TEAM_POLICY_SET_ACTION_ID_V1 } from '../teams/actionIdsV1.js';
import {
  DEPLOYMENT_ENVIRONMENT_ANALYTICS_ACTION_IDS_V1,
  DEPLOYMENT_ENVIRONMENT_ANALYTICS_EXPORT_ACTION_ID_V1,
  DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1,
} from '../deployments/deploymentActionIdsV1.js';
import { HOSTED_ANALYTICS_QUERY_PATH_V1 } from '../deployments/hostedAnalyticsQueryV1.js';
import {
  HOSTED_DATA_VIEW_INVALIDATE_ACTION_ID_V1,
  HOSTED_DATA_VIEW_PREPARE_DELIVERY_ACTION_ID_V1,
} from '../dataViews/hostedDataViewActionIdsV1.js';
import { describeApprovalActionFields } from './actionApprovalPresentation.js';
import { serializeActionSpec } from './actionCatalog.js';
import { isActionDiscoverableOnToolSurface } from './actionToolExposure.js';
import { getActionSpec, listActionSpecMcpToolBindings, listActionSpecs, PublicActionIdSchema } from './actionSpecs.js';
import { PluginInvocableActionIdSchema } from './pluginActionSurface.js';
import { SESSION_RETENTION_COPY_DELETE_ACTION_ID_V1, AUTOMATION_PREFERRED_SLOT_ACTION_ID_V1, SUPPORTER_ASK_CLOSE_ACTION_ID_V1 } from './actionIds.js';
import { PLUGIN_WEBHOOK_PRIVATE_CREDENTIAL_WRITE_ACTION_ID_V1 } from '../plugins/webhooks/endpointActionIdsV1.js';
import { REVIEW_HUMAN_ACTION_IDS_V1 } from './actionIdsReviewHumanV1.js';
import { resolveActionApprovalRouting } from './actionApprovalPolicy.js';
import { resolveCredentialActionAdmissionV1 } from './decisionAuthority.js';
import { createActionExecutor } from './actionExecutor.js';
import { resolveActionSurfaceAvailability } from './actionSurfaceAvailability.js';
import { normalizeActionsSettingsV1, setActionApprovalOverride } from './actionSettings.js';
import { HOME_GOVERNANCE_ACTION_SPECS } from './specs/home.js';
import { TEAM_ACTION_SPECS } from './specs/teams.js';
import { deriveActionInputHints } from './schemaInputHints.js';
import { zodSchemaToJsonSchemaObject } from './actionInputJsonSchema.js';
import { buildApprovalPreviewSummary } from './executor/approvalPreparation.js';
import { ALWAYS_ON_ADD_ON_SET_ACTION_ID_V1, ALWAYS_ON_SERVER_ENROLLMENT_SET_ACTION_ID_V1, HOME_MONITOR_PLACEMENT_SET_ACTION_ID_V1,
  ACCOUNT_MACHINE_DRIVE_REACH_GET_ACTION_ID_V1, ACCOUNT_MACHINE_DRIVE_REACH_SET_ACTION_ID_V1,
  CUSTOMER_REFERRAL_CLAIM_ACTION_ID, CUSTOMER_REFERRAL_LINK_ACTION_ID,
  MACHINE_DRIVE_REACH_GET_ACTION_ID_V1, MACHINE_DRIVE_REACH_SET_ACTION_ID_V1,
  MACHINE_MAINTENANCE_GET_ACTION_ID_V1, MACHINE_MAINTENANCE_SET_ACTION_ID_V1 } from './actionIds.js';

describe('Home runtime Action parity', () => {
  it('offers the scoped Plans, Billing and Economics reads to External MCP without offering their writes', () => {
    const externalTools = new Map(listActionSpecMcpToolBindings());
    for (const id of [
      'home.plans.editor.read', 'home.plans.editor.preview',
      'home.billing.people.list', 'home.billing.people.get', 'home.billing.queue.list',
      'home.economics.period.read', 'home.economics.rates.read',
    ] as const) {
      const spec = getActionSpec(id);
      expect.soft(isActionDiscoverableOnToolSurface(spec, 'mcp'), id).toBe(true);
      expect.soft(externalTools.get(id.replaceAll('.', '_')), id).toBe(id);
      expect(PublicActionIdSchema.safeParse(id).success).toBe(true);
      expect(spec).toMatchObject({ requiredAuthority: 'account_automation', sideEffectClass: 'read' });
    }
    for (const id of ['home.plans.editor.apply', 'home.billing.plan.cancel', 'home.billing.reset.grant', 'home.economics.rates.apply'] as const) {
      expect(isActionDiscoverableOnToolSurface(getActionSpec(id), 'mcp'), id).toBe(false);
    }
  });

  it('separates Hosted Analytics export and single-actor erasure from the query Action', () => {
    const address = { serverId: 'home', environmentId: 'environment' };
    const exporter = HomeDomainActionIdV1Schema.parse('deployments.environments.analytics.export');
    const eraser = HomeDomainActionIdV1Schema.parse('deployments.environments.analytics.deleteActor');
    const exportInput = { operation: 'export', input: { ...address, since: 0, until: 100, limit: 25, format: 'ndjson' } };
    const eraseInput = { operation: 'deleteActor', input: { ...address, actorId: 'test-actor' } };

    expect(bindHomeDomainActionHttpRequestV1(exporter, exportInput)).toEqual({
      method: 'POST', path: HOSTED_ANALYTICS_QUERY_PATH_V1, body: exportInput,
    });
    expect(bindHomeDomainActionHttpRequestV1(eraser, eraseInput)).toEqual({
      method: 'POST', path: HOSTED_ANALYTICS_QUERY_PATH_V1, body: eraseInput,
    });
    expect(homeDomainActionInputSchemaV1(exporter).safeParse(eraseInput).success).toBe(false);
    expect(homeDomainActionInputSchemaV1(eraser).safeParse({ ...eraseInput, input: address }).success).toBe(false);
    expect(homeDomainActionInputSchemaV1(DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1)
      .safeParse(eraseInput).success).toBe(false);
    expect(homeDomainActionOutputSchemaV1(eraser).safeParse({ ok: true, result: { deleted: 2 } }).success).toBe(true);
    expect(resolveActionApprovalRouting({ actionId: eraser, spec: getActionSpec(eraser),
      context: { surface: 'agent', authority: 'account_automation' } }).required).toBe(true);
  });

  it('only dispatches Hosted Analytics erasure after the person confirms the exact actor and Environment', async () => {
    const actionId = HomeDomainActionIdV1Schema.parse('deployments.environments.analytics.deleteActor');
    const input = { operation: 'deleteActor', input: { serverId: 'home', environmentId: 'prod', actorId: 'actor-to-erase' } };
    const context = { surface: 'ui', authority: 'present_user' } as const;
    let accepted = false;
    const reviews: unknown[] = [];
    const effects: unknown[] = [];
    const executor = createActionExecutor({
      presentUserActionConfirmation: async review => { reviews.push(review.input); return accepted; },
      homeDomainAction: async request => {
        effects.push(bindHomeDomainActionHttpRequestV1(request.actionId, request.input));
        return { ok: true, result: { deleted: 2 } };
      },
    });
    expect(await executor.execute(actionId, input, context)).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
    expect(reviews).toEqual([input]);
    expect(effects).toEqual([]);

    accepted = true;
    expect(await executor.execute(actionId, input, context)).toEqual({ ok: true, result: { ok: true, result: { deleted: 2 } } });
    expect(effects).toEqual([{ method: 'POST', path: HOSTED_ANALYTICS_QUERY_PATH_V1, body: input }]);
  });

  it('projects Hosted Analytics through the selected Home and preserves typed refusals', () => {
    const id = DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1;
    expect(HOME_DOMAIN_ACTION_IDS_V1).toContain(id);
    expect(homeDomainActionTransportV1(id)).toMatchObject({ method: 'POST', path: HOSTED_ANALYTICS_QUERY_PATH_V1 });
    expect(getActionSpec(id).surfaces).toMatchObject({ ui: true, cli: true, plugin: true });
    expect(readHomeDomainActionErrorV1({ ok: false, code: 'plan_config_unavailable' })).toMatchObject({ code: 'plan_config_unavailable' });
  });

  it('exposes the owner Economics period read to agents through the existing Home route', () => {
    const spec = getActionSpec('home.economics.period.read');
    expect(spec).toMatchObject({
      requiredAuthority: 'account_automation',
      executionPlacement: 'account',
      safety: 'safe',
      sideEffectClass: 'read',
      approval: { result: 'required' },
      serverTransport: { method: 'POST', path: '/v1/home/economics/period' },
    });
    expect(isActionDiscoverableOnToolSurface(spec, 'agent')).toBe(true);
    expect(spec.inputSchema.safeParse({ fromDay: '2026-02-01', toDay: '2026-03-01' }).success).toBe(true);
  });
  it('lets Agents request the same Always-On mutations as the app and holds paid changes for approval', () => {
    for (const id of [HOME_MONITOR_PLACEMENT_SET_ACTION_ID_V1, ALWAYS_ON_ADD_ON_SET_ACTION_ID_V1, ALWAYS_ON_SERVER_ENROLLMENT_SET_ACTION_ID_V1] as const) {
      const spec = getActionSpec(id);
      expect(spec.surfaces.ui).toBe(true);
      expect(isActionDiscoverableOnToolSurface(spec, 'agent')).toBe(true);
      expect(resolveActionApprovalRouting({ actionId: id, spec,
        context: { surface: 'agent', authority: 'account_automation' } }).required).toBe(true);
    }
  });
  it('exposes machines.maintenance.get and machines.maintenance.set across UI, CLI, and Agent surfaces with approval on set', () => {
    const getSpec = getActionSpec(MACHINE_MAINTENANCE_GET_ACTION_ID_V1);
    const setSpec = getActionSpec(MACHINE_MAINTENANCE_SET_ACTION_ID_V1);
    expect(getSpec.surfaces).toMatchObject({ ui: true, cli: true, agent: true, mcp: true });
    expect(setSpec.surfaces).toMatchObject({ ui: true, cli: true, agent: true });
    expect(getSpec.bindings?.mcpToolName).toBe('machines_maintenance_get');
    expect(listActionSpecMcpToolBindings()).toContainEqual(['machines_maintenance_get', MACHINE_MAINTENANCE_GET_ACTION_ID_V1]);
    expect(getSpec.cli?.commands[0]?.path).toEqual(['machines', 'maintenance', 'get']);
    expect(setSpec.cli?.commands[0]?.path).toEqual(['machines', 'maintenance', 'set']);
    expect(homeDomainActionTransportV1(MACHINE_MAINTENANCE_GET_ACTION_ID_V1)).toEqual({
      method: 'POST', path: '/v1/machines/maintenance/get',
    });
    expect(homeDomainActionTransportV1(MACHINE_MAINTENANCE_SET_ACTION_ID_V1)).toEqual({
      method: 'POST', path: '/v1/machines/maintenance/set',
    });
    expect(resolveActionApprovalRouting({
      actionId: MACHINE_MAINTENANCE_SET_ACTION_ID_V1,
      spec: setSpec,
      context: { surface: 'agent', authority: 'account_automation' },
    }).required).toBe(true);
    expect(readHomeDomainActionErrorV1({ ok: false, error: 'machine_access_denied' })).toEqual({
      code: 'machine_access_denied',
      details: { ok: false, error: 'machine_access_denied' },
    });
  });

  it('lets an Agent request raw Hosted Analytics export with the egress review default', () => {
    const actionId = DEPLOYMENT_ENVIRONMENT_ANALYTICS_EXPORT_ACTION_ID_V1;
    const spec = getActionSpec(actionId);
    expect(isActionDiscoverableOnToolSurface(spec, 'agent')).toBe(true);
    expect(resolveActionApprovalRouting({ actionId, spec,
      context: { surface: 'agent', authority: 'account_automation' } }).required).toBe(true);
    for (const surface of ['ui', 'cli', 'api'] as const) {
      expect(resolveActionApprovalRouting({ actionId, spec,
        context: { surface, authority: 'present_user' } }).required).toBe(false);
    }
  });

  it('exposes Machine Drive Reach get/set Actions across UI, CLI, SDK, Agent, and MCP with approval on set', () => {
    const machineGet = getActionSpec(MACHINE_DRIVE_REACH_GET_ACTION_ID_V1);
    const machineSet = getActionSpec(MACHINE_DRIVE_REACH_SET_ACTION_ID_V1);
    const accountGet = getActionSpec(ACCOUNT_MACHINE_DRIVE_REACH_GET_ACTION_ID_V1);
    const accountSet = getActionSpec(ACCOUNT_MACHINE_DRIVE_REACH_SET_ACTION_ID_V1);

    const expectedMcpTools = new Map<string, string>([
      [MACHINE_DRIVE_REACH_GET_ACTION_ID_V1, 'machines_drive_reach_get'],
      [MACHINE_DRIVE_REACH_SET_ACTION_ID_V1, 'machines_drive_reach_set'],
      [ACCOUNT_MACHINE_DRIVE_REACH_GET_ACTION_ID_V1, 'account_machine_drive_reach_get'],
      [ACCOUNT_MACHINE_DRIVE_REACH_SET_ACTION_ID_V1, 'account_machine_drive_reach_set'],
    ]);
    const mcpBindings = listActionSpecMcpToolBindings();
    for (const spec of [machineGet, machineSet, accountGet, accountSet]) {
      const expectedToolName = expectedMcpTools.get(spec.id);
      expect(spec.surfaces, spec.id).toMatchObject({ ui: true, cli: true, agent: true, mcp: true, api: true });
      expect(spec.bindings?.mcpToolName, spec.id).toBe(expectedToolName);
      expect(mcpBindings, spec.id).toContainEqual([expectedToolName, spec.id]);
      expect(PublicActionIdSchema.safeParse(spec.id).success, spec.id).toBe(true);
      expect(isActionDiscoverableOnToolSurface(spec, 'agent'), spec.id).toBe(true);
      expect(isActionDiscoverableOnToolSurface(spec, 'mcp'), spec.id).toBe(true);
    }

    expect(machineGet.cli?.commands[0]?.path).toEqual(['machines', 'drive-reach', 'get']);
    expect(machineSet.cli?.commands[0]?.path).toEqual(['machines', 'drive-reach', 'set']);
    expect(accountGet.cli?.commands[0]?.path).toEqual(['account', 'machine-drive-reach', 'get']);
    expect(accountSet.cli?.commands[0]?.path).toEqual(['account', 'machine-drive-reach', 'set']);

    expect(bindHomeDomainActionHttpRequestV1(MACHINE_DRIVE_REACH_GET_ACTION_ID_V1, { machineId: 'box/1' })).toEqual({
      method: 'GET',
      path: '/v1/machines/box%2F1/drive-reach',
      body: undefined,
    });
    expect(bindHomeDomainActionHttpRequestV1(MACHINE_DRIVE_REACH_SET_ACTION_ID_V1, {
      machineId: 'box/1',
      rule: { kind: 'own_machine' },
    })).toEqual({
      method: 'PUT',
      path: '/v1/machines/box%2F1/drive-reach',
      body: { rule: { kind: 'own_machine' } },
    });
    expect(bindHomeDomainActionHttpRequestV1(ACCOUNT_MACHINE_DRIVE_REACH_GET_ACTION_ID_V1, {})).toEqual({
      method: 'GET',
      path: '/v1/account/machine-drive-reach',
      body: undefined,
    });
    expect(bindHomeDomainActionHttpRequestV1(ACCOUNT_MACHINE_DRIVE_REACH_SET_ACTION_ID_V1, {
      rule: { kind: 'machines', machineIds: ['vps-1'] },
    })).toEqual({
      method: 'PUT',
      path: '/v1/account/machine-drive-reach',
      body: { rule: { kind: 'machines', machineIds: ['vps-1'] } },
    });

    for (const spec of [machineSet, accountSet]) {
      expect(resolveActionApprovalRouting({
        actionId: spec.id,
        spec,
        context: { surface: 'agent', authority: 'account_automation' },
      }).required, spec.id).toBe(true);
      expect(resolveActionApprovalRouting({
        actionId: spec.id,
        spec,
        context: { surface: 'mcp', authority: 'account_automation' },
      }).required, spec.id).toBe(true);
    }

    expect(readHomeDomainActionErrorV1({ error: 'not_found' })).toEqual({
      code: 'not_found',
      details: { error: 'not_found' },
    });
    expect(readHomeDomainActionErrorV1({ error: 'present_user_required' })).toEqual({
      code: 'present_user_required',
      details: { error: 'present_user_required' },
    });
  });
  it('preserves the Community Index listing refusal through the Home Action boundary', () => {
    expect(readHomeDomainActionErrorV1({ status: 'not_found' })).toEqual({
      code: 'not_found', details: { status: 'not_found' },
    });
    expect(readHomeDomainActionErrorV1({ status: 'restricted', reason: 'listing_withdrawn' })).toEqual({
      code: 'restricted', details: { status: 'restricted', reason: 'listing_withdrawn' },
    });
    expect(readHomeDomainActionErrorV1({ status: 'restricted' })).toBeNull();
  });
  it('discovers Team resource reads and policy changes on MCP with the owning approval policy', () => {
    for (const id of ['projects.sessionDefaults.get', 'teams.sharedResources.summary', 'teams.policy.set'] as const) {
      const spec = getActionSpec(id);
      expect.soft(isActionDiscoverableOnToolSurface(spec, 'mcp'), id).toBe(true);
      expect.soft(serializeActionSpec(spec).surfaces.mcp, id).toBe(true);
      expect(resolveActionApprovalRouting({ actionId: id, spec,
        context: { surface: 'mcp', authority: 'account_automation' } }).required, id).toBe(id === 'teams.policy.set');
    }
    expect(getActionSpec('teams.policy.set')).toMatchObject({
      safety: 'danger', requiredAuthority: 'account_automation', approval: { result: 'required', flow: 'deferred' },
    });
  });
  it.each([
    {
      change: { managedDefaults: { team: { approvalProfileId: 'team-profile' }, groups: {} } },
      path: 'managedDefaults',
      reviewedValue: { team: { approvalProfileId: 'team-profile' }, groups: {} },
    },
    {
      change: { managedTeamDefaults: { approvalProfileId: 'team-profile' } },
      path: 'managedTeamDefaults',
      reviewedValue: { approvalProfileId: 'team-profile' },
    },
    {
      change: { managedGroupDefaults: { teamGroupId: 'group-a', defaults: { approvalProfileId: 'group-profile' } } },
      path: 'managedGroupDefaults',
      reviewedValue: { teamGroupId: 'group-a', defaults: { approvalProfileId: 'group-profile' } },
    },
    {
      change: { managedGroupDefaults: { teamGroupId: 'group-a', defaults: null } },
      path: 'managedGroupDefaults',
      reviewedValue: { teamGroupId: 'group-a', defaults: null },
    },
    {
      change: {
        previousAuthenticationPolicy: null,
        authenticationPolicy: { v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'github' }] },
      },
      path: 'authenticationPolicy.accepted',
      reviewedValue: [{ kind: 'home_method', methodId: 'github' }],
    },
  ])('shows the submitted default change or sign-in change in the Team policy approval for $path', ({ change, path, reviewedValue }) => {
    const actionArgs = { v: 1, teamId: 'team-a', ...change };
    expect(getActionSpec(TEAM_POLICY_SET_ACTION_ID_V1).inputSchema.safeParse(actionArgs).success).toBe(true);
    const presentation = describeApprovalActionFields({ actionId: TEAM_POLICY_SET_ACTION_ID_V1, actionArgs });
    expect(presentation.unrepresentable).toBeNull();
    expect(presentation.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'value', path, value: JSON.stringify(reviewedValue) }),
    ]));
  });

  it.each([
    {
      change: {
        previousAuthenticationPolicy: { v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'github' }] },
        authenticationPolicy: null,
      },
      summary: /^Use the Home’s sign-in policy \(may allow more sign-in methods\)\.$/,
    },
    {
      change: { previousAuthenticationPolicy: null, authenticationPolicy: null },
      summary: /^Use the Home’s sign-in policy\.$/,
    },
    {
      change: { managedDefaults: null },
      summary: /clear Team member defaults/i,
    },
    {
      change: { managedGroupDefaults: { teamGroupId: 'group-a', defaults: null } },
      summary: /clear Group member defaults/i,
    },
  ])('states the effect of an explicit Team policy clear before approval ($summary)', ({ change, summary }) => {
    const spec = getActionSpec(TEAM_POLICY_SET_ACTION_ID_V1);
    const actionArgs = spec.inputSchema.parse({ v: 1, teamId: 'team-a', ...change });
    expect(buildApprovalPreviewSummary(spec, actionArgs)).toMatch(summary);
  });

  const placementOnly = { placement: { kind: 'preset', homeId: 'home-a', presetId: '67cffe92-bd4e-4b28-8512-706b1cc4ab77' } };
  it.each([
    ['home.policy.set', 'sessionDefaults', { expectedRevision: 1, sessionDefaults: placementOnly }, ['notSetForHome']],
    ['home.policy.set', 'sessionDefaults', { expectedRevision: 1, sessionDefaults: {} }, ['notSetForHome']],
    ['home.policy.set', 'sessionDefaults', { expectedRevision: 1, sessionDefaults: null }, ['notSetForHome']],
    ['home.policy.set', 'sessionDefaults', { expectedRevision: 1, sessionDefaults: { approvalProfileId: null } }, ['eachAccountSettings']],
    ['teams.policy.set', 'managedDefaults', { managedDefaults: { team: placementOnly, groups: {} } }, ['notSetForTeam', 'unlistedGroups']],
    ['teams.policy.set', 'managedDefaults', { managedDefaults: { team: {}, groups: { 'group-a': {} } } }, ['notSetForTeam', 'unlistedGroups', 'notSetForGroup']],
    // The request names its Groups first: the Team's own line still leads.
    ['teams.policy.set', 'managedDefaults', { managedDefaults: { groups: { 'group-a': placementOnly, 'group-b': {} }, team: {} } },
      ['notSetForTeam', 'unlistedGroups', 'notSetForGroup', 'notSetForGroup']],
    ['teams.policy.set', 'managedDefaults', { managedDefaults: null }, ['notSetForTeam', 'unlistedGroups']],
    ['teams.policy.set', 'managedTeamDefaults', { managedTeamDefaults: placementOnly }, ['notSetForTeam']],
    ['teams.policy.set', 'managedGroupDefaults', { managedGroupDefaults: { teamGroupId: 'group-a', defaults: placementOnly } }, ['notSetForGroup']],
    ['teams.policy.set', 'managedGroupDefaults', { managedGroupDefaults: { teamGroupId: 'group-a', defaults: null } }, ['notSetForGroup']],
  ] as const)('reads the approval profiles %s drops from %s (%j) without changing the request', (actionId, path, change, unset) => {
    // These saves replace the stored defaults (SEC-REVIEW-UISYS-J12-APPROVAL-CARD-1222): what they leave out goes.
    const actionArgs = actionId === 'home.policy.set' ? change : { v: 1, teamId: 'team-a', ...change };
    expect(getActionSpec(actionId).inputSchema.safeParse(actionArgs).success).toBe(true);
    const before = structuredClone(actionArgs);
    const row = describeApprovalActionFields({ actionId, actionArgs }).rows.find(row => row.path === path);
    expect(row).not.toHaveProperty('technical');
    expect(row?.kind === 'value' ? row.entries?.flatMap(entry => entry.reference?.kind === 'approvalProfile' ? [entry.reference.unset] : []) : null).toEqual(unset);
    expect(actionArgs).toEqual(before);
  });

  const claude = 'agent:happier.agent.claude/claude';
  const keepsProfile = { approvalProfileId: 'profile-a' };
  it.each([
    ['home.policy.set', { expectedRevision: 1, sessionDefaults: keepsProfile }, 1],
    ['home.policy.set', { expectedRevision: 1, sessionDefaults: { ...keepsProfile, permissionModeByAgentTargetKey: { [claude]: 'read-only' } } }, 1],
    ['home.policy.set', { expectedRevision: 1, sessionDefaults: null }, 0],
    ['teams.policy.set', { v: 1, teamId: 'team-a', managedDefaults: { team: keepsProfile, groups: { 'group-a': keepsProfile } } }, 2],
    ['teams.policy.set', { v: 1, teamId: 'team-a', managedGroupDefaults: { teamGroupId: 'group-a', defaults: keepsProfile } }, 1],
    ['projects.organization.update', { projectRef: { serverId: 'home-a', projectKey: 'project-a' }, expectedRevision: 'absent',
      sessionDefaults: { expectedRevision: 2, defaults: keepsProfile } }, 1],
    ['projects.sources.update', { serverId: 'home-a', sourceId: 'source', expectedRevision: 4,
      patch: { sessionDefaults: { expectedRevision: 2, defaults: keepsProfile } } }, 1],
  ] as const)('%s says once per replaced group that a permission mode it leaves out goes (%j)', (actionId, actionArgs, groups) => {
    expect(getActionSpec(actionId).inputSchema.safeParse(actionArgs).success).toBe(true);
    const entries = describeApprovalActionFields({ actionId, actionArgs }).rows.flatMap(row => row.kind === 'value' ? row.entries ?? [] : []);
    expect(entries.filter(entry => entry.reference?.kind === 'replacedDefaults')).toHaveLength(groups);
  });

  it('exposes invitation admission and Team selection to MCP while retaining dangerous Ask', () => {
    for (const id of ['teams.invitations.preview', 'teams.invitations.accept', 'teams.get', 'teams.list'] as const) {
      expect(getActionSpec(id).surfaces.mcp, id).toBe(true);
    }
    const id = 'teams.invitations.accept';
    const spec = getActionSpec(id);
    expect(spec.safety).toBe('danger');
    expect(resolveActionApprovalRouting({ actionId: id, spec, input: {},
      context: { surface: 'mcp', authority: 'account_automation' } }).required).toBe(true);
    const observation = JSON.stringify(spec.projectObservationInput?.({ token: 'private-bearer', continuation: { reference: 'private-continuation' } }));
    expect(observation).not.toContain('private-bearer');
    expect(observation).not.toContain('private-continuation');
  });
  it.each([
    'home.compute.providers.connect', 'home.compute.providers.key.replace',
    'teams.compute.providers.connect', 'teams.compute.providers.key.replace',
  ] as const)('keeps the key, the provider settings and the signed job of %s out of what observers see', (actionId) => {
    expect(getActionSpec(actionId).projectObservationInput?.({
      expectedRevision: 1, providerId: 'e2b', key: 'private-key',
      configuration: { endpoint: 'https://private.example.test' }, brokerJob: { sealed: 'private-job' },
    })).toEqual({ expectedRevision: 1, providerId: 'e2b' });
  });
  it('admits the canonical reference-only relay selection without a second provider identity', () => {
    const spec = getActionSpec('relay.access.configure');
    const config = { provider: { kind: 'builtin', id: 'lan' }, config: { url: 'https://relay.example.test' }, credentialRefs: [] };
    expect(spec.inputSchema.safeParse({ config }).success).toBe(true);
    expect(spec.inputSchema.safeParse({ providerId: 'lan', config }).success).toBe(false);
    const upstreamField = serializeActionSpec(spec).inputHints?.fields?.find(field => field.path === 'upstreamUrl');
    expect(upstreamField).toMatchObject({ widget: 'url' });
    expect(upstreamField?.required).not.toBe(true);
    // LAN URLs can still contain credentials; durable approval uses a safe projection.
    expect(spec.approvalInputCustody).toBe('live_only');
    const credentialRefs = [{ purpose: 'tunnel.manage', credentialRef: { kind: 'connectedAccount',
      account: { service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'account-a' } } }];
    const observed = spec.projectObservationInput?.({ config: { provider: { pluginId: 'happier.test', localId: 'access' },
      config: { apiKey: 'private-key', token: 'private-token', tokenCount: 2, passwordPolicy: 'strict', body: 'private-body', url: 'https://user:password@relay.test/relay?secret=value' }, credentialRefs } });
    expect(observed).toEqual({ config: { provider: { pluginId: 'happier.test', localId: 'access' },
      config: { tokenCount: 2, passwordPolicy: 'strict', url: 'https://relay.test/relay' }, credentialRefs } });
  });
  it('publishes the target and supported assignment choice for organization deletion', () => {
    for (const [actionId, identity, behavior] of [
      ['session.tags.delete', 'tagId', 'removeAssignments'],
    ] as const) {
      const spec = serializeActionSpec(getActionSpec(actionId));
      expect(spec.inputHints?.fields).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: identity, required: true }),
        expect.objectContaining({ path: 'assignmentBehavior', options: [expect.objectContaining({ value: behavior })] }),
      ]));
    }
  });

  it('admits local runtime, access and Personal Home intents through the answering client', () => {
    const reads = ['relay.access.status', 'relay.runtime.status', 'relay.runtime.personal_home.inspect',
      'relay.runtime.personal_home.verify_backup', 'home.runtime.get'];
    const writes = ['relay.access.configure', 'relay.access.disable', 'relay.runtime.install_or_update',
      'relay.runtime.start', 'relay.runtime.stop', 'relay.runtime.restart', 'relay.runtime.uninstall', 'relay.runtime.task.cancel',
      'relay.runtime.personal_home.backup', 'relay.runtime.personal_home.restore',
      'relay.runtime.personal_home.recover_restore', 'relay.runtime.personal_home.erase',
      'relay.runtime.personal_home.claim', 'relay.runtime.personal_home.relocate'];
    const specs = listActionSpecs();
    for (const id of [...reads, ...writes]) {
      const spec = specs.find(row => String(row.id) === id);
      expect(spec, id).toBeDefined();
      expect(spec?.executionPlacement, id).toBe('client');
      expect(spec?.surfaces.agent, id).toBe(true);
      expect(spec?.surfaces.mcp, id).toBe(true);
      expect(spec?.surfaces.cli, id).toBe(false);
      expect(spec?.safety, id).toBe(writes.includes(id) ? 'danger' : 'safe');
    }
  });

  it('keeps destructive consent and rejects credentials or other runtime targets in local input', () => {
    const spec = listActionSpecs().find(row => String(row.id) === 'relay.runtime.personal_home.erase');
    expect(spec).toBeDefined();
    if (!spec) return;
    const input = { purpose: { kind: 'personal-home', canonicalServerUrl: 'http://localhost:3010' } };
    expect(spec.inputSchema.safeParse(input).success).toBe(true);
    expect(spec.inputSchema.safeParse({ ...input, target: { kind: 'ssh', password: 'secret' } }).success).toBe(false);
    expect(resolveActionApprovalRouting({ actionId: spec.id, spec, input,
      context: { surface: 'agent', authority: 'account_automation' } }).required).toBe(true);
    expect(spec.outputSchema.safeParse({ status: 'task_started', taskId: 'erase-task' }).success).toBe(true);
  });

  it('makes search repair a present-user Home mutation and connected restart a Machine operation', () => {
    const specs = listActionSpecs();
    const rebuild = specs.find(row => String(row.id) === 'home.search.rebuild');
    const restart = specs.find(row => String(row.id) === 'home.runtime.restart');
    expect(rebuild).toBeDefined();
    expect(rebuild?.requiredAuthority).toBe('present_user');
    expect(rebuild?.serverTransport).toEqual({ method: 'POST', path: '/v1/home/search/rebuild' });
    expect(restart?.executionPlacement).toBe('machine');
    expect(restart?.inputSchema.safeParse({ machineId: 'machine-a', channel: 'stable', mode: 'user' }).success).toBe(true);
    expect(restart?.outputSchema.safeParse({ status: 'completed', taskId: 'restart-task', result: {
      protocolVersion: 1, taskId: 'restart-task', ok: false, error: { code: 'restart_failed', message: 'Failed' },
    } }).success).toBe(true);
  });

  it('requires confirmation for OS file opening without making pickers or reveal destructive', () => {
    const open = getActionSpec('relay.runtime.open_path');
    expect(open.safety).toBe('danger');
    expect(resolveActionApprovalRouting({ actionId: open.id, spec: open,
      input: { path: '/home/test/.happier/runtime/program' },
      context: { surface: 'agent', authority: 'account_automation' } }).required).toBe(true);
    for (const id of ['relay.runtime.personal_home.choose_archive',
      'relay.runtime.personal_home.choose_backup_destination', 'relay.runtime.reveal_output'] as const) {
      const spec = getActionSpec(id);
      expect(spec.safety, id).toBe('safe');
      expect(spec.sideEffectClass, id).toBe('write');
    }
  });
});

/**
 * The Home family is one consumed Action dependency over one exact Home. These
 * tests hold the contract that makes that possible: every declared intent has a
 * real domain schema pair and a declared transport. Lane 01's governance and
 * Team intents retain the Account authority floor the Home transaction rechecks.
 */
/**
 * The complete Lane 01 catalog. Enumerating it here rather than deriving it from
 * the family keeps the test honest: a family that quietly dropped an approved
 * intent would otherwise pass by enumerating only what it happens to contain.
 * Team identity rows contributed by other owners are intentionally absent — this
 * list is Lane 01's obligation, not the family's full membership.
 */
const LANE_01_ACTION_IDS = [
  'home.governance.get',
  'home.governance.eligibility.get',
  'home.accounts.list',
  'home.accounts.search',
  'home.accounts.role.set',
  'home.accounts.disable',
  'home.accounts.enable',
  'home.accounts.delete',
  'home.policy.set',
  'teams.list',
  'teams.get',
  'teams.create',
  'teams.update',
  'teams.logo.set',
  'teams.logo.remove',
  'teams.policy.set',
  'teams.archive',
  'teams.restore',
  'teams.members.list',
  'teams.members.get',
  'teams.members.groups.list',
  'teams.members.add',
  'teams.members.role.set',
  'teams.members.suspend',
  'teams.members.reactivate',
  'teams.members.remove',
  'teams.members.leave',
  'teams.members.management.set',
  'teams.groups.list',
  'teams.groups.get',
  'teams.groups.create',
  'teams.groups.update',
  'teams.groups.archive',
  'teams.groups.restore',
  'teams.groups.members.list',
  'teams.groups.members.add',
  'teams.groups.members.remove',
  'teams.invitations.list',
  'teams.invitations.create',
  'teams.invitations.revoke',
  'teams.invitations.reissue',
  'teams.invitations.preview',
  'teams.invitations.accept',
] as const;

type ParsedHomeDomainActionErrorCodeV1 = NonNullable<
  ReturnType<typeof readHomeDomainActionErrorV1>
>['code'];

describe('Home and Teams Action family', () => {
  it('carries every approved Lane 01 governance and Team intent', () => {
    const registered = new Set(listActionSpecs().map((spec) => spec.id));
    const missing = LANE_01_ACTION_IDS.filter((actionId) => !registered.has(actionId));
    expect(missing).toEqual([]);
    expect(LANE_01_ACTION_IDS.length).toBe(43);
  });

  it('publishes canonical schema-derived fields with authored semantics for every Lane 01 intent', () => {
    const authoredRows = [...HOME_GOVERNANCE_ACTION_SPECS, ...TEAM_ACTION_SPECS];
    for (const actionId of LANE_01_ACTION_IDS) {
      const authored = authoredRows.find(row => row.id === actionId);
      expect(authored, actionId).toBeDefined();
      if (!authored) throw new Error(`Missing authored Action: ${actionId}`);
      expect(serializeActionSpec(getActionSpec(actionId)).inputHints, actionId).toEqual(
        deriveActionInputHints(zodSchemaToJsonSchemaObject(authored.inputSchema, { unrepresentable: 'any' }), authored.inputHints),
      );
    }
  });

  it('describes invitation secrets only with confidential, value-free field hints', () => {
    // Field names are useful input grammar, never permission to publish a bearer.
    for (const [actionId, paths] of [
      ['teams.invitations.preview', ['token']],
      ['teams.invitations.accept.prepareApproval', ['token']],
      ['teams.invitations.accept', ['token', 'continuation.reference']],
    ] as const) {
      const fields = serializeActionSpec(getActionSpec(actionId)).inputHints?.fields;
      for (const path of paths) {
        const field = fields?.find(candidate => candidate.path === path);
        expect.soft(field, `${actionId}:${path}`).toMatchObject({ path, widget: 'secret' });
        // Allow only declarative reading/visibility metadata: no default, example,
        // placeholder, option source or any other carrier for a secret value.
        expect.soft(Object.keys(field ?? {}).filter(key => ![
          'path', 'title', 'titleKey', 'description', 'descriptionKey', 'widget', 'required', 'requiredWhen',
        ].includes(key)), `${actionId}:${path}`).toEqual([]);
        // A condition can carry a compared value, so only this exact one is
        // allowed: it asks for the token when no continuation was supplied.
        expect.soft(field?.requiredWhen, `${actionId}:${path}`).toEqual(
          actionId === 'teams.invitations.accept' && path === 'token'
            ? { op: 'not', predicate: { op: 'truthy', path: 'continuation' } }
            : undefined,
        );
      }
    }
    const serializedHints = JSON.stringify(
      LANE_01_ACTION_IDS.map((actionId) => getActionSpec(actionId).inputHints),
    );
    expect(serializedHints).not.toContain('joinUrl');
    // Schema-derived payload/idempotency fields can be described, not populated.
    for (const actionId of LANE_01_ACTION_IDS) {
      for (const field of getActionSpec(actionId).inputHints?.fields ?? []) {
        if (!['image.dataBase64', 'requestKey'].includes(field.path)) continue;
        expect(field).not.toHaveProperty('defaultValue');
        expect(field).not.toHaveProperty('options');
        expect(field).not.toHaveProperty('placeholder');
      }
    }
  });

  it('registers every declared family row in the shared Action catalog', () => {
    const registered = new Set(listActionSpecs().map((spec) => spec.id));
    for (const actionId of HOME_DOMAIN_ACTION_IDS_V1) {
      expect(registered.has(actionId)).toBe(true);
    }
  });

  it('keeps invitation approval preparation host-internal while retaining public token acceptance', () => {
    const preparation = getActionSpec('teams.invitations.accept.prepareApproval');
    expect(preparation.serverTransport).toEqual({
      method: 'POST',
      path: '/v1/team-invitations/accept/prepare-approval',
    });
    expect(preparation.surfaces).toEqual({
      ui: false,
      voice: false,
      agent: false,
      mcp: false,
      cli: false,
      rpc: false,
      api: false,
      plugin: false,
    });
    expect(PublicActionIdSchema.safeParse('teams.invitations.accept.prepareApproval').success).toBe(false);
    expect(PluginInvocableActionIdSchema.safeParse('teams.invitations.accept.prepareApproval').success).toBe(false);
    expect(PublicActionIdSchema.safeParse('teams.invitations.accept').success).toBe(true);
    expect(PluginInvocableActionIdSchema.safeParse('teams.invitations.accept').success).toBe(true);
  });

  it('includes managed GitHub administration in the one exact-Home family', () => {
    expect(HOME_DOMAIN_ACTION_IDS_V1).toContain('identity.githubApps.list');
    expect(HOME_DOMAIN_ACTION_IDS_V1).toContain('identity.githubApps.create');
  });

  /**
   * The row is the single declaration of its transport, so the host lookup must
   * be derived from it rather than from a second table that could drift.
   */
  it('derives every host transport lookup from the row that declared it', () => {
    for (const actionId of HOME_DOMAIN_ACTION_IDS_V1) {
      const declared = getActionSpec(actionId).serverTransport;
      expect(declared?.path, actionId).toMatch(/^\/v[1-9]\d*\//);
      expect(homeDomainActionTransportV1(actionId), actionId).toEqual(declared);
    }
  });

  /**
   * Lane 01's intent-shaped routes identify their operation by method and path.
   * Other families may share an addressed command route that carries the intent
   * in the request, so route uniqueness is not a transport-family invariant.
   */
  it('gives each Lane 01 intent its own V1 method and path', () => {
    const addresses = LANE_01_ACTION_IDS.map((actionId) => {
      const transport = homeDomainActionTransportV1(actionId);
      expect(transport.path.startsWith('/v1/'), actionId).toBe(true);
      return `${transport.method} ${transport.path}`;
    });
    expect(new Set(addresses).size).toBe(addresses.length);
  });

  it('shares method and path for addressed Session organization and Hosted Analytics operations', () => {
    const byAddress = new Map<string, string[]>();
    for (const actionId of HOME_DOMAIN_ACTION_IDS_V1) {
      const transport = homeDomainActionTransportV1(actionId);
      const address = `${transport.method} ${transport.path}`;
      const ids = byAddress.get(address) ?? [];
      ids.push(actionId);
      byAddress.set(address, ids);
    }
    expect(Object.fromEntries([...byAddress].filter(([, ids]) => ids.length > 1))).toEqual({
      'GET /v2/session-organization': ['session.folders.list', 'session.folders.archive', 'session.tags.list'],
      [`POST ${HOSTED_ANALYTICS_QUERY_PATH_V1}`]: DEPLOYMENT_ENVIRONMENT_ANALYTICS_ACTION_IDS_V1,
      'POST /v2/session-organization/batch': ['session.folder.set', 'session.tags.set'],
      'POST /v2/session-organization/folders': ['session.folders.create', 'session.folders.update', 'session.folders.reorder'],
      'POST /v2/session-organization/tags': ['session.tags.create', 'session.tags.rename'],
    });
  });

  it('carries every Lane 01 governance and Team intent over POST', () => {
    for (const actionId of LANE_01_ACTION_IDS) {
      expect(getActionSpec(actionId).serverTransport?.method).toBe('POST');
    }
  });

  it('keeps the declared transport out of the serialized cross-version wire shape', () => {
    for (const actionId of HOME_DOMAIN_ACTION_IDS_V1) {
      expect(
        serializeActionSpec(getActionSpec(actionId)),
        `serialized Action spec for ${actionId}`,
      ).not.toHaveProperty('serverTransport');
    }
  });

  /**
   * Strictness is asserted through observable parse behavior, not through codec
   * object identity: what matters is that a client Home identity, a wrong role,
   * or a fabricated result cannot travel, whichever schema object carries it.
   */
  it('refuses a client Home identity on a Home-local governance input', () => {
    expect(homeDomainActionInputSchemaV1('home.accounts.role.set').safeParse({
      accountId: 'account-1',
      homeRole: 'admin',
      serverId: 'home-a',
    }).success).toBe(false);

    expect(homeDomainActionInputSchemaV1('teams.archive').safeParse({
      v: 1,
      teamId: 'team-1',
      serverId: 'home-a',
    }).success).toBe(false);
  });

  it('leaves only the acting membership with the same approval and surfaces as removal', () => {
    const leave = getActionSpec('teams.members.leave');
    const remove = getActionSpec('teams.members.remove');
    expect(leave.surfaces).toEqual(remove.surfaces);
    expect(leave.approval).toEqual(remove.approval);
    expect(leave.requiredAuthority).toBe(remove.requiredAuthority);
    expect(leave.sideEffectClass).toBe(remove.sideEffectClass);
    expect(homeDomainActionTransportV1('teams.members.leave')).toEqual({ method: 'POST', path: '/v1/teams/members/leave' });
    const input = homeDomainActionInputSchemaV1('teams.members.leave');
    expect(input.safeParse({ v: 1, teamId: 'team' }).success).toBe(true);
    expect(input.safeParse({ v: 1, teamId: 'team', membershipId: 'other' }).success).toBe(false);
    expect(homeDomainActionOutputSchemaV1('teams.members.leave').safeParse({ status: 'removed', membershipId: 'self' }).success).toBe(true);
  });

  it('refuses a role the Home does not define and accepts one it does', () => {
    const roleSet = homeDomainActionInputSchemaV1('home.accounts.role.set');
    expect(roleSet.safeParse({ accountId: 'account-1', homeRole: 'admin' }).success).toBe(true);
    expect(roleSet.safeParse({ accountId: 'account-1', homeRole: 'superuser' }).success).toBe(false);
  });

  it('refuses a Team result carrying a field the Home never publishes', () => {
    const removal = homeDomainActionOutputSchemaV1('teams.members.remove');
    expect(removal.safeParse({ status: 'unchanged' }).success).toBe(true);
    expect(removal.safeParse({ status: 'unchanged', sessionAccessStartsAt: 12 }).success).toBe(false);
  });

  it('publishes a usable strict codec pair for every family row', () => {
    for (const actionId of HOME_DOMAIN_ACTION_IDS_V1) {
      // A row that reached the registry without real codecs would surface here
      // as an accessor throw rather than as an unvalidated call at runtime.
      expect(homeDomainActionInputSchemaV1(actionId).safeParse(undefined).success).toBe(false);
      expect(homeDomainActionOutputSchemaV1(actionId).safeParse(undefined).success).toBe(false);
    }
  });

  it('refuses unsealed person verdict prose at generic Home HTTP binding', () => {
    const verdict = { reviewId: 'review', roundOrdinal: 1, verdict: 'approve' };
    expect(() => bindHomeDomainActionHttpRequestV1(REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict,
      { ...verdict, body: 'Private reviewer prose' })).toThrow();
    const content = { t: 'encrypted', c: 'sealed-reviewer-prose' };
    expect(bindHomeDomainActionHttpRequestV1(REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict,
      { ...verdict, content, expectedRevision: 0 })).toEqual({
      method: 'POST', path: '/v1/reviews/review/verdicts',
      body: { roundOrdinal: 1, verdict: 'approve', content, expectedRevision: 0 },
    });
  });

  it.each(['review_access_forbidden', 'review_not_found', 'review_round_not_admitted'] as const)(
    'preserves the strict %s refusal at the shared Home error boundary', (error) => {
      expect(readHomeDomainActionErrorV1({ error })).toEqual({ code: error, details: { error } });
      // A newer Home may add fields to its answer; they are left out.
      expect(readHomeDomainActionErrorV1({ error, unexpected: true })).toEqual({ code: error, details: { error } });
    },
  );

  it('preserves existing Home-family domain codes without inventing a new vocabulary', () => {
    expect(readHomeDomainActionErrorV1({ error: 'home_governance_forbidden' }))
      .toEqual({ code: 'home_governance_forbidden', details: { error: 'home_governance_forbidden' } });
    expect(readHomeDomainActionErrorV1({ error: 'team_forbidden' }))
      .toEqual({ code: 'team_forbidden', details: { error: 'team_forbidden' } });
    expect(readHomeDomainActionErrorV1({ error: 'identity_connection_conflict' }))
      .toEqual({ code: 'identity_connection_conflict', details: { error: 'identity_connection_conflict' } });
    expect(readHomeDomainActionErrorV1({ error: 'directory_source_permission_lost' }))
      .toEqual({ code: 'directory_source_permission_lost', details: { error: 'directory_source_permission_lost' } });
    expect(readHomeDomainActionErrorV1({ error: 'identity_provider_disabled' }))
      .toEqual({ code: 'identity_provider_disabled', details: { error: 'identity_provider_disabled' } });
    expect(readHomeDomainActionErrorV1({
      v: 1,
      code: 'provider_endpoint_unavailable',
      retryable: true,
      action: 'retry',
    })).toEqual({
      code: 'provider_endpoint_unavailable',
      details: {
        v: 1,
        code: 'provider_endpoint_unavailable',
        retryable: true,
        action: 'retry',
      },
    });
    expect(readHomeDomainActionErrorV1({ error: 'not-a-domain-code' })).toBeNull();
  });

  it('keeps the encryption refusal from a Saved Secret alongside the shared broker error code', () => {
    expect(readHomeDomainActionErrorV1({
      error: 'broker_operation_unavailable',
      details: { reason: 'saved_secret_requires_encryption' },
    })).toEqual({
      code: 'broker_operation_unavailable',
      details: { reason: 'saved_secret_requires_encryption' },
    });
    expect(readHomeDomainActionErrorV1({
      error: 'broker_operation_unavailable',
      message: 'A Team Credential operation is unavailable.',
      futureDetail: true,
    })).toEqual({
      code: 'broker_operation_unavailable',
      details: { error: 'broker_operation_unavailable', message: 'A Team Credential operation is unavailable.' },
    });
  });

  it('retains representative contributed-family codes in the parser return type', () => {
    expectTypeOf<ParsedHomeDomainActionErrorCodeV1>()
      .toEqualTypeOf<HomeDomainActionErrorCodeV1>();
    expectTypeOf<Extract<ParsedHomeDomainActionErrorCodeV1, 'identity_connection_conflict'>>()
      .toEqualTypeOf<'identity_connection_conflict'>();
    expectTypeOf<Extract<ParsedHomeDomainActionErrorCodeV1, 'directory_source_permission_lost'>>()
      .toEqualTypeOf<'directory_source_permission_lost'>();
    expectTypeOf<Extract<ParsedHomeDomainActionErrorCodeV1, 'directory_unavailable'>>()
      .toEqualTypeOf<'directory_unavailable'>();
    expectTypeOf<Extract<ParsedHomeDomainActionErrorCodeV1, 'recipient_key_unavailable'>>()
      .toEqualTypeOf<'recipient_key_unavailable'>();
  });

  it('classifies governance and Team access changes as dangerous automation', () => {
    for (const actionId of [
      'home.accounts.role.set',
      'home.accounts.disable',
      'home.accounts.enable',
      'home.accounts.delete',
      'home.policy.set',
      'teams.policy.set',
      'teams.archive',
      'teams.restore',
      'teams.invitations.create',
      'teams.invitations.accept',
    ] as const) {
      expect(getActionSpec(actionId).safety).toBe('danger');
    }
  });

  // `irreversible` is what the confirmation says as "This can't be undone." A Team or Group archive is restored
  // by a manager, so it confirms as a danger Action without that claim; removals nothing restores keep it.
  it('declares only unrestorable Team removals irreversible', () => {
    for (const actionId of ['teams.archive', 'teams.groups.archive'] as const) {
      expect(getActionSpec(actionId).irreversible, actionId).toBeUndefined();
      expect(getActionSpec(actionId).safety, actionId).toBe('danger');
    }
    for (const actionId of ['teams.invitations.revoke', 'teams.credentials.delete', 'teams.identity.connections.remove',
      'teams.directory.sources.remove'] as const) {
      expect(getActionSpec(actionId).irreversible, actionId).toBe(true);
    }
  });

  /**
   * Placement and authority belong to each domain owner. Lane 01's governance
   * and Team transactions are Account-placed; the shared transport family also
   * carries intents answered by Session or client owners. The private webhook
   * credential write is signed in the App, so the client answers it.
   */
  it('keeps every organization mutation Account-placed, including the many-Session batch writes', () => {
    for (const actionId of HOME_DOMAIN_ACTION_IDS_V1) {
      expect(getActionSpec(actionId).executionPlacement, actionId).toBe(
        actionId === PLUGIN_WEBHOOK_PRIVATE_CREDENTIAL_WRITE_ACTION_ID_V1 ? 'client' : 'account',
      );
    }
  });

  it('declares Account-scoped intent authority with human-only invitation minting', () => {
    for (const actionId of LANE_01_ACTION_IDS) {
      expect(getActionSpec(actionId).requiredAuthority).toBe(
        actionId === 'teams.invitations.create' || actionId === 'teams.invitations.reissue'
          ? 'present_user' : 'account_automation',
      );
    }
  });

  it('exposes Home policy and the consumed Team lifecycle and invitation intents on MCP', () => {
    const mcpActions = new Set(['home.policy.set', 'teams.create', 'teams.update', 'teams.archive', 'teams.restore', 'teams.members.add', 'teams.policy.set',
      'teams.invitations.create', 'teams.invitations.reissue', 'teams.invitations.preview',
      'teams.invitations.accept', 'teams.get', 'teams.list']);
    for (const actionId of LANE_01_ACTION_IDS) {
      expect(getActionSpec(actionId).surfaces.mcp, actionId).toBe(mcpActions.has(actionId));
    }
  });

  it.each(['teams.create', 'teams.members.add', 'teams.credentials.create', 'teams.credentials.entitled.list',
    'teams.archive', 'teams.restore', 'teams.credentials.delete', 'teams.credentials.limits.delete',
    'teams.credentials.externalKeys.revoke', 'teams.credentials.externalKeys.revokeAll',
    'teams.credentials.preparation.get', 'connectedServices.pools.delete',
    'connectedServices.pools.members.remove'] as const)('admits %s through normalized MCP discovery', (actionId) => {
    expect(resolveActionSurfaceAvailability({ actionId, surface: 'mcp' }))
      .toMatchObject({ available: true, reason: 'available' });
    expect(getActionSpec(actionId).requiredAuthority).toBe('account_automation');
  });

  /**
   * Delivery preparation and the private webhook credential write require a
   * person in the app. Closing a supporter ask is offered to the app and
   * Agents, not the CLI. Hosted invalidation and the preferred Automation slot
   * are plugin operations. The internal invitation
   * preparation row is covered separately above.
   */
  it('preserves the declared UI, CLI and plugin exposure for Home Actions', () => {
    const withoutCli = new Set<string>([
      HOSTED_DATA_VIEW_PREPARE_DELIVERY_ACTION_ID_V1,
      PLUGIN_WEBHOOK_PRIVATE_CREDENTIAL_WRITE_ACTION_ID_V1,
      SUPPORTER_ASK_CLOSE_ACTION_ID_V1,
      // Only the App first asks the computer for the original.
      SESSION_RETENTION_COPY_DELETE_ACTION_ID_V1,
    ]);
    const pluginOnly = new Set<string>([
      HOSTED_DATA_VIEW_INVALIDATE_ACTION_ID_V1,
      AUTOMATION_PREFERRED_SLOT_ACTION_ID_V1,
    ]);
    for (const actionId of HOME_DOMAIN_ACTION_IDS_V1) {
      if (actionId === 'teams.invitations.accept.prepareApproval') continue;
      const surfaces = getActionSpec(actionId).surfaces;
      expect({ ui: surfaces.ui, cli: surfaces.cli, plugin: surfaces.plugin }, actionId).toEqual({
        ui: !pluginOnly.has(actionId),
        cli: !pluginOnly.has(actionId) && !withoutCli.has(actionId),
        plugin: PluginInvocableActionIdSchema.safeParse(actionId).success,
      });
    }
    for (const actionId of LANE_01_ACTION_IDS) {
      const surfaces = getActionSpec(actionId).surfaces;
      const humanMint = actionId === 'teams.invitations.create' || actionId === 'teams.invitations.reissue';
      // The API lists every intent; a token is still refused where only a person may mint a bearer.
      expect(surfaces.api, actionId).toBe(true);
      expect(PublicActionIdSchema.safeParse(actionId).success, actionId).toBe(true);
      if (humanMint) {
        expect(resolveCredentialActionAdmissionV1({ spec: getActionSpec(actionId), authority: 'account_automation',
          grant: null, surface: 'api', hasExternalCredential: true }), actionId)
          .toEqual({ ok: false, errorCode: 'present_user_required' });
      }
      expect(PluginInvocableActionIdSchema.safeParse(actionId).success, actionId).toBe(true);
      expect(surfaces.agent, actionId).toBe(true);
    }
  });

  it('gives a person\'s own agent their referral link without a question, unless they chose Ask', () => {
    const actionId = CUSTOMER_REFERRAL_LINK_ACTION_ID;
    const spec = getActionSpec(actionId);
    expect(spec.cli?.commands ?? []).toContainEqual({ path: ['plans', 'referral', 'link'], visibility: 'canonical' });
    for (const surface of ['cli', 'agent', 'mcp'] as const) {
      expect(resolveActionSurfaceAvailability({ actionId, surface })).toMatchObject({ available: true });
      const context = { surface, authority: 'account_automation' } as const;
      expect(resolveActionApprovalRouting({ actionId, spec, input: {}, context }).required, surface).toBe(false);
      const settings = setActionApprovalOverride({ settings: normalizeActionsSettingsV1(), actionId, surface, approvalRequired: true });
      expect(resolveActionApprovalRouting({ actionId, spec, input: {}, settings, context }).required, surface).toBe(true);
    }
    // Another person's agent in a shared Session is refused as for every Account change.
    expect(spec.changesAccount).toBe(true);
  });

  it('lets a typed referral claim run directly and makes automation Ask by default', () => {
    const actionId = CUSTOMER_REFERRAL_CLAIM_ACTION_ID;
    const spec = getActionSpec(actionId);
    expect(spec.cli?.commands ?? []).toContainEqual({ path: ['plans', 'referral', 'claim'], visibility: 'canonical' });
    expect(spec.bindings?.mcpToolName).toBe('plans_referral_claim');
    expect(PublicActionIdSchema.safeParse(actionId).success).toBe(false);
    const input = { referralCode: 'test-referral' };
    const defaults = normalizeActionsSettingsV1();
    for (const surface of ['cli', 'ui'] as const) {
      expect(resolveActionApprovalRouting({ actionId, spec, input, settings: defaults,
        context: { surface, authority: 'present_user', actionCaller: { kind: 'host' } } }).required).toBe(false);
    }
    for (const surface of ['agent', 'mcp'] as const) {
      const context = { surface, authority: 'account_automation' } as const;
      expect(resolveActionSurfaceAvailability({ actionId, surface })).toMatchObject({ available: true });
      expect(resolveActionApprovalRouting({ actionId, spec, input, context, settings: defaults }).required).toBe(true);
      const settings = setActionApprovalOverride({ settings: defaults, actionId, surface, approvalRequired: false });
      expect(resolveActionApprovalRouting({ actionId, spec, input, context, settings }).required).toBe(false);
    }
  });

  it('keeps invitation bearer URLs out of Action observations without changing caller result schemas', () => {
    const create = getActionSpec('teams.invitations.create');
    const invitation = {
      id: 'invitation-1',
      teamId: 'team-1',
      state: 'active' as const,
      role: 'member' as const,
      historyAccess: 'from_membership' as const,
      recipientEmailMask: null,
      expiresAt: 2,
      createdAt: 1,
      createdByAccountId: 'account-1',
      acceptedByAccountId: null,
      lastEmailDelivery: null,
    };
    const createResult = {
      invitation,
      joinUrl: 'https://home.example/join/create-bearer',
    };
    expect(create.outputSchema?.safeParse(createResult).success).toBe(true);
    expect(create.approvalResultCustody).toBe('live_only');
    expect(serializeActionSpec(create)).not.toHaveProperty('approvalResultCustody');
    expect(create.projectObservationOutput?.(createResult)).toEqual({
      invitation,
      joinUrl: null,
    });

    const reissue = getActionSpec('teams.invitations.reissue');
    const reissueResult = {
      previous: { ...invitation, state: 'revoked' as const },
      replacement: { ...invitation, id: 'invitation-2' },
      joinUrl: 'https://home.example/join/reissue-bearer',
    };
    expect(reissue.outputSchema?.safeParse(reissueResult).success).toBe(true);
    expect(reissue.approvalResultCustody).toBe('live_only');
    expect(serializeActionSpec(reissue)).not.toHaveProperty('approvalResultCustody');
    expect(reissue.projectObservationOutput?.(reissueResult)).toEqual({
      previous: reissueResult.previous,
      replacement: reissueResult.replacement,
      joinUrl: null,
    });
    expect(JSON.stringify(create.projectObservationOutput?.(createResult))).not.toContain('create-bearer');
    expect(JSON.stringify(reissue.projectObservationOutput?.(reissueResult))).not.toContain('reissue-bearer');
  });

  it('keeps invitation bearers and continuation references out of input observations', () => {
    const token = 'a'.repeat(43);
    expect(getActionSpec('teams.invitations.preview').projectObservationInput?.({ v: 1, token }))
      .toEqual({ v: 1 });
    expect(getActionSpec('teams.invitations.accept').projectObservationInput?.({ v: 1, token }))
      .toEqual({ v: 1 });

    const continuationReference = 'opaque-continuation-reference';
    const observedContinuation = getActionSpec('teams.invitations.accept').projectObservationInput?.({
      v: 1,
      continuation: {
        v: 1,
        kind: 'post_auth_invitation',
        reference: continuationReference,
        teamId: 'team-acme',
      },
    });
    expect(observedContinuation).toEqual({
      v: 1,
      continuation: { v: 1, kind: 'post_auth_invitation', teamId: 'team-acme' },
    });
    expect(JSON.stringify(observedContinuation)).not.toContain(continuationReference);
  });

  /**
   * `approval.result` says whether the caller must consume this Action's result,
   * not whether a human must approve it. Pin Lane 01's own rows here while
   * contributed family rows retain their domain-owned approval flow.
   */
  it('defers replay-safe Team updates without stranding immediate Action results', () => {
    const immediateTeamResults = new Set([
      'teams.invitations.create',
      'teams.invitations.reissue',
    ]);
    for (const actionId of LANE_01_ACTION_IDS) {
      const spec = getActionSpec(actionId);
      expect(spec.approval, actionId).toEqual(
        ((actionId.startsWith('teams.') && spec.safety === 'danger')
          || actionId === 'teams.update')
          && !immediateTeamResults.has(actionId)
          ? { result: 'required', flow: 'deferred' }
          : { result: 'required' },
      );
    }

    // These write-class Actions return one-time continuations to their caller.
    // Side-effect classification alone must never move them to deferred replay.
    expect(getActionSpec('teams.identity.connections.test.start').approval).toEqual({
      result: 'required',
    });
    expect(getActionSpec('teams.identity.connections.test.consume').approval).toEqual({
      result: 'required',
    });
    expect(getActionSpec('teams.identity.workos.adminPortalLink.create').approval).toEqual({
      result: 'required',
    });
  });

  it('accepts only its own ids', () => {
    expect(HomeDomainActionIdV1Schema.safeParse('home.accounts.role.set').success).toBe(true);
    expect(HomeDomainActionIdV1Schema.safeParse('session.access.grant.set').success).toBe(false);
  });
});
