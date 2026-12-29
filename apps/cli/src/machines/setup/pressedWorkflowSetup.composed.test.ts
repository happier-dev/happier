// First: it replaces this computer's key storage for every module loaded after it.
import { createNativeSoftwareInstallFixture } from '@/testkit/machines/nativeSoftwareInstall';
import axios from 'axios';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { createWorkflowAccountRunActionOwner } from '@happier-dev/protocol';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema,
  bindExternalActionExecutionAuthorizationHttpPathV1, projectDeploymentPreparationAdmissionV1, projectExternalActionHttpError } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { AutomationV3WorkerClaimResponseSchema, AutomationV3WorkerHeartbeatResponseSchema,
  DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE } from '@happier-dev/protocol/automations/automationApiV3';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { MachineSetupApplyInputV1Schema, MachineSetupPlanResultV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH, isWorkflowActionApprovalInvocationV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { openWorkflowProgressStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import credentialAxios from '@/api/client/credentialAxios';
import type { ApiClient } from '@/api/api';
import { configuration } from '@/configuration';
import { resolveSystemToolLaunchPurposeDeclarations } from '@/daemon/connectedServices/requestAuth/agentPurposeDeclarations';
import { createDaemonMachineBootstrapRuntime } from '@/daemon/startup/createDaemonMachineBootstrapRuntime';
import { createProductionDaemonWorkflowRuntime } from '@/daemon/workflows/daemonRuntime';
import { createWorkflowRunStorageTestkit, type WorkflowRunStorageTestkitOperation } from '@/daemon/workflows/workflowRunStorage.testkit';
import { installationRecipientAnswerFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';

const homeUrl = 'https://home.test';
const homeId = 'srv_home';
const guest = 'guest';
const runId = '11111111-1111-4111-8111-111111111111';
const actionId = 'machines.setup.apply' as const;
const machineAdmissionFacts = { actorAccountId: guest, custodianAccountId: 'alice', encryptionMode: 'plain' as const };

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

/** A guest's started Run on Alice's computer: one Code step, then an already reviewed Setup. Home, its HTTP and native processes are the only stand-ins. */
async function runGuestSetup(input: Readonly<{ role: 'use' | 'manage'; staleReview?: true; toolWithSignIn?: true;
  /** Home's answer when the computer asks to sign the Setup step: access ended meanwhile, or a signature for another person. */
  homeStep?: 'access ended' | 'another person' }>) {
  // Homebrew installs without an administrator, so its commands get this computer's own process environment.
  const fixture = await createNativeSoftwareInstallFixture({ scenario: input.toolWithSignIn ? 'brew' : 'apt', accountEncryptionMode: 'plain', serverHttpBaseUrl: homeUrl,
    ...(input.toolWithSignIn ? { additionalPlugins: [{ files: { 'daemon.mjs': 'export function activate() {}' }, manifest: {
      schemaVersion: 2, id: 'com.example.signed-in-tool', version: '1.0.0', displayName: 'Tool with a sign-in', runtime: { apiVersion: 1 },
      entrypoints: { daemon: './daemon.mjs' },
      contributes: { systemTools: [{ id: 'tool', title: 'Tool', executableNames: ['example-tool'], connectedAccountLaunch: {
        purpose: 'example.tool', service: 'account', environmentKey: 'EXAMPLE_TOKEN' } }],
        connectedAccountDescriptors: [{ id: 'account', title: 'Account', authentication: { defaultModeId: 'manual', modes: [{ id: 'manual', kind: 'manual',
          outcomeReconciliation: 'none', fields: [{ id: 'token', title: 'Token', schema: { type: 'string' }, secret: true }] }] } }] },
    } }] } : {}) });
  onTestFinished(fixture.dispose);
  const declaredSignIns = resolveSystemToolLaunchPurposeDeclarations(fixture.runtime.registry.contributes);
  const machineId = fixture.machine.id;
  const { installationId } = fixture.installation;
  const plan = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
    input: { homeId, machineId, sources: fixture.sources, mode: 'effects' }, context: fixture.context('machines.setup.plan') }));
  const setup = MachineSetupApplyInputV1Schema.parse({ homeId, machineId, targets: [{ homeId, machineId, desiredRevision: plan.desiredRevision,
    sources: plan.sources, exclusions: plan.exclusions, recipePlans: plan.recipePlans ?? [] }] });
  if (input.staleReview) {
    // Somebody saved another Setup for this computer after the review.
    const saved = await fixture.client.getMachineSetupDesiredSnapshot();
    if (saved.status !== 'ready') throw new Error('Saved Setup unavailable');
    expect(await fixture.client.captureMachineSetupDesired().apply({ expectedDesiredRevision: saved.policy.revision,
      sources: [{ kind: 'direct', setup: { scripts: [{ body: 'true', affects: 'none' }] } }], exclusions: [] })).toMatchObject({ status: 'applied' });
  }

  const project = { machineId, directory: process.cwd(), checkoutRootPath: process.cwd() };
  const accepted = await materializeWorkflowAcceptedSnapshotV1({
    definition: WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'code', id: 'before', code: 'return { value: 1 };', timeoutMs: 10_000, input: [] },
      { kind: 'action', id: 'setup', actionId, input: Object.fromEntries(Object.entries(setup).map(([name, value]) => [name, { kind: 'literal', value }])) },
    ] }),
    context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
      workspaceTarget: { project }, origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    admission: { kind: 'user' },
    effects: { resolveTargetAvailability: async () => true,
      readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) },
  });
  if (!accepted.ok) throw new Error(accepted.error.code);
  const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'accepted_snapshot', accountId: guest, runId }, acceptedSnapshot: accepted.snapshot }));
  const storage = createWorkflowRunStorageTestkit({ accountId: guest, runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const accountCurrentness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
  const machineAdmission = { ...machineAdmissionFacts, machineId, installationId, role: input.role };
  const target = { kind: 'machine' as const, machineId };
  const pressedWorkflowStart = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-issued-workflow-start', binding: {
    serverIdentityId: homeId, machineId, installationId, accountId: guest, custodianAccountId: 'alice',
    authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain', admittedMachineRole: input.role,
    actionId: 'workflow.run.start', requestId: 'start-1', requestEnvelopeDigest: 'a'.repeat(43), target,
    restrictedTarget: true, restrictedWorkflowStart: true,
    workflowRequesterConfirmation: { runId, inputDigest: 'a'.repeat(43),
      requesterDisclosure: { custodianAccountId: 'alice', effectiveAccessClass: 'restricted' } } } });

  let queued = true;
  let attempt = 0;
  const signed: unknown[] = [];
  const ownerSignatures: string[] = [];
  const readHome = vi.mocked(axios.get).getMockImplementation()!;
  vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/worker/assignments')) return { status: 200, data: { assignments: [], directRunClaimDeadlines: [],
      settings: { maxActiveRunsPerMachine: DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE } } };
    if (path.endsWith('/worker/run-lifecycle')) return { status: 200, data: { sources: [] } };
    return await readHome(url, options);
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    const path = new URL(String(url)).pathname;
    if (path === WORKFLOW_RUN_STORAGE_HTTP_PATH) {
      return { status: 200, data: await storage.execute(body as WorkflowRunStorageTestkitOperation) };
    }
    if (path.endsWith('/runs/claim')) {
      if (!queued) return { status: 200, data: { run: null, automation: null, accountCurrentness: null } };
      queued = false;
      // Home's claim of an answered Run opens its steps again.
      if (attempt > 0) await storage.execute({ operation: 'resume', runId, expectedRevision: storage.run().revision });
      return { status: 200, data: AutomationV3WorkerClaimResponseSchema.parse({ run: { id: runId, automationId: null, attempt: ++attempt,
        leaseExpiresAt: Date.now() + 120_000, revision: storage.run().revision, recipeKind: 'workflow-v2', origin: { kind: 'direct' },
        triggerId: null, triggerRetired: false, workflowAcceptedSnapshotEnvelope: acceptedEnvelope, machineAdmission },
        automation: null, accountCurrentness, pressedWorkflowStart }) };
    }
    if (path.endsWith('/heartbeat')) return { status: 200, data: AutomationV3WorkerHeartbeatResponseSchema.parse({ ok: true, leaseExpiresAt: Date.now() + 120_000 }) };
    if (path.endsWith('/verify')) return { status: 200, data: { ok: true } };
    if (path.endsWith('/execution-authorization')) {
      const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      const step = request.enrolledWorkflowRunStep;
      if (path !== bindExternalActionExecutionAuthorizationHttpPathV1(actionId) || !step) {
        ownerSignatures.push(path);
        return { status: 403, data: { error: 'action_forbidden' } };
      }
      if (input.homeStep === 'access ended') {
        const refusal = projectExternalActionHttpError('target_unavailable', request.envelope.requestId);
        return { status: refusal.statusCode, data: refusal.payload };
      }
      signed.push(step);
      return { status: 200, data: JSON.parse(JSON.stringify(ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-setup-step',
        installationRecipient: installationRecipientAnswerFixture(fixture.pair, installationId),
        binding: { actionId, authentication: { kind: 'account', tokenEpoch: 0 }, accountId: input.homeStep === 'another person' ? 'colleague' : guest, custodianAccountId: 'alice',
          accountEncryptionMode: 'plain', admittedMachineRole: input.role, serverIdentityId: homeId, machineId, installationId,
          requestId: request.envelope.requestId, target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
          restrictedTarget: true, enrolledWorkflowRunStep: { ...step, pressed: true },
          deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(actionId, setup) } }))) };
    }
    if (path.endsWith('/fail')) return { status: 200, data: { ok: true } };
    throw new Error(`Unexpected Home request ${path}`);
  });
  vi.spyOn(credentialAxios, 'request').mockImplementation(async config => {
    expect(config).toMatchObject({ method: 'GET', url: homeUrl + AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 });
    return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
  });
  vi.stubGlobal('fetch', async (url: Parameters<typeof fetch>[0]) => {
    expect(new URL(url instanceof Request ? url.url : String(url)).pathname).toBe('/v1/features');
    return Response.json(FeaturesResponseSchema.parse({ features: { automations: { enabled: true }, workflows: { enabled: true } } }));
  });
  vi.stubEnv('HAPPIER_FEATURE_AUTOMATIONS__ENABLED', '1');

  const unexpected = async () => { throw new Error('Unexpected Session'); };
  const bootstrap = createDaemonMachineBootstrapRuntime({ api: { machineSyncClient: async () => fixture.client } as unknown as ApiClient,
    credentials: fixture.credentials, controlPort: 43129, resolveCurrentServerIdentityId: () => homeId,
    runtimeId: 'pressed-setup', publicReleaseChannel: 'dev', startupSource: 'manual', serviceLabel: undefined,
    transferRuntimeStatePublisher: null, spawnSessionForInternalResume: unexpected, spawnSession: unexpected, stopSession: async () => true,
    awaitAgentSessionOpen: unexpected, isSessionAlreadyRunning: async () => false,
    loadLocalSessionMetadataForHandoff: async () => null, beforeShutdown: async () => {}, requestShutdown() {},
    // Transfer and server-work owners belong to other work and aren't reached here.
    directPeerServerLifecycle: null, directTransferRegistryHost: {} as never, daemonServerWorkScheduler: {} as never,
    setDaemonServerWorkOnline() {}, onMachineConnectionOnline: async () => {}, reconcileConnectedServicesProjection: async () => {},
    isShuttingDown: () => false,
    // The same factory and facts the installed daemon hands over.
    createWorkflowRunCoordinatorForMachine: async request => createProductionDaemonWorkflowRuntime({
      credentials: request.runCredentials!.credentials, accountId: request.requesterWorkAttributionV1!.accountId, serverId: configuration.activeServerId,
    }).createCoordinatorForMachine({ ...request, installationIdentity: fixture.installation, serverIdentityId: homeId }) });
  await bootstrap.createConnectedApiMachine(fixture.machine);
  const worker = await bootstrap.startAutomationWorkerForMachine(machineId);
  if (!worker) throw new Error('The computer started no worker');
  onTestFinished(() => worker.stop());
  await worker.resume();
  let seq = 0;
  const wake = () => worker.handleServerUpdate({ id: `run-${++seq}`, seq, createdAt: Date.now(), body: { t: 'automation-run-updated', runId,
    automationId: null, state: 'queued', scheduledAt: Date.now(), startedAt: null, finishedAt: null, updatedAt: Date.now(),
    machineId: null, targetMachineId: machineId } });
  const requester = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => guest, storage,
    definitions: { get: async () => { throw new Error('Unexpected definition read'); } },
    resolveEncryption: async () => ({ kind: 'available', witness: accountCurrentness }), normalizeAbsolutePath: path => path,
    randomBytes: () => { throw new Error('A plain Account needs no keys'); } });
  const answered = new Set<string>();
  // The guest answers each step's own question; the computer then goes on with the same Run.
  for (;;) {
    const settled = await vi.waitFor(() => {
      const question = storage.rows().find(row => isWorkflowActionApprovalInvocationV1(row.index)
        && row.index.lifecycle === 'waiting_for_review' && !answered.has(row.index.id));
      if (question && storage.run().state === 'waiting_for_review') return question;
      if (['succeeded', 'failed', 'cancelled', 'interrupted', 'outcome_uncertain'].includes(storage.run().state)) return null;
      throw new Error(`Run is ${storage.run().state}: ${JSON.stringify(storage.rows().map(row => row.index.lifecycle))}`);
    }, { timeout: 60_000, interval: 50 });
    if (!settled) break;
    answered.add(settled.index.id);
    await requester.execute({ actionId: 'workflow.run.invocations.complete_review',
      input: { runId, invocation: { recordId: settled.index.id }, expectedContentRevision: settled.index.contentRevision, mode: 'use_result', value: 'allow' },
      context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: guest, callerPermissionMode: 'yolo' } });
    queued = true;
    wake();
  }
  const steps = storage.rows().map(row => ({ index: row.index, progress: openWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'invocation_progress', accountId: guest, runId, recordId: row.index.id, parentRecordId: row.index.parentRecordId,
      memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt, sequence: row.index.sequence },
    envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope) }) }));
  const step = (blockId: string) => steps.find(({ index, progress }) => progress.kind === 'available' && progress.content.invocationPath.blockId === blockId
    && !isWorkflowActionApprovalInvocationV1(index))?.index;
  return { fixture, run: storage.run(), before: step('before'), setup: step('setup'), signed, ownerSignatures, declaredSignIns,
    installed: await fixture.readInstalled(), diagnostic: JSON.stringify({ run: storage.run(), rows: storage.rows() }) };
}

