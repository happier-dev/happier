import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { mkdtempSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import axios from 'axios';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { AGENT_STATE_SHARING_DESCRIPTOR } from '../../../../../packages/plugins/claude/src/agent/definition';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import type { ExecutionRunStartCaller } from '@/agent/runtime/bridges/executionRun/executionRunBridgeContract';
import type { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import { claudeModelPoolBindings, claudeSingleAccountBindings, startClaudeModelPoolDaemon } from '@/agent/runtime/bridges/executionRun/testkit/claudeQuotaPool.testkit';
import { createAgentRuntimeDaemonServiceAuthorityFixture } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthority.testkit';
import { publishAgentRuntimeDaemonServiceAuthority, HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { CONNECTED_SERVICE_RUN_RECOVER_RUNTIME_FAILURE_PATH } from '@/daemon/connectedServices/runs/materializeContract';
import { createAttachedExecutionRunWaitRecovery } from '@/daemon/controlClient';
import * as processIdentity from '@/daemon/processIdentity';
import { hashProcessCommand } from '@/daemon/sessionRegistry';
import { readWorkflowStepUsageLimitRecoveryPreference } from '@/daemon/workflows/stepExecution';
import { observeWorkflowDetachedRunRecovery, type RestoreWorkflowRunWait } from '@/daemon/workflows/detachedRunRecovery';
import type { ExecutionRunAdmittedPendingInputV1, ExecutionRunPendingInputBinding } from '@/api/session/client/transport/sessionClientInteractionApi';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { createEncryptedRpcTestClient } from '@/rpc/handlers/encryptedRpc.testkit';
import { createExecutionRunAccountSettingsSnapshotResolver } from '@/api/machine/resolveExecutionRunAccountSettingsSnapshot';
import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { listExecutionRunEntries, listExecutionRunMarkersForRehydration, readAttachedRunWaitIds, readRetainedExecutionRunRecord, reconcileRetainedExecutionRunRecords, wakeRetainedAttachedRunOwner } from '@/daemon/executionRunRegistry';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { prepareInstalledRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { encodeRequesterCredentials } from '@/persistence';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createAccountEncryptionCurrentnessFixture, createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { configuration, reloadConfiguration } from '@/configuration';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { registerExecutionRunRpcHandlers } from '@/rpc/handlers/executionRuns/registerExecutionRunRpcHandlers';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import {
  FeaturesResponseSchema, ExternalActionExecutionAuthorizationV1Schema, computeExternalActionRequestEnvelopeDigestV1,
} from '@happier-dev/protocol';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { prepareRestrictedStartLaunchProfileV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { writeSessionBotSettingsV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { ProfileRecordV1Schema } from '@happier-dev/protocol/profiles/profileRecordV1';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DaemonExecutionRunListResponseSchema } from '@happier-dev/protocol/daemon/executionRuns';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { resolveExecutionRunRoleV1 } from '@/agent/executionRuns/profiles/review/reviewRole';
import { withClaudeEngine } from './claude';
import { withConnectedCodexEngine } from './codex';
import { AGENT_STATE_SHARING_DESCRIPTOR as CODEX_STATE_SHARING_DESCRIPTOR } from '../../../../../packages/plugins/codex/src/agent/definition';
import codexRecording from './recordings/codex.json';
import { openSession, resolveRunEngine, startRun as openRun } from './host';
import recording from './recordings/claude.json';
import type { SimulatedEngine } from './types';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const OWNER = 'computer-owner';
const GUEST = 'guest';
const MACHINE = 'machine';
const SERVER = 'home';
const RUNNER_SESSION = 'run-holder-session';
const HOME_ID = 'srv_engine_test_home';
const HOME_URL = 'https://engine-home.test';
const CODEX_SERVICE = 'happier.agent.codex/openai-codex';
const codexSingleAccountBindings = { v: 2, bindingsByServiceId: {
  [CODEX_SERVICE]: { source: 'connected', selection: 'profile', profileId: 'primary' },
} } as const;
const signIn = (accountId: string) => ({
  token: `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
  encryption: null,
});

const guestWaitPreset = LaunchProfileV2Schema.parse({
  v: SESSION_PRESET_BODY_VERSION, id: 'guest-wait', name: 'Guest wait',
  extraEnvironmentVariables: [], defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {},
  compatibilityByTargetKey: {}, createdAt: 1, updatedAt: 1,
  settings: { usageLimitRecoveryPreference: 'wait' },
});

/** Simulate Home's approval and Account storage, then open its requester carrier through the installed Action owner. */
async function admitGuestRunStart(input: Record<string, unknown>, signal: AbortSignal,
  isCustodyCurrent: () => boolean) {
  const installation = await readOrCreateInstallationIdentity();
  const target = { kind: 'machine' as const, machineId: MACHINE };
  const envelope = { v: 1 as const, requestId: 'guest-run-start', target, input };
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-approved-run', binding: {
    accountId: GUEST, custodianAccountId: OWNER, authentication: { kind: 'account', tokenEpoch: 0 },
    serverIdentityId: HOME_ID, accountEncryptionMode: 'plain', machineId: MACHINE, installationId: installation.installationId,
    admittedMachineRole: 'use', actionId: EXECUTION_RUN_START_ACTION_ID_V1, requestId: envelope.requestId, target,
    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
  } });
  const purpose = { kind: 'external_action' } as const;
  const signed = sealExternalActionRequesterAccountContextV1({
    authorization, purpose, credentials: await encodeRequesterCredentials(signIn(GUEST)), randomBytes,
    ...await readOwnInstallationRecipient(installation),
  });
  const opened = await prepareInstalledRequesterAccountActionContext({
    authorization: signed, purpose, machineId: MACHINE, serverId: SERVER, serverHttpBaseUrl: HOME_URL,
    ownCredentials: signIn(OWNER), signal,
    isRetainedCustodyCurrent: async () => isCustodyCurrent(),
    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: MACHINE, serverIdentityId: HOME_ID }),
    createExecutor: () => ({ execute: async () => { throw new Error('The receiving Run RPC owns dispatch'); } }),
  });
  if (!opened) throw new Error('Home admitted the guest, but this Machine could not open the requester Action');
  return opened;
}

let plugins: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
beforeAll(async () => {
  plugins = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: ['happier.agent.claude', 'happier.agent.codex'] } });
}, 120_000);
afterAll(async () => { await plugins?.dispose(); });

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'happier-run-limit-'));
  vi.stubEnv('HAPPIER_HOME_DIR', home);
  vi.stubEnv('HAPPIER_EXPERIMENTAL_EXECUTION_RUNS', '1');
  reloadConfiguration();
});
afterEach(() => {
  vi.unstubAllEnvs();
  reloadConfiguration();
  rmSync(home, { recursive: true, force: true });
});

/** The computer as other devices reach it: the Run requests of its daemon, each with the person Home admitted. */
async function withComputer(engine: SimulatedEngine, act: (computer: Computer) => Promise<void>, signedGuest?: { custody: 'current' | 'retired' | 'briefly_unavailable' }, sessionId: string | null = null, useSetupTokens = false, afterRecoveryMaterialize?: (activationId: string) => Promise<void>, encryptionMode: 'plain' | 'e2ee' = 'plain', delayedQuota?: Parameters<typeof startClaudeModelPoolDaemon>[0]['delayedQuota'], daemonPublication?: Pick<Parameters<typeof startClaudeModelPoolDaemon>[0], 'beforeReady' | 'singleAccount' | 'durableWaitClock' | 'singleAccountService' | 'durableWaitAccountId' | 'resumePromptMode' | 'manualSelection' | 'reserveProfile'> & Readonly<{ sessionOwnerAccountId?: string; readSessionMetadata?: () => ReturnType<typeof createTestMetadata>; readLeadLimitChoice?: () => 'ask' }>) {
  // The login each vendor process was started with.
  const logins: (string | undefined)[] = [];
  const exec = engine.services.exec as ExecService;
  const spawn: ExecService['clients']['spawn'] = async (...input) => {
    const env = input[0].launch.env;
    const login = env?.CLAUDE_CONFIG_DIR;
    if (useSetupTokens && login) expect(env?.ANTHROPIC_OAUTH_TOKEN).toBe(`setup-${basename(login)}`);
    logins.push(login);
    return await exec.clients.spawn(...input);
  };
  const { profileCatalog, engineRegistry } = await resolveRunEngine({ ...engine, connectedAccountLaunch: { stateSharingDescriptor: daemonPublication?.singleAccountService ? CODEX_STATE_SHARING_DESCRIPTOR : AGENT_STATE_SHARING_DESCRIPTOR },
    services: { ...engine.services, exec: { ...exec, clients: { ...exec.clients, spawn } } } });
  let custodyCurrent = true;
  let runtimeAccountId = OWNER;
  let checkedTransientRefusal = false;
  let host: ExecutionRunHostBridge | null = null;
  const homePools: NonNullable<Parameters<typeof startClaudeModelPoolDaemon>[0]['homePools']> = new Map();
  let sessionInitiallyOpen = true;
  let restoreProcessIdentity: (() => void) | undefined;
  const bootDaemon = () => startClaudeModelPoolDaemon({ directory: engine.cwd, machineId: MACHINE, serverId: SERVER,
    accountIds: [runtimeAccountId, runtimeAccountId === OWNER ? GUEST : OWNER], readRunHost: () => host, useSetupTokens, ...(sessionId ? { sessionId } : {}),
    afterRecoveryMaterialize, delayedQuota, sessionInitiallyOpen,
    wakeAttachedRunSession: (runId, signal) => wakeRetainedAttachedRunOwner(runId, signal, async requestedSessionId => {
      expect(requestedSessionId).toBe(sessionId);
      if (host) return 'retry';
      await openColdSession(requestedSessionId);
      return 'retry';
    }),
    ...daemonPublication, ...(daemonPublication?.durableWaitClock ? { homePools } : {}),
    ...(!sessionInitiallyOpen ? { durableWaitAccountId: runtimeAccountId } : {}),
    beforeMaterialize: async materialize => {
      if (signedGuest?.custody === 'retired') custodyCurrent = false;
      if (signedGuest?.custody !== 'briefly_unavailable' || checkedTransientRefusal) return;
      checkedTransientRefusal = true;
      custodyCurrent = false;
      try {
        expect(await materialize()).toMatchObject({ ok: false, errorCode: 'connected_service_run_materialization_blocked' });
        expect(logins).toEqual([]);
      } finally {
        custodyCurrent = true;
      }
    },
  });
  let daemon = await bootDaemon();
  let rpc!: RpcHandlerManager;
  const endedHosts: ExecutionRunHostBridge[] = [];
  let registration: ReturnType<typeof registerExecutionRunRpcHandlers> | undefined;
  const encryptionKey = new Uint8Array(32).fill(7);
  const admitAtHome = (accountId: string) => ({
    actorAccountId: accountId, custodianAccountId: OWNER, machineId: MACHINE,
    installationId: 'installation', role: accountId === OWNER ? 'manage' as const : 'use' as const,
    encryptionMode,
  });
  // The fake Home retains Pending and accepted inputs independently of either local process.
  const pending = new Map<string, ExecutionRunAdmittedPendingInputV1[]>();
  const accepted = new Set<string>();
  const bindings = new Map<string, ExecutionRunPendingInputBinding>();
  const queueRunMessage = (runId: string, localId: string, text: string) => {
    const rows = pending.get(runId) ?? [];
    rows.push({ role: 'user', content: { type: 'text', text }, localId,
      authorAccountId: OWNER, inputAdmissionReceipt: null, pendingProviderAction: 'send' });
    pending.set(runId, rows);
    bindings.get(runId)?.wake?.();
  };
  const boot = () => {
    const session = sessionId ? createMutableApiSessionClientFixture({ sessionId, overrides: {
      ownAccountId: daemonPublication?.sessionOwnerAccountId ?? null,
      ...(daemonPublication?.readSessionMetadata ? {
        getMetadataSnapshot: daemonPublication.readSessionMetadata,
        getProjectKey: () => null,
        readCurrentManagedDefaults: async () => ({}),
        readAdmittedUsageLimitRecoveryPreference: daemonPublication.readLeadLimitChoice,
      } : {}),
      enqueueAgentMessageCommitted: async () => ({ persisted: true, delivered: true }),
      enqueueSessionUserMessageWithDisposition: async input => {
        if (input.recipient?.kind === 'execution_run') queueRunMessage(input.recipient.runId, input.localId, input.text);
        return { status: 'accepted', localId: input.localId };
      },
      listExecutionRunPendingDeliveryStatuses: async runId => (pending.get(runId) ?? []).map(input => ({
        localId: input.localId!, status: 'queued', deliveryStatus: { status: 'queued' },
      })),
      blockExecutionRunPendingDelivery: async (runId, localId) => {
        pending.set(runId, (pending.get(runId) ?? []).filter(input => input.localId !== localId));
        return true;
      },
      bindExecutionRunPendingInput: binding => {
        const { runId } = binding.recipient;
        bindings.set(runId, binding);
        const claimed = new Map<string, ExecutionRunAdmittedPendingInputV1>();
        return {
          getMetadataSnapshot: () => createTestMetadata(),
          waitForMetadataUpdate: async () => await new Promise<boolean>(() => undefined),
          shouldAttemptPendingMaterialization: () => Boolean(pending.get(runId)?.length),
          reconcilePendingProviderInputCustodyBeforeMaterialization: async () => true,
          materializeNextPendingMessageSafely: async () => {
            if (bindings.get(runId) !== binding || binding.foregroundState() !== 'ready') return { type: 'no_pending' };
            const input = pending.get(runId)?.[0];
            if (!input || !binding.consume(input)) return { type: 'no_pending' };
            pending.get(runId)?.shift();
            claimed.set(input.localId!, input);
            return { type: 'materialized', localId: input.localId!, seq: null, content: null };
          },
          observeProviderInputSettlement: async outcome => {
            if (outcome.kind === 'accepted') {
              claimed.delete(outcome.localId);
              accepted.add(outcome.localId);
            }
            return true;
          },
          readHomeConnection: () => 1,
          waitForHomeConnection: async () => {},
          runPendingInputWithAdmission: async (signal, operation) => signal.aborted ? undefined : await operation(),
          releaseUndeliveredInput: localId => {
            const input = claimed.get(localId);
            if (!input) return;
            claimed.delete(localId);
            pending.get(runId)?.unshift(input);
          },
          readDurableProviderInputAcceptanceV1: async localId => accepted.has(localId) ? 'accepted' : 'unknown',
          dispose() { if (bindings.get(runId) === binding) bindings.delete(runId); },
        };
      },
    } }) : undefined;
    rpc = new RpcHandlerManager({
      scopePrefix: sessionId ?? MACHINE,
      ...(encryptionMode === 'e2ee' ? { encryptionMode, encryptionKey, encryptionVariant: 'legacy' } as const : { encryptionMode }),
      ...(encryptionMode === 'plain' ? {} : { authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, {
        machineId: MACHINE,
        resolveCustodianAccountId: async () => OWNER,
        resolveInstallationId: () => 'installation',
        resolveHomeServerIdentityId: async () => HOME_ID,
        verifyMachineAdmission: async () => true,
      }, source) }),
    });
    registration = registerExecutionRunRpcHandlers(rpc, {
      sessionId, machineId: MACHINE, serverId: SERVER, parentProvider: 'daemon.executionRuns', cwd: engine.cwd,
      runtimeAccountId, sendAcp: async () => {},
      ...(session ? { streamedTranscriptSession: session, sessionInteractionHost: { session, machineId: MACHINE,
        permissionHandler: new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Run parent Session]' }),
      } } : {}),
      resolveExecutionRunProfileCatalog: async () => ({ profileCatalog, engineRegistry }),
      getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: { execution: { runs: { enabled: true } } } }) }),
      resolveRunReportPolicy: async () => ({ preset: 'important' }),
      onManagerCreated: created => { host = created; },
      ...(signedGuest ? { resolveAccountSettingsSnapshot: createExecutionRunAccountSettingsSnapshotResolver({
        machineId: MACHINE, serverHttpBaseUrl: HOME_URL,
        readCredentials: async () => signIn(OWNER), isOwnerCurrent: () => Boolean(host), onSettings: () => {},
        readHostAgentExecutionContext: async () => {
          const requesterIdentity = selectHostRequesterExecutionIdentity({
            hostHomeServerIdentityId: HOME_ID,
            hostAccountAgent: { accountId: OWNER, custodianAccountId: OWNER, machineId: MACHINE,
              installationId: (await readOrCreateInstallationIdentity()).installationId },
          });
          return requesterIdentity.kind === 'owner_person' ? null : { requesterIdentity, isolationEnabled: false };
        },
      }),
      resolveProjectLaunchContext: async context => ({
        isCurrent: async () => !context.signal?.aborted,
        ingress: { ...context, signal: context.signal ?? new AbortController().signal, callerAuthority: context.authority,
          localActionContext: context },
        resolveRuntime: async () => { throw new Error('The plain background Run has no Project'); },
      }) } : {}),
    });
  };
  const openColdSession = async (reopenedSessionId: string) => {
    await daemon.publishSessionProcess();
    boot();
    await host!.restoreRetainedRunWaits(createAttachedExecutionRunWaitRecovery(reopenedSessionId));
    // Boot sees any Pending changes Home retained while the computer was off.
    for (const runId of pending.keys()) await host!.reconcilePendingExecutionRunTarget(runId);
  };
  const shutDown = async () => { registration?.dispose(); await host?.dispose(); host = null; };
  boot();
  try {
    await act({
      logins,
      queueRunMessage,
      get daemon() { return daemon; },
      as: accountId => (method, input) => rpc.invokeLocal(method, input, { rpcContext: { signal: new AbortController().signal, callerAuthority: 'present_user', verifyMachineAdmissionCurrent: async () => true,
        ...(sessionId ? {} : { machineAdmission: { actorAccountId: accountId, custodianAccountId: OWNER, machineId: MACHINE,
          installationId: 'installation', role: accountId === OWNER ? 'manage' : 'use', encryptionMode: 'plain' } }),
        // The visibility control below begins after the requester's sign-in is prepared.
        ...(accountId === OWNER ? {} : { requesterSessionBootstrap: { credentials: { token: accountId, encryption: null }, allowNativeAccountCredentials: false,
          attribution: { serverId: SERVER, accountId, machineId: MACHINE, installationId: 'installation' }, isCurrent: async () => true } }) } }),
      readEncryptedAs: accountId => {
        const client = createEncryptedRpcTestClient({
          scopePrefix: MACHINE, manager: rpc, encryptionKey, source: 'authenticated_home_socket',
          callerAuthority: 'present_user', machineAdmission: admitAtHome(accountId), registerHandlers: () => {},
        });
        return client.call;
      },
      startAsGuest: async (method, input) => {
        if (method !== EXECUTION_RUN_START_ACTION_ID_V1) {
          return rpc.invokeLocal(method, input, { rpcContext: { signal: new AbortController().signal,
            callerAuthority: 'present_user', machineAdmission: { actorAccountId: GUEST, custodianAccountId: OWNER,
              machineId: MACHINE, installationId: (await readOrCreateInstallationIdentity()).installationId,
              role: 'use', encryptionMode: 'plain' } } });
        }
        const lifetime = new AbortController();
        const opened = await admitGuestRunStart(input, lifetime.signal, () => custodyCurrent);
        try {
          return await rpc.invokeLocal(method, input, { rpcContext: { signal: lifetime.signal, callerAuthority: 'present_user',
            callerInputAuthorization: opened.authorization, verifyMachineAdmissionCurrent: async () => true,
            machineAdmission: { actorAccountId: GUEST, custodianAccountId: OWNER, machineId: MACHINE,
              installationId: opened.authorization.binding.installationId, role: 'use', encryptionMode: 'plain' } } });
        } finally {
          lifetime.abort();
          await opened.dispose();
        }
      },
      async startReview(connectedServices: ClaudeReviewAuth = claudeSingleAccountBindings) {
        const instructions = 'Review the requested behavior';
        const started = await host!.start({
          sessionId, intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: engine.agentId },
          modelId: engine.model, instructions, permissionMode: 'read_only',
          retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', connectedServices,
          resolvedRole: resolveExecutionRunRoleV1({ roleId: 'reviewer', accountRoleOverrides: { status: 'ready', overrides: {} } }),
          intentInput: ReviewStartInputSchema.parse({ ...(sessionId ? { sessionId } : {}), reviewers: [{ kind: 'engine', engineId: engine.agentId }],
            instructions, scope: 'changes', changeType: 'uncommitted', base: { kind: 'none' } }),
        });
        return ExecutionRunStartResponseSchema.parse(started).runId;
      },
      async startHelper() {
        const preset = await prepareRestrictedStartLaunchProfileV1(guestWaitPreset.id, async () => guestWaitPreset);
        if (!preset.ok) throw new Error('Expected the held Preset');
        const started = await host!.start({
          sessionId, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: engine.agentId },
          modelId: engine.model, instructions: 'Repair the build', permissionMode: 'read_only',
          retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
          launchProfileId: guestWaitPreset.id, connectedServices: claudeModelPoolBindings,
        }, { directLeadSessionCaller: true, heldWorkflowPreset: preset.launchProfile });
        return ExecutionRunStartResponseSchema.parse(started).runId;
      },
      async startOwnRun() {
        const started = await host!.start({
          sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: engine.agentId },
          modelId: engine.model, instructions: 'Repair the build', permissionMode: 'read_only',
          retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', connectedServices: claudeSingleAccountBindings,
          admittedAccountId: runtimeAccountId,
        });
        return ExecutionRunStartResponseSchema.parse(started).runId;
      },
      async startWorkflowRun(workflowRunId, localInputId, admittedPreference) {
        const started = await host!.start({
          sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: engine.agentId },
          modelId: engine.model, instructions: 'Repair the build', permissionMode: 'read_only',
          retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
          connectedServices: daemonPublication?.singleAccount ? claudeSingleAccountBindings : claudeModelPoolBindings,
          workflowRunId, localInputId, admittedAccountId: OWNER,
        }, { parentUsageLimitRecoveryPreference: admittedPreference });
        return ExecutionRunStartResponseSchema.parse(started).runId;
      },
      restoreWorkflowRunWait: input => host!.restoreWorkflowRunWait({ ...input, accountId: OWNER }),
      async restart() { await shutDown(); boot(); },
      async restartAfterHostLoss(whileSessionClosed, nextAccountId = runtimeAccountId) {
        const lostHost = host;
        registration?.dispose();
        await daemon.dispose();
        runtimeAccountId = nextAccountId;
        daemon = await bootDaemon();
        if (whileSessionClosed) await whileSessionClosed();
        boot();
        if (sessionId) await host!.restoreRetainedRunWaits(createAttachedExecutionRunWaitRecovery(sessionId), () => false);
        else await daemon.restoreRetainedRunWaits(host!, () => false);
        return lostHost;
      },
      async restartComputer(atBoot, reopenSession = false) {
        registration?.dispose();
        registration = undefined;
        bindings.clear();
        if (host) endedHosts.push(host);
        host = null;
        rpc = new RpcHandlerManager({ scopePrefix: sessionId ?? MACHINE, encryptionMode: 'plain' });
        await daemon.dispose();
        sessionInitiallyOpen = false;
        const readIdentity = processIdentity.readProcessIdentityByPid;
        const previous = await readIdentity(process.pid);
        if (previous?.processStartTimeMs === undefined) throw new Error('No observed start time for the dead processes');
        const generation = { ...previous, processStartTimeMs: previous.processStartTimeMs + 120_000 };
        const identity = vi.spyOn(processIdentity, 'readProcessIdentityByPid').mockImplementation(pid =>
          pid === process.pid ? Promise.resolve(generation) : readIdentity(pid));
        restoreProcessIdentity = () => identity.mockRestore();
        await atBoot();
        daemon = await bootDaemon();
        if (sessionId) {
          if (reopenSession) await openColdSession(sessionId);
          daemon.scheduleAttachedRunWaits(await readAttachedRunWaitIds());
        } else {
          boot();
          await daemon.restoreRetainedRunWaits(host!, () => false);
        }
      },
      async closeSession() { await host!.dispose('session_closed', true); },
      async replaceDaemon() { await daemon.dispose(); daemon = await bootDaemon(); },
      async loseDaemon() { await daemon.dispose(); },
      async startDaemon() { daemon = await bootDaemon(); },
    });
  } finally {
    await shutDown();
    await daemon.dispose();
    await Promise.all(endedHosts.map(ended => ended.dispose()));
    restoreProcessIdentity?.();
  }
}
type Ask = (method: string, input: Record<string, unknown>) => Promise<unknown>;
type ClaudeReviewAuth = typeof claudeSingleAccountBindings | typeof claudeModelPoolBindings;
type Computer = Readonly<{
  as(accountId: string): Ask;
  readEncryptedAs(accountId: string): Ask;
  startAsGuest: Ask;
  startReview(connectedServices?: ClaudeReviewAuth): Promise<string>;
  startOwnRun(): Promise<string>;
  startHelper(): Promise<string>;
  startWorkflowRun(workflowRunId: string, localInputId: string,
    admittedPreference: ExecutionRunStartCaller['parentUsageLimitRecoveryPreference']): Promise<string>;
  restoreWorkflowRunWait: RestoreWorkflowRunWait;
  restart(): Promise<void>;
  closeSession(): Promise<void>;
  restartAfterHostLoss(whileSessionClosed?: () => Promise<void>, nextAccountId?: string): Promise<ExecutionRunHostBridge | null>;
  restartComputer(atBoot: () => void | Promise<void>, reopenSession?: boolean): Promise<void>;
  queueRunMessage(runId: string, localId: string, text: string): void;
  replaceDaemon(): Promise<void>;
  loseDaemon(): Promise<void>;
  startDaemon(): Promise<void>;
  logins: readonly (string | undefined)[];
  daemon: Awaited<ReturnType<typeof startClaudeModelPoolDaemon>>;
}>;

async function startRun(ask: Ask, engine: SimulatedEngine, connectedServices?: typeof claudeModelPoolBindings | typeof claudeSingleAccountBindings | typeof codexSingleAccountBindings, runClass: 'bounded' | 'long_lived' = 'bounded', sessionId: string | null = null, ioMode: 'request_response' | 'streaming' = 'request_response', launchProfileId?: string) {
  const started = await ask('execution.run.start', { sessionId, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: engine.agentId },
    modelId: engine.model, instructions: 'Repair the build', permissionMode: 'read_only', retentionPolicy: 'resumable', runClass,
    ioMode, ...(launchProfileId ? { launchProfileId } : {}), ...(sessionId ? { notifyParentOnCompletion: false } : {}), ...(connectedServices ? { connectedServices } : {}) });
  const parsed = ExecutionRunStartResponseSchema.safeParse(started);
  if (!parsed.success) throw new Error(`The Run did not start: ${JSON.stringify(started)}`);
  return parsed.data.runId;
}
const readRun = async (ask: Ask, runId: string) => {
  const read = await ask('execution.run.get', { runId, includeStructured: true });
  const parsed = ExecutionRunGetResponseSchema.safeParse(read);
  if (!parsed.success) throw new Error(`The Run cannot be read: ${JSON.stringify(read)}`);
  return parsed.data;
};

/** Waits until Claude was asked this many times; a Run that ended instead shows why. */
const prompted = (ask: Ask, engine: SimulatedEngine, runId: string, times: number) => vi.waitFor(async () =>
  expect({ prompts: engine.vendor.prompts.length, error: (await readRun(ask, runId)).run.error }).toEqual({ prompts: times, error: undefined }), { timeout: 10_000 });

const turnResult = (run: Awaited<ReturnType<typeof readRun>>['run']) => run.inputTurns?.last?.result;

function expectReadOnlyOpening(text: string, instructions: string) {
  expect(text.startsWith('This Run is read-only.')).toBe(true);
  expect(text.endsWith(`\n\n${instructions}`)).toBe(true);
  expect(text.match(/This Run is read-only\./gu)).toHaveLength(1);
}

/** Starts a Run on the person's pool and lets the first login reach its limit; resolves once the work goes on. */
async function startAndHitLimit(computer: Computer, engine: SimulatedEngine, accountId: string, ask = computer.as(accountId), runClass?: 'bounded' | 'long_lived') {
  const { vendor } = engine;
  const runId = await startRun(ask, engine, claudeModelPoolBindings, runClass);
  await prompted(ask, engine, runId, 1);
  await vendor.say('Half the build is repaired');
  await vendor.replay!(recording.cases['the five-hour limit is used up'].frames);
  await prompted(ask, engine, runId, 2);
  // The other login takes up the same conversation; the task itself is not given twice.
  const [first, second] = vendor.prompts;
  expect(first!.resumed).toBeNull();
  if (runClass === 'long_lived') {
    expect(first!.text).toBe('Repair the build');
  } else {
    expectReadOnlyOpening(first!.text, 'Repair the build');
  }
  expect(second!.resumed).toBe(first!.conversation);
  expect(second!.text).not.toContain('Repair the build');
  expect(second!.text).not.toContain('This Run is read-only.');
  expect(computer.daemon.readChanges(accountId)).toEqual(['backup']);
  expect(computer.logins).toEqual(['primary', 'backup'].map(login => computer.daemon.loginDirectory(accountId, login as 'primary' | 'backup')));
  expect((await readRun(ask, runId)).run.status).toBe('running');
  return { ask, runId };
}

/** As the App sends into a Run that is working. */
const sendWhileBusy = (ask: Ask, runId: string, delivery: 'steer_if_supported' | 'prompt' | 'interrupt') =>
  ask('execution.run.send', { runId, message: 'Also run the tests', delivery });

function replayPlainRateLimit(engine: SimulatedEngine) {
  const [, assistant, result] = recording.cases['the five-hour limit is used up'].frames;
  return engine.vendor.replay!([
    {
      ...assistant, api_error: undefined, api_error_params: undefined,
      message: { ...assistant?.message, content: [{ type: 'text', text: 'Too many requests' }] },
    },
    { ...result, api_error: undefined, result: 'Too many requests' },
  ]);
}

it.each([['Session', openSession], ['Run', openRun]] as const)('shows a plain 429 as too many requests in a %s', (_surface, open) =>
  withClaudeEngine(async engine => {
    const conversation = await open(engine, 'Repair the build');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      await replayPlainRateLimit(engine);
      expect(await conversation.outcome()).toMatchObject({ status: 'failed', reason: expect.stringMatching(/too many requests/i) });
    } finally { await conversation.dispose(); }
  }));

it('schedules a plain 429 retry for the same login without consuming the backup login', () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const ask = computer.as(OWNER);
    const runId = await startRun(ask, engine, claudeModelPoolBindings);
    await prompted(ask, engine, runId, 1);
    await replayPlainRateLimit(engine);
    await vi.waitFor(() => expect(computer.daemon.readRetry(OWNER, runId)).toMatchObject({ profileId: 'primary' }),
      { timeout: 5_000 });
    expect(computer.daemon.readChanges(OWNER)).toEqual([]);
  })), 60_000);

/** The work stands still until the same login may be asked again. */
async function startAndWaitForRetry(computer: Computer, engine: SimulatedEngine, runClass: 'bounded' | 'long_lived', sessionId: string | null = null) {
  const ask = computer.as(OWNER);
  const runId = await startRun(ask, engine, claudeModelPoolBindings, runClass, sessionId);
  await prompted(ask, engine, runId, 1);
  await replayPlainRateLimit(engine);
  await vi.waitFor(async () => {
    const { run } = await readRun(ask, runId);
    expect({ attempts: computer.daemon.recoveryRequestsAtMs.length, error: run.error, retry: computer.daemon.readRetry(OWNER, runId) })
      .toMatchObject({ attempts: 1, error: undefined, retry: { profileId: 'primary' } });
  }, { timeout: 5_000 });
  return { ask, runId };
}

it.each(['bounded', 'long_lived'] as const)('shows why and when a %s Run will retry', runClass =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const { ask, runId } = await startAndWaitForRetry(computer, engine, runClass);
    const retry = computer.daemon.readRetry(OWNER, runId)!;
    await vi.waitFor(async () => expect((await readRun(ask, runId)).run).toMatchObject({
      status: 'running',
      usageLimitRecovery: {
        status: 'waiting', reason: 'rate_limit', nextCheckAtMs: retry.nextRetryAtMs,
      },
    }));
    const readListedRun = async () => DaemonExecutionRunListResponseSchema.parse({
      runs: await listExecutionRunEntries({ requesterAccountId: OWNER }),
    }).runs.find(run => run.runId === runId);
    await vi.waitFor(async () => expect(await readListedRun()).toMatchObject({ status: 'running',
      usageLimitRecovery: { status: 'waiting', reason: 'rate_limit', nextCheckAtMs: retry.nextRetryAtMs },
    }));
    expect(await listExecutionRunEntries({ requesterAccountId: GUEST })).toEqual([]);
    expect(await ask('execution.run.stop', { runId })).toMatchObject({ ok: true });
    expect((await readRun(ask, runId)).run.usageLimitRecovery).toBeUndefined();
    await vi.waitFor(async () => {
      const listed = await readListedRun();
      expect(listed?.status).toBe('cancelled');
      expect(listed).not.toHaveProperty('usageLimitRecovery');
    });
  })), 60_000);

/** Lets Claude finish; the Run then has this one answer, wherever the person looks. */
async function finishWith(ask: Ask, engine: SimulatedEngine, runId: string, answer: string) {
  await engine.vendor.say(answer);
  await engine.vendor.finishTurn();
  expect(await ask('execution.run.wait', { runId })).toMatchObject({ ok: true, status: 'succeeded' });
  const { run, latestToolResult } = await readRun(ask, runId);
  expect(String(latestToolResult).split(answer)).toHaveLength(2);
  expect(turnResult(run)).toEqual({ kind: 'text', value: latestToolResult });
}

async function refuseClaudeBeforeIdentity(engine: SimulatedEngine, resetsAt = Math.ceil(Date.now() / 1_000) + 3) {
  const [window, refusal] = recording.cases['the five-hour limit is used up'].frames;
  const rateLimitInfo = { ...window?.rate_limit_info, resetsAt };
  await engine.vendor.replay!([{ ...refusal,
    api_error_params: { ...refusal?.api_error_params, rate_limit_info: rateLimitInfo } }]);
  return resetsAt * 1_000;
}

it.each([
  { scope: 'Session', sessionId: RUNNER_SESSION, kind: 'single account' },
  { scope: 'Session', sessionId: RUNNER_SESSION, kind: 'pool' },
  { scope: 'detached', sessionId: null, kind: 'single account' },
  { scope: 'detached', sessionId: null, kind: 'pool' },
])('replays a refused first Claude $scope Review input without transcript proof on a $kind', ({ sessionId, kind }) =>
  withClaudeEngine(engine => {
    const singleAccount = kind === 'single account';
    return withComputer(engine, async computer => {
      const ask = computer.as(OWNER);
      engine.vendor.withholdNextPromptIdentity();
      const runId = await computer.startReview(singleAccount ? claudeSingleAccountBindings : claudeModelPoolBindings);
      await prompted(ask, engine, runId, 1);
      const resetAtMs = await refuseClaudeBeforeIdentity(engine);
      if (singleAccount) {
        await vi.waitFor(async () => {
          const { run } = await readRun(ask, runId);
          expect(run).toMatchObject({ status: 'running', usageLimitRecovery: { status: 'waiting' } });
          expect(run.usageLimitRecovery?.nextCheckAtMs).toBeGreaterThanOrEqual(resetAtMs);
        });
      }
      await prompted(ask, engine, runId, 2);
      expect(computer.daemon.recoveryRequestsAtMs).toHaveLength(1);
      const [first, second] = engine.vendor.prompts;
      expect(second?.resumed).toBeNull();
      expect(second?.text === first?.text).toBe(true);
      expect(second!.conversation).not.toBe(first!.conversation);
      expect(computer.logins.map(login => login && basename(login))).toEqual(['primary', singleAccount ? 'primary' : 'backup']);
      const summary = 'The recovered Review found no issues';
      await engine.vendor.say(JSON.stringify({ summary, findings: [] }));
      await engine.vendor.finishTurn();
      expect(await ask('execution.run.wait', { runId })).toMatchObject({ ok: true, status: 'succeeded' });
      expect((await readRun(ask, runId)).structuredMeta).toMatchObject({
        kind: 'review_findings.v2', payload: { summary, findings: [] },
      });
      expect(engine.vendor.prompts).toHaveLength(2);
    }, undefined, sessionId, false, undefined, 'plain', undefined, { singleAccount });
  }), 60_000);

it.each([
  { scope: 'Session', sessionId: RUNNER_SESSION, kind: 'single account' },
  { scope: 'Session', sessionId: RUNNER_SESSION, kind: 'pool' },
  { scope: 'detached', sessionId: null, kind: 'single account' },
  { scope: 'detached', sessionId: null, kind: 'pool' },
])('waits again if Claude refuses the first $scope Review input while reopening on a $kind', ({ sessionId, kind }) =>
  withClaudeEngine(engine => {
    const singleAccount = kind === 'single account';
    let backupAvailableAtMs = Infinity;
    return withComputer(engine, async computer => {
      const ask = computer.as(OWNER);
      engine.vendor.withholdNextPromptIdentity();
      const runId = await computer.startReview(singleAccount ? claudeSingleAccountBindings : claudeModelPoolBindings);
      await prompted(ask, engine, runId, 1);
      const waitForReset = (resetAtMs: number, requests: number) => vi.waitFor(async () => {
        const { run } = await readRun(ask, runId);
        expect({ status: run.status, error: run.error, recoveryRequests: computer.daemon.recoveryRequestsAtMs.length })
          .toEqual({ status: 'running', error: undefined, recoveryRequests: requests });
        expect(run.usageLimitRecovery?.status).toBe('waiting');
        // A pool may check other members before the login's reset.
        if (singleAccount) expect(run.usageLimitRecovery?.nextCheckAtMs).toBeGreaterThanOrEqual(resetAtMs);
      }, { timeout: 1_500 });

      await engine.vendor.acknowledgeLatestPrompt();
      const firstReset = Math.ceil(Date.now() / 1_000) + 3;
      backupAvailableAtMs = firstReset * 1_000;
      await refuseClaudeBeforeIdentity(engine, firstReset);
      await waitForReset(firstReset * 1_000, 1);

      engine.vendor.withholdNextPromptIdentity();
      await prompted(ask, engine, runId, 2);
      const secondReset = Math.max(firstReset, Math.ceil(Date.now() / 1_000)) + 3;
      backupAvailableAtMs = secondReset * 1_000;
      // Claude starts the command and receives the refusal in the same stdout burst.
      await Promise.all([
        engine.vendor.acknowledgeLatestPrompt(),
        refuseClaudeBeforeIdentity(engine, secondReset),
      ]);
      await waitForReset(secondReset * 1_000, 2);
      expect(engine.vendor.prompts).toHaveLength(2);

      await prompted(ask, engine, runId, 3);
      if (singleAccount) expect(Date.now()).toBeGreaterThanOrEqual(secondReset * 1_000);
      await engine.vendor.acknowledgeLatestPrompt();
      expect(engine.vendor.prompts.map(({ text, resumed }) => ({ text, resumed }))).toEqual(
        Array.from({ length: 3 }, () => ({ text: engine.vendor.prompts[0]!.text, resumed: null })));
      expect(computer.logins.map(login => login && basename(login))).toEqual(
        ['primary', singleAccount ? 'primary' : 'backup', singleAccount ? 'primary' : 'backup']);
      const summary = 'The Review answered after two waits';
      await engine.vendor.say(JSON.stringify({ summary, findings: [] }));
      await engine.vendor.finishTurn();
      expect(await ask('execution.run.wait', { runId })).toMatchObject({ ok: true, status: 'succeeded' });
      expect((await readRun(ask, runId)).structuredMeta).toMatchObject({
        kind: 'review_findings.v2', payload: { summary, findings: [] },
      });
      expect(engine.vendor.prompts).toHaveLength(3);
    }, undefined, sessionId, false, undefined, 'plain',
    singleAccount ? undefined : { backupAvailableAtMs: () => backupAvailableAtMs }, { singleAccount });
  }, false, {}, false), 60_000);

it.each([
  { scope: 'Session', sessionId: RUNNER_SESSION },
  { scope: 'detached', sessionId: null },
])('stops a $scope Claude Review while its first input is reopening', ({ sessionId }) =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const ask = computer.as(OWNER);
    engine.vendor.withholdNextPromptIdentity();
    const runId = await computer.startReview(claudeSingleAccountBindings);
    await prompted(ask, engine, runId, 1);
    await engine.vendor.acknowledgeLatestPrompt();
    const resetAtMs = await refuseClaudeBeforeIdentity(engine);
    await vi.waitFor(async () => expect((await readRun(ask, runId)).run.usageLimitRecovery)
      .toMatchObject({ status: 'waiting', nextCheckAtMs: expect.any(Number) }), { timeout: 1_500 });

    await prompted(ask, engine, runId, 2);
    expect(Date.now()).toBeGreaterThanOrEqual(resetAtMs);
    expect(await ask('execution.run.stop', { runId })).toMatchObject({ ok: true });
    await engine.vendor.acknowledgeLatestPrompt();
    expect(await ask('execution.run.wait', { runId })).toMatchObject({ ok: true, status: 'cancelled' });
    expect(engine.vendor.prompts).toHaveLength(2);
    expect(engine.vendor.prompts[1]).toMatchObject({ text: engine.vendor.prompts[0]!.text, resumed: null });
    expect(computer.daemon.recoveryRequestsAtMs).toHaveLength(1);
  }, undefined, sessionId, false, undefined, 'plain', undefined, { singleAccount: true }), false, {}, false), 60_000);

it.each(['output', 'tool use'] as const)('ends a detached Claude Review refused without identity after %s', work =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const ask = computer.as(OWNER);
    engine.vendor.withholdNextPromptIdentity();
    const runId = await computer.startReview(claudeModelPoolBindings);
    await prompted(ask, engine, runId, 1);
    if (work === 'output') {
      await engine.vendor.say('I started reviewing the changes');
    } else {
      await engine.vendor.replay!([{
        type: 'assistant', uuid: '$id', session_id: '$conversation', parent_tool_use_id: null,
        message: { id: '$id', role: 'assistant', type: 'message',
          content: [{ type: 'tool_use', id: 'toolu_review', name: 'Read', input: { file_path: 'README.md' } }] },
      }]);
    }
    await refuseClaudeBeforeIdentity(engine);
    expect(await ask('execution.run.wait', { runId })).toMatchObject({ ok: true, status: 'failed' });
    expect((await readRun(ask, runId)).run.error).toMatchObject({ runtimeIssueV1: { code: 'usage_limit' } });
    expect(computer.daemon.recoveryRequestsAtMs).toHaveLength(0);
    expect(engine.vendor.prompts).toHaveLength(1);
  })), 60_000);

async function waitForHostedRunRetry(computer: Computer, engine: SimulatedEngine) {
  const { ask, runId } = await startAndWaitForRetry(computer, engine, 'bounded', RUNNER_SESSION);
  const nextRetryAtMs = computer.daemon.readRetry(OWNER, runId)?.nextRetryAtMs;
  if (nextRetryAtMs == null) throw new Error('The Run has no quota retry scheduled');
  await vi.waitFor(async () => expect((await readRun(ask, runId)).run).toMatchObject({
    status: 'running',
    usageLimitRecovery: { status: 'waiting', nextCheckAtMs: nextRetryAtMs },
  }));
  return { ask, runId, nextRetryAtMs };
}

it.each(['single account', 'pool'] as const)('recovers a Run on a %s when its provider limit arrives during daemon downtime', kind =>
  withClaudeEngine(async engine => {
    const observed = await processIdentity.readProcessIdentityByPid(process.pid);
    if (observed?.processStartTimeMs === undefined) throw new Error('Cannot observe the surviving Session process');
    const command = 'node /fixture/.runner-snapshots/run-limit/index.mjs';
    const runner = { pid: process.pid, processStartTimeMs: observed.processStartTimeMs,
      processCommandHash: hashProcessCommand(command), snapshotIdentity: 'snapshot:run-limit' };
    const authority = { ...await createAgentRuntimeDaemonServiceAuthorityFixture({ happyHomeDir: home, runner }),
      sessionId: RUNNER_SESSION };
    expect(configuration.publicReleaseRing).toBe(authority.publicReleaseRing);
    // The test process stands in for the independently surviving Session host.
    const identity = vi.spyOn(processIdentity, 'readProcessIdentityByPid').mockResolvedValue({ ...observed, command });
    vi.stubEnv(HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY, authority.path);
    const singleAccount = kind === 'single account';
    try {
      await withComputer(engine, async computer => {
        const ask = computer.as(OWNER);
        const runId = await startRun(ask, engine, singleAccount ? claudeSingleAccountBindings : claudeModelPoolBindings,
          'bounded', RUNNER_SESSION);
        await prompted(ask, engine, runId, 1);
        const disconnected = Promise.withResolvers<void>();
        const errors = channel('undici:request:error');
        const onError = (event: unknown) => {
          const failure = event as { request?: { path?: string } };
          if (failure.request?.path === CONNECTED_SERVICE_RUN_RECOVER_RUNTIME_FAILURE_PATH) disconnected.resolve();
        };
        errors.subscribe(onError);
        try {
          await computer.loseDaemon();
          await engine.vendor.replay!(recording.cases['the five-hour limit is used up'].frames);
          await disconnected.promise;
        } finally { errors.unsubscribe(onError); }
        await computer.startDaemon();
        if (singleAccount) {
          await vi.waitFor(async () => expect((await readRun(ask, runId)).run).toMatchObject({
            status: 'running', usageLimitRecovery: { status: 'waiting' },
          }));
          expect(computer.daemon.readRetry(OWNER, runId)).toMatchObject({ profileId: 'primary', groupId: null });
          expect(computer.logins).toHaveLength(1);
          await ask('execution.run.stop', { runId });
        } else {
          await prompted(ask, engine, runId, 2);
          expect(computer.daemon.readChanges(OWNER)).toEqual(['backup']);
          expect(engine.vendor.prompts[1]?.resumed).toBe(engine.vendor.prompts[0]?.conversation);
          await engine.vendor.say('The build is repaired');
          await engine.vendor.finishTurn();
          expect(await ask('execution.run.wait', { runId })).toMatchObject({ ok: true, status: 'succeeded' });
          expect((await readRun(ask, runId)).latestToolResult).toBe('The build is repaired');
          expect(engine.vendor.prompts).toHaveLength(2);
        }
        expect(computer.daemon.recoveryRequestsAtMs).toHaveLength(1);
      }, undefined, RUNNER_SESSION, false, undefined, 'e2ee', undefined, {
        singleAccount, beforeReady: async httpPort => { await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort }); },
      });
    } finally { identity.mockRestore(); }
  }), 60_000);

it('continues a waiting Run after its daemon is replaced', () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const { ask, runId, nextRetryAtMs } = await waitForHostedRunRetry(computer, engine);
    await computer.replaceDaemon();
    await prompted(ask, engine, runId, 2);
    expect(computer.daemon.recoveryRequestsAtMs).toEqual([expect.any(Number)]);
    expect(computer.daemon.recoveryRequestsAtMs[0]).toBeGreaterThanOrEqual(nextRetryAtMs);
    expect(engine.vendor.prompts[1]).toMatchObject({ resumed: engine.vendor.prompts[0]!.conversation });
    expect(computer.logins[1]).toBe(computer.logins[0]);
    await engine.vendor.say('The build is repaired');
    await engine.vendor.finishTurn();
    expect(await ask('execution.run.wait', { runId })).toMatchObject({ ok: true, status: 'succeeded' });
    expect((await readRun(ask, runId)).latestToolResult).toBe('The build is repaired');
    expect(engine.vendor.prompts).toHaveLength(2);
  }, undefined, RUNNER_SESSION)), 60_000);

it('settles a released retry when the replacement Run host is lost', () =>
  withClaudeEngine(engine => {
    const releaseSpawn = Promise.withResolvers<void>();
    const exec = engine.services.exec as ExecService;
    let spawns = 0;
    const spawn: ExecService['clients']['spawn'] = async (...input) => {
      if (++spawns === 2) await releaseSpawn.promise;
      return await exec.clients.spawn(...input);
    };
    const pausedEngine = { ...engine, services: { ...engine.services, exec: { ...exec, clients: { ...exec.clients, spawn } } } };
    return withComputer(pausedEngine, async computer => {
      try {
        const { runId } = await waitForHostedRunRetry(computer, engine);
        await vi.waitFor(() => expect(spawns).toBe(2), { timeout: 10_000 });
        expect(computer.daemon.readRetry(OWNER, runId)).toMatchObject({ status: 'awaiting_outcome' });
        expect((await readRetainedExecutionRunRecord(runId))?.state).toMatchObject({
          status: 'running', usageLimitRecovery: { status: 'waiting' },
        });
        await reconcileRetainedExecutionRunRecords({ nowMs: Date.now(), isPidAlive: () => false });
        const record = await readRetainedExecutionRunRecord(runId);
        expect(record?.state).toMatchObject({
          status: 'failed', error: { code: 'execution_run_host_lost' },
        });
        expect(record?.state).not.toHaveProperty('usageLimitRecovery');
        expect(engine.vendor.prompts).toHaveLength(1);
      } finally {
        releaseSpawn.resolve();
      }
    }, undefined, RUNNER_SESSION);
  }), 60_000);

async function waitForSingleAccountReset(engine: SimulatedEngine, runId: string) {
  const resetAtMs = (Math.ceil(Date.now() / 1_000) + 60) * 1_000;
  const [window, assistant, result] = recording.cases['the five-hour limit is used up'].frames;
  const rateLimitInfo = { ...window?.rate_limit_info, resetsAt: resetAtMs / 1_000 };
  await engine.vendor.replay!([
    { ...window, rate_limit_info: rateLimitInfo },
    { ...assistant, api_error_params: { ...assistant?.api_error_params, rate_limit_info: rateLimitInfo } },
    { ...result, api_error_params: { ...result?.api_error_params, rate_limit_info: rateLimitInfo } },
  ]);
  const wait = { status: 'waiting', reason: 'usage_limit', nextCheckAtMs: expect.any(Number) };
  await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(runId))?.state).toMatchObject({
    status: 'running', usageLimitRecovery: wait,
  }), { timeout: 10_000 });
  return { wait, reset: (await readRetainedExecutionRunRecord(runId))!.state.usageLimitRecovery!.nextCheckAtMs! };
}

it.each(['restart', 'second restart', 'reset already passed', 'Stop'] as const)(
  'restores a detached single-account Run after %s', scenario => {
  let nowMs = Date.now();
  return withClaudeEngine(engine => withComputer(engine, async computer => {
    const ask = computer.as(OWNER);
    const runId = await startRun(ask, engine, claudeSingleAccountBindings, 'bounded');
    await prompted(ask, engine, runId, 1);
    const { wait, reset } = await waitForSingleAccountReset(engine, runId);
    if (scenario === 'reset already passed') nowMs = reset;
    const lostHost = await computer.restartAfterHostLoss();
    let secondLostHost: ExecutionRunHostBridge | null = null;
    try {
      if (scenario !== 'reset already passed') {
        expect((await readRetainedExecutionRunRecord(runId))?.state).toMatchObject({ status: 'running', usageLimitRecovery: wait });
        expect(engine.vendor.prompts).toHaveLength(1);
        if (scenario === 'Stop') {
          expect(await computer.as(OWNER)('execution.run.stop', { runId })).toMatchObject({ ok: true });
          expect((await readRetainedExecutionRunRecord(runId))?.state).toMatchObject({ status: 'cancelled' });
          expect((await readRetainedExecutionRunRecord(runId))?.state).not.toHaveProperty('interruptedInput');
        }
        if (scenario === 'Stop' || scenario === 'second restart') secondLostHost = await computer.restartAfterHostLoss();
        nowMs = reset;
        await computer.daemon.wakeRunWait(runId);
      }
      if (scenario === 'Stop') {
        expect(await computer.as(OWNER)('execution.run.wait', { runId })).toMatchObject({ ok: true, status: 'cancelled' });
        expect(engine.vendor.prompts).toHaveLength(1);
        return;
      }
      await prompted(computer.as(OWNER), engine, runId, 2);
      await engine.vendor.say('The saved Run answered');
      await engine.vendor.finishTurn();
      expect(await computer.as(OWNER)('execution.run.wait', { runId })).toMatchObject({ ok: true, status: 'succeeded' });
      expect((await readRun(computer.as(OWNER), runId)).latestToolResult).toBe('The saved Run answered');
      expect(engine.vendor.prompts).toHaveLength(2);
    } finally { await secondLostHost?.dispose(); await lostHost?.dispose(); }
  }, undefined, null, false, undefined, 'plain', undefined, { singleAccount: true, durableWaitClock: () => nowMs }));
}, 60_000);

it('refuses to dispatch the saved Run under a different installed Account', () => {
  let nowMs = Date.now();
  return withClaudeEngine(engine => withComputer(engine, async computer => {
    const ask = computer.as(OWNER);
    const runId = await computer.startOwnRun();
    await prompted(ask, engine, runId, 1);
    const { reset } = await waitForSingleAccountReset(engine, runId);
    const waiting = await readRetainedExecutionRunRecord(runId);
    expect(waiting?.requesterWorkAttributionV1).toBeUndefined();
    expect(waiting?.state.admittedAccountId).toBe(OWNER);
    const lostHost = await computer.restartAfterHostLoss(undefined, GUEST);
    try {
      nowMs = reset;
      await computer.daemon.wakeRunWait(runId);
      await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(runId))?.state).toMatchObject({
        status: 'failed', error: { code: 'provider_authorization_changed', message: 'requester_not_current' },
      }), { timeout: 5_000 });
      expect((await readRetainedExecutionRunRecord(runId))?.state.interruptedInput).toBeUndefined();
      expect(engine.vendor.prompts).toHaveLength(1);
      expect(computer.logins).toEqual([computer.daemon.loginDirectory(OWNER, 'primary')]);
    } finally { await lostHost?.dispose(); }
  }, undefined, null, false, undefined, 'plain', undefined, { singleAccount: true, durableWaitClock: () => nowMs }));
}, 60_000);

it('uses the helper Preset at a provider limit when the lead chose Ask', () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const runId = await computer.startHelper();
    await prompted(computer.as(OWNER), engine, runId, 1);
    await waitForSingleAccountReset(engine, runId);
    expect(computer.logins).toEqual([computer.daemon.loginDirectory(OWNER, 'primary')]);
  }, undefined, RUNNER_SESSION, false, undefined, 'plain', undefined, {
    sessionOwnerAccountId: OWNER, readSessionMetadata: createTestMetadata, readLeadLimitChoice: () => 'ask',
  })), 60_000);

it('keeps the Bot choice in a separate Run after the Bot setting changes', () => {
  let metadata = writeSessionBotSettingsV1({ ...createTestMetadata(), work: { bot: { kind: 'bot' } } },
    { settings: { usageLimitRecoveryPreference: 'wait' } });
  return withClaudeEngine(engine => withComputer(engine, async computer => {
    const ask = computer.as(OWNER);
    const runId = await startRun(ask, engine, claudeModelPoolBindings, 'bounded', RUNNER_SESSION);
    await prompted(ask, engine, runId, 1);
    metadata = writeSessionBotSettingsV1(metadata, { settings: { usageLimitRecoveryPreference: 'ask' } });
    await waitForSingleAccountReset(engine, runId);
    expect(computer.logins).toEqual([computer.daemon.loginDirectory(OWNER, 'primary')]);
  }, undefined, RUNNER_SESSION, false, undefined, 'plain', undefined, {
    sessionOwnerAccountId: OWNER, readSessionMetadata: () => metadata,
  }));
}, 60_000);

it.each(['reset', 'move while running', 'move after restart'] as const)('continues a detached Claude pool Run after %s', event => {
  let nowMs = Date.now();
  let backupAvailableAtMs = Infinity;
  return withClaudeEngine(engine => withComputer(engine, async computer => {
    const runId = await startRun(computer.as(OWNER), engine, claudeModelPoolBindings);
    await prompted(computer.as(OWNER), engine, runId, 1);
    const { reset } = await waitForSingleAccountReset(engine, runId);
    const lostHost = event === 'move while running' ? null : await computer.restartAfterHostLoss();
    try {
      if (event === 'reset') {
        backupAvailableAtMs = nowMs = reset;
        await computer.daemon.wakeRunWait(runId);
      } else {
        expect(nowMs).toBeLessThan(reset);
        expect(computer.daemon.readChanges(OWNER)).toEqual([]);
        backupAvailableAtMs = nowMs;
        await computer.daemon.switchHomePool(OWNER);
      }
      await prompted(computer.as(OWNER), engine, runId, 2);
      await engine.vendor.say('The available login answered');
      await engine.vendor.finishTurn();
      expect(await computer.as(OWNER)('execution.run.wait', { runId })).toMatchObject({ ok: true, status: 'succeeded' });
      expect(computer.logins.map(login => login && basename(login))).toEqual(['primary', 'backup']);
    } finally { await lostHost?.dispose(); }
  }, undefined, null, false, undefined, 'plain', { backupAvailableAtMs: () => backupAvailableAtMs }, { durableWaitClock: () => nowMs }));
}, 60_000);

it('restores a detached bounded Review after restart', () => {
  let nowMs = Date.now();
  return withClaudeEngine(engine => withComputer(engine, async computer => {
    const runId = await computer.startReview();
    await prompted(computer.as(OWNER), engine, runId, 1);
    const { reset } = await waitForSingleAccountReset(engine, runId);
    const lostHost = await computer.restartAfterHostLoss();
    try {
      nowMs = reset;
      await computer.daemon.wakeRunWait(runId);
      await prompted(computer.as(OWNER), engine, runId, 2);
      await engine.vendor.say(JSON.stringify({ summary: 'The recovered Review found no issues', findings: [] }));
      await engine.vendor.finishTurn();
      expect(await computer.as(OWNER)('execution.run.wait', { runId })).toMatchObject({ ok: true, status: 'succeeded' });
      expect((await readRun(computer.as(OWNER), runId)).structuredMeta).toMatchObject({
        kind: 'review_findings.v2', payload: { summary: 'The recovered Review found no issues', findings: [] },
      });
    } finally { await lostHost?.dispose(); }
  }, undefined, null, false, undefined, 'plain', undefined, { singleAccount: true, durableWaitClock: () => nowMs }));
}, 60_000);

it('restores a detached Codex Run after restart', () => {
  let nowMs = Date.now();
  return withConnectedCodexEngine(engine => withComputer(engine, async computer => {
    const runId = await startRun(computer.as(OWNER), engine, codexSingleAccountBindings);
    await prompted(computer.as(OWNER), engine, runId, 1);
    const resetsAt = Math.ceil(nowMs / 1_000) + 60;
    // Codex emits the account window before its failed turn.
    await engine.vendor.replay!([{
      method: 'account/rateLimits/updated',
      params: { rateLimits: { limitId: 'codex', primary: { usedPercent: 100, windowDurationMins: 300, resetsAt },
        secondary: { usedPercent: 40, windowDurationMins: 10_080, resetsAt: resetsAt + 86_400 } } },
    }, ...codexRecording.cases['the usage limit is reached'].frames.filter(frame => frame.method === 'turn/completed')]);
    await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(runId))?.state).toMatchObject({
      status: 'running', usageLimitRecovery: { status: 'waiting', nextCheckAtMs: expect.any(Number) },
    }), { timeout: 10_000 });
    const retained = (await readRetainedExecutionRunRecord(runId))!.state;
    const lostHost = await computer.restartAfterHostLoss();
    try {
      nowMs = retained.usageLimitRecovery!.nextCheckAtMs!;
      await computer.daemon.wakeRunWait(runId);
      await prompted(computer.as(OWNER), engine, runId, 2);
      await engine.vendor.say('The saved Codex Run answered');
      await engine.vendor.finishTurn();
      expect(await computer.as(OWNER)('execution.run.wait', { runId })).toMatchObject({ ok: true, status: 'succeeded' });
      expect((await readRun(computer.as(OWNER), runId)).latestToolResult).toBe('The saved Codex Run answered');
      expect(engine.vendor.prompts).toHaveLength(2);
    } finally { await lostHost?.dispose(); }
  }, undefined, null, false, undefined, 'plain', undefined, {
    singleAccount: true, singleAccountService: CODEX_SERVICE, durableWaitClock: () => nowMs,
  }));
}, 60_000);

it.each(['long_lived', 'bounded'] as const)('wakes a closed Session to continue its waiting %s Run after a computer restart', runClass => {
  let clockOffsetMs = 0;
  return withClaudeEngine(engine => withComputer(engine, async computer => {
    const ask = computer.as(OWNER);
    const runId = await startRun(ask, engine, claudeSingleAccountBindings, runClass, RUNNER_SESSION,
      runClass === 'long_lived' ? 'streaming' : 'request_response');
    await prompted(ask, engine, runId, 1);
    if (runClass === 'long_lived') {
      await engine.vendor.say('The build passed');
      await engine.vendor.finishTurn();
      await vi.waitFor(async () => expect((await readRun(ask, runId)).run.inputTurns?.last?.state).toBe('completed'));
      computer.queueRunMessage(runId, 'refused-input', 'Now run the tests');
      await prompted(ask, engine, runId, 2);
    }
    const before = engine.vendor.prompts.length;
    const { reset } = await waitForSingleAccountReset(engine, runId);
    const next = 'Summarize the result';
    await computer.restartComputer(() => {
      clockOffsetMs = reset - Date.now();
      if (runClass === 'long_lived') computer.queueRunMessage(runId, 'next-input', next);
    });
    await vi.waitFor(async () => {
      const record = await readRetainedExecutionRunRecord(runId);
      expect({ prompts: engine.vendor.prompts.length, error: record?.state.error?.code })
        .toEqual({ prompts: before + 1, error: undefined });
    }, { timeout: 10_000 });
    const continuation = engine.vendor.prompts.at(-1)!;
    if (runClass === 'long_lived') expect(continuation.resumed).toBe(engine.vendor.prompts[0]!.conversation);
    await engine.vendor.say('The tests passed');
    expect(engine.vendor.prompts).toHaveLength(before + 1);
    expect(engine.vendor.prompts.some(prompt => prompt.text.includes(next))).toBe(false);
    await engine.vendor.finishTurn();
    if (runClass === 'long_lived') {
      await prompted(ask, engine, runId, before + 2);
      expect(engine.vendor.prompts.at(-1)?.text).toContain(next);
      expect(engine.vendor.prompts.filter(prompt => prompt.text.includes(next))).toHaveLength(1);
      await engine.vendor.say('The build and tests passed');
      await engine.vendor.finishTurn();
      await vi.waitFor(async () => expect(turnResult((await readRun(ask, runId)).run))
        .toEqual({ kind: 'text', value: 'The build and tests passed' }), { timeout: 5_000 });
      expect(engine.vendor.prompts).toHaveLength(before + 2);
      expect(await ask('execution.run.stop', { runId })).toMatchObject({ ok: true });
      expect((await readRun(ask, runId)).run.status).toBe('cancelled');
    } else {
      expect(await ask('execution.run.wait', { runId })).toMatchObject({ ok: true, status: 'succeeded' });
    }
  }, undefined, RUNNER_SESSION, false, undefined, 'plain', undefined, { singleAccount: true, durableWaitClock: () => Date.now() + clockOffsetMs }));
}, 60_000);

it('reopens a closed Session when Home moves the pool of its retained attached Run', () => {
  let backupAvailableAtMs = Infinity;
  return withClaudeEngine(engine => withComputer(engine, async computer => {
    const ask = computer.as(OWNER);
    const runId = await startRun(ask, engine, claudeModelPoolBindings, 'long_lived', RUNNER_SESSION, 'streaming');
    await prompted(ask, engine, runId, 1);
    await engine.vendor.say('The build passed');
    await engine.vendor.finishTurn();
    await vi.waitFor(async () => expect((await readRun(ask, runId)).run.inputTurns?.last?.state).toBe('completed'));
    computer.queueRunMessage(runId, 'refused-input', 'Now run the tests');
    await prompted(ask, engine, runId, 2);
    const { reset } = await waitForSingleAccountReset(engine, runId);
    const next = 'Summarize the result';
    await computer.restartComputer(() => computer.queueRunMessage(runId, 'next-input', next));
    expect(engine.vendor.prompts).toHaveLength(2);
    expect(Date.now()).toBeLessThan(reset);
    backupAvailableAtMs = Date.now();
    await computer.daemon.switchHomePool(OWNER, async candidate => (await readAttachedRunWaitIds()).has(candidate));
    await prompted(ask, engine, runId, 3);
    expect(basename(computer.logins.at(-1) ?? '')).toBe('backup');
    expect(engine.vendor.prompts.at(-1)?.resumed).toBe(engine.vendor.prompts[0]?.conversation);
    expect(engine.vendor.prompts.some(prompt => prompt.text.includes(next))).toBe(false);
    await engine.vendor.say('The reopened Session used the new login');
    await engine.vendor.finishTurn();
    await prompted(ask, engine, runId, 4);
    expect(engine.vendor.prompts.at(-1)?.text).toContain(next);
    expect(basename(computer.logins.at(-1) ?? '')).toBe('backup');
    await engine.vendor.say('The build and tests passed');
    await engine.vendor.finishTurn();
    await vi.waitFor(async () => expect(turnResult((await readRun(ask, runId)).run))
      .toEqual({ kind: 'text', value: 'The build and tests passed' }), { timeout: 5_000 });
    expect(engine.vendor.prompts).toHaveLength(4);
    expect(await ask('execution.run.stop', { runId })).toMatchObject({ ok: true });
  }, undefined, RUNNER_SESSION, false, undefined, 'plain',
    { backupAvailableAtMs: () => backupAvailableAtMs }, { durableWaitClock: Date.now }));
}, 60_000);

it('stops a waiting attached Run when a Stop is delivered after the computer returns', () => {
  let clockOffsetMs = 0;
  return withClaudeEngine(engine => withComputer(engine, async computer => {
    const ask = computer.as(OWNER);
    const runId = await startRun(ask, engine, claudeSingleAccountBindings, 'long_lived', RUNNER_SESSION, 'streaming');
    await prompted(ask, engine, runId, 1);
    const { reset } = await waitForSingleAccountReset(engine, runId);
    const stop = () => ask('execution.run.stop', { runId });

    await computer.restartComputer(async () => {
      expect(await stop()).toMatchObject({ errorCode: expect.stringMatching(/not_available|not_found/i) });
    }, true);
    expect(await stop()).toMatchObject({ ok: true });
    clockOffsetMs = reset - Date.now();
    await computer.daemon.wakeRunWait(runId);
    expect((await readRetainedExecutionRunRecord(runId))?.state).toMatchObject({ status: 'cancelled' });
    expect((await readRetainedExecutionRunRecord(runId))?.state.interruptedInput).toBeUndefined();
    expect(engine.vendor.prompts).toHaveLength(1);
  }, undefined, RUNNER_SESSION, false, undefined, 'plain', undefined, { singleAccount: true, durableWaitClock: () => Date.now() + clockOffsetMs }));
}, 60_000);

it.each(['Run', 'Review'] as const)('restores an attached %s only after reopening its Session', intent => {
  let nowMs = Date.now();
  return withClaudeEngine(engine => withComputer(engine, async computer => {
    const ask = computer.as(OWNER);
    const runId = intent === 'Review' ? await computer.startReview()
      : await startRun(ask, engine, claudeSingleAccountBindings, 'bounded', RUNNER_SESSION);
    await prompted(ask, engine, runId, 1);
    const { wait, reset } = await waitForSingleAccountReset(engine, runId);
    const lostHost = await computer.restartAfterHostLoss(async () => {
      nowMs = reset;
      await reconcileRetainedExecutionRunRecords({ nowMs, isPidAlive: () => false });
      expect((await readRetainedExecutionRunRecord(runId))?.state).toMatchObject({
        status: 'running', usageLimitRecovery: wait,
      });
      expect(engine.vendor.prompts).toHaveLength(1);
    });
    try {
      await prompted(computer.as(OWNER), engine, runId, 2);
      const answer = 'The reopened Session received the answer';
      await engine.vendor.say(intent === 'Review' ? JSON.stringify({ summary: answer, findings: [] }) : answer);
      await engine.vendor.finishTurn();
      expect(await computer.as(OWNER)('execution.run.wait', { runId })).toMatchObject({ ok: true, status: 'succeeded' });
      const result = await readRun(computer.as(OWNER), runId);
      if (intent === 'Review') expect(result.structuredMeta).toMatchObject({ kind: 'review_findings.v2', payload: { summary: answer } });
      else expect(result.latestToolResult).toBe(answer);
      expect(engine.vendor.prompts).toHaveLength(2);
    } finally { await lostHost?.dispose(); }
  }, undefined, RUNNER_SESSION, false, undefined, 'plain', undefined, { singleAccount: true, durableWaitClock: () => nowMs }));
}, 60_000);

it.each([
  { scenario: 'Cancel', source: 'workflow' },
  { scenario: 'deadline', source: 'step' },
  { scenario: 'answer', source: 'team' },
  { scenario: 'pool move', source: 'workflow' },
] as const)('settles a Workflow input after limit wait restart and $scenario ($source)', ({ scenario, source }) => {
  let nowMs = Date.now();
  let backupAvailableAtMs = Infinity;
  return withClaudeEngine(engine => withComputer(engine, async computer => {
    const workflowRunId = 'repair-workflow';
    const localInputId = 'repair-step-input';
    const executionTarget = { kind: 'detached_run' } as const;
    const accepted = await materializeWorkflowAcceptedSnapshotV1({
      definition: WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        settings: { usageLimitRecoveryPreference: source === 'workflow' ? 'wait' : 'ask' },
      }, blocks: [{ kind: 'step', id: 'repair', document: { text: 'Repair', references: [], attachments: [] },
        execution: { executionTarget, ...(source === 'workflow' ? {} : {
          settings: { usageLimitRecoveryPreference: source === 'step' ? 'wait' : 'switch_then_wait' },
        }) } }] }),
      admission: { kind: 'user' },
      context: { source: { kind: 'inline' }, inputs: {}, machineId: MACHINE, executionTarget,
        workspaceTarget: { project: { machineId: MACHINE, directory: engine.cwd, checkoutRootPath: engine.cwd } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
      effects: { resolveTargetAvailability: async () => true, readScheduledRoleManagedDefaults: async () => ({
        memberDefaults: { settings: { usageLimitRecoveryPreference: 'ask' } },
        ...(source === 'team' ? { teamName: 'Engineering', teamDefaults: {
          team: { fixedSettings: { usageLimitRecoveryPreference: 'wait' } }, groups: {},
        } } : {}),
      }) },
    });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const selection = accepted.snapshot.materializedLeaves[0]?.selection;
    expect(selection?.startSettingsApplied?.usageLimitRecoveryPreference).toMatchObject({ value: 'wait', source });
    if (!selection) throw new Error('Workflow did not admit its step');
    const runId = await computer.startWorkflowRun(workflowRunId, localInputId, readWorkflowStepUsageLimitRecoveryPreference(selection));
    await prompted(computer.as(OWNER), engine, runId, 1);
    expect((await readRetainedExecutionRunRecord(runId))?.state.launch?.usageLimitRecoveryPreference).toBe('wait');
    const { reset } = await waitForSingleAccountReset(engine, runId);
    await computer.restartComputer(() => {});
    const ask = computer.as(OWNER);
    const observation = await observeWorkflowDetachedRunRecovery({
      machineId: MACHINE,
      actionExecutor: { execute: async () => { throw new Error('Recovery uses the admitted Run owner'); } },
      nativeActionRuns: {
        get: id => ask('execution.run.get', { runId: id }),
        stop: id => ask('execution.run.stop', { runId: id }),
      },
      restoreWorkflowRunWait: computer.restoreWorkflowRunWait,
      now: () => nowMs,
    }, {
      execution: { kind: 'detached_run', runId, localInputId },
      workflowRunId, terminalParent: false, cancellationRequested: scenario === 'Cancel',
      ...(scenario === 'deadline' ? { observationDeadline: { kind: 'at', expiresAt: new Date(nowMs).toISOString() } } : {}),
    });
    if (scenario === 'Cancel' || scenario === 'deadline') {
      expect(observation).toMatchObject(scenario === 'Cancel'
        ? { kind: 'cancelled' } : { kind: 'failed', code: 'workflow_step_timeout' });
      nowMs = reset;
      await computer.daemon.wakeRunWait(runId);
      expect((await readRetainedExecutionRunRecord(runId))?.state).toMatchObject({ status: 'cancelled' });
      expect(engine.vendor.prompts).toHaveLength(1);
      return;
    }
    expect(observation).toMatchObject({ kind: 'unresolved', waitForCompletion: expect.any(Function) });
    if (observation.kind !== 'unresolved' || !observation.waitForCompletion) throw new Error('The step lost its waiting input');
    const completion = observation.waitForCompletion();
    if (scenario === 'pool move') {
      expect(nowMs).toBeLessThan(reset);
      expect(computer.daemon.readChanges(OWNER)).toEqual([]);
      backupAvailableAtMs = nowMs;
      await computer.daemon.switchHomePool(OWNER);
    } else {
      nowMs = reset;
      await computer.daemon.wakeRunWait(runId);
    }
    await prompted(ask, engine, runId, 2);
    await engine.vendor.say('The original step was answered');
    await engine.vendor.finishTurn();
    await expect(completion).resolves.toMatchObject({ kind: 'completed', result: 'The original step was answered' });
    expect(engine.vendor.prompts).toHaveLength(2);
    if (scenario === 'pool move') expect(computer.logins.map(login => login && basename(login))).toEqual(['primary', 'backup']);
  }, undefined, null, false, undefined, 'plain',
    scenario === 'pool move' ? { backupAvailableAtMs: () => backupAvailableAtMs } : undefined,
    { singleAccount: scenario !== 'pool move', durableWaitClock: () => nowMs }));
}, 60_000);

it('ends a detached Run that was working when its host restarted', () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const ask = computer.as(OWNER);
    const runId = await startRun(ask, engine, claudeSingleAccountBindings, 'long_lived');
    await prompted(ask, engine, runId, 1);
    const lostHost = await computer.restartAfterHostLoss();
    try {
      expect((await readRun(computer.as(OWNER), runId)).run).toMatchObject({
        status: 'failed', error: { code: 'execution_run_host_lost' },
      });
      expect(engine.vendor.prompts).toHaveLength(1);
    } finally { await lostHost?.dispose(); }
  }, undefined, null, false, undefined, 'plain', undefined, { singleAccount: true, durableWaitClock: Date.now })), 60_000);

it('stops a waiting Run during daemon replacement', () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const { ask, runId, nextRetryAtMs } = await waitForHostedRunRetry(computer, engine);
    await computer.replaceDaemon();
    const remaining = nextRetryAtMs - Date.now();
    expect(remaining).toBeGreaterThan(0);
    await delay(remaining / 2);
    expect((await readRun(ask, runId)).run).toMatchObject({ status: 'running' });
    expect(await ask('execution.run.stop', { runId })).toMatchObject({ ok: true });
    expect(await ask('execution.run.wait', { runId })).toMatchObject({ ok: true, status: 'cancelled' });
    await delay(Math.max(0, nextRetryAtMs - Date.now()) + 50);
    expect(computer.daemon.recoveryRequestsAtMs).toEqual([]);
    expect(engine.vendor.prompts).toHaveLength(1);
  }, undefined, RUNNER_SESSION)), 60_000);

it('ends rather than retrying when the daemon refuses a waiting Run', () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const { ask, runId, nextRetryAtMs } = await waitForHostedRunRetry(computer, engine);
    computer.daemon.finishRecoveryWaits();
    expect(await ask('execution.run.wait', { runId })).toMatchObject({ ok: true, status: 'failed' });
    expect((await readRun(ask, runId)).run.error).toMatchObject({ code: 'claude.provider.rate_limit' });
    await delay(Math.max(0, nextRetryAtMs - Date.now()) + 50);
    expect(computer.daemon.recoveryRequestsAtMs).toEqual([expect.any(Number)]);
    expect(engine.vendor.prompts).toHaveLength(1);
  }, undefined, RUNNER_SESSION)), 60_000);

it.each(['bounded', 'long_lived'] as const)('retries an overloaded model on the computer sign-in for a %s Run', runClass =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const ask = computer.as(OWNER);
    const runId = await startRun(ask, engine, undefined, runClass);
    await prompted(ask, engine, runId, 1);
    const [, assistant, result] = recording.cases['the five-hour limit is used up'].frames;
    const message = 'Claude API overloaded_error: server is overloaded';
    const rejectedAt = Date.now();
    await engine.vendor.replay!([
      { ...assistant, api_error: undefined, api_error_params: undefined, api_error_status: 529,
        message: { ...assistant?.message, content: [{ type: 'text', text: message }] } },
      { ...result, api_error: undefined, api_error_status: 529, result: message },
    ]);
    await vi.waitFor(async () => {
      const { run } = await readRun(ask, runId);
      expect(run).toMatchObject({ status: 'running', usageLimitRecovery: { status: 'waiting', reason: 'capacity' } });
      expect(run.usageLimitRecovery!.nextCheckAtMs).toBeGreaterThanOrEqual(rejectedAt + 1_000);
      expect(run.usageLimitRecovery!.nextCheckAtMs).toBeLessThanOrEqual(Date.now() + 1_000);
    });
    await prompted(ask, engine, runId, 2);
    const [opening, retry] = engine.vendor.prompts;
    expect(retry!.resumed).toBe(opening!.conversation);
    if (runClass === 'bounded') expectReadOnlyOpening(opening!.text, 'Repair the build');
    expect(retry!.text).not.toContain('This Run is read-only.');
    expect(computer.logins[1]).toBe(computer.logins[0]);
    if (runClass === 'bounded') return await finishWith(ask, engine, runId, 'The build is repaired');
    await engine.vendor.say('The build is repaired');
    await engine.vendor.finishTurn();
    await vi.waitFor(async () => expect((await readRun(ask, runId)).run).toMatchObject({
      status: 'running', turnInFlight: false,
      inputTurns: { last: { state: 'completed', result: { kind: 'text', value: 'The build is repaired' } } },
    }), { timeout: 5_000 });
  })), 60_000);

it('changes to the other login at a limit, gives its one result to the person who started it and can be reopened', () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const { vendor } = engine;
    const { ask, runId } = await startAndHitLimit(computer, engine, OWNER);
    await finishWith(ask, engine, runId, 'The build is repaired');
    const finished = await readRun(ask, runId);
    // Nobody else can read it, and it is still there after the computer restarted.
    expect(await computer.as(GUEST)('execution.run.get', { runId })).toMatchObject({ errorCode: 'execution_run_not_found' });
    await computer.restart();
    expect((await readRun(ask, runId)).latestToolResult).toBe(finished.latestToolResult);

    expect(await ask('execution.run.send', { runId, message: 'What did you do?', resume: true, localInputId: 'question' })).toMatchObject({ ok: true });
    await prompted(ask, engine, runId, 3);
    expect(vendor.prompts[2]!.resumed).toBe(vendor.prompts[0]!.conversation);
    expectReadOnlyOpening(vendor.prompts[2]!.text, 'What did you do?');
    // It goes on with the login that still has room.
    expect(computer.logins.at(-1)).toBe(computer.daemon.loginDirectory(OWNER, 'backup'));
    await finishWith(ask, engine, runId, 'I repaired the build');
  })), 60_000);

it.each(['concurrent refusals', 'refusal after a committed switch'] as const)(
  'continues both Runs of a Session on the same backup after %s', timing =>
  withClaudeEngine(first => withClaudeEngine(second => {
    // Each native process reports and resumes its own conversation.
    const vendors = [first, second];
    let next = 0;
    let nextSession = 0;
    const sessions = first.runtime.sessions!;
    const open: typeof sessions.open = async (request, context) => {
      const engine = request.kind === 'resume'
        ? vendors.find(candidate => candidate.vendor.prompts[0]?.conversation === request.providerSessionId)
        : vendors[nextSession++];
      if (!engine?.runtime.sessions) throw new Error('Expected each Claude process to publish its own startup hook');
      return await engine.runtime.sessions.open(request, context);
    };
    const exec = first.services.exec as ExecService;
    const spawn: ExecService['clients']['spawn'] = async (request, options) => {
      const args = request.launch.args ?? [];
      const resumeId = args[args.indexOf('--resume') + 1];
      const engine = args.includes('--resume')
        ? vendors.find(candidate => candidate.vendor.prompts[0]?.conversation === resumeId)
        : vendors[next++];
      if (!engine) throw new Error('Expected a separate Claude process for each Run');
      return await (engine.services.exec as ExecService).clients.spawn(request, options);
    };
    const engine = {
      ...first,
      runtime: { ...first.runtime, sessions: { ...sessions, open } },
      services: { ...first.services, exec: { ...exec, clients: { ...exec.clients, spawn } } },
    };
    return withComputer(engine, async computer => {
      const ask = computer.as(OWNER);
      const start = async (engine: typeof first, instructions: string) => {
        const { runId } = ExecutionRunStartResponseSchema.parse(await ask('execution.run.start', {
          sessionId: RUNNER_SESSION, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: engine.agentId },
          modelId: engine.model, instructions, permissionMode: 'read_only', retentionPolicy: 'resumable',
          runClass: 'bounded', ioMode: 'request_response', notifyParentOnCompletion: false,
          connectedServices: claudeModelPoolBindings,
        }));
        await prompted(ask, engine, runId, 1);
        expectReadOnlyOpening(engine.vendor.prompts[0]!.text, instructions);
        await engine.vendor.say('The requested work started');
        return { engine, runId, instructions };
      };
      const a = await start(first, 'Repair the build');
      const b = await start(second, 'Check the artifacts');
      expect(first.vendor.prompts[0]!.conversation).not.toBe(second.vendor.prompts[0]!.conversation);
      expect(computer.logins.map(login => login && basename(login))).toEqual(['primary', 'primary']);

      const [window, assistant, result] = recording.cases['the five-hour limit is used up'].frames;
      const rateLimitInfo = { ...window?.rate_limit_info, resetsAt: Math.ceil(Date.now() / 1_000) + 60 };
      const refuse = ({ engine }: typeof a) => engine.vendor.replay!([
        { ...window, rate_limit_info: rateLimitInfo },
        { ...assistant, api_error_params: { ...assistant?.api_error_params, rate_limit_info: rateLimitInfo } },
        { ...result, api_error_params: { ...result?.api_error_params, rate_limit_info: rateLimitInfo } },
      ]);
      if (timing === 'concurrent refusals') {
        await Promise.all([refuse(a), refuse(b)]);
      } else {
        await refuse(a);
        await prompted(ask, first, a.runId, 2);
        expect(computer.daemon.readChanges(OWNER)).toEqual(['backup']);
        expect((await readRun(ask, b.runId)).run).toMatchObject({ status: 'running', turnInFlight: true });
        await refuse(b);
      }

      for (const { engine, runId, instructions } of [a, b]) {
        await prompted(ask, engine, runId, 2);
        const [original, continuation] = engine.vendor.prompts;
        expect(continuation).toMatchObject({ resumed: original!.conversation, conversation: original!.conversation });
        expect(continuation!.text).not.toContain(instructions);
        const answer = `${instructions} completed`;
        await engine.vendor.say(answer);
        await engine.vendor.finishTurn();
        expect(await ask('execution.run.wait', { runId })).toMatchObject({ ok: true, status: 'succeeded' });
        const { latestToolResult } = await readRun(ask, runId);
        expect(String(latestToolResult).split(answer)).toHaveLength(2);
        expect(latestToolResult).not.toContain(instructions === a.instructions ? b.instructions : a.instructions);
        expect(engine.vendor.prompts).toHaveLength(2);
      }
      expect(computer.daemon.readChanges(OWNER)).toEqual(['backup']);
      expect(computer.daemon.recoveryRequestsAtMs).toHaveLength(2);
      expect(computer.logins.map(login => login && basename(login))).toEqual(['primary', 'primary', 'backup', 'backup']);
    }, undefined, RUNNER_SESSION);
  }, false, { workspaceDirectory: first.cwd })), 60_000);

it('ends with the native reopen refusal when the backup cannot find the Claude thread', () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const ask = computer.as(OWNER);
    const runId = await startRun(ask, engine, claudeModelPoolBindings);
    await prompted(ask, engine, runId, 1);
    await engine.vendor.replay!(recording.cases['the five-hour limit is used up'].frames);
    expect(await ask('execution.run.wait', { runId })).toMatchObject({ ok: true, status: 'failed' });
    expect((await readRun(ask, runId)).run.error).toMatchObject({
      runtimeIssueV1: { code: 'AGENT_RESUME_PROVIDER_STATE_MISSING' },
    });
    expect(computer.daemon.readChanges(OWNER)).toEqual(['backup']);
    expect(computer.logins.map(login => login && basename(login))).toEqual(['primary', 'backup']);
    expect(engine.vendor.prompts).toHaveLength(1);
  }), false, { requireNativeResumeFile: true }), 60_000);

it.each(['Stop', 'Session closure'] as const)('ends an attached Run on %s while Claude is reopening its thread', action => {
  const opening = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  return withClaudeEngine(engine => withComputer(engine, async computer => {
    const ask = computer.as(OWNER);
    const runId = await startRun(ask, engine, claudeModelPoolBindings, 'long_lived', RUNNER_SESSION);
    try {
      await prompted(ask, engine, runId, 1);
      await engine.vendor.replay!(recording.cases['the five-hour limit is used up'].frames);
      await Promise.race([
        opening.promise,
        ask('execution.run.wait', { runId }).then(result => { throw new Error(`The Run ended before reopening: ${JSON.stringify(result)}`); }),
      ]);
      expect(computer.daemon.readChanges(OWNER)).toEqual(['backup']);
      expect(engine.vendor.prompts).toHaveLength(1);
      if (action === 'Stop') {
        expect(await ask('execution.run.stop', { runId })).toMatchObject({ ok: true });
        expect(await ask('execution.run.wait', { runId })).toMatchObject({ ok: true, status: 'cancelled' });
      } else {
        await computer.closeSession();
      }
    } finally {
      release.resolve();
    }
    const { run } = await readRun(ask, runId);
    expect(run.status).toBe('cancelled');
    expect(engine.vendor.prompts).toHaveLength(1);
  }, undefined, RUNNER_SESSION, false, undefined, 'plain', undefined, { sessionOwnerAccountId: OWNER }), false, { beforeResumeInitialize: async () => {
    opening.resolve();
    await release.promise;
  } });
}, 60_000);

it('continues an ephemeral Claude Run in its own thread on the next pool account', () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const ask = computer.as(OWNER);
    const { runId } = ExecutionRunStartResponseSchema.parse(await ask('execution.run.start', {
      sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: engine.agentId },
      modelId: engine.model, instructions: 'Repair the build', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
      runClass: 'bounded', ioMode: 'request_response', connectedServices: claudeModelPoolBindings,
    }));
    await prompted(ask, engine, runId, 1);
    await engine.vendor.say('Half the build is repaired');
    await engine.vendor.replay!(recording.cases['the five-hour limit is used up'].frames);
    await vi.waitFor(async () => {
      const { run } = await readRun(ask, runId);
      expect({ status: run.status, logins: computer.daemon.readChanges(OWNER), prompts: engine.vendor.prompts.length })
        .toEqual({ status: 'running', logins: ['backup'], prompts: 2 });
    });
    const [original, continuation] = engine.vendor.prompts;
    expect(continuation).toMatchObject({ resumed: original!.conversation, conversation: original!.conversation });
    expect(continuation!.text).not.toContain('Repair the build');
    await engine.vendor.say('The build is repaired');
    await engine.vendor.finishTurn();
    expect(await ask('execution.run.wait', { runId })).toMatchObject({ ok: true, status: 'succeeded' });
    expect(engine.vendor.prompts).toHaveLength(2);
  })), 60_000);

it.each([
  { name: 'continuation disabled', settings: { resumePromptMode: 'off' as const }, commits: ['backup'] },
  { name: 'manual selection', settings: { manualSelection: true }, commits: [] },
])('keeps the original Claude refusal with $name', ({ settings, commits }) =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const ask = computer.as(OWNER);
    const runId = await startRun(ask, engine, claudeModelPoolBindings);
    await prompted(ask, engine, runId, 1);
    await engine.vendor.say('Half the build is repaired');
    await engine.vendor.replay!(recording.cases['the five-hour limit is used up'].frames);
    await vi.waitFor(async () => {
      const { run } = await readRun(ask, runId);
      expect({ status: run.status, prompts: engine.vendor.prompts.length }).toEqual({ status: 'failed', prompts: 1 });
    });
    expect((await readRun(ask, runId)).run.error).toMatchObject({ runtimeIssueV1: { code: 'usage_limit' } });
    expect(computer.daemon.readChanges(OWNER)).toEqual(commits);
  }, undefined, null, false, undefined, 'plain', undefined, settings)), 60_000);

it('continues a later turn on the third pool member after the backup reaches its limit', () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const ask = computer.as(OWNER);
    const runId = await startRun(ask, engine, claudeModelPoolBindings, 'long_lived', null, 'streaming');
    const [window, assistant, result] = recording.cases['the five-hour limit is used up'].frames;
    const rateLimitInfo = { ...window?.rate_limit_info, resetsAt: Math.ceil(Date.now() / 1_000) + 60 };
    const refuse = () => engine.vendor.replay!([
      { ...window, rate_limit_info: rateLimitInfo },
      { ...assistant, api_error_params: { ...assistant?.api_error_params, rate_limit_info: rateLimitInfo } },
      { ...result, api_error_params: { ...result?.api_error_params, rate_limit_info: rateLimitInfo } },
    ]);
    await prompted(ask, engine, runId, 1);
    await engine.vendor.say('The requested work started');
    await refuse();
    await prompted(ask, engine, runId, 2);
    expect(computer.daemon.readChanges(OWNER)).toEqual(['backup']);
    await engine.vendor.say('The build is ready');
    await engine.vendor.finishTurn();
    await vi.waitFor(async () => expect((await readRun(ask, runId)).run).toMatchObject({
      status: 'running', turnInFlight: false,
      inputTurns: { last: { state: 'completed', result: { kind: 'text', value: expect.stringContaining('The build is ready') } } },
    }));
    expect(await ask('execution.run.send', { runId, message: 'Run the tests', delivery: 'prompt', localInputId: 'second-login' }))
      .toMatchObject({ ok: true });
    await prompted(ask, engine, runId, 3);
    await engine.vendor.say('The tests are running');
    await refuse();
    await vi.waitFor(() => expect({ requests: computer.daemon.recoveryRequestsAtMs.length, switched: computer.daemon.readChanges(OWNER) })
      .toEqual({ requests: 2, switched: ['backup', 'reserve'] }));
    await prompted(ask, engine, runId, 4);
    const [opening, , second, continuation] = engine.vendor.prompts;
    expect(second).toMatchObject({ text: 'Run the tests', conversation: opening!.conversation });
    expect(continuation).toMatchObject({ resumed: opening!.conversation, conversation: opening!.conversation });
    expect(continuation!.text).not.toContain('Run the tests');
    expect(computer.daemon.readChanges(OWNER)).toEqual(['backup', 'reserve']);
    expect(computer.logins.map(login => login && basename(login))).toEqual(['primary', 'backup', 'reserve']);
    await engine.vendor.say('The tests passed');
    await engine.vendor.finishTurn();
    await vi.waitFor(async () => expect(turnResult((await readRun(ask, runId)).run))
      .toEqual({ kind: 'text', value: expect.stringContaining('The tests passed') }));
  }, undefined, null, true, undefined, 'plain', undefined, { reserveProfile: 'reserve' })), 60_000);

it('continues a streaming Run on the next setup-token account after a timed limit', () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const { vendor } = engine;
    const ask = computer.as(OWNER);
    const runId = await startRun(ask, engine, claudeModelPoolBindings, 'long_lived', null, 'streaming');
    const finishTurn = async (answer: string) => {
      await vendor.say(answer);
      await vendor.finishTurn();
      await vi.waitFor(async () => expect((await readRun(ask, runId)).run).toMatchObject({
        status: 'running', turnInFlight: false,
        inputTurns: { last: { state: 'completed', result: { kind: 'text', value: answer } } },
      }), { timeout: 5_000 });
    };
    await prompted(ask, engine, runId, 1);
    await finishTurn('I can work on the build');
    expect(await ask('execution.run.send', { runId, message: 'Now run the tests', delivery: 'prompt', localInputId: 'limit' })).toMatchObject({ ok: true });
    await prompted(ask, engine, runId, 2);
    const [window, assistant, result] = recording.cases['the five-hour limit is used up'].frames;
    await vendor.replay!([window, { ...assistant, api_error_params: undefined }, { ...result, api_error_params: undefined }]);
    await vi.waitFor(() => expect({ attempted: computer.daemon.recoveryRequestsAtMs.length, switched: computer.daemon.readChanges(OWNER) })
      .toEqual({ attempted: 1, switched: ['backup'] }), { timeout: 5_000 });
    await prompted(ask, engine, runId, 3);
    expect(vendor.prompts[2]).toMatchObject({ resumed: vendor.prompts[0]!.conversation });
    expect(computer.logins.at(-1)).toBe(computer.daemon.loginDirectory(OWNER, 'backup'));
    await finishTurn('The tests pass');
    expect(await ask('execution.run.send', { runId, message: 'Summarize the result', delivery: 'prompt', localInputId: 'next' })).toMatchObject({ ok: true });
    await prompted(ask, engine, runId, 4);
    expect(vendor.prompts[3]).toMatchObject({ text: 'Summarize the result', conversation: vendor.prompts[0]!.conversation });
    expect(computer.logins.at(-1)).toBe(computer.daemon.loginDirectory(OWNER, 'backup'));
    await finishTurn('The build and tests pass');
  }, undefined, null, true)), 60_000);

it('keeps the interrupted and queued turns in order when the second login stays limited after reset', () =>
  withClaudeEngine(engine => {
    let availableAtMs = 0;
    return withComputer(engine, async computer => {
      const { vendor } = engine;
      const ask = computer.as(OWNER);
      const runId = await startRun(ask, engine, claudeModelPoolBindings, 'long_lived', null, 'streaming');
      const send = (message: string, localInputId?: string) => ask('execution.run.send', { runId, message, delivery: 'prompt', ...(localInputId ? { localInputId } : {}) });
      const waitForAnswer = (value: string) => vi.waitFor(async () => expect(turnResult((await readRun(ask, runId)).run))
        .toEqual({ kind: 'text', value }));
      const finish = async (value: string) => {
        await vendor.say(value);
        await vendor.finishTurn();
        await waitForAnswer(value);
      };

      await prompted(ask, engine, runId, 1);
      const [window, assistant, result] = recording.cases['the five-hour limit is used up'].frames;
      await vendor.replay!([window, { ...assistant, api_error_params: undefined }, { ...result, api_error_params: undefined }]);
      await prompted(ask, engine, runId, 2);
      const backup = computer.daemon.loginDirectory(OWNER, 'backup');
      expect(computer.logins.at(-1)).toBe(backup);
      await finish('The build is ready');

      expect(await send('Run the tests', 'second')).toMatchObject({ ok: true });
      await prompted(ask, engine, runId, 3);
      expect(vendor.prompts[2]).toMatchObject({ text: 'Run the tests' });
      const resetAtMs = (Math.ceil(Date.now() / 1_000) + 2) * 1_000;
      availableAtMs = resetAtMs + 3_000;
      const rateLimitInfo = { ...window?.rate_limit_info, resetsAt: resetAtMs / 1_000 };
      const refuse = () => vendor.replay!([
        { ...window, rate_limit_info: rateLimitInfo },
        { ...assistant, api_error_params: { ...assistant?.api_error_params, rate_limit_info: rateLimitInfo } },
        { ...result, api_error_params: { ...assistant?.api_error_params, rate_limit_info: rateLimitInfo } },
      ]);
      await refuse();
      await vi.waitFor(async () => expect((await readRun(ask, runId)).run.usageLimitRecovery)
        .toMatchObject({ status: 'waiting', nextCheckAtMs: resetAtMs }));
      const queued = new Map([
        ['Check the artifacts', { ack: send('Check the artifacts'), answer: 'The artifacts are valid' }],
        ['Summarize the result', { ack: send('Summarize the result'), answer: 'The build, tests and artifacts are ready' }],
      ]);

      await prompted(ask, engine, runId, 4);
      expect(computer.daemon.exhaustedAdmissionsAtMs).toHaveLength(1);
      expect(computer.daemon.exhaustedAdmissionsAtMs[0]).toBeGreaterThanOrEqual(resetAtMs);
      expect(computer.daemon.exhaustedAdmissionsAtMs[0]).toBeLessThan(availableAtMs);
      expect(computer.logins.at(-1)).toBe(backup);
      await refuse();
      await vi.waitFor(async () => {
        const { run } = await readRun(ask, runId);
        expect(run).toMatchObject({ status: 'running', usageLimitRecovery: { status: 'waiting' } });
        expect(run.usageLimitRecovery?.nextCheckAtMs).toBeGreaterThan(resetAtMs);
      });
      // The simulated vendor keeps refusing the backup until three seconds after reset.
      let attempts = 5;
      for (;;) {
        await prompted(ask, engine, runId, attempts);
        if (Date.now() >= availableAtMs) break;
        await refuse();
        attempts++;
      }
      const conversation = vendor.prompts[0]!.conversation;
      expect(vendor.prompts.slice(3, attempts).every(prompt => prompt.resumed === conversation)).toBe(true);
      expect(computer.logins.at(-1)).toBe(backup);
      await finish('The tests pass');

      // Independent sends can finish admission in either order. Claude answers the prompt it receives.
      for (let index = attempts; queued.size > 0; index++) {
        await prompted(ask, engine, runId, index + 1);
        const prompt = vendor.prompts[index]!;
        expect(prompt.conversation).toBe(conversation);
        const input = queued.get(prompt.text);
        if (!input) throw new Error(`Unexpected prompt after recovery: ${prompt.text}`);
        expect(await input.ack).toMatchObject({ ok: true });
        await finish(input.answer);
        queued.delete(prompt.text);
      }
      expect(vendor.prompts.filter(prompt => prompt.text === 'Run the tests')).toHaveLength(1);
      expect(computer.daemon.readChanges(OWNER)).toEqual(['backup']);
    }, undefined, null, true, undefined, 'plain', { backupAvailableAtMs: () => availableAtMs });
  }), 60_000);

// What Claude received after the login changed decides, for each of the person's choices on its own.
it('adds a message to the running turn after the login changed', () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const { vendor } = engine;
    const { ask, runId } = await startAndHitLimit(computer, engine, OWNER);
    const sent = sendWhileBusy(ask, runId, 'steer_if_supported');
    await vi.waitFor(() => expect(vendor.steers).toEqual(['Also run the tests']), { timeout: 5_000 });
    expect(await sent).toMatchObject({ ok: true });
    await finishWith(ask, engine, runId, 'The build is repaired and the tests pass');
    expect({ turns: vendor.prompts.length, stops: vendor.stops, logins: computer.logins.length }).toEqual({ turns: 2, stops: 0, logins: 2 });
  })), 60_000);

it('keeps a message for the next turn after the login changed when the person chose to wait', () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const { vendor } = engine;
    const { ask, runId } = await startAndHitLimit(computer, engine, OWNER);
    const sent = sendWhileBusy(ask, runId, 'prompt');
    await vendor.say('The build is repaired');
    expect({ turns: vendor.prompts.length, steers: vendor.steers, stops: vendor.stops }).toEqual({ turns: 2, steers: [], stops: 0 });
    await vendor.finishTurn();
    expect(await sent).toMatchObject({ ok: true });
    await prompted(ask, engine, runId, 3);
    expect(vendor.prompts[2]).toMatchObject({ text: 'Also run the tests', conversation: vendor.prompts[0]!.conversation });
    await finishWith(ask, engine, runId, 'The tests pass');
    expect({ steers: vendor.steers, stops: vendor.stops, logins: computer.logins.at(-1) })
      .toEqual({ steers: [], stops: 0, logins: computer.daemon.loginDirectory(OWNER, 'backup') });
  })), 60_000);

it('stops the turn and sends the message after the login changed when the person chose that', () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const { vendor } = engine;
    const { ask, runId } = await startAndHitLimit(computer, engine, OWNER);
    expect(await sendWhileBusy(ask, runId, 'interrupt')).toMatchObject({ ok: true });
    await prompted(ask, engine, runId, 3);
    expect({ steers: vendor.steers, stops: vendor.stops }).toEqual({ steers: [], stops: 1 });
    expect(vendor.prompts[2]).toMatchObject({ text: expect.stringMatching(/Also run the tests$/), conversation: vendor.prompts[0]!.conversation });
    await finishWith(ask, engine, runId, 'The tests pass');
    expect(computer.logins.at(-1)).toBe(computer.daemon.loginDirectory(OWNER, 'backup'));
  })), 60_000);

it.each(['plain', 'e2ee'] as const)("gives a guest's result and transcript to the guest on a %s computer", mode =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const ask = computer.as(GUEST);
    const runId = await startRun(ask, engine);
    await prompted(ask, engine, runId, 1);
    await engine.vendor.replay!([{ type: 'system', subtype: 'informational', level: 'warning',
      session_id: '$conversation', uuid: '$id', content: 'Guest-only hook warning' }]);
    await finishWith(ask, engine, runId, 'The build is repaired');
    const readAs = mode === 'e2ee' ? computer.readEncryptedAs : computer.as;
    expect(await readAs(OWNER)('execution.run.get', { runId, transcript: {} }))
      .toMatchObject({ errorCode: 'execution_run_not_found' });
    expect(await readAs(GUEST)('execution.run.get', { runId })).not.toHaveProperty('transcript');
    const read = await readAs(GUEST)('execution.run.get', { runId, transcript: {} });
    expect(JSON.stringify(ExecutionRunGetResponseSchema.parse(read).transcript)).toContain('Guest-only hook warning');
    await computer.restart();
    expect(await readAs(OWNER)('execution.run.get', { runId, transcript: {} }))
      .toMatchObject({ errorCode: 'execution_run_not_found' });
    const reopened = await readAs(GUEST)('execution.run.get', { runId, transcript: {} });
    expect(JSON.stringify(ExecutionRunGetResponseSchema.parse(reopened).transcript)).toContain('Guest-only hook warning');
  }, undefined, null, false, undefined, mode)), 60_000);

it("refuses a guest's Run on their own logins without a signed requester and never spends the owner's", () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const ask = computer.as(GUEST);
    const runId = await startRun(ask, engine, claudeModelPoolBindings);
    await vi.waitFor(async () => expect((await readRun(ask, runId)).run).toMatchObject({ status: 'failed',
      error: { code: 'connected_service_run_materialization_blocked', inputDispatch: 'not_attempted' } }), { timeout: 5_000 });
    expect({ prompts: engine.vendor.prompts, logins: computer.logins, changes: computer.daemon.readChanges(OWNER) }).toEqual({ prompts: [], logins: [], changes: [] });
  })), 60_000);

it.each([
  { name: "goes on with the guest's own other login when a guest started it", custody: 'current' as const },
  { name: 'holds a signed guest Run on its own pool when its admitted choice is Wait', custody: 'current' as const, holdPool: true },
  { name: 'holds a signed guest Run on a real limit using its own Preset', custody: 'current' as const, holdPool: true, usePreset: true },
  { name: 'holds a signed guest Review at a limit using its Preset', custody: 'current' as const, holdPool: true, usePreset: true, review: true },
  { name: 'refuses a signed guest Run whose custody retires before provider open', custody: 'retired' as const },
  { name: 'retries the signed guest preparation after a temporary custody failure', custody: 'briefly_unavailable' as const },
  { name: 'refuses a waiting guest Run with its typed cause after a computer restart', custody: 'current' as const, coldRestart: true },
])('$name', async ({ custody, coldRestart, holdPool, usePreset, review }) => {
  let clockOffsetMs = 0;
  const homeChannel = await createRequesterCurrentnessSocketHarness();
  const seen: Array<{ origin: string; path: string; requester: boolean }> = [];
  const profileTransfer = { status: 'present', revision: 1, content: { t: 'plain', v: {
    v: 1, phase: 'active', sourceSettingsVersion: 1, migratedLogicalRevision: 1,
    inventory: [{ kind: 'account_row', id: guestWaitPreset.id, revision: 1 }],
  } } };
  const get = vi.spyOn(axios, 'get').mockImplementation(async (url: string, options) => {
    const { origin, pathname: path } = new URL(url);
    const requester = Object.entries(options?.headers ?? {}).some(([key, value]) =>
      key.toLowerCase() === 'authorization' && value === `Bearer ${signIn(GUEST).token}`);
    seen.push({ origin, path, requester });
    expect(origin).toBe(HOME_URL);
    expect(requester).toBe(true);
    if (path === '/v1/account/profile') return { status: 200, data: { id: GUEST } };
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain', settingsVersion: 1 }) };
    if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: holdPool ? {
      usageLimitRecoveryPreference: usePreset ? 'ask' : 'wait', usageLimitRecoverySettingsV1: { mode: 'ask' },
    } : {} }, version: 1 } };
    if (usePreset) {
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/authoring-memory/lastUsedProfile') return { status: 200, data: { status: 'absent' } };
      if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(url, []) };
      if (path === '/v1/account/entity-rows/profiles/reference-guard') return { status: 200, data: { status: 'ready', revision: 1 } };
      if (path === '/v1/account/entity-rows/profiles/transfer') return { status: 200, data: profileTransfer };
      if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      if (path === '/v1/account/entity-rows/profiles') return { status: 200, data: {
        status: 'listed', rows: [{ id: guestWaitPreset.id, revision: 1, content: { t: 'plain', v: ProfileRecordV1Schema.parse({
          v: 1, id: guestWaitPreset.id, enabled: true, promptStack: [], secretBindings: {},
          definition: { kind: 'inline', profile: guestWaitPreset },
        }) } }], nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 1, transferControl: profileTransfer,
      } };
    }
    if (path === '/v1/account/entity-rows/mcp') return { status: 200, data: {
      status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, servers: [], bindings: [] } },
    } };
    if (path === '/v1/account/entity-rows/prompt-library') return { status: 200, data: { status: 'listed', rows: [] } };
    if (path === '/v2/changes') return { status: 200, data: { changes: [], nextCursor: 0 } };
    throw new Error(`Unexpected guest Home read ${path}`);
  });
  const request = vi.spyOn(axios, 'request').mockImplementation(async config => {
    const { origin, pathname } = new URL(String(config.url));
    expect(origin).toBe(HOME_URL);
    expect(pathname).toBe('/v1/home/governance/get');
    expect(config.method?.toUpperCase()).toBe('POST');
    expect(config.data).toMatchObject({ projection: 'session_defaults' });
    const headers = axios.AxiosHeaders.from(config.headers);
    const requester = headers.get('authorization') === `Bearer ${signIn(GUEST).token}`;
    const signedMachine = typeof headers.get(EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER) === 'string';
    seen.push({ origin, path: pathname, requester });
    expect(requester || signedMachine).toBe(true);
    return { status: 200, data: { homeDefaults: null } };
  });
  const post = vi.spyOn(axios, 'post').mockImplementation(async (url: string) => {
    expect(new URL(url).origin).toBe(HOME_URL);
    expect(new URL(url).pathname).toMatch(/execution-authorization.*verify/);
    return { status: 200, data: { ok: true } };
  });
  try {
    await withClaudeEngine(engine => withComputer(engine, async computer => {
      const ask = computer.startAsGuest;
      let runId: string;
      if (coldRestart) {
        runId = await startRun(ask, engine, claudeSingleAccountBindings);
        await prompted(ask, engine, runId, 1);
        const { reset } = await waitForSingleAccountReset(engine, runId);
        await computer.restartComputer(() => { clockOffsetMs = reset - Date.now(); });
        await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(runId))?.state).toMatchObject({
          status: 'failed', error: { code: 'provider_authorization_changed', message: 'requester_not_current' },
        }), { timeout: 10_000 });
        expect(engine.vendor.prompts).toHaveLength(1);
        expect(computer.logins).toHaveLength(1);
      } else if (holdPool) {
        if (review) {
          const instructions = 'Review the requested behavior';
          const started = await ask('execution.run.start', {
            sessionId: null, intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: engine.agentId },
            modelId: engine.model, instructions, permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', connectedServices: claudeModelPoolBindings,
            launchProfileId: guestWaitPreset.id, codingPromptBehaviorOverrides: { planStepsGuidance: false },
            intentInput: ReviewStartInputSchema.parse({ reviewers: [{ kind: 'engine', engineId: engine.agentId, launchProfileId: guestWaitPreset.id }],
              instructions, scope: 'changes', changeType: 'uncommitted', base: { kind: 'none' } }),
          });
          runId = ExecutionRunStartResponseSchema.parse(started).runId;
        } else {
          runId = await startRun(ask, engine, claudeModelPoolBindings, 'bounded', null, 'request_response',
            usePreset ? guestWaitPreset.id : undefined);
        }
        if (usePreset) await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(runId))?.state.launch)
          .toMatchObject({ usageLimitRecoveryPreference: 'wait' }));
        await prompted(ask, engine, runId, 1);
        await waitForSingleAccountReset(engine, runId);
        expect(computer.daemon.readChanges(GUEST)).toEqual([]);
        expect(computer.logins).toEqual([computer.daemon.loginDirectory(GUEST, 'primary')]);
        expect(engine.vendor.prompts).toHaveLength(1);
      } else if (custody === 'retired') {
        runId = await startRun(ask, engine, claudeModelPoolBindings);
        await vi.waitFor(async () => expect((await readRun(ask, runId)).run).toMatchObject({
          status: 'failed', error: { code: 'connected_service_run_materialization_blocked' },
        }), { timeout: 10_000 });
        expect(engine.vendor.prompts).toEqual([]);
        expect(computer.logins).toEqual([]);
        expect(computer.daemon.readChanges(GUEST)).toEqual([]);
      } else {
        ({ runId } = await startAndHitLimit(computer, engine, GUEST, ask));
        await finishWith(ask, engine, runId, 'The build is repaired');
      }
      expect(computer.daemon.readChanges(OWNER)).toEqual([]);
      expect(await computer.as(OWNER)('execution.run.get', { runId })).toMatchObject({ errorCode: 'execution_run_not_found' });
    }, { custody }, null, false, undefined, 'plain', undefined, coldRestart
      ? { singleAccount: true, durableWaitClock: () => Date.now() + clockOffsetMs, durableWaitAccountId: GUEST }
      : undefined));
  } catch (error) {
    throw new Error(`Guest Run failed after Home reads ${JSON.stringify(seen)}`, { cause: error });
  } finally { get.mockRestore(); request.mockRestore(); post.mockRestore(); await homeChannel.close(); }
}, 60_000);

it('ends for good when the person presses Stop after the login changed', () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const { vendor } = engine;
    const { ask, runId } = await startAndHitLimit(computer, engine, OWNER);
    const waiting = sendWhileBusy(ask, runId, 'steer_if_supported').catch(error => error);

    expect(await ask('execution.run.stop', { runId })).toMatchObject({ ok: true });
    await waiting;
    expect(await ask('execution.run.wait', { runId })).toMatchObject({ ok: true, status: 'cancelled' });
    const stopped = await readRun(ask, runId);
    // Claude still answers after the Stop.
    await vendor.say('The build is repaired').catch(() => undefined);
    await vendor.finishTurn().catch(() => undefined);
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(await readRun(ask, runId)).toEqual(stopped);
    expect(JSON.stringify(stopped)).not.toContain('The build is repaired');
    expect(vendor.prompts).toHaveLength(2);
    expect(computer.logins).toHaveLength(2);
    expect(computer.daemon.readChanges(OWNER)).toEqual(['backup']);
  })), 60_000);

const recoveries = [
  ['while it waits to try again', startAndWaitForRetry],
  ['after the login changed', (computer: Computer, engine: SimulatedEngine, runClass: 'bounded' | 'long_lived') =>
    startAndHitLimit(computer, engine, OWNER, undefined, runClass)],
] as const;
const shapes = [['one task', 'bounded'], ['a kept Run', 'long_lived']] as const;
const cases = recoveries.flatMap(([when, reach]) => shapes.map(([shape, runClass]) => ({ when, reach, shape, runClass })));

it('uses the switched login for the next message after Stop during recovery', () =>
  withClaudeEngine(engine => {
    const swapped = Promise.withResolvers<string>();
    const reply = Promise.withResolvers<void>();
    return withComputer(engine, async computer => {
      const { vendor } = engine;
      const ask = computer.as(OWNER);
      const runId = await startRun(ask, engine, claudeModelPoolBindings, 'long_lived');
      let backupActivationId: string;
      try {
        await prompted(ask, engine, runId, 1);
        const { inputTurns } = (await readRun(ask, runId)).run;
        await vendor.replay!(recording.cases['the five-hour limit is used up'].frames);
        backupActivationId = await swapped.promise;
        expect(computer.daemon.readChanges(OWNER)).toEqual(['backup']);
        expect(await ask('execution.run.cancelTurn.v1', {
          runId, occurrenceId: inputTurns!.occurrenceId, turnId: inputTurns!.current!.turnId,
        })).toMatchObject({ ok: true });
      } finally {
        reply.resolve();
      }
      await vi.waitFor(async () => expect((await readRun(ask, runId)).run).toMatchObject({
        status: 'running', turnInFlight: false, inputTurns: { last: { state: 'cancelled' } },
      }), { timeout: 5_000 });
      expect((await listExecutionRunMarkersForRehydration()).find(marker => marker.runId === runId))
        .toMatchObject({ executionRunConnectedServicesCleanupReceiptV1: { activationId: backupActivationId } });
      expect(await ask('execution.run.send', {
        runId, message: 'Also run the tests', delivery: 'prompt', localInputId: 'next',
      })).toMatchObject({ ok: true });
      await prompted(ask, engine, runId, 2);
      expect(computer.logins).toEqual([
        computer.daemon.loginDirectory(OWNER, 'primary'),
        computer.daemon.loginDirectory(OWNER, 'backup'),
      ]);
      expect(vendor.prompts[1]).toMatchObject({ text: 'Also run the tests', resumed: vendor.prompts[0]!.conversation });
    }, undefined, null, true, async activationId => {
      swapped.resolve(activationId);
      await reply.promise;
    });
  }), 60_000);

it.each(cases)('stops only the current message $when ($shape)', ({ when, reach, runClass }) =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const { vendor } = engine;
    const { ask, runId } = await reach(computer, engine, runClass);
    const asked = vendor.prompts.length;
    const { inputTurns } = (await readRun(ask, runId)).run;
    expect(await ask('execution.run.cancelTurn.v1', { runId, occurrenceId: inputTurns!.occurrenceId, turnId: inputTurns!.current!.turnId }))
      .toMatchObject({ ok: true });
    const unfinishedAnswer = when === 'after the login changed'
      ? { kind: 'text', value: 'Half the build is repaired' }
      : undefined;
    if (runClass === 'bounded') {
      // The task had only this message, so it ends here, and never as done.
      expect(await ask('execution.run.wait', { runId })).toMatchObject({ ok: true, status: expect.not.stringMatching(/succeeded|running/) });
      expect(turnResult((await readRun(ask, runId)).run)).toEqual(unfinishedAnswer);
      expect(vendor.prompts).toHaveLength(asked);
      return;
    }
    await vi.waitFor(async () => expect((await readRun(ask, runId)).run).toMatchObject({ status: 'running', turnInFlight: false,
      inputTurns: { last: { state: 'cancelled' } } }), { timeout: 5_000 });
    expect(turnResult((await readRun(ask, runId)).run)).toEqual(unfinishedAnswer);
    expect(await ask('execution.run.send', { runId, message: 'Also run the tests', delivery: 'prompt', localInputId: 'next' })).toMatchObject({ ok: true });
    await prompted(ask, engine, runId, asked + 1);
    expect(vendor.prompts.at(-1)).toMatchObject({ text: 'Also run the tests', conversation: vendor.prompts[0]!.conversation });
    await vendor.say('The tests pass');
    await vendor.finishTurn();
    await vi.waitFor(async () => expect((await readRun(ask, runId)).run).toMatchObject({ status: 'running', turnInFlight: false,
      inputTurns: { last: { state: 'completed', result: { kind: 'text', value: 'The tests pass' } } } }), { timeout: 5_000 });
  })), 60_000);

it.each(cases)('stops the message and sends the next one $when ($shape)', ({ reach, runClass }) =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const { vendor } = engine;
    const { ask, runId } = await reach(computer, engine, runClass);
    const asked = vendor.prompts.length;
    const sent = await sendWhileBusy(ask, runId, 'interrupt');
    expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
    await prompted(ask, engine, runId, asked + 1);
    expect(vendor.prompts.at(-1)).toMatchObject({ text: expect.stringMatching(/Also run the tests$/), conversation: vendor.prompts[0]!.conversation });
    if (runClass === 'bounded') return await finishWith(ask, engine, runId, 'The tests pass');
    await vendor.say('The tests pass');
    await vendor.finishTurn();
    await vi.waitFor(async () => expect((await readRun(ask, runId)).run).toMatchObject({ status: 'running', turnInFlight: false,
      inputTurns: { last: { state: 'completed', result: { kind: 'text', value: 'The tests pass' } } } }), { timeout: 5_000 });
    expect(vendor.prompts).toHaveLength(asked + 1);
  })), 60_000);
