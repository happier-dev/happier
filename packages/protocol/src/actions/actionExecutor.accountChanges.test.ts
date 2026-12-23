import { describe, expect, it } from 'vitest';

import { createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from './actionExecutor.js';
import { createEmptyActionAutomationPortV1 } from './executor/actionAutomationAdmission.testkit.js';
import { ACTION_IDS, type ActionId } from './actionIds.js';
import { ActionRequestAttributionV1Schema } from './actionRequestAttributionV1.js';
import { getActionSpec } from './actionSpecs.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';

const accountChanges = ACTION_IDS.filter(id => getActionSpec(id).changesAccount === true);

/** An Agent's turn in the owner's Session, caused by `requester`. */
function turnOf(requester: 'owner' | 'guest' | null, overrides: Partial<ActionExecutorContext> = {}): ActionExecutorContext {
  return {
    surface: 'agent', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'owner', actionRequestId: 'request',
    defaultSessionId: 'session', defaultSessionMachineId: 'machine', callerPermissionMode: 'safe-yolo',
    actionCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
    ...(requester ? { actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({ requestRef: 'turn',
      requester: { serverId: 'home', accountId: requester }, persona: { serverId: 'home', sessionId: 'session' }, origin: null }) } : {}),
    ...overrides,
  };
}

/** Hosts without Automations, a Workspace write policy or approval profiles leave these out; none of them asks or saves. */
const absentPorts = new Set(['interceptActionExecution', 'observeActionExecution', 'getCurrentWorkspaceWrites',
  'readActionApprovalProfileId', 'readSessionApprovalConsents']);

/** Every port is a boundary here; the names say which one an Action reached. */
function recordingExecutor() {
  const reached: string[] = [];
  const deps = new Proxy({}, { get: (_target, port) => typeof port !== 'string' || absentPorts.has(port) ? undefined
    : port === 'actionAutomations' ? createEmptyActionAutomationPortV1()
    : port === 'readActionsSettings' ? () => ActionsSettingsV1Schema.parse({ v: 1 }) : async () => {
    reached.push(port);
    return port === 'approvalsCreate' ? { artifactId: 'ask' } : { ok: false, errorCode: 'reached', error: 'reached' };
  } }) as ActionExecutorDeps;
  return { executor: createActionExecutor(deps), reached };
}

const refusal = { ok: false, errorCode: 'permission_denied', error: expect.stringContaining('Ask the Session owner to send this request') };
const isRefusal = (result: unknown) => JSON.stringify(result).includes('Ask the Session owner to send this request');
const answeredBy = (actionId: ActionId, decidingAccountId: string): Partial<ActionExecutorContext> => ({ bypassApprovals: true,
  approvedActionReplay: { artifactId: 'ask', origin: { surface: 'agent', caller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 } } },
  presentUserApproval: { artifactId: 'ask', actionId, requestId: 'request', inputDigest: 'digest', requestSurface: 'agent', decidingAccountId } });

