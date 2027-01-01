import { AutomationRunCauseSchema, deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol';
import { BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { parseWorkflowDocumentYamlIngressV1, serializeWorkflowDocumentYamlV1 } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import { formatSharedSavedSecretRefV1, SharedSavedSecretReferenceSelectionV1Schema } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { resolveWorkflowRunStartInputsV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { ReviewTryItStepResultV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { buildReviewTest, readReviewTestSteps } from '../../../../ui/sources/components/reviews/keepTest/reviewTestDraft';
import { WorkflowBrowserSecretFillInputV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import { BROWSER_REQUEST_RULES_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { createBrowserDaemonRuntimeActionExecutor } from '@/daemon/browser/actions/runtimeActionExecutor';
import { createBrowserDaemonControlBroker } from '@/daemon/browser/control/broker';
import { createBrowserDaemonControlRoutes } from '@/daemon/browser/control/routes';
import { createBrowserDaemonFeatureGate } from '@/daemon/browser/featureGate';
import { createBrowserRequestRulesOwner } from '@/daemon/browser/sidecar/requestRulesOwner';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { ApprovalProfileV1Schema } from '@happier-dev/protocol/actions/approvalProfiles';
import { DeploymentReceiptAcceptedResultV1Schema } from '@happier-dev/protocol/deployments/deploymentReceiptResultV1';
import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from '@/daemon/workflows/workflowCoordinator.testkit';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { stopsWorkflowOwnedWork, WORKFLOW_CANCEL_REQUESTED_ABORT_REASON, WorkflowRuntimeInterruption } from '@/daemon/workflows/coordinator';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import fastify from 'fastify';
import nacl from 'tweetnacl';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { settleApprovalRequestReplayInputs } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { TargetActionApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { AccountEncryptionModeResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { observeManagedChildApprovalExecution } from '@/api/managedChildApproval';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { ArtifactHttpReadV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { ArtifactJsonUpdateHttpInputV1Schema } from '@happier-dev/protocol';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { requesterAccountEncryptionMode, requesterActionContext,
  type RequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';

import type { ActionExecutorContext, ActionExecutorDeps, ApprovalRequestV1, ApprovalRequestV2 } from '@happier-dev/protocol';
import * as persistence from '@/persistence';

import { consumeDeferredCliApprovalResult, createCliActionExecutorHarness } from './createCliActionExecutorHarness';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';
import { createCliApprovalsArtifactStore } from './approvals/artifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { getSharedBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { createLocalServiceActionConfirmationNonceV1 } from '@happier-dev/protocol/local/services/actions/v1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerDaemonLocalServicesMachineRpcHandlers } from '@/rpc/handlers/daemonLocalServices';
import { createLocalServiceActionRoutes } from '@/daemon/local/services/actions/routes';
import { createLocalServiceInventoryRegistry } from '@/daemon/local/services/inventory/registry';
import { createLocalServicesDaemonFeatureGate } from '@/daemon/local/services/featureGate';
import { createLocalServicesDaemonRuntimeActionExecutor } from '@/daemon/local/services/actions/runtimeActionExecutor';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { createDaemonApprovalExecutionOriginCurrentnessFromCredentials } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { registerAccountHomeHttp, registerPlainArtifactRoutes } from './widgetApproval.testkit';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, buildApprovalProfileArtifactHeaderV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { createActionAutomationPortV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { createAutomaticApprovalContinuation } from '@happier-dev/protocol/actions/executor/automaticApprovalContinuation';
import type { ActionSettlementV1 } from '@happier-dev/protocol/actions/executor/actionSettlement';
import { bindPresentUserActionConfirmationV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import { OpenProjectInputV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createCliActionApprovalPresenter } from '@/cli/actions/createCliActionApprovalPresenter';
import { SECRET_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { cleanupSessionResources, type SpawnResourceCleanupByKey } from '@/daemon/sessions/cleanupSessionResources';
import { createSessionSecretRequestTargetResolver } from '@/daemon/sessions/sessionSecretRequests';
import { mintSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { createConfidentialActionInputsExecutor } from '@/daemon/surfaces/confidentialSecretFill';
import type { TrackedSession } from '@/daemon/types';

// Socket.IO is the external transport boundary. The socket factory, managed
// supervisor, Account observer and approval coordinator all remain real.
const wire = vi.hoisted(() => {
  const sockets: Array<{ connected: boolean; listenerCount: () => number; wake: () => void; update: (body: unknown) => void;
    drop: () => void }> = [];
  // `refuseAuth` models a Home that revoked this credential: later connects fail with 401.
  const state = { refuseAuth: false, refusals: 0 };
  return { sockets, state, io: vi.fn(() => {
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const emit = (event: string, ...args: unknown[]) => {
      for (const listener of [...(listeners.get(event) ?? [])]) listener(...args);
    };
    const socket = {
      connected: false,
      io: { opts: {}, timeout() {}, on() {}, off() {} },
      on(event: string, listener: (...args: unknown[]) => void) {
        const group = listeners.get(event) ?? new Set<(...args: unknown[]) => void>();
        group.add(listener); listeners.set(event, group);
      },
      off(event: string, listener: (...args: unknown[]) => void) { listeners.get(event)?.delete(listener); },
      connect() {
        if (state.refuseAuth) {
          state.refusals++;
          emit('connect_error', Object.assign(new Error('unauthorized'), { data: { status: 401 } }));
          return;
        }
        socket.connected = true; emit('connect');
      },
      disconnect() { socket.connected = false; emit('disconnect', 'client disconnect'); },
      removeAllListeners() { listeners.clear(); },
      offAny() {},
      listenerCount: () => [...listeners.values()].reduce((total, group) => total + group.size, 0),
      wake: () => emit('connect'),
      update: (body: unknown) => emit('update', { id: 'approval-change', seq: 1, createdAt: 2, body }),
      drop: () => { if (!socket.connected) return; socket.connected = false; emit('disconnect', 'io server disconnect'); },
    };
    sockets.push(socket);
    return socket;
  }) };
});
vi.mock('socket.io-client', () => ({ io: wire.io }));

it.each(['happier.scm.forge.github/github', 'github'])(
  'rejoins a confirmed Project Open after schema normalization while refusing changed intent (%s)', async providerId => {
  const actionId = 'projects.open';
  const requestId = 'legacy-provider-open';
  const target = { kind: 'machine', machineId: 'machine' } as const;
  const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
  // Captured J-A request shape: the accepted legacy Provider id normalizes at admission.
  const input = { serverId: 'home', machineId: target.machineId,
    source: { kind: 'repository', selector: {
      provider: { id: providerId, kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'octocat/Hello-World', cloneUrl: 'https://github.com/octocat/Hello-World.git' },
      protocol: 'https' } },
    materialization: { kind: 'clone', destinationParentPath: '/home/happier', destinationDirectoryName: 'ts-wave-b-member1122' } };
  const admitted = OpenProjectInputV1Schema.parse(input);
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-proof', binding: {
    accountId: 'account', custodianAccountId: 'account', authentication: { kind: 'account', tokenEpoch: 0 },
    accountEncryptionMode: 'plain', serverIdentityId: 'home', actionId, requestId,
    machineId: target.machineId, installationId: 'installation', target, requestEnvelopeDigest: 'a'.repeat(43),
  } });
  const operations = createHostActionOperationRuntime({ serverId: 'home', machineId: target.machineId,
    resolveAccountId: async () => 'account', generateOperationId: () => 'normalized-open' });
  const opened: Awaited<ReturnType<NonNullable<ActionExecutorDeps['projectsOpen']>>> = { kind: 'opened', setup: 'prepared', directory: '/fixture/checkout',
    workspace: { serverId: 'home', machineId: target.machineId, workspaceId: 'checkout', rootPath: '/fixture/checkout' } };
  let effects = 0;
  const harness = createCliActionExecutorHarness({ token, credentials: { token, encryption: null },
    mode: 'plain', ctx: null, sessionId: 'cli-global', serverId: 'home', serverIdentityId: 'home',
    serverHttpBaseUrl: 'https://home.invalid', actionsSettingsProvider: {
      getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }), getAccountSettings: () => accountSettingsParse({}),
    } }, { runActionOperation: operations.runActionOperation,
    // Authenticated Machine RPC is the effect boundary; admission and receipt identity remain real.
    projectsOpen: async request => { expect(request).toEqual(admitted); effects++; return opened; },
  });
  const context = (value: unknown): ActionExecutorContext => ({ ...bindPresentUserActionConfirmationV1(actionId, value, {
    surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
    serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account', actionRequestId: requestId,
    externalActionTarget: target,
  }), externalActionExecutionAuthorization: authorization, externalActionContinuation: true });
  expect(await harness.executor.execute(actionId, input, context(input))).toEqual({ ok: true, result: opened });
  expect(await harness.executor.execute(actionId, admitted, context(admitted))).toEqual({ ok: true, result: opened });
  expect(effects).toBe(1);
  const changed = { ...admitted, materialization: { ...admitted.materialization, destinationParentPath: '/another-directory' } };
  expect(await harness.executor.execute(actionId, changed, context(changed)))
    .toMatchObject({ ok: false, errorCode: 'action_request_input_conflict' });
  expect(await harness.executor.execute(actionId, { ...input, machineId: null }, context(input)))
    .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
  expect(effects).toBe(1);
});

it('observes a deferred plugin Action execution after approval without replaying it', async () => {
  const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
  const origin = { v: 1, authority: 'account_automation', surface: 'agent', serverId: 'home',
    serverIdentityId: 'home', accountId: 'account', machineId: 'machine', actionId: 'action.invoke',
    requestId: 'run/invocation/0', caller: { kind: 'host' } };
  let request = TargetActionApprovalRequestV1Schema.parse({ v: 1, kind: 'plugin_target_action', status: 'open',
    createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'agent' }, requestedSurface: 'agent', summary: 'Send',
    qualifiedActionId: 'example.channel/actions/send', input: {}, secretInputPaths: [],
    sourceCustody: { kind: 'development', registeredRootId: 'root' },
    policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), executionOriginV1: origin });
  let lastReadStatus: string | undefined;
  const harness = createCliActionExecutorHarness({ token, credentials: { token, encryption: null },
    mode: 'plain', ctx: null, sessionId: 'origin', serverId: 'home', serverHttpBaseUrl: 'https://home.invalid' }, {
    approvalsGet: async () => { lastReadStatus = request.status; return request; },
  });
  const abort = new AbortController();
  const pending = harness.observeRecordedApprovalExecution({ artifactId: 'plugin-approval', signal: abort.signal,
    expectedOrigin: { actionId: 'action.invoke', requestId: 'run/invocation/0', accountId: 'account',
      serverIdentityId: 'home', machineId: 'machine' } });
  try {
    await vi.waitFor(() => expect(wire.sockets.some(socket => socket.connected)).toBe(true));
    request = TargetActionApprovalRequestV1Schema.parse({ ...request, status: 'approved',
      decision: { kind: 'approve', decidedAtMs: 2 } });
    for (const socket of wire.sockets) socket.update({ t: 'update-artifact', artifactId: 'plugin-approval' });
    await vi.waitFor(() => expect(lastReadStatus).toBe('approved'));
    request = TargetActionApprovalRequestV1Schema.parse({ ...request, status: 'executed', updatedAtMs: 3,
      execution: { executedAtMs: 3, ok: true, effectAttempted: true, result: { delivered: true } } });
    for (const socket of wire.sockets) socket.update({ t: 'update-artifact', artifactId: 'plugin-approval' });
    expect(await pending).toEqual({ ok: true, result: { delivered: true } });
  } finally { abort.abort(); await pending; wire.sockets.length = 0; }
});

it.each(['live', 'recorded', 'rejected', 'native'] as const)('finishes an approval-gated Workflow Action without Resume (%s)', async mode => {
  const actionId = mode === 'native' ? 'review.walkthrough' : 'machines.list';
  const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
  let request: ApprovalRequestV2 | undefined;
  let lastReadStatus: string | undefined;
  let effects = 0;
  const harness = createCliActionExecutorHarness({ token, credentials: { token, encryption: null },
    mode: 'plain', ctx: null, sessionId: 'origin', serverId: 'home', serverIdentityId: 'home',
    serverHttpBaseUrl: 'https://home.invalid',
    actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1,
      actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } }),
      getAccountSettings: () => accountSettingsParse({}) } }, {
    approvalsCreate: async ({ request: value }) => {
      request = ApprovalRequestV2Schema.parse(value);
      if (mode === 'recorded') request = ApprovalRequestV2Schema.parse({ ...request, status: 'executed',
        decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2 },
        execution: { executedAtMs: 3, ok: true, result: { items: [] } } });
      return { artifactId: 'workflow-approval' };
    },
    approvalsGet: async () => { lastReadStatus = request?.status; return request ?? null; },
    machinesList: async () => { effects++; return { items: [] }; },
  });
  const store = createInMemoryWorkflowCoordinatorStore();
  const workspace = { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' };
  const abort = new AbortController();
  const coordinator = createTestWorkflowCoordinator({ store,
    executeStep: async () => { throw new Error('Unexpected Agent step'); },
    resolveWorkspace: async () => ({ ok: true, workspace }),
    action: { executor: harness.executor,
      buildContext: async input => ({ ...buildWorkflowActionContext(input), serverId: 'home', serverIdentityId: 'home',
        runtimeAccountId: 'account', defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
        approvalProfileId: null }),
      observeApproval: async ({ artifactId, actionRequestId, actionId, signal, onApproved }) => harness.observeRecordedApprovalExecution({
        artifactId, signal, ...(onApproved ? { onApproved } : {}), expectedOrigin: { actionId: actionId ?? 'discussion.invite', requestId: actionRequestId,
          accountId: 'account', serverIdentityId: 'home', machineId: 'machine' } }),
      // Native execution observation is a transport boundary. F18 must retain
      // the approved launch and consume its terminal evidence, not the receipt.
      observeRun: async run => {
        expect(run.runId).toBe('narrator');
        expect(store.list().find(row => row.blockId === 'list')).toMatchObject({ lifecycle: 'running',
          execution: { awaitedRuns: [{ runId: 'narrator' }] } });
        return { kind: 'completed', result: { value: 'terminal' } };
      } },
  });
  const pending = coordinator.run({ runId: 'approval-push-run',
    definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'list', actionId, input: mode === 'native' ? {
      sessionId: { kind: 'literal', value: 'origin' }, runId: { kind: 'literal', value: 'review' },
      comparisonId: { kind: 'literal', value: 'comparison' },
    } : {} }] },
    inputs: {}, executionTarget: { kind: 'session' }, originSessionId: 'origin', signal: abort.signal,
    origin: { kind: 'direct', originSessionId: 'origin', authenticatedStarterV1: {
      requestRef: 'start-request', requester: { serverId: 'home', accountId: 'account' } } },
    authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } });
  try {
    if (mode !== 'recorded') {
      await vi.waitFor(() => {
        const row = store.list().find(row => row.blockId === 'list');
        expect(row?.lifecycle, row?.reason).toBe('waiting_for_approval');
      });
      if (!request) throw new Error('Missing approval');
      await vi.waitFor(() => expect(wire.sockets.some(socket => socket.connected)).toBe(true));
      if (mode !== 'rejected') {
        // Home publishes the approval before the separate executor returns its result.
        const decision = { kind: 'approve', authority: 'present_user', decidedAtMs: 2 } as const;
        request = ApprovalRequestV2Schema.parse({ ...request, status: 'approved', decision,
          ...(request.automaticChecks ? { automaticChecks: { ...request.automaticChecks, phase: 'passed', humanDecision: decision } } : {}) });
        for (const socket of wire.sockets) socket.update({ t: 'update-artifact', artifactId: 'workflow-approval' });
        await vi.waitFor(() => {
          expect(lastReadStatus).toBe('approved');
          expect(store.list().find(row => row.blockId === 'list')?.lifecycle).toBe('running');
        });
      }
      const output = mode === 'native' ? { runId: 'narrator', comparisonId: 'comparison' } : { items: [] };
      request = ApprovalRequestV2Schema.parse(mode === 'rejected' ? { ...request, status: 'rejected',
        decision: { kind: 'reject', authority: 'present_user', decidedAtMs: 3 } }
        : { ...request, status: 'executed', execution: { executedAtMs: 3, ok: true, result: output } });
      for (const socket of wire.sockets) socket.update({ t: 'update-artifact', artifactId: 'workflow-approval' });
    }
    expect(await pending).toMatchObject(mode === 'rejected' ? { state: 'interrupted', reason: 'approval_rejected' } : { state: 'succeeded' });
    expect(store.list().find(row => row.blockId === 'list')).toMatchObject(mode === 'rejected'
      ? { lifecycle: 'failed', reason: 'approval_rejected' }
      : { lifecycle: 'completed', result: mode === 'native'
        ? { narration: { runId: 'narrator', outcome: 'completed', result: { value: 'terminal' } } } : { items: [] } });
    expect(effects).toBe(0); // Observing approval never dispatches the effect again.
  } finally { abort.abort(); await pending.catch(() => undefined); wire.sockets.length = 0; }
});

