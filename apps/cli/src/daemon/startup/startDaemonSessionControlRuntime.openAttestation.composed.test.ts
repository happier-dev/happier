import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { createExecutionRunHelperObserver } from '@/agent/runtime/identity/metadata/executionRunHelperObservation';
import { createHostSubagentStore } from '@/session/subagents/hostSubagentStore';
import { createPluginSubagentsService } from '@/session/subagents/pluginSubagentsService';
import { writeSessionOwnerRuntimeFacts } from '@/agent/runtime/identity/metadata/ownerRuntimeFacts';
import { SESSION_AGENT_ACTIVITY_ENTRY_TITLE_MAX } from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityEntryV1';
import { buildAgentResumeStateMissingDiagnostic } from '@happier-dev/plugin-sdk/agents/runtime';
import { mkdir, writeFile } from 'node:fs/promises';
import { deriveLinkFromHostedMetadata, readProviderSessionIdSessionState } from '@happier-dev/agents';
import { createCodexAgentRuntime } from '../../../../../packages/plugins/codex/src/agent/runtime/engine';
import { withCodexNativeAttachFixture } from '../../../../../packages/plugins/codex/src/agent/runtime/appServer/runtime.nativeAttach.test-support';
import { PLUGIN_MANIFEST as CODEX_MANIFEST } from '../../../../../packages/plugins/codex/src/manifest';
import { ingestPluginManifestV2 } from '@happier-dev/protocol';
import { withHostSessionRuntimeIdentityPublication } from '@/agent/runtime/identity/publication/withHostSession';
import { subscribeSessionRuntimePublicationToMetadata } from '@/agent/runtime/identity/metadata/subscription';
import { createCliRuntimeSessionStateBridge } from '@/agent/runtime/state/bridge';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { Metadata } from '@/api/types';
import type { AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentExternalSessionsContribution } from '@happier-dev/plugin-sdk/sessions/external';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createExternalActionAuthorizedRequestHeaders } from '@/api/externalActionExecutionAuthorization';
import { createExternalContributionFixtures, createLease, createNativeAgentRuntimeSessionPlanFixture, createNativeSessionClientTestPort,
  createSessionHostServiceOwners } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession.composed.testkit';
import { AgentRuntimeDaemonSessionOpenRequestV1Schema } from '@/agent/runtime/session/process/agentRuntimeRunnerProtocol';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { hostedSessionFixture } from '@/daemon/testkit/hostedSession.testkit';
import { join } from 'node:path';
import { ChildProcess } from 'node:child_process';
import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import nacl from 'tweetnacl';
import { SessionMetadataTuplePatchV1Schema, SessionMetadataTuplePatchSuccessV1Schema } from '@happier-dev/protocol';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { decryptStoredSessionPayload, tryOpenSessionOwnerMetadata } from '@/session/transport/encryption/sessionEncryptionContext';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { readRequesterActionChoices } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { reloadConfiguration } from '@/configuration';
import { bindRequesterSessionCredentialScope } from '@/persistence';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { readKeptScopedSession, removeSessionMarker, writeSessionMarker } from '@/daemon/sessionRegistry';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { createDeferred } from '@/testkit/async/deferred';
import turnHttp from '@/api/client/credentialAxios';
import { createSessionStartupProjectSpawn } from '@/session/actions/lifecycle/sessionStartupProjectOperation';
import { settleCommittedSessionLaunchFailure } from '@/session/services/settleCommittedSessionLaunchFailure';
import { SessionTurnMutationV1Schema, type SessionTurnMutationV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { readSessionCapabilitySelectionFromMetadataV1, writeSessionCapabilitySelectionToMetadataV1 } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';
import { normalizeAvailableCommands, publishSlashCommandsToMetadata } from '@/agent/acp/commands/publishSlashCommands';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import type { AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { createFxConfigOptionsFixture } from '@/agent/acp/testkit/fxConfigOptionsFixture';
import { readSessionMetadataTupleWriterSnapshot, updateSessionMetadataEnvelopeTupleWithRetry, updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';

const boundary = vi.hoisted(() => ({ control: null as unknown }));
// Substitute only the OS listener; retain the actual startup and private dispatcher.
vi.mock('@/daemon/controlServer', async original => {
  const actual = await original<typeof import('@/daemon/controlServer')>();
  return { ...actual, startDaemonControlServer: async (input: Parameters<typeof actual.startDaemonControlServer>[0]) => {
    boundary.control = input;
    const app = actual.createDaemonControlApp(input);
    return { port: 46312, stop: async () => { await app.close(); } };
  } };
});

it('settles native-open exit from the captured runner cause while Home exit publication is pending', async () => {
  const fixture = await createInstalledProjectAgentDaemonFixture(
    () => boundary.control as Parameters<typeof startDaemonControlServer>[0]);
  const { tracked, sessionId, daemon } = fixture;
  const publication = createDeferred<void>();
  const requestedPublication = createDeferred<void>();
  // Home HTTP is an external boundary; the actual exit owner retains its cause
  // before this publication and resource retirement have completed.
  vi.spyOn(axios, 'get').mockImplementation(async () => {
    requestedPublication.resolve();
    await publication.promise;
    throw new Error('Home unavailable');
  });
  tracked.childProcess = new ChildProcess();
  const controller = new AbortController();
  const opened = daemon.awaitAgentSessionOpen({ sessionId, timeoutMs: null, signal: controller.signal });
  Object.defineProperty(tracked.childProcess, 'exitCode', { value: 1 });
  const exiting = daemon.onChildExited(tracked.pid, { reason: 'process-exited', code: 1, signal: null,
    failureCause: { code: 'agent_startup_failed', phase: 'client_start', failureReason: 'unclassified_provider_error' } });
  try {
    await requestedPublication.promise;
    expect(await Promise.race([opened,
      new Promise(resolve => setImmediate(() => resolve('still waiting'))),
    ])).toMatchObject({ status: 'runner_exited', code: 'agent_startup_failed' });
  } finally {
    controller.abort();
    publication.resolve();
    await opened.catch(() => undefined);
    await exiting;
  }
});

it.each([
  { label: 'exit code', exit: { code: 23, signal: null } },
  { label: 'signal', exit: { code: null, signal: 'SIGKILL' } },
  { label: 'classified stderr', exit: { code: 1, signal: null }, tail: 'Authentication failed', phase: 'authentication', reason: 'authentication_required' },
  { label: 'unclassified stderr', exit: { code: 1, signal: null }, tail: 'Native initialization refused', phase: 'client_start', reason: 'unclassified_provider_error' },
] as const)('publishes the tracked native startup exit ($label) on the committed Session turn', async ({ exit: childExit, ...input }) => {
  const fixture = await createInstalledProjectAgentDaemonFixture(
    () => boundary.control as Parameters<typeof startDaemonControlServer>[0]);
  const { tracked, sessionId, daemon } = fixture;
  vi.spyOn(axios, 'get').mockRejectedValue(new Error('Home diagnostic unavailable'));
  const mutations: SessionTurnMutationV1[] = [];
  vi.spyOn(turnHttp, 'post').mockImplementation(async (url, body) => {
    expect(String(url)).toMatch(new RegExp('/v1/sessions/' + sessionId + '/turns/mutations$'));
    const mutation = SessionTurnMutationV1Schema.parse(body);
    mutations.push(mutation);
    const { v, mutationId, sessionId: addressedSession, action, observedAt } = mutation;
    return { status: 200, data: { receipt: { v, mutationId, sessionId: addressedSession, action,
      observedAt, ...('turnId' in mutation ? { turnId: mutation.turnId } : {}), decision: 'applied', appliedAt: observedAt } } };
  });
  const observationStarted = createDeferred<void>();
  const controller = new AbortController();
  const spawn = createSessionStartupProjectSpawn({
    context: { signal: controller.signal },
    spawnSession: async () => ({ type: 'success', sessionId }),
    stopSession: async () => true,
    awaitAgentSessionOpen: input => {
      const observed = daemon.awaitAgentSessionOpen(input);
      observationStarted.resolve();
      return observed;
    },
  });
  // This child already registered its Session. Inject only the OS exit observation and its stderr.
  tracked.agentRuntimeDaemonServiceAuthorityFilePath = join(fixture.f.directory, 'pending-open-authority.json');
  tracked.childProcess = new ChildProcess();
  const result = spawn({ directory: fixture.cwd, existingSessionId: sessionId });
  try {
    await observationStarted.promise;
    Object.defineProperties(tracked.childProcess, {
      exitCode: { value: childExit.code },
      signalCode: { value: childExit.signal },
    });
    const childDiagnostic = 'isolated startup diagnostic';
    await daemon.onChildExited(tracked.pid, { reason: 'process-exited', ...childExit,
      ...('tail' in input ? { stderrTail: 'early noise\n'.repeat(300) + input.tail + '\n' + childDiagnostic
        + '\napi_key=synthetic-private-exit-token' } : {}) });
    const failure = await result;
    if (failure.type !== 'error') throw new Error('Expected a failure after the runner exited');
    expect(failure.errorDetail).toMatchObject({ kind: 'launch_error', code: 'agent_startup_failed', childExit });
    if ('tail' in input) {
      expect(failure.errorDetail).toMatchObject({ failureCause: {
        phase: input.phase, failureReason: input.reason, providerErrorCode: childExit.code,
        providerErrorMessage: expect.stringContaining(input.tail),
      } });
      if (failure.errorDetail?.kind !== 'launch_error') throw new Error('Expected a launch error');
      const message = failure.errorDetail.failureCause?.providerErrorMessage ?? '';
      expect(message).toContain(childDiagnostic);
      expect(Buffer.byteLength(message)).toBeLessThanOrEqual(2048);
      expect(JSON.stringify(failure)).not.toContain('synthetic-private-exit-token');
    }

    await settleCommittedSessionLaunchFailure({ token: 'fixture-token', sessionId, failure });
    const cause = {
      providerErrorCode: childExit.code ?? childExit.signal,
      ...('tail' in input ? { phase: input.phase, failureReason: input.reason } : { phase: 'client_start' }),
    };
    expect(mutations).toContainEqual(expect.objectContaining({ action: 'fail', sessionId,
      issue: expect.objectContaining({ failureCause: expect.objectContaining(cause) }),
    }));
    if ('tail' in input) {
      const mutation = mutations.find(event => event.action === 'fail');
      expect(mutation?.issue.failureCause?.providerErrorMessage).toBeUndefined();
      expect(JSON.stringify(mutations)).not.toContain(childDiagnostic);
    }
  } finally {
    controller.abort();
    await result.catch(() => undefined);
  }
});

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); reloadConfiguration(); });

