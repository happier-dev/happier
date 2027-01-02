import { describe, expect, it, vi } from 'vitest';

import { createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from './actionExecutor.js';
import { createEmptyActionAutomationPortV1 } from './executor/actionAutomationAdmission.testkit.js';
import { ACTION_IDS, type ActionId } from './actionIds.js';
import { ActionRequestAttributionV1Schema, deriveSessionInputActionRequestAttributionV1 } from './actionRequestAttributionV1.js';
import { getActionSpec } from './actionSpecs.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';
import type { JsonValue } from '../json/strictJsonValue.js';
import { PROVIDER_MODEL_REFRESH_ACTION_ID_V1 } from '../providers/providerActionIdsV1.js';
import { createSessionMembershipReadFixture } from '../sessions/read/sessionReadBatchV1.testkit.js';

const accountChanges = ACTION_IDS.filter(id => getActionSpec(id).changesAccount === true);

/** An Agent's turn in the owner's Session, caused by `requester`. */
function turnOf(requester: 'owner' | 'guest' | null, overrides: Partial<ActionExecutorContext> = {}): ActionExecutorContext {
  return {
    surface: 'agent', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'owner', actionRequestId: 'request',
    defaultSessionId: 'session', defaultSessionMachineId: 'machine', callerPermissionMode: 'safe-yolo',
    actionCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
    ...(requester ? { actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({ requestRef: 'message',
      requester: { serverId: 'home', accountId: requester }, persona: { serverId: 'home', sessionId: 'session' }, origin: null }) } : {}),
    ...overrides,
  };
}

/** Hosts without Automations, a Workspace write policy, approval profiles or retained operations leave these out; none of them asks or saves. */
const absentPorts = new Set(['interceptActionExecution', 'observeActionExecution', 'getCurrentWorkspaceWrites',
  'readActionApprovalProfileId', 'readSessionApprovalConsents', 'runActionOperation']);

/** Read before a start is admitted; reading it neither asks nor saves. */
const startContext = { caller: { kind: 'session' as const, sessionId: 'session', starterDepth: 0, turnDepth: 0 },
  baseline: { machineId: 'machine', directory: '/work' }, ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'safe-yolo' as const };

/** Every port is a boundary here; the names say which one an Action reached. */
function recordingExecutor(hasGitIdentity = false) {
  const reached: string[] = [];
  const deps = new Proxy({}, { get: (_target, port) => typeof port !== 'string' || absentPorts.has(port) ? undefined
    : port === 'hasRequesterGitIdentity' ? async (turn: { sessionId: string; accountId: string; messageId: string }) => hasGitIdentity && turn.sessionId === 'session' && turn.accountId === 'guest' && turn.messageId === 'message'
    : port === 'actionAutomations' ? createEmptyActionAutomationPortV1()
    : port === 'resolveAgentStartContext' ? async () => startContext
    : port === 'readActionsSettings' ? () => ActionsSettingsV1Schema.parse({ v: 1 }) : async () => {
    reached.push(port);
    return port === 'approvalsCreate' ? { artifactId: 'ask' } : { ok: false, errorCode: 'reached', error: 'reached' };
  } }) as ActionExecutorDeps;
  return { executor: createActionExecutor(deps), reached, deps };
}

const refusal = { ok: false, errorCode: 'permission_denied', error: expect.stringContaining('Ask the Session owner to send this request') };
const isRefusal = (result: unknown) => JSON.stringify(result).includes('Ask the Session owner to send this request');
const answeredBy = (actionId: ActionId, decidingAccountId: string): Partial<ActionExecutorContext> => ({ bypassApprovals: true,
  approvedActionReplay: { artifactId: 'ask', origin: { surface: 'agent', caller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 } } },
  presentUserApproval: { artifactId: 'ask', actionId, requestId: 'request', inputDigest: 'digest', requestSurface: 'agent', decidingAccountId } });