it.each([['cancelled', 'canceled'], ['sibling_failed', 'canceled'], ['daemon_restart', 'open'],
  ['cancelled_before_read', 'canceled'], ['daemon_restart_before_read', 'open']] as const)(
  'leaves no question open for a Workflow that ended (%s: %s)', async (ending, expected) => {
  const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
  const credentials = { token, encryption: null };
  const home = 'https://workflow-stop-home.example.test';
  const machineId = 'machine';
  const serverIdentityId = 'srv_workflow_stop_home';
  const app = fastify();
  const features = registerAccountHomeHttp(app, { accountId: 'account', serverId: serverIdentityId });
  registerPlainArtifactRoutes(app, 'account');
  const restoreHttp = installAxiosFastifyAdapter({ app, origin: home });
  const resolveServerFeaturesSnapshot = async () => ({ status: 'ready' as const, provenance: 'authenticated' as const, features });
  const harness = createCliActionExecutorHarness({ token, credentials, mode: 'plain', ctx: null, sessionId: 'origin',
    serverId: 'home', serverIdentityId, serverHttpBaseUrl: home, runtimeActionMachineId: machineId, resolveServerFeaturesSnapshot,
    actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1,
      actions: { 'machines.list': { approvalRequiredSurfaces: ['agent'] } } }), getAccountSettings: () => accountSettingsParse({}) },
  });
  const approvals = createCliApprovalsArtifactStore({ credentials, serverHttpBaseUrl: home, serverId: 'home', serverIdentityId,
    resolveServerFeaturesSnapshot });
  // A plugin Action's Ask, as the installed plugin's own step leaves it in Home.
  const pluginOrigin = { actionId: 'action.invoke', requestId: 'stopped-run/save/0', accountId: 'account', serverIdentityId, machineId };
  const { artifactId: pluginAsk } = await runWithServerHttpBaseUrl(home, () => approvals.targetActionApprovalsCreate({
    request: TargetActionApprovalRequestV1Schema.parse({ v: 1, kind: 'plugin_target_action', status: 'open',
      createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'agent' }, requestedSurface: 'agent', summary: 'Save',
      qualifiedActionId: 'example.channel/actions/save', input: {}, secretInputPaths: [],
      sourceCustody: { kind: 'development', registeredRootId: 'root' }, policyFingerprint: 'a'.repeat(64),
      subjectFingerprint: 'b'.repeat(64), executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
        serverId: 'home', caller: { kind: 'workflowRun', runId: 'stopped-run',
          authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } }, ...pluginOrigin } }),
  }));
  const pluginStatus = async () => (await runWithServerHttpBaseUrl(home, () => approvals.targetActionApprovalsGet({ artifactId: pluginAsk })))?.status;
  const store = createInMemoryWorkflowCoordinatorStore();
  const failSibling = Promise.withResolvers<void>();
  let builtInAsk: string | undefined;
  let pluginOutcome: unknown;
  const stop = new AbortController();
  const endRun = () => stop.abort(ending.startsWith('cancelled') ? WORKFLOW_CANCEL_REQUESTED_ABORT_REASON : new WorkflowRuntimeInterruption());
  const endsBeforeRead = ending.endsWith('_before_read');
  const coordinator = createTestWorkflowCoordinator({ store,
    executeStep: async () => { await failSibling.promise; return { kind: 'failed', code: 'provider_unavailable' }; },
    resolveWorkspace: async () => ({ ok: true, workspace: { machineId, directory: '/repo', checkoutRootPath: '/repo' } }),
    action: { executor: harness.executor,
      buildContext: async input => ({ ...buildWorkflowActionContext(input), serverId: 'home', serverIdentityId,
        runtimeAccountId: 'account', defaultSessionId: 'origin', defaultSessionMachineId: machineId, approvalProfileId: null }),
      observeApproval: async ({ artifactId, actionRequestId, actionId, signal }) => {
        builtInAsk = artifactId;
        if (endsBeforeRead) endRun();
        const shouldWithdrawOnAbort = () => stopsWorkflowOwnedWork(signal);
        const [observed, plugin] = await Promise.all([
          harness.observeRecordedApprovalExecution({ artifactId, signal, shouldWithdrawOnAbort, expectedOrigin: {
            actionId: actionId ?? 'machines.list', requestId: actionRequestId, accountId: 'account', serverIdentityId, machineId } }),
          harness.observeRecordedApprovalExecution({ artifactId: pluginAsk, signal, shouldWithdrawOnAbort, expectedOrigin: pluginOrigin }),
        ]);
        pluginOutcome = plugin;
        return observed;
      }, observeRun: async () => { throw new Error('Unexpected native Run'); } },
  });
  const pending = runWithServerHttpBaseUrl(home, () => coordinator.run({ runId: 'stopped-run', definition: { version: 1, inputs: [],
    defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } }, blocks: [{
    kind: 'parallel', id: 'work', failurePolicy: 'fail_stop', branches: [
      { id: 'save', blocks: [{ kind: 'action', id: 'list', actionId: 'machines.list', input: {} }] },
      { id: 'draft', blocks: [{ kind: 'step', id: 'draw', input: [], result: { kind: 'text' },
        document: { text: 'Draw', references: [], attachments: [] } }] },
    ] }] }, inputs: {}, executionTarget: { kind: 'detached_run' }, originSessionId: 'origin', signal: stop.signal,
    origin: { kind: 'direct', originSessionId: 'origin', authenticatedStarterV1: {
      requestRef: 'start-request', requester: { serverId: 'home', accountId: 'account' } } },
    authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } }));
  void pending.catch(() => undefined);
  try {
    // Both Asks are being watched before the Run ends, unless it ends as they are asked.
    if (endsBeforeRead) await vi.waitFor(() => expect(pluginOutcome).toBeDefined());
    else await vi.waitFor(() => expect(wire.sockets.filter(socket => socket.connected)).toHaveLength(2));
    if (!builtInAsk) throw new Error('Missing approval');
    const statuses = async () => [await runWithServerHttpBaseUrl(home, async () =>
      (await harness.deps.approvalsGet?.({ artifactId: builtInAsk!, serverId: 'home' }))?.status), await pluginStatus()];
    if (!endsBeforeRead) expect(await statuses()).toEqual(['open', 'open']);
    if (ending === 'sibling_failed') failSibling.resolve();
    else if (!endsBeforeRead) endRun();
    await vi.waitFor(() => expect(pluginOutcome).toMatchObject({ ok: false, errorCode: 'cancelled' }));
    expect(await statuses()).toEqual([expected, expected]);
  } finally {
    stop.abort();
    failSibling.resolve();
    await pending.catch(() => undefined);
    wire.sockets.length = 0;
    restoreHttp();
    await app.close();
  }
});

it.each(['account-one-secret', 'account-two-secret', 'stop', 'shared-selection'] as const)(
  'reopens a saved Browser fill and settles its retained question on %s', async reference => {
  const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
  const credentials = { token, encryption: null };
  const home = 'https://workflow-stop-browser-home.example.test';
  const serverIdentityId = 'srv_workflow_stop_browser_home';
  const machineId = 'machine-1';
  const app = fastify();
  const features = registerAccountHomeHttp(app, { accountId: 'account', serverId: serverIdentityId });
  registerPlainArtifactRoutes(app, 'account');
  const restoreHttp = installAxiosFastifyAdapter({ app, origin: home });
  const delivered: string[] = [];
  const harness = createCliActionExecutorHarness({ token, credentials, mode: 'plain', ctx: null,
    sessionId: 'cli-global', serverId: 'home', serverIdentityId, serverHttpBaseUrl: home, runtimeActionMachineId: machineId,
    resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated', features }),
  }, { isApprovalExecutionOriginCurrent: async () => true, confidentialSecretFill: async ({ choice }) => {
    if (choice.kind !== 'once') throw new Error('Expected the opened private answer');
    delivered.push(choice.value);
    return { status: 'filled', code: 'filled' };
  } });
  const step = {
    scenarioId: 'sign-in', stepId: 'enter-password', targetId: 'desktop', occurrence: 1, attempt: 1,
    title: 'Enter the password', verdict: 'passed', moments: [],
    actions: [{ requestId: 'recorded-entry', actionId: 'browser.automation.type', status: 'succeeded',
      withheldOperand: { protection: 'protected', locator: '#password' } }],
  } satisfies ReviewTryItStepResultV1;
  const capture = {
    scenario: { scenarioId: step.scenarioId, targetId: step.targetId, attempt: 1 },
    name: step.title,
    definition: { version: 1, inputs: [], defaults: {}, blocks: [] },
    unresolved: [{ stepId: step.stepId, occurrence: 1, actionIndex: 0, name: step.title,
      reason: 'protected_operand', suggestedInput: 'saved_secret' }],
  } satisfies Parameters<typeof readReviewTestSteps>[0];
  const { definition } = buildReviewTest({ definition: capture.definition, steps: readReviewTestSteps(capture, [step]),
    decisions: { [step.stepId]: 'secret' }, address: 'https://example.test', agentId: null });
  const shared = reference === 'shared-selection';
  const selection = shared
    ? SharedSavedSecretReferenceSelectionV1Schema.parse({ ref: formatSharedSavedSecretRefV1('team-login'), resourceRevision: 7 })
    : { ref: reference };
  const expectedReference = 'resourceRevision' in selection ? { ref: selection.ref, revision: selection.resourceRevision } : selection;
  const runFrom = async (runId: string, startedDefinition: WorkflowDefinitionV1,
    supplied?: Readonly<Record<string, import('@happier-dev/protocol').JsonValue>>) => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const controller = new AbortController();
    let ask: string | undefined;
    const agentCalls: string[] = [];
    const coordinator = createTestWorkflowCoordinator({ store, browserAccountId: 'account',
      resolveWorkspace: async () => ({ ok: true, workspace: { machineId, directory: '/repo', checkoutRootPath: '/repo' } }),
      executeStep: async () => { agentCalls.push('agent'); return { kind: 'failed', code: 'provider_unavailable' }; },
      action: { executor: harness.executor, buildContext: async input => ({ ...buildWorkflowActionContext(input),
        serverId: 'home', serverIdentityId, runtimeAccountId: 'account', defaultSessionMachineId: machineId }),
        resolveBrowserFill: async (input, invocationRecordId) => {
          const { locator, savedSecretReference } = WorkflowBrowserSecretFillInputV1Schema.parse(input);
          return { serverId: serverIdentityId, machineId, purpose: locator, browserSessionId: 'browser', viewId: 'view',
            tabId: 'tab', origin: 'https://example.test', frameId: 'frame', documentId: 'document', navigationGeneration: 1,
            field: { locator, focusId: 'focus', fieldId: 'password' }, savedSecretReference,
            executionOrigin: { kind: 'run', runId, invocationRecordId } };
        },
        observeApproval: ({ artifactId, actionRequestId, actionId, signal }) => {
          ask = artifactId;
          return harness.observeRecordedApprovalExecution({ artifactId, signal, shouldWithdrawOnAbort: () => stopsWorkflowOwnedWork(signal),
            expectedOrigin: { actionId: actionId!, requestId: actionRequestId, accountId: 'account', serverIdentityId, machineId } });
        },
        observeRun: async () => { throw new Error('Unexpected native Run'); } },
    });
    const pending = runWithServerHttpBaseUrl(home, () => coordinator.run({ runId, definition: startedDefinition,
      inputs: resolveWorkflowRunStartInputsV1(startedDefinition, supplied), executionTarget: { kind: 'detached_run' }, signal: controller.signal,
      ...(reference === 'account-one-secret' ? { automationCause: AutomationRunCauseSchema.parse({
        kind: 'trigger', triggerId: 'nightly', triggerKind: 'schedule', triggerRevision: 0, occurredAt: 1,
        evidence: { scheduledFor: 1 },
        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: 'nightly', evidence: { v: 1, kind: 'schedule', scheduledFor: 1 } }),
      }) } : {}),
      origin: { kind: 'direct', authenticatedStarterV1: { requestRef: 'browser-start',
        requester: { serverId: serverIdentityId, accountId: 'account' } } },
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } }));
    void pending.catch(() => undefined);
    try {
      await vi.waitFor(() => {
        const row = store.list().find(row => row.blockId === 'fill_1_1');
        expect(row?.lifecycle, JSON.stringify(row?.failureCause ?? row?.reason)).toBe('waiting_for_approval');
        expect(ask).toBeDefined();
      });
      const readQuestion = () => runWithServerHttpBaseUrl(home, () => harness.deps.approvalsGet?.({ artifactId: ask!, serverId: 'home' }));
      const question = ApprovalRequestV2Schema.parse(await readQuestion());
      expect(question).toMatchObject({ status: 'open', actionArgs: { executionOrigin: { kind: 'run', runId },
      } });
      expect(question.actionArgs).toHaveProperty('savedSecretReference', expectedReference);
      if (reference === 'stop' || shared) {
        controller.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
        await pending.catch(() => undefined);
        expect(await readQuestion()).toMatchObject({ status: 'canceled' });
        expect(delivered).toEqual([]);
      } else {
        const value = `fixture-value-for-${reference}`;
        const answered = await runWithServerHttpBaseUrl(home, () => harness.executor.continueConfidentialApprovalRequest({
          v: 1, actionId: BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1, artifactId: ask!, requestId: question.executionOriginV1.requestId,
          request: question.actionArgs, accountEncryptionMode: 'plain', submit: false, choice: { kind: 'once', value },
        }, { surface: 'rpc', authority: 'present_user', serverId: 'home', serverIdentityId, runtimeAccountId: 'account',
          verifiedRunSecretAnswer: true }));
        expect(answered, JSON.stringify(answered)).toMatchObject({ ok: true, result: { status: 'filled' } });
        for (const socket of wire.sockets) socket.wake();
        await expect(pending).resolves.toMatchObject({ state: 'succeeded' });
        expect(delivered).toEqual([value]);
        expect(JSON.stringify([startedDefinition, store.list(), await readQuestion()])).not.toContain(value);
      }
      expect(agentCalls).toEqual([]);
    } finally {
      controller.abort();
      await pending.catch(() => undefined);
    }
  };
  const runId = `saved-browser-run-${reference}`;
  try {
    await runFrom(runId, definition, { saved_secret: selection });
    if ('resourceRevision' in selection) {
      const repository = await mkdtemp(join(tmpdir(), 'kept-review-test-'));
      try {
        const path = join(repository, 'sign-in.yaml');
        const kept = buildReviewTest({ definition: capture.definition, steps: readReviewTestSteps(capture, [step]),
          decisions: { [step.stepId]: 'secret' }, address: 'https://example.test', agentId: null,
          savedSecrets: new Map([['saved_secret', selection]]) });
        await writeFile(path, await serializeWorkflowDocumentYamlV1({
          kind: 'happier.workflow', version: 1, title: 'Saved fill', definition: kept.definition,
        }));
        const reopened = await parseWorkflowDocumentYamlIngressV1(await readFile(path, 'utf8'));
        if (!reopened.ok) throw new Error('Could not reopen the saved Review test');
        await runFrom(`${runId}-from-file`, reopened.document.definition);
      } finally {
        await rm(repository, { recursive: true, force: true });
      }
    }
  } finally {
    wire.sockets.length = 0;
    restoreHttp();
    await app.close();
  }
});

