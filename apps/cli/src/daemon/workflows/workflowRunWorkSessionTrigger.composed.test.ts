import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { createWorkflowActionExecutor } from '@happier-dev/protocol/actions/executor/workflowAccountActions';
import { createAccountWorkflowTriggerActions } from '@happier-dev/protocol/actions/executor/workflowTriggerAccountHost';
import { DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '@happier-dev/protocol/account/settings/sessionAgentStartAllowListsV1';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { parseWorkflowStoredContentEnvelopeV1, sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1, openWorkflowProgressStoredEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { DurableWorkflowCoordinatorStore } from './production';
import { createWorkflowCoordinator } from './coordinator';
import { createProductionWorkflowSessionStepExecutor, createWorkflowSessionStepExecutor } from './sessionStepExecutor';
import { createWorkflowActionAdmissionReader } from './workflowActionAdmission';
import { createWorkflowActionContextResolver, readWorkflowActionPolicyContext } from './workflowActionContext';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

const machineId = 'machine-1', accountId = 'account-1', serverId = 'home', runId = '34343434-3434-4434-8434-343434343434';
const directory = '/repo', rootId = 'root';
const project = { machineId, directory };
const started = 'session-started-by-run', named = 'session-named-at-start', origin = 'session-origin', foreign = 'session-of-other-work';
const witness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
const encryption = { witness, runCrypto: { mode: 'plain' as const } };
const unexpected = async (): Promise<never> => { throw new Error('unexpected'); };
const literal = (value: unknown) => ({ kind: 'literal', value });
const agentStartPolicySnapshot = { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 4, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 };
const effects = { resolveTargetAvailability: async () => true,
  resolveSessionTarget: async (value: unknown) => typeof value === 'object' && value && 'sessionId' in value
    ? { address: { serverId, sessionId: String(value.sessionId) }, machineId } : null,
  readActionContract: async (id: string) => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) };

type Scenario = Readonly<{
  /** Where the work step runs: a Session the Run starts, or one the person named for it. */
  work?: 'started' | 'named';
  /** Where the watch step takes its Session from. */
  watch?: 'the work step' | 'what the Agent said' | Readonly<{ sessionId: string }>;
  originSessionId?: string;
  ask?: true;
  followUpPermission?: string;
  /** What the Agent answers in the work step. */
  answer?: string;
}>;

async function setUp({ work = 'started', watch = 'the work step', originSessionId, ask, followUpPermission = 'read-only', answer = 'Fixed' }: Scenario) {
  const followUp = { version: 1, inputs: [], defaults: { conversation: { kind: 'origin_session' } }, blocks: [{ kind: 'step', id: 'check',
    execution: { permissionMode: followUpPermission }, document: { text: 'Look at the failed check', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] };
  const definition = WorkflowDefinitionV1Schema.parse({ version: 1,
    inputs: work === 'named' ? [{ name: 'who', valueType: 'json', required: true, inputType: { hostType: 'agentParticipant' } }] : [],
    defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
    blocks: [
      { kind: 'step', id: 'work', ...(work === 'named' ? { execution: { participant: { kind: 'input', name: 'who' } } }
        : { execution: { conversation: { kind: 'fresh' } } }),
        document: { text: 'Fix it', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
      { kind: 'action', id: 'watch', actionId: 'workflow.trigger.add', input: {
        lifetimeSession: { kind: 'object', fields: { sessionId: watch === 'the work step'
          ? { kind: 'session', producer: { blockId: 'work', scope: { kind: 'current' } }, field: 'sessionId' }
          : watch === 'what the Agent said' ? { kind: 'result', producer: { blockId: 'work', scope: { kind: 'current' } } } : literal(watch.sessionId) } },
        target: literal({ kind: 'inline', definition: followUp }),
        trigger: literal({ kind: 'ciFailed', enabled: true, pullRequest: { repository: 'acme/app', number: 42 } }) } },
    ] });
  const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition, admission: { kind: 'user' }, effects, context: {
    source: { kind: 'inline' }, inputs: work === 'named' ? { who: { kind: 'session', session: { serverId, sessionId: named } } } : {}, machineId, executionTarget: { kind: 'session' },
    workspaceTarget: { project: { ...project, checkoutRootPath: directory } },
    origin: { kind: 'direct', ...(originSessionId ? { originSessionId } : {}),
      authenticatedStarterV1: { requestRef: 'start', requester: { serverId, accountId } } },
    authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } } as never);
  if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
  const { snapshot } = accepted;
  const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' }, state: 'claimed',
    acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: snapshot })) });
  await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: 'checkpoint',
    rootInvocation: { id: rootId, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] }, blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId } })) } });

  // Home's trigger rows, its approval rows and the Agent's Sessions are the boundaries.
  const rows = new Map<string, ReturnType<typeof AutomationDefinitionDetailSchema.parse>>();
  const attached: unknown[] = [];
  let ids = 0;
  let approval: ApprovalRequestV2 | undefined;
  let cards = 0;
  const failures: unknown[] = [];
  /** One daemon process: nothing of it is left when the next one is built. */
  const daemon = (nativeAccountId = accountId) => {
    const readAdmission = createWorkflowActionAdmissionReader({ nativeAccountId, storage, resolveEncryption: async () => ({ kind: 'available', witness }) as never });
    const resolveContext = createWorkflowActionContextResolver(async () => ({ effects, agentStartPolicySnapshot }) as never);
    const resolveAgentStartContext = async (context: any) => {
      const admission = context.approvedActionReplay && context.actionCaller?.kind === 'workflowRun'
        ? await readAdmission({ runId: context.actionCaller.runId, context, phase: 'approval_replay' }) : null;
      return admission ? (await readWorkflowActionPolicyContext({ admission, context, phase: 'approval_replay', resolveContext }))?.agentStartContext ?? null : null;
    };
    const triggers = createAccountWorkflowTriggerActions({ randomBytes: n => new Uint8Array(randomBytes(n)),
      newId: () => `${String(++ids).padStart(8, '0')}-1111-4111-8111-111111111111`, resolveAgentStartContext,
      resolveEncryption: async () => ({ kind: 'available', witness, writePolicy: admitAccountWritePolicy({ mode: 'plain' }) }),
      resolveWorkflow: unexpected, resolveMaterializer: async () => ({ effects, agentStartPolicySnapshot }) as never,
      resolveSession: async () => ({ project, nativeGoalOwner: false }),
      pullRequests: { listLinks: async () => [], attach: async input => { attached.push(input); }, removeTrigger: async () => {} },
      automations: { delete: unexpected, get: async id => rows.get(id) ?? null, reconcile: unexpected,
        list: async () => ({ automations: [...rows.values()], nextCursor: null }), listDetails: async () => ({ automations: [...rows.values()], nextCursor: null }),
        create: async ({ automationId, ...created }) => {
          const row = AutomationDefinitionDetailSchema.parse({ ...created, id: automationId, description: created.description ?? null, templateVersion: 1,
            lastRunAt: null, targetType: null, existingSessionId: null, createdAt: 1, updatedAt: 1,
            assignments: created.assignments?.map(assignment => ({ ...assignment, updatedAt: 1, priority: 0 })) ?? [],
            triggers: created.triggers.map(({ triggerId, trigger }: any) => ({ kind: trigger.kind, id: triggerId, revision: 0, enabled: trigger.enabled,
              createdAt: 1, updatedAt: 1, sourceSessionId: created.scopeSessionId,
              triggerDefinitionEnvelope: JSON.stringify(trigger.triggerDefinitionEnvelope ?? sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
                binding: { v: 1, automationId, triggerId, triggerRevision: 0, triggerKind: trigger.kind } as never,
                definition: { kind: trigger.kind, pullRequest: trigger.pullRequest } })) })) });
          rows.set(row.id, row);
          return row;
        } } as never });
    const workflowAction = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions: {} as never, runs: {} as never, triggers });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), resolveAgentStartContext,
      workflowAction: Object.assign(async (args: any) => {
        const result: any = await workflowAction(args);
        if (result?.ok === false) failures.push(result);
        return result;
      }, workflowAction) as never,
      isApprovalExecutionOriginCurrent: async () => true,
      approvalsCreate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); cards++; return { artifactId: 'watch-approval' }; },
      approvalsGet: async () => approval ?? null,
      approvalsUpdate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, ...(ask ? { actions: { 'workflow.trigger.add': { approvalRequiredSurfaces: ['agent'] } } }
        : { approvalWaivedSurfaces: { 'workflow.trigger.add': ['agent'] } }) }) });
    const run = async (stopAfter?: string) => {
      const store = await DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0, rootRecordId: rootId, revision: storage.run().revision, encryption, storage,
        checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: String(storage.rows().length), frontier: { nextBlockOrdinal: 0, paused: false } } });
      const stop = new AbortController();
      const credentials = { token: 'token', encryption: null };
      const sessionInput = { enqueue: async () => ({ status: 'accepted' as const, localId: 'input-1' }),
        observe: async ({ sessionId, localId, onInputMaterialized }: any) => {
          await onInputMaterialized?.(1);
          return { ok: true, sessionId, localId, result: { kind: 'final_text', text: answer } };
        } };
      const coordinator = createWorkflowCoordinator({ store, rootInvocationRecordId: rootId, serverId,
        resolveWorkspace: async () => ({ ok: true, workspace: { ...project, checkoutRootPath: directory } }),
        executeStep: work === 'started' ? createProductionWorkflowSessionStepExecutor({ credentials, machineId, sessionInput,
          machineAdmissionTransport: async () => ({ status: 'accepted' as const, localId: 'input-1' }),
          createFreshConversation: async () => ({ sessionId: started, machineId, directory }),
          resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null, resolveExistingSessionConversation: unexpected } as never)
          // Waking a Session that already exists goes through its own computer; the step and its row stay the real ones.
          : createWorkflowSessionStepExecutor({ credentials, sessionInput,
            prepareConversation: async ({ execution: { conversation } }: any) => ({ kind: 'workflow_session_conversation' as const,
              existing: { sessionId: conversation.sessionId, machineId, directory } }),
            materializeConversation: async ({ existing }: any) => ({ sessionId: existing.sessionId,
              machineAdmissionTransport: async () => ({ status: 'accepted' as const, localId: 'input-1' }) }) } as never),
        action: { executor, observeRun: unexpected, buildContext: async input => {
          if (stopAfter) { stop.abort(); throw new Error('daemon stopped'); }
          return { ...await resolveContext(input as never), serverId, serverIdentityId: serverId, runtimeAccountId: accountId };
        } } });
      return coordinator.run({ ...snapshot, runId, signal: stop.signal, ...(originSessionId ? { originSessionId } : {}) } as never);
    };
    const decide = () => executor.execute('approval.request.decide', { artifactId: 'watch-approval', decision: 'approve' },
      { surface: 'ui', authority: 'present_user', serverId, serverIdentityId: serverId, runtimeAccountId: accountId });
    /** The question's answer where the Run stays the caller: `actionExecutor` rebuilds this context from the stored question. */
    const replay = () => {
      const origin = approval?.executionOriginV1;
      if (!approval || !origin) throw new Error('No question was stored');
      return executor.execute('workflow.trigger.add', approval.actionArgs, { surface: 'agent', authority: origin.authority, serverId, serverIdentityId: serverId,
        runtimeAccountId: accountId, actionCaller: origin.caller, actionRequestId: origin.requestId, executionRunWorkflowRunId: runId,
        sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, bypassApprovals: true, approvedActionReplay: { artifactId: 'watch-approval' } } as never);
    };
    return { run, decide, replay };
  };
  const watchStep = () => storage.rows().map(row => {
    const { index } = row;
    const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: index.id,
      sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt },
      envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope) });
    return opened.kind === 'available' ? { lifecycle: index.lifecycle, blockId: opened.content.invocationPath.blockId, reason: opened.content.reason?.code } : undefined;
  }).filter(row => row?.blockId === 'watch').at(-1);
  return { daemon, storage, attached, failures, watchStep, cards: () => cards, approval: () => approval,
    watches: () => [...rows.values()].map(row => ({ sessionId: row.scopeSessionId, kinds: row.triggers.map(trigger => trigger.kind) })) };
}