it('wakes the native-open observer from a committed attestation through production daemon dispatch', async () => {
  const fixture = await createInstalledProjectAgentDaemonFixture(
    () => boundary.control as Parameters<typeof startDaemonControlServer>[0]);
  const { tracked, runner, retainedAgent, sessionId, daemon } = fixture;
  const authorityPath = join(fixture.f.directory, 'open-authority.json');
  tracked.agentRuntimeDaemonServiceAuthorityFilePath = authorityPath;
  await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: tracked.pid, happySessionId: sessionId,
    startedBy: 'daemon', processStartTimeMs: runner.processStartTimeMs, processCommandHash: runner.processCommandHash,
    runnerAgentSourceCustodyV1: retainedAgent.sourceCustody, agentRuntimeDaemonServiceAuthorityFilePath: authorityPath });
  // The commit must wake its observer within this event-loop turn.
  const controller = new AbortController();
  const opened = daemon.awaitAgentSessionOpen({ sessionId, timeoutMs: null, signal: controller.signal });
  const request = { kind: 'create' as const, sessionId, cwd: fixture.cwd };
  try {
    expect(await fixture.dispatch({ kind: 'session.open.attest', requestId: 'open-attestation', phase: 'commit', request,
      providerSessionId: 'provider-child' })).toMatchObject({ ok: true });
    expect(await Promise.race([opened,
      new Promise(resolve => setImmediate(() => resolve('still waiting'))),
    ])).toEqual({ status: 'opened', request });
  } finally {
    controller.abort();
    await opened.catch(() => undefined);
  }
});

it("serves a scoped Session's runner the custom Agent launch this daemon admitted for it, and no requester's facts", async () => {
  const fixture = await createInstalledProjectAgentDaemonFixture(
    () => boundary.control as Parameters<typeof startDaemonControlServer>[0]);
  const { tracked } = fixture;
  // Another person's sealed start: they have no runtime on this Machine, only the start it admitted for them.
  tracked.requesterSessionRuntimeContext = undefined;
  tracked.scopedSessionRequester = { attribution: tracked.requesterWorkAttributionV1!, homeServerIdentityId: 'srv_installed_project_fixture' };
  const readLaunch = () => fixture.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'configured_acp_launch' } });
  expect(await readLaunch()).toMatchObject({ ok: false, error: { code: 'requester_admitted_facts_unavailable' } });
  const material = { command: '/opt/their-acp', args: ['acp'], env: {}, launchEnv: { THEIR_KEY: 'their-secret' } };
  tracked.runnerAgentInvocationContext = { ...tracked.runnerAgentInvocationContext!,
    configuredAcpLaunch: { definitionId: 'their-agent', material } };
  expect(await readLaunch()).toEqual({ ok: true, result: { kind: 'admitted_facts',
    facts: { kind: 'configured_acp_launch', definitionId: 'their-agent', material } } });
  // Beside the computer's sign-in it runs on, the launch is the only fact a scoped Session's runner reads here.
  expect(await fixture.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'session_home' } }))
    .toMatchObject({ ok: false, error: { code: 'requester_admitted_facts_unavailable' } });
  // A Session that ended here no longer has a launch to serve.
  fixture.trackedSessionsByKey.delete(tracked.trackingKey);
  expect(await readLaunch()).toMatchObject({ ok: false, error: { code: 'requester_admitted_facts_unavailable' } });
});

it.each([
  ['a guest without a sign-in here', false], ['a guest with Full access', true],
] as const)("serves the runner of %s the sign-in this computer has now, and only while its Session runs", async (_name, ownSignIn) => {
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'custodian', sid: 'computer-sign-in' })).toString('base64url')}.current`;
  const fixture = await createInstalledProjectAgentDaemonFixture(
    () => boundary.control as Parameters<typeof startDaemonControlServer>[0], undefined, undefined, undefined, undefined,
    { credentials: { token, encryption: null } });
  const { tracked } = fixture;
  const readSignIn = (executionRunSnapshotId?: string) =>
    fixture.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'machine_sign_in' } }, executionRunSnapshotId);
  const refused = { ok: false, error: { code: 'requester_admitted_facts_unavailable' } };
  // A Session with an ordinary sign-in of its person never gets the computer's.
  tracked.scopedSessionRequester = undefined;
  expect(await readSignIn()).toMatchObject(refused);

  tracked.scopedSessionRequester = { attribution: tracked.requesterWorkAttributionV1!, homeServerIdentityId: 'srv_installed_project_fixture' };
  if (!ownSignIn) tracked.requesterSessionRuntimeContext = undefined;
  expect(await readSignIn()).toEqual({ ok: true, result: { kind: 'admitted_facts', facts: { kind: 'machine_sign_in', token } } });
  fixture.trackedSessionsByKey.delete(tracked.trackingKey);
  expect(await readSignIn()).toMatchObject(refused);
});

it("serves a guest Session's runner the key of its Discussion, or why it can't be read now", async () => {
  const fixture = await createInstalledProjectAgentDaemonFixture(
    () => boundary.control as Parameters<typeof startDaemonControlServer>[0]);
  const { tracked } = fixture;
  const discussionId = `discussion-${'d'.repeat(64)}`;
  const readKey = (id = discussionId) =>
    fixture.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'guest_session_discussion_key', discussionId: id } });
  // A Session with an ordinary sign-in of its person opens the key itself.
  expect(await readKey()).toMatchObject({ ok: false, error: { code: 'requester_admitted_facts_unavailable' } });
  const requester = { attribution: tracked.requesterWorkAttributionV1!, homeServerIdentityId: 'srv_installed_project_fixture' };
  tracked.requesterSessionRuntimeContext = undefined;
  // The Home isn't asked without the start it signed, and says nothing about the key.
  tracked.scopedSessionRequester = requester;
  expect(await readKey()).toMatchObject({ ok: false, error: { code: 'server_unreachable', retryable: true } });
  const dataKey = Buffer.alloc(32, 7).toString('base64');
  tracked.scopedSessionRequester = { ...requester, startValues: { discussion: { discussionId, dataKey } } };
  expect(await readKey()).toEqual({ ok: true, result: { kind: 'admitted_facts', facts: { kind: 'guest_session_discussion_key', dataKey } } });
  expect(await readKey(`discussion-${'e'.repeat(64)}`)).toMatchObject({ ok: false, error: { code: 'server_unreachable' } });
});

it('reports failed protected provider identity persistence to the explicit attestation waiter', async () => {
  const fixture = await createInstalledProjectAgentDaemonFixture(
    () => boundary.control as Parameters<typeof startDaemonControlServer>[0]);
  const { tracked, runner, retainedAgent, sessionId, daemon } = fixture;
  const authorityPath = join(fixture.f.directory, 'open-authority.json');
  tracked.agentRuntimeDaemonServiceAuthorityFilePath = authorityPath;
  tracked.hostedSession = hostedSessionFixture();
  await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: tracked.pid, happySessionId: sessionId,
    startedBy: 'daemon', processStartTimeMs: runner.processStartTimeMs, processCommandHash: runner.processCommandHash,
    runnerAgentSourceCustodyV1: retainedAgent.sourceCustody, agentRuntimeDaemonServiceAuthorityFilePath: authorityPath });

  const request = { kind: 'create' as const, sessionId, cwd: fixture.cwd };
  const opening = { kind: 'session.open.attest' as const, phase: 'commit' as const, request };
  expect(await fixture.dispatch({ ...opening, requestId: 'native-open', providerSessionId: null }))
    .toMatchObject({ ok: true, result: { status: 'recorded' } });
  expect(await daemon.awaitAgentSessionOpen({ sessionId, timeoutMs: null, signal: fixture.signal }))
    .toEqual({ status: 'opened', request });

  const publication = {
    ...opening, requestId: 'native-capabilities', providerSessionId: null,
    ownerRuntimeFacts: { agentRuntimeCapabilitiesV1: { localControl: { supported: true } } },
  };
  expect(await fixture.dispatch(publication)).toMatchObject({
    ok: false,
    error: { code: 'agent_runtime_daemon_service_owner_runtime_publication_failed' },
  });
  // This metadata publication did not touch the recorded opening attestation.
  expect(tracked.agentRuntimeDaemonServiceSessionOpenAttestation?.providerSessionId).toBeNull();

  // The protected daemon writer lacks Account content-root custody in this fixture.
  const identity = {
    ...opening,
    requestId: 'native-identity',
    providerSessionId: 'provider-child',
    awaitProviderSessionIdPersistence: true,
  };
  expect(await fixture.dispatch(identity)).toMatchObject({
    ok: false,
    error: { code: 'agent_runtime_daemon_service_provider_session_id_persistence_failed' },
  });
});

it('reports the typed refusal of a protected provider identity write to the runner awaiting it', async () => {
  const sessionId = 'project-session';
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.fixture`;
  const machine = nacl.box.keyPair();
  const contentRoot = nacl.randomBytes(32);
  const credentials = { token, encryption: {
    type: 'dataKey' as const, machineKey: machine.secretKey, publicKey: machine.publicKey, contentRoot,
  } };
  const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
  const currentness = createAccountEncryptionCurrentnessFixture({
    mode: 'e2ee', accountScopedWriteV2At: 1, settingsVersion: 1,
    contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(machine.publicKey),
  });
  const settings = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
    writePolicy, kind: 'account_settings', material: { type: 'contentRoot', contentRoot },
    payload: {}, randomBytes: nacl.randomBytes,
  }) };
  const admission = await createResourceDataKey({ credentials, mode: 'e2ee', suite: 'self', purpose: 'session' });
  if (admission.mode !== 'e2ee') throw new Error('Expected an encrypted Session key');
  // The stored Session belongs to another Agent than the runner the daemon retains.
  const fields = buildSessionMetadataEnvelopeFields({
    credentials, writePolicy, accountEncryptionMode: 'e2ee', storedContentMode: 'e2ee',
    encryptionKey: admission.dataKey, encryptionVariant: 'dataKey', metadata: createTestMetadata({ flavor: 'opencode' }), agentState: null,
  });
  const row = createSessionRecordFixture({ id: sessionId, encryptionMode: 'e2ee', metadataLayoutVersion: 1,
    metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata,
    agentState: fields.agentState, dataEncryptionKey: admission.dataEncryptionKey, share: null });
  let retireRequesterOnSessionRead: (() => Promise<void>) | undefined;
  const fixture = await createInstalledProjectAgentDaemonFixture(
    () => boundary.control as Parameters<typeof startDaemonControlServer>[0],
    'codex', true, undefined, undefined, {
      requesterCredentials: credentials,
      machineAccess: { custodianAccountId: 'requester', role: 'manage', admitted: true },
      freshRequesterCustody: true,
      homeServerIdentityId: 'srv_open_attestation',
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: 'srv_open_attestation' }),
      readAdditionalHttpResponse: async (url, request) => {
        if (request?.headers?.Authorization !== `Bearer ${token}`) return undefined;
        const path = new URL(url).pathname;
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
        if (path === '/v2/account/settings') return { status: 200, data: { content: settings, version: 1 } };
        if (path === `/v2/sessions/${sessionId}`) {
          await retireRequesterOnSessionRead?.();
          return { status: 200, data: { session: { ...row } } };
        }
        return undefined;
      },
    });
  const { tracked, runner, retainedAgent } = fixture;
  // The person's own Machine: the daemon may write this Session's native identity.
  expect(fixture.requester.bootstrap.allowNativeAccountCredentials).toBe(true);
  const authorityPath = join(fixture.f.directory, 'identity-refusal-authority.json');
  tracked.agentRuntimeDaemonServiceAuthorityFilePath = authorityPath;
  tracked.hostedSession = hostedSessionFixture();
  await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: tracked.pid, happySessionId: sessionId,
    startedBy: 'daemon', processStartTimeMs: runner.processStartTimeMs, processCommandHash: runner.processCommandHash,
    runnerAgentSourceCustodyV1: retainedAgent.sourceCustody, agentRuntimeDaemonServiceAuthorityFilePath: authorityPath });
  const patch = vi.spyOn(axios, 'patch');
  const identity = { kind: 'session.open.attest' as const, phase: 'commit' as const,
    request: { kind: 'create' as const, sessionId, cwd: fixture.cwd },
    providerSessionId: 'native-first', awaitProviderSessionIdPersistence: true as const };
  expect(await fixture.dispatch({ ...identity, requestId: 'wrong-agent-identity' })).toMatchObject({
    ok: false, error: { code: 'protected_runner_owner_metadata_agent_mismatch' },
  });
  retireRequesterOnSessionRead = fixture.requester.dispose;
  expect(await fixture.dispatch({ ...identity, requestId: 'stale-requester-identity' })).toMatchObject({
    ok: false, error: { code: 'requester_session_not_current' },
  });
  expect(patch).not.toHaveBeenCalled();
});