it.each(['answer', 'target_exit', 'withdrawal_failure', 'withdrawal_conflict', 'retired_before_observer'] as const)(
  'settles a detached Workflow secret request on %s', async mode => {
  const root = await mkdtemp(join(tmpdir(), 'workflow-secret-target-'));
  const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
  const machineId = 'machine';
  const sessionId = 'c223456789012345678901234';
  const home = 'https://workflow-secret-home.example.test';
  const serverIdentityId = 'srv_workflow_secret_home';
  const app = fastify();
  let approvalReads = 0;
  let approvalWrites = 0;
  app.addHook('onResponse', async request => {
    if (request.method === 'GET' && request.routeOptions.url === '/v1/artifacts/:id') approvalReads++;
  });
  app.addHook('preHandler', async (request, reply) => {
    if (request.method !== 'POST' || request.routeOptions.url !== '/v1/artifacts/:id') return;
    approvalWrites++;
    if (mode === 'withdrawal_failure' || mode === 'retired_before_observer') return reply.code(503).send({ error: 'unavailable' });
  });
  const features = registerAccountHomeHttp(app, { accountId: 'account', serverId: serverIdentityId });
  registerPlainArtifactRoutes(app, 'account');
  app.get('/v2/sessions/:sessionId', async request => ({
    session: (request.params as { sessionId: string }).sessionId === sessionId ? createSessionRecordFixture({
      id: sessionId, encryptionMode: 'plain', metadata: JSON.stringify({ machineId, path: root }),
    }) : null,
  }));
  const restoreHttp = installAxiosFastifyAdapter({ app, origin: home });
  const tracked: TrackedSession = { trackingKey: mintSessionTrackingKey(), pid: process.pid, startedBy: 'daemon',
    happySessionId: sessionId, commandSecretCustody: { accountId: 'account', kind: 'local', stateRoot: root } };
  const cleanup: SpawnResourceCleanupByKey = new Map();
  const retire = () => cleanupSessionResources({ trackingKey: tracked.trackingKey,
    spawnResourceCleanupByKey: cleanup, sessionAttachCleanupByKey: new Map() });
  let transcriptRegistrations = 0;
  const harness = createCliActionExecutorHarness({ token, credentials: { token, encryption: null },
    mode: 'plain', ctx: null, sessionId: 'cli-global', serverId: 'home', serverIdentityId, serverHttpBaseUrl: home,
    runtimeActionMachineId: machineId,
    resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated', features }),
  }, {
    isApprovalExecutionOriginCurrent: async () => true,
    resolveSessionSecretRequestTarget: createSessionSecretRequestTargetResolver({
      trackedSessions: new Map([[tracked.trackingKey, tracked]]), cleanup, machineId: () => machineId, daemonAccountId: 'account', isQuiescing: () => false,
      registerTranscriptSecrets: async () => { transcriptRegistrations++; },
    }),
    confidentialActionInputs: createConfidentialActionInputsExecutor({ expectedScopeKey: 'scope',
      expectedAccountId: 'account', serverId: 'home', machineId, readAccountMode: async () => 'plain' }),
  });
  const store = createInMemoryWorkflowCoordinatorStore();
  const workspace = { machineId, directory: root, checkoutRootPath: root };
  const { promise: waitToObserve, resolve: startObserving } = Promise.withResolvers<void>();
  const coordinator = createTestWorkflowCoordinator({ store, resolveWorkspace: async () => ({ ok: true, workspace }),
    executeStep: async () => { throw new Error('Unexpected Agent step'); },
    action: { executor: harness.executor, buildContext: async input => ({ ...buildWorkflowActionContext(input),
      serverId: 'home', serverIdentityId, runtimeAccountId: 'account', defaultSessionId: input.originSessionId,
      defaultSessionMachineId: machineId }),
      observeApproval: async ({ artifactId, actionRequestId, actionId, signal }) => {
        if (mode === 'retired_before_observer') await waitToObserve;
        return harness.observeRecordedApprovalExecution({
          artifactId, signal, expectedOrigin: { actionId: actionId ?? SECRET_REQUEST_ACTION_ID_V1, requestId: actionRequestId,
            accountId: 'account', serverIdentityId, machineId },
          ...(mode === 'withdrawal_conflict' ? { accountEncryptionMode: 'plain', authorizationHeaders: async () => ({
            [requesterAccountEncryptionMode]: 'plain',
          }) } : {}),
        });
      }, observeRun: async () => { throw new Error('Unexpected native Run'); } },
  });
  const input = { purpose: 'Read an authorized test value', delivery: { kind: 'session_commands', variable: 'API_TOKEN' } };
  const signal = new AbortController();
  const pending = coordinator.run({ runId: 'detached-secret-run', definition: { version: 1, inputs: [], defaults: {}, blocks: [{
    kind: 'action', id: 'secret', actionId: SECRET_REQUEST_ACTION_ID_V1,
    input: { purpose: { kind: 'literal', value: input.purpose }, delivery: { kind: 'literal', value: input.delivery } },
  }] }, inputs: {}, executionTarget: { kind: 'detached_run' }, originSessionId: sessionId, signal: signal.signal,
  origin: { kind: 'direct', originSessionId: sessionId, authenticatedStarterV1: {
    requestRef: 'start-request', requester: { serverId: 'home', accountId: 'account' },
  } }, authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } });
  void pending.catch(() => undefined);
  try {
    await vi.waitFor(() => {
      const row = store.list().find(row => row.blockId === 'secret');
      expect(row?.lifecycle, row?.reason).toBe('waiting_for_approval');
    });
    if (mode !== 'retired_before_observer') await vi.waitFor(() => expect(approvalReads).toBeGreaterThan(0));
    const execution = store.list().find(row => row.blockId === 'secret')?.execution;
    const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(execution?.kind === 'action' ? execution.output : undefined);
    const readApproval = async () => ApprovalRequestV2Schema.parse(await runWithServerHttpBaseUrl(home,
      () => harness.deps.approvalsGet?.({ artifactId, serverId: 'home' })));
    const reviewed = await readApproval();
    expect(reviewed).toMatchObject({ status: 'open', executionOriginV1: {
      sessionId, machineId, caller: { kind: 'workflowRun', runId: 'detached-secret-run' },
    } });
    const { requestId } = reviewed.executionOriginV1;
    const answer = (request = input) => harness.executor.continueConfidentialApprovalRequest({ v: 1, kind: 'action_inputs',
      actionId: SECRET_REQUEST_ACTION_ID_V1, accountEncryptionMode: 'plain', artifactId, requestId, request,
      machineId, serverId: 'home', choices: [{ path: 'value', choice: { kind: 'once', value: 'workflow-secret-canary' } }],
    }, { surface: 'rpc', authority: 'present_user', serverId: 'home', serverIdentityId, runtimeAccountId: 'account' });
    if (mode === 'withdrawal_conflict') {
      // Another actor records its decision without this process's notification.
      const approvalStore = createCliApprovalsArtifactStore({ credentials: { token, encryption: null },
        serverHttpBaseUrl: home, serverId: 'home' });
      const now = Date.now();
      await expect(runWithServerHttpBaseUrl(home, () => approvalStore.approvalsUpdate({ artifactId, serverId: 'home',
        expectedStatus: 'open', request: { ...settleApprovalRequestReplayInputs(reviewed), status: 'rejected', updatedAtMs: now,
          decision: { kind: 'reject', authority: 'present_user', decidedAtMs: now } },
      }))).resolves.toEqual({ ok: true });
      await expectPromiseStillPending(pending);
      await expect(retire()).resolves.toBe(true);
      await vi.waitFor(() => expect(store.list().find(row => row.blockId === 'secret'))
        .toMatchObject({ lifecycle: 'failed', reason: 'approval_rejected' }));
      await expect(pending).resolves.toMatchObject({ state: 'interrupted', reason: 'approval_rejected' });
      expect(await readdir(root)).toEqual([]);
    } else if (mode === 'answer') {
      await expect(answer()).resolves.toMatchObject({ ok: true, result: { kind: 'delivered', variable: 'API_TOKEN' } });
      await expect(pending).resolves.toMatchObject({ state: 'succeeded' });
      expect(await readdir(root)).toHaveLength(1);
      expect(transcriptRegistrations).toBe(1);
      // The confirmation can be lost after delivery; the same answer reads the recorded outcome and delivers nothing.
      const writes = approvalWrites;
      await expect(answer()).resolves.toMatchObject({ ok: true, result: { kind: 'delivered', variable: 'API_TOKEN' } });
      await expect(answer({ ...input, purpose: 'Read another value' })).resolves
        .toEqual({ ok: false, errorCode: 'approval_stale', error: 'approval_stale' });
      expect(await readdir(root)).toHaveLength(1);
      expect(transcriptRegistrations).toBe(1);
      expect(approvalWrites).toBe(writes);
      const completedReads = approvalReads;
      await expect(retire()).resolves.toBe(true);
      expect(await readdir(root)).toEqual([]);
      expect(approvalReads).toBe(completedReads);
    } else {
      if (mode === 'withdrawal_failure') {
        const now = Date.now();
        getSharedBlockingApprovalCoordinator().notifyApprovalUpdated({ artifactId, request: ApprovalRequestV2Schema.parse({
          ...reviewed, status: 'failed', updatedAtMs: now,
          preview: { ...Object.assign({}, reviewed.preview), sessionSecretRequestInstance: mintSessionTrackingKey() },
          execution: { ok: false, executedAtMs: now, effectAttempted: false, errorCode: 'target_unavailable', error: 'target_unavailable' },
        }) });
        await expectPromiseStillPending(pending);
      }
      await expect(retire()).resolves.toBe(true);
      expect(approvalWrites).toBeGreaterThan(0);
      if (mode === 'withdrawal_failure' || mode === 'retired_before_observer') {
        await expect(readApproval()).resolves.toMatchObject({ status: 'open' });
      } else {
        await expect(readApproval()).resolves.toMatchObject({ status: 'failed',
          execution: { ok: false, errorCode: 'target_unavailable', effectAttempted: false } });
      }
      startObserving();
      await vi.waitFor(() => expect(store.list().find(row => row.blockId === 'secret'))
        .toMatchObject({ lifecycle: 'failed', reason: 'target_unavailable' }));
      await expect(pending).resolves.toMatchObject({ state: 'interrupted', reason: 'target_unavailable' });
      if (mode === 'target_exit') await expect(answer()).resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable' });
      expect(await readdir(root)).toEqual([]);
      expect(transcriptRegistrations).toBe(0);
    }
  } finally {
    signal.abort();
    startObserving();
    await pending.catch(() => undefined);
    await retire();
    wire.sockets.length = 0;
    restoreHttp();
    await app.close();
    await rm(root, { force: true, recursive: true });
  }
});

function createApprovalRequest(overrides: Partial<ApprovalRequestV1> = {}): ApprovalRequestV1 {
  return {
    v: 1,
    status: 'open',
    createdAtMs: 1,
    updatedAtMs: 1,
    createdBy: { surface: 'agent', sessionId: 'sess_1' },
    requestedSurface: 'agent',
    actionId: 'session.list',
    actionArgs: { limit: 10 },
    summary: 'Approve listing sessions',
    preview: { actionId: 'session.list', actionArgs: { limit: 10 } },
    ...overrides,
  } as ApprovalRequestV1;
}

async function expectPromiseStillPending(promise: Promise<unknown>): Promise<void> {
  const settled = await Promise.race([
    promise.then(() => true, () => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 20)),
  ]);
  expect(settled).toBe(false);
}

