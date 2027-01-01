import type { ActionExecutorContext } from './executor/types.js';
import { describe, expect, it } from 'vitest';
import * as z from '../zodRuntimePolicy.js';

import { bindApprovalProfileV1 } from './approvalProfileArtifactV1.js';
import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor.js';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '../approvals/approvalRequestV1.js';
import { resolveActionApprovalRouting } from './actionApprovalPolicy.js';
import { approvalArtifactBodyMatchesHeaderV1, buildApprovalRequestArtifactHeaderV1 } from '../approvals/approvalArtifactHeaderV1.js';
import { settleApprovalRequestReplayInputs } from '../approvals/approvalRequestTransition.js';
import { projectSettledApprovalExecution } from './executor/approvalResults.js';
import { describeApprovalRequestFields } from './actionApprovalPresentation.js';
import { normalizeActionsSettingsV1, setScopedActionApprovalPreference } from './actionSettings.js';
import { getActionSpec } from './actionSpecs.js';
import { ACTION_IDS, type ActionId } from './actionIds.js';
import { APPROVAL_PROFILE_CHOICE_FIELDS_V1, EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from './approvalProfileIdV1.js';
import type { BoundApprovalProfileV1 } from './approvalProfiles.js';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } from '../auth/apiTokenGrant.js';
import { ExternalActionExecutionAuthorizationV1Schema } from './externalActionApi.js';

const actionId = 'deployments.deploy';
const spec = getActionSpec(actionId);
const profile: BoundApprovalProfileV1 = {
  profile: { id: 'picked-profile', name: 'Picked profile', approvalWaivedSurfaces: { [actionId]: ['agent'] } },
  resolution: { status: 'available', requestedId: 'picked-profile' },
};
const context = { surface: 'agent' as const, authority: 'account_automation' as const,
  approvalProfileId: 'picked-profile', approvalProfile: profile };