it.each([['guest', 'first'], ['owner', 'first'], ['owner', 'replaced']] as const)('seals protected reopen metadata in one read and write as the Machine %s with the %s recovery key', async (requester, recoveryKey) => {
  const sessionId = 'project-session';
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.fixture`;
  const machine = nacl.box.keyPair();
  const contentRoot = nacl.randomBytes(32);
  const recoveryLocator = nacl.randomBytes(32);
  const credentials = { token, encryption: recoveryKey === 'replaced'
    ? { type: 'rotatedContent' as const, contentRoot, recoveryLocator }
    : { type: 'dataKey' as const, machineKey: machine.secretKey, publicKey: machine.publicKey, contentRoot } };
  const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
  const currentness = createAccountEncryptionCurrentnessFixture({
    mode: 'e2ee', accountScopedWriteV2At: 1, settingsVersion: 1,
    contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(machine.publicKey),
    ...(recoveryKey === 'replaced' ? { signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(recoveryLocator),
      rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(await deriveAccountXWingDraft11PublicKey(contentRoot)) } : {}),
  });
  const settings = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
    writePolicy, kind: 'account_settings', material: { type: 'contentRoot', contentRoot },
    payload: {}, randomBytes: nacl.randomBytes,
  }) };
  let row: ReturnType<typeof createSessionRecordFixture> | undefined;
  let retireRequesterOnSessionRead: (() => Promise<void>) | undefined;
  let ownerSessionReads = 0;
  const fixture = await createInstalledProjectAgentDaemonFixture(
    () => boundary.control as Parameters<typeof startDaemonControlServer>[0],
    'codex', true, undefined, undefined, {
      requesterCredentials: credentials,
      machineAccess: requester === 'guest' ? { custodianAccountId: 'custodian', role: 'use', admitted: true }
        : { custodianAccountId: 'requester', role: 'manage', admitted: true },
      freshRequesterCustody: true,
      homeServerIdentityId: 'srv_open_attestation',
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: 'srv_open_attestation' }),
      readAdditionalHttpResponse: async (url, request) => {
        if (request?.headers?.Authorization !== `Bearer ${token}`) return undefined;
        const path = new URL(url).pathname;
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
        if (path === '/v2/account/settings') return { status: 200, data: { content: settings, version: 1 } };
        if (row && path === `/v2/sessions/${sessionId}`) {
          ownerSessionReads += 1;
          await retireRequesterOnSessionRead?.();
          return { status: 200, data: { session: { ...row } } };
        }
        return undefined;
      },
    });
  const { tracked, runner, retainedAgent } = fixture;
  expect(fixture.requester.bootstrap.allowNativeAccountCredentials).toBe(requester === 'owner');
  const authorityPath = join(fixture.f.directory, 'owner-publication-authority.json');
  tracked.agentRuntimeDaemonServiceAuthorityFilePath = authorityPath;
  tracked.hostedSession = hostedSessionFixture();
  await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: tracked.pid, happySessionId: sessionId,
    startedBy: 'daemon', processStartTimeMs: runner.processStartTimeMs, processCommandHash: runner.processCommandHash,
    runnerAgentSourceCustodyV1: retainedAgent.sourceCustody, agentRuntimeDaemonServiceAuthorityFilePath: authorityPath });

  const admission = await createResourceDataKey({ credentials, mode: 'e2ee', suite: 'self', purpose: 'session' });
  if (admission.mode !== 'e2ee') throw new Error('Expected an encrypted Session key');
  const sealMetadata = (metadata: ReturnType<typeof createTestMetadata>) => buildSessionMetadataEnvelopeFields({
    credentials, writePolicy, accountEncryptionMode: 'e2ee', storedContentMode: 'e2ee',
    encryptionKey: admission.dataKey, encryptionVariant: 'dataKey', metadata, agentState: null,
  });
  // The person stopped this Session before reopening it, and the new launch runs in a moved checkout.
  // Its Agent added a Skill, so this process replaces the one that ran without it.
  const chosenSkills = { v: 1 as const, forceIncludeSkillIds: ['created-skill'], forceExcludeSkillIds: [] };
  const fields = sealMetadata(writeSessionCapabilitySelectionToMetadataV1(createTestMetadata({ flavor: 'codex', codexSessionId: 'native-open',
    lifecycleState: 'stopped', lifecycleStateSince: 5, permissionMode: 'read-only', permissionModeUpdatedAt: 5,
    sessionModeOverrideV1: { v: 1, modeId: 'plan', updatedAt: 7 } }),
  { skills: chosenSkills }, { sessionActive: true }));
  row = createSessionRecordFixture({ id: sessionId, encryptionMode: 'e2ee', metadataLayoutVersion: 1,
    metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata,
    agentState: fields.agentState, dataEncryptionKey: admission.dataEncryptionKey, share: null });
  vi.spyOn(axios, 'patch').mockImplementation(async (url, body, request) => {
    expect(new URL(url).pathname).toBe(`/v2/sessions/${sessionId}`);
    expect(request?.headers?.Authorization).toBe(`Bearer ${token}`);
    const patch = SessionMetadataTuplePatchV1Schema.parse(body);
    if (!row || patch.mode !== 'owner') throw new Error('Expected a layout-1 owner update');
    expect(patch.sharedMetadata.expectedVersion).toBe(row.metadataVersion);
    expect(patch.agentState.expectedVersion).toBe(row.agentStateVersion);
    row.ownerMetadata = patch.ownerMetadata;
    row.metadata = patch.sharedMetadata.ciphertext;
    row.metadataVersion += 1;
    row.agentState = patch.agentState.ciphertext;
    return { status: 200, data: SessionMetadataTuplePatchSuccessV1Schema.parse({
      success: true, metadataLayoutVersion: 1, sharedMetadata: { version: row.metadataVersion },
      agentState: { version: row.agentStateVersion },
    }) };
  });

  const { accountId } = fixture.requester.bootstrap.attribution;
  const sendOff = (settingsVersion: number) => ({ settingsVersion, settings: ActionsSettingsV1Schema.parse({ v: 1,
    actions: { 'session.message.send': { disabledSurfaces: ['agent'] } } }) });
  const opening = { kind: 'session.open.attest' as const, phase: 'commit' as const,
    request: { kind: 'create' as const, sessionId, cwd: fixture.cwd }, providerSessionId: null };
  // The binding the daemon handed this reopening runner, which holds only the Session key.
  const admittedBinding = { v: 1 as const, connectionId: 'reopen-connection', contributionKey: null,
    connectionRevision: 3, protocol: 'openai-responses' as const, materialization: 'spawnEnv' as const,
    compatibilityFingerprint: 'compatible', bindingSecurityFingerprint: 'reopen-endpoint',
    displaySnapshot: { providerName: 'Provider', connectionName: 'Reopen', connectionRole: 'named' as const, connectionDisplayNameMode: 'custom' as const } };
  tracked.admittedProviderBindingMetadata = admittedBinding;
  const launchedSelection = readSessionCapabilitySelectionFromMetadataV1({ skillSelectionV1: chosenSkills });
  tracked.launchedCapabilitySelection = launchedSelection;
  tracked.replacesOwnWorkOnOpen = true;
  tracked.spawnOptions = { ...tracked.spawnOptions!, attachMetadataIdentityPolicy: 'replace_with_runtime_identity' };
  tracked.happySessionMetadataFromLocalWebhook = createTestMetadata({ flavor: 'codex', path: '/moved/checkout',
    machineId: 'reported-machine',
    sessionWorkspaceLocationV1: { v: 1, machineId: 'reported-machine', agentPath: '/moved/checkout', machinePath: '/moved/checkout' },
    permissionMode: 'yolo', permissionModeUpdatedAt: 99, sessionLogPath: '/reported-log-path' });
  const initialVersion = row.metadataVersion;
  const openedRuntimeDescriptor = { v: 1 as const, agentId: 'codex', agent: { backendMode: 'appServer' as const } };
  expect(await fixture.dispatch({
    ...opening, requestId: 'native-open',
    ...(requester === 'owner' ? { openedRuntimeDescriptor,
      request: { kind: 'resume' as const, sessionId, cwd: fixture.cwd, providerSessionId: 'native-open' },
      providerSessionId: 'native-open' } : {}),
  })).toMatchObject({ ok: true, result: { status: 'recorded' } });
  expect(JSON.stringify(tryOpenSessionOwnerMetadata({ credentials, accountEncryptionMode: 'e2ee', rawSession: row })))
    .toContain('reopen-endpoint');
  expect(JSON.stringify(decryptStoredSessionPayload({
    mode: 'e2ee', ctx: { encryptionVariant: 'dataKey', encryptionKey: admission.dataKey }, value: row.metadata as string,
  }))).not.toContain('reopen-endpoint');
  expect(tracked.admittedProviderBindingMetadata).toBeUndefined();
  // The protected runner cannot write that it runs, so its daemon seals the start: this process and the replaced
  // placement, and nothing else the runner reported.
  const started = tryOpenSessionOwnerMetadata({ credentials, accountEncryptionMode: 'e2ee', rawSession: row })?.ownerMetadata;
  expect(started).toMatchObject({ runtime: { lifecycleState: 'running', hostPid: runner.pid,
    hostProcessStartTimeMs: runner.processStartTimeMs, previousOwnWorkEndedAtMs: 5 } });
  expect(JSON.stringify(started)).toContain('/moved/checkout');
  expect(JSON.stringify(started)).toContain('"machineId":"machine"');
  expect(JSON.stringify(started)).not.toContain('reported-machine');
  expect(JSON.stringify(started)).not.toContain('reported-log-path');
  expect(JSON.stringify(started)).not.toContain('yolo');
  // The new process started with the chosen Skill, so nothing asks for another restart.
  expect(started?.runtime?.skillSelectionV1).toMatchObject(chosenSkills);
  expect(started?.runtime).not.toHaveProperty('skillSelectionRestartRequiredV1');
  if (requester === 'owner') {
    expect({ reads: ownerSessionReads, writes: row.metadataVersion - initialVersion }).toEqual({ reads: 1, writes: 1 });
    expect(started?.nativeSession?.runtimeDescriptorV1).toMatchObject(openedRuntimeDescriptor);
    // Another choice made while the next process starts still waits for its own restart, and the runner's first
    // read right after Open sees the sealed start.
    const newerSkills = { ...chosenSkills, forceIncludeSkillIds: ['created-skill', 'later-skill'] };
    const changed = sealMetadata(writeSessionCapabilitySelectionToMetadataV1(createTestMetadata({ flavor: 'codex', codexSessionId: 'native-open' }),
      { skills: newerSkills }, { sessionActive: true }));
    row.metadata = changed.sharedMetadata.ciphertext;
    row.ownerMetadata = changed.ownerMetadata;
    tracked.launchedCapabilitySelection = launchedSelection;
    expect(await fixture.dispatch({ ...opening, requestId: 'next-open' })).toMatchObject({ ok: true });
    expect(await fixture.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'capability_selection' } })).toMatchObject({ ok: true, result: { facts: { metadata: {
      skillSelectionV1: newerSkills, skillSelectionRestartRequiredV1: { appliedSelection: chosenSkills } } } } });
    // On their own computer the choices come from their Settings, never from a runner.
    expect(await fixture.dispatch({ ...opening, requestId: 'own-choices', ownerRuntimeFacts: { actionChoices: sendOff(4) } })).toMatchObject({ ok: false });
    expect(readRequesterActionChoices(accountId)?.settingsVersion).not.toBe(4);
    return;
  }
  // A shared person reopening a Session they don't own has no owner metadata to seal; the Open still records.
  const ownerVersion = row.metadataVersion;
  const { ownerMetadata: ownerLeaf, ...sharedProjection } = row;
  // The server serves a shared person their projection, which carries no owner leaf.
  row = { ...sharedProjection, share: { accessLevel: 'edit', canApprovePermissions: false } };
  tracked.admittedProviderBindingMetadata = { ...admittedBinding, bindingSecurityFingerprint: 'shared-endpoint' };
  expect(await fixture.dispatch({ ...opening, requestId: 'shared-reopen' })).toEqual({ ok: true, result: expect.objectContaining({ status: 'recorded' }) });
  expect(row.metadataVersion).toBe(ownerVersion);
  // The shared person's runtime facts (here the Unified Terminal binding) likewise have no owner metadata to go to.
  expect(await fixture.dispatch({ ...opening, requestId: 'shared-terminal', ownerRuntimeFacts: { terminal: { mode: 'plain' as const } } }))
    .toMatchObject({ ok: true, result: { status: 'recorded' } });
  expect(row.metadataVersion).toBe(ownerVersion);
  // The Off and Ask choices their own App sent to their running Session count for all their Sessions here at once.
  tracked.scopedSessionRequester = { attribution: tracked.requesterWorkAttributionV1!, homeServerIdentityId: 'srv_open_attestation' };
  const attribution = tracked.requesterWorkAttributionV1;
  tracked.requesterWorkAttributionV1 = undefined;
  // The mode they chose while it ran is the one it starts again from.
  await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: tracked.pid, happySessionId: sessionId, processStartTimeMs: runner.processStartTimeMs,
    scopedSessionRequester: tracked.scopedSessionRequester, respawn: { version: 1, directory: '/repo', permissionMode: 'yolo' } });
  expect(await fixture.dispatch({ ...opening, requestId: 'own-mode', ownerRuntimeFacts: { permissionModeIntent: { permissionMode: 'read-only', updatedAt: 9 } } }))
    .toMatchObject({ ok: true, result: { status: 'recorded' } });
  const { listSessionMarkers } = await import('@/daemon/sessionRegistry');
  expect((await listSessionMarkers()).find(marker => marker.happySessionId === sessionId)?.respawn?.permissionMode).toBe('read-only');
  expect(await fixture.dispatch({ ...opening, requestId: 'own-choices', ownerRuntimeFacts: { actionChoices: sendOff(3) } }))
    .toMatchObject({ ok: true, result: { status: 'recorded' } });
  expect(readRequesterActionChoices(accountId)).toMatchObject(sendOff(3));
  // The guest's latest Role choice and the existing start limits survive the end of the Session.
  const limits = { allowedTools: null, unlistedTools: null, nativeSandbox: null, workspaceWrites: 'deny' as const, approvalProfileId: null, approvalProfileTeamOrGroupDerived: null };
  tracked.scopedSessionRequester = { ...tracked.scopedSessionRequester, limits,
    role: { roleId: 'own-guide', overrides: {}, sessionRoles: {}, notes: 'earlier-role-notes' },
    start: { v: 1, token: 'signed-start', binding: ExternalActionExecutionAuthorizationV1Schema.shape.binding.parse({ actionId: 'session.spawn_new',
      authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain', accountId, custodianAccountId: 'custodian',
      serverIdentityId: 'srv_open_attestation', machineId: 'machine', installationId: 'installation', requestId: 'start',
      requestEnvelopeDigest: 'a'.repeat(43), restrictedTarget: true, target: { kind: 'machine', machineId: 'machine' } }) } };
  const kept = { trackingKey: tracked.trackingKey, pid: tracked.pid, happySessionId: sessionId, processStartTimeMs: runner.processStartTimeMs,
    respawn: { version: 1 as const, directory: '/repo' } };
  await writeSessionMarker({ ...kept, scopedSessionRequester: tracked.scopedSessionRequester });
  expect(await fixture.dispatch({ ...opening, requestId: 'own-role', ownerRuntimeFacts: { sessionRoles: { edit: {
    actionId: 'session.role.set', input: { sessionId, roleId: 'builder' } } } } })).toMatchObject({ ok: true, result: { status: 'recorded' } });
  await removeSessionMarker(tracked.trackingKey);
  const stopped = await readKeptScopedSession(sessionId);
  expect(stopped?.scopedSessionRequester).toMatchObject({ limits, role: { roleId: 'builder', notes: 'earlier-role-notes' } });
  const { readKeptStartRole } = await import('../sessions/scopedSessionRole');
  for (const edit of [
    { actionId: 'session.notes.set', input: { sessionId, notes: 'changed notes' } },
    { actionId: 'session.roles.override.clear', input: { sessionId, roleId: 'builder' } },
  ] as const) {
    const requester = stopped!.scopedSessionRequester;
    tracked.scopedSessionRequester = { ...requester, role: { ...requester.role!,
      overrides: { builder: { roleId: 'builder', workspaceWrites: 'deny' } } } };
    await writeSessionMarker({ ...kept, scopedSessionRequester: tracked.scopedSessionRequester });
    expect(await fixture.dispatch({ ...opening, requestId: edit.actionId, ownerRuntimeFacts: { sessionRoles: { edit } } }))
      .toMatchObject({ ok: true, result: { status: 'recorded' } });
    await removeSessionMarker(tracked.trackingKey);
    const nextStart = await readKeptScopedSession(sessionId);
    expect(readKeptStartRole(nextStart!.scopedSessionRequester)).toMatchObject({ roleId: 'builder', notes: '' });
    expect(readKeptStartRole(nextStart!.scopedSessionRequester)?.overrides).toEqual({});
  }
  tracked.scopedSessionRequester = undefined;
  tracked.requesterWorkAttributionV1 = attribution;
  row = { ...row, share: null, ownerMetadata: ownerLeaf };
  const activeSelectionV1 = { v: 1 as const, source: 'runtime_apply' as const,
    runner: { pid: runner.pid, processStartTimeMs: runner.processStartTimeMs },
    selection: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: 'review-connection', modelId: 'applied-model' } };
  const sessionBindingMetadata = { v: 1 as const, connectionId: 'review-connection', contributionKey: null, connectionRevision: 2,
    model: { id: 'applied-model', name: 'Applied model' }, protocol: 'openai-responses' as const, materialization: 'spawnEnv' as const,
    compatibilityFingerprint: 'compatible', bindingSecurityFingerprint: 'changed-endpoint',
    displaySnapshot: { providerName: 'Provider', connectionName: 'Review', connectionRole: 'named' as const, connectionDisplayNameMode: 'custom' as const } };
  const publication = { ...opening, requestId: 'owner-runtime-facts',
    ownerRuntimeFacts: {
      activeModel: { modelId: 'applied-model', activeSelectionV1, sessionBindingMetadata },
      agentRuntimeCapabilitiesV1: { localControl: { supported: true } },
      terminal: { mode: 'plain' as const },
      workState: { sourceKey: 'acme/runtime/session/todos', sourceFamily: 'plugin-agent/acme/runtime/todos', itemKinds: ['todo' as const],
        agentId: 'not-the-runner-agent', observedAtMs: 5, primaryItemId: null, items: [{ id: 'todo:plugin-agent/acme/runtime/todos:todo-1',
          kind: 'todo' as const, origin: 'vendor' as const, status: 'active' as const, title: 'protected-todo-title', updatedAt: 5 }] },
      rollbackRanges: { ranges: [{ target: { type: 'latest_turn' as const }, startSeqInclusive: 4, endSeqInclusive: 9, rolledBackAt: 7 }] },
      lifecycleExit: { stoppedAt: 1_700_000_000_000 },
      permissionModeIntent: { permissionMode: 'safe-yolo', updatedAt: 1_700_000_000_001 },
    } };
  expect(await fixture.dispatch(publication)).toMatchObject({ ok: true, result: { status: 'recorded' } });
  const openShared = (value: string) => decryptStoredSessionPayload({
    mode: 'e2ee', ctx: { encryptionVariant: 'dataKey', encryptionKey: admission.dataKey }, value,
  });
  expect(typeof row.metadata).toBe('string');
  if (typeof row.metadata !== 'string') throw new Error('Expected encrypted shared metadata');
  expect(openShared(row.metadata)).toEqual({
    v: 1,
    agentPresentation: { agentId: 'codex', modelId: 'applied-model', permissionMode: 'safe-yolo' },
    modelChoiceByOwner: true,
  });
  expect(row.agentState).toBe(fields.agentState);
  expect(tryOpenSessionOwnerMetadata({ credentials, accountEncryptionMode: 'e2ee', rawSession: row })).toMatchObject({
    ownerMetadata: { runtime: {
      agentRuntimeCapabilitiesV1: { localControl: { supported: true } },
      terminal: { mode: 'plain' },
      lifecycleState: 'stopped', lifecycleStateSince: 1_700_000_000_000,
      permissionMode: 'safe-yolo', permissionModeUpdatedAt: 1_700_000_000_001,
      sessionModelsV1: { currentModelId: 'applied-model', activeSelectionV1,
        availableModels: expect.arrayContaining([expect.objectContaining({ id: 'applied-model', name: 'Applied model' })]) },
    } },
  });
  // An approval for the consumed Plan may arrive after the person changes Permissions.
  const completedMode = { modeId: 'plan', updatedAt: 7 };
  const completion = { ...opening, requestId: 'owner-plan-completed', ownerRuntimeFacts: {
    permissionModeIntent: { completedMode, updatedAt: 1_700_000_000_002 },
  } };
  expect(await fixture.dispatch(completion)).toMatchObject({ ok: true, result: { status: 'recorded' } });
  expect(tryOpenSessionOwnerMetadata({ credentials, accountEncryptionMode: 'e2ee', rawSession: row })).toMatchObject({
    ownerMetadata: { runtime: {
      permissionMode: 'safe-yolo', permissionModeUpdatedAt: 1_700_000_000_001,
      sessionModeOverrideV1: { v: 1, modeId: null, updatedAt: 1_700_000_000_002 },
    } },
  });
  // A native-runtime boundary emits a command catalog to the real host producer with a Session key only.
  // Its daemon retains the requester's Account root and seals the private catalog.
  const childCredentials = bindRequesterSessionCredentialScope({ token, encryption: {
    type: 'dataKey' as const, machineKey: machine.secretKey, publicKey: machine.publicKey,
  } }, { serverId: fixture.requester.bootstrap.attribution.serverId, serverHttpBaseUrl: 'https://session-home.test',
    requesterSession: { sessionId, attribution: fixture.requester.bootstrap.attribution } });
  const admittedSessionDataKey = { sessionId, dataKey: admission.dataKey };
  const childSnapshot = await readSessionMetadataTupleWriterSnapshot({ credentials: childCredentials,
    admittedSessionDataKey, accountEncryptionCurrentness: currentness, rawSession: row });
  const catalog = normalizeAvailableCommands([{ name: '/goal', description: 'Private native command' }]);
  let catalogPublication: Promise<void> | undefined;
  const publishCatalog = {
    session: {
      canWriteOwnerMetadata: () => false,
      hasOwnerMetadataAuthority: () => true,
      updateMetadata: async (update: (metadata: import('@/api/types').Metadata) => import('@/api/types').Metadata) => {
        await updateSessionMetadataEnvelopeTupleWithRetry({ token, sessionId, admittedSessionDataKey,
          authority: { kind: 'owner' as const, credentials: childCredentials, accountEncryptionCurrentness: currentness },
          mode: 'e2ee' as const, ctx: { encryptionKey: admission.dataKey, encryptionVariant: 'dataKey' as const },
          initialSnapshot: childSnapshot, mutation: { kind: 'metadata' as const, update } });
      },
    },
    details: catalog,
    publishToDaemon: (ownerRuntimeFacts: import('@/agent/runtime/identity/metadata/ownerRuntimeFacts').SessionOwnerRuntimeFacts) => {
      catalogPublication = fixture.dispatch({ ...opening, requestId: 'native-slash-catalog', ownerRuntimeFacts }).then(reply => {
        expect(reply).toMatchObject({ ok: true, result: { status: 'recorded' } });
      });
      return catalogPublication;
    },
  };
  let observeNativeEvent: ((event: AgentSessionRuntimeEvent) => void) | undefined;
  const runtime = createNativeAgentSessionOperations({
    send: async () => ({ status: 'admitted' }),
    watch(listener) {
      observeNativeEvent = listener;
      listener({ sequence: 1, sessionId, emittedAtMs: 1, kind: 'available-commands',
        commands: catalog.map(detail => ({ name: detail.command, description: detail.description })) });
      return { dispose() {} };
    },
    dispose() {},
  }, sessionId, undefined, undefined, undefined, undefined, undefined, {
    // The external runtime boundary reads only this native Agent identity from its host context.
    context: { agent: { id: 'codex' } } as AgentSessionRuntimeContext,
    cwd: fixture.cwd, connectedAccounts: [], capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
    cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
  }, undefined, [], {
    onTurnTerminal() {},
    ...publishCatalog.session,
    publishOwnerRuntimeFacts: publishCatalog.publishToDaemon,
  });
  try {
    runtime.subscribeRuntimeEvents(() => undefined);
    if (!catalogPublication) throw new Error('Native catalog did not reach the daemon owner publication');
    await catalogPublication;
    expect(tryOpenSessionOwnerMetadata({ credentials, accountEncryptionMode: 'e2ee', rawSession: row }))
      .toMatchObject({ ownerMetadata: { runtime: { slashCommands: ['goal'],
        slashCommandDetails: [{ command: 'goal', description: 'Private native command' }] } } });
    const configOptions = createFxConfigOptionsFixture();
    catalogPublication = undefined;
    observeNativeEvent!({ sequence: 2, sessionId, emittedAtMs: 2, kind: 'config-options',
      modelConfigOptionId: 'model', configOptions });
    if (!catalogPublication) throw new Error('Native catalog did not reach the daemon owner publication');
    await catalogPublication;
    expect(tryOpenSessionOwnerMetadata({ credentials, accountEncryptionMode: 'e2ee', rawSession: row }))
      .toMatchObject({ ownerMetadata: { runtime: { sessionConfigOptionsV1: {
        v: 1, agentId: 'codex', updatedAt: 2, modelConfigOptionId: 'model', configOptions,
      } } } });
    catalogPublication = undefined;
    observeNativeEvent!({ sequence: 3, sessionId, emittedAtMs: 3, kind: 'config-options', configOptions: [] });
    if (!catalogPublication) throw new Error('Native catalog did not reach the daemon owner publication');
    await catalogPublication;
    expect(tryOpenSessionOwnerMetadata({ credentials, accountEncryptionMode: 'e2ee', rawSession: row }))
      .toMatchObject({ ownerMetadata: { runtime: { sessionConfigOptionsV1: { updatedAt: 3, configOptions: [] } } } });
  } finally { await runtime.resetOrDisposeRuntime(); }
  expect(JSON.stringify(openShared(row.metadata))).not.toContain('Private native command');
  expect(JSON.stringify(openShared(row.metadata))).not.toContain('slashCommands');
  expect(JSON.stringify(openShared(row.metadata))).not.toContain('sessionConfigOptionsV1');
  // The routing correction never gives a Session-key writer private owner authority.
  await expect(publishCatalog.session.updateMetadata(metadata => ({ ...metadata, slashCommands: ['forbidden'] })))
    .rejects.toMatchObject({ code: 'metadata_privacy_upgrade_required' });
  const sealed = tryOpenSessionOwnerMetadata({ credentials, accountEncryptionMode: 'e2ee', rawSession: row });
  expect(JSON.stringify(sealed)).toContain('changed-endpoint');
  expect(JSON.stringify(openShared(row.metadata))).not.toContain('changed-endpoint');
  // Work state and rollback ranges are owner fields: sealed with the owner key, never in the Session-key layer.
  expect(JSON.stringify(sealed)).toContain('protected-todo-title');
  expect(JSON.stringify(sealed)).toMatch(/"startSeqInclusive":4,"endSeqInclusive":9/);
  expect(JSON.stringify(openShared(row.metadata))).not.toContain('protected-todo-title');
  expect(JSON.stringify(openShared(row.metadata))).not.toContain('startSeqInclusive');
  // The daemon labels the work state with the Session's own Agent, never the process's claim.
  expect(JSON.stringify(sealed)).not.toContain('not-the-runner-agent');

  let helperPublication: Promise<unknown> | undefined;
  const helperObserver = createExecutionRunHelperObserver({
    runId: 'protected-run', backendId: 'codex', isCurrent: () => true,
    observer: createPluginSubagentsService({
      store: createHostSubagentStore(),
      identity: {
        pluginId: 'happier.agent.codex', contributionId: 'codex', parentSessionId: sessionId,
        sourceCustody: { kind: 'managed', immutableGenerationId: 'fixture-gen', installSource: 'npm' },
      },
      isCurrent: () => true,
      durableCustody: {
        availability: () => ({ status: 'available' }),
        normalizeGroupId: groupId => groupId,
        list: async () => [],
        async mutate(input) {
          return { id: input.subagentId, parentSessionId: sessionId, revision: '1',
            status: input.status, nativeChild: input.nativeChild, updatedAtMs: 21 };
        },
        async retire() {},
      },
    }),
    publish: async fact => {
      helperPublication = writeSessionOwnerRuntimeFacts({
        session: publishCatalog.session, facts: { runHelperActivity: fact },
        writeLocally: async () => { throw new Error('The protected runner cannot write the owner headline'); },
        publishToDaemon: async ownerRuntimeFacts => {
          expect(await fixture.dispatch({ ...opening, requestId: 'helper-' + fact.kind + '-' + helperIndex, ownerRuntimeFacts }))
            .toMatchObject({ ok: true, result: { status: 'recorded' } });
        },
      });
      await helperPublication;
    },
  });
  let helperIndex = 0;
  for (const title of ['Short helper', 'X'.repeat(SESSION_AGENT_ACTIVITY_ENTRY_TITLE_MAX + 1)]) {
    const childId = 'native-child-' + ++helperIndex;
    helperPublication = undefined;
    await helperObserver.observe({ observationId: childId, status: 'running', nativeChild: { vendorSessionId: childId, label: title } });
    if (!helperPublication) throw new Error('Native helper did not reach the daemon owner publication');
    await helperPublication;
    expect(tryOpenSessionOwnerMetadata({ credentials, accountEncryptionMode: 'e2ee', rawSession: row }))
      .toMatchObject({ ownerMetadata: { work: { sessionAgentActivityHeadlineV1: {
        activeEntries: expect.arrayContaining([expect.objectContaining({
          kind: 'subagent', runId: 'protected-run', status: 'running', title: title.slice(0, SESSION_AGENT_ACTIVITY_ENTRY_TITLE_MAX),
        })]),
      } } } });
  }

  // Capability selection: the runner reads only that key set through its daemon, and the marker compare runs there.
  const appliedMcp = readSessionCapabilitySelectionFromMetadataV1({}).mcp;
  const desiredMcp = { v: 1 as const, managedServersEnabled: true, forceIncludeServerIds: [], forceExcludeServerIds: ['github'] };
  const withSelection = sealMetadata(writeSessionCapabilitySelectionToMetadataV1(createTestMetadata({ flavor: 'codex',
    codexSessionId: 'native-open', terminal: { mode: 'plain' } }), { mcp: desiredMcp }, { sessionActive: true }));
  row.metadata = withSelection.sharedMetadata.ciphertext;
  row.ownerMetadata = withSelection.ownerMetadata;
  const readSelection = () => fixture.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'capability_selection' } });
  const selection = await readSelection();
  expect(selection).toMatchObject({ ok: true, result: { kind: 'admitted_facts', facts: { kind: 'capability_selection', metadata: {
    mcpSelectionV1: { forceExcludeServerIds: ['github'] }, mcpSelectionRestartRequiredV1: { v: 1 } } } } });
  if (!selection.ok || selection.result.kind !== 'admitted_facts' || selection.result.facts.kind !== 'capability_selection') {
    throw new Error('Expected the capability selection');
  }
  expect(Object.keys(selection.result.facts.metadata).sort()).toEqual(['mcpSelectionRestartRequiredV1', 'mcpSelectionV1']);
  const readHome = vi.mocked(axios.get).getMockImplementation();
  if (!readHome) throw new Error('Expected the Home HTTP boundary');
  try {
    for (const { status, code, body } of [
      { status: 401, code: 'not_authenticated', body: {} },
      { status: 403, code: 'session_access_denied', body: { error: 'session_access_denied' } },
    ]) {
      vi.mocked(axios.get).mockImplementation(async (url, config) =>
        new URL(url).pathname === `/v2/sessions/${sessionId}` && config?.headers?.Authorization === `Bearer ${credentials.token}`
          ? { status, data: body }
          : await readHome(url, config));
      await expect(readSelection()).resolves.toMatchObject({ ok: false, error: {
        code, failureCause: { phase: 'requester.capability_selection', errorCode: code, httpStatus: status },
      } });
    }
  } finally { vi.mocked(axios.get).mockImplementation(readHome); }
  expect(await readSelection()).toMatchObject({ ok: true, result: { facts: { kind: 'capability_selection' } } });
  const statusFacts = (captured: typeof desiredMcp) => ({ ...publication, requestId: 'capability-status', ownerRuntimeFacts: {
    capabilitySelectionApply: { op: 'status' as const, status: { reason: 'next_turn' }, mcp: { applied: appliedMcp, captured } } } });
  // A refusal decided for an older desired selection writes no status for the newer one.
  expect(await fixture.dispatch(statusFacts({ ...desiredMcp, forceExcludeServerIds: [] }))).toMatchObject({ ok: true });
  expect(tryOpenSessionOwnerMetadata({ credentials, accountEncryptionMode: 'e2ee', rawSession: row })?.ownerMetadata.runtime)
    .not.toHaveProperty('capabilitySelectionApplyV1');
  expect(await fixture.dispatch(statusFacts(desiredMcp))).toMatchObject({ ok: true });
  expect(await readSelection()).toMatchObject({ ok: true, result: { facts: { metadata: {
    capabilitySelectionApplyV1: { mcp: { reason: 'next_turn' } } } } } });
  expect(JSON.stringify(openShared(row.metadata as string))).not.toContain('capabilitySelectionApplyV1');
  // A shared person is served their projection without the owner leaf, so the read is refused with its typed cause.
  const { ownerMetadata: selectionOwnerLeaf, ...selectionSharedProjection } = row;
  row = { ...selectionSharedProjection, share: { accessLevel: 'edit', canApprovePermissions: true } };
  expect(await readSelection()).toMatchObject({ ok: false, error: { code: 'requester_admitted_facts_unavailable' } });
  row = { ...row, share: null, ownerMetadata: selectionOwnerLeaf };
  // A model choice: the daemon runs the owner's compare-and-set and reports only its outcome.
  const intentSelection = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'chosen-intent-model' } as const;
  expect(await fixture.dispatch({ ...opening, requestId: 'model-intent',
    ownerRuntimeFacts: { modelIntent: { selection: intentSelection, notBefore: 10 } } }))
    .toEqual({ ok: true, result: { kind: 'session.open.attestation', status: 'recorded', modelIntent: { accepted: true, updatedAt: expect.any(Number) } } });
  expect(JSON.stringify(tryOpenSessionOwnerMetadata({ credentials, accountEncryptionMode: 'e2ee', rawSession: row }))).toContain('chosen-intent-model');
  // A new native Session id (after /clear): the daemon stores it under the Agent's own resume key.
  expect(await fixture.dispatch({ ...opening, requestId: 'native-resume-identity',
    ownerRuntimeFacts: { nativeResumeIdentity: { providerSessionId: 'cleared-native-session' },
      terminalRetirement: { attachmentId: 'retired-attachment', retiredAt: 1_700_000_000_002, terminalMode: 'herdr' as const } } }))
    .toMatchObject({ ok: true, result: { status: 'recorded' } });
  expect(JSON.stringify(tryOpenSessionOwnerMetadata({ credentials, accountEncryptionMode: 'e2ee', rawSession: row }))).toContain('cleared-native-session');
  expect(tryOpenSessionOwnerMetadata({ credentials, accountEncryptionMode: 'e2ee', rawSession: row })).toMatchObject({
    ownerMetadata: { runtime: { terminal: { controlServiceabilityV1: { attachmentId: 'retired-attachment', retired: true } } } },
  });
  const intentVersion = row.metadataVersion;
  expect(await fixture.dispatch({ ...opening, requestId: 'stale-model-intent',
    ownerRuntimeFacts: { modelIntent: { selection: { ...intentSelection, modelId: 'stale-model' },
      expected: { selection: { ...intentSelection, modelId: 'not-the-intent' }, updatedAt: 1 }, notBefore: 10 } } }))
    .toMatchObject({ ok: true, result: { modelIntent: { accepted: false } } });
  expect(row.metadataVersion).toBe(intentVersion);
  const committedVersion = row.metadataVersion;
  expect(await fixture.dispatch({
    ...publication, requestId: 'foreign-session-facts',
    request: { ...publication.request, sessionId: 'custodian-session' },
  })).toMatchObject({ ok: false });
  expect(row.metadataVersion).toBe(committedVersion);
  // Strict facts: the request contract refuses an unknown key, top-level or nested, by its name, so nothing is written.
  for (const ownerRuntimeFacts of [
    { ...publication.ownerRuntimeFacts, sessionWorkStateV1: { v: 1 } },
    { ...publication.ownerRuntimeFacts, workState: { ...publication.ownerRuntimeFacts.workState, ownedItemIdPrefixes: [''] } },
    { ...publication.ownerRuntimeFacts, rollbackRanges: { ...publication.ownerRuntimeFacts.rollbackRanges, sessionId: 'custodian-session' } },
  ]) {
    await expect(fixture.dispatch({ ...publication, requestId: 'extra-key-facts', ownerRuntimeFacts } as never)).rejects.toThrow(/Unrecognized key/);
  }
  expect(row.metadataVersion).toBe(committedVersion);

  const wrongAgent = sealMetadata(createTestMetadata({ flavor: 'opencode' }));
  row.metadata = wrongAgent.sharedMetadata.ciphertext;
  row.ownerMetadata = wrongAgent.ownerMetadata;
  expect(await fixture.dispatch({ ...publication, requestId: 'wrong-agent-facts' })).toMatchObject({
    ok: false, error: { code: 'protected_runner_owner_metadata_agent_mismatch' },
  });
  expect(row.metadataVersion).toBe(committedVersion);

  // Account ACP launch: the runner gets only the launch this daemon admitted for this tracked Session.
  const readConfiguredLaunch = () => fixture.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'configured_acp_launch' } });
  expect(await readConfiguredLaunch()).toMatchObject({ ok: false, error: { code: 'requester_admitted_facts_unavailable' } });
  const configuredMaterial = { command: '/opt/requester-acp', args: ['acp'], env: {}, launchEnv: { OPENROUTER_API_KEY: 'requester-secret' } };
  fixture.tracked.runnerAgentInvocationContext = { ...fixture.tracked.runnerAgentInvocationContext!,
    configuredAcpLaunch: { definitionId: 'alpha', material: configuredMaterial } };
  expect(await readConfiguredLaunch()).toEqual({ ok: true, result: { kind: 'admitted_facts',
    facts: { kind: 'configured_acp_launch', definitionId: 'alpha', material: configuredMaterial } } });

  retireRequesterOnSessionRead = fixture.requester.dispose;
  expect(await fixture.dispatch({ ...publication, requestId: 'stale-requester-facts' })).toMatchObject({
    ok: false, error: { code: 'requester_session_not_current' },
  });
  expect(row.metadataVersion).toBe(committedVersion);
});


it('keeps catalog facts process-local for a scoped guest without owner metadata authority', async () => {
  let localWrites = 0;
  let daemonWrites = 0;
  // The Session metadata writer and runner-to-daemon publication are persistence/process boundaries.
  const disposition = await publishSlashCommandsToMetadata({
    session: {
      canWriteOwnerMetadata: () => false,
      hasOwnerMetadataAuthority: () => false,
      async updateMetadata() { localWrites++; },
    },
    details: normalizeAvailableCommands([{ name: '/guest-only', description: 'Private guest command' }]),
    async publishToDaemon() { daemonWrites++; },
  });
  expect({ disposition, localWrites, daemonWrites }).toEqual({ disposition: 'not_kept', localWrites: 0, daemonWrites: 0 });
});

async function createProtectedExternalReplayFixture(
  metadata: NonNullable<Parameters<typeof createTestMetadata>[0]>,
) {
  const sessionId = 'project-session';
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.fixture`;
  const machine = nacl.box.keyPair();
  const signing = installationKeyPairFixture();
  const target = { kind: 'machine' as const, machineId: 'machine' };
  const actionId = 'session.continue_with_replay';
  const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-replay-root', binding: {
    accountId: 'requester', custodianAccountId: 'requester', serverIdentityId: 'srv_installed_project_fixture',
    machineId: target.machineId, installationId: 'replay-machine-installation', actionId,
    authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'e2ee',
    requestId: 'protected-external-replay', requestEnvelopeDigest: 'a'.repeat(43), target,
  } });
  let signedReadAccepted = false;
  const contentRoot = nacl.randomBytes(32);
  const credentials = { token, encryption: {
    type: 'dataKey' as const, machineKey: machine.secretKey, publicKey: machine.publicKey, contentRoot,
  } };
  const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
  const currentness = createAccountEncryptionCurrentnessFixture({
    mode: 'e2ee', accountScopedWriteV2At: 1, settingsVersion: 1,
    contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(machine.publicKey),
  });
  const settings = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
    writePolicy, kind: 'account_settings', material: { type: 'contentRoot', contentRoot },
    payload: {}, randomBytes: nacl.randomBytes,
  }) };
  let row: ReturnType<typeof createSessionRecordFixture> | undefined;
  const fixture = await createInstalledProjectAgentDaemonFixture(
    () => boundary.control as Parameters<typeof startDaemonControlServer>[0],
    'codex', true, undefined, undefined, {
      requesterCredentials: credentials,
      machineAccess: { custodianAccountId: 'requester', role: 'manage', admitted: true },
      freshRequesterCustody: true,
      readAdditionalHttpResponse: async (url, request) => {
        const { pathname: path, search } = new URL(url);
        const headers = request?.headers;
        if (path === `/v2/sessions/${sessionId}` && headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] !== undefined) {
          signedReadAccepted = headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === root.token
            && headers.Authorization === undefined
            && verifyExternalActionMachineRequestV1({ authorizationToken: root.token, effectActionId: actionId, target,
              installationId: root.binding.installationId, requestId: root.binding.requestId, method: 'GET', path: path + search,
              signature: String(headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]), publicKey: signing.publicKey });
          return signedReadAccepted && row
            ? { status: 200, data: { session: { ...row } } }
            : { status: 403, data: { error: 'action_forbidden' } };
        }
        if (headers?.Authorization !== `Bearer ${token}`) return undefined;
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
        if (path === '/v2/account/settings') return { status: 200, data: { content: settings, version: 1 } };
        if (row && path === `/v2/sessions/${sessionId}`) {
          return { status: 200, data: { session: { ...row } } };
        }
        return undefined;
      },
    });
  const { tracked, runner, retainedAgent } = fixture;
  expect(fixture.requester.bootstrap.allowNativeAccountCredentials).toBe(true);
  const authorityPath = join(fixture.f.directory, 'owner-publication-authority.json');
  tracked.agentRuntimeDaemonServiceAuthorityFilePath = authorityPath;
  tracked.hostedSession = { end: async () => true, observed: Promise.resolve() };
  await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: tracked.pid, happySessionId: sessionId,
    startedBy: 'daemon', processStartTimeMs: runner.processStartTimeMs, processCommandHash: runner.processCommandHash,
    runnerAgentSourceCustodyV1: retainedAgent.sourceCustody, agentRuntimeDaemonServiceAuthorityFilePath: authorityPath });

  const admission = await createResourceDataKey({ credentials, mode: 'e2ee', suite: 'self', purpose: 'session' });
  if (admission.mode !== 'e2ee') throw new Error('Expected an encrypted Session key');
  const sealMetadata = (metadata: ReturnType<typeof createTestMetadata>) => buildSessionMetadataEnvelopeFields({
    credentials, writePolicy, accountEncryptionMode: 'e2ee', storedContentMode: 'e2ee',
    encryptionKey: admission.dataKey, encryptionVariant: 'dataKey', metadata, agentState: null,
  });
  const fields = sealMetadata(createTestMetadata({ flavor: 'codex', machineId: 'machine', ...metadata }));
  row = createSessionRecordFixture({ id: sessionId, encryptionMode: 'e2ee', metadataLayoutVersion: 1,
    metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata,
    agentState: fields.agentState, dataEncryptionKey: admission.dataEncryptionKey, share: null });
  vi.spyOn(axios, 'patch').mockImplementation(async (url, body, request) => {
    expect(new URL(url).pathname).toBe(`/v2/sessions/${sessionId}`);
    expect(request?.headers?.Authorization).toBe(`Bearer ${token}`);
    const patch = SessionMetadataTuplePatchV1Schema.parse(body);
    if (!row || patch.mode !== 'owner') throw new Error('Expected a layout-1 owner update');
    if (patch.sharedMetadata.expectedVersion !== row.metadataVersion
      || patch.agentState.expectedVersion !== row.agentStateVersion) {
      return { status: 409, data: {
        code: 'session_metadata_version_conflict', metadataLayoutVersion: 1,
        sharedMetadata: { version: row.metadataVersion }, agentState: { version: row.agentStateVersion },
      } };
    }
    row.ownerMetadata = patch.ownerMetadata;
    row.metadata = patch.sharedMetadata.ciphertext;
    row.metadataVersion += 1;
    if (row.agentState !== patch.agentState.ciphertext) {
      row.agentState = patch.agentState.ciphertext;
      row.agentStateVersion += 1;
    }
    return { status: 200, data: SessionMetadataTuplePatchSuccessV1Schema.parse({
      success: true, metadataLayoutVersion: 1, sharedMetadata: { version: row.metadataVersion },
      agentState: { version: row.agentStateVersion },
    }) };
  });
  return { fixture, credentials, async updateOwner(updater: Parameters<typeof updateSessionMetadataWithRetry>[0]['updater']) {
    const rawSession = row && { ...row };
    if (!rawSession) throw new Error('Expected the provisioned Session row');
    return await runWithServerHttpBaseUrl('https://session-home.test', () => updateSessionMetadataWithRetry({
      credentials, token, sessionId, rawSession, updater,
    }));
  }, readSharedMetadata() {
    if (typeof row?.metadata !== 'string') throw new Error('Expected sealed shared Session metadata');
    return decryptStoredSessionPayload({
      mode: 'e2ee', ctx: { encryptionVariant: 'dataKey', encryptionKey: admission.dataKey },
      value: row.metadata,
    });
  }, async readForReplay() {
    const rawSession = await fetchSessionByIdCompat({ token, sessionId, serverUrl: 'https://session-home.test',
      reason: 'session-replay', resolveAuthorizationHeaders: ({ method, path }) => createExternalActionAuthorizedRequestHeaders({
        authorization: root, effectActionId: actionId, target, installationId: root.binding.installationId,
        method, path, privateKey: signing.secretKey,
      }) });
    expect(signedReadAccepted).toBe(true);
    if (!rawSession) throw new Error('Expected the signed Session read to return the sealed row');
    return tryDecryptSessionOwnerMetadataView({ credentials, accountEncryptionMode: 'e2ee', rawSession });
  } };
}