it.each([
  ['the Session it started', { work: 'started' }, started],
  ['the Session it started, although it began in another one', { work: 'started', originSessionId: origin }, started],
  ['the Session named for it at the start', { work: 'named', watch: { sessionId: named } }, named],
] satisfies readonly (readonly [string, Scenario, string])[])('watches CI in %s', async (_name, scenario, sessionId) => {
  const flow = await setUp(scenario);
  expect(await flow.daemon().run(), JSON.stringify([flow.watchStep(), flow.failures])).toMatchObject({ state: 'succeeded' });
  expect(flow.watches()).toEqual([{ sessionId, kinds: ['ciFailed'] }]);
  expect(flow.attached).toHaveLength(1);
  expect(flow.cards()).toBe(0);
});

it('saves the watch once when the person says yes after the daemon was built again', async () => {
  const flow = await setUp({ ask: true });
  expect(await flow.daemon().run(), JSON.stringify([flow.watchStep(), flow.failures])).toMatchObject({ state: 'paused', reason: 'approval_required' });
  expect(flow.watches()).toEqual([]);
  expect(await flow.daemon().decide()).toMatchObject({ ok: true });
  expect(flow.approval(), JSON.stringify(flow.failures)).toMatchObject({ status: 'executed', execution: { ok: true } });
  expect(await flow.daemon().run()).toMatchObject({ state: 'succeeded' });
  expect(await flow.daemon().decide()).toMatchObject({ ok: true });
  expect(flow.watches()).toEqual([{ sessionId: started, kinds: ['ciFailed'] }]);
  expect(flow.attached).toHaveLength(1);
  expect(flow.cards()).toBe(1);
});

