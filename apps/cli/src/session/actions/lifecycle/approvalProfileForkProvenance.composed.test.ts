import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import axios from 'axios';
import { installationRecipientAnswerFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildSessionWorkspaceLocationV1 } from '@happier-dev/protocol/sessions/metadata/sessionWorkspaceLocationV1';

import * as persistence from '@/persistence';
import * as machineRegistration from '@/daemon/machineIdentity/machineRegistrationStore';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { sealSessionStoredContent } from '@/session/transport/encryption/sessionStoredContentCodec';
import { createReplayMessagesPage } from '@/session/replay/replayMessagesFixture.testkit';
import { createAccountEncryptionCurrentnessFixture, createCurrentSessionProjectionRecordFixture, createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { registerSessionLifecycleRpcHandlers } from '@/rpc/handlers/sessionLifecycle';
import { createRpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createMachineSessionLifecycleActionExecutor } from '@/session/actions/sessionLifecycleActions';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema, prepareExternalActionResponseEnvelopeV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { projectCurrentAgentSessionView } from '@happier-dev/agents';
import { openSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { bindApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { ApprovalProfileV1Schema } from '@happier-dev/protocol/actions/approvalProfiles';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, ActionAutomationIndexV1Schema } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { SPAWN_SESSION_ERROR_CODES } from '@/session/shared/spawnSessionContract';
import { getSessionHostBridge } from '@/agent/runtime/bridges/session/SessionHostBridge';
import { createForkSessionLifecycleActionHandler } from './createForkSessionLifecycleActionHandler';
import { createContinueWithReplayLifecycleActionHandler } from './createContinueWithReplayLifecycleActionHandler';
import { runReplaySummaryForDialog } from '@/session/replay/summary/runReplaySummaryForDialog';
import { LlmTaskRunnerConfigV1Schema, MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { ExecutionRunStartRequestSchema } from '@happier-dev/protocol/execution/runs/startRequest';
import { ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { createWithheldRequesterAccountSettings } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import * as agentSignIn from '@/capabilities/cliAuth/agentSignIn';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createCapabilitiesService } from '@/capabilities/service';
import { executionRunsCapability } from '@/capabilities/registry/toolExecutionRuns';
import { CHECKLIST_IDS } from '@/capabilities/checklistIds';
import { answerOtherComputerSignIn } from '@/testkit/http/otherComputerSignIn';

const machineRpc = vi.hoisted(() => vi.fn());
const sessionRpc = vi.hoisted(() => vi.fn());
vi.mock('@/session/transport/rpc/sessionRpc', async importOriginal => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/sessionRpc')>(),
  callSessionRpc: sessionRpc,
}));
// Only the serialized network hop is substituted; its receiving RPC, operation
// owner and native lifecycle stay real. Private acceptance cannot cross this hop.
vi.mock('@/session/transport/rpc/machineRpc', async importOriginal => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/machineRpc')>(),
  callMachineRpc: machineRpc, callExactMachineRpc: machineRpc,
}));

let runtimeHome = '';
beforeAll(async () => {
  runtimeHome = await createTempDir('happier-fork-workspace-');
  const registry = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir: runtimeHome,
    resolveDevelopmentSourceAuthority: ({ pluginId, rootPath }) => ({ kind: 'development',
      registeredRootId: `fork-workspace:${pluginId}`, canonicalRoot: rootPath, observedRevision: 1 }),
  });
  const result = await pluginReloadController.adoptPreparedRuntimeRegistry({ registry,
    changedPluginIds: ['happier.agent.claude'], durableRevision: 1, runningSessionDisposition: 'retainRunningSessions' });
  expect(result.ok).toBe(true);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); machineRpc.mockReset(); sessionRpc.mockReset(); });
afterAll(async () => {
  await pluginReloadController.shutdown();
  if (runtimeHome) await removeTempDir(runtimeHome);
});