const replayDescriptor = { v: 1 as const, agentId: 'codex', agent: { backendMode: 'appServer' as const } };
const replayNativeId = '11111111-1111-1111-1111-111111111111';

it('records the real Codex rollout through a hosted owner Start and Send', async () => {
  const owner = await createProtectedExternalReplayFixture({});
  const { sessionId } = owner.fixture;
  await withCodexNativeAttachFixture(async appServer => {
    const lifetime = new AbortController();
    try {
      const admitted = ingestPluginManifestV2(CODEX_MANIFEST);
      if (!admitted.ok) throw new Error('Invalid Codex manifest');
      const declaredAgent = admitted.manifest.contributes.agents[0];
      if (!declaredAgent || !('primary' in declaredAgent) || declaredAgent.primary !== 'sessions') {
        throw new Error('Expected Codex Session capability declaration');
      }

      const pluginId = 'happier.agent.codex';
      const contributions = createExternalContributionFixtures('codex');
      const native = await createCodexAgentRuntime({
        plugin: { id: pluginId, version: '0.0.0' }, agent: { id: 'codex' }, signal: lifetime.signal,
      });
      const plan = await createNativeAgentRuntimeSessionPlanFixture({
        runtime: native, generationSignal: lifetime.signal,
        backend: { ...contributions.backend, provenance: 'first_party', source: { kind: 'bundled' }, pluginId },
        agent: { ...contributions.agent, provenance: 'first_party', source: { kind: 'bundled' }, pluginId,
          richDefinition: { ...contributions.agent.richDefinition, provenance: 'first_party',
            definition: { ...contributions.agent.richDefinition.definition, capabilities: declaredAgent.capabilities } } },
        lease: { ...createLease('codex'), pluginId }, createSessionHostServiceOwners,
        sessionInput: buildPluginSessionBindingInput({
          credentials: owner.credentials, directory: appServer.directory, startedBy: 'daemon',
          backendTarget: { kind: 'backend', backendId: 'codex' },
          resolveLateEnvironment: async () => ({ environmentVariables: appServer.launchEnvironment.values,
            unsetEnvironmentVariables: [], sensitiveEnvironmentVariableNames: [] }),
        }),
        createInvocationServices: async () => ({ ...createUnavailablePluginServices(), exec: appServer.exec,
          logger: { debug() {}, info() {}, error() {}, warn() {}, diagnostic() {} } }),
      });
      const apiWriter: Parameters<typeof subscribeSessionRuntimePublicationToMetadata>[0]['session'] = {
        sessionId,
        async updateMetadata(updater) { await owner.updateOwner(record => updater(record as Metadata)); },
      };
      const session = { ...createNativeSessionClientTestPort(sessionId), ...apiWriter, canWriteOwnerMetadata: () => true };
      const wrapped = withHostSessionRuntimeIdentityPublication({
        plan, identity: { runtimeDescriptor: null, runtimeCapabilities: null, runtimeFacets: null },
      });
      const createRuntime = wrapped.config.createSessionRuntime;
      if (!createRuntime) throw new Error('Expected the native runtime factory');
      const opened = await createRuntime({
        directory: appServer.directory, metadata: {}, machineId: 'machine', session,
        transcriptSession: session, messageBuffer: {}, mcpServers: {}, permissionHandler: {},
        getPermissionMode: () => 'default', setThinking() {}, memoryRecallGuidanceEnabled: false,
      } as never);
      const state = createCliRuntimeSessionStateBridge({
        session, credentials: owner.credentials,
        metadataPort: { update: async (_sessionId, updater) => {
          const written = await owner.updateOwner((metadata, context) => updater(metadata, context?.metadataRevision));
          return { ok: true, version: written.version };
        } },
      });
      const publisher = subscribeSessionRuntimePublicationToMetadata({
        session: apiWriter,
        sessionState: state.engine, runtime: opened.operations, providerSessionMetadataKey: 'codexSessionId',
      });
      const unwatch = opened.operations.subscribeRuntimeEvents(publisher.observeRuntimeEvent);
      try {
        expect(appServer.requests).toContainEqual(expect.objectContaining({ method: 'thread/start' }));
        await opened.operations.sendTurnPrompt('Reply with the fixture marker', { localId: 'first-input', turnId: 'first-turn' });
        expect(appServer.requests).toContainEqual(expect.objectContaining({ method: 'turn/start',
          params: expect.objectContaining({ threadId: 'fresh-thread' }) }));
        await publisher.waitForProviderSessionIdPublication('fresh-thread', lifetime.signal);
        const metadata = await owner.readForReplay();
        expect(metadata && readProviderSessionIdSessionState(metadata).value).toBe('fresh-thread');
        expect(metadata && deriveLinkFromHostedMetadata(metadata, { requireExactSource: true }),
          'The signed owner read must recover the exact Codex rollout').toMatchObject({
          remoteSessionId: 'fresh-thread', source: { kind: 'codexHome', home: 'user',
            homePath: appServer.launchEnvironment.values.CODEX_HOME,
            rolloutPath: join(appServer.launchEnvironment.values.CODEX_HOME, 'sessions', 'fresh.jsonl') },
        });
        expect(JSON.stringify(owner.readSharedMetadata())).not.toContain('nativeExternalTranscriptSource');
      } finally {
        unwatch();
        publisher();
        await opened.operations.resetOrDisposeRuntime();
      }
    } finally {
      lifetime.abort();
    }
  });
});