describe('profile and admitted target inputs at the approval router', () => {
  it('uses the signed token surface for its own Ask row in a Workflow', () => {
    const actionId = 'machines.list';
    const target = { kind: 'machine', machineId: 'worker' };
    const route = (patSurface: 'api' | 'mcp') => {
      const grant = ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
        actions: { families: [], ids: ['workflow.run.start', actionId] },
        actionPolicy: { [actionId]: { approvalRequiredSurfaces: ['api'] } },
      });
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-root', binding: {
        serverIdentityId: 'home', accountId: 'owner', custodianAccountId: 'owner', principalId: 'owner', credentialId: 'credential',
        machineId: 'worker', installationId: 'install', actionId: 'workflow.run.start',
        requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43), target, grant, patSurface,
      } });
      return resolveActionApprovalRouting({ actionId, input: {}, spec: getActionSpec(actionId),
        settings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } }),
        context: { surface: 'agent', authority: 'account_automation',
          externalActionCredential: { accountId: 'owner', principalId: 'owner', credentialId: 'credential', grant },
          externalActionExecutionAuthorization: authorization,
          actionCaller: { kind: 'workflowRun', runId: 'run',
            authorization: { principal: { kind: 'api', accountId: 'owner', principalId: 'owner', credentialId: 'credential' },
              admittedPermissionCeiling: 'default' } },
        },
      }).required;
    };
    expect(route('api')).toBe(true);
    expect(route('mcp')).toBe(false);
  });

  it.each([
    ['api', 'Full'], ['mcp', 'Full'],
    ['api', 'Limited following approval settings'], ['mcp', 'Limited following approval settings'],
  ] as const)('uses the %s Account choice for a %s token Workflow Browser step', (patSurface, kind) => {
    const actionId = 'browser.view.open';
    const grant = kind === 'Full' ? API_TOKEN_FULL_GRANT_V1 : ApiTokenGrantV1Schema.parse({
      ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['workflow.run.start', actionId] }, followsApprovalSettings: true,
    });
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-root', binding: {
      serverIdentityId: 'home', accountId: 'owner', custodianAccountId: 'owner', principalId: 'owner', credentialId: 'credential',
      machineId: 'worker', installationId: 'install', actionId: 'workflow.run.start',
      requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'worker' }, grant, patSurface,
    } });
    const spec = getActionSpec(actionId);
    const input = {
      kind: 'openView', platform: 'web', engineOverride: 'managed',
      target: { kind: 'externalUrl', targetId: 'ledger', url: 'http://127.0.0.1:39434/' },
    };
    const requiresApproval = (settings: unknown, profile?: ActionExecutorContext['approvalProfile'], approvedStart = false) => resolveActionApprovalRouting({ actionId, input, spec,
      settings: normalizeActionsSettingsV1(settings),
      context: { surface: 'agent', authority: 'account_automation',
        ...(profile ? { approvalProfile: profile, approvalProfileTeamOrGroupDerived: !approvedStart } : {}),
        externalActionCredential: { accountId: 'owner', principalId: 'owner', credentialId: 'credential', grant },
        externalActionExecutionAuthorization: authorization,
        actionCaller: { kind: 'workflowRun', runId: 'run',
          ...(approvedStart ? { startApprovedByOwner: true, stepSavedByOwner: true } : {}),
          authorization: { principal: { kind: 'api', accountId: 'owner', principalId: 'owner', credentialId: 'credential' },
            admittedPermissionCeiling: 'default' } },
      },
    }).required;

    expect(requiresApproval({ v: 1, approvalWaivedSurfaces: { [actionId]: [patSurface] },
      actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } })).toBe(false);
    expect(requiresApproval({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] },
      actions: { [actionId]: { approvalRequiredSurfaces: [patSurface] } } })).toBe(true);
    expect(requiresApproval({ v: 1 })).toBe(true);
    expect(requiresApproval({ v: 1, approvalWaivedSurfaces: { [actionId]: [patSurface] } }, {
      profile: { id: 'group', name: 'Group', actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } },
      resolution: { status: 'available', requestedId: 'group' },
    })).toBe(true);

    // An approved Start keeps the signed token and the owner's explicitly picked profile.
    for (const allow of [false, true]) {
      const account = { v: 1 };
      expect(requiresApproval(account, undefined, true)).toBe(false);
      expect(requiresApproval(account, {
        profile: { id: 'picked', name: 'Picked', actions: { [actionId]: {
          approvalRequiredSurfaces: ['agent'], ...(allow ? { approvalWaivedSurfaces: [patSurface] } : {}),
        } } },
        resolution: { status: 'available', requestedId: 'picked' },
      }, true), allow ? 'API/MCP Allow' : 'API/MCP Default').toBe(true);
    }
  });

  it('accepts a picked profile waiver but keeps the same inherited profile tighten-only', () => {
    const settings = normalizeActionsSettingsV1({ v: 1,
      actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } });
    expect(resolveActionApprovalRouting({ actionId, spec, settings, context })).toMatchObject({
      required: false, profile: { status: 'available', requestedId: 'picked-profile' },
    });
    expect(resolveActionApprovalRouting({ actionId, spec, settings,
      context: { ...context, approvalProfileTeamOrGroupDerived: true } })).toMatchObject({ required: true });
    expect(resolveActionApprovalRouting({ actionId, spec, settings,
      context: { ...context, approvalProfile: { profile: null,
        resolution: { status: 'missing', requestedId: 'picked-profile' } } } })).toMatchObject({
      required: true, profile: { status: 'missing', requestedId: 'picked-profile' },
    });
  });

  it('takes a typed command as the yes, but not while the chosen profile is missing or for a danger the host found', () => {
    const typedId = 'machines.managed.exec' as const;
    const route = (context: object, extra: object = {}) => resolveActionApprovalRouting({ actionId: typedId, spec: getActionSpec(typedId),
      settings: normalizeActionsSettingsV1(undefined), context: { surface: 'cli', authority: 'present_user', ...context }, ...extra }).required;
    expect(route({})).toBe(false);
    expect(route({ approvalProfileId: 'picked-profile' })).toBe(true);
    expect(route({ approvalProfileId: 'picked-profile', approvalProfile: { profile: null,
      resolution: { status: 'missing', requestedId: 'picked-profile' } } })).toBe(true);
    expect(route({ approvalProfileId: 'picked-profile', approvalProfile: profile })).toBe(false);
    // The person typed the start, but not that its folder has to be made.
    const startId = 'session.spawn_new' as const;
    const start = (defaultSafety?: 'danger') => resolveActionApprovalRouting({ actionId: startId, spec: getActionSpec(startId),
      settings: normalizeActionsSettingsV1(undefined), context: { surface: 'cli', authority: 'present_user' }, defaultSafety }).required;
    expect(start()).toBe(false);
    expect(start('danger')).toBe(true);
  });

  it('takes a command typed in a terminal as the yes only for exactly that Action', () => {
    const typedId = 'machines.managed.exec' as const;
    const signed = (change: object = {}) => ({ externalActionExecutionAuthorization: { token: 'signed', binding: { actionId: typedId,
      authentication: { kind: 'terminal', principalId: 'account', credentialId: 'terminal' }, ...change } } });
    const route = (context: object, settings?: unknown, actionId: ActionId = typedId) => resolveActionApprovalRouting({ actionId, spec: getActionSpec(actionId),
      settings: normalizeActionsSettingsV1(settings), context: { surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' },
        typedTerminalCommand: true, ...signed(), ...context } as never }).required;
    expect(route({})).toBe(false);
    // Nobody said that a person typed it.
    expect(route({ typedTerminalCommand: undefined })).toBe(true);
    // A step of the typed Action, and what an Agent or a Workflow does, isn't what the person typed.
    expect(route(signed({ actionId: 'action.invoke' }))).toBe(true);
    expect(route(signed({ sessionActionOrigin: { sessionId: 'session' } }))).toBe(true);
    expect(route(signed({ workflowActionOrigin: { runId: 'run' } }))).toBe(true);
    expect(route({ actionCaller: { kind: 'session', sessionId: 'session' } })).toBe(true);
    // The person's own Ask, and what can't be undone, still ask.
    expect(route({}, { v: 1, actions: { [typedId]: { approvalRequiredSurfaces: ['cli'] } } })).toBe(true);
    const sharing = 'session.public_link.create' as const;
    expect(route(signed({ actionId: sharing }), undefined, sharing)).toBe(true);
  });

  it('applies an admitted database Ask after a permissive profile', () => {
    const settings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } });
    expect(resolveActionApprovalRouting({ actionId, spec, settings, context,
      targetApproval: { databaseAgentLevel: 'readWriteAsk' } })).toMatchObject({ required: true });
  });

  it('applies the database Ask floor to every delegated requester the access decider admits as an agent (SEC-1117 M1)', () => {
    // A teammate's API token or Workflow carries account_automation authority on a non-agent surface.
    for (const surface of ['api', 'rpc', 'plugin', 'cli'] as const) {
      const allow = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: [surface] } });
      const caller = { surface, authority: 'account_automation' as const };
      expect(resolveActionApprovalRouting({ actionId, spec, settings: allow, context: caller,
        targetApproval: { databaseAgentLevel: 'readWriteAsk' } }), surface).toMatchObject({ required: true });
      // The present person themself is not bound by the agent level.
      expect(resolveActionApprovalRouting({ actionId, spec, settings: allow, context: { surface, authority: 'present_user' },
        targetApproval: { databaseAgentLevel: 'readWriteAsk' } }), `${surface} person`).toMatchObject({ required: false });
    }
  });

  it('reviews accepting the same inherited profile in full even when the child start is waived', () => {
    const spawnId = 'session.spawn_new';
    const settings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [spawnId]: ['agent'] } });
    const args = { actionId: spawnId, spec: getActionSpec(spawnId), settings,
      input: { approvalProfileId: context.approvalProfileId } } as const;
    expect(resolveActionApprovalRouting({ ...args,
      context: { ...context, approvalProfileTeamOrGroupDerived: true } })).toMatchObject({ required: true });
    expect(resolveActionApprovalRouting({ ...args, context })).toMatchObject({ required: false });
  });

  // Every carrier in the Action schemas on 2026-12-23, one of each shape.
  const own = 'picked-profile';
  const block = (approvalProfileId: string) => ({ blocks: [{ execution: { kind: 'session', approvalProfileId } }] });
  it.each([
    ['a reviewer', 'review.start', id => ({ reviewers: [{ kind: 'engine', engineId: 'codex' }, { kind: 'engine', engineId: 'codex', approvalProfileId: id }] })],
    ['a reviewer that is a new Session', 'review.start', id => ({ reviewers: [{ kind: 'model', launch: { approvalProfileId: id } }] })],
    ['a reviewer of a later step', 'review.start', id => ({ reviewers: [], steps: [{ reviewers: [] }, { reviewers: [{ kind: 'engine', approvalProfileId: id }] }] })],
    ['a prepared Review round', 'review.prepare_round', id => ({ reviewInput: { reviewers: [{ kind: 'engine', approvalProfileId: id }] } })],
    ['a Discussion participant', 'discussion.invite', id => ({ participant: { kind: 'model', launch: { approvalProfileId: id } } })],
    ['a second opinion', 'discussion.second_opinion.start', id => ({ reviewers: [{ selection: { kind: 'model', launch: { approvalProfileId: id } } }] })],
    ['a Crew row', 'crews.create', id => ({ crew: { lead: {}, members: [{ setup: { setup: { approvalProfileId: id } } }] } })],
    ['a saved Preset\'s automation', 'launch_profiles.create', id => ({ profile: { automations: [{ approvalProfileId: id }] } })],
    ['a Role\'s automation', 'roles.create', id => ({ role: { automations: [{ approvalProfileId: id }] } })],
    ['a Workflow step', 'workflow.definition.create', id => ({ definition: block(id) })],
    ['a Workflow a trigger starts', 'workflow.trigger.add', id => ({ target: { definition: { defaults: { approvalProfileId: id } } } })],
    ['a new trigger', 'workflow.trigger.add', id => ({ approvalProfileId: id })],
    ['a Workflow a new Session starts', 'session.spawn_new', id => ({ initialTriggers: [{ target: { definition: block(id) } }] })],
    ['a new Session\'s trigger', 'session.spawn_new', id => ({ initialTriggers: [{ approvalProfileId: id }] })],
    ['a Session on a new Machine', 'machines.managed.acquire', id => ({ agentStart: { approvalProfileId: id } })],
    ['a handed-off Session', 'session.input.handoff', id => ({ newSession: { spawn: { approvalProfileId: id } } })],
    ['a delegated Run', 'subagents.delegate.start', id => ({ backendTargetKeys: ['codex', 'claude'], approvalProfileId: id })],
    ['a Run started if missing', 'execution.run.ensure_or_start', id => ({ start: { approvalProfileId: id } })],
    ['an edited trigger', 'workflow.trigger.update', id => ({ patch: { approvalProfileId: id } })],
  ] as const satisfies readonly (readonly [string, ActionId, (id: string) => unknown])[])('asks a person when an Agent picks another profile through %s', (_name, carrierId, input) => {
    const settings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [carrierId]: ['agent'] } });
    const route = (value: unknown, caller: Parameters<typeof resolveActionApprovalRouting>[0]['context'] = context) => resolveActionApprovalRouting({
      actionId: carrierId, spec: getActionSpec(carrierId), settings, input: value, context: caller }).required;
    expect(route(input('looser-profile'))).toBe(true);
    // The same profile, work a person already reviewed, and a person's own start are not asked about.
    expect(route(input(own))).toBe(false);
    expect(resolveActionApprovalRouting({ actionId: carrierId, spec: getActionSpec(carrierId), settings, input: input('looser-profile'), context,
      reviewAdmitted: true }).required).toBe(false);
    const person = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
    expect(route(input('looser-profile'), person)).toBe(route(input(own), person));
  });

  it.each([
    ['adds a trigger', 'workflow.trigger.add', trigger => ({ trigger })],
    ['edits a trigger', 'workflow.trigger.update', trigger => ({ patch: { trigger } })],
    ['starts a Session with a trigger', 'session.spawn_new', trigger => ({ initialTriggers: [{ trigger }] })],
    ['places a health monitor', 'deployments.health.monitorPlacement.set', trigger => ({ trigger })],
  ] as const satisfies readonly (readonly [string, ActionId, (trigger: unknown) => unknown])[])('asks a person before an Agent that %s gives a trigger looser approvals than its own', (_name, carrierId, input) => {
    const settings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [carrierId]: ['agent'] } });
    const asks = (choice: Record<string, unknown>) => resolveActionApprovalRouting({ actionId: carrierId, spec: getActionSpec(carrierId), settings,
      input: input({ kind: 'prComment', enabled: true, ...choice }), context }).required;
    expect([asks({ defaultApprovalProfileId: 'looser-profile' }), asks({ defaultApprovalProfileId: null }), asks({ defaultApprovalProfileId: own })]).toEqual([true, true, false]);
    expect([asks({}), asks({ defaultApprovalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID })]).toEqual([false, false]);
  });

  it.each([
    ['adds a trigger', 'workflow.trigger.add', set => set],
    ['starts a Session with a trigger', 'session.spawn_new', set => ({ initialTriggers: [set] })],
    ['saves a Role with an automation', 'roles.update', set => ({ role: { automations: [set] } })],
  ] as const satisfies readonly (readonly [string, ActionId, (set: Record<string, unknown>) => unknown])[])('asks a person about another profile than its own, whatever starts the Runs, when an Agent %s', (_name, carrierId, input) => {
    const settings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [carrierId]: ['agent'] } });
    const asks = (kind: string, choice: Record<string, unknown>) => resolveActionApprovalRouting({ actionId: carrierId,
      spec: getActionSpec(carrierId), settings, input: input({ trigger: { kind }, ...choice }), context }).required;
    for (const kind of ['prComment', 'pluginEvent', 'schedule', 'sessionLifecycle']) {
      expect([asks(kind, {}), asks(kind, { approvalProfileId: own }), asks(kind, { target: { definition: block(own) } }),
        asks(kind, { approvalProfileId: 'looser-profile' })], kind).toEqual([false, false, false, true]);
    }
  });

  it.each([
    ['no profile at all', 'session.spawn_new', { executionTarget: { serverId: 'home', machineId: 'm1' }, directory: { kind: 'path', path: '/work' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'acme.agents', localId: 'worker' } } }, { approvalProfileId: null }, { approvalProfileId: own }],
    ['a Project default', 'projects.sources.update', { serverId: 'home', sourceId: 'source', expectedRevision: 1 },
      { patch: { sessionDefaults: { expectedRevision: 1, defaults: { approvalProfileId: 'looser-profile' } } } },
      { patch: { sessionDefaults: { expectedRevision: 1, defaults: { approvalProfileId: 'saved-profile' } } } }],
  ] as const)('keeps a request an Agent files itself for a person when it chooses %s', async (_name, carrierId, input, changed, unchanged) => {
    const file = async (choice: Record<string, unknown>) => {
      let stored: ApprovalRequestV2 | null = null;
      const row = { ok: true as const, canManage: true, canManageSessionDefaults: true, sessionDefaults: { revision: 1, defaults: { approvalProfileId: 'saved-profile' } },
        source: { id: 'source', name: 'Repository', revision: 1, owner: { kind: 'account' as const, accountId: 'account' }, createdByAccountId: 'account', audience: [], attachments: [] } };
      const executor = createActionExecutor({
        readActionsSettings: () => normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'approval.request.create': ['agent'], 'approval.request.decide': ['agent'], [carrierId]: ['agent'] } }),
        readApprovalProfile: async id => bindApprovalProfileV1([], id),
        projectSourcesRead: async () => row, projectSourcesUpdate: async () => row,
        approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'filed' }; },
        approvalsGet: async () => stored,
        approvalsUpdate: async () => ({ ok: true }),
        resolveAgentStartContext: async () => ({ caller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
          baseline: { machineId: 'm1', directory: '/work' }, ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'yolo' }),
      } as ActionExecutorDeps);
      const agent = { ...context, approvalProfile: undefined, serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account', defaultSessionId: 'session',
        actionCaller: { kind: 'session' as const, sessionId: 'session', starterDepth: 0, turnDepth: 0 } };
      const filed = await executor.execute('approval.request.create', { actionId: carrierId, summary: 'Start it', createdBy: { surface: 'agent', sessionId: 'session' }, actionArgs: { ...input, ...choice } }, { ...agent, actionRequestId: 'file' });
      const decided = await executor.execute('approval.request.decide', { artifactId: 'filed', decision: 'approve' }, { ...agent, actionRequestId: 'decide' });
      return { filed, decided, needs: (stored as ApprovalRequestV2 | null)?.deciderRequirement };
    };
    const looser = await file(changed);
    expect(looser.filed, JSON.stringify(looser.filed)).toMatchObject({ ok: true });
    expect(looser.needs).toBe('person');
    expect(looser.decided).toMatchObject({ ok: false, errorCode: 'present_user_required' });
    const same = await file(unchanged);
    expect(same.filed, JSON.stringify(same.filed)).toMatchObject({ ok: true });
    expect(same.needs).toBeUndefined();
  });

  it('knows every field an Action input can choose an approval profile with', () => {
    const names = new Set<string>();
    const retainedFields = new Set(['approvalProfiles', 'machineApprovalProfiles', 'memberApprovalProfileSource']);
    const collect = (id: ActionId, value: unknown, path = ''): void => {
      if (Array.isArray(value)) return value.forEach(arm => collect(id, arm, path));
      if (!value || typeof value !== 'object') return;
      for (const [key, entry] of Object.entries(value)) {
        if (key === 'properties') {
          for (const [name, field] of Object.entries(entry as object)) {
            const fieldPath = path ? `${path}.${name}` : name;
            if (/approval_?profile/iu.test(name)) {
              // Home accepts the retained plain start snapshot only from the verified
              // present Account. Track these values at their exact retained paths.
              names.add(id === 'session.spawn_new' && retainedFields.has(name) && fieldPath.startsWith('partA.')
                ? `${id}:${fieldPath}` : name);
            }
            collect(id, field, fieldPath);
          }
        } else {
          collect(id, entry, path);
        }
      }
    };
    for (const id of ACTION_IDS) collect(id, z.toJSONSchema(getActionSpec(id).inputSchema, { unrepresentable: 'any', io: 'input' }));
    expect([...names].sort()).toEqual([
      ...Object.values(APPROVAL_PROFILE_CHOICE_FIELDS_V1),
      // A trigger edit reports its choice as `changesProfile`, and echoes what it was shown.
      'approvalProfileChoice', 'approvalProfileChosen',
      // An API token's own rules, not a choice for work an input starts.
      'approvalProfile', 'approvalProfileUnavailable', 'approvalProfileUpdating',
      'session.spawn_new:partA.approvalProfiles',
      'session.spawn_new:partA.definition.armedWorkflow.actionChoices.machineApprovalProfiles',
      'session.spawn_new:partA.definition.armedWorkflow.approvalProfiles',
      'session.spawn_new:partA.launchFacts.actionChoices.machineApprovalProfiles',
      'session.spawn_new:partA.signIns.managedDefaults.memberApprovalProfileSource',
    ].sort());
  }, 60_000);

  it.each([
    ['workflow.validate', { definition: block('looser-profile') }],
    ['workflow.run.start', { source: { definition: block('looser-profile') } }],
    ['session.message.send', { source: { approvalProfileId: 'looser-profile' } }],
    ['projects.organization.update', { sessionDefaults: { defaults: { approvalProfileId: 'looser-profile' } } }],
  ] as const)('leaves %s to the owner that decides its profile', (carrierId, input) => {
    const settings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [carrierId]: ['agent'] } });
    expect(resolveActionApprovalRouting({ actionId: carrierId, spec: getActionSpec(carrierId), settings, input, context }).required).toBe(false);
  });

  it('reviews project profile changes against the saved defaults, including an explicit opt-out', async () => {
    const sourceId = 'project-source';
    const sourceAction = 'projects.sources.update';
    const settings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [sourceAction]: ['agent'] } });
    const source = { id: sourceId, name: 'Repository', revision: 1, owner: { kind: 'account' as const, accountId: 'manager' }, createdByAccountId: 'manager',
      audience: [], attachments: [] };
    const savedProfile = { approvalProfileId: 'saved-project-profile' };
    type Defaults = { approvalProfileId?: string | null };
    let savedDefaults: Defaults = savedProfile;
    const current = () => ({ ok: true as const, canManage: true, canManageSessionDefaults: true, source,
      sessionDefaults: { revision: 1, defaults: savedDefaults } });
    const executor = createActionExecutor({
      readActionsSettings: () => settings,
      projectSourcesRead: async () => current(),
      projectSourcesUpdate: async () => current(),
    });
    const update = async (defaults?: Defaults | null, expectedRevision = 1) => {
      const result = await executor.execute(sourceAction, {
        serverId: 'home', sourceId, expectedRevision: 1,
        patch: defaults === undefined ? { name: 'Renamed' } : { sessionDefaults: { expectedRevision, defaults } },
      }, { ...context, serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'manager',
        expectedAccountId: 'manager', interactivePresentation: 'unavailable' });
      return result.ok ? 'applied' : result.errorCode;
    };
    await expect(update()).resolves.toBe('applied');
    // A person decides it, so it becomes an approval request; this host stores none and refuses.
    const review = 'approvals_not_supported';
    expect([await update({}), await update(null), await update({ approvalProfileId: context.approvalProfileId }),
      await update(savedProfile)]).toEqual([review, review, review, 'applied']);

    savedDefaults = {};
    await expect(update({})).resolves.toBe('applied');
    await expect(update(null)).resolves.toBe('applied');
    expect(await update({ approvalProfileId: null })).toBe(review);
    expect(await update({}, 2)).toBe(review);
  });

  it('reviews a personal project default profile change against the saved row and leaves other organization edits alone', async () => {
    const updateAction = 'projects.organization.update';
    const projectRef = { serverId: 'home', projectKey: 'project' };
    type Defaults = { approvalProfileId?: string | null; modelByAgentTargetKey?: Readonly<Record<string, never>> };
    let saved: { revision: number; defaults: Defaults | null } | null = { revision: 1, defaults: { approvalProfileId: 'saved' } };
    const requests: string[] = [];
    const writes: unknown[] = [];
    const executor = createActionExecutor({
      readActionsSettings: () => normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [updateAction]: ['agent', 'mcp'] } }),
      approvalsCreate: async ({ request }) => { requests.push(request.deciderRequirement ?? 'none'); return { artifactId: 'request' }; },
      isApprovalExecutionOriginCurrent: async () => true,
      projectsSessionDefaultsGet: async () => ({ context: { memberDefaults: null, teamDefaults: null, groupDefaults: [] } as never,
        personalDefaultsRow: saved, sourceDefaultsRow: null, source: null, canManageSource: false, repairRequired: false }),
      projectsOrganizationUpdate: async input => {
        writes.push(input);
        return { ok: true, sessionDefaults: { revision: 2, defaults: input.sessionDefaults?.defaults ?? null } };
      },
    });
    const update = async (patch: object, surface: 'agent' | 'mcp' | 'ui' = 'agent') => {
      const before = [requests.length, writes.length];
      const result = await executor.execute(updateAction, { projectRef, expectedRevision: 1, ...patch }, {
        ...(surface === 'ui' ? { authority: 'present_user', actionCaller: { kind: 'host' } } : context),
        surface, serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'owner', expectedAccountId: 'owner',
      });
      if (requests.length > before[0]!) return `held:${requests.at(-1)}:${writes.length - before[1]!}`;
      return result.ok ? `ran:${writes.length - before[1]!}` : result.errorCode;
    };
    const defaults = (value: Defaults | null, expectedRevision: number | 'absent' = 1) =>
      ({ sessionDefaults: { expectedRevision, defaults: value } });
    for (const surface of ['agent', 'mcp'] as const) {
      for (const change of [defaults({ approvalProfileId: 'permissive' }), defaults({ approvalProfileId: null }), defaults({}), defaults(null),
        // A stale basis cannot show that the profile stays the same.
        defaults({ approvalProfileId: 'saved' }, 2)]) {
        expect(await update(change, surface), `${surface} ${JSON.stringify(change)}`).toBe('held:person:0');
      }
      for (const same of [defaults({ approvalProfileId: 'saved', modelByAgentTargetKey: {} }), { label: 'Renamed' }]) {
        expect(await update(same, surface), `${surface} ${JSON.stringify(same)}`).toBe('ran:1');
      }
    }
    expect(await update(defaults({ approvalProfileId: 'permissive' }), 'ui')).toBe('ran:1');
    saved = null;
    expect(await update(defaults({ approvalProfileId: 'permissive' }, 'absent'))).toBe('held:person:0');
    expect(await update(defaults({ modelByAgentTargetKey: {} }, 'absent'))).toBe('ran:1');
  });

  it.each([
    ['projects.sources.update', { permissionModeByAgentTargetKey: { 'agent:happier.agent.codex/codex': 'yolo' } }, 'yolo'],
    ['projects.organization.update', { permissionModeByAgentTargetKey: { 'agent:happier.agent.codex/codex': 'yolo' } }, 'yolo'],
    ['projects.sources.update', { startAsPresetId: 'auto-edit' }, 'auto-edit'],
    ['projects.organization.update', { startAsPresetId: 'auto-edit' }, 'auto-edit'],
    ['projects.sources.update', null, null],
    ['projects.organization.update', null, null],
  ] as const)('shows changed Project defaults for %s before and after settlement (%j)', async (actionId, change, reviewedValue) => {
    const source = { id: 'source', name: 'Repository', revision: 1, owner: { kind: 'account' as const, accountId: 'owner' },
      createdByAccountId: 'owner', audience: [], attachments: [] };
    const row = { revision: 1, defaults: { startAsPresetId: 'read-first',
      permissionModeByAgentTargetKey: { 'agent:happier.agent.codex/codex': 'read-only' as const } } };
    const privateText = 'personal-crew-sentinel';
    const defaults = change === null ? null : { ...row.defaults, ...change,
      preferredLocalCheckout: 'own_worktree' as const, subagentsCrewId: privateText };
    const requests: ApprovalRequestV2[] = [];
    const writes: unknown[] = [];
    const currentSource = { ok: true as const, canManage: true, canManageSessionDefaults: true, source, sessionDefaults: row };
    const executor = createActionExecutor({
      readActionsSettings: () => normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } }),
      approvalsCreate: async ({ request }) => { requests.push(ApprovalRequestV2Schema.parse(request)); return { artifactId: 'request' }; },
      isApprovalExecutionOriginCurrent: async () => true,
      projectSourcesRead: async () => currentSource,
      projectSourcesUpdate: async input => { writes.push(input); return currentSource; },
      projectsSessionDefaultsGet: async () => ({ context: { memberDefaults: null, teamDefaults: null, groupDefaults: [] } as never,
        personalDefaultsRow: row, sourceDefaultsRow: null, source: null, canManageSource: false, repairRequired: false }),
      projectsOrganizationUpdate: async input => { writes.push(input); return { ok: true, sessionDefaults: row }; },
    });
    const sessionDefaults = { expectedRevision: 1, defaults };
    const input = actionId === 'projects.sources.update'
      ? { serverId: 'home', sourceId: source.id, expectedRevision: 1, patch: { sessionDefaults, name: privateText } }
      : { projectRef: { serverId: 'home', projectKey: 'project' }, expectedRevision: 1, sessionDefaults };
    const result = await executor.execute(actionId, input, { ...context, serverId: 'home', serverIdentityId: 'home',
      runtimeAccountId: 'owner', expectedAccountId: 'owner' });

    expect(writes, result.ok ? undefined : result.errorCode).toHaveLength(0);
    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    expect(request.deciderRequirement).toBe('person');
    const visibleFacts = (review: ReturnType<typeof describeApprovalRequestFields>) => review.rows.flatMap(row =>
      row.kind === 'value' && !row.technical ? [row, ...(row.entries ?? []).filter(entry => !entry.technical)] : []);
    const expectedFact = change === null
      ? expect.objectContaining({ value: 'null', valueFormat: 'clear' })
      : expect.objectContaining('startAsPresetId' in change
        ? { reference: { kind: 'launchProfile', id: reviewedValue } } : { value: reviewedValue });
    const waiting = describeApprovalRequestFields(request);
    expect(waiting.unrepresentable).toBeNull();
    expect(visibleFacts(waiting)).toContainEqual(expectedFact);
    const checkoutFact = expect.objectContaining({ value: 'own_worktree' });
    if (change !== null) expect(visibleFacts(waiting)).toContainEqual(checkoutFact);
    if (change !== null) expect(JSON.stringify(request.actionArgs)).toContain(privateText);
    if (actionId === 'projects.sources.update') {
      expect(visibleFacts(waiting)).toContainEqual(expect.objectContaining({ value: privateText }));
    }

    const decidedAtMs = request.updatedAtMs;
    const approved: ApprovalRequestV2 = { ...request, status: 'approved', decision: { kind: 'approve', decidedAtMs } };
    const receipt = { request: approved, actionId, executedAtMs: decidedAtMs, dispatchEffectAttempted: true };
    const savedDefaults = { revision: 2, defaults };
    const savedResult = actionId === 'projects.sources.update'
      ? { ...currentSource, source: { ...source, name: privateText, revision: 2 }, sessionDefaults: savedDefaults }
      : { ok: true as const, sessionDefaults: savedDefaults };
    const success = projectSettledApprovalExecution({ ...receipt, exec: { ok: true, result: savedResult } });
    expect(success.exec).toEqual({ ok: true, result: savedResult });
    const executed = success.request;
    const rejected: ApprovalRequestV2 = { ...settleApprovalRequestReplayInputs(request), status: 'rejected',
      decision: { kind: 'reject', decidedAtMs } };
    const canceled: ApprovalRequestV2 = { ...settleApprovalRequestReplayInputs(request), status: 'canceled' };
    const failed = projectSettledApprovalExecution({ ...receipt, exec: {
      ok: false, errorCode: 'permission_denied', error: 'permission_denied',
    } }).request;
    expect([executed.status, rejected.status, canceled.status, failed.status]).toEqual(['executed', 'rejected', 'canceled', 'failed']);
    for (const settled of [executed, rejected, canceled, failed]) {
      const header = buildApprovalRequestArtifactHeaderV1(settled);
      const body = JSON.stringify(settled);
      const read = approvalArtifactBodyMatchesHeaderV1(header, body);
      expect(read?.family).toBe('built_in');
      if (read?.family !== 'built_in') throw new Error('Expected the settled built-in approval body');
      const { actionArgs, preview, decision } = read.request;
      expect.soft(JSON.stringify({ actionArgs, preview, narrowedInput: decision?.narrowedInput }), settled.status)
        .not.toContain(privateText);
      if (settled.status === 'executed') {
        expect.soft(read.request.execution?.result).toEqual(savedResult);
      }
      expect.soft(visibleFacts(describeApprovalRequestFields(read.request)), settled.status).toContainEqual(expectedFact);
      if (change !== null) expect.soft(visibleFacts(describeApprovalRequestFields(read.request)), settled.status).toContainEqual(checkoutFact);
    }
  });

  it('allows an admitted no-approval target to waive the default but preserves the person\'s scoped Ask', () => {
    const settings = normalizeActionsSettingsV1({ v: 1 });
    const approvalScope = { kind: 'environment' as const, environmentId: 'preview', inheritedEnvironmentId: 'template' };
    const targetApproval = { databaseAgentLevel: 'readWriteNoApproval' as const };
    expect(resolveActionApprovalRouting({ actionId, spec, settings, approvalScope,
      context: { surface: 'agent' }, targetApproval })).toMatchObject({ required: false });
    const ownAsk = setScopedActionApprovalPreference({ settings, actionId, surface: 'agent', mode: 'required',
      scope: { kind: 'environment', environmentId: 'template' } });
    expect(resolveActionApprovalRouting({ actionId, spec, settings: ownAsk, approvalScope,
      context: { surface: 'agent' }, targetApproval })).toMatchObject({ required: true });
  });

  it('enforces ApprovalProfile sessionAttention bounds directly at resolveActionApprovalRouting', () => {
    const answerActionId = 'session.user_action.answer' as const;
    const answerSpec = getActionSpec(answerActionId);
    const respondActionId = 'session.permission.respond' as const;
    const respondSpec = getActionSpec(respondActionId);
    const makeAttentionCause = (attentionKind: 'decision' | 'approval' | 'blocked') => ({
      kind: 'trigger' as const,
      triggerId: 'trig-1',
      triggerRevision: 1,
      triggerKind: 'sessionLifecycle' as const,
      occurrenceKey: 'A'.repeat(43),
      occurredAt: 1000,
      evidence: {
        event: 'userActionRequired' as const,
        sourceSessionId: 'sess-1',
        sourceTurnId: 'turn-1',
        requestId: 'req-1',
        requestKind: attentionKind === 'approval' ? 'permission' as const : 'user_action' as const,
        attentionKind,
        policy: { kind: 'everyMatch' as const },
      },
    });
    const safeOnlyProfile: BoundApprovalProfileV1 = {
      profile: {
        id: 'safe-questions',
        name: 'Safe questions',
        actions: {
          [answerActionId]: {
            sessionAttention: { allowedAttentionKinds: ['decision'], allowDanger: false },
          },
          [respondActionId]: {
            sessionAttention: { allowedAttentionKinds: ['approval'], allowDanger: false },
          },
        },
        // Even if broad waivers exist on the profile, sessionAttention bounds must still constrain them.
        approvalWaivedSurfaces: {
          [answerActionId]: ['agent'],
          [respondActionId]: ['agent'],
        },
      },
      resolution: { status: 'available', requestedId: 'safe-questions' },
    };
    const strictAccountSettings = normalizeActionsSettingsV1({
      v: 1,
      actions: {
        [answerActionId]: { approvalRequiredSurfaces: ['agent'] },
        [respondActionId]: { approvalRequiredSurfaces: ['agent'] },
      },
    });
    const waivedAccountSettings = normalizeActionsSettingsV1({
      v: 1,
      approvalWaivedSurfaces: {
        [answerActionId]: ['agent'],
        [respondActionId]: ['agent'],
      },
    });
    const safeAnswerInput = { sessionId: 'sess-1', requestId: 'req-1', turnId: 'turn-1', answers: [{ question: 'Pick', values: ['A'] }] };
    const dangerAnswerInput = { sessionId: 'sess-1', requestId: 'req-1', turnId: 'turn-1', decision: 'approve', answers: [{ question: 'Pick', values: ['A'] }] };
    const safeDenyInput = { sessionId: 'sess-1', requestId: 'req-1', turnId: 'turn-1', decision: 'deny' };
    const dangerAllowInput = { sessionId: 'sess-1', requestId: 'req-1', turnId: 'turn-1', decision: 'allow' };

    // Allowed safe structured answer on decision attentionKind succeeds without approval even under strict Account Ask.
    expect(resolveActionApprovalRouting({
      actionId: answerActionId,
      spec: answerSpec,
      input: safeAnswerInput,
      settings: strictAccountSettings,
      context: {
        surface: 'agent',
        authority: 'account_automation',
        approvalProfileId: 'safe-questions',
        approvalProfile: safeOnlyProfile,
        workflowAutomationCause: makeAttentionCause('decision'),
      },
    })).toMatchObject({ required: false });

    // Disallowed attentionKind ('blocked') requires approval even when broad surface waivers exist.
    expect(resolveActionApprovalRouting({
      actionId: answerActionId,
      spec: answerSpec,
      input: safeAnswerInput,
      settings: waivedAccountSettings,
      context: {
        surface: 'agent',
        authority: 'account_automation',
        approvalProfileId: 'safe-questions',
        approvalProfile: safeOnlyProfile,
        workflowAutomationCause: makeAttentionCause('blocked'),
      },
    })).toMatchObject({ required: true });

    // Danger input ('decision: approve') requires approval when allowDanger is false, even with waivers.
    expect(resolveActionApprovalRouting({
      actionId: answerActionId,
      spec: answerSpec,
      input: dangerAnswerInput,
      settings: waivedAccountSettings,
      context: {
        surface: 'agent',
        authority: 'account_automation',
        approvalProfileId: 'safe-questions',
        approvalProfile: safeOnlyProfile,
        workflowAutomationCause: makeAttentionCause('decision'),
      },
    })).toMatchObject({ required: true });

    // Permission respond: deny (safe) allowed for approval kind; allow (danger) blocked when allowDanger: false.
    expect(resolveActionApprovalRouting({
      actionId: respondActionId,
      spec: respondSpec,
      input: safeDenyInput,
      settings: strictAccountSettings,
      context: {
        surface: 'agent',
        authority: 'account_automation',
        approvalProfileId: 'safe-questions',
        approvalProfile: safeOnlyProfile,
        workflowAutomationCause: makeAttentionCause('approval'),
      },
    })).toMatchObject({ required: false });
    expect(resolveActionApprovalRouting({
      actionId: respondActionId,
      spec: respondSpec,
      input: dangerAllowInput,
      settings: waivedAccountSettings,
      context: {
        surface: 'agent',
        authority: 'account_automation',
        approvalProfileId: 'safe-questions',
        approvalProfile: safeOnlyProfile,
        workflowAutomationCause: makeAttentionCause('approval'),
      },
    })).toMatchObject({ required: true });

    // Explicit allowDanger: true permits danger allow for matching attentionKind.
    const dangerAllowedProfile: BoundApprovalProfileV1 = {
      profile: {
        id: 'allow-danger',
        name: 'Allow danger',
        actions: {
          [respondActionId]: {
            sessionAttention: { allowedAttentionKinds: ['approval'], allowDanger: true },
          },
        },
      },
      resolution: { status: 'available', requestedId: 'allow-danger' },
    };
    expect(resolveActionApprovalRouting({
      actionId: respondActionId,
      spec: respondSpec,
      input: dangerAllowInput,
      settings: strictAccountSettings,
      context: {
        surface: 'agent',
        authority: 'account_automation',
        approvalProfileId: 'allow-danger',
        approvalProfile: dangerAllowedProfile,
        workflowAutomationCause: makeAttentionCause('approval'),
      },
    })).toMatchObject({ required: false });

    // Team/group-derived profile stays tighten-only and cannot waive Account Ask.
    expect(resolveActionApprovalRouting({
      actionId: answerActionId,
      spec: answerSpec,
      input: safeAnswerInput,
      settings: strictAccountSettings,
      context: {
        surface: 'agent',
        authority: 'account_automation',
        approvalProfileId: 'safe-questions',
        approvalProfile: safeOnlyProfile,
        approvalProfileTeamOrGroupDerived: true,
        workflowAutomationCause: makeAttentionCause('decision'),
      },
    })).toMatchObject({ required: true });

    // Without bounds the ordinary rules decide; a waiver never lets a trigger give a dangerous answer.
    for (const [input, required] of [[safeAnswerInput, false], [dangerAnswerInput, true]] as const) {
      expect(resolveActionApprovalRouting({
        actionId: answerActionId,
        spec: answerSpec,
        input,
        settings: waivedAccountSettings,
        context: {
          surface: 'agent',
          authority: 'account_automation',
          workflowAutomationCause: makeAttentionCause('decision'),
        },
      })).toMatchObject({ required });
    }

    // Older queued occurrences can have exact request identity without an attention kind.
    const predecessorCause = makeAttentionCause('approval');
    expect(resolveActionApprovalRouting({
      actionId: respondActionId,
      spec: respondSpec,
      input: dangerAllowInput,
      settings: waivedAccountSettings,
      context: {
        surface: 'agent',
        authority: 'account_automation',
        workflowAutomationCause: {
          ...predecessorCause,
          evidence: { ...predecessorCause.evidence, attentionKind: undefined },
        },
      },
    })).toMatchObject({ required: true });

    // D3-C2-R002: mismatched sessionId, requestId, or turnId must fail closed even with matching bounds.
    for (const badInput of [
      { ...safeAnswerInput, sessionId: 'sess-other' },
      { ...safeAnswerInput, requestId: 'req-other' },
      { ...safeAnswerInput, turnId: 'turn-other' },
      { sessionId: 'sess-1', requestId: 'req-1', answers: [{ question: 'Pick', values: ['A'] }] },
    ]) {
      expect(resolveActionApprovalRouting({
        actionId: answerActionId,
        spec: answerSpec,
        input: badInput,
        settings: waivedAccountSettings,
        context: {
          surface: 'agent',
          authority: 'account_automation',
          approvalProfileId: 'safe-questions',
          approvalProfile: safeOnlyProfile,
          workflowAutomationCause: makeAttentionCause('decision'),
        },
      })).toMatchObject({ required: true });
    }

    const { sessionId: contextualSessionId, ...contextualAnswerInput } = safeAnswerInput;
    for (const [defaultSessionId, required] of [[contextualSessionId, false], ['sess-other', true], [undefined, true]] as const) {
      expect(resolveActionApprovalRouting({
        actionId: answerActionId,
        spec: answerSpec,
        input: contextualAnswerInput,
        settings: strictAccountSettings,
        context: {
          surface: 'agent',
          authority: 'account_automation',
          defaultSessionId,
          approvalProfileId: 'safe-questions',
          approvalProfile: safeOnlyProfile,
          workflowAutomationCause: makeAttentionCause('decision'),
        },
      })).toMatchObject({ required });
    }

    // D3-C2-R002: allowedProjectIds bound enforces project scope on unattended attention responses.
    const projectBoundedProfile: BoundApprovalProfileV1 = {
      profile: {
        id: 'project-bounded',
        name: 'Project bounded',
        actions: {
          [answerActionId]: {
            sessionAttention: {
              allowedAttentionKinds: ['decision'],
              allowDanger: false,
              allowedProjectIds: ['proj-allowed'],
            },
          },
        },
      },
      resolution: { status: 'available', requestedId: 'project-bounded' },
    };
    expect(resolveActionApprovalRouting({
      actionId: answerActionId,
      spec: answerSpec,
      input: safeAnswerInput,
      settings: strictAccountSettings,
      context: {
        surface: 'agent',
        authority: 'account_automation',
        approvalProfileId: 'project-bounded',
        approvalProfile: projectBoundedProfile,
        sessionAttentionProjectId: 'proj-allowed',
        workflowAutomationCause: makeAttentionCause('decision'),
      },
    })).toMatchObject({ required: false });
    expect(resolveActionApprovalRouting({
      actionId: answerActionId,
      spec: answerSpec,
      input: safeAnswerInput,
      settings: waivedAccountSettings,
      context: {
        surface: 'agent',
        authority: 'account_automation',
        approvalProfileId: 'project-bounded',
        approvalProfile: projectBoundedProfile,
        sessionAttentionProjectId: 'proj-other',
        workflowAutomationCause: makeAttentionCause('decision'),
      },
    })).toMatchObject({ required: true });

    // D3-R12-WAIVERS: ordinary Agent/MCP calls without attention-trigger provenance or sessionAttention bounds
    // must honor saved surface waivers instead of triggering the attention-specific floor.
    expect(resolveActionApprovalRouting({
      actionId: respondActionId,
      spec: respondSpec,
      input: safeDenyInput,
      settings: waivedAccountSettings,
      context: {
        surface: 'agent',
        authority: 'account_automation',
      },
    })).toMatchObject({ required: false });
  });

  describe('an answer to a waiting Session under one approval profile', () => {
    const answerActionId = 'session.user_action.answer' as const;
    const answer = { sessionId: 'sess-1', requestId: 'req-1', turnId: 'turn-1', answers: [{ question: 'Pick', values: ['A'] }] };
    const approve = { sessionId: 'sess-1', requestId: 'req-1', turnId: 'turn-1', decision: 'approve' };
    const needsYou = {
      kind: 'trigger' as const, triggerId: 'trig-1', triggerRevision: 1, triggerKind: 'sessionLifecycle' as const,
      occurrenceKey: 'A'.repeat(43), occurredAt: 1000,
      evidence: { event: 'userActionRequired' as const, sourceSessionId: 'sess-1', sourceTurnId: 'turn-1', requestId: 'req-1',
        requestKind: 'user_action' as const, attentionKind: 'decision' as const, policy: { kind: 'everyMatch' as const } },
    };
    const schedule = {
      kind: 'trigger' as const, triggerId: 'trig-2', triggerRevision: 1, triggerKind: 'schedule' as const,
      occurrenceKey: 'A'.repeat(43), occurredAt: 1000, evidence: { scheduledFor: 1000 },
    };
    const starts = {
      hand: {},
      runNow: { workflowAutomationCause: { kind: 'manual' as const } },
      trigger: { workflowAutomationCause: needsYou },
      schedule: { workflowAutomationCause: schedule },
    };
    const bounds = {
      match: { allowedAttentionKinds: ['decision' as const] },
      matchDanger: { allowedAttentionKinds: ['decision' as const], allowDanger: true },
      other: { allowedAttentionKinds: ['blocked' as const] },
      none: undefined,
    };
    const route = (start: keyof typeof starts, bound: keyof typeof bounds, saved: 'default' | 'waived' | 'ask', input: unknown = answer,
      extra: Partial<Parameters<typeof resolveActionApprovalRouting>[0]> = {}) => {
      const sessionAttention = bounds[bound];
      const picked: BoundApprovalProfileV1 = {
        profile: { id: 'picked', name: 'Picked',
          actions: { [answerActionId]: { ...(sessionAttention ? { sessionAttention } : {}),
            ...(saved === 'ask' ? { approvalRequiredSurfaces: ['agent'] } : {}) } },
          ...(saved === 'waived' ? { approvalWaivedSurfaces: { [answerActionId]: ['agent'] } } : {}) },
        resolution: { status: 'available', requestedId: 'picked' },
      };
      return resolveActionApprovalRouting({ actionId: answerActionId, spec: getActionSpec(answerActionId), input,
        settings: normalizeActionsSettingsV1({ v: 1, actions: {} }), ...extra,
        context: { surface: 'agent', authority: 'account_automation', approvalProfileId: 'picked', approvalProfile: picked, ...starts[start] },
      }).required;
    };

    const triggerCaller = {
      kind: 'workflowRun', runId: 'attention-run', stepSavedByOwner: true,
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
      automation: { automationId: 'attention-automation', cause: needsYou },
    } as const;
    const ownStep = { surface: 'agent', authority: 'account_automation', actionCaller: triggerCaller } as const;
    const explicitAsk = { [answerActionId]: { approvalRequiredSurfaces: ['agent'] as const } };
    const withBounds = (allowedAttentionKinds: ('decision' | 'blocked')[]) => ({
      approvalProfileId: 'triage',
      approvalProfile: {
        profile: { id: 'triage', name: 'Triage', actions: { [answerActionId]: { sessionAttention: { allowedAttentionKinds } } } },
        resolution: { status: 'available', requestedId: 'triage' },
      } satisfies BoundApprovalProfileV1,
    });
    const outsideWorkflow = { actionCaller: { kind: 'host' } } as const;
    const limitedToken = {
      ...outsideWorkflow, surface: 'api',
      externalActionCredential: { accountId: 'owner', principalId: 'owner', credentialId: 'limited',
        grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
          actions: { families: [], ids: [answerActionId] },
          actionPolicy: { [answerActionId]: { approvalRequiredSurfaces: ['api'] } },
        }),
      },
    } as const;

    type AnswerCase = {
      name: string;
      input?: unknown;
      context?: Partial<NonNullable<Parameters<typeof resolveActionApprovalRouting>[0]['context']>>;
      settings?: Parameters<typeof normalizeActionsSettingsV1>[0];
      approvals: number;
    };
    it.each<AnswerCase>([
      { name: 'the stock structured answer without a profile', approvals: 0 },
      { name: 'another question of the same Session', input: { ...answer, requestId: 'req-2' }, approvals: 1 },
      { name: 'the same question without its turn, in the Session of the context',
        input: { requestId: answer.requestId, answers: answer.answers }, context: { defaultSessionId: 'sess-1' }, approvals: 0 },
      { name: 'the same question under another turn', input: { ...answer, turnId: 'turn-2' }, approvals: 1 },
      { name: 'another question from a Run by hand', input: { ...answer, requestId: 'req-2' },
        context: { actionCaller: { ...triggerCaller, automation: { ...triggerCaller.automation, cause: { kind: 'manual' } }, invokedByOwner: true } }, approvals: 0 },
      { name: 'a rejection', input: { ...approve, decision: 'reject' }, approvals: 0 },
      { name: 'a request to revise', input: { ...approve, decision: 'request_changes', reason: 'Revise the suggestion' }, approvals: 0 },
      { name: 'approval even with structured choices', input: { ...answer, decision: 'approve' }, approvals: 1 },
      { name: 'a saved Ask', settings: { v: 1, actions: explicitAsk }, approvals: 1 },
      { name: 'Automatic responses Off', context: withBounds([]), approvals: 1 },
      { name: 'a kind excluded by the profile', context: withBounds(['blocked']), approvals: 1 },
      { name: 'a version saved by another person', context: { actionCaller: { ...triggerCaller, stepSavedByOwner: undefined } }, approvals: 1 },
      { name: 'a Team Ask', context: { approvalProfileTeamOrGroupDerived: true, approvalProfileId: 'team',
        approvalProfile: { profile: { id: 'team', name: 'Team', actions: explicitAsk },
          resolution: { status: 'available', requestedId: 'team' } } }, approvals: 1 },
      { name: 'an Agent call outside a Workflow', context: outsideWorkflow, approvals: 1 },
      { name: 'a limited token outside a Workflow', context: limitedToken, approvals: 1 },
    ])('routes approval for $name', async test => {
      const settings = normalizeActionsSettingsV1(test.settings ?? { v: 1 });
      const context = { ...ownStep, ...test.context };
      expect(resolveActionApprovalRouting({ actionId: answerActionId, spec: getActionSpec(answerActionId),
        input: test.input ?? answer, settings, context }).required).toBe(test.approvals === 1);
    });

    it('answers the stock question through the executor without creating an approval', async () => {
      const approvals: ApprovalRequestV2[] = [];
      const responses: string[] = [];
      const executor = createActionExecutor({
        approvalsCreate: async ({ request }) => { approvals.push(request); return { artifactId: 'answer-approval' }; },
        sessionUserActionAnswer: async ({ sessionId }) => { responses.push(sessionId); return { ok: true }; },
        readActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }),
      });
      const result = await executor.execute(answerActionId, answer, {
        ...ownStep, serverId: 'home', runtimeAccountId: 'owner',
        defaultSessionId: answer.sessionId, actionRequestId: 'answer-request',
      });
      expect(approvals).toEqual([]);
      expect(result).toMatchObject({ ok: true, result: { ok: true } });
      expect(responses).toEqual([answer.sessionId]);
    });

    it.each(['hand', 'runNow'] as const)('follows the ordinary rules whatever a trigger may answer (%s)', (start) => {
      for (const bound of ['match', 'matchDanger', 'other', 'none'] as const) for (const input of [answer, approve]) {
        expect([bound, route(start, bound, 'waived', input)]).toEqual([bound, false]);
        expect([bound, route(start, bound, 'default', input)]).toEqual([bound, true]);
        expect([bound, route(start, bound, 'ask', input)]).toEqual([bound, true]);
      }
    });

    it('lets a trigger answer what its bounds allow, and only that', () => {
      expect(route('trigger', 'match', 'default')).toBe(false);
      expect(route('trigger', 'match', 'default', approve)).toBe(true);
      expect(route('trigger', 'matchDanger', 'default', approve)).toBe(false);
      for (const saved of ['default', 'waived', 'ask'] as const) {
        expect(route('trigger', 'other', saved)).toBe(true);
        expect(route('trigger', 'match', saved, { ...answer, sessionId: 'sess-other' })).toBe(true);
        expect(route('schedule', 'match', saved)).toBe(true);
      }
    });

    it('keeps an Ask somebody chose, also inside the bounds', () => {
      expect(route('trigger', 'match', 'ask')).toBe(true);
      expect(route('trigger', 'matchDanger', 'ask', approve)).toBe(true);
      expect(route('trigger', 'match', 'default', answer, { requiredByPolicy: true })).toBe(true);
      expect(route('trigger', 'match', 'default', answer, { externalRequesterPolicy: { approvalRequired: true } })).toBe(true);
    });

    it('reads the picked profile where the Account asks: its row for an Action replaces the row of the Account', () => {
      const settings = normalizeActionsSettingsV1({ v: 1, actions: { [answerActionId]: { approvalRequiredSurfaces: ['agent'] } } });
      expect(route('trigger', 'match', 'default', answer, { settings })).toBe(false);
      expect(route('trigger', 'other', 'default', answer, { settings })).toBe(true);
    });

    it('decides by the ordinary rules without bounds, but never gives a dangerous answer unasked', () => {
      expect(route('trigger', 'none', 'waived')).toBe(false);
      expect(route('trigger', 'none', 'default')).toBe(true);
      expect(route('trigger', 'none', 'ask')).toBe(true);
      expect(route('trigger', 'none', 'waived', approve)).toBe(true);
    });
  });
});
