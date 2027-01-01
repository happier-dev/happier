import { randomBytes } from 'node:crypto';
import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { buildPlainArtifactRevisionFrameV1, encodeArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, createWorkflowAccountRunActionOwner, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { createWorkflowDefinitionActions } from '@happier-dev/protocol/actions/executor/workflowDefinitions';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { createWorkflowActionExecutor } from '@happier-dev/protocol/actions/executor/workflowAccountActions';
import { createAccountWorkflowTriggerActions } from '@happier-dev/protocol/actions/executor/workflowTriggerAccountHost';
import { DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '@happier-dev/protocol/account/settings/sessionAgentStartAllowListsV1';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationRunCause';
import { createAutomationPluginEventTriggerDefinitionV1, sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows';
import { publishServerHttpRuntimeOrigin } from '@/api/client/serverHttpBaseUrl';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createProductionWorkflowRunCoordinator } from './production';
import { createWorkflowActionContextResolver } from './workflowActionContext';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

const machineId = 'machine-1', accountId = 'account-1', serverId = 'server-1', serverIdentityId = 'srv_home';
const workflow = 'c0cc39e1-a511-4168-a533-ff1f4f28a473', otherWorkflow = 'd1cc39e1-a511-4168-a533-ff1f4f28a473';
const directory = process.cwd();
const witness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
const unexpected = async (): Promise<never> => { throw new Error('unexpected'); };
const session = (sessionId: string) => ({ kind: 'session' as const, session: { serverId, sessionId } });
const chosen = session('session-chosen');
const folder = { machineId, rootPath: directory };
const sourceSelectorId = '00000000-0000-4000-8000-000000000001';
const eventRef = { pluginId: 'example.events', localId: 'found' };

afterEach(() => vi.restoreAllMocks());

type Scenario = Readonly<{
  /** What the person saved with the first trigger, besides the folder. */
  saved?: Readonly<Record<string, unknown>>;
  /** The inputs that the Run's step names for the new trigger. Without them the new trigger keeps the saved ones. */
  stepInputs?: Readonly<Record<string, unknown>>;
  stepWorkflow?: string;
  inputDefault?: true;
  eventPayload?: unknown;
  byHand?: true;
  meanwhile?: 'removed' | 'changed' | 'chose another';
  /** The Session has moved to another computer, and the step may use its own one only. */
  outOfReach?: true;
}>;

async function setUp(scenario: Scenario) {
  const participant = (name: string) => ({ name, valueType: 'json', required: false, inputType: { hostType: 'agentParticipant' } });
  const step = (id: string, input: string) => ({ kind: 'step', id, execution: { participant: { kind: 'input', name: input } },
    document: { text: 'Look into it', references: [], attachments: [] }, input: [], result: { kind: 'text' } });
  const names = ['diagnosis', 'second', ...(scenario.eventPayload === undefined ? [] : ['payload'])];
  const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {},
    inputs: [{ name: 'folder', valueType: 'json', required: true, inputType: { hostType: 'workspace' } },
      ...names.map(name => ({ ...participant(name), ...(name === 'diagnosis' && scenario.inputDefault ? { default: chosen } : {}) }))],
    blocks: [{ kind: 'if', id: 'all', when: { kind: 'exists', value: { kind: 'input', name: 'folder' } },
      then: [{ kind: 'action', id: 'schedule', actionId: 'workflow.trigger.add', input: {
        ...(scenario.stepWorkflow ? { workflow: { kind: 'literal', value: scenario.stepWorkflow } } : {}),
        project: { kind: 'object', fields: { machineId: { kind: 'input', name: 'folder', path: ['machineId'] }, directory: { kind: 'input', name: 'folder', path: ['rootPath'] } } },
        ...(scenario.stepInputs ? { inputs: { kind: 'literal', value: { folder, ...scenario.stepInputs } } } : {}),
        trigger: { kind: 'literal', value: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: 4_000_000_000_000 } } } } }],
      otherwise: names.map(name => step(`ask-${name}`, name)) }] });

  let sessionMachineId = machineId;
  const effects = { resolveTargetAvailability: async () => true,
    resolveSessionTarget: async (value: unknown) => typeof value === 'object' && value && 'sessionId' in value
      ? { address: { serverId, sessionId: String(value.sessionId) }, machineId: sessionMachineId } : null,
    readActionContract: async (id: string) => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) };
  const agentStartPolicySnapshot = { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 4, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 };

  // Home's own storage is the boundary: trigger sets, Runs, the saved Workflow and Session rows.
  const rows = new Map<string, ReturnType<typeof AutomationDefinitionDetailSchema.parse>>();
  const reads: string[] = [];
  let ids = 0;
  const store = (automationId: string) => ({ triggerId, trigger }: any) => {
    const common = { id: triggerId, revision: 0, enabled: trigger.enabled, createdAt: 1, updatedAt: 1 };
    return trigger.kind === 'pluginEvent' ? { ...common, kind: 'pluginEvent', eventRef: trigger.eventRef, sourceSelectorId,
      sourceContractVersion: 1, observation: { kind: 'checkpointedPull', watcher: { ...trigger.observationTransport.watcherMaterializationRef, machineInstallationId: 'installation' } },
      sourceStatus: null, sourceCatalogStatus: null, triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, automationId, triggerId, triggerRevision: 0, triggerKind: 'pluginEvent', eventRef: trigger.eventRef, sourceSelectorId } as never,
        definition: createAutomationPluginEventTriggerDefinitionV1(trigger) })) }
      : { ...trigger, ...common, nextRunAt: null, triggerDefinitionEnvelope: null };
  };
  const triggers = createAccountWorkflowTriggerActions({ randomBytes: n => new Uint8Array(randomBytes(n)),
    newId: () => `${String(++ids).padStart(8, '0')}-1111-4111-8111-111111111111`,
    resolveEncryption: async () => ({ kind: 'available', witness, writePolicy: admitAccountWritePolicy({ mode: 'plain' }) }),
    resolveWorkflow: async () => ({ definition, owner: { kind: 'account', accountId } }), resolveWorkflowTeamIds: async () => [],
    resolveMaterializer: async () => ({ effects, agentStartPolicySnapshot }) as never,
    automations: { delete: unexpected, get: async id => { reads.push(id); return rows.get(id) ?? null; },
      list: async () => ({ automations: [...rows.values()], nextCursor: null }), listDetails: async () => ({ automations: [...rows.values()], nextCursor: null }),
      create: async ({ automationId, ...created }) => {
        const row = AutomationDefinitionDetailSchema.parse({ ...created, id: automationId, description: created.description ?? null, templateVersion: 1,
          lastRunAt: null, targetType: null, existingSessionId: null, createdAt: 1, updatedAt: 1,
          assignments: created.assignments?.map(assignment => ({ ...assignment, updatedAt: 1, priority: 0 })) ?? [], triggers: created.triggers.map(store(automationId)) });
        rows.set(row.id, row);
        return row;
      },
      reconcile: async (id, request) => {
        const row = rows.get(id)!;
        const next = AutomationDefinitionDetailSchema.parse({ ...row, templateVersion: row.templateVersion + 1,
          ...(request.executionRecipe ? { executionRecipe: request.executionRecipe } : {}),
          triggers: request.triggers.map(item => item.kind === 'new' ? store(id)(item) : row.triggers.find(trigger => trigger.id === item.triggerId)) });
        rows.set(id, next);
        return next;
      } } });

  const person = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const }, runtimeAccountId: accountId };
  const stored: any[] = [];
  await createWorkflowDefinitionActions({ encodeListCursor: () => '', artifactStore: { read: unexpected, list: unexpected, update: unexpected, delete: unexpected,
    create: async (input: any) => { stored.push(input); return { acknowledged: { artifactId: input.artifactId, header: input.header, body: input.body,
      revision: { headerVersion: 1, bodyVersion: 1 }, access: 'owner' as const, ownerAccountId: accountId } }; } } } as never)
    .create({ definitionId: workflow, metadata: { title: 'Check' }, definition } as never, undefined, person);
  const [artifact] = stored;
  publishServerHttpRuntimeOrigin('https://claim-home.example.test/', 'https');
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (String(url).endsWith('/currentness')) return { status: 200, data: { ...witness, signingKeyFingerprint: null, updatedAt: 1 } };
    const id = /\/v2\/sessions\/([^/?]+)$/.exec(String(url))?.[1];
    if (id) return { status: 200, data: { session: createSessionRecordFixture({ id, active: true, encryptionMode: 'plain', machineId, metadata: JSON.stringify({ machineId, path: directory }) } as never) } };
    if (!String(url).includes('/artifacts/')) throw new Error(`unexpected read ${url}`);
    return { status: 200, data: { id: workflow, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, bodyWrittenBy: accountId,
      provenance: encodeArtifactRevisionDetailsFrameV1('plain', buildPlainArtifactRevisionFrameV1({ artifactId: workflow, bodyVersion: 1, provenance: { savedBy: artifact.savedBy } })),
      header: encodePlainArtifactStoredContent(artifact.header), body: encodePlainArtifactStoredContent({ body: artifact.body }) } };
  });

  const added = await triggers.add({ workflow, project: { machineId, directory }, inputs: { folder, ...scenario.saved },
    trigger: scenario.eventPayload === undefined
      ? { kind: 'schedule', enabled: true, schedule: { kind: 'interval', scheduleExpr: null, everyMs: 60_000, timezone: null } }
      : { kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId: 'findings', sourceContractVersion: 1, sourceConfig: {}, displayLabel: 'Findings', filter: null,
        maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: { machineId, pluginId: eventRef.pluginId, materializationId: 'findings' } } },
  } as never, person);
  const automationId = added.set.automationId;

  const refusals: unknown[] = [];
  let whileStepRuns: ((executor: ReturnType<typeof createActionExecutor>, runId: string) => Promise<unknown>) | undefined;
  /** One claim of one trigger, through the real Run start and its steps. */
  const start = async (triggerId: string, runId: string) => {
    const row = rows.get(automationId)!;
    if (row.executionRecipe?.v !== 2) throw new Error('no saved Workflow');
    const evidence = scenario.eventPayload === undefined ? { v: 1 as const, kind: 'schedule' as const, scheduledFor: 1 }
      : { v: 1 as const, kind: 'pluginEvent' as const, occurredAt: 1, occurrenceId: 'found-1', eventRef,
        sourceSelectorId, payload: scenario.eventPayload as never };
    const cause = AutomationRunCauseSchema.parse(scenario.byHand ? { kind: 'manual', invokedAt: 1 } : { kind: 'trigger', triggerKind: evidence.kind, triggerId, triggerRevision: 0, occurredAt: 1,
      evidence: evidence.kind === 'schedule' ? { scheduledFor: 1 } : { eventRef, sourceSelectorId },
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }) });
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId, state: 'claimed', origin: { kind: 'automation', automationId, cause } as never });
    const runs = createWorkflowAccountRunActionOwner({ storage, resolveAccountId: async () => accountId, definitions: { get: unexpected },
      resolveEncryption: async () => ({ kind: 'available', witness }), normalizeAbsolutePath: path => path.startsWith('/') ? path : null,
      randomBytes: () => { throw new Error('Plain Account'); } });
    const workflowAction = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions: {} as never, triggers, runs });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), isApprovalExecutionOriginCurrent: async () => true,
      workflowAction: Object.assign(async (args: any) => {
        if (args.actionId === 'workflow.trigger.add' && scenario.meanwhile) {
          const current = rows.get(automationId)!;
          const [trigger] = current.triggers;
          rows.set(automationId, { ...current, triggers: scenario.meanwhile === 'removed' ? []
            : [{ ...trigger!, revision: trigger!.revision + (scenario.meanwhile === 'changed' ? 1 : 0) }] });
          if (scenario.meanwhile === 'chose another') await triggers.update({ automationId, triggerId, expectedRevision: current.templateVersion,
            patch: { inputs: { folder, diagnosis: session('session-other') } } } as never, person);
        }
        const ask = whileStepRuns;
        whileStepRuns = undefined;
        await ask?.(executor, runId);
        if (scenario.outOfReach) {
          sessionMachineId = 'machine-2';
          // A trigger's Run carries no reach of its own; a caller that has one brings it here.
          args = { ...args, context: { ...args.context, machineDriveReach: { kind: 'own_machine' }, machineDriveReachCallerMachineId: machineId } };
        }
        reads.length = 0;
        const result: any = await workflowAction(args);
        if (args.actionId === 'workflow.trigger.add' && result?.ok === false) refusals.push(result.errorCode);
        return result;
      }, workflowAction) as never,
      approvalsCreate: async () => { throw new Error('approval asked'); },
      // The person said that Agents may add triggers without asking each time.
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'workflow.trigger.add': ['agent'] } }) });
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage,
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' } as never,
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness }),
      isAcceptedAuthorizationCurrent: async () => true, onCommittedTransition: () => {}, mayStrangersWriteEvent: async () => false,
      resolveMaterializationHost: async () => ({ effects, admitLeaf: async () => ({ ok: true, stamped: { workDepth: 1 } }) }) as never,
      prepareAcceptedWorkspaceTarget: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
      execution: { credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.sig`, encryption: null }, serverId, serverIdentityId,
        machineAdmissionTransport: async () => ({ status: 'accepted' as const, localId: 'local-1' }),
        resolveExistingSessionConversation: async ({ sessionId }: any) => ({ sessionId, machineId, directory }),
        sessionInput: { enqueue: unexpected, observe: unexpected },
        detachedRun: { actionExecutor: executor as never, buildActionContext: () => ({ surface: 'agent' as const, authority: 'account_automation' as const }) },
        action: { executor, buildContext: async (input: unknown) => ({
          ...await createWorkflowActionContextResolver(async () => ({ effects, agentStartPolicySnapshot }) as never)(input as never),
          serverId, serverIdentityId, runtimeAccountId: accountId }), observeRun: unexpected } } as never });
    const result = await coordinate({ runId, attempt: 0, expectedRevision: 0, automationId, workflowDefinitionId: workflow, automationCause: cause, causeWorkDepth: 0,
      accountCurrentness: witness, definitionEnvelope: JSON.stringify(row.executionRecipe.workflow),
      ...(evidence.kind === 'pluginEvent' ? { automationEvidenceEnvelope: JSON.stringify({ t: 'plain', v: { ...evidence, sourceInstanceId: 'findings', sourceContractVersion: 1,
        observationReceivedAt: 1, filter: { version: null, result: 'matched' } } }) } : {}) } as never);
    return { result, accepted: storage.acceptedEnvelope() };
  };
  return { start, reads, refusals, firstTriggerId: added.triggerId!, triggers: () => rows.get(automationId)!.triggers,
    sets: () => rows.size, onStep: (ask: typeof whileStepRuns) => { whileStepRuns = ask; } };
}

it('adds a trigger with the Session saved in its own trigger, and that trigger starts with it', async () => {
  const flow = await setUp({ saved: { diagnosis: chosen } });
  const first = await flow.start(flow.firstTriggerId, '34343434-3434-4434-8434-343434343434');
  expect(first.result, JSON.stringify(flow.refusals)).toMatchObject({ state: 'succeeded' });
  expect(flow.triggers()).toHaveLength(2);
  const next = await flow.start(flow.triggers()[1]!.id, '45454545-4545-4545-8545-454545454545');
  expect(next.result).toMatchObject({ state: 'succeeded' });
  expect(next.accepted).toContain('session-chosen');
});

it('reads neither the Run nor its trigger for a save that names no Session', async () => {
  const flow = await setUp({});
  expect((await flow.start(flow.firstTriggerId, '34343434-3434-4434-8434-343434343434')).result).toMatchObject({ state: 'succeeded' });
  expect(flow.triggers()).toHaveLength(2);
  expect(flow.reads).toEqual([]);
});

it.each([
  ['another Session', { saved: { diagnosis: chosen }, stepInputs: { diagnosis: session('session-other') } }],
  ['the saved Session under another input', { saved: { diagnosis: chosen }, stepInputs: { second: chosen } }],
  ['the saved Session under its own and another input', { saved: { diagnosis: chosen }, stepInputs: { diagnosis: chosen, second: chosen } }],
  ['a Session from an input default', { inputDefault: true }],
  ['a Session from an input default, named by the step', { inputDefault: true, stepInputs: { diagnosis: chosen } }],
  ['a Session from the event', { eventPayload: chosen, stepInputs: { payload: chosen } }],
  ['another Workflow', { saved: { diagnosis: chosen }, stepWorkflow: otherWorkflow, stepInputs: { diagnosis: chosen } }],
  ['a Run started by hand', { saved: { diagnosis: chosen }, byHand: true }],
  ['a trigger changed meanwhile', { saved: { diagnosis: chosen }, meanwhile: 'changed' }],
  ['a trigger removed meanwhile', { saved: { diagnosis: chosen }, meanwhile: 'removed' }],
  ['a trigger that names another Session meanwhile', { saved: { diagnosis: chosen }, stepInputs: { diagnosis: chosen }, meanwhile: 'chose another' }],
] satisfies readonly (readonly [string, Scenario])[])('still refuses %s', async (_name, scenario) => {
  const flow = await setUp(scenario);
  const { result } = await flow.start(flow.firstTriggerId, '34343434-3434-4434-8434-343434343434');
  expect(flow.refusals, JSON.stringify(result)).toEqual(['subtree_denied']);
  expect(result.state).not.toBe('succeeded');
  expect(flow.triggers().length).toBeLessThan(2);
  expect(flow.sets()).toBe(1);
});

it('still refuses a saved Session on a computer out of reach', async () => {
  const flow = await setUp({ saved: { diagnosis: chosen }, outOfReach: true });
  expect((await flow.start(flow.firstTriggerId, '34343434-3434-4434-8434-343434343434')).result.state).not.toBe('succeeded');
  expect(flow.refusals).toEqual(['machine_reach_denied']);
  expect(flow.triggers()).toHaveLength(1);
});

it.each(['in the Session of a step', 'in a Run of a step'] as const)('still refuses an Agent %s, also while the step itself is adding', async place => {
  const flow = await setUp({ saved: { diagnosis: chosen } });
  let outcome: any;
  flow.onStep(async (executor, runId) => {
    outcome = await executor.execute('workflow.trigger.add', { workflow, project: { machineId, directory }, inputs: { folder, diagnosis: chosen },
      trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: 4_000_000_000_000 } } },
    { surface: 'agent', authority: 'account_automation', serverId, serverIdentityId, runtimeAccountId: accountId, callerPermissionMode: 'default',
      sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, defaultSessionId: 'session-agent',
      actionCaller: place === 'in the Session of a step' ? { kind: 'session', sessionId: 'session-agent', starterDepth: 0, turnDepth: 0 }
        : { kind: 'workflowRun', runId, workflowId: workflow, authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } },
      agentStartContext: { caller: place === 'in the Session of a step' ? { kind: 'session', sessionId: 'session-agent', starterDepth: 0, turnDepth: 0 }
        : { kind: 'originless', runId, runDepth: 0 },
      baseline: { machineId, directory }, roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'default' } } as never);
  });
  await flow.start(flow.firstTriggerId, '34343434-3434-4434-8434-343434343434');
  expect(outcome).toMatchObject({ ok: false, errorCode: 'subtree_denied' });
});
