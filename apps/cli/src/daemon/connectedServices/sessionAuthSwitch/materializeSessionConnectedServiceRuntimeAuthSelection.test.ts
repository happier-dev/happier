import { findCatalogEntry } from '@/agent/catalog/registry';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { accountSettingsParse, buildConnectedServiceCredentialRecord, type ConnectedServiceBindingsV2, QualifiedConnectedAccountCredentialSnapshotV4Schema } from '@happier-dev/protocol';
import { ConnectedServiceBindingsV2IngressSchema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { SessionConnectedServiceAuthApplyGenerationRequestV1Schema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';

const io = vi.hoisted(() => vi.fn());
vi.mock('socket.io-client', () => ({ io }));

import type { ApiClient } from '@/api/api';
import type { TrackedSession } from '@/daemon/types';
import type { Credentials, StoredCredentials } from '@/persistence';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { materializeSessionConnectedServiceRuntimeAuthSelection } from './materializeSessionConnectedServiceRuntimeAuthSelection';
import { resolveFirstPartyQualifiedConnectedAccountServiceForLegacyServiceId } from '@/plugins/projection/registry/connectedAccountPurposeCompatibility';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createConnectedAccountPurposeBindingOwner } from '../purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createStoredConnectedAccountMaterializerFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.connectedServices.testkit';
import { resolveConnectedServiceHomeDir } from '../homes/resolveConnectedServiceHomeDir';
import { resolveQualifiedPurposeBindingSnapshotForAgentSpawn } from '../requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { resolveConnectedServiceNativeHomeTarget } from '../materialize/resolveConnectedServiceNativeHomeTarget';
import { projectConnectedServiceRuntimeAuthTargetInput } from '../runtimeAuth/projectRuntimeAuthTargetInput';
import { validateConnectedServiceGroupMutationCurrentness } from '../accountGroups/generation/validateGroupMutationCurrentness';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { bindApiSessionSocketMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { logger } from '@/utils/logger';
import { readQualifiedConnectedAccountGroupV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '../accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { createExecutionRunConnectedServicesBridge } from '../runs/executionRunMaterialization';
import { createConnectedAccountRequestAuthSubjectRegistry } from '../requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import { resolveExecutionRunConnectedServicesEnv } from '@/agent/runtime/bridges/executionRun/runtime/connectedServicesEnv';
import { projectExecutionRunError } from '@/agent/runtime/bridges/executionRun/errors';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { requestExecutionRunConnectedServicesMaterialization } from '@/daemon/controlClient';
import { isValidConnectedServiceRunMaterializeToken } from '../runs/capabilityToken';
import * as persistence from '@/persistence';
import { switchSessionConnectedServiceAuth } from './switchSessionConnectedServiceAuth';
import { createConnectedServiceSwitchDeferralQueue } from './connectedServiceSwitchDeferralQueue';
import { createSessionConnectedServiceAuthHotApply } from './sessionConnectedServiceAuthHotApply';
import { createSessionConnectedServiceAccountAdoptionVerifier } from './sessionConnectedServiceAccountAdoptionVerification';
import { createConnectedServiceSessionAuthSwitchCore } from '../runtimeAuth/connectedServiceSessionAuthSwitchCore';
import { ConnectedServiceRuntimeRegistry } from '../runtimeRegistry/registry';
import { resolveSessionConnectedServiceSwitchContinuity } from './continuity';
import { resolveTrackedConnectedServiceSwitchContinuityContext } from './resolveTrackedConnectedServiceSwitchContinuityContext';
import { materializeConnectedServicesForSpawn } from '../materialize/materializeConnectedServicesForSpawn';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { SessionTranscriptRuntimeUnavailableError } from '@/session/transport/rpc/localSessionRpcChannel';
import { bindToHostedSessionScope, runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { buildDurableOutboundSessionMessagePayload } from '@/api/session/client/transport/outboundSessionMessagePayload';
import { registerSessionTranscriptSecret } from '@/api/session/client/transport/transcriptSecretRedaction';

function qualifiedApiForRecord(record: ReturnType<typeof buildConnectedServiceCredentialRecord>) {
  const service = resolveFirstPartyQualifiedConnectedAccountServiceForLegacyServiceId(record.serviceId);
  vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
    ref: { service, accountId: record.profileId },
    authenticationModeId: record.kind === 'oauth' ? 'oauth' : 'api-key',
    revisionSemantics: 'revisioned', credentialRevision: CREDENTIAL_REVISION,
    configurationRevision: null, content: { t: 'plain', v: record }, metadata: { scopes: [] },
  }) });
  return {
    getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
    getConnectedServiceCredentialPlain: vi.fn(async () => { throw new Error('V2 credential read forbidden'); }),
    getConnectedServiceCredentialSealed: vi.fn(async () => { throw new Error('V2 credential read forbidden'); }),
    listConnectedServiceProfiles: vi.fn(async () => { throw new Error('V2 profile list forbidden'); }),
  };
}

const CREDENTIAL_REVISION = 'csr_0123456789ABCDEFGHJKMNPQRS';
const CODEX_SERVICE_KEY = 'happier.agent.codex/openai-codex';
const ANTHROPIC_SERVICE_KEY = 'happier.agent.claude/anthropic';
const CLAUDE_SUBSCRIPTION_SERVICE_KEY = 'happier.agent.claude/claude-subscription';

let runtimeFixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
let materializationRecord: ReturnType<typeof buildConnectedServiceCredentialRecord>;
const unexpectedAccountBoundary = async (): Promise<never> => { throw new Error('Unexpected account inventory I/O'); };
const purposeOwner = createConnectedAccountPurposeBindingOwner({
  store: { read: unexpectedAccountBoundary, update: unexpectedAccountBoundary, subscribe: () => ({ dispose() {} }) },
  selectTarget: unexpectedAccountBoundary,
  projectTargetAccounts: unexpectedAccountBoundary,
  assertTargetAccountMaterializable: unexpectedAccountBoundary,
  // The boundary fixture supplies account metadata; all binding and plugin serialization stays real.
  resolveTarget: async target => target.kind === 'account'
    ? { displayName: target.account.accountId, account: target.account }
    : { displayName: target.groupId, account: { service: target.service, accountId: 'backup' },
      group: { groupId: target.groupId, generation: 3 } },
  materializeAccount: createStoredConnectedAccountMaterializerFixture(() => materializationRecord),
});

/**
 * Stand-in for the running Session's runner, a separate process reached over the local Session
 * channel: it records what the daemon registers for that Session's transcript.
 */
function createSessionRunnerStandIn() {
  const registrations: Array<Readonly<{ sessionId: string; values: readonly string[] }>> = [];
  return { registrations, registerSessionTranscriptSecrets: async (input: Readonly<{ sessionId: string; values: readonly string[] }>) => {
    registrations.push({ sessionId: input.sessionId, values: [...input.values] });
  } };
}

beforeAll(async () => {
  runtimeFixture = await createAdmittedPluginRuntimeFixture({
    controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.codex', 'happier.agent.claude', 'happier.agent.cursor'], connectedAccounts: purposeOwner },
  });
});
afterAll(async () => await runtimeFixture?.dispose());