describe('createCliActionExecutorHarness', () => {
  it('projects accepted context only from the exact bound Session without guessing a Project', async () => {
    let projectReads = 0;
    let projectKey: string | null = 'accepted-project';
    const { deps } = createCliActionExecutorHarness({ token: 'fixture-token', sessionId: 'bound-session',
      mode: 'plain', ctx: null, serverId: 'home', serverIdentityId: 'home',
      serverHttpBaseUrl: 'https://home.invalid',
      getCurrentSessionMetadata: () => ({ machineId: 'bound-machine', path: '/work', id: 'incidental-project' }),
      getCurrentSessionProjectKey: () => { projectReads++; return projectKey; },
    });
    expect(projectReads).toBe(0);
    expect(await deps.prepareApprovalExecutionOriginContext?.({ targetSessionId: 'bound-session' }))
      .toMatchObject({ automationSubjects: [{ role: 'context', subject: {
        kind: 'machine', serverId: 'home', machineId: 'bound-machine',
      } }, { role: 'context', subject: { kind: 'project', serverId: 'home', projectKey: 'accepted-project' } }] });
    expect(await deps.prepareApprovalExecutionOriginContext?.({ targetSessionId: 'other-session' }))
      .not.toHaveProperty('automationSubjects');
    expect(await deps.prepareApprovalExecutionOriginContext?.({ targetSessionId: null }))
      .not.toHaveProperty('automationSubjects');
    expect(projectReads).toBe(1);
    const admitted = await deps.prepareApprovalExecutionOriginContext?.({ targetSessionId: 'bound-session' });
    projectKey = null;
    expect((await deps.prepareApprovalExecutionOriginContext?.({ targetSessionId: 'bound-session' }))?.automationSubjects)
      .toEqual([{ role: 'context', subject: { kind: 'machine', serverId: 'home', machineId: 'bound-machine' } }]);
    expect(admitted?.automationSubjects).toContainEqual({ role: 'context',
      subject: { kind: 'project', serverId: 'home', projectKey: 'accepted-project' } });
  });

  it('includes an available approvalProfile subject for bound and credentialed non-bound target Sessions while omitting unavailable profiles', async () => {
    const home = 'https://profile-origin-home.example.test';
    const app = fastify();
    const restoreHttp = installAxiosFastifyAdapter({ app, origin: home });
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'actor' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    const features = registerAccountHomeHttp(app, { accountId: 'actor', serverId: 'srv_home' });
    const artifacts = registerPlainArtifactRoutes(app, 'actor');
    const availableProfileId = 'profile-readable';
    const unavailableProfileId = 'profile-missing';
    const artifactContent: Parameters<typeof buildApprovalProfileArtifactHeaderV1>[0] = { kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile: { name: 'Readable check' } };
    artifacts.seed(
      availableProfileId,
      encodePlainArtifactStoredContent(buildApprovalProfileArtifactHeaderV1(artifactContent)),
      encodePlainArtifactStoredContent({ body: JSON.stringify(artifactContent) }),
    );
    const withProfileSessionId = 'c223456789012345678901234';
    const unavailableProfileSessionId = 'c323456789012345678901234';
    app.get('/v2/sessions/:sessionId', async request => {
      const id = (request.params as { sessionId: string }).sessionId;
      if (id === withProfileSessionId) {
        return {
          session: {
            ...createSessionRecordFixture({
              id,
              encryptionMode: 'plain',
              metadata: JSON.stringify({ machineId: 'target-machine', path: '/repo', approvalProfileId: availableProfileId }),
            }),
            projectKey: 'target-project',
          },
        };
      }
      if (id === unavailableProfileSessionId) {
        return {
          session: createSessionRecordFixture({
            id,
            encryptionMode: 'plain',
            metadata: JSON.stringify({ machineId: 'target-machine', path: '/repo', approvalProfileId: unavailableProfileId }),
          }),
        };
      }
      return { session: null };
    });
    const featureFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(features));
    try {
      const boundHarness = createCliActionExecutorHarness({
        token,
        credentials,
        sessionId: 'bound-session',
        mode: 'plain',
        ctx: null,
        serverId: 'home',
        serverIdentityId: 'srv_home',
        serverHttpBaseUrl: home,
        getCurrentSessionMetadata: () => ({ machineId: 'bound-machine', path: '/work', approvalProfileId: availableProfileId }),
        getCurrentSessionProjectKey: () => 'bound-project',
        resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated', features }),
      });
      await expect(boundHarness.deps.prepareApprovalExecutionOriginContext?.({ targetSessionId: 'bound-session' }))
        .resolves.toMatchObject({
          serverIdentityId: 'srv_home',
          defaultSessionMachineId: 'bound-machine',
          automationSubjects: [
            { role: 'context', subject: { kind: 'machine', serverId: 'srv_home', machineId: 'bound-machine' } },
            { role: 'context', subject: { kind: 'project', serverId: 'srv_home', projectKey: 'bound-project' } },
            { role: 'context', subject: { kind: 'approvalProfile', serverId: 'srv_home', profileId: availableProfileId } },
          ],
        });

      const cliHarness = createCliActionExecutorHarness({
        token,
        credentials,
        sessionId: 'cli-global',
        mode: 'plain',
        ctx: null,
        serverId: 'home',
        serverIdentityId: 'srv_home',
        serverHttpBaseUrl: home,
        resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated', features }),
      });
      await expect(cliHarness.deps.prepareApprovalExecutionOriginContext?.({ targetSessionId: withProfileSessionId }))
        .resolves.toMatchObject({
          serverIdentityId: 'srv_home',
          defaultSessionMachineId: 'target-machine',
          automationSubjects: [
            { role: 'context', subject: { kind: 'machine', serverId: 'srv_home', machineId: 'target-machine' } },
            { role: 'context', subject: { kind: 'project', serverId: 'srv_home', projectKey: 'target-project' } },
            { role: 'context', subject: { kind: 'approvalProfile', serverId: 'srv_home', profileId: availableProfileId } },
          ],
        });
      await expect(cliHarness.deps.prepareApprovalExecutionOriginContext?.({ targetSessionId: unavailableProfileSessionId }))
        .resolves.toMatchObject({
          serverIdentityId: 'srv_home',
          defaultSessionMachineId: 'target-machine',
          automationSubjects: [
            { role: 'context', subject: { kind: 'machine', serverId: 'srv_home', machineId: 'target-machine' } },
          ],
        });
    } finally {
      featureFetch.mockRestore();
      restoreHttp();
      await app.close();
    }
  });

  it.each(['authenticated', 'public'] as const)('records only an authenticated Home learned after Session harness creation (%s)', async provenance => {
    const serverId = 'stack_agent-qa-prs-issues__id_default';
    const serverIdentityId = 'srv_approval-home';
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const settings = normalizeActionsSettingsV1({ v: 1, actions: {
      'session.list': { approvalRequiredSurfaces: ['agent'] },
    } });
    const retained: ApprovalRequestV2[] = [];
    let snapshot: import('@/features/serverFeaturesClient').CliServerFeaturesSnapshot | undefined;
    let observations = 0;
    const { executor } = createCliActionExecutorHarness({ token, credentials: { token, encryption: null },
      sessionId: 'source', mode: 'plain', ctx: null, serverId, serverHttpBaseUrl: 'https://approval-home.test',
      getCurrentSessionMetadata: () => ({ machineId: 'machine', path: '/work' }),
      actionsSettingsProvider: { getActionsSettings: () => settings, getAccountSettings: () => accountSettingsParse({}) },
      resolveServerFeaturesSnapshot: async () => { observations++; return snapshot; },
    }, {
      // Artifact persistence is the boundary; origin construction and policy stay real.
      approvalsCreate: async ({ request }) => {
        retained.push(ApprovalRequestV2Schema.parse(request));
        return { artifactId: `review-${retained.length}` };
      },
    });
    snapshot = { status: 'ready', provenance, features: FeaturesResponseSchema.parse({
      features: {}, capabilities: { serverIdentity: { serverIdentityId } },
    }) };
    for (let index = 0; index < 20; index++) {
      const result = await executor.execute('session.list', { limit: 10 }, {
        surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' },
        defaultSessionId: 'source', defaultSessionMachineId: 'machine', actionRequestId: `request-${index}`,
        sessionListAccess: 'current_session',
      });
      expect(result, result.ok ? 'ok' : result.errorCode).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    }
    expect(retained).toHaveLength(20);
    expect(retained.map(request => request.executionOriginV1.serverId)).toEqual(Array(20).fill(serverId));
    expect(retained.map(request => request.executionOriginV1.serverIdentityId))
      .toEqual(Array(20).fill(provenance === 'authenticated' ? serverIdentityId : undefined));
    expect(retained.map(request => buildApprovalRequestArtifactHeaderV1(request).serverIdentityId))
      .toEqual(Array(20).fill(provenance === 'authenticated' ? serverIdentityId : undefined));
    expect(observations).toBe(20);
  });

  it('returns the same-host live result when its recorded receipt arrives before the decision callback', async () => {
    const home = 'https://approval-home.example.test';
    const app = fastify();
    const restoreHttp = installAxiosFastifyAdapter({ app, origin: home });
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`, encryption: null };
    const features = registerAccountHomeHttp(app, { accountId: 'owner', serverId: 'srv_home' });
    const featureHttp = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(features));
    const currentness = createDaemonApprovalExecutionOriginCurrentnessFromCredentials({ credentials,
      machineId: 'machine', serverId: 'home', serverApiUrl: home,
      // This is the OS/installation identity boundary; currentness logic stays real.
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: 'srv_home' }) });
    const actionId = 'connectedServices.authentication.beginConnect';
    const input = { service: { pluginId: 'example.accounts', localId: 'service' }, modeId: 'oauth' };
    const live = { status: 'awaitingOAuth', attemptId: 'attempt', callbackUrl: 'https://callback.example.test/',
      authorizationUrl: 'https://authorize.example.test/' };
    let request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId, actionArgs: input, summary: 'Connect',
      approval: { flow: 'deferred', result: 'required' },
      executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
        serverId: 'home', serverIdentityId: 'srv_home', accountId: 'owner', machineId: 'machine', actionId, requestId: 'connect-request' } });
    let releaseDecision!: () => void;
    const heldDecision = new Promise<void>(resolve => { releaseDecision = resolve; });
    let receiptRead = false;
    let effects = 0;
    let reportDecision!: (result: import('@happier-dev/protocol').ActionExecuteResult) => void;
    const decided = new Promise<import('@happier-dev/protocol').ActionExecuteResult>(resolve => { reportDecision = resolve; });
    const context = { surface: 'cli' as const, authority: 'present_user' as const,
      actionCaller: { kind: 'host' as const }, serverId: 'home', serverIdentityId: 'srv_home', runtimeAccountId: 'owner' };
    const harness = createCliActionExecutorHarness({ token: credentials.token, credentials, sessionId: '', mode: 'plain', ctx: null,
      serverId: 'home', serverIdentityId: 'srv_home', serverHttpBaseUrl: home }, { ...createUnavailableActionTransportDeps(),
      isApprovalExecutionOriginCurrent: currentness,
      // Artifact persistence and the native authentication transport are boundaries.
      approvalsGet: async () => { if (request.status === 'executed') receiptRead = true; return request; },
      approvalsUpdate: async args => {
        request = ApprovalRequestV2Schema.parse(args.request);
        for (const socket of wire.sockets) socket.update({ t: 'account-change' });
        return { ok: true };
      },
      connectedServiceAction: async () => { effects++; return live; },
    });
    const result = consumeDeferredCliApprovalResult({ ok: true, result: {
      kind: 'approval_request_created', artifactId: 'connect', actionId,
    } }, { onApprovalRequested: async (_id, _signal, decide) => {
      const decision = await decide('approve');
      reportDecision(decision);
      await heldDecision;
      return decision;
    }, execute: harness.executor.execute, token: credentials.token, serverHttpBaseUrl: home, context });
    void result.catch(() => undefined);
    try {
      const decision = await decided;
      expect(decision.ok ? 'ok' : decision.errorCode).toBe('ok');
      expect(decision).toMatchObject({ ok: true, result: { liveExecution: { ok: true, result: live } } });
      await vi.waitFor(() => expect(receiptRead).toBe(true));
      releaseDecision();
      expect(await result).toEqual({ ok: true, result: live });
      const collected = await consumeDeferredCliApprovalResult({ ok: true, result: {
        kind: 'approval_request_created', artifactId: 'connect', actionId,
      } }, { onApprovalRequested: (_id, signal) => new Promise<void>(resolve => {
        signal.addEventListener('abort', () => resolve(), { once: true });
      }), execute: harness.executor.execute, token: credentials.token, serverHttpBaseUrl: home, context });
      expect(collected).toMatchObject({ ok: false, errorCode: 'approval_result_held' });
      expect(effects).toBe(1);
      expect(JSON.stringify(request)).not.toContain(live.authorizationUrl);
    } finally { releaseDecision(); await result.catch(() => undefined); restoreHttp(); featureHttp.mockRestore(); await app.close(); }
  });

  it.each(['original', 'different-request'] as const)('collects an approved Provider refresh only for its %s caller', async caller => {
    const actionId = 'providers.models.refresh';
    const artifactId = 'provider-refresh';
    const home = 'https://approval-home.example.test';
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`, encryption: null };
    const result = { status: 'success', connectionId: 'gateway', connectionRevision: 1,
      manualModelPolicy: 'allowed', modelLoadAction: 'descriptor_absent', models: [
        { id: 'refreshed-model', source: 'probe', stale: false, loadState: 'unknown', visibility: 'visible' },
      ] };
    const origin = { actionId, requestId: 'refresh-request', accountId: 'owner', serverIdentityId: 'srv_home', machineId: 'machine' };
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'executed', createdAtMs: 1, updatedAtMs: 2,
      createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId,
      actionArgs: { machineId: 'machine', connectionId: 'gateway', forceRefresh: true }, summary: 'Refresh Provider models',
      approval: { flow: 'deferred', result: 'required' }, decision: { kind: 'approve', decidedAtMs: 2 },
      executionOriginV1: { ...origin, v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' }, serverId: 'home' },
      execution: { ok: true, executedAtMs: 2, result },
    });
    const harness = createCliActionExecutorHarness({ token: credentials.token, credentials, sessionId: '', mode: 'plain', ctx: null,
      serverId: 'home', serverIdentityId: 'srv_home', serverHttpBaseUrl: home }, {
      ...createUnavailableActionTransportDeps(), approvalsGet: async () => request,
      providerActionExecute: async () => { throw new Error('Refresh must not be replayed to collect its result'); },
    });
    const context = { surface: 'cli' as const, authority: 'present_user' as const,
      actionCaller: { kind: 'host' as const }, serverId: 'home', serverIdentityId: 'srv_home', runtimeAccountId: 'owner' };
    const publicRead = await harness.executor.execute('approval.request.get', { artifactId }, context);
    expect(publicRead).toMatchObject({ ok: true, result: { request: { status: 'executed' } } });
    expect(JSON.stringify(publicRead)).not.toContain('refreshed-model');

    const settled = await consumeDeferredCliApprovalResult({ ok: true, result: {
      kind: 'approval_request_created', artifactId, actionId,
    } }, { execute: harness.executor.execute, context, token: credentials.token, serverHttpBaseUrl: home,
      readRecordedExecution: (artifactId, signal) => harness.observeRecordedApprovalExecution({ artifactId, signal, terminalReceipt: true,
        expectedOrigin: { ...origin, requestId: caller === 'original' ? origin.requestId : 'other-request' } }),
      onApprovalRequested: (_id, signal) => new Promise<void>(resolve => {
        signal.addEventListener('abort', () => resolve(), { once: true });
      }),
    });
    expect(settled).toEqual(caller === 'original' ? { ok: true, result }
      : { ok: false, errorCode: 'approval_stale', error: 'approval_stale' });
  });

  it.each(['write refused', 'cancelled'] as const)('leaves the Ask open and releases the terminal observer when %s', async mode => {
    const artifactId = 'local-blocking-approval';
    const actionId = 'providers.models.refresh';
    const input = { machineId: 'machine', connectionId: 'gateway', forceRefresh: true };
    const refusal = { ok: false as const, errorCode: 'artifact_unavailable', error: 'approval write unavailable' };
    const cancellation = { ok: false as const, errorCode: 'cancelled', error: 'cancelled' };
    const lifetime = new AbortController();
    let request: ApprovalRequestV1 | ApprovalRequestV2 | undefined;
    const commit = vi.fn(async () => refusal);
    const effect = vi.fn(async () => ({ ok: true as const, result: { ok: true } }));
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`, encryption: null };
    const terminalInput = Object.assign(new PassThrough(), { isTTY: true });
    const terminalOutput = Object.assign(new PassThrough(), { isTTY: true });
    const stdin = Object.getOwnPropertyDescriptor(process, 'stdin')!;
    const stderr = Object.getOwnPropertyDescriptor(process, 'stderr')!;
    Object.defineProperties(process, {
      stdin: { configurable: true, value: terminalInput },
      stderr: { configurable: true, value: terminalOutput },
    });
    const prompted = new Promise<void>(resolve => {
      terminalOutput.on('data', text => { if (String(text).includes('Approve this Action?')) resolve(); });
    });
    const present = createCliActionApprovalPresenter({ actionId, json: false, envelopeKind: 'actions_invoke' });
    const harness = createCliActionExecutorHarness({ token: credentials.token, credentials, sessionId: '', mode: 'plain', ctx: null,
      serverId: 'home', serverIdentityId: 'srv_home', serverHttpBaseUrl: 'https://approval-home.example.test',
      onApprovalRequested: present }, {
      ...createUnavailableActionTransportDeps(),
      approvalsCreate: async args => { request = args.request; return { artifactId }; },
      approvalsGet: async () => request ?? null,
      approvalsUpdate: commit,
    });
    const waiting = harness.executor.requestApprovalForAdmittedInvocation({ actionId, input, execute: effect,
      context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        actionRequestId: 'local-blocking-request', signal: lifetime.signal } });
    let outcome: Awaited<typeof waiting> | undefined;
    void waiting.then(value => { outcome = value; }, () => {});
    try {
      await vi.waitFor(() => expect(request?.status).toBe('open'));
      let promptShown = false;
      void prompted.then(() => { promptShown = true; });
      await vi.waitFor(() => expect(promptShown).toBe(true));
      terminalInput.write(mode === 'cancelled' ? '\u0003' : 'y\r');
      expect(request?.status).toBe('open');
      await vi.waitFor(() => expect(outcome).toMatchObject(mode === 'cancelled' ? cancellation : refusal));
      expect(commit).toHaveBeenCalledTimes(mode === 'cancelled' ? 0 : 1);
      expect(effect).not.toHaveBeenCalled();
      expect(request?.status).toBe('open');
      expect(wire.sockets.every(socket => !socket.connected && socket.listenerCount() === 0)).toBe(true);
    } finally {
      lifetime.abort();
      await waiting.catch(() => undefined);
      Object.defineProperties(process, { stdin, stderr });
      terminalInput.destroy();
      terminalOutput.destroy();
    }
  });

  it('says in the terminal what a page gets when no daemon runs the request', async () => {
    const actionId = 'widgets.definition.create';
    let request: Parameters<NonNullable<ActionExecutorDeps['approvalsUpdate']>>[0]['request'] | undefined;
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`, encryption: null };
    const terminalInput = Object.assign(new PassThrough(), { isTTY: true });
    const terminalOutput = Object.assign(new PassThrough(), { isTTY: true });
    const stdin = Object.getOwnPropertyDescriptor(process, 'stdin')!;
    const stderr = Object.getOwnPropertyDescriptor(process, 'stderr')!;
    Object.defineProperties(process, {
      stdin: { configurable: true, value: terminalInput },
      stderr: { configurable: true, value: terminalOutput },
    });
    let shown = '';
    terminalOutput.on('data', text => { shown += String(text); });
    const lifetime = new AbortController();
    const harness = createCliActionExecutorHarness({ token: credentials.token, credentials, sessionId: '', mode: 'plain', ctx: null,
      serverId: 'home', serverIdentityId: 'srv_home', serverHttpBaseUrl: 'https://approval-home.example.test',
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['cli'] } } }),
        getAccountSettings: () => accountSettingsParse({}) },
      onApprovalRequested: createCliActionApprovalPresenter({ actionId, json: false, envelopeKind: 'actions_invoke' }) }, {
      ...createUnavailableActionTransportDeps(),
      widgetAccountScope: () => ({ serverId: 'srv_home', accountId: 'owner' }),
      approvalsCreate: async args => { request = args.request; return { artifactId: 'page-approval' }; },
      approvalsGet: async () => request ?? null,
      approvalsUpdate: async args => { request = args.request; return { ok: true as const }; },
    });
    const definition = { name: 'Look up messages', sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
      inputs: { fields: [] }, inputSchema: { type: 'object', additionalProperties: false },
      body: { kind: 'html', source: artifactHtmlBundleFromBodyV1('<p>Messages</p>'),
        requestedCapabilities: { network: 'none', hostMethods: ['executeAction'], actions: ['session.archive'] } } };
    // The person's own command: `execute` prepares the request that the question shows.
    const waiting = harness.executor.execute(actionId, { account: { serverId: 'srv_home', accountId: 'owner' },
      artifactId: '11111111-1111-4111-8111-111111111111', definition },
      { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home', serverIdentityId: 'srv_home',
        actionRequestId: 'page-request', signal: lifetime.signal });
    let outcome: Awaited<typeof waiting> | undefined;
    void waiting.then(value => { outcome = value; }, () => {});
    try {
      await vi.waitFor(() => expect(shown + JSON.stringify(outcome ?? '')).toContain('[y/N]'));
      expect(shown).toContain('Actions: Archive Session');
      terminalInput.write('n\r');
      await vi.waitFor(() => expect(outcome).toMatchObject({ ok: false, errorCode: 'approval_rejected' }));
    } finally {
      lifetime.abort();
      await waiting.catch(() => undefined);
      Object.defineProperties(process, { stdin, stderr });
      terminalInput.destroy();
      terminalOutput.destroy();
    }
  });

  it('settles a waiting terminal when its Session secret target ends', async () => {
    const artifactId = 'exited-secret-target';
    const actionId = 'secrets.request';
    const failure = { ok: false as const, errorCode: 'target_unavailable', error: 'target_unavailable', effectAttempted: false };
    const receipt = ApprovalRequestGetResultV1Schema.parse({ artifactId, canAllow: false,
      queryPlan: { kind: 'approval_artifact_id_lookup', backingStore: 'ArtifactStore',
        boundedBy: artifactId, hydratedTranscripts: false }, request: {
      v: 2, status: 'failed', createdAtMs: 1, updatedAtMs: 2,
      createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId,
      actionArgs: { purpose: 'Authenticate this command', delivery: { kind: 'session_commands', variable: 'API_TOKEN' } },
      summary: 'Request a secret', approval: { flow: 'deferred', result: 'required' },
      executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
        serverId: 'home', actionId, requestId: 'secret-request' },
      execution: { ...failure, executedAtMs: 2 },
    } });
    const lifetime = new AbortController();
    const execute = vi.fn(async () => ({ ok: true as const, result: receipt }));
    const result = consumeDeferredCliApprovalResult({ ok: true, result: {
      kind: 'approval_request_created', artifactId, actionId,
    } }, { execute, context: { surface: 'cli', signal: lifetime.signal },
      token: 'token', serverHttpBaseUrl: 'https://approval-home.example.test',
      onApprovalRequested: (_id, signal) => new Promise<void>(resolve => {
        signal.addEventListener('abort', () => resolve(), { once: true });
      }) });
    let observed: Awaited<typeof result> | undefined;
    void result.then(value => { observed = value; }, () => undefined);
    try {
      await vi.waitFor(() => expect(observed).toEqual(failure));
      expect(execute).toHaveBeenCalledWith('approval.request.get', { artifactId }, expect.anything());
    } finally {
      lifetime.abort();
      await result.catch(() => undefined);
    }
  });

  it('keeps the local decision result when that decision revokes the observing credential', async () => {
    const artifactId = 'self-remove';
    const actionId = 'machines.remove';
    const live = { status: 'revoked_cleanup_pending' };
    const open = ApprovalRequestGetResultV1Schema.parse({ artifactId, canAllow: true,
      queryPlan: { kind: 'approval_artifact_id_lookup', backingStore: 'ArtifactStore',
        boundedBy: artifactId, hydratedTranscripts: false }, request: {
      v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId,
      actionArgs: { serverId: 'home', machineId: 'this-machine' },
      summary: 'Remove machine', approval: { flow: 'deferred', result: 'required' },
      executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
        serverId: 'home', actionId, requestId: 'self-remove-request' },
    } });
    const execute: Parameters<typeof consumeDeferredCliApprovalResult>[1]['execute'] = async requested => {
      if (requested === 'approval.request.get') return { ok: true, result: open };
      if (requested !== 'approval.request.decide') throw new Error(`unexpected ${requested}`);
      // The approved removal revokes this Machine: Home closes its Account socket
      // and refuses the observer's reconnect before the decision call returns.
      await vi.waitFor(() => expect(wire.sockets.some(socket => socket.connected)).toBe(true));
      wire.state.refuseAuth = true;
      for (const socket of wire.sockets) socket.drop();
      await vi.waitFor(() => expect(wire.state.refusals).toBeGreaterThan(0));
      await new Promise(resolve => setTimeout(resolve, 20));
      return { ok: true, result: { ok: true, status: 'executed', liveExecution: { ok: true, result: live } } };
    };
    try {
      await expect(consumeDeferredCliApprovalResult({ ok: true, result: {
        kind: 'approval_request_created', artifactId, actionId,
      } }, { execute, context: { surface: 'cli' }, token: 'token',
        serverHttpBaseUrl: 'https://approval-home.example.test',
        onApprovalRequested: (_id, _signal, decide) => decide('approve') })).resolves.toEqual({ ok: true, result: live });
    } finally {
      wire.state.refuseAuth = false;
      wire.state.refusals = 0;
      wire.sockets.length = 0;
    }
  });

  it.each(['live', 'recorded', 'late-recorded', 'notification', 'refused', 'rejected'] as const)(
    'consumes one forwarded approval without resubmitting its Action (%s)', async delivery => {
      const pending = { kind: 'approval_request_created', artifactId: 'forwarded-approval', actionId: 'browser.diagnostics.snapshot' };
      const receipt = { v: 1, machineId: 'machine', generatedAt: 1, refreshState: 'idle', events: [], diagnostics: [] };
      const failure = { ok: false as const, errorCode: 'approval_rejected', error: 'approval_rejected' };
      let releaseRead!: () => void;
      const initialRead = new Promise<void>(resolve => { releaseRead = resolve; });
      let completed = delivery !== 'late-recorded';
      const notification = vi.fn(async (_id: string, signal: AbortSignal) => {
        if (delivery === 'late-recorded') {
          await initialRead;
          await new Promise<void>(resolve => setImmediate(resolve));
          completed = true; // The deciding host persisted completion; its push is lost.
        }
        return delivery === 'notification' ? await new Promise<void>(resolve => {
          signal.addEventListener('abort', () => resolve(), { once: true });
        }) : delivery === 'refused' ? failure
          : { ok: true as const, result: { ok: true, status: delivery === 'rejected' ? 'rejected' : 'executed',
            ...(delivery === 'live' ? { liveExecution: { ok: true, result: receipt } } : {}) } };
      });
      // The installed browser adapter is an OS/daemon transport boundary.
      const native = vi.fn(async () => pending);
      const read = vi.fn(async () => {
        const terminal = completed;
        releaseRead();
        return ApprovalRequestV2Schema.parse({ v: 2, createdAtMs: 1, updatedAtMs: 2,
        createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId: pending.actionId,
        actionArgs: { browserSessionId: 'session', viewId: 'view' }, summary: 'Browser diagnostics',
        executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
          serverId: 'home', actionId: pending.actionId, requestId: 'browser-request' },
        status: !terminal ? 'open' : delivery === 'rejected' ? 'rejected' : 'executed',
        ...(terminal ? { decision: { kind: delivery === 'rejected' ? 'reject' : 'approve', decidedAtMs: 2 } } : {}),
        ...(!terminal || delivery === 'rejected' ? {} : { execution: { ok: true, effectAttempted: true, executedAtMs: 2, result: receipt } }) });
      });
      const { executor } = createCliActionExecutorHarness({ token: 'token', sessionId: 'session', mode: 'plain', ctx: null,
        onApprovalRequested: notification }, { ...createUnavailableActionTransportDeps(),
        runtimeActionExecute: native, approvalsGet: read });
      expect(await executor.execute('browser.diagnostics.snapshot', { browserSessionId: 'session', viewId: 'view' },
        { surface: 'cli' })).toEqual(delivery === 'refused' || delivery === 'rejected' ? failure : { ok: true, result: receipt });
      expect(notification).toHaveBeenCalledOnce();
      expect(native).toHaveBeenCalledOnce();
      expect(wire.sockets.every(socket => !socket.connected && socket.listenerCount() === 0)).toBe(true);
    });

  it.each([200, 503])('waits for forwarded approval execution after an approved-only decision (initial Artifact HTTP %s)', async initialStatus => {
    const actionId = 'browser.diagnostics.snapshot';
    const artifactId = 'forwarded-held-execution';
    const receipt = { v: 1, machineId: 'machine', generatedAt: 1, refreshState: 'idle', events: [], diagnostics: [] };
    let request = ApprovalRequestV2Schema.parse({ v: 2, createdAtMs: 1, updatedAtMs: 2,
      createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId,
      actionArgs: { browserSessionId: 'session', viewId: 'view' }, summary: 'Browser diagnostics',
      approval: { flow: 'blocking', result: 'required' }, status: 'approved',
      decision: { kind: 'approve', decidedAtMs: 2 },
      executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
        serverId: 'home', actionId, requestId: 'browser-request' } });
    let notified = false;
    let read = false;
    let settled = false;
    const lifetime = new AbortController();
    const app = fastify();
    let status = initialStatus;
    let artifactReads = 0;
    app.get('/v1/artifacts/:id', async (_request, reply) => {
      read = true;
      artifactReads++;
      if (status !== 200) return reply.code(status).send({ error: 'temporarily_unavailable' });
      return ArtifactHttpReadV1Schema.parse({ id: artifactId, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
        header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(request)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(request) }),
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
    });
    const restoreHttp = installAxiosFastifyAdapter({ app, origin: 'https://approval-home.example.test' });
    const store = createCliApprovalsArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    // Only HTTP, daemon transport and terminal presentation are replaced.
    // The Action executor, Artifact decoder and deferred waiter remain real.
    const harness = createCliActionExecutorHarness({ token: 'token', sessionId: 'session', mode: 'plain', ctx: null,
      serverId: 'home', serverHttpBaseUrl: 'https://approval-home.example.test',
      onApprovalRequested: async () => {
        notified = true;
        return { ok: true, result: { ok: true, artifactId, status: 'approved' } };
      } }, { ...createUnavailableActionTransportDeps(),
      approvalsGet: store.approvalsGet, runtimeActionExecute: async () => ({ kind: 'approval_request_created', artifactId, actionId }) });
    const pending = harness.executor.execute(actionId, { browserSessionId: 'session', viewId: 'view' },
      { surface: 'cli', signal: lifetime.signal });
    void pending.then(() => { settled = true; }, () => { settled = true; });
    try {
      await vi.waitFor(() => expect(read || settled).toBe(true));
      if (!read) expect(await pending).toEqual({ ok: true, result: receipt });
      expect(notified).toBe(true);
      expect(settled ? await pending : null).toBeNull();
      expect(artifactReads).toBe(2);
      status = 200;
      request = ApprovalRequestV2Schema.parse({ ...request, status: 'executed', updatedAtMs: 3,
        execution: { ok: true, effectAttempted: true, executedAtMs: 3, result: receipt } });
      for (const socket of wire.sockets) socket.update({ t: 'account-change' });
      await expect(pending).resolves.toEqual({ ok: true, result: receipt });
      expect(artifactReads).toBe(3);
    } finally { lifetime.abort(); await pending.catch(() => undefined); restoreHttp(); await app.close(); }
  });

  it('returns the durable receipt and closes observation when the one-shot caller leaves approval to the app', async () => {
    const receipt = { kind: 'approval_request_created', artifactId: 'unattended-approval', actionId: 'browser.diagnostics.snapshot' } as const;
    const request = ApprovalRequestV2Schema.parse({ v: 2, createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId: receipt.actionId,
      actionArgs: { browserSessionId: 'session', viewId: 'view' }, summary: 'Browser diagnostics',
      approval: { flow: 'deferred', result: 'required' }, status: 'open',
      executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
        serverId: 'home', actionId: receipt.actionId, requestId: 'browser-request' } });
    const lifetime = new AbortController();
    // The daemon returns a durable receipt and sends no subsequent event. The
    // terminal presenter prints it and returns without making an inline decision.
    const presentApproval = vi.fn<(artifactId: string) => void>();
    const { executor } = createCliActionExecutorHarness({ token: 'token', sessionId: 'session', mode: 'plain', ctx: null,
      serverId: 'home', serverHttpBaseUrl: 'https://approval-home.example.test', onApprovalRequested: presentApproval,
    }, { ...createUnavailableActionTransportDeps(), runtimeActionExecute: async () => receipt, approvalsGet: async () => request });
    const pending = executor.execute(receipt.actionId, request.actionArgs, { surface: 'cli', signal: lifetime.signal });
    try {
      const settled = await Promise.race([pending, new Promise<void>(resolve => setImmediate(resolve))]);
      expect(presentApproval.mock.calls.map(call => call[0])).toEqual([receipt.artifactId]);
      expect(settled).toEqual({ ok: true, result: receipt });
      expect(wire.sockets.filter(socket => socket.connected || socket.listenerCount() > 0)).toEqual([]);
    } finally {
      lifetime.abort();
      await pending.catch(() => undefined);
    }
  });

  it.each(['rejected', 'executed'] as const)('waits after notification when the caller still wants a remote %s result', async status => {
    const artifactId = 'notification-only-deferred-approval';
    const receipt = { v: 1, machineId: 'machine', generatedAt: 1, refreshState: 'idle', events: [], diagnostics: [] };
    let request = ApprovalRequestV2Schema.parse({ v: 2, createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId: 'browser.diagnostics.snapshot',
      actionArgs: { browserSessionId: 'session', viewId: 'view' }, summary: 'Browser diagnostics',
      approval: { flow: 'deferred', result: 'required' }, status: 'open',
      executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
        serverId: 'home', actionId: 'browser.diagnostics.snapshot', requestId: 'browser-request' } });
    const lifetime = new AbortController();
    let notify!: () => void;
    const notified = new Promise<void>(resolve => { notify = resolve; });
    const app = fastify();
    app.get('/v1/artifacts/:id', async () => ArtifactHttpReadV1Schema.parse({
      id: artifactId, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
      header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(request)),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(request) }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    }));
    const restoreHttp = installAxiosFastifyAdapter({ app, origin: 'https://approval-home.example.test' });
    const store = createCliApprovalsArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    // HTTP and daemon RPC are boundaries; the Artifact store and waiter remain real.
    const native = vi.fn(async () => ({ kind: 'approval_request_created', artifactId, actionId: request.actionId }));
    const harness = createCliActionExecutorHarness({ token: 'token', sessionId: 'session', mode: 'plain', ctx: null,
      serverId: 'home', serverHttpBaseUrl: 'https://approval-home.example.test', onApprovalRequested: (_id, signal) => new Promise<void>(resolve => {
        signal.addEventListener('abort', () => resolve(), { once: true });
        notify();
      }) },
    { ...createUnavailableActionTransportDeps(), runtimeActionExecute: native, approvalsGet: store.approvalsGet });
    const pending = harness.executor.execute('browser.diagnostics.snapshot', { browserSessionId: 'session', viewId: 'view' },
      { surface: 'cli', signal: lifetime.signal });
    let settled = false;
    let settledResult: unknown;
    void pending.then(result => { settled = true; settledResult = result; }, error => { settled = true; settledResult = error; });
    try {
      await Promise.race([notified, pending.then(result => {
        throw new Error(`Action completed before approval notification: ${JSON.stringify(result)}`);
      })]);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(settled, JSON.stringify(settledResult)).toBe(false);
      request = ApprovalRequestV2Schema.parse({ ...request, status, updatedAtMs: 2,
        decision: { kind: status === 'rejected' ? 'reject' : 'approve', decidedAtMs: 2 },
        ...(status === 'executed' ? { execution: { ok: true, effectAttempted: true, executedAtMs: 2, result: receipt } } : {}) });
      for (const socket of wire.sockets) socket.update({ t: 'account-change' });
      await expect(pending).resolves.toEqual(status === 'rejected'
        ? { ok: false, errorCode: 'approval_rejected', error: 'approval_rejected' }
        : { ok: true, result: receipt });
      expect(native).toHaveBeenCalledOnce();
    } finally { lifetime.abort(); await pending.catch(() => undefined); restoreHttp(); await app.close(); }
  });

  it.each(['rejected', 'executed'] as const)('closes an open deferred approval prompt after a remote %s decision', async status => {
    const artifactId = 'remote-deferred-approval';
    const receipt = { v: 1, machineId: 'machine', generatedAt: 1, refreshState: 'idle', events: [], diagnostics: [] };
    let request = ApprovalRequestV2Schema.parse({ v: 2, createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId: 'browser.diagnostics.snapshot',
      actionArgs: { browserSessionId: 'session', viewId: 'view' }, summary: 'Browser diagnostics',
      approval: { flow: 'deferred', result: 'required' }, status: 'open',
      executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
        serverId: 'home', actionId: 'browser.diagnostics.snapshot', requestId: 'browser-request' } });
    const lifetime = new AbortController();
    let promptSignal: AbortSignal | undefined;
    // Artifact persistence and Socket.IO are boundaries; the waiting coordinator
    // and receipt projection stay real while the terminal prompt remains open.
    const native = vi.fn(async () => ({ kind: 'approval_request_created', artifactId, actionId: request.actionId }));
    const read = vi.fn(async () => request);
    const harness = createCliActionExecutorHarness({ token: 'token', sessionId: 'session', mode: 'plain', ctx: null,
      serverId: 'home', serverHttpBaseUrl: 'https://approval-home.example.test',
      onApprovalRequested: (_id, signal) => new Promise<never>((_resolve, reject) => {
        promptSignal = signal;
        signal.addEventListener('abort', () => reject(new Error('prompt closed')), { once: true });
      }) }, { ...createUnavailableActionTransportDeps(), runtimeActionExecute: native, approvalsGet: read });
    const pending = harness.executor.execute('browser.diagnostics.snapshot', { browserSessionId: 'session', viewId: 'view' },
      { surface: 'cli', signal: lifetime.signal });
    try {
      await vi.waitFor(() => expect(promptSignal).toBeDefined());
      await vi.waitFor(() => expect(wire.sockets.length).toBeGreaterThan(0));
      // A generic Artifact write is history, not authenticated consent or an
      // execution receipt. It cannot close the prompt or execute the Action.
      request = ApprovalRequestV2Schema.parse({ ...request, status: 'approved',
        decision: { kind: 'approve', decidedAtMs: 2 } });
      const readsBeforeApproval = read.mock.calls.length;
      for (const socket of wire.sockets) socket.update({ t: 'account-change' });
      await vi.waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(readsBeforeApproval));
      expect(promptSignal?.aborted).toBe(false);
      expect(native).toHaveBeenCalledOnce();
      request = ApprovalRequestV2Schema.parse({ ...request, status, updatedAtMs: 2,
        decision: { kind: status === 'rejected' ? 'reject' : 'approve', decidedAtMs: 2 },
        ...(status === 'executed' ? { execution: { ok: true, effectAttempted: true, executedAtMs: 2, result: receipt } } : {}) });
      for (const socket of wire.sockets) socket.update({ t: 'account-change' });
      await vi.waitFor(() => expect(promptSignal?.aborted).toBe(true));
      await expect(pending).resolves.toEqual(status === 'rejected'
        ? { ok: false, errorCode: 'approval_rejected', error: 'approval_rejected' }
        : { ok: true, result: receipt });
      expect(native).toHaveBeenCalledOnce();
      expect(wire.sockets.every(socket => !socket.connected && socket.listenerCount() === 0)).toBe(true);
    } finally {
      lifetime.abort();
      await pending.catch(() => undefined);
    }
  });

  it.each(['disabled', 'ask'] as const)('retains the host teardown restriction before controller dispatch (%s)', async restriction => {
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const settings = normalizeActionsSettingsV1({ v: 1, actions: { 'deployments.teardown': restriction === 'disabled'
      ? { enabled: false } : { approvalRequiredSurfaces: ['cli'] } } });
    const account = accountSettingsParse({ actionsSettingsV1: { v: 1,
      approvalWaivedSurfaces: { 'deployments.teardown': ['cli'] } } });
    // HTTP is the boundary. Host policy must settle before reading the
    // Environment or requesting a root under the weaker Account policy.
    const requests = vi.spyOn(axios, 'request').mockRejectedValue(new Error('Unexpected controller dispatch'));
    const posts = vi.spyOn(axios, 'post').mockRejectedValue(new Error('Unexpected controller dispatch'));
    const { executor } = createCliActionExecutorHarness({ token, credentials: { token, encryption: null },
      mode: 'plain', ctx: null, sessionId: 'host', serverId: 'home', serverHttpBaseUrl: 'https://host-policy.test',
      actionsSettingsProvider: { getActionsSettings: () => settings, getAccountSettings: () => account } });
    expect(await executor.execute('deployments.teardown', { serverId: 'home', environmentId: 'environment',
      expectedRevision: 1, targetLinkId: 'target', expectedTargetLinkRevision: 1, requestKey: 'teardown', reason: 'manual' },
    { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId: 'host-teardown' }))
      .toMatchObject({ ok: false, errorCode: restriction === 'disabled' ? 'action_disabled' : 'approval_context_unavailable' });
    expect(requests).not.toHaveBeenCalled();
    expect(posts).not.toHaveBeenCalled();
  });
  it.each([
    { profileEnabled: false, accountEnabled: true },
    { profileEnabled: true, accountEnabled: false },
  ])('uses bound profile availability in the CLI host (profile=$profileEnabled, Account=$accountEnabled)', async ({ profileEnabled, accountEnabled }) => {
    let effects = 0;
    const policy = normalizeActionsSettingsV1({ v: 1, actions: { 'deployments.deploy': { enabled: accountEnabled } },
      approvalWaivedSurfaces: { 'deployments.deploy': ['agent'] } });
    const profile = ApprovalProfileV1Schema.parse({ id: 'picked', name: 'Picked',
      actions: { 'deployments.deploy': { enabled: profileEnabled } }, approvalWaivedSurfaces: { 'deployments.deploy': ['agent'] } });
    const input = { serverId: 'home', environmentId: 'environment', expectedRevision: 3, requestKey: 'deploy-request',
      targetLinkId: 'link', expectedTargetLinkRevision: 4, contentArtifactId: 'definition', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const { executor } = createCliActionExecutorHarness({ token: 'token', sessionId: 'origin', mode: 'plain', ctx: null,
      serverId: 'home', serverHttpBaseUrl: 'https://home.invalid', actionsSettingsProvider: { getActionsSettings: () => policy, getApprovalProfiles: () => [{
        id: profile.id, profile, access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 } }] },
    }, {
      prepareDeploymentAction: async () => ({ input, preview: { sourceMethod: 'gitIntegration' } }),
      resolveEnvironmentApprovalScope: async () => ({ scope: { kind: 'environment', environmentId: 'environment' } }),
      deploymentAction: async () => { effects++; return DeploymentReceiptAcceptedResultV1Schema.parse({ ok: true,
        environmentId: 'environment', revision: 4, kind: 'pending', actionOperationId: 'operation' }); },
    });
    const result = await executor.execute('deployments.deploy', input, { surface: 'agent', authority: 'account_automation',
      runtimeAccountId: 'owner', approvalProfileId: 'picked', interactivePresentation: 'unavailable' });
    expect(result).toMatchObject(profileEnabled ? { ok: true } : { ok: false, errorCode: 'action_disabled' });
    expect(effects).toBe(profileEnabled ? 1 : 0);
  });

  it.each([
    { mode: 'allow', retainedOff: false, retainedRequire: false, currentRequire: false, retainedNull: false, held: false },
    { mode: 'require', retainedOff: false, retainedRequire: false, currentRequire: false, retainedNull: false, held: true },
    { mode: 'allow', retainedOff: false, retainedRequire: true, currentRequire: false, retainedNull: false, held: true },
    // A later Account Require still applies over the invitation's retained waiver.
    { mode: 'allow', retainedOff: false, retainedRequire: false, currentRequire: true, retainedNull: false, held: true },
    { mode: 'allow', retainedOff: false, retainedRequire: false, currentRequire: false, retainedNull: true, held: false },
    { mode: 'allow', retainedOff: false, retainedRequire: false, currentRequire: true, retainedNull: true, held: true },
    { mode: 'full_allow', retainedOff: true, retainedRequire: false, currentRequire: false, retainedNull: false, held: true },
    { mode: 'full_allow', retainedOff: false, retainedRequire: true, currentRequire: false, retainedNull: false, held: true },
  ] as const)('uses current approval profiles while retaining Workflow invitation restrictions ($mode, $retainedRequire, $currentRequire, null=$retainedNull)', async ({ mode, retainedOff, retainedRequire, currentRequire, retainedNull, held }) => {
    let effects = 0;
    let approval: ReturnType<typeof ApprovalRequestV2Schema.parse> | undefined;
    const waived = { 'discussion.invite': ['agent'] };
    const settings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: currentRequire ? {} : waived,
      ...(currentRequire ? { actions: { 'discussion.invite': { approvalRequiredSurfaces: ['agent'] } } } : {}) });
    const profileCatalog = [{ id: 'profile:current', profile: ApprovalProfileV1Schema.parse({ id: 'profile:current', name: 'Current',
      ...(mode === 'require' ? { actions: { 'discussion.invite': { approvalRequiredSurfaces: ['agent'] } } }
        : mode === 'full_allow' ? { actions: { 'discussion.invite': { enabled: true } }, approvalWaivedSurfaces: waived } : {}) }),
      access: 'owner' as const, revision: { headerVersion: 1, bodyVersion: 1 } }];
    const { executor } = createCliActionExecutorHarness({ token: 'token', mode: 'plain', ctx: null,
      sessionId: 'origin', serverId: 'home', serverHttpBaseUrl: 'https://workflow-home.example.invalid',
      actionsSettingsProvider: { getActionsSettings: () => settings, getAccountSettings: () => null,
        getApprovalProfiles: () => profileCatalog },
    }, { ...createUnavailableActionTransportDeps(),
      // Discussion HTTP and approval Artifact persistence are external boundaries.
      discussionAction: async () => { effects++; return { discussionId: 'discussion', ownerAccountId: 'owner',
        access: 'owner', grants: [], changed: true }; },
      approvalsCreate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { artifactId: 'review' }; },
    });
    const result = await executor.execute('discussion.invite', { discussionId: 'discussion', participant: { kind: 'model', participantSlotId: 'slot',
      launch: { executionTarget: { serverId: 'home', machineId: 'machine' }, directory: { kind: 'path', path: '/repo' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } } }, {
      surface: 'agent', authority: 'account_automation', runtimeAccountId: 'owner', serverId: 'home',
      actionRequestId: 'invitation', defaultSessionId: 'origin', approvalProfileId: 'profile:current',
      actionsSettings: retainedNull ? null : normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: waived,
        actions: retainedOff ? { 'discussion.invite': { enabled: false } }
          : retainedRequire ? { 'discussion.invite': { approvalRequiredSurfaces: ['agent'] } } : {} }),
      actionCaller: { kind: 'workflowRun', runId: 'run', authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
        authenticatedStarterV1: { requestRef: 'start', requester: { serverId: 'home', accountId: 'owner' } },
        discussionModelReservation: { discussionId: 'discussion', participantSlotId: 'slot' } },
    });
    expect(result, JSON.stringify(result)).toMatchObject(retainedOff ? { ok: false, errorCode: 'action_disabled' }
      : { ok: true, result: held ? { kind: 'approval_request_created' } : { changed: true } });
    expect(effects).toBe(held ? 0 : 1);
    expect(approval?.actionId).toBe(held && !retainedOff ? 'discussion.invite' : undefined);
  });
  beforeEach(() => { wire.sockets.length = 0; wire.io.mockClear(); });
  afterEach(() => vi.restoreAllMocks());
  it.each(['update', 'reconnect'] as const)('delivers an independently persisted PDF rejection to the operation that waits for it on %s', async wake => {
    let request: ReturnType<typeof ApprovalRequestV2Schema.parse> | null = null;
    const lifetime = new AbortController();
    const accountToken = `header.${Buffer.from(JSON.stringify({ sub: 'pdf-account', tokenEpoch: 0,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
    // Only Artifact persistence and Socket.IO are substituted. The native Action,
    // approval waiter and Account invalidation stay real.
    const harness = createCliActionExecutorHarness({ token: 'session-token', credentials: { token: accountToken, encryption: null }, sessionId: 'pdf-agent',
      serverId: 'pdf-home', serverHttpBaseUrl: 'https://pdf-home.test', mode: 'plain', ctx: null,
      getCurrentSessionMetadata: () => ({ machineId: 'pdf-machine' }),
    }, {
      hostActionApprovalLifetime: { operationId: 'publish-artifact', signal: lifetime.signal },
      approvalsCreate: async args => { request = ApprovalRequestV2Schema.parse(args.request); return { artifactId: 'pdf-approval' }; },
      approvalsGet: async () => request,
      approvalsUpdate: async args => { request = ApprovalRequestV2Schema.parse(args.request); return { ok: true }; },
    });
    // An Agent's own call returns its receipt; the operation that owns this file waits for the decision.
    const pending = harness.executor.execute('artifact.publish_from_file', { path: 'QA84.pdf', mime: 'application/pdf' }, {
      surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' },
      defaultSessionId: 'pdf-agent', defaultSessionMachineId: 'pdf-machine',
      operationAcceptance: { operationId: 'publish-artifact', accept() {} }, signal: lifetime.signal,
    });
    try {
      await vi.waitFor(() => expect(request).toMatchObject({ status: 'open', createdBy: { surface: 'agent', sessionId: 'pdf-agent' } }));
      await vi.waitFor(() => expect(wire.sockets.some(socket => socket.connected)).toBe(true));
      expect(wire.io).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
        auth: expect.objectContaining({ clientType: 'user-scoped', token: accountToken }),
      }));
      // A different process writes the durable decision: do not use the local
      // harness update wrapper, which would hide a broken Account wake binding.
      request = ApprovalRequestV2Schema.parse({ ...ApprovalRequestV2Schema.parse(request), status: 'rejected', updatedAtMs: 2,
        decision: { kind: 'reject', decidedAtMs: 2 } });
      for (const socket of wire.sockets) {
        if (wake === 'update') socket.update({ t: 'account-change' });
        else socket.wake();
      }
      await expect(pending).resolves.toMatchObject({ ok: false, errorCode: 'approval_rejected' });
      expect(wire.sockets.every(socket => !socket.connected && socket.listenerCount() === 0)).toBe(true);
    } finally {
      lifetime.abort();
      await pending.catch(() => undefined);
    }
  });
  it('resolves admitted UI audience confirmation against live harness policy', () => {
    const actionId = 'widgets.item.move';
    let settings = normalizeActionsSettingsV1({ v: 1 });
    const harness = createCliActionExecutorHarness({ token: 'token', sessionId: 'source', mode: 'plain', ctx: null,
      actionsSettingsProvider: { getActionsSettings: () => settings } });
    const context = { surface: 'ui', authority: 'present_user' } as const;
    const input = { ref: { surface: { serverId: 'home', accountId: 'account', owner: { kind: 'home' } }, instanceId: 'movable' },
      to: { surface: { serverId: 'home', accountId: 'account', owner: { kind: 'corePage', pageId: 'usage', area: 'main' } }, index: 0 } };
    const requiresApproval = (actionInput: unknown = input) => {
      const decision = resolveActionApprovalRouting({ actionId,
      spec: getActionSpec(actionId), context, input: actionInput,
      settings: harness.deps.readActionsSettings!(context), defaultUiConfirmation: true,
      });
      return decision.required || decision.uiConfirmationRequired === true;
    };
    expect(requiresApproval()).toBe(true);
    expect(requiresApproval({ ...input,
      to: { surface: { serverId: 'home', accountId: 'account', owner: { kind: 'sessionBoard', sessionId: 'another-audience' } }, index: 0 },
    })).toBe(true);
    settings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: ['ui'] } });
    expect(requiresApproval()).toBe(false);
    settings = normalizeActionsSettingsV1({ ...settings, actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } } });
    expect(requiresApproval()).toBe(true);
  });

  it('observes a managed child approval under the admitted operation after the invocation reader ended (L12 Main r196)', async () => {
    const tokenFor = (accountId: string) => `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const credentials = { token: tokenFor('requester'), encryption: null };
    const expectedOrigin = { actionId: 'machines.setup.adminAccess.set' as const, requestId: 'acquire-request',
      accountId: 'requester', serverIdentityId: 'srv_home', machineId: 'guest' };
    const result = { status: 'applied', policy: { version: 1, mode: 'none' }, metadataVersion: 1 };
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'executed', createdAtMs: 1, updatedAtMs: 3,
      createdBy: { surface: 'mcp' }, requestedSurface: 'mcp',
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'mcp', caller: { kind: 'host' },
        serverId: 'requester-home', ...expectedOrigin, target: { kind: 'machine', machineId: 'guest' } },
      approval: { flow: 'deferred', result: 'none' }, actionId: expectedOrigin.actionId, actionArgs: {}, summary: 'Set admin access',
      decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' },
      execution: { executedAtMs: 3, ok: true, result } });
    // Artifact HTTP and Socket.IO are the transport boundaries; credential
    // selection, subject matching and the recorded-result projection stay real.
    vi.spyOn(axios, 'post').mockRejectedValue(new Error('observation_must_not_execute'));
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption')) return { status: 200,
        data: AccountEncryptionModeResponseSchema.parse({ mode: 'plain', updatedAt: 1 }) };
      return { status: 200, data: { id: 'child-approval', ownerAccountId: 'requester', access: 'owner', encryptionMode: 'plain',
        publicAudience: 'none', header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(request)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(request) }),
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 3 } };
    });
    // The controller factory's reader belongs to the invocation that admitted
    // the long-running Create; that invocation has ended (QA 107 / r196).
    const observerFor = (captured: typeof credentials) => createCliActionExecutorFromCredentials({ credentials: captured,
      serverId: 'requester-home', serverApiUrl: 'https://requester-home.example', readCredentials: async () => null });
    let operationCurrent = true;
    const observe = (captured: typeof credentials, isCurrent?: () => Promise<boolean>) => observerFor(captured)
      .observeRecordedApprovalExecution({ artifactId: 'child-approval', expectedOrigin, signal: new AbortController().signal,
        ...(isCurrent ? { isCurrent } : {}) });
    await expect(observe(credentials, async () => operationCurrent)).resolves.toEqual({ ok: true, result });
    // The admitted operation's own currentness still withdraws the observation.
    operationCurrent = false;
    await expect(observe(credentials, async () => operationCurrent))
      .resolves.toMatchObject({ ok: false, errorCode: 'approval_stale' });
    // Without an admitted operation owner, an absent profile still refuses, and
    // custody of another Account never observes this Account's approval.
    await expect(observe(credentials)).resolves.toMatchObject({ ok: false, errorCode: 'account_mismatch',
      failureCause: { nativeErrorReason: 'current_credentials_unavailable' } });
    await expect(observe({ ...credentials, token: tokenFor('other') }, async () => true))
      .resolves.toMatchObject({ ok: false, errorCode: 'account_mismatch', failureCause: { nativeErrorReason: 'captured_account_differs' } });
  });

  it.each([{ explicitTarget: true, mode: 'plain' }, { explicitTarget: false, mode: 'plain' },
    { explicitTarget: true, mode: 'e2ee' }] as const)('observes requester-private recorded approval execution without treating approval alone as guest completion ($mode, explicit target: $explicitTarget)', async ({ explicitTarget, mode }) => {
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: mode === 'plain' ? null : { type: 'legacy' as const, secret: new Uint8Array(32).fill(17) } };
    const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode });
    const encode = (value: unknown) => resource.mode === 'plain' ? encodePlainArtifactStoredContent(value)
      : encodeBase64(encryptWithDataKey(value, resource.dataKey));
    let storedMode: 'plain' | 'e2ee' = mode;
    let unreadableBody = false;
    const expectedOrigin = { actionId: 'session.spawn_new' as const, requestId: 'acquire-request', accountId: 'requester',
      serverIdentityId: 'srv_home', machineId: 'guest' };
    let request = ApprovalRequestV2Schema.parse({ v: 2, status: 'approved', createdAtMs: 1, updatedAtMs: 2,
      createdBy: { surface: 'cli' }, requestedSurface: 'cli',
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' },
        serverId: 'guest-home-profile', ...expectedOrigin, ...(explicitTarget ? { target: { kind: 'machine', machineId: 'guest' } } : {}) },
      approval: { flow: 'deferred', result: 'none' }, actionId: 'session.spawn_new', actionArgs: {}, summary: 'Start guest Agent',
      decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' },
    });
    const result = { type: 'success', sessionId: 'real-child', disposition: 'created',
      executionTarget: { serverId: 'srv_home', machineId: 'guest' } };
    const writes = vi.spyOn(axios, 'post').mockRejectedValue(new Error('observation_must_not_execute'));
    // Only the durable Artifact HTTP and Socket.IO transports are substituted;
    // Account mode/content parsing, subject matching and coordinator stay real.
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
      if (String(url).endsWith('/v1/account/encryption')) return { status: 200,
        data: AccountEncryptionModeResponseSchema.parse({ mode, updatedAt: 1 }) };
      expect(url).toBe('https://requester-home.example/v1/artifacts/child-approval');
      return { status: 200, data: { id: 'child-approval', ownerAccountId: 'requester', access: 'owner', encryptionMode: storedMode, publicAudience: 'none',
        header: encode(buildApprovalRequestArtifactHeaderV1(request)),
        body: unreadableBody ? 'unreadable-body' : encode({ body: JSON.stringify(request) }),
        dataEncryptionKey: resource.mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : resource.dataEncryptionKey,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: request.updatedAtMs } };
    });
    const harness = createCliActionExecutorHarness({ token, credentials, sessionId: 'source',
      serverId: 'requester-home', serverHttpBaseUrl: 'https://requester-home.example', ...(mode === 'plain'
        ? { mode: 'plain', ctx: null }
        : { mode: 'e2ee', ctx: { encryptionKey: new Uint8Array(32).fill(17), encryptionVariant: 'legacy' } }) });
    await expect(runWithServerHttpBaseUrl('https://requester-home.example', () => harness.deps.approvalsGet!({ artifactId: 'child-approval', serverId: null })))
      .resolves.toMatchObject({ v: 2, status: 'approved', executionOriginV1: expectedOrigin });
    const abort = new AbortController();
    const pending = harness.observeRecordedApprovalExecution({ artifactId: 'child-approval', expectedOrigin,
      signal: abort.signal });
    try {
      const first = await Promise.race([pending.then(result => ({ settled: true, result })),
        new Promise<{ settled: false }>(resolve => setTimeout(() => resolve({ settled: false }), 20))]);
      expect(first, JSON.stringify(first)).toEqual({ settled: false });
      // A receipt observer must leave the daemon's authenticated decision free
      // to perform durable replay of the exact approved Action.
      expect(getSharedBlockingApprovalCoordinator().getLiveWaiterCount('child-approval')).toBe(0);
      expect(wire.sockets.some(socket => socket.connected)).toBe(true);
      request = ApprovalRequestV2Schema.parse({ ...request, status: 'executed', updatedAtMs: 3,
        execution: { executedAtMs: 3, ok: true, result } });
      for (const socket of wire.sockets) socket.wake();
      await expect(pending).resolves.toEqual({ ok: true, result });
      expect(writes).not.toHaveBeenCalled();
      expect(wire.sockets.every(socket => !socket.connected && socket.listenerCount() === 0)).toBe(true);
      for (const changed of [{ actionId: 'machines.setup.apply' }, { requestId: 'another-request' },
        { serverIdentityId: 'another-home' }, { machineId: 'another-guest' }]) {
        await expect(harness.observeRecordedApprovalExecution({ artifactId: 'child-approval',
          expectedOrigin: { ...expectedOrigin, ...changed }, signal: abort.signal }))
          .resolves.toMatchObject({ ok: false, errorCode: 'approval_stale' });
      }
      const readsBeforeWrongAccount = vi.mocked(axios.get).mock.calls.length;
      await expect(harness.observeRecordedApprovalExecution({ artifactId: 'child-approval',
        expectedOrigin: { ...expectedOrigin, accountId: 'another-account' }, signal: abort.signal }))
        .resolves.toMatchObject({ ok: false, errorCode: 'approval_context_unavailable' });
      expect(vi.mocked(axios.get).mock.calls).toHaveLength(readsBeforeWrongAccount);
      storedMode = mode === 'plain' ? 'e2ee' : 'plain';
      await expect(harness.observeRecordedApprovalExecution({ artifactId: 'child-approval', expectedOrigin, signal: abort.signal }))
        .resolves.toMatchObject({ ok: false, errorCode: 'approval_context_unavailable' });
      storedMode = mode;
      unreadableBody = true;
      await expect(harness.observeRecordedApprovalExecution({ artifactId: 'child-approval', expectedOrigin, signal: abort.signal }))
        .resolves.toMatchObject({ ok: false, errorCode: 'approval_context_unavailable' });
      unreadableBody = false;
      request = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: {
        ...request.executionOriginV1, sessionId: 'another-session', target: { kind: 'session', sessionId: 'another-session' },
      } });
      await expect(harness.observeRecordedApprovalExecution({ artifactId: 'child-approval', expectedOrigin, signal: abort.signal }))
        .resolves.toMatchObject({ ok: false, errorCode: 'approval_stale' });
      abort.abort();
      await expect(harness.observeRecordedApprovalExecution({ artifactId: 'child-approval', expectedOrigin, signal: abort.signal }))
        .resolves.toMatchObject({ ok: false, errorCode: 'cancelled' });

      // Home admits the borrowed requester once. Reading its already recorded
      // approval result does not re-authorize the finite managed operation.
      // Only Home's HTTP boundary is substituted; requester custody stays real.
      let homeCustody = true;
      const verifyUrl = 'https://requester-home.example/v1/actions/session.spawn_new/execution-authorization/verify';
      writes.mockImplementation(async url => {
        expect(url).toBe(verifyUrl);
        return { status: 200, data: { ok: homeCustody } };
      });
      const keys = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(19));
      const target = { kind: 'machine' as const, machineId: expectedOrigin.machineId };
      const projection = await projectExternalActionRequesterHttpAuthorization({
        authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'borrowed-requester-proof', binding: {
          accountId: expectedOrigin.accountId, custodianAccountId: 'guest-custodian',
          authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: expectedOrigin.serverIdentityId,
          machineId: expectedOrigin.machineId, installationId: 'guest-installation', actionId: expectedOrigin.actionId,
          requestId: expectedOrigin.requestId, requestEnvelopeDigest: 'd'.repeat(43), target, accountEncryptionMode: mode,
        } }),
        serverId: 'requester-home', serverIdentityId: expectedOrigin.serverIdentityId,
        serverHttpBaseUrl: 'https://requester-home.example', target,
        installationId: 'guest-installation', privateKey: keys.secretKey,
      });
      const custody = projection?.requesterHttpProjection;
      if (!custody) throw new Error('Expected real requester HTTP custody');
      request = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: {
        ...request.executionOriginV1, target,
      } });
      const managedAbort = new AbortController();
      const managedRequest = { execution: { ok: true as const, result: {
        kind: 'approval_request_created', artifactId: 'child-approval', actionId: expectedOrigin.actionId,
      } }, expectedOrigin, signal: managedAbort.signal, isCurrent: custody.isCurrent,
        observeRecordedApprovalExecution: harness.observeRecordedApprovalExecution };
      await expect(observeManagedChildApprovalExecution({ ...managedRequest, signal: undefined }))
        .resolves.toMatchObject({ ok: false, errorCode: 'approval_context_unavailable' });
      await expect(observeManagedChildApprovalExecution({ ...managedRequest, observeRecordedApprovalExecution: undefined }))
        .resolves.toMatchObject({ ok: false, errorCode: 'approval_context_unavailable' });
      await expect(observeManagedChildApprovalExecution(managedRequest)).resolves.toEqual({ ok: true, result });
      homeCustody = false;
      const writesBeforeReceiptRead = writes.mock.calls.length;
      await expect(observeManagedChildApprovalExecution(managedRequest)).resolves.toEqual({ ok: true, result });
      expect(writes).toHaveBeenCalledTimes(writesBeforeReceiptRead);
      expect(writes.mock.calls.every(([url]) => url === verifyUrl)).toBe(true);
    } finally {
      abort.abort();
      await pending.catch(() => undefined);
    }
  });
  it('reopens a remote second-opinion approval with its requesting Account on a guest Machine', async () => {
    const home = 'https://requester-approval-home.example.test';
    const accountId = 'reviewer-requester';
    const custodianAccountId = 'installed-custodian';
    const serverIdentityId = 'srv_approval_home';
    const credentialsFor = (subject: string) => ({
      token: `fixture.${Buffer.from(JSON.stringify({ sub: subject })).toString('base64url')}.signature`,
      encryption: null,
    });
    const requester = credentialsFor(accountId);
    const installed = credentialsFor(custodianAccountId);
    const app = fastify();
    const features = registerAccountHomeHttp(app, { accountId, serverId: serverIdentityId });
    app.get('/v1/features', async () => features);
    registerPlainArtifactRoutes(app, accountId);
    const restoreHttp = installAxiosFastifyAdapter({ app, origin: home });
    try {
      const occurrence = 'one second opinion for this question and reviewer';
      const actionId = 'session.spawn_new';
      const store = createCliApprovalsArtifactStore({ credentials: requester, serverId: 'home',
        serverIdentityId, serverHttpBaseUrl: home, getAccountEncryptionMode: async () => 'plain' });
      const seeded = await runWithServerHttpBaseUrl(home, async () => {
        const continuation = await store.approvalsReadContinuation({
          accountId, actionId, occurrence, context: { surface: 'cli' },
        });
        if (!continuation || !('sourceId' in continuation)) throw new Error('Expected a readable approval continuation');
        const { sourceId } = continuation;
        return await store.approvalsCreate({ continuationSourceId: sourceId,
          request: ApprovalRequestV2Schema.parse({ v: 2, status: 'executed', createdAtMs: 1, updatedAtMs: 3,
            createdBy: { surface: 'agent' }, actionId, actionArgs: {}, summary: 'Start reviewer',
            executionOriginV1: { v: 1, actionId, requestId: sourceId, accountId, serverId: 'home',
              serverIdentityId, authority: 'account_automation', surface: 'agent', caller: { kind: 'host' } },
            decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2 },
            execution: { ok: true, executedAtMs: 3, result: { sessionId: 'recorded-reviewer' } },
          }),
        });
      });
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-second-opinion',
        binding: { accountId, custodianAccountId, authentication: { kind: 'account', tokenEpoch: 0 },
          accountEncryptionMode: 'plain', serverIdentityId, actionId: 'discussion.second_opinion.start',
          requestId: 'remote-second-opinion', machineId: 'guest', installationId: 'guest-installation',
          requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'guest' } },
      });
      // The signed invocation already arrived on the Machine. Place its authenticated transport
      // at the host boundary and keep the CLI store, artifact identity and owner read real.
      const transport = { authorization, credentials: requester, serverHttpBaseUrl: home,
        isCurrent: async () => true, resolveEncryption: async () => null } satisfies RequesterAccountActionTransportContext;
      const admitted = Object.defineProperty({ ...authorization }, 'requesterAccountProjection',
        { value: { [requesterActionContext]: transport } });
      const harness = createCliActionExecutorHarness({ credentials: installed, token: installed.token,
        sessionId: 'source', serverId: 'home', serverIdentityId, serverHttpBaseUrl: home, mode: 'plain', ctx: null });
      const read = harness.deps.approvalsReadContinuation;
      if (!read) throw new Error('Expected the composed CLI approval store');
      const context = { surface: 'agent' as const, externalActionExecutionAuthorization: admitted };
      await expect(read({ accountId, actionId, occurrence, context })).resolves.toMatchObject({
        artifactId: seeded.artifactId, request: { status: 'executed',
          execution: { ok: true, result: { sessionId: 'recorded-reviewer' } } },
      });
      await expect(read({ accountId: custodianAccountId, actionId, occurrence, context }))
        .rejects.toMatchObject({ errorCode: 'credential_scope_denied' });
      await expect(read({ accountId, actionId, occurrence,
        context: { ...context, externalActionExecutionAuthorization: authorization } }))
        .rejects.toMatchObject({ errorCode: 'requester_context_unavailable' });
    } finally { restoreHttp(); await app.close(); }
  });

  it('observes a requester-owned PAT approval through signed Artifact receipts without claiming its decision', async () => {
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.signature`;
    const artifactId = 'pat-setup-approval';
    const expectedOrigin = { actionId: 'machines.setup.apply', requestId: 'setup-request',
      accountId: 'requester', serverIdentityId: 'home', machineId: 'machine' };
    let request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'agent' }, requestedSurface: 'agent', actionId: expectedOrigin.actionId,
      actionArgs: {}, summary: 'Apply Machine setup', approval: { flow: 'deferred', result: 'required' },
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'host' },
        serverId: 'home', ...expectedOrigin, target: { kind: 'machine', machineId: 'machine' } } });
    const receipt = { operationId: 'setup-operation' };
    const read = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      expect(url).toBe(`https://home.example/v1/artifacts/${artifactId}`);
      expect(config?.headers?.Authorization).toBeUndefined();
      expect(config?.headers?.['x-happier-action-execution-authorization']).toBe('signed-pat-root');
      return { status: 200, data: { id: artifactId, ownerAccountId: 'requester', access: 'owner',
        encryptionMode: 'plain', publicAudience: 'none',
        header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(request)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(request) }),
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: request.updatedAtMs } };
    });
    const harness = createCliActionExecutorHarness({ token, credentials: { token, encryption: null },
      sessionId: 'source', serverId: 'home', serverHttpBaseUrl: 'https://home.example', mode: 'plain', ctx: null });
    const abort = new AbortController();
    const pending = harness.observeRecordedApprovalExecution({ artifactId, expectedOrigin, signal: abort.signal,
      accountEncryptionMode: 'plain', authorizationHeaders: async () => ({
        'x-happier-action-execution-authorization': 'signed-pat-root',
        [requesterAccountEncryptionMode]: 'plain',
      }) });
    try {
      await vi.waitFor(() => expect(read).toHaveBeenCalled());
      expect(getSharedBlockingApprovalCoordinator().getLiveWaiterCount(artifactId)).toBe(0);
      expect(wire.sockets.some(socket => socket.connected)).toBe(false);
      request = ApprovalRequestV2Schema.parse({ ...request, status: 'approved', updatedAtMs: 2,
        decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' } });
      getSharedBlockingApprovalCoordinator().notifyApprovalUpdated({ artifactId, request });
      const afterApproval = await Promise.race([pending.then(result => ({ settled: true, result })),
        new Promise<{ settled: false }>(resolve => setTimeout(() => resolve({ settled: false }), 20))]);
      expect(afterApproval).toEqual({ settled: false });
      request = ApprovalRequestV2Schema.parse({ ...request, status: 'executed', updatedAtMs: 3,
        execution: { ok: true, executedAtMs: 3, result: receipt } });
      getSharedBlockingApprovalCoordinator().notifyApprovalUpdated({ artifactId, request });
      await expect(pending).resolves.toEqual({ ok: true, result: receipt });
      expect(read.mock.calls.length).toBeGreaterThan(1);
    } finally {
      abort.abort();
      await pending.catch(() => undefined);
    }
  });
  it.each([{ mode: 'plain', winner: null }, { mode: 'e2ee', winner: null },
    { mode: 'e2ee', winner: 'approved' }, { mode: 'e2ee', winner: 'executing' }] as const)(
    'withdraws an open guest approval when its containing operation is cancelled, preserving a claimed decision ($mode, $winner)', async ({ mode, winner }) => {
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: mode === 'plain' ? null : { type: 'legacy' as const, secret: new Uint8Array(32).fill(17) } };
    const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode });
    const encode = (value: unknown) => resource.mode === 'plain' ? encodePlainArtifactStoredContent(value)
      : encodeBase64(encryptWithDataKey(value, resource.dataKey));
    const expectedOrigin = { actionId: 'machines.agentIsolation.set', requestId: 'child-request', accountId: 'requester',
      serverIdentityId: 'srv_home', machineId: 'guest' };
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'system' }, requestedSurface: 'ui',
      executionOriginV1: { v: 1, authority: 'present_user', surface: 'ui', caller: { kind: 'host' },
        serverId: 'guest-home-profile', ...expectedOrigin, target: { kind: 'machine', machineId: 'guest' } },
      approval: { flow: 'deferred', result: 'required' }, actionId: expectedOrigin.actionId,
      actionArgs: { serverId: 'srv_home', machineId: 'guest', enabled: true }, summary: 'Change Agent isolation' });
    let record = { id: 'cancel-child-approval', ownerAccountId: 'requester', access: 'owner', encryptionMode: mode,
      publicAudience: 'none', header: encode(buildApprovalRequestArtifactHeaderV1(request)),
      body: encode({ body: JSON.stringify(request) }),
      dataEncryptionKey: resource.mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : resource.dataEncryptionKey,
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    let held!: () => void;
    const waiting = new Promise<void>(resolve => { held = resolve; });
    // Home HTTP and Socket.IO are the only substituted boundaries. The operation
    // runner, observer, coordinator, encryption and approval transition stay real.
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption')) return { status: 200,
        data: AccountEncryptionModeResponseSchema.parse({ mode, updatedAt: 1 }) };
      if (wire.sockets.some(socket => socket.connected)) held();
      return { status: 200, data: record };
    });
    // The Home commits a write only against the revision its writer read.
    let committed = 0;
    vi.spyOn(axios, 'post').mockImplementation(async (_url, raw) => {
      const mutation = ArtifactJsonUpdateHttpInputV1Schema.parse(raw);
      if (mutation.expectedHeaderVersion !== record.headerVersion || mutation.expectedBodyVersion !== record.bodyVersion) {
        return { status: 200, data: { success: false, error: 'version-mismatch',
          currentHeaderVersion: record.headerVersion, currentBodyVersion: record.bodyVersion } };
      }
      committed++;
      record = { ...record, header: mutation.header ?? record.header, body: mutation.body ?? record.body,
        headerVersion: record.headerVersion + 1, bodyVersion: record.bodyVersion + 1 };
      return { status: 200, data: { success: true, headerVersion: record.headerVersion, bodyVersion: record.bodyVersion } };
    });
    const harness = createCliActionExecutorHarness({ token, credentials, sessionId: 'source',
      serverId: 'requester-home', serverHttpBaseUrl: 'https://requester-home.example',
      ...(mode === 'plain' ? { mode: 'plain', ctx: null }
        : { mode: 'e2ee', ctx: { encryptionKey: new Uint8Array(32).fill(17), encryptionVariant: 'legacy' } }) });
    const operations = createHostActionOperationRuntime({ serverId: 'requester-home', machineId: 'controller',
      resolveAccountId: async () => 'requester', generateOperationId: () => 'cancel-bootstrap' });
    const scope = { accountId: 'requester', machineId: 'controller' };
    const pending = operations.runActionOperation({ actionId: 'machines.managed.bootstrap.retry', input: { managedId: 'guest' }, context: {},
      execute: context => observeManagedChildApprovalExecution({ context, signal: context.signal, expectedOrigin,
        isCurrent: async () => true, observeRecordedApprovalExecution: harness.observeRecordedApprovalExecution,
        execution: { ok: true, result: { kind: 'approval_request_created', artifactId: record.id, actionId: expectedOrigin.actionId } } }) });
    await Promise.race([waiting, pending.then(result => { throw new Error(`Operation settled before approval wait: ${JSON.stringify(result)}`); })]);
    if (winner) {
      const claimed = ApprovalRequestV2Schema.parse({ ...request, status: winner, updatedAtMs: 2,
        decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' } });
      record = { ...record, header: encode(buildApprovalRequestArtifactHeaderV1(claimed)),
        body: encode({ body: JSON.stringify(claimed) }), headerVersion: 2, bodyVersion: 2 };
    }
    expect(await operations.handlers.cancel({ operationId: 'cancel-bootstrap' })).toEqual({ kind: 'requested' });
    await expect(pending).resolves.toMatchObject({ ok: false, errorCode: 'cancelled' });
    expect(operations.store.get(scope, 'cancel-bootstrap')?.state).toBe('cancelled');
    const observed = await runWithServerHttpBaseUrl('https://requester-home.example', () =>
      harness.deps.approvalsGet!({ artifactId: record.id, serverId: null }));
    expect(observed).toMatchObject({ status: winner ?? 'canceled' });
    expect(committed).toBe(winner ? 0 : 1);
    expect(wire.sockets.every(socket => !socket.connected && socket.listenerCount() === 0)).toBe(true);
  });

  it('routes admitted CLI service Stop through the exact receiving Machine Action and consumes its native refusal', async () => {
    const machineId = 'exact-service-worker';
    const gate = createLocalServicesDaemonFeatureGate({ env: {}, resolveServerFeaturesSnapshot: () => ({
      status: 'ready', features: FeaturesResponseSchema.parse({ features: { localServices: {
        enabled: true, inventory: { enabled: true }, actions: { enabled: true }, managed: { enabled: true },
      } }, capabilities: {} }),
    }) });
    await gate.refresh();
    expect(gate.isEnabled('localServices.actions')).toBe(true);
    const routes = createLocalServiceActionRoutes({ machineId, inventoryRegistry: createLocalServiceInventoryRegistry() });
    const rpc = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain', logger() {} });
    registerDaemonLocalServicesMachineRpcHandlers(rpc, { machineId, localServicesActions: routes,
      resolveLauncherActionExecutor: ({ ingress }) => createActionExecutor({ ...createUnavailableActionTransportDeps(),
        runtimeActionExecute: createLocalServicesDaemonRuntimeActionExecutor({ featureGate: gate, ingress,
          routes: { actionRoutes: routes } }),
      }),
    });
    const received: Array<Readonly<{ method: string; request: unknown }>> = [];
    const harness = createCliActionExecutorHarness({ token: 'token', sessionId: 'cli-global', mode: 'plain', ctx: null,
      serverId: 'service-home', serverHttpBaseUrl: 'https://service-home.invalid',
      machineActionDirectTargetTransport: { machineId,
        // A distinct receiving Machine is the transport boundary; its Action policy,
        // schemas, control routing and native-binding refusal all remain real.
        invoke: async (method, request, options) => {
          received.push({ method, request });
          return await rpc.invokeLocal(method, request, options);
        },
      },
    });
    const request = { requestId: 'cli-exact-service-stop', action: 'stop_managed' as const, force: false,
      target: { kind: 'managed_service' as const, machineId, managedServiceId: 'unavailable-native-instance' } };
    const confirmed = { ...request, confirmationNonce: createLocalServiceActionConfirmationNonceV1(request) };
    const result = await harness.deps.runtimeActionExecute!({ actionId: 'localServices.actions.stopManaged', input: confirmed,
      context: { serverId: 'service-home', authority: 'account_automation' } });
    expect(result).toMatchObject({ status: 'denied', reasonCode: 'unknown_managed_service' });
    await expect(harness.deps.runtimeActionExecute!({ actionId: 'localServices.actions.stopManaged', input: confirmed,
      context: { serverId: 'other-home', authority: 'account_automation' } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'server_scope_mismatch' });
    await expect(harness.deps.runtimeActionExecute!({ actionId: 'localServices.actions.stopManaged',
      input: { ...confirmed, action: 'restart_managed' },
      context: { serverId: 'service-home', authority: 'account_automation' } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(received).toEqual([{ method: RPC_METHODS.DAEMON_LOCAL_SERVICES_ACTIONS_STOP_MANAGED,
      request: { v: 1, kind: 'targeted_action_rpc', input: confirmed, target: { kind: 'machine', machineId } } }]);
  });
  it.each(['agent', 'cli'] as const)('places default browser diagnostics on the authenticated daemon through %s and consumes its result', async (surface) => {
    // Daemon discovery is the filesystem boundary; HTTP uses the real bundled dispatcher.
    const daemon = fastify();
    daemon.post('/browser/runtime-actions/execute', async request => {
      expect(request.headers['x-happier-daemon-token']).toBe('browser-control-token');
      expect(request.body).toMatchObject({ actionId: 'browser.diagnostics.snapshot', sessionId: 'session_browser' });
      return { result: { v: 1, machineId: 'machine_browser', generatedAt: 1, refreshState: 'idle', events: [], diagnostics: [] } };
    });
    const address = await daemon.listen({ host: '127.0.0.1', port: 0 });
    const state = vi.spyOn(persistence, 'readDaemonState').mockResolvedValue({
      pid: 123, httpPort: Number(new URL(address).port), controlToken: 'browser-control-token',
      startedAt: 1, startedWithCliVersion: '0.3.0',
    });
    const harness = createCliActionExecutorHarness({
      token: 'token', sessionId: 'session_browser', mode: 'plain', ctx: null,
      getCurrentSessionMetadata: () => ({ machineId: 'machine_browser' }),
    });
    try {
      const result = await harness.executor.execute('browser.diagnostics.snapshot', {
        browserSessionId: 'session_browser', viewId: 'view_browser',
      }, { surface, defaultSessionId: 'session_browser' });
      expect(result).toEqual({ ok: true, result: {
        v: 1, machineId: 'machine_browser', generatedAt: 1, refreshState: 'idle', events: [], diagnostics: [],
      } });
    } finally {
      state.mockRestore();
      await daemon.close();
    }
  });

  it('settles a saved Run’s prepared Browser through its local owner', async () => {
    const browserSessionId = 'saved-test-browser';
    const workspace = { directory: '/fixture', machineId: 'machine', checkoutRootPath: '/fixture' };
    let browserOpen = false;
    const owner = createBrowserRequestRulesOwner({
      isOpen: () => browserOpen,
      stop: async () => { browserOpen = false; },
    });
    const control = createBrowserDaemonControlRoutes({ broker: createBrowserDaemonControlBroker(), requestRules: owner });
    const featureGate = createBrowserDaemonFeatureGate({
      env: { NODE_ENV: 'test' },
      resolveServerFeaturesSnapshot: () => ({
        status: 'ready',
        features: FeaturesResponseSchema.parse({ features: { browser: { enabled: true, internal: { enabled: true },
          sidecar: { enabled: true }, viewTargets: { enabled: true }, automation: { enabled: true } } } }),
      }),
    });
    await featureGate.refresh();
    const harness = createCliActionExecutorHarness({ token: 'token', sessionId: browserSessionId, mode: 'plain', ctx: null,
      browserRuntimeActionExecute: createBrowserDaemonRuntimeActionExecutor({ control, featureGate }),
    });
    const finish: Array<Parameters<NonNullable<ActionExecutorContext['browserRequestRulesRun']>['retain']>[0]> = [];
    const invocation = {
      actionId: BROWSER_REQUEST_RULES_ACTION_IDS_V1.set,
      input: { browserSessionId, rules: { v: 1, services: [{ id: 'outside', name: 'Outside', mode: 'answers',
        origins: ['http://localhost:4000'], answers: [] }] } },
      context: { defaultSessionId: browserSessionId,
        browserRequestRulesRun: { workspace, retain: (settle: typeof finish[number]) => { finish.push(settle); } } },
    };
    expect(await harness.deps.runtimeActionExecute!(invocation)).toEqual({ ok: true });
    const [settle] = finish;
    expect(settle).toBeDefined();
    browserOpen = true;
    await settle!();
    expect(await harness.deps.runtimeActionExecute!(invocation)).toEqual({ ok: true });
  });

  it('lets callers override action approval policy for a specific runtime surface', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'approval_1' }));
    const sessionStateFieldSet = vi.fn(async () => ({ ok: true, sessionId: 'sess_1', title: 'Updated' }));
    const harness = createCliActionExecutorHarness(
      {
        token: 'token',
        serverId: 'server-1',
        serverHttpBaseUrl: 'https://server-1.example.test',
        sessionId: 'sess_1',
        getCurrentSessionMetadata: () => ({ machineId: 'machine-1' }),
        mode: 'e2ee',
        actionsSettingsProvider: {
          getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['session.title.set']: { approvalRequiredSurfaces: ['agent'] } } }),
        },
        ctx: {
          encryptionKey: new Uint8Array(32).fill(1),
          encryptionVariant: 'legacy',
        },
      },
      {
        approvalsCreate,
        sessionStateFieldSet,
      },
    );

    const result = await harness.executor.execute(
      'session.title.set',
      { sessionId: 'sess_1', title: 'Updated' },
      { surface: 'agent', defaultSessionId: 'sess_1', actionRequestId: 'request-1' },
    );

    expect(result).toMatchObject({
      ok: true,
      result: {
        kind: 'approval_request_created',
        artifactId: 'approval_1',
        actionId: 'session.title.set',
      },
    });
    expect(approvalsCreate).toHaveBeenCalledTimes(1);
    expect(sessionStateFieldSet).not.toHaveBeenCalled();
  });

  it('installs a fail-closed runtime action executor bridge', async () => {
    const harness = createCliActionExecutorHarness({
      token: 'token',
      sessionId: 'sess_1',
      mode: 'e2ee',
      ctx: {
        encryptionKey: new Uint8Array(32).fill(1),
        encryptionVariant: 'legacy',
      },
    });

    expect(harness.deps.runtimeActionExecute).toBeDefined();
    // Simulator Actions reach their Machine through Machine transport; with no
    // addressed or Session Machine the bridge fails closed before any transport.
    await expect(harness.deps.runtimeActionExecute?.({
      actionId: 'devices.simulator.list',
      input: { type: 'simulator.devices.list' },
      context: {},
    })).resolves.toEqual({
      ok: false,
      errorCode: 'runtime_action_disabled',
      error: 'runtime_action_disabled:devices.simulator:simulator_machine_unavailable',
    });
  });

  it('wires blocking approval waiters to rejection artifact updates', async () => {
    const approvalsUpdate = vi.fn(async () => ({ ok: true as const }));
    const harness = createCliActionExecutorHarness(
      {
        token: 'token',
        serverHttpBaseUrl: 'https://approval-home.example.test',
        serverId: 'approval-home',
        sessionId: 'sess_1',
        mode: 'e2ee',
        ctx: {
          encryptionKey: new Uint8Array(32).fill(1),
          encryptionVariant: 'legacy',
        },
      },
      {
        approvalsUpdate,
      },
    );

    const waitForDecision = harness.deps.approvalsWaitForDecision;
    expect(waitForDecision).toBeDefined();
    if (!waitForDecision) throw new Error('expected approvalsWaitForDecision');

    const abort = new AbortController();
    const pending = waitForDecision({
      artifactId: 'approval_1',
      request: createApprovalRequest(),
      signal: abort.signal,
    });
    try {
      await harness.deps.approvalsUpdate?.({
        artifactId: 'approval_1',
        request: createApprovalRequest({
          status: 'rejected',
          decision: { kind: 'reject', decidedAtMs: 2 },
        }),
        serverId: null,
      });
      await expect(pending).resolves.toMatchObject({ decision: 'reject' });
      expect(approvalsUpdate).toHaveBeenCalledTimes(1);
      expect(wire.sockets.every((socket) => !socket.connected && socket.listenerCount() === 0)).toBe(true);
    } finally {
      abort.abort();
      await pending.catch(() => undefined);
    }
  });

  it('keeps approved blocking waiters claimed by the explicit approval decision seam', async () => {
    const approvalsUpdate = vi.fn(async () => ({ ok: true as const }));
    const harness = createCliActionExecutorHarness(
      {
        token: 'token',
        serverHttpBaseUrl: 'https://approval-home.example.test',
        serverId: 'approval-home',
        sessionId: 'sess_1',
        mode: 'e2ee',
        ctx: {
          encryptionKey: new Uint8Array(32).fill(1),
          encryptionVariant: 'legacy',
        },
      },
      {
        approvalsUpdate,
      },
    );

    const waitForDecision = harness.deps.approvalsWaitForDecision;
    const resolveBlockingDecision: ActionExecutorDeps['approvalsResolveBlockingDecision'] =
      harness.deps.approvalsResolveBlockingDecision;
    expect(waitForDecision).toBeDefined();
    expect(resolveBlockingDecision).toBeDefined();
    if (!waitForDecision || !resolveBlockingDecision) {
      throw new Error('expected blocking approval hooks');
    }

    const abort = new AbortController();
    const pending = waitForDecision({
      artifactId: 'approval_approved_1',
      request: createApprovalRequest(),
      signal: abort.signal,
    });
    try {
      const approvedRequest = createApprovalRequest({
        status: 'approved',
        decision: { kind: 'approve', decidedAtMs: 2 },
      });
      await harness.deps.approvalsUpdate?.({
        artifactId: 'approval_approved_1',
        request: approvedRequest,
        serverId: null,
      });
      await expectPromiseStillPending(pending);
      await expect(resolveBlockingDecision({
        artifactId: 'approval_approved_1',
        decision: 'approve',
        decisionAuthority: 'present_user',
        request: approvedRequest,
        serverId: null,
      })).resolves.toEqual({ resolved: true });
      await expect(pending).resolves.toMatchObject({ decision: 'approve' });
      expect(wire.sockets.every((socket) => !socket.connected && socket.listenerCount() === 0)).toBe(true);
    } finally {
      abort.abort();
      await pending.catch(() => undefined);
    }
  });
});