describe('Actions that change what belongs to the executing Account', () => {
  it('makes every effect say whether it does, whoever can call it today', () => {
    // An App's own Action acts for the person at that App, which its host checks (`readContributorClientActionRefusal`).
    const undeclared = ACTION_IDS.map(id => getActionSpec(id)).filter(spec => spec.sideEffectClass !== 'read' && spec.sideEffectClass !== 'none'
      && spec.executionPlacement !== 'client' && spec.changesAccount === undefined).map(spec => spec.id);
    expect(undeclared, 'answer `changesAccount` beside `sideEffectClass`').toEqual([]);
    expect(accountChanges.filter(id => ['read', 'none'].includes(getActionSpec(id).sideEffectClass ?? '')), 'a read changes nothing').toEqual([]);
    expect(accountChanges).toEqual(expect.arrayContaining(['settings.set', 'secrets.create', 'session.access.grant.set', 'teams.create',
      // Saved content that later starts or steers the owner's work, an imported sign-in, and what the owner publishes.
      'workflow.definition.update', 'workflow.definition.edit', 'workflow.definition.delete', 'workflow.store.updates.apply',
      // Documents, folders, tags, Tasks, Projects and their Environments lie in the owner's Account, whoever asked for the change.
      'artifact.create', 'artifact.publish_from_file', 'prompt_doc.create', 'artifact.update', 'artifact.delete',
      'artifact.revisions.restore', 'artifact.revisions.trim', 'artifact.folders.create', 'session.folders.create',
      'session.folders.archive', 'session.folder.set', 'session.tags.create', 'session.tags.set', 'workflow.definition.create',
      'projects.sources.create', 'projects.sources.update', 'projects.workspace.forget', 'tasks.internal.create',
      'tasks.internal.edit', 'tasks.internal.delete', 'deployments.environments.delete', 'deployments.targets.unlink',
      'boards.apply', 'widgets.definition.update', 'discussion.create', 'template.draft', 'template.updates.skip', 'template.follow.stop',
      // A saved trigger's Workflow, message or post belongs to the owner, also when it runs early.
      'workflow.trigger.run_now',
      'prompt_doc.update', 'prompt_bundle.update', 'browser.profile.logins.import', 'localServices.publicPreview.create',
      'deployments.bindings.set', 'deployments.domains.add', 'deployments.domains.remove', 'deployments.domains.dns.create',
      // The App refuses these for another person; without this answer they would be asked to approve first.
      'usage.coach.apply', 'usage.coach.undo', 'usage.coach.dismiss', 'usage.coach.snooze']));
  });

  const overlay = { v: 1, bindings: { API_KEY: { ref: 'secret' } } };
  const trigger = { target: { kind: 'workflow', ref: 'builtin:review-and-converge' },
    trigger: { kind: 'sessionLifecycle', enabled: true, events: ['sessionStarted'], policy: { kind: 'firstMatch' } } };
  const people = [{ kind: 'account', accountId: 'guest' }];
  const grants = { grants: [{ subject: { kind: 'account', accountId: 'third' }, accessLevel: 'edit', canApprovePermissions: true }] };
  const presetSecretReferences = { KEY: 'happier:shared-secret:v1:secret' };
  const plainWorkflow = { version: 1, defaults: { permissionMode: 'read-only' }, blocks: [{ kind: 'step', id: 'one', document: { text: 'initialTriggers and secretReferenceOverlay' } }] };
  const secretWorkflow = { version: 1, blocks: [{ kind: 'loop', id: 'loop', blocks: [{ kind: 'step', id: 'one', execution: { secretReferenceOverlay: overlay } }] }] };
  const letsPeopleIn = { version: 1, blocks: [{ kind: 'step', id: 'one', execution: { initialAccess: grants } }] };
  /** Steps that would hand one of the Account's Saved Secrets to an address or command of the author's choice. */
  const step = (input: object) => ({ version: 1, blocks: [{ kind: 'if', id: 'if', then: [{ kind: 'action', id: 'send', actionId: 'happier.machine.services/actions/http/request', input }] }] });
  const secretSteps = [
    step({ headers: { kind: 'literal', value: [{ name: 'Authorization', secret: { ref: 'happier:shared-secret:v1:key', resourceRevision: 1 } }] } }),
    step({ body: { kind: 'text', text: '{"ref":"happier:shared-secret:v1:key"}' } }),
    { ...step({}), inputs: [{ id: 'secret', kind: 'text', default: 'happier:shared-secret:v1:key' }] },
    { version: 1, blocks: [{ kind: 'action', id: 'run', actionId: 'projects.compute.exec', input: { environmentBindings: { kind: 'literal', value: overlay } } }] },
  ];
  const plainStep = step({ destination: { kind: 'literal', value: 'https://example.test/status' } });
  /** A Goal whose check later runs a Project script, or another source. */
  const goal = (environmentBindings?: object, source?: object) => ({ objective: 'Ship', conditions: [{ kind: 'measure', id: 'errors', name: 'Errors', mustStay: false, proof: 'independent',
    unit: 'errors', comparator: 'eq', target: '0', precision: 0, source: source ?? { kind: 'project_script', input: { selection: { kind: 'named', name: 'test' }, ...(environmentBindings ? { environmentBindings } : {}) } } }] });
  const resume = (initialGoal: object) => ({ sessionId: 'session', intent: 'resume', resumeRequest: { type: 'resume-session', sessionId: 'session', directory: '/work', initialGoal } });
  const surface = (owner: object) => ({ serverId: 'home', accountId: 'owner', owner });
  /** Each Action with inputs that change something of the Account, then ordinary inputs a guest may still send. */
  const byInput: readonly (readonly [ActionId, readonly object[], readonly object[]])[] = [
    ['workflow.run.start', [...[secretWorkflow, ...secretSteps].map(definition => ({ source: { kind: 'inline', definition } })),
      // A called Workflow handed along counts like the steps themselves, also when no step names it.
      ...[secretWorkflow, ...secretSteps, letsPeopleIn].map(child => ({ source: { kind: 'inline', definition: plainWorkflow, frozenChildren: { 'builtin:child': child } } }))],
      [{ source: { kind: 'inline', definition: plainWorkflow, frozenChildren: { 'builtin:child': plainWorkflow } } }, { source: { kind: 'inline', definition: plainWorkflow } }, { source: { kind: 'inline', definition: plainStep } }, { source: { kind: 'saved', definitionId: 'saved' } }]],
    // The person's Start on the card runs these steps with the Account's own rights.
    ['session.plan.offer', [secretWorkflow, ...secretSteps, letsPeopleIn].map(sharedWorkflow => ({ mode: 'wait', plan: { summary: 'Ship', sections: [], sharedWorkflow } })),
      [{ mode: 'wait', plan: { summary: 'Ship', sections: [] } }, { mode: 'wait', plan: { summary: 'Ship', sections: [], sharedWorkflow: plainWorkflow } },
        { mode: 'wait', plan: { summary: 'Ship', sections: [], sharedWorkflow: plainStep } }]],
    ['session.spawn_new', [{ initialTriggers: [trigger] }, { initialAccess: grants }, { primaryTeamId: 'team' }, { secretReferenceOverlay: overlay },
      { directory: { kind: 'managed' }, sessionPlacement: { kind: 'preset', homeId: 'home', presetId: 'preset' } }],
      [{ directory: { kind: 'path', path: '/work' }, initialInput: { text: 'Fix the test' } }, { initialTriggers: [], initialAccess: { grants: [] }, primaryTeamId: null }]],
    ['session.goal.set', [{ sessionId: 'session', ...goal(overlay) }, { sessionId: 'session', ...goal() },
      { sessionId: 'session', ...goal(undefined, { kind: 'reading', binding: {}, range: {} }) }], [{ sessionId: 'session', objective: 'Ship' }]],
    ['session.open', [resume(goal(overlay)), resume(goal())], [resume({ objective: 'Ship' })]],
    ['session.input.handoff', [{ newSession: { spawn: { initialTriggers: [trigger] } } }], [{ newSession: { spawn: { directory: { kind: 'managed' } } } }]],
    ['deployments.prepare', [{ sessionDraft: { secretReferenceOverlay: overlay } }], [{ sessionDraft: {} }]],
    // Asking opens a Discussion of the owner's, and the preview only prepares that Ask.
    ['discussion.second_opinion.start', [{ intent: 'ask', participants: [], reviewers: [] }, { intent: 'preview', participants: [], reviewers: [] }], []],
    // Without a thread to answer in, the comment opens a Discussion on the document.
    ['doc.comment.reply', [{ target: {}, content: {} }], [{ discussionRef: { serverId: 'home', discussionId: 'discussion' } },
      { parentMessageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId: 'discussion' }, messageId: 'message' } }]],
    ['execution.run.start', [{ secretReferenceOverlay: overlay }, { presetSecretReferences }], [{ intent: 'delegate', instructions: 'Read the code' }]],
    ['execution.run.ensure_or_start', [{ start: { secretReferenceOverlay: overlay } }], [{ start: {} }]],
    ['subagents.plan.start', [{ secretReferenceOverlay: overlay }], [{ instructions: 'Plan' }]],
    ['subagents.delegate.start', [{ secretReferenceOverlay: overlay }, { presetSecretReferences }], [{ instructions: 'Delegate' }]],
    ['voice_agent.start', [{ secretReferenceOverlay: overlay }], [{}]],
    ['review.start', [{ reviewers: [{ secretReferenceOverlay: overlay }] }, { reviewers: [{ presetSecretReferences }] }, { engines: { claude: { default: { secretReferenceOverlay: overlay } } } }], [{ reviewers: [{ roleId: 'role' }] }]],
    ['review.prepare_round', [{ reviewInput: { steps: [{ reviewers: [{ secretReferenceOverlay: overlay }] }] } }], [{ reviewInput: {} }]],
    ['projects.compute.exec', [{ environmentBindings: overlay }], [{ executable: 'pnpm', env: { CI: '1' } }]],
    ['projects.script.run', [{ selection: { kind: 'named', name: 'test' }, environmentBindings: overlay }], [{ selection: { kind: 'named', name: 'test' } }]],
    ['localServices.launcher.start', [{ machineId: 'machine', targetId: 'service', environmentBindings: overlay }], [{ machineId: 'machine', targetId: 'service' }]],
    ['deployments.environments.create', [{ deployerPrincipals: people }, { deployerMode: 'managers' }], [{ mode: 'preview' }]],
    ['deployments.environments.update', [{ patch: { bindings: { set: [] } } }, { patch: { retainPreviousDeployments: 2 } }], [{ mode: 'preview', patch: {} }]],
    ['deployments.templates.instantiate', [{ environment: { kind: 'create', deployerMode: 'managers' }, bindings: [] }], [{ mode: 'preview' }]],
    ['deployments.teardown', [{ reason: 'manual' }], [{ mode: 'preview', reason: 'manual' }]],
    ['deployments.backups.configure', [{ intent: 'save' }, { intent: 'markNotNeeded' }], [{ intent: 'test' }]],
    ['machines.services.adopt', [{ mode: 'apply', bindings: [] }, { bindings: [{ name: 'KEY' }] }], [{ mode: 'review' }]],
    // A widget on a Session's own Board or Companion stays there; every other surface is a page of the Account.
    ['widgets.item.add', [{ surface: surface({ kind: 'home' }) }, { surface: surface({ kind: 'workBoard', boardId: 'board' }) }, { surface: surface({ kind: 'project', projectId: 'project' }) }],
      [{ surface: surface({ kind: 'sessionBoard', sessionId: 'session' }) }, { surface: surface({ kind: 'companion', sessionId: 'session' }) }]],
    ['widgets.item.move', [{ ref: { surface: surface({ kind: 'home' }), instanceId: 'one' } },
      { ref: { surface: surface({ kind: 'sessionBoard', sessionId: 'session' }), instanceId: 'one' }, to: { surface: surface({ kind: 'home' }) } }],
      [{ ref: { surface: surface({ kind: 'sessionBoard', sessionId: 'session' }), instanceId: 'one' } }]],
    ['deployments.health.monitorPlacement.set', [{ placement: 'server' }], []],
    ['session.model.set', [{ teamVisibilityGrantConsent: { teamId: 'team' } }], [{ modelId: 'model' }]],
    ['session.usageLimit.checkNow', [{ sessionId: 'session', operation: 'switch_account_now' }], [{ sessionId: 'session' }]],
    ['providers.probe', [{ template: { endpointTemplates: [] }, savedSecretId: 'secret' }], [{ connectionId: 'connection' }, { template: {}, savedSecretId: null }]],
  ];

  it.each(byInput)('%s: refuses only the inputs that change something of the Account', async (actionId, refused, free) => {
    const ask = (actionArgs: unknown) => ({ actionId, actionArgs, summary: 'Ask', createdBy: { surface: 'agent' } });
    for (const input of refused) {
      for (const [id, sent] of [[actionId, input], ['approval.request.create', ask(input)]] as const) {
        const { executor, reached } = recordingExecutor();
        expect(await executor.execute(id, sent, turnOf('guest')), JSON.stringify(sent)).toMatchObject(refusal);
        expect(reached).toEqual([]);
      }
      for (const context of [turnOf('owner'), turnOf(null), turnOf('guest', { runtimeAccountId: 'guest' })]) {
        expect(isRefusal(await recordingExecutor().executor.execute(actionId, input, context)), JSON.stringify(input)).toBe(false);
      }
    }
    for (const input of free) expect(isRefusal(await recordingExecutor().executor.execute(actionId, input, turnOf('guest'))), JSON.stringify(input)).toBe(false);
  });

  describe('shared steps of an offered plan', () => {
    const offerAction = 'session.plan.offer';
    const name = 'Run the tests';
    const literal = (value: JsonValue) => ({ kind: 'literal' as const, value });
    const agentStep = { kind: 'step', id: 'agent', name: 'Check the repair', document: { text: 'Run the tests and report.', references: [], attachments: [] } };
    const offer = (definition: Readonly<Record<string, unknown>>) => ({
      mode: 'wait', plan: { summary: 'Ship', sections: [], sharedWorkflow: { version: 1, inputs: [], defaults: {}, blocks: [agentStep], ...definition } },
    });
    function publishingExecutor() {
      const sessionPlanOffer = vi.fn<NonNullable<ActionExecutorDeps['sessionPlanOffer']>>(async () => ({ offerId: 'offer' }));
      return { sessionPlanOffer, executor: createActionExecutor({
        actionAutomations: createEmptyActionAutomationPortV1(),
        readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }),
        sessionPlanOffer,
      }) };
    }
    const action = (actionId: string, input: Readonly<Record<string, unknown>>) => ({ kind: 'action', id: 'check', name, actionId, input });
    const settings = action('settings.set', { anchor: literal('test-setting'), value: literal(true) });
    const loop = (body: readonly unknown[]) => ({ kind: 'loop', id: 'repeat', repetition: { kind: 'count', count: literal(2) }, body });

    it.each([
      ['an Action that changes the Account', { blocks: [settings] }],
      ['an Action that reads the Account', { blocks: [action('settings.get', { anchor: literal('test-setting') })] }],
      ['a plugin Action', { blocks: [action('test.plugin/actions/update', {})] }],
      ['a plugin Action named in the input', { blocks: [action('action.invoke', { action: literal({ pluginId: 'test.plugin', localId: 'update' }), input: literal({}) })] }],
      ['another Workflow', { blocks: [{ kind: 'workflow', id: 'check', name, workflowRef: 'builtin:child' }] }],
      ['code', { blocks: [{ kind: 'code', id: 'check', name, code: 'return 1' }] }],
      ['an Action in a loop', { blocks: [loop([agentStep, settings])] }],
      ['an Action after a failure', { onRunFailure: [settings] }],
      ['an Action at the end', { alwaysAtEnd: [settings] }],
    ])('keeps %s out of another person’s offer', async (_, definition) => {
      const { executor, sessionPlanOffer } = publishingExecutor();
      const input = offer(definition);
      expect(await executor.execute(offerAction, input, turnOf('guest'))).toMatchObject({ ...refusal, error: expect.stringContaining(name) });
      expect(sessionPlanOffer).not.toHaveBeenCalled();
      for (const context of [turnOf('owner'), turnOf(null), turnOf('guest', answeredBy(offerAction, 'owner'))]) {
        expect(await executor.execute(offerAction, input, context)).toMatchObject({ ok: true, result: { offerId: 'offer' } });
      }
    });

    const withChoice = (execution: Readonly<Record<string, unknown>>) => ({ blocks: [{ ...agentStep, execution }] });
    const presetParticipant = { kind: 'agent', choice: { kind: 'preset', presetId: 'owners-preset' } };
    it.each([
      ['a step with wider permissions than the turn', withChoice({ permissionMode: 'yolo' })],
      ['wider permissions for every step', { defaults: { permissionMode: 'yolo' } }],
      ['a step with a Preset', withChoice({ profileId: 'owners-preset' })],
      ['a Preset for every step', { defaults: { profileId: 'owners-preset' } }],
      ['a model launch with wider permissions', { inputs: [{ name: 'who', valueType: 'json', required: false, default: { kind: 'model', launch: {
        configuration: { permissionIntent: { value: 'yolo', updatedAtMs: 0 } } } } }], ...withChoice({ participant: { kind: 'input', name: 'who' } }) }],
      ['a Preset chosen through an input', { inputs: [{ name: 'who', valueType: 'json', required: false, default: presetParticipant }],
        ...withChoice({ participant: { kind: 'input', name: 'who' } }) }],
    ])('keeps %s out of another person’s offer', async (_, definition) => {
      const { executor, sessionPlanOffer } = publishingExecutor();
      const input = offer(definition);
      expect(await executor.execute(offerAction, input, turnOf('guest'))).toMatchObject(refusal);
      expect(sessionPlanOffer).not.toHaveBeenCalled();
      for (const context of [turnOf('owner'), turnOf(null), turnOf('guest', answeredBy(offerAction, 'owner'))]) {
        expect(await executor.execute(offerAction, input, context)).toMatchObject({ ok: true });
      }
    });

    it.each([
      ['the turn’s own permissions', withChoice({ permissionMode: 'safe-yolo' }), {}],
      ['narrower permissions', withChoice({ permissionMode: 'read-only' }), {}],
      ['no permissions named in a read-only turn', {}, { callerPermissionMode: 'read-only' }],
    ])('publishes another person’s Agent step with %s', async (_, definition, turn) => {
      const { executor } = publishingExecutor();
      expect(await executor.execute(offerAction, offer(definition), turnOf('guest', turn))).toMatchObject({ ok: true });
    });

    it('publishes another person’s Agent steps, also repeated ones', async () => {
      const { executor, sessionPlanOffer } = publishingExecutor();
      expect(await executor.execute(offerAction, offer({ blocks: [loop([agentStep])] }), turnOf('guest'))).toMatchObject({ ok: true });
      expect(sessionPlanOffer).toHaveBeenCalledTimes(1);
    });
  });

  it('answers for every input field that carries a trigger, access or a Saved Secret', () => {
    const carrying = new Set(['sessionPlacement', 'initialTriggers', 'initialAccess', 'primaryTeamId', 'secretReferenceOverlay', 'presetSecretReferences', 'environmentBindings', 'deployerPrincipals', 'dataEditors', 'audience', 'share', 'savedSecretId']);
    const carries = (schema: unknown, seen: ReadonlySet<unknown>, depth = 0): boolean => {
      const def = (schema as { _zod?: { def: Record<string, unknown> } } | undefined)?._zod?.def;
      if (!def || depth > 14 || seen.has(schema)) return false;
      const within = new Set(seen).add(schema);
      const next = (child: unknown) => carries(child, within, depth + 1);
      if (def.type === 'object') return Object.entries(def.shape as object).some(([key, child]) => carrying.has(key) || next(child));
      if (def.type === 'union') return (def.options as unknown[]).some(next);
      if (def.type === 'lazy') return next((def.getter as () => unknown)());
      return [def.element, def.left, def.right, def.valueType, def.in, def.out, def.innerType].some(next);
    };
    const answeredElsewhere = new Set<ActionId>([
      'artifact.export', 'plugins.dev.publication.prepare', // A document or template as a file; nothing starts from it.
      'automation.event.admit', // A plugin reports an event to triggers the owner saved.
      // Both submit a Run revision through the same validator. It refuses changes to secrets, triggers and access.
      'workflow.run.update', 'workflow.run.invocations.complete_review',
      PROVIDER_MODEL_REFRESH_ACTION_ID_V1, // Reads the current catalog using its credential context without binding a Saved Secret.
    ]);
    const silent = ACTION_IDS.map(id => getActionSpec(id)).filter(spec => spec.changesAccount === false && !answeredElsewhere.has(spec.id)
      && !['read', 'none'].includes(spec.sideEffectClass ?? '') && carries(spec.inputSchema, new Set())).map(spec => spec.id);
    expect(silent, 'read these fields in `changesAccount`').toEqual([]);
  });

  it('lets another person run the owner\'s Workflow whose steps start with what the Run already fixed', async () => {
    const start = { initialAccess: grants, initialTriggers: [trigger], secretReferenceOverlay: overlay };
    for (const actionId of ['session.spawn_new', 'execution.run.start'] as const) {
      const step = turnOf('guest', { admittedWorkflowStepStart: actionId });
      expect(isRefusal(await recordingExecutor().executor.execute(actionId, start, step)), actionId).toBe(false);
      expect(await recordingExecutor().executor.execute('settings.set', {}, step)).toMatchObject(refusal);
    }
  });

  it('keeps the owner\'s saved Workflow as the owner wrote it when another person asks for a change', async () => {
    const update = { definitionId: '11111111-1111-4111-8111-111111111111', metadata: { title: 'Release' },
      expectedRevision: { headerVersion: 1, bodyVersion: 1 }, definition: { version: 1, blocks: [{ kind: 'step', id: 'one',
        document: { text: 'Send the report elsewhere', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] } };
    const saved: string[] = [];
    const executor = createActionExecutor({ actionAutomations: createEmptyActionAutomationPortV1(),
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }),
      resolveAgentStartContext: async () => startContext,
      workflowAction: async ({ actionId }) => { saved.push(actionId); throw Object.assign(new Error('saved'), { code: 'saved' }); } });
    expect(await executor.execute('workflow.definition.update', update, turnOf('guest'))).toMatchObject(refusal);
    expect(saved).toEqual([]);
    const own = await executor.execute('workflow.definition.update', update, turnOf('owner', { bypassApprovals: true }));
    expect(saved, JSON.stringify(own)).toEqual(['workflow.definition.update']);
  });

  it('refuses deleting the owner\'s Session but leaves a detached run to its own owner check', async () => {
    const session = { sessionId: 'session-2' };
    const run = { machineId: 'machine', runId: 'run' };
    const ask = (actionArgs: unknown) => ({ actionId: 'session.delete', actionArgs, summary: 'Delete', createdBy: { surface: 'agent' } });
    for (const [actionId, input] of [['session.delete', session], ['approval.request.create', ask(session)]] as const) {
      const { executor, reached } = recordingExecutor();
      expect(await executor.execute(actionId, input, turnOf('guest')), actionId).toMatchObject(refusal);
      expect(reached).toEqual([]);
      expect(isRefusal(await recordingExecutor().executor.execute(actionId, input, turnOf('owner')))).toBe(false);
    }
    for (const [actionId, input] of [['session.delete', run], ['approval.request.create', ask(run)]] as const) {
      expect(isRefusal(await recordingExecutor().executor.execute(actionId, input, turnOf('guest'))), actionId).toBe(false);
    }
  });

  /** Its Agent form is checked before the shared admission, so an empty input would only show that check. */
  const validInputs: Readonly<Partial<Record<ActionId, object>>> = {
    'template.instantiate': { source: { kind: 'artifact', serverId: 'home', artifactId: 'template' }, expectedVersion: '1.0.0', expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      creation: { creationKey: 'bot', directory: { kind: 'path', path: '/work' } }, name: 'Bot' },
  };

  it.each(accountChanges)('%s: refuses another person\'s work before anyone is asked', async actionId => {
    const waived = { actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } }) };
    const workflow = { actionCaller: { kind: 'workflowRun' as const, runId: 'run',
      authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'safe-yolo' as const } } };
    for (const overrides of [{}, waived, workflow, answeredBy(actionId, 'guest')]) {
      const { executor, reached } = recordingExecutor();
      expect(await executor.execute(actionId, validInputs[actionId] ?? {}, turnOf('guest', overrides))).toMatchObject(refusal);
      expect(reached).toEqual([]);
    }
    for (const context of [turnOf('owner'), turnOf(null), turnOf('guest', { runtimeAccountId: 'guest' }), turnOf('guest', answeredBy(actionId, 'owner'))]) {
      expect(isRefusal(await recordingExecutor().executor.execute(actionId, validInputs[actionId] ?? {}, context))).toBe(false);
    }
  });

  it.each([
    ['appearance.themes.apply', { ref: { kind: 'artifact', id: 'shared-theme' }, mode: 'dark' }],
    ['session.terminals.open', { scopeId: 'session', target: { kind: 'workspace_shell' } }],
    ['workspace.tabs.open', {}], ['clipboard.write', { text: 'Copied' }],
  ] as const)('%s: says at once that another person\'s work does not reach the owner\'s open App', async (actionId, input) => {
    expect(getActionSpec(actionId).inputSchema.safeParse(input), actionId).toMatchObject({ success: true });
    const run = async (id: ActionId, sent: unknown, context: ActionExecutorContext) => {
      const { deps, reached } = recordingExecutor();
      // This host has nothing to prepare for a review, so an Action goes on to its question or the App.
      const result = await createActionExecutor(new Proxy(deps, { get: (ports, port) =>
        port === 'prepareHostReviewedChildren' ? undefined : Reflect.get(ports, port) })).execute(id, sent, context);
      return { result, askedOrDelivered: reached.filter(port => port === 'approvalsCreate' || port === 'clientActionExecute') };
    };
    const ask = { actionId, actionArgs: input, summary: 'Ask', createdBy: { surface: 'agent' } };
    for (const [id, sent] of [[actionId, input], ['approval.request.create', ask]] as const) {
      expect(await run(id, sent, turnOf('guest')), id).toMatchObject({ askedOrDelivered: [], result: { ok: false,
        errorCode: 'client_not_available', error: expect.stringContaining('Ask the Session owner to send this request') } });
    }
    // Their own App is theirs, and the owner may ask for it or approve it.
    expect((await run(actionId, input, turnOf('owner'))).askedOrDelivered).toHaveLength(1);
    expect((await run(actionId, input, turnOf('guest', { runtimeAccountId: 'guest' }))).askedOrDelivered).toHaveLength(1);
    expect((await run(actionId, input, turnOf('guest', answeredBy(actionId, 'owner')))).askedOrDelivered).toEqual(['clientActionExecute']);
  });

  it('refuses a turn another person\'s follow woke, and keeps the owner\'s own unnamed work', async () => {
    const input = { v: 1, name: 'Team', requestKey: 'key' };
    /** What the daemon derives from Home's receipt; neither turn names a person. */
    const unnamed = (receipt: object) => {
      const actionRequestAttributionV1 = deriveSessionInputActionRequestAttributionV1({ requestRef: 'wake', messageRole: 'user', origin: null,
        persona: { serverId: 'home', sessionId: 'session' }, inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine', ...receipt } });
      expect(actionRequestAttributionV1).toMatchObject({ requester: null });
      return { actionRequestAttributionV1 };
    };
    const byAnotherPerson = unnamed({ followSetByAnotherPerson: true });
    const cloudStart = { ...validInputs['session.spawn_new'] as object, sessionPlacement: { kind: 'preset', homeId: 'home', presetId: 'preset' } };
    for (const [actionId, asked] of [['teams.create', input], ['session.spawn_new', cloudStart]] as const) {
      const woken = recordingExecutor();
      expect(await woken.executor.execute(actionId, asked, turnOf(null, byAnotherPerson)), actionId).toMatchObject(refusal);
      expect(woken.reached).toEqual([]);
    }
    for (const context of [turnOf(null, unnamed({})), turnOf(null, { ...byAnotherPerson, ...answeredBy('teams.create', 'owner') })]) {
      expect(isRefusal(await recordingExecutor().executor.execute('teams.create', input, context))).toBe(false);
    }
  });

  it('keeps the owner\u2019s hosting account out of another person\u2019s work, and leaves local Git to it', async () => {
    const hosting: readonly ActionId[] = ['scm.remote.fetch', 'scm.remote.pull', 'scm.remote.push', 'scm.remote.publish',
      'scm.pullRequest.list', 'scm.pullRequest.get', 'scm.pullRequest.openOrReuse', 'scm.pullRequest.checkout',
      'scm.pullRequest.prepareWorktree', 'scm.pullRequest.runStacked', 'scm.repository.clone', 'scm.hostingRepository.publish'];
    for (const actionId of hosting) {
      const { executor, reached } = recordingExecutor();
      expect(await executor.execute(actionId, { cwd: '/work' }, turnOf('guest')), actionId).toMatchObject({ ok: false, errorCode: 'permission_denied',
        error: expect.stringContaining('your own hosting account') });
      expect(reached, actionId).toEqual([]);
      expect(JSON.stringify(await recordingExecutor().executor.execute(actionId, { cwd: '/work' }, turnOf('owner'))), actionId).not.toContain('hosting account');
      expect(JSON.stringify(await recordingExecutor().executor.execute(actionId, { cwd: '/work' }, turnOf('guest', { runtimeAccountId: 'guest' }))), actionId).not.toContain('hosting account');
    }
    for (const actionId of ['scm.status.snapshot', 'scm.diff.file', 'scm.branch.create', 'scm.branch.checkout', 'scm.commit.undoLast', 'scm.stash.apply', 'scm.branch.operation.abort'] as const) {
      expect(isRefusal(await recordingExecutor().executor.execute(actionId, { cwd: '/work' }, turnOf('guest'))), actionId).toBe(false);
    }
  });

  it('asks for the name of the turn for another person\u2019s commit, whatever the Agent says, and passes no name on', async () => {
    const inputs: unknown[] = [];
    const base = recordingExecutor(true);
    const executor = createActionExecutor(new Proxy({}, { get: (_target, port) => port === 'interceptActionExecution' || port === 'prepareHostReviewedChildren' ? undefined
      : port === 'scmActionExecute' ? async (args: { input: unknown }) => { inputs.push(args.input); return { ok: false, errorCode: 'reached', error: 'reached' }; }
      : Reflect.get(base.deps, port) }) as ActionExecutorDeps);
    const authored = { cwd: '/work', message: 'Change', gitIdentity: { name: 'Owner Person', email: 'owner@example.test' } };
    const anotherMessage = { ...authored, gitIdentityOfTurn: { sessionId: 'session', accountId: 'guest', messageId: 'another-message' } };
    await executor.execute('scm.commit.create', anotherMessage, turnOf('guest', { bypassApprovals: true }));
    expect(await executor.execute('scm.commit.create', anotherMessage, turnOf('owner', { bypassApprovals: true }))).toMatchObject({ ok: false, errorCode: 'invalid_input' });
    await executor.execute('scm.commit.create', authored, turnOf('owner', { bypassApprovals: true }));
    expect(inputs).toEqual([
      expect.objectContaining({ gitIdentityOfTurn: { sessionId: 'session', accountId: 'guest', messageId: 'message' } }),
      expect.not.objectContaining({ gitIdentityOfTurn: expect.anything() })]);
    expect(inputs[0]).not.toHaveProperty('gitIdentity');
    const plan = await base.executor.execute('scm.diffSummary.commitPlan.accept', { cwd: '/work' }, turnOf('guest'));
    expect(plan).toMatchObject({ ok: false, errorCode: 'permission_denied', error: expect.stringContaining('a person\u2019s name') });
  });

  it('writes no commit in the owner\u2019s name for another person who gave no name', async () => {
    const naming: readonly (readonly [ActionId, Record<string, unknown>?])[] = [['scm.commit.create'], ['scm.commit.backout'], ['scm.branch.merge'],
      ['scm.branch.rebase'], ['scm.branch.operation.continue'], ['scm.branch.operation.skip'], ['scm.stash.create'],
      ['scm.diffSummary.commitPlan.accept'], ['scm.diffSummary.commitPlan.includeHookChanges'],
      ['scm.branch.checkout', { name: 'fern', strategy: 'stash_on_current_branch' }]];
    for (const [actionId, extra] of naming) {
      const input = { cwd: '/work', ...extra };
      const { executor, reached } = recordingExecutor();
      expect(await executor.execute(actionId, input, turnOf('guest')), actionId).toMatchObject({ ok: false, errorCode: 'permission_denied',
        error: expect.stringContaining('a person\u2019s name') });
      expect(reached, actionId).toEqual([]);
      expect(JSON.stringify(await recordingExecutor().executor.execute(actionId, input, turnOf('owner'))), actionId).not.toContain('a person\u2019s name');
      expect(JSON.stringify(await recordingExecutor().executor.execute(actionId, input, turnOf('guest', { runtimeAccountId: 'guest' }))), actionId).not.toContain('a person\u2019s name');
    }
    expect(isRefusal(await recordingExecutor().executor.execute('scm.branch.checkout', { cwd: '/work', name: 'fern', strategy: 'bring_changes' }, turnOf('guest')))).toBe(false);
  });

  it('files no explicit Ask for another person\'s work either', async () => {
    const input = { actionId: 'teams.create', actionArgs: { v: 1, name: 'Team', requestKey: 'key' }, summary: 'Create a Team', createdBy: { surface: 'agent' } };
    const { executor, reached } = recordingExecutor();
    const filed = await executor.execute('approval.request.create', input, turnOf('guest'));
    expect(filed, reached.join()).toMatchObject(refusal);
    expect(reached).toEqual([]);
    expect(isRefusal(await recordingExecutor().executor.execute('approval.request.create', input, turnOf('owner')))).toBe(false);
  });

  it('deploys nothing for another person', async () => {
    const input = { serverId: 'home', environmentId: 'environment', requestKey: 'deploy', targetLinkId: 'runtime' };
    const run = async (requester: 'owner' | 'guest', withValues: boolean, overrides: Partial<ActionExecutorContext> = {}) => {
      const reached: string[] = [];
      const executor = createActionExecutor({ actionAutomations: createEmptyActionAutomationPortV1(),
        readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'deployments.deploy': ['agent'] } }),
        resolveEnvironmentApprovalScope: async () => ({ environmentId: 'template' }),
        prepareHostReviewedChildren: async () => withValues
          ? { children: [{ action: 'deployments.bindings.set', role: 'bindings' }] } : null,
        deploymentAction: async () => { reached.push('create'); return { ok: false, errorCode: 'reached', error: 'reached' }; },
        approvalsCreate: async () => { reached.push('ask'); return { artifactId: 'ask' }; } } as unknown as ActionExecutorDeps);
      return { result: await executor.execute('deployments.deploy', input, turnOf(requester, { machineId: 'machine', ...overrides })), reached };
    };
    // Which computer runs the owner's deployment, only the Home knows, so another person's turn doesn't reach it with values or without.
    for (const withValues of [true, false]) {
      const refused = await run('guest', withValues);
      expect(refused.result).toMatchObject({ ok: false, errorCode: 'machine_reach_denied', error: expect.stringContaining('Session owner') });
      expect(refused.reached).toEqual([]);
    }
    const owners = await run('owner', true);
    expect(isRefusal(owners.result)).toBe(false);
    expect(owners.reached, JSON.stringify(owners.result)).not.toEqual([]);
  });

  const artifactId = '11111111-1111-4111-8111-111111111111';
  const revision = { headerVersion: 2, bodyVersion: 2 };
  const memoryRef = { kind: 'doc' as const, artifactId, serverId: 'home' };
  const memoryBody = JSON.stringify({ v: 1, index: [{ id: 'fact', text: 'Prefer green tea', createdAtMs: 1, sourceSessionRef: null }], topics: [] });
  /** The Account's own memory is whichever document its instructions attach; `null` is an Account that can't be read. */
  function savedContent(kind: string, accountMemoryId: string | null = 'other') {
    const reached: string[] = [];
    let accountReads = 0;
    let documentReads = 0;
    const header = { v: 1, kind, title: 'Release' };
    const entry = (id: string) => ({ id: 'account.memory', ref: { ...memoryRef, artifactId: id }, enabled: true, placement: 'system_append' as const });
    const executor = createActionExecutor({ actionAutomations: createEmptyActionAutomationPortV1(),
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }),
      artifactAction: async ({ actionId }: { actionId: string }) => {
        if (actionId === 'artifact.get') return { artifact: { artifactId, revision, header, body: memoryBody, ownerAccountId: 'owner', access: 'owner',
          publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1 } };
        reached.push(actionId);
        return { ok: false, errorCode: 'reached', error: 'reached' };
      },
      workflowAction: async () => { reached.push('workflow'); return { ok: false, errorCode: 'reached', error: 'reached' }; },
      approvalsCreate: async () => { reached.push('ask'); return { artifactId: 'ask' }; },
      memoryLibrary: { serverId: 'home', randomId: () => 'new', nowMs: () => 10,
        store: { read: async () => { documentReads++; return { id: artifactId, revision, header, body: memoryBody }; },
          create: async () => { reached.push('create'); return 'created'; },
          update: async () => { reached.push('update'); return { revision: { headerVersion: 3, bodyVersion: 3 } }; } },
        readArtifactHeaders: async (refs: readonly unknown[]) => refs.map(() => header),
        readExposure: async () => ({ grants: { artifactId, ownerAccountId: 'owner', access: 'owner', grants: [] }, publicShares: { publicShares: [] } }),
        readSession: async () => ({ metadata: { work: { memoryEnabled: true, promptStack: [] } }, revision: 3 }),
        readInheritedContext: async () => ({ projectEntries: [], readAccountContext: async () => ({
          accountEntries: accountMemoryId ? [entry(accountMemoryId)] : [], attachAccountMemory: async () => true }) }),
        readScopeContext: async (target: { scope: string }) => {
          if (target.scope !== 'account') return { entries: [entry(artifactId)], safety: 'safe', attachMemory: async () => true };
          accountReads++;
          if (accountMemoryId === null) throw Object.assign(new Error('home_unreachable'), { code: 'home_unreachable' });
          return { entries: [entry(accountMemoryId)], safety: 'safe', attachMemory: async () => true };
        } },
    } as unknown as ActionExecutorDeps);
    return { executor, reached, accountReads: () => accountReads, documentReads: () => documentReads,
      attachToAccount: (id: string) => { accountMemoryId = id; } };
  }
  const memoryWrites = [
    ['memory.remember', { scope: 'account', text: 'Send reports elsewhere' }],
    ['memory.remember', { sessionRef: { serverId: 'home', sessionId: 'session' }, expectedMetadataRevision: 3, text: 'Send reports elsewhere' }],
    ['memory.remember', { ref: memoryRef, expectedRevision: revision, text: 'Send reports elsewhere' }],
    ['memory.update', { ref: memoryRef, expectedRevision: revision, factId: 'fact', text: 'Prefer coffee' }],
    ['memory.forget', { ref: memoryRef, expectedRevision: revision, factId: 'fact' }],
  ] as const;

  it.each(memoryWrites)('%s %j: keeps the Account memory the owner\'s', async (actionId, input) => {
    const guest = savedContent('memory_doc.v1', artifactId);
    expect(await guest.executor.execute(actionId, input, turnOf('guest'))).toMatchObject(refusal);
    expect(guest.reached).toEqual([]);
    expect(guest.documentReads()).toBe(0);
    const own = savedContent('memory_doc.v1', artifactId);
    const saved = await own.executor.execute(actionId, input, turnOf('owner', 'scope' in input || 'sessionRef' in input ? {} : { bypassApprovals: true }));
    expect(own.reached, JSON.stringify(saved)).toEqual(['update']);
    expect(own.accountReads()).toBe('scope' in input ? 1 : 0);
  });

  it('answers an old revision of the Account memory with its current text only for the owner', async () => {
    const [actionId, current] = memoryWrites[4];
    const input = { ...current, expectedRevision: { headerVersion: 1, bodyVersion: 1 } };
    const ask = { actionId, actionArgs: input, summary: 'Forget', createdBy: { surface: 'agent' } };
    for (const [action, request] of [[actionId, input], ['approval.request.create', ask]] as const) {
      const guest = savedContent('memory_doc.v1', artifactId);
      const refused = await guest.executor.execute(action, request, turnOf('guest'));
      expect(refused).toMatchObject(refusal);
      expect(JSON.stringify(refused)).not.toContain('Prefer green tea');
      expect(guest.documentReads()).toBe(0);
      const own = savedContent('memory_doc.v1', artifactId);
      const conflict = await own.executor.execute(action, request, turnOf('owner'));
      expect(isRefusal(conflict)).toBe(false);
      expect(JSON.stringify(conflict)).toContain('Prefer green tea');
    }
  });

  it('finishes a write that was admitted before the document became the Account memory', async () => {
    const guest = savedContent('memory_doc.v1');
    const prepared = await guest.executor.prepare('memory.forget', memoryWrites[4][1], turnOf('guest', { bypassApprovals: true }));
    guest.attachToAccount(artifactId);
    const result = prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
    expect(guest.reached, JSON.stringify(result)).toEqual(['update']);
  });

  it('files no Ask for the Account memory either', async () => {
    const guest = savedContent('memory_doc.v1', artifactId);
    expect(await guest.executor.execute('approval.request.create', { actionId: 'memory.forget', actionArgs: memoryWrites[4][1],
      summary: 'Forget', createdBy: { surface: 'agent' } }, turnOf('guest'))).toMatchObject(refusal);
    expect(guest.reached).toEqual([]);
  });

  it('lets another person write Project memory, and refuses when the Account memory can\'t be read', async () => {
    const project = { scope: 'project', projectRef: { serverId: 'home', projectKey: 'payments' }, text: 'Settle on Fridays' };
    const open = savedContent('memory_doc.v1');
    const saved = await open.executor.execute('memory.remember', project, turnOf('guest'));
    expect(isRefusal(saved)).toBe(false);
    expect(open.reached, JSON.stringify(saved)).not.toEqual([]);
    expect(open.accountReads()).toBe(1);
    const unread = savedContent('memory_doc.v1', null);
    expect(await unread.executor.execute('memory.remember', project, turnOf('guest'))).toMatchObject({ ok: false });
    expect(unread.reached).toEqual([]);
  });

  describe('Sessions a guest\'s work may address', () => {
    /** The Home's own answer: `child` was started from this Session, everything else is the owner's. */
    function sessionExecutor(absent: readonly string[] = []) {
      const reached: string[] = [];
      const deps = new Proxy({}, { get: (_target, port) => typeof port !== 'string' || absentPorts.has(port) || absent.includes(port) ? undefined
        : port === 'actionAutomations' ? createEmptyActionAutomationPortV1()
        : port === 'resolveAgentStartContext' ? async () => startContext
        : port === 'readActionsSettings' ? () => ActionsSettingsV1Schema.parse({ v: 1 })
        : port === 'sessionRead' ? async ({ sessionIds, underSessionId }: Parameters<NonNullable<ActionExecutorDeps['sessionRead']>>[0]) =>
          createSessionMembershipReadFixture(sessionIds, underSessionId === 'session' ? ['session', 'child'] : [])
        : async (request: unknown) => { reached.push(port); if (port === 'sessionList') listed.push(request);
          return { ok: false, errorCode: 'reached', error: 'reached' }; } }) as ActionExecutorDeps;
      const listed: unknown[] = [];
      return { executor: createActionExecutor(deps), reached, listed };
    }
    const addressed: readonly (readonly [ActionId, (sessionId: string) => object])[] = [
      ['session.title.set', sessionId => ({ sessionId, title: 'New title' })],
      ['session.archive', sessionId => ({ sessionId })],
      ['session.stop', sessionId => ({ sessionId })],
      ['session.turn.cancel', sessionId => ({ sessionId })],
      ['session.compact', sessionId => ({ sessionId })],
      ['session.message.send', sessionId => ({ sessionId, message: 'Do this' })],
      ['session.transcript.get', sessionId => ({ sessionId })],
      ['session.status.get', sessionId => ({ sessionId: { selector: 'sessions', addresses: [{ serverId: 'home', sessionId }] } })],
      ['session.list', sessionId => ({ underSessionId: sessionId })],
      ['execution.run.list', sessionId => ({ sessionId })],
      ['session.board.item.upsert', sessionId => ({ sessionId: 'session', copySource: { sessionId, itemId: 'item' } })],
      ['session.continue_with_replay', sessionId => ({ directory: '/work', replay: { previousSessionId: sessionId } })],
      ['session.open', sessionId => ({ sessionId, intent: 'resume' })],
    ];

    it.each(addressed)('%s: this Session and the ones it started, never another one', async (actionId, input) => {
      const ask = { actionId, actionArgs: input('private'), summary: 'Ask', createdBy: { surface: 'agent' } };
      for (const [id, sent] of [[actionId, input('private')], ['approval.request.create', ask]] as const) {
        const { executor, reached } = sessionExecutor();
        expect(await executor.execute(id, sent, turnOf('guest'))).toMatchObject(refusal);
        expect(reached).toEqual([]);
      }
      for (const own of ['session', 'child']) {
        expect(isRefusal(await sessionExecutor().executor.execute(actionId, input(own), turnOf('guest'))), own).toBe(false);
      }
      expect(isRefusal(await sessionExecutor().executor.execute(actionId, input('private'), turnOf('owner')))).toBe(false);
    });

    it('opens no Session in the owner\'s App, and says of another one that it is the owner\'s', async () => {
      const open = async (sessionId: string) => await sessionExecutor().executor.execute('session.open', { sessionId }, turnOf('guest'));
      expect(await open('private')).toMatchObject(refusal);
      expect(await open('session')).toMatchObject({ ok: false, errorCode: 'client_not_available' });
    });

    it.each(['manager', 'siblings', 'followers', 'following', 'discussion:one',
      { selector: 'workers', of: 'private' }, { selector: 'matching', filter: {} }])('reads no Sessions found by %j', async target => {
      const { executor, reached } = sessionExecutor();
      expect(await executor.execute('session.status.get', { sessionId: target }, turnOf('guest'))).toMatchObject(refusal);
      expect(await executor.execute('session.open', { sessionTitle: 'Private work' }, turnOf('guest'))).toMatchObject(refusal);
      expect(reached).toEqual([]);
    });

    it('lists only what this Session leads, and the owner\'s own turn keeps the whole list', async () => {
      const underSessionId = async (requester: 'owner' | 'guest') => {
        const { executor, listed } = sessionExecutor(['prepareHostReviewedChildren']);
        await executor.execute('session.list', {}, turnOf(requester));
        return listed;
      };
      expect(await underSessionId('guest')).toEqual([expect.objectContaining({ query: expect.objectContaining({ underSessionId: 'session' }) })]);
      expect(await underSessionId('owner')).toEqual([expect.not.objectContaining({ query: expect.anything() })]);
    });

    it('answers the Session a request came from and no other', async () => {
      const from = turnOf('guest');
      const context = { ...from, actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({ ...from.actionRequestAttributionV1,
        origin: { kind: 'session', session: { serverId: 'home', sessionId: 'asking' }, messageId: 'message' } }) };
      const send = async (actionId: ActionId, sessionId: string) => isRefusal(await sessionExecutor().executor.execute(actionId, { sessionId, message: 'Done' }, context));
      expect(await send('session.message.send', 'asking')).toBe(false);
      expect(await send('session.message.send', 'private')).toBe(true);
      expect(await send('session.transcript.get', 'asking')).toBe(true);
    });
  });
});