describe('materializeSessionConnectedServiceRuntimeAuthSelection', () => {
  afterEach(() => { vi.restoreAllMocks(); io.mockReset(); });
  it.each(['default', 'configured', 'stopped', 'missing'] as const)('switches an own Claude API key using the %s conversation home', async scenario => {
    const root = await mkdtemp(join(tmpdir(), 'happier-claude-own-account-switch-'));
    const sessionId = 'c1234567890123456789012345';
    const vendorResumeId = 'f7bb4130-61a7-414f-8184-50555d3516fc';
    const activeServerDir = join(root, 'server');
    const baseDir = join(root, 'materialized');
    const directory = join(root, 'project');
    const processEnv = { HOME: root, ...(scenario === 'configured' || scenario === 'stopped' ? { CLAUDE_CONFIG_DIR: join(root, 'my-claude') } : {}) };
    const accountSettings = accountSettingsParse({ connectedServicesProviderStateSharingSettingsV1: {
      v: 1, defaults: { configMode: 'isolated', stateMode: 'isolated' }, byAgentId: {},
    } });
    const service = resolveFirstPartyQualifiedConnectedAccountServiceForLegacyServiceId('anthropic');
    if (!service) throw new Error('Anthropic fixture service unavailable');
    const bindings = (profileId: string): ConnectedServiceBindingsV2 => ({
      v: 2, bindingsByServiceId: { [ANTHROPIC_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId } },
    });
    const setRecord = (profileId: string) => {
      materializationRecord = buildConnectedServiceCredentialRecord({
        now: 1_000, serviceId: 'anthropic', profileId, kind: 'token',
        token: { token: `fixture-key-${profileId}`, providerAccountId: null, providerEmail: null },
      });
    };
    const launch = async (profileId: string) => {
      setRecord(profileId);
      const contributions = runtimeFixture.registry.contributes;
      const agent = contributions.agentDefinitionsById.get('claude');
      const snapshot = resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
        agentId: 'claude', bindings: bindings(profileId), contributions, catalogEntry: agent?.catalogEntry,
      });
      if (!agent?.identity || !snapshot) throw new Error('Claude fixture launch bindings unavailable');
      const purposeLease = purposeOwner.activatePurposeBindings({
        subject: { kind: 'operation', operationId: `launch-${profileId}`, consumer: agent.identity,
          sessionId, isCurrent: () => true },
        purposes: snapshot.purposes, bindings: snapshot.bindings, directMaterialOrigins: snapshot.directMaterialOrigins,
      });
      try {
        const materialized = await materializeConnectedServicesForSpawn({
          agentId: 'claude', materializationKey: sessionId, activeServerDir, baseDir, sessionDirectory: directory,
          recordsByServiceId: new Map(), connectedAccountsOwner: purposeOwner,
          connectedAccountMaterializationAuthority: { kind: 'qualified', purposeBindings: snapshot.bindings, requestAuthPurposeBindings: [] },
          qualifiedPurposeBindingSnapshot: snapshot, exactPurposeBindingSubjectId: purposeLease.subjectId,
          processEnv, accountSettings, allowNativeAccountState: true,
        });
        if (!materialized) throw new Error('Claude fixture launch did not materialize');
        await materialized.cleanupOnExit?.();
        return materialized.env;
      } finally { purposeLease.dispose(); }
    };
    const transcript = (overlay: Readonly<Record<string, string>>) => {
      const env = { ...processEnv, ...overlay };
      return join(env.CLAUDE_CONFIG_DIR ?? join(env.HOME, '.claude'),
        'projects', directory.replace(/[^a-zA-Z0-9]/g, '-'), `${vendorResumeId}.jsonl`);
    };
    const conversation = JSON.stringify({ sessionId: vendorResumeId, type: 'user', message: { role: 'user', content: 'Keep this conversation' } });
    try {
      await mkdir(directory);
      const launchEnv = await launch('first');
      expect(launchEnv).toMatchObject({ ANTHROPIC_API_KEY: 'fixture-key-first' });
      const sessionFile = transcript(launchEnv);
      await mkdir(dirname(sessionFile), { recursive: true });
      if (scenario !== 'missing') await writeFile(sessionFile, conversation + '\n');
      const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(123), startedBy: 'daemon', happySessionId: sessionId,
        pid: 123, vendorResumeId, spawnOptions: {
          directory, backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
          connectedServices: bindings('first'), environmentVariables: launchEnv,
        } };
      setRecord('second');
      const api = qualifiedApiForRecord(materializationRecord);
      const verifyContinuation = async (actual: ConnectedServiceBindingsV2) => {
        expect(actual).toEqual(bindings('second'));
        const selected = actual.bindingsByServiceId[ANTHROPIC_SERVICE_KEY];
        if (selected?.source !== 'connected' || selected.selection !== 'profile') throw new Error('Expected a Connected Account profile');
        const env = await launch(selected.profileId);
        expect(env).toMatchObject({ ANTHROPIC_API_KEY: 'fixture-key-second' });
        await expect(readFile(transcript(env), 'utf8')).resolves.toContain(conversation);
      };
      const restartSession = vi.fn(async (restarting: TrackedSession) => {
        const selected = restarting.spawnOptions?.connectedServices;
        await verifyContinuation(ConnectedServiceBindingsV2IngressSchema.parse(selected));
      });
      const persistSessionBindings = vi.fn(async (_input: { normalizedBindings: ConnectedServiceBindingsV2 }) => {});
      const result = await switchSessionConnectedServiceAuth({
        core: createConnectedServiceSessionAuthSwitchCore(), getChildren: () => scenario === 'stopped' ? [] : [tracked], api,
        resolveInactiveSession: async () => ({ agentId: 'claude', connectedServices: bindings('first'), cwd: directory, vendorResumeId }),
        qualifiedConnectedAccountApi: { readGroup: unexpectedAccountBoundary, listAccounts: async () => ({ service, accounts: [{
          ref: { service, accountId: 'second' }, status: 'connected', authenticationModeId: 'api-key',
          revisionSemantics: 'revisioned', credentialRevision: CREDENTIAL_REVISION,
          configurationReady: true, configurationRevision: null, scopes: [],
        }] }) },
        materializeRuntimeAuthSelection: input => materializeSessionConnectedServiceRuntimeAuthSelection({
          credentials: { token: 'fixture-token', encryption: null }, api: api as unknown as ApiClient,
          registerSessionTranscriptSecrets: createSessionRunnerStandIn().registerSessionTranscriptSecrets,
          activeServerDir, baseDir, connectedAccountsOwner: purposeOwner, activatePurposeBindings: purposeOwner.activatePurposeBindings,
          processEnv, accountSettings, allowNativeAccountState: true, input,
        }),
        resolveContinuity: input => resolveSessionConnectedServiceSwitchContinuity({
          ...resolveTrackedConnectedServiceSwitchContinuityContext({ ...input, baseDir }),
          sessionId, agentId: input.agentId, serviceId: input.serviceId, previousBinding: input.previous, nextBinding: input.next,
          tracked: input.tracked, fromBindingsRaw: input.previousBindings, toBindings: input.normalizedBindings,
          runtimeAuthSelection: input.runtimeAuthSelection, accountSettings,
        }),
        hotApply: unexpectedAccountBoundary, restartSession, persistSessionBindings,
        emitSessionEvent: () => {}, registerHotApplyTargets: () => {},
        postSwitchVerificationMode: { kind: 'disabled_for_test_only', reason: 'The runner stand-in verifies the launched key and conversation' },
        request: { sessionId, agentId: 'claude', bindings: bindings('second') },
      });
      if (scenario === 'missing') {
        expect(result).toMatchObject({ ok: false, errorCode: 'provider_session_state_unavailable_for_resume',
          diagnostics: { uxDiagnostic: { diagnostics: { reason: 'AGENT_RESUME_PROVIDER_STATE_MISSING' } } } });
        expect(restartSession).not.toHaveBeenCalled();
        expect(persistSessionBindings).not.toHaveBeenCalled();
      } else if (scenario === 'stopped') {
        expect(result).toMatchObject({ ok: true, action: 'metadata_updated' });
        expect(persistSessionBindings).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ normalizedBindings: bindings('second') }));
        expect(restartSession).not.toHaveBeenCalled();
        const saved = persistSessionBindings.mock.calls[0]?.[0].normalizedBindings;
        if (!saved) throw new Error('Stopped session has no saved Connected Account binding');
        await verifyContinuation(saved);
      } else {
        expect(result).toMatchObject({ ok: true, action: 'restart_requested' });
        expect(restartSession).toHaveBeenCalledOnce();
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.each(['accepted', 'refused', 'invalid', 'unverified', 'Stop during the wait', 'old Stop before the choice', 'runner exited', 'Session closed'] as const)(
    'preserves the runner adoption result through an exhausted-account switch (%s)', async (outcome) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-account-switch-transport-'));
    const sessionId = 'c1234567890123456789012345';
    try {
      materializationRecord = buildConnectedServiceCredentialRecord({ now: 1_000, serviceId: 'openai-codex',
        profileId: 'healthy', kind: 'oauth', oauth: { accessToken: 'fixture-healthy-access', refreshToken: 'fixture-refresh',
          idToken: 'fixture-id', providerAccountId: 'provider-healthy', providerEmail: null, scope: null, tokenType: null } });
      const service = resolveFirstPartyQualifiedConnectedAccountServiceForLegacyServiceId('openai-codex');
      if (!service) throw new Error('Missing fixture service');
      const api = qualifiedApiForRecord(materializationRecord);
      vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/v4/connect/qualified/credential') return { status: 200, data: QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
          ref: { service, accountId: 'healthy' }, authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
          credentialRevision: CREDENTIAL_REVISION, configurationRevision: null,
          content: { t: 'plain', v: materializationRecord }, metadata: { scopes: [] },
        }) };
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
        if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: createSessionRecordFixture({
          id: sessionId, encryptionMode: 'plain', metadata: '{}', dataEncryptionKey: null,
        }) } };
        throw new Error(`Unexpected HTTP path: ${path}`);
      });
      const bindings = (profileId: string): ConnectedServiceBindingsV2 => ({ v: 2, bindingsByServiceId: {
        [CODEX_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId },
      } });
      const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(123), startedBy: 'daemon', happySessionId: sessionId, pid: 123, spawnOptions: {
        directory: root, backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
        connectedServices: bindings('exhausted'),
      } };
      let activeProviderAccount = 'provider-exhausted';
      const runnerEnded = outcome === 'runner exited' || outcome === 'Session closed';
      const waitsForHelper = outcome === 'Stop during the wait' || outcome === 'old Stop before the choice' || runnerEnded;
      let helperWorking = waitsForHelper;
      let runnerCurrent = true;
      const activityListeners = new Set<() => void>();
      const turnDeferral = createConnectedServiceSwitchDeferralQueue({ disableDeferral: false });
      if (outcome === 'old Stop before the choice') turnDeferral.recordForegroundStop(sessionId);
      const waiting = Promise.withResolvers<void>();
      const readActivity = Promise.withResolvers<void>();
      const completedNotice = Promise.withResolvers<string | undefined>();
      const observeNativeHelpers = waitsForHelper ? {
        signal: new AbortController().signal,
        read: async (signal: AbortSignal) => {
          readActivity.resolve();
          if (outcome === 'Session closed') {
            await new Promise<never>((_, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            });
          }
          return helperWorking ? 'active' as const : 'settled' as const;
        },
        isCurrent: () => runnerCurrent,
        subscribe: (listener: () => void) => {
          activityListeners.add(listener);
          return () => { activityListeners.delete(listener); };
        },
        subscribeForegroundStop: (listener: () => void) => turnDeferral.subscribeForegroundStop(sessionId, listener),
        announce: async (event: { type: string; reason?: string }) => {
          if (event.type === 'connected_service_account_switch_deferred') waiting.resolve();
          else completedNotice.resolve(event.reason);
        },
      } : undefined;
      // The runner process boundary receives the real projected RPC request and
      // returns its published apply result. No switch, adapter, codec or verifier is mocked.
      bindApiSessionSocketMock(io, createApiSessionSocketStub({ emitWithAck: async (event, payload) => {
        expect(event).toBe(SOCKET_RPC_EVENTS.CALL);
        expect(payload).toMatchObject({ method: `${sessionId}:session.connectedServiceAuth.applyGeneration` });
        if (!payload || typeof payload !== 'object' || !('params' in payload)) throw new Error('Missing fixture RPC parameters');
        const request = SessionConnectedServiceAuthApplyGenerationRequestV1Schema.safeParse(payload.params);
        if (!request.success) {
          expect(request.error.issues.map(issue => issue.path)).toEqual([['reason']]);
          return { ok: true, result: { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' } };
        }
        expect(request.data.reason).toBe('manual');
        if (helperWorking && request.data.authGeneration.nativeHelperBoundary !== 'foreground_stop_requested') {
          return { ok: true, result: { ok: false, errorCode: 'codex_native_helpers_working', error: 'codex_native_helpers_working' } };
        }
        if (waitsForHelper) {
          expect(request.data.authGeneration.nativeHelperBoundary).toBe(
            outcome === 'Stop during the wait' ? 'foreground_stop_requested' : undefined,
          );
        }
        if (outcome === 'invalid') return { ok: true, result: { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' } };
        if (outcome === 'refused') return { ok: true, result: { ok: false, errorCode: 'credential_revision_superseded', error: 'credential_revision_superseded' } };
        activeProviderAccount = 'provider-healthy';
        return { ok: true, result: { ok: true, appliedVia: 'direct_live_hot_auth', activeAccountId: activeProviderAccount,
          ...(outcome === 'accepted' || waitsForHelper ? { verification: { providerAccountId: activeProviderAccount, activeAccountId: activeProviderAccount,
            proofStrength: 'exact', source: 'applied_credential' } } : {}) } };
      } }));
      const runtimeRegistry = new ConnectedServiceRuntimeRegistry();
      runtimeRegistry.registerTarget({ pid: tracked.pid, sessionId, agentId: 'codex', connectedServicesBindingsRaw: bindings('exhausted') });
      const persistSessionBindings = vi.fn(async () => {});
      const emitSessionEvent = vi.fn();
      const pending = switchSessionConnectedServiceAuth({
        core: createConnectedServiceSessionAuthSwitchCore(), getChildren: () => [tracked], api,
        qualifiedConnectedAccountApi: { readGroup: async () => null, listAccounts: async () => ({ service, accounts: [{
          ref: { service, accountId: 'healthy' }, status: 'connected', authenticationModeId: 'oauth',
          revisionSemantics: 'revisioned', credentialRevision: CREDENTIAL_REVISION,
          configurationReady: true, configurationRevision: null, scopes: [],
        }] }) },
        materializeRuntimeAuthSelection: input => materializeSessionConnectedServiceRuntimeAuthSelection({
          credentials: { token: 'fixture-token', encryption: null }, api: api as unknown as ApiClient,
          registerSessionTranscriptSecrets: createSessionRunnerStandIn().registerSessionTranscriptSecrets,
          activeServerDir: join(root, 'server'), baseDir: join(root, 'materialized'),
          connectedAccountsOwner: purposeOwner, activatePurposeBindings: purposeOwner.activatePurposeBindings, processEnv: {}, input,
          observeNativeHelpers,
        }),
        resolveContinuity: input => resolveSessionConnectedServiceSwitchContinuity({ sessionId, agentId: input.agentId,
          serviceId: input.serviceId, previousBinding: input.previous, nextBinding: input.next, tracked,
          fromBindingsRaw: input.previousBindings, toBindings: input.normalizedBindings,
          runtimeAuthSelection: input.runtimeAuthSelection, accountSettings: null }),
        hotApply: createSessionConnectedServiceAuthHotApply({ runtimeRegistry }),
        verifyProviderAccountAdoption: createSessionConnectedServiceAccountAdoptionVerifier(),
        restartSession: async () => { throw new Error('Hot account switch must retain the runner'); },
        persistSessionBindings, emitSessionEvent, registerHotApplyTargets: () => {},
        request: { sessionId, agentId: 'codex', bindings: bindings('healthy') },
      });
      if (waitsForHelper) {
        expect(await Promise.race([waiting.promise.then(() => 'waiting'), pending])).toBe('waiting');
        expect(activeProviderAccount).toBe('provider-exhausted');
        if (outcome === 'Stop during the wait') {
          turnDeferral.recordForegroundStop(sessionId);
        } else {
          expect(await Promise.race([readActivity.promise.then(() => 'read'), pending])).toBe('read');
          if (runnerEnded) runnerCurrent = false;
          else helperWorking = false;
          for (const listener of activityListeners) listener();
        }
      }
      const result = await pending;
      if (runnerEnded) {
        expect(result).toMatchObject({ ok: true, action: 'metadata_updated' });
        expect(persistSessionBindings).toHaveBeenLastCalledWith(expect.objectContaining({ normalizedBindings: bindings('healthy') }));
        expect(activeProviderAccount).toBe('provider-exhausted');
        await expect(completedNotice.promise).resolves.toBe('completed_at_boundary');
        expect(activityListeners.size).toBe(0);
        return;
      }
      if (waitsForHelper) {
        expect(result).toMatchObject({ ok: true, action: 'hot_applied' });
        expect(persistSessionBindings).toHaveBeenLastCalledWith(expect.objectContaining({ normalizedBindings: bindings('healthy') }));
        expect(emitSessionEvent.mock.calls.map(([, event]) => event)).not.toContainEqual(
          expect.objectContaining({ type: 'connected_service_account_switch_attempt', ok: false }),
        );
        await expect(completedNotice.promise).resolves.toBe('completed_at_boundary');
        expect(activityListeners.size).toBe(0);
      }
      if (outcome === 'accepted' || waitsForHelper) {
        expect(result).toMatchObject({ ok: true, action: 'hot_applied', verificationByServiceId: {
          [CODEX_SERVICE_KEY]: { status: 'verified', proofStrength: 'exact', providerAccountId: 'provider-healthy' },
        } });
        expect(activeProviderAccount).toBe('provider-healthy');
        expect(tracked.spawnOptions?.connectedServices).toEqual(bindings('healthy'));
      } else if (outcome === 'refused') {
        expect(result).toMatchObject({ ok: false, errorCode: 'credential_revision_superseded', diagnostics: {
          serviceResultsByServiceId: { [CODEX_SERVICE_KEY]: { status: 'failed', errorCode: 'credential_revision_superseded' } },
        } });
        expect(activeProviderAccount).toBe('provider-exhausted');
      } else if (outcome === 'invalid') {
        expect(result).toMatchObject({ ok: false, errorCode: 'hot_apply_failed', diagnostics: {
          serviceResultsByServiceId: { [CODEX_SERVICE_KEY]: { status: 'failed', errorCode: 'invalid_parameters' } },
        } });
        expect(activeProviderAccount).toBe('provider-exhausted');
      } else {
        expect(result).toMatchObject({ ok: false, errorCode: 'post_switch_verification_failed', diagnostics: {
          verification: { reason: 'active_account_probe_client_unavailable' },
          uxDiagnostic: { diagnostics: { reason: 'active_account_probe_client_unavailable' } },
        } });
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it.each([
    ['revision', 'credential_revision_superseded'],
    ['generation', 'shared_generation_application_superseded'],
    ['member', 'shared_generation_application_superseded'],
    ['missing', 'connected_account_group_unavailable'],
    ['group-read', 'connected_account_group_read_unavailable'],
    ['credential-read', 'connected_account_credential_read_unavailable'],
    ['requester', 'requester_account_context_unavailable'],
  ] as const)('retains the %s promotion refusal in the Run failure record without repeating the read', async (change, expectedCode) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-group-currentness-reason-'));
    let app: ReturnType<typeof createDaemonControlApp> | undefined;
    try {
      materializationRecord = buildConnectedServiceCredentialRecord({ now: 1_000, serviceId: 'openai-codex',
        profileId: 'backup', kind: 'oauth', oauth: { accessToken: 'fixture-access', refreshToken: 'fixture-refresh',
          idToken: 'fixture-id', providerAccountId: 'provider-b', providerEmail: null, scope: null, tokenType: null } });
      const api = qualifiedApiForRecord(materializationRecord);
      const service = resolveFirstPartyQualifiedConnectedAccountServiceForLegacyServiceId('openai-codex');
      if (!service) throw new Error('Codex fixture service unavailable');
      let promoting = false;
      let refusedGroupReads = 0;
      let refusedCredentialReads = 0;
      // Observe the real filesystem publication phase at its file-log boundary.
      vi.spyOn(logger, 'infoFile').mockImplementation((_message, fields) => {
        if (fields && typeof fields === 'object' && 'phase' in fields && fields.phase === 'materialization_promotion'
          && 'status' in fields && fields.status === 'started') promoting = true;
      });
      vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/v4/connect/qualified/group') {
          if (promoting) refusedGroupReads += 1;
          if (promoting && change === 'requester') throw Object.assign(new Error('requester_account_context_unavailable'), {
            code: 'requester_account_context_unavailable' });
          if (promoting && change === 'group-read') throw new Error('Home group read failed');
          if (promoting && change === 'missing') return { status: 404, data: { error: 'connect_group_not_found' } };
          return { status: 200, data: { group: { v: 1, ref: { service, groupId: 'pool' }, incarnation: 'pool-incarnation',
            displayName: 'Pool', policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2,
            activeConnectedAccountId: promoting && change === 'member' ? 'replacement' : 'backup',
            generation: promoting && change === 'generation' ? 4 : 3, runtimeStateRevision: 1,
            state: {}, members: [], createdAt: 1, updatedAt: 1 } } };
        }
        if (path === '/v4/connect/qualified/credential') {
          if (promoting) refusedCredentialReads += 1;
          if (promoting && change === 'credential-read') throw new Error('Home credential read failed');
          return { status: 200, data: QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
            ref: { service, accountId: promoting && change === 'member' ? 'replacement' : 'backup' },
            authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
            credentialRevision: promoting && change === 'revision' ? 'csr_aaaaaaaaaaaaaaaaaaaaaa' : CREDENTIAL_REVISION,
            configurationRevision: null, content: { t: 'plain', v: materializationRecord }, metadata: { scopes: [] },
          }) };
        }
        throw new Error(`Unexpected HTTP path: ${path}`);
      });
      const credentials = { token: 'fixture-token', encryption: null } satisfies StoredCredentials;
      const bindings: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {
        [CODEX_SERVICE_KEY]: { source: 'connected', selection: 'group', groupId: 'pool', profileId: 'backup' },
      } };
      const requestAuthRegistry = createConnectedAccountRequestAuthSubjectRegistry();
      const runnerIdentity = {};
      const bridge = createExecutionRunConnectedServicesBridge({
        captureRunnerIdentity: () => ({ identity: runnerIdentity, parentSessionId: 'session', isCurrent: () => true }),
        acquireAgentPurposeContributions: async () => ({ contributions: runtimeFixture.registry.contributes,
          isCurrent: () => pluginReloadController.isRuntimeRegistryCurrent(runtimeFixture.registry),
          resolveAgentContributionIdentity: async () => {
            const identity = runtimeFixture.registry.contributes.agentDefinitionsById.get('codex')?.identity;
            const sourceCustody = identity && runtimeFixture.registry.readPluginSourceCustody?.(identity.pluginId);
            return identity && sourceCustody ? { ...identity, sourceCustody } : null;
          }, release: async () => {} }),
        // Compose the real nested switch materializer used during Run preparation.
        // No internal validator, codec, purpose lease, artifact fence or error projector is mocked.
        resolveAuthForSpawn: async () => {
          await materializeSessionConnectedServiceRuntimeAuthSelection({ credentials, api: api as unknown as ApiClient,
            registerSessionTranscriptSecrets: createSessionRunnerStandIn().registerSessionTranscriptSecrets,
            activeServerDir: join(root, 'server'), baseDir: join(root, 'materialized'),
            connectedAccountsOwner: purposeOwner, activatePurposeBindings: purposeOwner.activatePurposeBindings,
            validateGroupMutationCurrentness: input => validateConnectedServiceGroupMutationCurrentness({ input, credentials,
              api: api as unknown as ApiClient, readGroup: () => readQualifiedConnectedAccountGroupV4({
                token: credentials.token, group: { service, groupId: 'pool' } }) }), processEnv: {},
            input: { mode: 'apply', sessionId: 'session', agentId: 'codex', serviceId: CODEX_SERVICE_KEY, previous: null,
              tracked: { trackingKey: legacyPidSessionTrackingKey(123), startedBy: 'daemon', happySessionId: 'session', pid: 123 },
              next: { source: 'connected', selection: 'group', serviceId: CODEX_SERVICE_KEY, groupId: 'pool', profileId: 'backup' },
              groupMetadata: { groupId: 'pool', activeProfileId: 'backup', fallbackProfileId: 'backup', generation: 3 },
              previousBindings: bindings, normalizedBindings: bindings },
          });
          throw new Error('Superseded materialization unexpectedly published');
        },
        registerRunTargets: () => { throw new Error('Refused Run must not register'); }, unregisterRunTargets: () => {},
        resolveRunMaterializedRoot: () => null, createAdoptedRootCleanup: () => null,
        purposeBindingOwner: { activatePurposeBindings: input => ({ lease: purposeOwner.activatePurposeBindings(input) }) },
        requestAuthRegistry, resolveRequestAuthHttpPort: () => 42427,
        createRedactionLease: () => ({ add() {}, close() {} }), clearTerminalCleanupReceipt: async () => {},
      });
      app = createDaemonControlApp({ getChildren: () => [], machineId: 'machine',
        stopSession: async () => ({ status: 'not_found' }),
        spawnSession: async () => { throw new Error('Refused Run must not spawn'); },
        requestShutdown() {}, onHappySessionWebhook() {}, controlToken: 'fixture-control-token',
        verifyRunMaterializeToken: provided => isValidConnectedServiceRunMaterializeToken(provided, 'fixture-control-token'),
        materializeConnectedServicesForExecutionRun: (input, signal) => bridge.materialize(input, signal),
        releaseConnectedServicesForExecutionRun: input => bridge.release(input),
      } as Parameters<typeof createDaemonControlApp>[0]);
      // Real loopback transport: routing, scoped authorization, refusal serialization and
      // client parsing all stay live. Only the daemon discovery file is replaced.
      const httpPort = Number(new URL(await app.listen({ host: '127.0.0.1', port: 0 })).port);
      vi.spyOn(persistence, 'readDaemonState').mockResolvedValue({ pid: process.pid, httpPort,
        controlToken: 'fixture-control-token', startedAt: 1, startedWithCliVersion: '0.3.0-dev' });
      let failure: unknown;
      try {
        await resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account', runId: 'refine-run', backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'), backendSourceKind: 'built_in',
          cwd: root, connectedServices: bindings, deps: {
            runnerPid: process.pid, readCredentials: async () => credentials, resolveSessionSpawnDefaults: async () => null,
            requestMaterialization: requestExecutionRunConnectedServicesMaterialization,
            release: async input => await bridge.release(input),
          } });
      } catch (error) { failure = error; }
      expect(promoting).toBe(true);
      expect(projectExecutionRunError(failure)).toMatchObject({ code: expectedCode });
      expect(refusedGroupReads).toBe(1);
      expect(refusedCredentialReads).toBe(['missing', 'group-read', 'requester'].includes(change) ? 0 : 1);
    } finally { try { await app?.close(); } finally { await rm(root, { recursive: true, force: true }); } }
  });
  it.each([true, false])('keeps Claude resume state through two auth applications only with native-account authority (%s)', async (allowNativeAccountState) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-auth-apply-resume-'));
    const sessionId = 'auth-apply-resume';
    try {
      materializationRecord = buildConnectedServiceCredentialRecord({
        now: 1_000, serviceId: 'claude-subscription', profileId: 'backup', kind: 'oauth',
        oauth: { accessToken: 'refreshed-fixture-access', refreshToken: 'fixture-refresh', idToken: null,
          providerAccountId: 'fixture-account', providerEmail: null, scope: null, tokenType: null },
      });
      const api = qualifiedApiForRecord(materializationRecord);
      const activeServerDir = join(root, 'server');
      const nativeRoot = join(root, 'native');
      const home = join(resolveConnectedServiceHomeDir({ activeServerDir,
        serviceId: 'claude-subscription', profileId: 'backup', agentId: 'claude' }), 'claude-config');
      const transcriptPath = join(home, 'projects', '-tmp', 'resume.jsonl');
      await mkdir(join(nativeRoot, 'projects', '-tmp'), { recursive: true });
      await writeFile(join(nativeRoot, 'projects', '-tmp', 'resume.jsonl'), '{"sessionId":"resume"}\n');
      await mkdir(home, { recursive: true });
      await symlink(join(nativeRoot, 'projects'), join(home, 'projects'), 'junction');
      await writeFile(join(home, '.happier-state-sharing.json'), JSON.stringify({
        v: 1, requestedStateMode: 'shared', effectiveStateMode: 'shared', lastSyncAtMs: 0,
        configEntries: [], stateEntries: ['projects'], resumeStateEntries: ['projects'],
        sessionFileMappings: [], diagnostics: [],
      }));
      const bindings: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {
        [CLAUDE_SUBSCRIPTION_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'backup' },
      } };
      const selection = { source: 'connected' as const, selection: 'profile' as const,
        serviceId: CLAUDE_SUBSCRIPTION_SERVICE_KEY, profileId: 'backup', groupId: null };
      const runner = createSessionRunnerStandIn();
      const params = {
        credentials: { token: 'fixture-token', encryption: null } satisfies StoredCredentials,
        registerSessionTranscriptSecrets: runner.registerSessionTranscriptSecrets,
        api: api as unknown as ApiClient, activeServerDir, baseDir: join(root, 'materialized'),
        connectedAccountsOwner: purposeOwner, activatePurposeBindings: purposeOwner.activatePurposeBindings,
        processEnv: { CLAUDE_CONFIG_DIR: nativeRoot }, allowNativeAccountState,
        accountSettings: accountSettingsParse({ connectedServicesProviderStateSharingSettingsV1: {
          v: 1 as const, defaults: { configMode: 'isolated' as const, stateMode: 'shared' as const },
          byAgentId: {}, acknowledgedRisksByAgentId: {},
        } }),
        input: { mode: 'apply' as const, sessionId, agentId: 'claude', serviceId: CLAUDE_SUBSCRIPTION_SERVICE_KEY,
          tracked: { trackingKey: legacyPidSessionTrackingKey(123), startedBy: 'daemon' as const, happySessionId: sessionId, pid: 123 },
          previous: selection, next: selection, previousBindings: bindings, normalizedBindings: bindings },
      };
      for (let application = 0; application < 2; application += 1) {
        await materializeSessionConnectedServiceRuntimeAuthSelection(params);
        if (allowNativeAccountState) {
          await expect(readFile(transcriptPath, 'utf8')).resolves.toContain('resume');
          expect((await lstat(join(home, 'projects'))).isSymbolicLink()).toBe(true);
        } else {
          await expect(readFile(transcriptPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
        }
        await expect(readFile(join(home, '.credentials.json'), 'utf8')).resolves.toContain('refreshed-fixture-access');
      }
      await expect(readFile(join(nativeRoot, 'projects', '-tmp', 'resume.jsonl'), 'utf8')).resolves.toContain('resume');
      expect(runner.registrations[0]).toMatchObject({ sessionId, values: expect.arrayContaining(['refreshed-fixture-access']) });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("registers a switched credential with the running Session's runner before writing it, and keeps the old home when the runner is unreachable", async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-auth-apply-register-'));
    const sessionId = 'auth-apply-register';
    try {
      materializationRecord = buildConnectedServiceCredentialRecord({
        now: 1_000, serviceId: 'claude-subscription', profileId: 'backup', kind: 'oauth',
        oauth: { accessToken: 'dummy-switched-access', refreshToken: 'dummy-switched-refresh', idToken: null,
          providerAccountId: 'fixture-account', providerEmail: null, scope: null, tokenType: null },
      });
      const api = qualifiedApiForRecord(materializationRecord);
      const activeServerDir = join(root, 'server');
      const home = join(resolveConnectedServiceHomeDir({ activeServerDir,
        serviceId: 'claude-subscription', profileId: 'backup', agentId: 'claude' }), 'claude-config');
      const credentialsFile = join(home, '.credentials.json');
      const bindings: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {
        [CLAUDE_SUBSCRIPTION_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'backup' },
      } };
      const selection = { source: 'connected' as const, selection: 'profile' as const,
        serviceId: CLAUDE_SUBSCRIPTION_SERVICE_KEY, profileId: 'backup', groupId: null };
      const base = {
        credentials: { token: 'fixture-token', encryption: null } satisfies StoredCredentials,
        api: api as unknown as ApiClient, activeServerDir, baseDir: join(root, 'materialized'),
        connectedAccountsOwner: purposeOwner, activatePurposeBindings: purposeOwner.activatePurposeBindings,
        processEnv: {},
        input: { mode: 'apply' as const, sessionId, agentId: 'claude', serviceId: CLAUDE_SUBSCRIPTION_SERVICE_KEY,
          tracked: { trackingKey: legacyPidSessionTrackingKey(123), startedBy: 'daemon' as const, happySessionId: sessionId, pid: 123 },
          previous: selection, next: selection, previousBindings: bindings, normalizedBindings: bindings },
      };
      const writtenAtRegistration: boolean[] = [];
      await materializeSessionConnectedServiceRuntimeAuthSelection({ ...base,
        registerSessionTranscriptSecrets: async (input) => {
          expect(input).toMatchObject({ sessionId, values: expect.arrayContaining(['dummy-switched-access']) });
          writtenAtRegistration.push((await readFile(credentialsFile, 'utf8').catch(() => '')).includes('dummy-switched-access'));
        } });
      // The Agent takes this credential for more than one purpose; every registration precedes its write.
      expect(writtenAtRegistration.length).toBeGreaterThan(0);
      expect(writtenAtRegistration).not.toContain(true);
      await expect(readFile(credentialsFile, 'utf8')).resolves.toContain('dummy-switched-access');

      // The Agent repeats the new account's value: the Session that registered it stores none of it.
      // The local channel between daemon and runner has its own test (localSessionRpcChannel.test.ts).
      await runAddedHostedSession({ environment: process.env, workingDirectory: root, end: () => {} }, async () => {
        const repeated = 'before dummy-switched-access after';
        const rows = () => [{ type: 'message', message: repeated }, { type: 'message', message: `Claude turn failed: ${repeated}` },
          { type: 'tool-result', callId: 'env', id: 'env', output: { stdout: repeated } }].map(data =>
          JSON.stringify(buildDurableOutboundSessionMessagePayload({ mode: 'plain', ctx: null },
            { content: { role: 'agent', content: { type: 'acp', agentId: 'claude', data } }, sessionId, localId: 'row' })));
        for (const row of rows()) expect(row).toContain(repeated);
        const registerInRunner = bindToHostedSessionScope((values: readonly string[]) => {
          for (const value of values) registerSessionTranscriptSecret(value);
        });
        await materializeSessionConnectedServiceRuntimeAuthSelection({ ...base,
          registerSessionTranscriptSecrets: async ({ values }) => registerInRunner(values) });
        for (const row of rows()) {
          expect(row).not.toContain('dummy-switched-access');
          expect(row).toContain('before [redacted] after');
        }
      });

      // The runner that writes this Session's transcript is unreachable: the switch is refused with
      // its typed cause, and the home keeps the previous credential.
      materializationRecord = buildConnectedServiceCredentialRecord({
        now: 2_000, serviceId: 'claude-subscription', profileId: 'backup', kind: 'oauth',
        oauth: { accessToken: 'dummy-unregistered-access', refreshToken: 'dummy-switched-refresh', idToken: null,
          providerAccountId: 'fixture-account', providerEmail: null, scope: null, tokenType: null },
      });
      await expect(materializeSessionConnectedServiceRuntimeAuthSelection({ ...base,
        api: qualifiedApiForRecord(materializationRecord) as unknown as ApiClient,
        registerSessionTranscriptSecrets: async () => { throw new SessionTranscriptRuntimeUnavailableError(); } }))
        .rejects.toMatchObject({ code: 'session_transcript_runtime_unavailable' });
      const kept = await readFile(credentialsFile, 'utf8');
      expect(kept).toContain('dummy-switched-access');
      expect(kept).not.toContain('dummy-unregistered-access');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it.each(['directly', 'after the native helpers finish'] as const)(
    'preserves a newer pool projection through delayed native apply %s', async mode => {
    const root = await mkdtemp(join(tmpdir(), 'happier-runtime-selection-group-proof-'));
    const sessionId = 'c1234567890123456789012345';
    try {
      const service = resolveFirstPartyQualifiedConnectedAccountServiceForLegacyServiceId('openai-codex');
      materializationRecord = buildConnectedServiceCredentialRecord({
        now: 1_000, serviceId: 'openai-codex', profileId: 'backup', kind: 'oauth',
        oauth: { accessToken: 'candidate-b-access', refreshToken: 'candidate-b-refresh', idToken: 'candidate-b-id',
          providerAccountId: 'provider-b', providerEmail: null, scope: null, tokenType: null },
      });
      const api = qualifiedApiForRecord(materializationRecord);
      vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/v4/connect/qualified/credential') return { status: 200, data: QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
          ref: { service, accountId: 'backup' }, authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
          credentialRevision: CREDENTIAL_REVISION, configurationRevision: null,
          content: { t: 'plain', v: materializationRecord }, metadata: { scopes: [] },
        }) };
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
        if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: createSessionRecordFixture({
          id: sessionId, encryptionMode: 'plain', metadata: '{}', dataEncryptionKey: null,
        }) } };
        throw new Error(`Unexpected HTTP path: ${path}`);
      });
      const credentials = { token: 'token', encryption: null } satisfies StoredCredentials;
      const validateCurrent = (input: Parameters<typeof validateConnectedServiceGroupMutationCurrentness>[0]['input']) =>
        validateConnectedServiceGroupMutationCurrentness({
          input, credentials, api: api as unknown as ApiClient,
          // Group API is the boundary; use the real currentness owner beneath it.
          readGroup: async () => ({ activeConnectedAccountId: 'backup', generation: 3 }),
        });
      const bindings: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {
        [CODEX_SERVICE_KEY]: { source: 'connected', selection: 'group', groupId: 'pool', profileId: 'backup' },
      } };
      const helperWaitAnnounced = Promise.withResolvers<void>();
      const helperChanges = new Set<() => void>();
      let nativeActivity: 'active' | 'settled' = 'active';
      const settledNotice = Promise.withResolvers<string | undefined>();
      const observeNativeHelpers = mode !== 'directly' ? {
        signal: new AbortController().signal,
        read: async () => nativeActivity,
        isCurrent: () => true,
        subscribeForegroundStop: () => () => {},
        subscribe: (listener: () => void) => {
          helperChanges.add(listener);
          return () => { helperChanges.delete(listener); };
        },
        announce: async (event: { type: string; reason?: string }) => {
          if (event.type === 'connected_service_account_switch_deferred') helperWaitAnnounced.resolve();
          else settledNotice.resolve(event.reason);
        },
      } : undefined;
      const selected = await materializeSessionConnectedServiceRuntimeAuthSelection({
        credentials, api: api as unknown as ApiClient, activeServerDir: join(root, 'server'),
        baseDir: join(root, 'materialized'), connectedAccountsOwner: purposeOwner,
        activatePurposeBindings: purposeOwner.activatePurposeBindings,
        validateGroupMutationCurrentness: validateCurrent, processEnv: {}, observeNativeHelpers,
        registerSessionTranscriptSecrets: createSessionRunnerStandIn().registerSessionTranscriptSecrets,
        input: { mode: 'apply', tracked: { trackingKey: legacyPidSessionTrackingKey(123), startedBy: 'daemon', happySessionId: sessionId, pid: 123 },
          sessionId, agentId: 'codex', serviceId: CODEX_SERVICE_KEY, previous: null,
          next: { source: 'connected', selection: 'group', serviceId: CODEX_SERVICE_KEY, groupId: 'pool', profileId: 'backup' },
          groupMetadata: { groupId: 'pool', activeProfileId: 'backup', fallbackProfileId: 'backup', generation: 3 },
          previousBindings: bindings, normalizedBindings: bindings,
        },
      });
      const request = projectConnectedServiceRuntimeAuthTargetInput({
        agentId: 'codex', materializedSelection: selected,
        fallbackSelection: { kind: 'group', serviceId: CODEX_SERVICE_KEY, groupId: 'pool', activeProfileId: 'backup', generation: 3 },
        validateCurrentBeforeMutation: () => validateCurrent({
          serviceId: CODEX_SERVICE_KEY, groupId: 'pool', profileId: 'backup', generation: 3, credentialRevision: CREDENTIAL_REVISION,
        }),
      });
      if (!selected || typeof selected !== 'object' || !('targetMaterializedRoot' in selected)
        || typeof selected.targetMaterializedRoot !== 'string') throw new Error('Missing prepared pool home');
      const authPath = join(selected.targetMaterializedRoot, 'auth.json');
      expect(JSON.parse(await readFile(authPath, 'utf8'))).toMatchObject({ tokens: { account_id: 'provider-b' } });
      let nativeApplyEntered!: () => void;
      let finishNativeApply!: () => void;
      const entered = new Promise<void>(resolve => { nativeApplyEntered = resolve; });
      const settle = new Promise<void>(resolve => { finishNativeApply = resolve; });
      // Only HTTP and Socket.IO are substituted; materialization, projection,
      // authorization, native codec, transport normalization, and files are real.
      let applyAttempts = 0;
      bindApiSessionSocketMock(io, createApiSessionSocketStub({ emitWithAck: async (event, payload) => {
        expect(event).toBe(SOCKET_RPC_EVENTS.CALL);
        expect(payload).toMatchObject({ method: `${sessionId}:session.connectedServiceAuth.applyGeneration` });
        applyAttempts += 1;
        if (observeNativeHelpers && nativeActivity === 'active') {
          return { ok: true, result: { ok: false, error: 'codex_native_helpers_working', errorCode: 'codex_native_helpers_working' } };
        }
        nativeApplyEntered();
        await settle;
        return { ok: true, result: { ok: true, appliedVia: 'direct_live_hot_auth', activeAccountId: 'provider-b' } };
      } }));
      const entry = await runtimeFixture.registry.acquireAgentCatalogEntry!('codex');
      const adapter = await entry!.getConnectedServiceRuntimeAuthAdapter!();
      const pending = adapter!.hotApply(request);
      if (observeNativeHelpers) {
        const first = await Promise.race([
          helperWaitAnnounced.promise.then(() => 'deferred'),
          pending.then(result => result),
        ]);
        expect(first).toBe('deferred');
        expect(applyAttempts).toBe(1);
        nativeActivity = 'settled';
        for (const listener of helperChanges) listener();
      }
      await entered;
      expect(applyAttempts).toBe(observeNativeHelpers ? 2 : 1);
      const newerAuth = JSON.stringify({ auth_mode: 'chatgptAuthTokens', tokens: {
        access_token: 'newer-c-access', refresh_token: '', id_token: 'newer-c-id', account_id: 'provider-c',
      }, last_refresh: '2026-06-06T13:15:00.000Z' });
      await writeFile(authPath, newerAuth);
      finishNativeApply();
      const result = await pending;
      expect(helperChanges.size).toBe(0);
      if (observeNativeHelpers) expect(await settledNotice.promise).toBe('completed_at_boundary');
      expect(await readFile(authPath, 'utf8')).toBe(newerAuth);
      expect(result).toMatchObject({ applied: true, status: 'failed', reason: 'provider_account_auth_store_mismatch' });
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it.each([
    { mode: 'apply', resume: false },
    { mode: 'apply', resume: true },
    { mode: 'preflight', resume: true },
  ] as const)('prepares selected B auth and only requested state in $mode mode with resume=$resume without mutating A', async ({ mode, resume }) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-runtime-selection-preparation-'));
    try {
      const activeServerDir = join(root, 'server');
      const priorHome = join(resolveConnectedServiceHomeDir({
        activeServerDir, serviceId: CODEX_SERVICE_KEY, profileId: 'account-a', agentId: 'codex',
      }), 'codex-home');
      const targetHome = join(resolveConnectedServiceHomeDir({
        activeServerDir, serviceId: CODEX_SERVICE_KEY, profileId: 'account-b', agentId: 'codex',
      }), 'codex-home');
      const vendorResumeId = '11111111-2222-4333-8444-555555555555';
      const rolloutName = `rollout-2026-10-12T10-00-00-${vendorResumeId}.jsonl`;
      const retainedState = JSON.stringify({ type: 'session_meta', payload: { id: vendorResumeId, cwd: '/project' } }) + '\n';
      await mkdir(join(priorHome, 'sessions'), { recursive: true });
      await writeFile(join(priorHome, 'sessions', rolloutName), retainedState);
      await writeFile(join(priorHome, 'sessions', 'unrelated-session.jsonl'), 'unrelated-private-state');
      await writeFile(join(priorHome, 'auth.json'), 'account-a-native-auth');
      materializationRecord = buildConnectedServiceCredentialRecord({
        now: 1_000, serviceId: 'openai-codex', profileId: 'account-b', kind: 'oauth',
        oauth: { accessToken: 'account-b-access', refreshToken: 'account-b-refresh', idToken: 'account-b-id',
          scope: null, tokenType: null, providerAccountId: 'provider-account-b', providerEmail: null },
      });
      const api = qualifiedApiForRecord(materializationRecord);
      const previousBindings: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {
        [CODEX_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'account-a' },
      } };
      const normalizedBindings: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {
        [CODEX_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'account-b' },
      } };
      const result = await materializeSessionConnectedServiceRuntimeAuthSelection({
        credentials: { token: 'token', encryption: null }, api: api as unknown as ApiClient,
        activeServerDir, baseDir: join(root, 'materialized'), connectedAccountsOwner: purposeOwner,
        activatePurposeBindings: purposeOwner.activatePurposeBindings,
        processEnv: {}, accountSettings: accountSettingsParse({ connectedServicesProviderStateSharingSettingsV1: {
          v: 1, defaults: { configMode: 'isolated', stateMode: 'isolated' }, byAgentId: {}, acknowledgedRisksByAgentId: {},
        } }),
        registerSessionTranscriptSecrets: createSessionRunnerStandIn().registerSessionTranscriptSecrets,
        input: {
          mode, tracked: { trackingKey: legacyPidSessionTrackingKey(123), startedBy: 'daemon', happySessionId: 'retained-session', pid: 123, spawnOptions: {
            directory: '/project',
            runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: { backendMode: 'appServer', home: 'connectedService', homePath: priorHome } },
          }, ...(resume ? { vendorResumeId } : {}) },
          sessionId: 'retained-session', agentId: 'codex', serviceId: CODEX_SERVICE_KEY,
          previous: { source: 'connected', selection: 'profile', serviceId: CODEX_SERVICE_KEY, profileId: 'account-a', groupId: null },
          next: { source: 'connected', selection: 'profile', serviceId: CODEX_SERVICE_KEY, profileId: 'account-b', groupId: null },
          previousBindings, normalizedBindings,
        },
      });
      expect(result).toMatchObject({ targetMaterializedRoot: targetHome, targetMaterializedEnv: { CODEX_HOME: targetHome } });
      if (mode === 'apply') {
        if (resume) {
          expect(await readFile(join(targetHome, 'sessions', rolloutName), 'utf8')).toBe(retainedState);
        } else {
          await expect(readFile(join(targetHome, 'sessions', rolloutName))).rejects.toMatchObject({ code: 'ENOENT' });
        }
        expect(JSON.parse(await readFile(join(targetHome, 'auth.json'), 'utf8'))).toMatchObject({
          auth_mode: 'chatgptAuthTokens', tokens: { access_token: 'account-b-access', refresh_token: '', account_id: 'provider-account-b' },
        });
      } else {
        await expect(readFile(join(targetHome, 'auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(readFile(join(targetHome, 'sessions', rolloutName))).rejects.toMatchObject({ code: 'ENOENT' });
      }
      await expect(readFile(join(targetHome, 'sessions', 'unrelated-session.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readFile(join(priorHome, 'auth.json'), 'utf8')).toBe('account-a-native-auth');
      expect(await readFile(join(priorHome, 'sessions', rolloutName), 'utf8')).toBe(retainedState);
      expect(await readFile(join(priorHome, 'sessions', 'unrelated-session.jsonl'), 'utf8')).toBe('unrelated-private-state');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it('retains the admitted credential selection when permission changes during its authenticated read', async () => {
    const bindings: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {
      [CODEX_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'bob' },
    } };
    const record = buildConnectedServiceCredentialRecord({ now: 1_000, serviceId: 'openai-codex',
      profileId: 'bob', kind: 'oauth', oauth: { accessToken: 'bob-access', refreshToken: 'bob-refresh', idToken: null, scope: null, tokenType: null, providerAccountId: null, providerEmail: null } });
    const api = qualifiedApiForRecord(record);
    const credentialRead = vi.spyOn(axios, 'get').mockImplementation(async () => {
      return { status: 200, data: QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'bob' },
        authenticationModeId: 'oauth', revisionSemantics: 'revisioned', credentialRevision: CREDENTIAL_REVISION,
        configurationRevision: null, content: { t: 'plain', v: { v: 1, values: {
          accessToken: 'bob-access', refreshToken: 'bob-refresh',
        } } }, metadata: { scopes: [] },
      }) };
    });
    const params = {
      credentials: { token: 'bob-token', encryption: null }, api: api as unknown as ApiClient,
      input: { mode: 'apply', tracked: { trackingKey: legacyPidSessionTrackingKey(123), startedBy: 'daemon', happySessionId: 'bob-session', pid: 123 },
        sessionId: 'bob-session', agentId: 'codex', serviceId: CODEX_SERVICE_KEY,
        previous: null, next: { source: 'connected', selection: 'profile', serviceId: CODEX_SERVICE_KEY, profileId: 'bob', groupId: null },
        previousBindings: bindings, normalizedBindings: bindings,
      },
    } satisfies Parameters<typeof materializeSessionConnectedServiceRuntimeAuthSelection>[0];
    await expect(materializeSessionConnectedServiceRuntimeAuthSelection(params)).resolves.toMatchObject({ profileId: 'bob', credentialRevision: CREDENTIAL_REVISION,
      credential: { oauth: { accessToken: 'bob-access' } } });
    const refused = new Error('next credential acquisition refused');
    credentialRead.mockRejectedValueOnce(refused);
    await expect(materializeSessionConnectedServiceRuntimeAuthSelection(params)).rejects.toBe(refused);
  });

  it.each(['profile', 'group'] as const)('uses the exact Broker revision to prepare a running %s switch', async (kind) => {
    const serviceId = CODEX_SERVICE_KEY;
    const profileId = 'broker-backup';
    const groupId = 'broker-pool';
    const target = kind === 'profile'
      ? { source: 'connected' as const, selection: kind, profileId, groupId: null }
      : { source: 'connected' as const, selection: kind, profileId, groupId };
    const bindings: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {
      [serviceId]: kind === 'profile' ? { source: 'connected', selection: kind, profileId }
        : { source: 'connected', selection: kind, groupId },
    } };
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
      ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: profileId },
      authenticationModeId: 'oauth', revisionSemantics: 'revisioned', credentialRevision: CREDENTIAL_REVISION,
      configurationRevision: null, content: { t: 'plain', v: { pointer: 'home-pointer' } },
      metadata: { kind: 'oauth', secretLocation: 'broker', providerIdentity: { accountId: 'provider-account' } },
    }) });
    const result = await materializeSessionConnectedServiceRuntimeAuthSelection({
      credentials: { token: 'token', encryption: null },
      api: { getAccountEncryptionMode: async () => 'plain' } as unknown as ApiClient,
      input: { mode: 'preflight',
        tracked: { trackingKey: legacyPidSessionTrackingKey(123), startedBy: 'daemon', happySessionId: 'broker-session', pid: 123 },
        sessionId: 'broker-session', agentId: 'codex', serviceId,
        previous: null, next: { ...target, serviceId }, previousBindings: bindings, normalizedBindings: bindings,
      },
    });
    expect(result).toMatchObject({ profileId, credentialRevision: CREDENTIAL_REVISION, sourceProviderAccountId: 'provider-account' });
    expect(result).not.toHaveProperty('credential');
  });

  it('prepares the exact qualified credential revision for restart without a legacy native record', async () => {
    const serviceId = 'acme.plugin/novel-service';
    const bindings: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {
      [serviceId]: { source: 'connected', selection: 'profile', profileId: 'work' },
    } };
    const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(123), startedBy: 'daemon', happySessionId: 'qualified-session', pid: 123,
      spawnOptions: { directory: '/tmp/project', backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' }, connectedServices: bindings },
    };
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      expect(new URL(String(url)).pathname).toBe('/v4/connect/qualified/credential');
      return { status: 200, data: QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref: { service: { pluginId: 'acme.plugin', localId: 'novel-service' }, accountId: 'work' },
        authenticationModeId: 'personal-oauth', revisionSemantics: 'revisioned', credentialRevision: CREDENTIAL_REVISION,
        configurationRevision: null, content: { t: 'plain', v: { v: 1, values: { accessToken: 'selected', refreshToken: 'selected-refresh' } } }, metadata: { scopes: [], providerIdentity: { accountId: 'same-user', organizationId: 'selected-org' } },
      }) };
    });
    const result = await materializeSessionConnectedServiceRuntimeAuthSelection({
      credentials: { token: 'token', encryption: null },
      api: { getAccountEncryptionMode: async () => 'plain' } as unknown as ApiClient,
      input: { mode: 'apply', tracked, sessionId: 'qualified-session', agentId: 'codex', serviceId,
        previous: { source: 'connected', selection: 'profile', serviceId, profileId: 'work', groupId: null },
        next: { source: 'connected', selection: 'profile', serviceId, profileId: 'work', groupId: null },
        previousBindings: bindings, normalizedBindings: bindings,
      },
    });
    expect(result).toMatchObject({ serviceId, profileId: 'work', credentialRevision: CREDENTIAL_REVISION,
      sourceProviderAccountId: 'same-user', sourceProviderOrganizationId: 'selected-org' });
    expect(projectConnectedServiceRuntimeAuthTargetInput({ agentId: 'codex', materializedSelection: result, fallbackSelection: {} }).selection)
      .toMatchObject({ sourceProviderAccountId: 'same-user', sourceProviderOrganizationId: 'selected-org' });
    expect(result).not.toHaveProperty('credential');
  });

  it("prepares no private home for the owner's own switch of an Agent that has one only for other people", async () => {
    const serviceId = 'happier.agent.cursor/cursor-account';
    const bindings: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {
      [serviceId]: { source: 'connected', selection: 'profile', profileId: 'work' } } };
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
      ref: { service: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' }, accountId: 'work' },
      authenticationModeId: 'api-key', revisionSemantics: 'revisioned', credentialRevision: CREDENTIAL_REVISION,
      configurationRevision: null, content: { t: 'plain', v: { v: 1, values: { apiKey: 'fixture-key' } } }, metadata: { scopes: [] } }) });
    const selection = { source: 'connected' as const, selection: 'profile' as const, serviceId, profileId: 'work', groupId: null };
    await expect(materializeSessionConnectedServiceRuntimeAuthSelection({
      credentials: { token: 'token', encryption: null },
      api: { getAccountEncryptionMode: async () => 'plain' } as unknown as ApiClient,
      activeServerDir: '/unused/server', baseDir: '/unused/materialized', allowNativeAccountState: true,
      connectedAccountsOwner: purposeOwner,
      activatePurposeBindings: () => { throw new Error('This switch opens no home'); },
      input: { mode: 'apply', tracked: null, sessionId: 'owner-switch', agentId: 'cursor', serviceId,
        previous: selection, next: selection, previousBindings: bindings, normalizedBindings: bindings },
    })).resolves.toMatchObject({ serviceId, profileId: 'work' });
  });

  it.each(['device', 'oauth', 'manual'])('preserves the exact native credential contract for %s mode', async (authenticationModeId) => {
    const credentialRevision = CREDENTIAL_REVISION;
    const bindings: ConnectedServiceBindingsV2 = {
      v: 2,
      bindingsByServiceId: {
        [CODEX_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'work' },
      },
    };
    const tracked = {
      trackingKey: legacyPidSessionTrackingKey(123), startedBy: 'daemon',
      happySessionId: 'sess_revision',
      pid: 123,
      spawnOptions: {
        directory: '/tmp/project',
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
        connectedServices: bindings,
        environmentVariables: {},
      },
    } as TrackedSession;
    const credential = { v: 1 as const, values: { accessToken: 'access', refreshToken: 'refresh', providerAccountId: 'acct-work' } };
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      expect(new URL(String(url)).pathname).toBe('/v4/connect/qualified/credential');
      return { status: 200, data: QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' },
        authenticationModeId, revisionSemantics: 'revisioned', credentialRevision,
        configurationRevision: null, content: { t: 'plain', v: credential }, metadata: { scopes: [], providerIdentity: { accountId: 'same-user', organizationId: 'selected-org' } },
      }) };
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => { throw new Error('V2 credential read forbidden'); }),
      getConnectedServiceCredentialSealed: vi.fn(async () => { throw new Error('V2 credential read forbidden'); }),
    };

    const credentials = {
      token: 'token',
      encryption: null,
    } satisfies StoredCredentials;

    const pendingSelection = materializeSessionConnectedServiceRuntimeAuthSelection({
      credentials,
      api: api as unknown as ApiClient,
      input: {
        mode: 'apply',
        tracked,
        sessionId: 'sess_revision',
        agentId: 'codex',
        serviceId: CODEX_SERVICE_KEY,
        previous: { source: 'connected', selection: 'profile', serviceId: CODEX_SERVICE_KEY, profileId: 'work', groupId: null },
        next: { source: 'connected', selection: 'profile', serviceId: CODEX_SERVICE_KEY, profileId: 'work', groupId: null },
        previousBindings: bindings,
        normalizedBindings: bindings,
      },
    });

    const selection = await pendingSelection;
    expect(selection).toMatchObject({ credential: {
      kind: 'oauth', serviceId: 'openai-codex', profileId: 'work',
      oauth: { accessToken: 'access', refreshToken: 'refresh', raw: {
        happierQualifiedConnectedAccountCredentialV1: {
          authenticationModeId, payload: credential,
        },
      } },
    }, credentialRevision });
    expect(selection).not.toHaveProperty('targetMaterializedRoot');
  });

  it('preserves group fallback profile and generation from the current session selection env', async () => {
    const record = buildConnectedServiceCredentialRecord({
      now: 1_000,
      serviceId: 'anthropic',
      profileId: 'backup',
      kind: 'token',
      token: {
        token: 'sk-ant',
        providerAccountId: null,
        providerEmail: null,
      },
    });
    const api = qualifiedApiForRecord(record);
    const credentials: Credentials = {
      token: 'token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    };
    const previousBindings: ConnectedServiceBindingsV2 = {
      v: 2,
      bindingsByServiceId: {
        [ANTHROPIC_SERVICE_KEY]: { source: 'connected', selection: 'group', groupId: 'work', profileId: 'primary' },
      },
    };
    const tracked: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(123), startedBy: 'daemon',
      happySessionId: 'sess_1',
      pid: 123,
      spawnOptions: {
        directory: '/tmp/project',
        backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
        connectedServices: previousBindings,
        environmentVariables: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([
            {
              kind: 'group',
              serviceId: ANTHROPIC_SERVICE_KEY,
              groupId: 'work',
              activeProfileId: 'primary',
              fallbackProfileId: 'fallback',
              generation: 7,
            },
          ]),
        },
      },
    };

    const normalizedBindings = {
      v: 2,
      bindingsByServiceId: {
        [ANTHROPIC_SERVICE_KEY]: { source: 'connected', selection: 'group', groupId: 'work', profileId: 'backup' },
      },
    } as const;

    await expect(materializeSessionConnectedServiceRuntimeAuthSelection({
      credentials,
      api: api as unknown as ApiClient,
      input: {
        mode: 'apply',
        tracked,
        sessionId: 'sess_1',
        agentId: 'claude',
        serviceId: ANTHROPIC_SERVICE_KEY,
        previous: {
          source: 'connected',
          selection: 'group',
          serviceId: ANTHROPIC_SERVICE_KEY,
          profileId: 'primary',
          groupId: 'work',
        },
        next: {
          source: 'connected',
          selection: 'group',
          serviceId: ANTHROPIC_SERVICE_KEY,
          profileId: 'backup',
          groupId: 'work',
        },
        previousBindings,
        normalizedBindings,
      },
    })).resolves.toMatchObject({
      serviceId: ANTHROPIC_SERVICE_KEY,
      profileId: 'backup',
      groupId: 'work',
      activeProfileId: 'backup',
      fallbackProfileId: 'fallback',
      generation: 7,
      credential: expect.objectContaining({ serviceId: record.serviceId, profileId: record.profileId, kind: record.kind }),
    });
  });

  it('uses group metadata active profile when the normalized group binding omits optional profileId', async () => {
    const record = buildConnectedServiceCredentialRecord({
      now: 1_000,
      serviceId: 'anthropic',
      profileId: 'backup',
      kind: 'token',
      token: {
        token: 'sk-ant',
        providerAccountId: null,
        providerEmail: null,
      },
    });
    const api = qualifiedApiForRecord(record);
    const credentials: Credentials = {
      token: 'token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    };
    const previousBindings: ConnectedServiceBindingsV2 = {
      v: 2,
      bindingsByServiceId: {
        [ANTHROPIC_SERVICE_KEY]: { source: 'connected', selection: 'group', groupId: 'work', profileId: 'primary' },
      },
    };
    const tracked: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(123), startedBy: 'daemon',
      happySessionId: 'sess_1',
      pid: 123,
      spawnOptions: {
        directory: '/tmp/project',
        backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
        connectedServices: previousBindings,
        environmentVariables: {},
      },
    };
    const normalizedBindings = {
      v: 2,
      bindingsByServiceId: {
        [ANTHROPIC_SERVICE_KEY]: { source: 'connected', selection: 'group', groupId: 'work' },
      },
    } as const;

    await expect(materializeSessionConnectedServiceRuntimeAuthSelection({
      credentials,
      api: api as unknown as ApiClient,
      input: {
        mode: 'apply',
        tracked,
        sessionId: 'sess_1',
        agentId: 'claude',
        serviceId: ANTHROPIC_SERVICE_KEY,
        previous: {
          source: 'connected',
          selection: 'group',
          serviceId: ANTHROPIC_SERVICE_KEY,
          profileId: 'primary',
          groupId: 'work',
        },
        next: {
          source: 'connected',
          selection: 'group',
          serviceId: ANTHROPIC_SERVICE_KEY,
          profileId: null,
          groupId: 'work',
        },
        previousBindings,
        normalizedBindings,
        groupMetadata: {
          groupId: 'work',
          activeProfileId: 'backup',
          fallbackProfileId: 'fallback',
          generation: 8,
        },
      },
    })).resolves.toMatchObject({
      serviceId: ANTHROPIC_SERVICE_KEY,
      profileId: 'backup',
      groupId: 'work',
      activeProfileId: 'backup',
      fallbackProfileId: 'fallback',
      generation: 8,
      credential: expect.objectContaining({ serviceId: record.serviceId, profileId: record.profileId, kind: record.kind }),
    });
    expect(api.getConnectedServiceCredentialPlain).not.toHaveBeenCalled();
  });

  it('uses the previous child group active profile when unchanged group rematerialization omits profileId', async () => {
    const record = buildConnectedServiceCredentialRecord({
      now: 1_000,
      serviceId: 'anthropic',
      profileId: 'primary',
      kind: 'token',
      token: {
        token: 'sk-ant',
        providerAccountId: null,
        providerEmail: null,
      },
    });
    const api = qualifiedApiForRecord(record);
    const credentials: Credentials = {
      token: 'token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    };
    const previousBindings: ConnectedServiceBindingsV2 = {
      v: 2,
      bindingsByServiceId: {
        [ANTHROPIC_SERVICE_KEY]: { source: 'connected', selection: 'group', groupId: 'work' },
      },
    };
    const tracked: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(123), startedBy: 'daemon',
      happySessionId: 'sess_1',
      pid: 123,
      spawnOptions: {
        directory: '/tmp/project',
        backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
        connectedServices: previousBindings,
        environmentVariables: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([
            {
              kind: 'group',
              serviceId: ANTHROPIC_SERVICE_KEY,
              groupId: 'work',
              activeProfileId: 'primary',
              fallbackProfileId: 'fallback',
              generation: 7,
            },
          ]),
        },
      },
    };
    const normalizedBindings = {
      v: 2,
      bindingsByServiceId: {
        [ANTHROPIC_SERVICE_KEY]: { source: 'connected', selection: 'group', groupId: 'work' },
      },
    } as const;

    await expect(materializeSessionConnectedServiceRuntimeAuthSelection({
      credentials,
      api: api as unknown as ApiClient,
      input: {
        mode: 'apply',
        tracked,
        sessionId: 'sess_1',
        agentId: 'claude',
        serviceId: ANTHROPIC_SERVICE_KEY,
        previous: {
          source: 'connected',
          selection: 'group',
          serviceId: ANTHROPIC_SERVICE_KEY,
          profileId: null,
          groupId: 'work',
        },
        next: {
          source: 'connected',
          selection: 'group',
          serviceId: ANTHROPIC_SERVICE_KEY,
          profileId: null,
          groupId: 'work',
        },
        previousBindings,
        normalizedBindings,
      },
    })).resolves.toMatchObject({
      serviceId: ANTHROPIC_SERVICE_KEY,
      profileId: 'primary',
      groupId: 'work',
      activeProfileId: 'primary',
      fallbackProfileId: 'fallback',
      generation: 7,
      credential: expect.objectContaining({ serviceId: record.serviceId, profileId: record.profileId, kind: record.kind }),
    });
  });

  it('prefers authoritative group metadata over stale current session selection env', async () => {
    const record = buildConnectedServiceCredentialRecord({
      now: 1_000,
      serviceId: 'anthropic',
      profileId: 'backup',
      kind: 'token',
      token: {
        token: 'sk-ant',
        providerAccountId: null,
        providerEmail: null,
      },
    });
    const api = qualifiedApiForRecord(record);
    const credentials: Credentials = {
      token: 'token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    };
    const previousBindings: ConnectedServiceBindingsV2 = {
      v: 2,
      bindingsByServiceId: {
        [ANTHROPIC_SERVICE_KEY]: { source: 'connected', selection: 'group', groupId: 'work', profileId: 'primary' },
      },
    };
    const tracked: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(123), startedBy: 'daemon',
      happySessionId: 'sess_1',
      pid: 123,
      spawnOptions: {
        directory: '/tmp/project',
        backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
        connectedServices: previousBindings,
        environmentVariables: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([
            {
              kind: 'group',
              serviceId: ANTHROPIC_SERVICE_KEY,
              groupId: 'work',
              activeProfileId: 'primary',
              fallbackProfileId: 'stale-fallback',
              generation: 7,
            },
          ]),
        },
      },
    };
    const normalizedBindings = {
      v: 2,
      bindingsByServiceId: {
        [ANTHROPIC_SERVICE_KEY]: { source: 'connected', selection: 'group', groupId: 'work', profileId: 'backup' },
      },
    } as const;

    await expect(materializeSessionConnectedServiceRuntimeAuthSelection({
      credentials,
      api: api as unknown as ApiClient,
      input: {
        mode: 'apply',
        tracked,
        sessionId: 'sess_1',
        agentId: 'claude',
        serviceId: ANTHROPIC_SERVICE_KEY,
        previous: {
          source: 'connected',
          selection: 'group',
          serviceId: ANTHROPIC_SERVICE_KEY,
          profileId: 'primary',
          groupId: 'work',
        },
        next: {
          source: 'connected',
          selection: 'group',
          serviceId: ANTHROPIC_SERVICE_KEY,
          profileId: 'backup',
          groupId: 'work',
        },
        previousBindings,
        normalizedBindings,
        groupMetadata: {
          groupId: 'work',
          activeProfileId: 'backup',
          fallbackProfileId: 'fresh-fallback',
          generation: 8,
        },
      },
    })).resolves.toMatchObject({
      serviceId: ANTHROPIC_SERVICE_KEY,
      profileId: 'backup',
      groupId: 'work',
      activeProfileId: 'backup',
      fallbackProfileId: 'fresh-fallback',
      generation: 8,
      credential: expect.objectContaining({ serviceId: record.serviceId, profileId: record.profileId, kind: record.kind }),
    });
  });

  it('preflights the canonical Claude group target without native writes or ambient auth propagation', async () => {
    const record = buildConnectedServiceCredentialRecord({
      now: 1_000,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: 2_000,
      oauth: {
        accessToken: 'selected-access-placeholder',
        refreshToken: 'selected-refresh-placeholder',
        idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'provider-account',
        providerEmail: null,
      },
    });
    const api = qualifiedApiForRecord(record);
    const credentials: Credentials = {
      token: 'token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    };
    const previousBindings: ConnectedServiceBindingsV2 = {
      v: 2,
      bindingsByServiceId: {
        [CLAUDE_SUBSCRIPTION_SERVICE_KEY]: {
          source: 'connected',
          selection: 'group',
          groupId: 'work',
          profileId: 'primary',
        },
      },
    };
    const normalizedBindings: ConnectedServiceBindingsV2 = {
      v: 2,
      bindingsByServiceId: {
        [CLAUDE_SUBSCRIPTION_SERVICE_KEY]: {
          source: 'connected',
          selection: 'group',
          groupId: 'work',
          profileId: 'backup',
        },
      },
    };
    const tracked: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(123), startedBy: 'daemon',
      happySessionId: 'sess_1',
      pid: 123,
      spawnOptions: {
        directory: '/tmp/project',
        backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
        connectedServices: previousBindings,
        environmentVariables: {
          CLAUDE_CODE_OAUTH_TOKEN: 'ambient-token-must-not-propagate',
          CLAUDE_CODE_SETUP_TOKEN: 'ambient-setup-must-not-propagate',
        },
      },
    };

    const root = await mkdtemp(join(tmpdir(), 'happier-preflight-group-selection-'));
    const activeServerDir = join(root, 'server');
    const params = {
      credentials,
      api: api as unknown as ApiClient,
      activeServerDir,
      connectedAccountsOwner: purposeOwner,
      activatePurposeBindings: purposeOwner.activatePurposeBindings,
      input: {
        mode: 'preflight',
        tracked,
        sessionId: 'sess_1',
        agentId: 'claude',
        serviceId: CLAUDE_SUBSCRIPTION_SERVICE_KEY,
        previous: {
          source: 'connected',
          selection: 'group',
          serviceId: CLAUDE_SUBSCRIPTION_SERVICE_KEY,
          profileId: 'primary',
          groupId: 'work',
        },
        next: {
          source: 'connected',
          selection: 'group',
          serviceId: CLAUDE_SUBSCRIPTION_SERVICE_KEY,
          profileId: 'backup',
          groupId: 'work',
        },
        previousBindings,
        normalizedBindings,
        groupMetadata: {
          groupId: 'work',
          activeProfileId: 'backup',
          fallbackProfileId: 'fallback',
          generation: 3,
        },
      },
      accountSettings: null,
      processEnv: {
        CLAUDE_CODE_OAUTH_TOKEN: 'ambient-token-must-not-propagate',
        CLAUDE_CODE_SETUP_TOKEN: 'ambient-setup-must-not-propagate',
      },
    } satisfies Parameters<typeof materializeSessionConnectedServiceRuntimeAuthSelection>[0] & {
      activeServerDir?: string;
    };

    const incumbentSnapshot = resolveQualifiedPurposeBindingSnapshotForAgentSpawn({ agentId: 'claude',
      contributions: runtimeFixture.registry.contributes, bindings: { v: 2, bindingsByServiceId: {
        [CLAUDE_SUBSCRIPTION_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'incumbent' },
      } } })!;
    const incumbentLease = purposeOwner.activateSessionPurposeBindings({ sessionId: 'sess_1',
      purposes: incumbentSnapshot.purposes, bindings: incumbentSnapshot.bindings });
    try {
      const result = await materializeSessionConnectedServiceRuntimeAuthSelection(params);
      const selectedSnapshot = resolveQualifiedPurposeBindingSnapshotForAgentSpawn({ agentId: 'claude',
        contributions: runtimeFixture.registry.contributes, bindings: normalizedBindings })!;
      const entry = await runtimeFixture.registry.acquireAgentCatalogEntry!('claude');
      const nativeHome = (await entry!.getConnectedServiceStateSharingDescriptor!())!.nativeHome!;
      const expectedTarget = resolveConnectedServiceNativeHomeTarget({ agentId: 'claude', activeServerDir,
        nativeHome, snapshot: selectedSnapshot });
      expect(result).toMatchObject({
        serviceId: CLAUDE_SUBSCRIPTION_SERVICE_KEY,
        profileId: 'backup',
        groupId: 'work',
        activeProfileId: 'backup',
        fallbackProfileId: 'fallback',
        generation: 3,
        credential: expect.objectContaining({ serviceId: record.serviceId, profileId: record.profileId, kind: record.kind }),
        targetMaterializedRoot: expectedTarget,
        targetMaterializedEnv: { [nativeHome.environmentKey]: expectedTarget },
      });
      await expect(readFile(join(expectedTarget!, '.credentials.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(incumbentLease.isCurrent()).toBe(true);
      const scope = incumbentSnapshot.fileMaterializationPurposes![0]!;
      await expect(purposeOwner.getBinding({ ...scope, sessionId: 'sess_1', signal: new AbortController().signal }))
        .resolves.toMatchObject({ account: { accountId: 'incumbent' } });
      expect(normalizedBindings.bindingsByServiceId[CLAUDE_SUBSCRIPTION_SERVICE_KEY]).toEqual({
        source: 'connected', selection: 'group', groupId: 'work', profileId: 'backup',
      });
    } finally {
      incumbentLease.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
});