describe('approval profile provenance through Session lifecycle Actions', () => {
  it.each([
    { family: 'fork', selection: 'omitted' }, { family: 'fork', selection: 'same' }, { family: 'fork', selection: 'none' },
    { family: 'continue', selection: 'omitted' }, { family: 'continue', selection: 'same' }, { family: 'continue', selection: 'none' },
    { family: 'installed-replay', selection: 'stopped' },
    { family: 'guest-replay', selection: 'running' },
    { family: 'guest-replay', selection: 'stopped' },
    { family: 'guest-fork', selection: 'running' },
    { family: 'guest-fork', selection: 'stopped' },
  ] as const)('preserves inherited policy and Replay custody ($family, selection=$selection)', async ({ family, selection }) => {
    const guest = family === 'guest-replay' || family === 'guest-fork';
    const detachedForkSummary = family === 'guest-fork';
    const expectsSummary = detachedForkSummary || selection === 'running';
    const actionId = family === 'fork' ? 'session.fork' : 'session.continue_with_replay';
    const profileId = 'shared-profile';
    const policyActionId = 'daemon.filesystem.readFile';
    const accountPolicy = normalizeActionsSettingsV1({ v: 1,
      actions: { [policyActionId]: { approvalRequiredSurfaces: ['agent'] } } });
    const profile = ApprovalProfileV1Schema.parse({ id: profileId, name: 'Allowed reads',
      actions: { [policyActionId]: { enabled: true } }, approvalWaivedSurfaces: { [policyActionId]: ['agent'] } });
    const boundProfile = bindApprovalProfileV1([{ id: profileId, profile, access: 'view',
      revision: { headerVersion: 1, bodyVersion: 1 } }], profileId);
    const mode = 'plain';
    const secret = new Uint8Array(32).fill(9);
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'fixture-account', tokenEpoch: 0,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
    const credentials: persistence.StoredCredentials = { token, encryption: null, credentialProvenance: 'stored_session' };
    const parentSessionId = 'c1234567890123456789012345';
    const machineId = 'machine-1';
    const installation = guest ? installationKeyPairFixture() : undefined;
    const serverHttpBaseUrl = 'http://fixture.invalid';
    const scopedCredentials = persistence.bindRequesterSessionCredentialScope(credentials, { serverId: 'home', serverHttpBaseUrl });
    const fields = buildSessionMetadataEnvelopeCreateFields({ writePolicy: admitAccountWritePolicy({ mode: mode, accountScopedWriteV2At: null }), credentials, accountEncryptionMode: mode,
      metadata: { path: '/host/project', host: 'fixture-host', machineId, flavor: 'claude',
        ...(selection === 'stopped' ? { sessionExplicitStopV1: {
          v: 1 as const, cause: 'explicit_stop' as const, requestId: 'stopped-source', requestedAtMs: 1,
        } } : {}),
        approvalProfileId: profileId, approvalProfileTeamOrGroupDerived: true,
        ...projectCurrentAgentSessionView({
          runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: { providerSessionId: 'provider-parent' } },
        }, { agentId: 'claude', runtimeDescriptor: { v: 1, agentId: 'claude', agent: { providerSessionId: 'provider-parent' } },
          nativeResumeIdentity: { v: 1, vendorResumeId: 'provider-parent' } }),
        sessionWorkspaceLocationV1: buildSessionWorkspaceLocationV1({ machineId,
          agentPath: '/agent/project', machinePath: '/host/project' }) }, agentState: null,
      storedContentMode: 'plain',
    });
    const parent = createCurrentSessionProjectionRecordFixture({
      ...createSessionNotificationContextFixture(parentSessionId), seq: 1, encryptionMode: mode,
      active: guest && selection === 'running',
      machineId,
      metadataLayoutVersion: fields.metadataLayoutVersion, metadata: fields.sharedMetadata.ciphertext,
      ownerMetadata: fields.ownerMetadata, agentState: fields.agentState,
    });
    const messages = createReplayMessagesPage({ hasMore: false, messages: [{ seq: 1, createdAt: 1,
      content: sealSessionStoredContent({ mode: 'plain', ctx: null,
        payload: { role: 'user', content: { type: 'text', text: 'Continue the workspace task' } } }),
    }] });
    let createdOwnerMetadata: unknown;
    const summarySourceSessions: unknown[] = [];
    const start = { runId: 'summary-run', callId: 'summary-call', sidechainId: 'summary-call' };
    const completedRun = ExecutionRunStartResponseSchema.parse({ ...start,
      wait: { ok: true, status: 'succeeded', result: {
        run: { ...start, intent: 'task', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          permissionMode: 'no_tools', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
          status: 'succeeded', startedAtMs: 1, finishedAtMs: 2 },
        latestToolResult: family === 'installed-replay' ? 'Installed model summary' : 'Guest model summary',
      } },
    });
    const unexpectedRequests: string[] = [];
    // Authentication/persistence and HTTP are system boundaries. RPC dispatch,
    // owner-envelope opening and Agent fork resolution stay real.
    const installedSignIn = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    await machineRegistration.updateMachineRegistration(registration => ({
      ...registration, machineId, accountId: 'fixture-account', confirmedByServer: true,
    }));
    vi.spyOn(persistence, 'readSettings').mockResolvedValue({ schemaVersion: persistence.SUPPORTED_SCHEMA_VERSION,
      onboardingCompleted: true, machineId });
    vi.stubGlobal('fetch', vi.fn(async value => {
      const url = String(value);
      if (url.endsWith('/v1/features') || url.endsWith('/v1/features/authenticated')) return Response.json({ features: {}, capabilities: {
        encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: mode },
        ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: 'srv_fixture' },
      } });
      if (new URL(url).pathname === '/v1/account/profile') return Response.json({ id: 'fixture-account' });
      if (url.endsWith(AUTOMATION_ACTION_INDEX_HTTP_PATH_V1)) return Response.json(ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }));
      unexpectedRequests.push(url);
      return Response.json({}, { status: 404 });
    }));
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === `/v2/sessions/${parentSessionId}`) return { status: 200, data: { session: parent } };
      if (path === `/v2/sessions/${parentSessionId}/system-records/latest`) return { status: 200, data: { record: null } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode }) };
      if (installation && path === '/v1/kv') return { status: 200, data: { items: [] } };
      if (installation && path.startsWith('/v1/account/entity-rows/connected-accounts/')) {
        return { status: 200, data: { status: 'absent' } };
      }
      if (path === `/v1/sessions/${parentSessionId}/messages`) return { status: 200, data: messages };
      if (path === '/v2/account/settings') return { status: 200,
        data: AccountSettingsV2GetResponseSchema.parse(installation
          ? { content: { t: 'plain', v: {} }, version: 1 } : { content: null, version: 0 }) };
      if (installation && path === `/v1/machines/${machineId}`) return { status: 200, data: {
        machine: { id: machineId, kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
          installationId: 'installation', installationPublicKey: Buffer.from(installation.ed25519PublicKey).toString('base64'), installationMlDsa65PublicKey: Buffer.from(installation.publicKey).toString('base64url'),
          storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, managedMachineRef: null,
          metadata: encodePlainMachineStoredContent({ host: 'fixture', platform: process.platform, happyCliVersion: '0.0.0-test' }),
          metadataVersion: 1, daemonState: null, daemonStateVersion: 0,
          access: { custodian: { accountId: 'installed-owner', displayName: 'Installed Owner' },
            role: 'use', resourceMode: 'plain', accessState: 'ready' } },
      } };
      unexpectedRequests.push(path);
      return { status: 404, data: {} };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      const path = new URL(String(url)).pathname;
      if (installation) {
        const otherComputerSignIn = answerOtherComputerSignIn(String(url), body, config);
        if (otherComputerSignIn) return otherComputerSignIn;
        const runPath = `/v1/actions/${EXECUTION_RUN_START_ACTION_ID_V1}`;
        if (path === runPath || path === `${runPath}/execution-authorization`) {
          expect.soft(new Headers(config?.headers as ConstructorParameters<typeof Headers>[0]).get('authorization') === `Bearer ${token}`).toBe(true);
          const parsed = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(typeof body === 'string' ? JSON.parse(body) : body);
          if (!parsed.success) {
            unexpectedRequests.push(`${path}: ${parsed.error.issues.map(issue => issue.path.join('.')).join(', ')}`);
            throw new Error('Invalid execution authorization request');
          }
          const { envelope } = parsed.data;
          const actionId = EXECUTION_RUN_START_ACTION_ID_V1;
          const { requestId, target } = envelope;
          if (path.endsWith('/execution-authorization')) {
            return { status: 200, data: ExternalActionExecutionAuthorizationV1Schema.parse({
              v: 1, token: 'fixture-signed',
              installationRecipient: installationRecipientAnswerFixture(installation, 'installation'),
              binding: { accountId: 'fixture-account', custodianAccountId: 'installed-owner',
                authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: mode,
                serverIdentityId: 'srv_fixture', actionId, requestId, machineId, installationId: 'installation',
                target, admittedMachineRole: 'use', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) },
            }) };
          }
          // Home and the answering Run host are on the far side of this transport.
          summarySourceSessions.push(target?.kind === 'session' ? target.sessionId : Reflect.get(envelope.input as object, 'sessionId'));
          const parsedStart = ExecutionRunStartRequestSchema.safeParse(envelope.input);
          if (!parsedStart.success) {
            unexpectedRequests.push(`${path}: ${parsedStart.error.issues.map(issue => issue.path.join('.')).join(', ')}`);
            throw new Error('Invalid execution Run input');
          }
          const input = parsedStart.data;
          expect(input.instructions).toContain('Continue the workspace task');
          expect(Reflect.get(envelope.input as object, 'waitForCompletion')).toBe(true);
          const execution = { ok: true as const, result: completedRun };
          return { status: 200, data: prepareExternalActionResponseEnvelopeV1(JSON.parse(
            JSON.stringify({ v: 1, actionId, requestId, execution }),
          )).response };
        }
      }
      if (path === '/v1/sessions') {
        createdOwnerMetadata = body && typeof body === 'object' ? Reflect.get(body, 'ownerMetadata') : undefined;
        // Stop at the Home creation boundary; no daemon or Agent process is launched.
        return { status: 503, data: {} };
      }
      unexpectedRequests.push(path);
      return { status: 404, data: {} };
    });
    const machineHandlers = {
      spawnSession: async () => { throw new Error('Unsupported native forks must not spawn'); },
      stopSession: async () => { throw new Error('Replay must not stop its parent'); },
      requestShutdown: () => undefined,
    };
    const replayInput = { directory: '/host/project',
      backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
      replay: { previousSessionId: parentSessionId, strategy: 'summary_plus_recent',
        summaryRunner: LlmTaskRunnerConfigV1Schema.parse({ v: 1,
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, modelId: 'default', permissionMode: 'no_tools' }) },
    };
    if (family === 'installed-replay') {
      const handler = createContinueWithReplayLifecycleActionHandler({ sessionHostBridge: getSessionHostBridge(),
        spawnSession: machineHandlers.spawnSession, deps: { runReplaySummaryForDialog: input => runReplaySummaryForDialog({
          ...input,
          deps: { executeStart: async request => request.sessionId === null
            ? { ok: true, result: completedRun }
            : { ok: false, errorCode: 'held_by_person', error: 'Session is held after explicit Stop' } },
        }) } });
      await handler(replayInput, undefined);
      expect(openSessionOwnerMetadataEnvelopeV1({ accountMode: mode, envelope: createdOwnerMetadata })).toMatchObject({
        ok: true, ownerMetadata: { history: { replaySeedV1: {
          seedText: expect.stringContaining('Installed model summary'),
        } } },
      });
      return;
    }
    if (guest) {
      const capabilities = createCapabilitiesService({ capabilities: [executionRunsCapability],
        checklists: { [CHECKLIST_IDS.NEW_SESSION]: [], [CHECKLIST_IDS.MACHINE_DETAILS]: [] },
        buildContext: async () => { throw new Error('Describe must not probe native sign-in'); } });
      machineRpc.mockImplementation(async ({ method }) => {
        if (method === RPC_METHODS.CAPABILITIES_DESCRIBE) return await capabilities.describe();
        unexpectedRequests.push(method);
        throw new Error('Unexpected Machine RPC');
      });
      sessionRpc.mockImplementation(async ({ method, request, token: bearer, sessionId }) => {
        expect(bearer === token).toBe(true);
        expect(sessionId).toBe(parentSessionId);
        if (method.endsWith(SESSION_RPC_METHODS.EXECUTION_RUN_WAIT)) return completedRun.wait;
        if (method.includes(SESSION_RPC_METHODS.EXECUTION_RUN_START)) {
          summarySourceSessions.push(sessionId);
          expect(request.instructions).toContain('Continue the workspace task');
          return start;
        }
        unexpectedRequests.push(method);
        throw new Error('Unexpected Session RPC');
      });
      const admission = { actorAccountId: 'fixture-account', custodianAccountId: 'installed-owner', machineId,
        installationId: 'installation', role: 'use' as const, encryptionMode: mode };
      const installed = { ...credentials, token: `fixture.${Buffer.from(JSON.stringify({ sub: 'installed-owner' })).toString('base64url')}.signature` };
      installedSignIn.mockResolvedValue(installed);
      const installedHomeSignIn = vi.spyOn(persistence, 'readStoredCredentialsForServerId').mockResolvedValue(installed);
      const nativeSignIn = vi.spyOn(agentSignIn, 'probeAgentLaunchSignIn')
        .mockRejectedValue(new Error('Guest Replay must not load the installed Agent sign-in'));
      const savedSecretOperationContext = createInvocationSavedSecretOperationContextV1({
        credentials: scopedCredentials, machineAdmission: admission, serverHttpBaseUrl,
        snapshot: createWithheldRequesterAccountSettings(scopedCredentials, 1),
        settingsWithheld: true,
        isCurrent: async () => true,
      });
      const summaryRefusals: string[] = [];
      const deps = { runReplaySummaryForDialog: async (input: Parameters<typeof runReplaySummaryForDialog>[0]) => {
        try {
          return await runReplaySummaryForDialog(input);
        } catch (error) {
          const refusal = parseActionExecuteFailure(error);
          summaryRefusals.push([refusal?.errorCode, refusal?.error ?? String(error)].join(': '));
          throw error;
        }
      } };
      const sessionHostBridge = getSessionHostBridge();
      const handler = family === 'guest-fork'
        ? createForkSessionLifecycleActionHandler({ sessionHostBridge, handlers: machineHandlers, deps })
        : createContinueWithReplayLifecycleActionHandler({ sessionHostBridge, spawnSession: machineHandlers.spawnSession, deps });
      const input = family === 'guest-fork'
        ? { v: 1, parentSessionId, strategy: 'replay', forkPoint: { type: 'latest' },
          replaySummaryRunner: replayInput.replay.summaryRunner }
        : replayInput;
      if (family === 'guest-fork') {
        await expect(handler(input, { machineAdmission: admission })).resolves.toMatchObject({
          ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE, effectAttempted: false,
        });
        expect(createdOwnerMetadata).toBeUndefined();
      }
      const result = await handler(input, { machineAdmission: admission, requesterSessionBootstrap: {
        credentials: scopedCredentials,
        attribution: { serverId: 'home', accountId: 'fixture-account', machineId, installationId: 'installation' },
        serverHttpBaseUrl, getBoundSessionId: () => parentSessionId, isCurrent: async () => true,
        accountEncryptionMode: mode, allowNativeAccountCredentials: false,
        savedSecretOperationContext,
      } } as Parameters<typeof handler>[1]); // authenticated facts at the lifecycle ingress
      expect.soft(installedSignIn).not.toHaveBeenCalled();
      expect.soft(installedHomeSignIn).not.toHaveBeenCalled();
      expect.soft(nativeSignIn).not.toHaveBeenCalled();
      expect.soft(summarySourceSessions, JSON.stringify(unexpectedRequests)).toEqual(expectsSummary ? [detachedForkSummary ? null : parentSessionId] : []);
      expect.soft(summaryRefusals, JSON.stringify(unexpectedRequests)).toEqual(expectsSummary ? []
        : ['execution_run_target_unavailable: Session is held after explicit Stop']);
      // Inspect the child seed written by the creator, including the continuation fallback.
      expect(result).toMatchObject(family === 'guest-fork' ? { ok: false } : { type: 'error' });
      expect(openSessionOwnerMetadataEnvelopeV1({ accountMode: mode, envelope: createdOwnerMetadata })).toMatchObject({
        ok: true, ownerMetadata: { history: { replaySeedV1: {
          seedText: expect.stringContaining(expectsSummary ? 'Guest model summary' : 'Continue the workspace task'),
        } } },
      });
      return;
    }
    const machineBoundary = {
        machineId, resolveCustodianAccountId: async () => 'fixture-account',
        resolveInstallationId: () => 'installation', resolveHomeServerIdentityId: async () => 'home',
        // The installed identity and authenticated Home verification are system boundaries.
        verifyMachineAdmission: async () => true,
    };
    const manager = createRpcHandlerManager({ scopePrefix: machineId, scopeKind: 'machine', localMachineId: machineId,
      encryptionKey: secret, encryptionVariant: 'legacy', encryptionMode: 'plain',
      authorizeRequest: request => authorizeMachineRpcRequest(request, machineBoundary),
    });
    machineRpc.mockImplementation(async ({ method, request, authorization }) => {
      const rpcContext = { machineAdmission: { actorAccountId: 'fixture-account', custodianAccountId: 'fixture-account',
        machineId, installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const },
        callerAuthority: 'present_user' as const };
      // Home's network hop retains its Session-write proof. Exercise the real
      // receiving admission, then give the local handler its admitted result.
      const admitted = await authorizeMachineRpcRequest({ method: `${machineId}:${method}`, params: request,
        authorization, ...rpcContext }, machineBoundary, 'authenticated_home_socket');
      if (!admitted.ok) return admitted;
      return manager.invokeLocal(method, request, { rpcContext, admissionResult: admitted });
    });
    const operations = createHostActionOperationRuntime({ machineId, resolveAccountId: async () => 'fixture-account' });
    registerSessionLifecycleRpcHandlers({
      rpcHandlerManager: manager,
      observeExecution: operations.observeExecution,
      actionExecutor: createMachineSessionLifecycleActionExecutor({
        handlers: machineHandlers,
        deps: { currentMachineId: machineId },
      }), actionIds: [actionId],
    });
    const profileSelection = selection === 'omitted' ? {} : { approvalProfileId: selection === 'same' ? profileId : null };
    const actionInput = family === 'fork'
      ? { sessionId: parentSessionId, serverId: 'home', strategy: 'replay', forkPoint: { type: 'latest' }, ...profileSelection }
      : { directory: '/host/project', backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
        replay: { previousSessionId: parentSessionId }, ...profileSelection };
    const target = { kind: 'session' as const, sessionId: parentSessionId };
    const admission = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted', binding: {
      accountId: 'fixture-account', custodianAccountId: 'fixture-account', authentication: { kind: 'account', tokenEpoch: 0 },
      accountEncryptionMode: 'plain', serverIdentityId: 'home', actionId, requestId: 'native-fork-request',
      machineId, installationId: 'installation', target, requestEnvelopeDigest: 'a'.repeat(43),
    } });
    const executor = createActionExecutor(createCliActionDeps({ token: credentials.token, credentials,
      sessionId: parentSessionId, mode: 'plain', ctx: null, serverId: 'home', serverIdentityId: 'home',
      externalActionMachineInstallationId: 'installation', externalActionMachineRequestPrivateKey: new Uint8Array(64),
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({ actionsSettingsV1: accountPolicy }) }),
      machineActionDirectTargetTransport: { machineId, invoke: (method, input, options) => manager.invokeLocal(method, input, options) },
    }));
    const response = await operations.runActionOperation({ actionId, input: actionInput,
      context: { surface: family === 'continue' ? 'rpc' : 'cli', authority: 'present_user', approvalProfileId: profileId,
        approvalProfileTeamOrGroupDerived: true, approvalProfile: boundProfile, actionRequestId: 'native-fork-request', defaultSessionId: parentSessionId,
        runtimeAccountId: 'fixture-account', serverId: 'home', serverIdentityId: 'home',
        actionCaller: { kind: 'host' },
        presentUserConfirmation: { actionId, requestId: 'native-fork-request', accountId: 'fixture-account',
          serverId: 'home', inputDigest: computeActionInputApprovalDigestV1(actionId, actionInput), target },
        machineAdmission: { actorAccountId: 'fixture-account', custodianAccountId: 'fixture-account', machineId,
          installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
        externalActionExecutionAuthorization: admission, externalActionTarget: target },
      execute: context => executor.execute(actionId, actionInput, context) });
    expect(response).toMatchObject({ ok: false });
    expect(createdOwnerMetadata, JSON.stringify({ response, unexpectedRequests })).toBeDefined();
    const opened = openSessionOwnerMetadataEnvelopeV1({ accountMode: 'plain', envelope: createdOwnerMetadata });
    expect(opened).toMatchObject({ ok: true });
    if (!opened.ok) throw new Error(opened.reason);
    const routing = resolveActionApprovalRouting({ actionId: policyActionId, spec: getActionSpec(policyActionId),
      settings: accountPolicy, context: { surface: 'agent', authority: 'account_automation',
        approvalProfileId: opened.ownerMetadata.runtime.approvalProfileId,
        approvalProfileTeamOrGroupDerived: opened.ownerMetadata.runtime.approvalProfileTeamOrGroupDerived,
        approvalProfile: selection === 'none' ? null : boundProfile } });
    expect(routing.required).toBe(selection !== 'same');
    expect(opened.ownerMetadata.runtime).toMatchObject({ approvalProfileId: selection === 'none' ? null : profileId,
      approvalProfileTeamOrGroupDerived: selection === 'omitted' });
    expect(unexpectedRequests).toEqual([]);
  });
});