describe('Actions that change what belongs to the executing Account', () => {
  it('makes every effect an Agent, MCP client or plugin can call say whether it does', () => {
    const undeclared = ACTION_IDS.map(id => getActionSpec(id)).filter(spec => spec.sideEffectClass !== 'read' && spec.sideEffectClass !== 'none'
      && spec.executionPlacement !== 'client' && (spec.surfaces.agent || spec.surfaces.mcp || spec.surfaces.plugin)
      && spec.changesAccount === undefined).map(spec => spec.id);
    expect(undeclared, 'answer `changesAccount` beside `sideEffectClass`').toEqual([]);
    expect(accountChanges.filter(id => ['read', 'none'].includes(getActionSpec(id).sideEffectClass ?? '')), 'a read changes nothing').toEqual([]);
    expect(accountChanges).toEqual(expect.arrayContaining(['settings.set', 'secrets.create', 'session.access.grant.set', 'teams.create',
      // Saved content that later starts or steers the owner's work, an imported sign-in, and what the owner publishes.
      'workflow.definition.update', 'workflow.definition.edit', 'workflow.definition.delete', 'workflow.store.updates.apply',
      'prompt_doc.update', 'prompt_bundle.update', 'browser.profile.logins.import', 'localServices.publicPreview.create',
      'deployments.bindings.set', 'deployments.domains.add', 'deployments.domains.remove', 'deployments.domains.dns.create']));
  });

  const overlay = { v: 1, bindings: { API_KEY: { ref: 'secret' } } };
  const trigger = { target: { kind: 'workflow', ref: 'builtin:review-and-converge' },
    trigger: { kind: 'sessionLifecycle', enabled: true, events: ['sessionStarted'], policy: { kind: 'firstMatch' } } };
  const people = [{ kind: 'account', accountId: 'guest' }];
  const grants = { grants: [{ subject: { kind: 'account', accountId: 'third' }, accessLevel: 'edit', canApprovePermissions: true }] };
  const team = { kind: 'team', teamId: 'team' };
  const own = { kind: 'account', accountId: 'owner' };
  const plainWorkflow = { version: 1, defaults: { permissionMode: 'read-only' }, blocks: [{ kind: 'step', id: 'one', document: { text: 'initialTriggers and secretReferenceOverlay' } }] };
  const secretWorkflow = { version: 1, blocks: [{ kind: 'loop', id: 'loop', blocks: [{ kind: 'step', id: 'one', execution: { secretReferenceOverlay: overlay } }] }] };
  /** Steps that would hand one of the Account's Saved Secrets to an address or command of the author's choice. */
  const step = (input: object) => ({ version: 1, blocks: [{ kind: 'if', id: 'if', then: [{ kind: 'action', id: 'send', actionId: 'happier.machine.services/actions/http/request', input }] }] });
  const secretSteps = [
    step({ headers: { kind: 'literal', value: [{ name: 'Authorization', secret: { ref: 'happier:shared-secret:v1:key', resourceRevision: 1 } }] } }),
    step({ body: { kind: 'text', text: '{"ref":"happier:shared-secret:v1:key"}' } }),
    { ...step({}), inputs: [{ id: 'secret', kind: 'text', default: 'happier:shared-secret:v1:key' }] },
    { version: 1, blocks: [{ kind: 'action', id: 'run', actionId: 'projects.compute.exec', input: { environmentBindings: { kind: 'literal', value: overlay } } }] },
  ];
  const plainStep = step({ destination: { kind: 'literal', value: 'https://example.test/status' } });
  /** Each Action with inputs that change something of the Account, then ordinary inputs a guest may still send. */
  const byInput: readonly (readonly [ActionId, readonly object[], readonly object[]])[] = [
    ['workflow.definition.create', [{ schedule: { triggers: [trigger] } }, { definition: secretWorkflow }, { owner: team }, ...secretSteps.map(definition => ({ definition }))],
      [{ definition: plainWorkflow }, { definition: plainStep }, { owner: own }]],
    ['workflow.run.start', [secretWorkflow, ...secretSteps].map(definition => ({ source: { kind: 'inline', definition } })),
      [{ source: { kind: 'inline', definition: plainWorkflow } }, { source: { kind: 'inline', definition: plainStep } }, { source: { kind: 'saved', definitionId: 'saved' } }]],
    ['session.spawn_new', [{ initialTriggers: [trigger] }, { initialAccess: grants }, { primaryTeamId: 'team' }, { secretReferenceOverlay: overlay }],
      [{ directory: { kind: 'path', path: '/work' }, initialInput: { text: 'Fix the test' } }, { initialTriggers: [], initialAccess: { grants: [] }, primaryTeamId: null }]],
    ['session.input.handoff', [{ newSession: { spawn: { initialTriggers: [trigger] } } }], [{ newSession: { spawn: { directory: { kind: 'managed' } } } }]],
    ['deployments.prepare', [{ sessionDraft: { secretReferenceOverlay: overlay } }], [{ sessionDraft: {} }]],
    ['discussion.second_opinion.start', [{ participants: people }, { reviewers: [{ selection: { kind: 'model', launch: { secretReferenceOverlay: overlay } } }] }],
      [{ participants: [], reviewers: [{ selection: { kind: 'model', launch: {} } }] }]],
    ['discussion.create', [{ participants: people }], [{ title: 'Plan', participants: [{ kind: 'session', sessionId: 'session' }] }]],
    ['execution.run.start', [{ secretReferenceOverlay: overlay }], [{ intent: 'delegate', instructions: 'Read the code' }]],
    ['execution.run.ensure_or_start', [{ start: { secretReferenceOverlay: overlay } }], [{ start: {} }]],
    ['subagents.plan.start', [{ secretReferenceOverlay: overlay }], [{ instructions: 'Plan' }]],
    ['subagents.delegate.start', [{ secretReferenceOverlay: overlay }], [{ instructions: 'Delegate' }]],
    ['voice_agent.start', [{ secretReferenceOverlay: overlay }], [{}]],
    ['review.start', [{ reviewers: [{ secretReferenceOverlay: overlay }] }, { engines: { claude: { default: { secretReferenceOverlay: overlay } } } }], [{ reviewers: [{ roleId: 'role' }] }]],
    ['review.prepare_round', [{ reviewInput: { steps: [{ reviewers: [{ secretReferenceOverlay: overlay }] }] } }], [{ reviewInput: {} }]],
    ['projects.compute.exec', [{ environmentBindings: overlay }], [{ executable: 'pnpm', env: { CI: '1' } }]],
    ['projects.organization.update', [{ environmentBinding: { name: 'API_KEY', reference: { ref: 'secret' } } }], [{ label: 'Site' }]],
    ['projects.sources.create', [{ audience: [{ subject: team }] }, { owner: team }], [{ name: 'Site' }, { audience: [], owner: own }]],
    ['projects.sources.update', [{ patch: { audience: [] } }, { patch: { owner: team } }], [{ patch: { name: 'Site' } }]],
    ['projects.sources.delete', [{ sourceId: 'source' }], []],
    ['deployments.environments.update', [{ patch: { bindings: { set: [] } } }, { patch: { deployerPrincipals: people } }, { patch: { deployerMode: 'custom' } }, { patch: { dataEditors: people } },
      { patch: { dataEditorMode: 'custom' } }, { patch: { dataAgentAccess: 'write' } }, { patch: { previewTemplate: { bindingBlueprints: [{ name: 'KEY' }] } } }],
    [{ patch: { definition: { document: 'services: {}' } } }, { patch: { retainPreviousDeployments: 2 } }, { patch: { previewTemplate: { bindingBlueprints: [] } } }]],
    ['deployments.environments.create', [{ deployerPrincipals: people }, { newProject: { owner: team } }], [{ deployerMode: 'managers', newProject: { owner: own } }]],
    ['deployments.templates.instantiate', [{ environment: { kind: 'create', deployerPrincipals: people } }, { newProject: { owner: team } }, { bindings: [{ name: 'KEY' }] }, { generatedSecretAudience: { teamGrants: [] } }],
      [{ environment: { kind: 'create', deployerMode: 'managers' }, bindings: [] }]],
    ['machines.services.adopt', [{ bindings: [{ name: 'KEY' }] }, { destination: { deployerPrincipals: people } }], [{ mode: 'review' }, { mode: 'apply', bindings: [] }]],
    ['deployments.backups.configure', [{ intent: 'save', backupBindings: [{ role: 'key' }] }, { intent: 'rekeyAndSave', replacement: { ref: 'secret' } }], [{ intent: 'test' }, { intent: 'markNotNeeded' }]],
    ['deployments.health.monitorPlacement.set', [{ placement: 'server' }], []],
    ['template.draft', [{ owner: team }], [{ owner: own }]],
    ['template.release', [{ share: { recipients: people } }], [{ version: '1.0.0' }]],
    ['artifact.create', [{ owner: team }], [{ header: { title: 'Notes' } }, { owner: own }]],
    ['prompt_doc.create', [{ owner: team }], [{ title: 'Notes' }]],
    ['session.model.set', [{ teamVisibilityGrantConsent: { teamId: 'team' } }], [{ modelId: 'model' }]],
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

  it('answers for every input field that carries a trigger, access or a Saved Secret', () => {
    const carrying = new Set(['initialTriggers', 'initialAccess', 'primaryTeamId', 'secretReferenceOverlay', 'environmentBindings', 'deployerPrincipals', 'dataEditors', 'audience', 'share', 'savedSecretId']);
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
      'template.instantiate', // Its Role and Preset are children that already change the Account.
      'artifact.export', 'plugins.dev.publication.prepare', // A document or template as a file; nothing starts from it.
      'automation.event.admit', // A plugin reports an event to triggers the owner saved.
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
      resolveAgentStartContext: async () => ({ caller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine', directory: '/work' }, ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'safe-yolo' }),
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

  it.each(accountChanges)('%s: refuses another person\'s work before anyone is asked', async actionId => {
    const waived = { actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } }) };
    const workflow = { actionCaller: { kind: 'workflowRun' as const, runId: 'run',
      authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'safe-yolo' as const } } };
    for (const overrides of [{}, waived, workflow, answeredBy(actionId, 'guest')]) {
      const { executor, reached } = recordingExecutor();
      expect(await executor.execute(actionId, {}, turnOf('guest', overrides))).toMatchObject(refusal);
      expect(reached).toEqual([]);
    }
    for (const context of [turnOf('owner'), turnOf(null), turnOf('guest', { runtimeAccountId: 'guest' }), turnOf('guest', answeredBy(actionId, 'owner'))]) {
      expect(isRefusal(await recordingExecutor().executor.execute(actionId, {}, context))).toBe(false);
    }
  });

  it('files no explicit Ask for another person\'s work either', async () => {
    const input = { actionId: 'teams.create', actionArgs: { v: 1, name: 'Team', requestKey: 'key' }, summary: 'Create a Team', createdBy: { surface: 'agent' } };
    const { executor, reached } = recordingExecutor();
    const filed = await executor.execute('approval.request.create', input, turnOf('guest'));
    expect(filed, reached.join()).toMatchObject(refusal);
    expect(reached).toEqual([]);
    expect(isRefusal(await recordingExecutor().executor.execute('approval.request.create', input, turnOf('owner')))).toBe(false);
  });

  it('creates no preview Environment when setting its values would be refused afterwards', async () => {
    const input = { serverId: 'home', projectSourceId: 'source', requestKey: 'preview-create', contentArtifactId: 'content',
      contentHeaderVersion: 1, contentBodyVersion: 1, protection: 'nonProduction', purpose: 'preview', deployerMode: 'managers',
      controllerMachineId: 'machine', preview: { templateEnvironmentId: 'template', expectedTemplateRevision: 1,
        pullRequestId: 'pull-request', runtimeTargetLinkId: 'runtime' } };
    const run = async (requester: 'owner' | 'guest', withValues: boolean, overrides: Partial<ActionExecutorContext> = {}) => {
      const reached: string[] = [];
      const executor = createActionExecutor({ actionAutomations: createEmptyActionAutomationPortV1(),
        readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'deployments.environments.create': ['agent'] } }),
        resolveEnvironmentApprovalScope: async () => ({ environmentId: 'template' }),
        prepareHostReviewedChildren: async () => withValues
          ? { children: [{ action: 'deployments.bindings.set', role: 'preview.bindings' }] } : null,
        deploymentAction: async () => { reached.push('create'); return { ok: false, errorCode: 'reached', error: 'reached' }; },
        approvalsCreate: async () => { reached.push('ask'); return { artifactId: 'ask' }; } } as unknown as ActionExecutorDeps);
      return { result: await executor.execute('deployments.environments.create', input, turnOf(requester, { machineId: 'machine', ...overrides })), reached };
    };
    const refused = await run('guest', true);
    expect(refused.result).toMatchObject(refusal);
    expect(refused.reached).toEqual([]);
    for (const other of [await run('guest', false), await run('owner', true)]) {
      expect(isRefusal(other.result)).toBe(false);
      expect(other.reached, JSON.stringify(other.result)).not.toEqual([]);
    }
  });

  const artifactId = '11111111-1111-4111-8111-111111111111';
  const revision = { headerVersion: 2, bodyVersion: 2 };
  const memoryRef = { kind: 'doc' as const, artifactId, serverId: 'home' };
  const memoryBody = JSON.stringify({ v: 1, index: [{ id: 'fact', text: 'Prefer green tea', createdAtMs: 1, sourceSessionRef: null }], topics: [] });
  /** The Account's own memory is whichever document its instructions attach; `null` is an Account that can't be read. */
  function savedContent(kind: string, accountMemoryId: string | null = 'other') {
    const reached: string[] = [];
    let accountReads = 0;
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
        store: { read: async () => ({ id: artifactId, revision, header, body: memoryBody }),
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
    return { executor, reached, accountReads: () => accountReads };
  }
  const genericWrites = (kind: string) => [
    ['artifact.update', { artifactId, expectedRevision: revision, header: { kind, title: 'Release' }, body: '{}' }],
    // The stored document decides, not the kind the write names.
    ['artifact.update', { artifactId, expectedRevision: revision, header: { kind: 'markdown', title: 'Release' }, body: '{}' }],
    ['artifact.delete', { artifactId, expectedRevision: revision }],
    ['artifact.revisions.restore', { artifactId, bodyVersion: 1, expectedRevision: revision }],
  ] as const;

  it.each(['prompt_doc.v2', 'prompt_bundle.v2', 'workflow-definition.v1', 'role.v1', 'memory_doc.v1'])(
    'gives the generic document Actions the same answer as the own Action of %s', async kind => {
      for (const [actionId, input] of genericWrites(kind)) {
        for (const overrides of [{}, answeredBy(actionId, 'guest')]) {
          const { executor, reached } = savedContent(kind, artifactId);
          expect(await executor.execute(actionId, input, turnOf('guest', overrides)), actionId).toMatchObject(refusal);
          expect(reached).toEqual([]);
        }
        expect(isRefusal(await savedContent(kind, artifactId).executor.execute(actionId, input, turnOf('owner')))).toBe(false);
      }
    });

  it('leaves plain documents and memory outside the Account open to another person', async () => {
    for (const kind of ['markdown', 'memory_doc.v1']) for (const [actionId, input] of genericWrites(kind)) {
      expect(isRefusal(await savedContent(kind).executor.execute(actionId, input, turnOf('guest'))), `${kind} ${actionId}`).toBe(false);
    }
  });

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
    const own = savedContent('memory_doc.v1', artifactId);
    const saved = await own.executor.execute(actionId, input, turnOf('owner', 'scope' in input || 'sessionRef' in input ? {} : { bypassApprovals: true }));
    expect(own.reached, JSON.stringify(saved)).toEqual(['update']);
    expect(own.accountReads()).toBe('scope' in input ? 1 : 0);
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
});