it('watches CI after a restart between the work and the watch', async () => {
  const flow = await setUp({});
  await flow.daemon().run('work').catch(() => undefined);
  expect(flow.watches()).toEqual([]);
  expect(await flow.daemon().run(), JSON.stringify([flow.watchStep(), flow.failures])).toMatchObject({ state: 'succeeded' });
  expect(flow.watches()).toEqual([{ sessionId: started, kinds: ['ciFailed'] }]);
});

it.each([
  ['another Session of the Account', { watch: { sessionId: foreign } }, 'run_access_denied'],
  ['the Session it began in, without a finished step there', { watch: { sessionId: origin }, originSessionId: origin }, 'run_access_denied'],
  ['a Session that its Agent names', { watch: 'what the Agent said', answer: foreign }, 'run_access_denied'],
  ['a follow-up that may do more than the Run', { followUpPermission: 'yolo' }, 'definition_exceeds_authority'],
] satisfies readonly (readonly [string, Scenario, string])[])('refuses %s', async (_name, scenario, reason) => {
  const flow = await setUp(scenario);
  expect((await flow.daemon().run()).state).not.toBe('succeeded');
  expect(flow.watchStep()).toMatchObject({ lifecycle: 'failed', reason });
  expect(flow.watches()).toEqual([]);
});