async function openNativeReplayFixture(
  owner: Awaited<ReturnType<typeof createProtectedExternalReplayFixture>>, resume?: string,
  /** The Agent no longer has the resumed conversation, and nobody ever used it. */
  lost = false,
) {
  const { fixture, credentials } = owner;
  const { sessionId } = fixture;
  const listeners = new Set<Parameters<AgentSessionRuntime['watch']>[0]>();
  const pendingIdentityReports: Promise<unknown>[] = [];
  let sequence = 0;
  let requestSequence = 0;
  const contributions = createExternalContributionFixtures('codex');
  const codexHome = join(fixture.f.directory, 'codex-replay-home');
  const pluginId = 'happier.agent.codex';
  const plan = await createNativeAgentRuntimeSessionPlanFixture({
    backend: { ...contributions.backend, provenance: 'first_party', source: { kind: 'bundled' }, pluginId },
    agent: { ...contributions.agent, provenance: 'first_party', source: { kind: 'bundled' }, pluginId },
    lease: { ...createLease('codex'), pluginId },
    createSessionHostServiceOwners,
    ...(lost ? { sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: false } } : {}),
    runtime: { sessions: { open: async request => lost && request.kind === 'resume' ? Promise.reject(Object.assign(
      new Error('Unknown conversation'), { diagnostic: buildAgentResumeStateMissingDiagnostic({ providerErrorCode: -32602 }) })) : ({
      send: async () => ({ status: 'admitted' as const }),
      watch: listener => {
        listeners.add(listener);
        return { dispose: () => { listeners.delete(listener); } };
      },
      describeExternalTranscriptSource: ({ nativeSessionLogPath }) => nativeSessionLogPath
        ? { kind: 'codexHome', home: 'user', homePath: codexHome, rolloutPath: nativeSessionLogPath }
        : undefined,
      runtimeDescriptorV1: replayDescriptor,
      dispose: () => undefined,
    }) } },
    // The test supplies the runner's wire boundary. Dispatch parses and retires
    // real daemon operations using the fixture's already admitted runner.
    attestSessionOpen: async ({ signal: _signal, request, ...attestation }) => {
      const result = await fixture.dispatch({ ...attestation, kind: 'session.open.attest',
        requestId: `replay-native-open-${++requestSequence}`,
        request: AgentRuntimeDaemonSessionOpenRequestV1Schema.parse(request) });
      expect(result).toMatchObject({ ok: true, result: { status: attestation.phase === 'prepare' ? 'accepted' : 'recorded' } });
    },
    sessionInput: buildPluginSessionBindingInput({
      credentials: bindRequesterSessionCredentialScope({
        token: credentials.token,
        encryption: { type: 'dataKey', machineKey: credentials.encryption.machineKey, publicKey: credentials.encryption.publicKey },
      }, {
        serverId: 'session-home', serverHttpBaseUrl: 'https://session-home.test',
        requesterSession: {
          sessionId, attribution: fixture.f.bootstrap.attribution, homeServerIdentityId: fixture.f.bootstrap.homeServerIdentityId,
        },
      }),
      directory: fixture.cwd,
      startedBy: 'daemon',
      backendTarget: { kind: 'backend', backendId: 'codex' },
      ...(resume ? { resume } : {}),
    }),
  });
  const createRuntime = plan.config.createSessionRuntime;
  if (!createRuntime) throw new Error('Expected the native runtime factory');
  const runtime = await createRuntime({
    directory: fixture.cwd, metadata: {}, machineId: 'machine',
    session: createNativeSessionClientTestPort(sessionId, { canWriteOwnerMetadata: () => false, ...(lost ? {
      getMetadataSnapshot: () => createTestMetadata({ codexSessionId: resume }), flush: async () => undefined,
      readSessionTurnsProjection: async () => ({ v: 1, sessionId, updatedAt: 1, turns: [] }),
      fetchCommittedTranscriptIdentitySnapshot: async () => ({ complete: true, rows: [] }),
    } : {}) }),
    transcriptSession: {}, messageBuffer: {}, mcpServers: {}, permissionHandler: {}, getPermissionMode: () => 'default',
    setThinking: () => undefined, memoryRecallGuidanceEnabled: false,
    observeDaemonIdentityPublication: ({ result }: { result: Promise<unknown> }) => pendingIdentityReports.push(result),
  } as never);
  expect(runtime.daemonOpenIdentityPublication).toBe(resume && !lost ? 'descriptor' : 'create');
  const unsubscribe = runtime.operations.subscribeRuntimeEvents(() => {});
  return { codexHome, async report(providerSessionId: string, nativeSessionLogPath?: string, replacesProviderSessionId?: string) {
    for (const listener of listeners) {
      listener({ kind: 'provider-session-id', providerSessionId, nativeSessionLogPath, replacesProviderSessionId,
        sequence: ++sequence, sessionId, emittedAtMs: sequence });
    }
    await Promise.all(pendingIdentityReports.splice(0));
  }, async dispose() {
    unsubscribe();
    await runtime.operations.resetOrDisposeRuntime();
  } };
}