it.each([
  { tool: 'without a sign-in', toolWithSignIn: undefined },
  { tool: 'that can use a sign-in', toolWithSignIn: true as const },
])('applies a reviewed Setup for the guest who started the Run and may manage the computer, beside an installed tool $tool', async ({ toolWithSignIn }) => {
  const result = await runGuestSetup({ role: 'manage', ...(toolWithSignIn ? { toolWithSignIn } : {}) });
  if (toolWithSignIn) expect(result.declaredSignIns).not.toHaveLength(0);
  expect(result.before?.lifecycle, result.diagnostic).toBe('completed');
  expect(result.setup?.lifecycle, result.diagnostic).toBe('completed');
  expect(result.run.state).toBe('succeeded');
  expect(result.installed).toMatchObject({ installed: true, version: '1.0' });
  // The Home signed the guest's step once; nothing was signed as the computer's owner.
  expect(result.signed).toEqual([{ runId, creationKey: `workflow:${runId}:${result.setup!.id}` }]);
  expect(result.ownerSignatures).toEqual([]);
});

it('ends an outdated review without installing anything', async () => {
  const result = await runGuestSetup({ role: 'manage', staleReview: true });
  expect(result.before?.lifecycle, result.diagnostic).toBe('completed');
  expect(result.setup?.lifecycle, result.diagnostic).toBe('failed');
  expect(result.diagnostic).toContain('plan_changed');
  expect(result.installed.effects).toEqual([]);
  expect(result.ownerSignatures).toEqual([]);
});

it.each([
  { who: 'a guest who may only use the computer', role: 'use' as const, homeStep: undefined, reason: 'requester_account_material_unavailable' },
  { who: 'somebody whose access ended after the start', role: 'manage' as const, homeStep: 'access ended' as const, reason: 'target_unavailable' },
  { who: 'anyone but the person who started the Run', role: 'manage' as const, homeStep: 'another person' as const, reason: 'credential_scope_denied' },
])('refuses the Setup of $who with nothing installed', async ({ role, homeStep, reason }) => {
  const result = await runGuestSetup({ role, ...(homeStep ? { homeStep } : {}) });
  expect(result.before?.lifecycle, result.diagnostic).toBe('completed');
  expect(result.run, result.diagnostic).toMatchObject({ state: 'failed' });
  expect(result.diagnostic).toContain(reason);
  expect(result.installed.effects).toEqual([]);
  expect(result.ownerSignatures).toEqual([]);
  if (role === 'use') expect(result.signed).toEqual([]);
});