it.each([
  ['the Session the Run started', started, {}],
  ['another Session of the Account', 'run_access_denied', { watch: { sessionId: foreign } }],
  ['an ended Run', 'target_unavailable', {}],
  ["another person's Run", 'target_unavailable', {}],
] satisfies readonly (readonly [string, string, Scenario])[])('decides the same when the answered question runs as the Run: %s', async (kind, expected, scenario) => {
  const flow = await setUp({ ...scenario, ask: true });
  await flow.daemon().run();
  expect(flow.cards()).toBe(1);
  if (kind === 'an ended Run') flow.storage.requestControl('cancelled');
  const result = await flow.daemon(kind === "another person's Run" ? 'account-2' : accountId).replay();
  if (expected === started) {
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(flow.watches()).toEqual([{ sessionId: started, kinds: ['ciFailed'] }]);
  } else {
    expect(result).toMatchObject({ ok: false, errorCode: expected });
    expect(flow.watches()).toEqual([]);
  }
});

it.each([
  ['a row of this Run', runId, 'completed', [started]],
  ['a row taken over from an earlier Run', 'earlier-run', 'completed', []],
  ['a step that has not finished', runId, 'running', []],
] as const)('reads its Sessions from %s', async (_name, rowRunId, lifecycle, expected) => {
  const context = await createWorkflowActionContextResolver(async () => ({ effects, agentStartPolicySnapshot }) as never)({ runId, workspace: project, workDepth: 0,
    authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
    readFinishedSteps: async () => [{ runId: rowRunId, lifecycle, execution: { kind: 'session_ready', sessionId: started } }] });
  expect(await context.agentStartContext?.readRunWorkSessionIds?.()).toEqual(expected);
});