it('replays a protected native Start from its signed Session read after the native ID arrives first', async () => {
  const owner = await createProtectedExternalReplayFixture({});
  const native = await openNativeReplayFixture(owner);
  try {
    const sessions = join(native.codexHome, 'sessions', '2026', '07', '29');
    const rollout = join(sessions, `rollout-2026-07-29T08-00-00-${replayNativeId}.jsonl`);
    const message = 'accepted protected native history';
    await mkdir(sessions, { recursive: true });
    const stamp = '2026-07-29T08:00:00.000Z';
    await writeFile(rollout, [
      { type: 'session_meta', timestamp: stamp, payload: { id: replayNativeId, timestamp: stamp, cwd: owner.fixture.cwd } },
      { type: 'response_item', timestamp: stamp, payload: {
        type: 'message', role: 'assistant', content: [{ type: 'output_text', text: message }],
      } },
    ].map(row => JSON.stringify(row) + '\n').join(''), 'utf8');

    await native.report(replayNativeId);
    await native.report(replayNativeId, rollout);
    const shared = owner.readSharedMetadata();
    expect(shared).toBeTypeOf('object');
    expect(shared).not.toBeNull();
    expect(JSON.stringify(shared)).not.toContain('nativeExternalTranscriptSource');
    expect(JSON.stringify(shared)).not.toContain('codex-replay-home');
    const metadata = await owner.readForReplay();
    expect(metadata).toMatchObject({ codexSessionId: replayNativeId });
    const exact = deriveLinkFromHostedMetadata(metadata, { requireExactSource: true });
    expect(exact, 'Protected Start replay has no recorded native source').not.toBeNull();
    if (!exact) return;
    const contributionPath = '../../../../../packages/plugins/codex/src/agent/surfaces/sessions/external/contribution.js';
    const { createCodexExternalSessionsContribution } = await import(contributionPath) as {
      createCodexExternalSessionsContribution(options: { env: NodeJS.ProcessEnv }): AgentExternalSessionsContribution;
    };
    const external = createCodexExternalSessionsContribution({ env: { CODEX_HOME: native.codexHome } });
    const result = await external.pageTranscript({
      source: exact.source, remoteSessionId: exact.remoteSessionId, direction: 'older', maxItems: 10,
      maxSerializedBytes: 524_288, recordedNativeSource: true, signal: owner.fixture.signal,
      deadlineAtMs: Date.now() + 30_000, exec: createUnavailablePluginServices().exec,
      managedEndpointRead: async () => { throw new Error('No managed endpoint in the file-backed fixture'); },
      ripgrep: { run: async () => { throw new Error('No ripgrep in the exact-file fixture'); } },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.code);
    expect(JSON.stringify(result.value.items.map(item => item.raw))).toContain(message);
  } finally {
    await native.dispose();
  }
});

it('preserves the original protected External replay source when a resumed runner reports a different conversation or source', async () => {
  const source = { kind: 'codexHome', home: 'user', homePath: '/fixture/previous-codex',
    rolloutPath: '/fixture/previous-codex/sessions/rollout-original.jsonl' };
  const owner = await createProtectedExternalReplayFixture({
    codexSessionId: replayNativeId,
    runtimeDescriptorV1: { ...replayDescriptor,
      nativeExternalTranscriptSource: { machineId: 'machine', remoteSessionId: replayNativeId, source } },
  });
  const native = await openNativeReplayFixture(owner, replayNativeId);
  try {
    const otherRollout = join(native.codexHome, 'sessions', 'rollout-unrelated.jsonl');
    const unrelatedId = '22222222-2222-2222-2222-222222222222';
    await native.report(unrelatedId, otherRollout);
    await native.report(replayNativeId, otherRollout);

    // Exercise the daemon's stored-ID guard even if a runner submits a
    // committed create report directly instead of following the resume path.
    const rejected = await owner.fixture.dispatch({
      kind: 'session.open.attest', phase: 'commit', requestId: 'refuse-unrelated-native-source',
      request: { kind: 'create', sessionId: owner.fixture.sessionId, cwd: owner.fixture.cwd },
      providerSessionId: unrelatedId, awaitProviderSessionIdPersistence: true,
      nativeExternalTranscriptSource: { ...source, homePath: native.codexHome, rolloutPath: otherRollout },
    });
    expect(rejected).toMatchObject({ ok: false,
      error: { code: 'agent_runtime_daemon_service_provider_session_id_persistence_failed' } });
    const exact = deriveLinkFromHostedMetadata(await owner.readForReplay(), { requireExactSource: true });
    expect(exact).toMatchObject({ remoteSessionId: replayNativeId, source });
  } finally {
    await native.dispose();
  }
});

it('saves the new conversation of a protected Session whose unused one is gone, and forgets where the old one was', async () => {
  const owner = await createProtectedExternalReplayFixture({
    codexSessionId: replayNativeId,
    runtimeDescriptorV1: { ...replayDescriptor, nativeExternalTranscriptSource: { machineId: 'machine', remoteSessionId: replayNativeId,
      source: { kind: 'codexHome', home: 'user', homePath: '/fixture/gone-codex', rolloutPath: '/fixture/gone-codex/sessions/rollout-gone.jsonl' } } },
  });
  const native = await openNativeReplayFixture(owner, replayNativeId, true);
  try {
    const next = '33333333-3333-3333-3333-333333333333';
    await native.report(next);
    const metadata = await owner.readForReplay();
    expect(metadata).toMatchObject({ codexSessionId: next });
    expect(JSON.stringify(metadata)).not.toContain('gone-codex');
  } finally {
    await native.dispose();
  }
});

it('saves the thread a resumed protected Session went on in for its next open', async () => {
  const owner = await createProtectedExternalReplayFixture({ codexSessionId: replayNativeId, runtimeDescriptorV1: replayDescriptor });
  const native = await openNativeReplayFixture(owner, replayNativeId);
  try {
    const next = '44444444-4444-4444-4444-444444444444';
    await native.report(next, undefined, replayNativeId);
    expect(await owner.readForReplay()).toMatchObject({ codexSessionId: next });
  } finally {
    await native.dispose();
  }
});
