import { createProviderAccountUsageStore } from '@/daemon/connectedServices/accountUsage/store';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createDeferred } from '@/testkit/async/deferred';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createProviderLaunchResourceScope } from '@/providers/lifecycle/resourceScope';
import { ConnectedServiceRuntimeRegistry } from '../connectedServices/runtimeRegistry/registry';
import { createOnChildExited } from '../sessions/onChildExited';
import type { SpawnResourceCleanupByKey } from '../sessions/cleanupSessionResources';
import { createRequesterSessionControlRuntimeFixture } from '../testkit/requesterSessionControlRuntimeFixture';
import type { TrackedSession } from '../types';
import { createRequesterSessionRuntimeContext } from './createRequesterSessionRuntimeContext';
import { createRequesterSessionAccountContextCustody } from './requesterSessionAccountContextCustody';
import { retireExactTerminalControlServiceability } from '../sessions/retireTerminalControlServiceability';
import { ExternalActionExecutionAuthorizationV1Schema, computeExternalActionRequestEnvelopeDigestV1, SessionMetadataTuplePatchV1Schema, createAccountScopedCryptoMaterialSnapshotV1,
  convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
  openSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol';
import { encryptSessionPayload } from '@/session/transport/encryption/sessionEncryptionContext';
import { encodeRequesterCredentials, type StoredCredentials } from '@/persistence';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { installOwnAccountSignIn } from '@/testkit/auth/ownAccountSignIn';
import { proveSessionRequesterRequestV1, readProvenSessionRequesterRequestV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { admitRequesterSessionBootstrap, createRequesterSessionRuntimeContextResolver, releaseUnretainedRequesterSessionRuntimeContext,
  type AdmittedRequesterSessionBootstrap } from './requesterSessionCredentials';
import { legacyPidSessionTrackingKey, type SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

it.each(['sign_in_withdrawn', 'before_exit', 'during_exit', 'before_cleanup_registration', 'collision_during_exit', 'shared_live_replacement', 'shared_retiring_replacement', 'shared_predecessor_recovery', 'concurrent_recovery', 'stop_publication', 'stop_publication_e2ee', 'stop_publication_failed', 'stop_publication_home_changed', 'message_in_use'] as const)(
  'retires current requester custody across %s',
  async replacement => {
    const directory = await mkdtemp(join(tmpdir(), 'requester-exit-lifetime-'));
    // The substituted Home authenticates this token; requester owners still
    // consume its real Account subject, including the Follow cache boundary.
    const requesterToken = `e30.${Buffer.from(JSON.stringify({ sub: 'bob', tokenEpoch: 1,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.fixture`;
    const custodianToken = `e30.${Buffer.from(JSON.stringify({ sub: 'alice' })).toString('base64url')}.fixture`;
    const accountMode = replacement === 'stop_publication_e2ee' ? 'e2ee' : 'plain';
    const machineKey = new Uint8Array(32).fill(23);
    const material = { type: 'dataKey' as const, machineKey, publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey };
    const contentKeyFingerprint = accountMode === 'e2ee'
      ? convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
        createAccountScopedCryptoMaterialSnapshotV1({
          accountEncryptionMode: 'e2ee', material, dataKeyPublicKey: material.publicKey,
        }).contentPublicKeyFingerprint)
      : null;
    const channel = await createRequesterCurrentnessSocketHarness();
    let releaseExitCleanup: (() => void) | undefined;
    let announceExitCleanup: (() => void) | undefined;
    const exitCleanupEntered = new Promise<void>(resolve => { announceExitCleanup = resolve; });
    const exitCleanupRelease = new Promise<void>(resolve => { releaseExitCleanup = resolve; });
    let pauseIncumbentCurrentness = false;
    let announceIncumbentCurrentness: (() => void) | undefined;
    let releaseIncumbentCurrentness: (() => void) | undefined;
    const incumbentCurrentnessEntered = new Promise<void>(resolve => { announceIncumbentCurrentness = resolve; });
    const incumbentCurrentnessRelease = new Promise<void>(resolve => { releaseIncumbentCurrentness = resolve; });
    let initialAdmissionAvailable = true;
    let initialBootstrap: AdmittedRequesterSessionBootstrap | undefined;
    let stopRunner: Readonly<{ pid: number; startTimeMs: number }> | undefined;
    // Home HTTP is the boundary; admission, requester construction, resource
    // transfer and the actual Session exit owner all execute real logic.
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/exit-cleanup-barrier')) {
        announceExitCleanup?.();
        await exitCleanupRelease;
        return { status: 200, data: {} };
      }
      if (url.endsWith('/incumbent-currentness-barrier')) {
        announceIncumbentCurrentness?.();
        await incumbentCurrentnessRelease;
        return { status: 200, data: {} };
      }
      if (url.endsWith('/initial-admission')) return { status: initialAdmissionAvailable ? 200 : 401, data: {} };
      // A withdrawn sign-in opens nothing at the Home any more.
      if (replacement === 'sign_in_withdrawn' && !initialAdmissionAvailable) return { status: 401, data: { error: 'invalid_token' } };
      const metadata = { machineId: 'machine', path: '/repo', ...(stopRunner ? {
        hostPid: stopRunner.pid, hostProcessStartTimeMs: stopRunner.startTimeMs,
        lifecycleState: 'running', terminal: { mode: 'plain' },
      } : {}) };
      return { status: 200, data: url.endsWith('/v2/sessions/bob-session')
        ? { session: createSessionRecordFixture({ id: 'bob-session', encryptionMode: accountMode,
          metadataLayoutVersion: 0, metadataVersion: 1,
          metadata: accountMode === 'e2ee' ? encryptSessionPayload({ ctx: { encryptionKey: material.machineKey,
            encryptionVariant: 'dataKey' }, payload: metadata }) : JSON.stringify(metadata), dataEncryptionKey: null, share: null }) }
        : url.endsWith('/profile') ? { id: 'bob' }
        : url.endsWith('/currentness')
          ? { mode: accountMode, version: 1, signingKeyFingerprint: null, contentKeyFingerprint, updatedAt: 1,
            recipientEnvelopeReadiness: accountMode === 'e2ee' ? { status: 'available' } : { status: 'unavailable', reason: 'plain_account' } }
          : accountMode === 'e2ee' && url.endsWith('/v2/account/settings') ? { content: null, version: 0 }
          : { content: { t: 'plain', v: {} }, version: 1 } };
    });
    let requester: Awaited<ReturnType<typeof createRequesterSessionRuntimeContext>> = null;
    let host: Awaited<ReturnType<typeof createRequesterSessionControlRuntimeFixture>> | null = null;
    let pendingExit: Promise<void> | null = null;
    let pendingResolution: Promise<Awaited<ReturnType<typeof createRequesterSessionRuntimeContext>>> | null = null;
    let pendingReplacementExit: Promise<void> | null = null;
    let retainedPredecessor: Awaited<ReturnType<typeof createRequesterSessionRuntimeContext>> = null;
    try {
      const registry = new ConnectedServiceRuntimeRegistry();
      const trackedSessions = new Map<SessionTrackingKey, TrackedSession>();
      host = await createRequesterSessionControlRuntimeFixture({ happyHomeDir: directory, activeServerDir: directory,
        serverId: 'bob-home', serverHttpBaseUrl: 'https://bob-home.test', machineId: 'machine', custodianAccountId: 'alice',
        credentials: { token: custodianToken, encryption: null }, connectedServicesMaterializationBaseDir: join(directory, 'materialized'),
        registry, trackedSessions, getRequester: () => requester, resolveQualifiedConnectedAccountV4Support: () => 'indeterminate',
        ...(replacement === 'message_in_use' ? {
          releaseRequesterSessionRuntimeContext: async context => await releaseUnretainedRequesterSessionRuntimeContext(context,
            [...trackedSessions.values()].map(session => session.requesterSessionRuntimeContext)),
          startup: { resolveSessionSpawnDirectTargetTransport: () => { throw new Error('A message uses no start transport'); },
            resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: 'srv_bob_home' }) },
        } : {}) });
      const switchCoordinator = host.runtime.connectedServiceAuthGroupPreTurnSwitchCoordinator;
      // An encrypted Session keeps its keys only on its own person's Machine.
      const requesterCredentials: StoredCredentials = { token: requesterToken, encryption: accountMode === 'e2ee' ? material : null };
      if (accountMode === 'e2ee') onTestFinished(await installOwnAccountSignIn({ directory, serverId: 'bob-home', accountId: 'bob', encryption: material }));
      const opened = { kind: 'requester_session_bootstrap_v1' as const, input: SessionSpawnNewInputV2Schema.parse({
        executionTarget: { serverId: 'bob-home', machineId: 'machine' }, directory: { kind: 'path', path: '/repo' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } }),
        requesterBootstrap: { v: 1 as const, disposition: 'ordinary_requester' as const, credentials: await encodeRequesterCredentials(requesterCredentials) },
      };
      // Only the person's own Machine asks for the proof; a plain Account has no key to make one.
      const request = accountMode === 'e2ee' ? proveSessionRequesterRequestV1(opened, resolveAccountProofKeys(requesterCredentials)) : opened;
      const admitBootstrap = async () => {
        const admitted = await admitRequesterSessionBootstrap({
          bootstrap: request.requesterBootstrap, provenRequest: readProvenSessionRequesterRequestV1(request),
          existingSessionId: 'bob-session',
          boundary: { serverId: 'bob-home', serverHttpBaseUrl: 'https://bob-home.test', happyHomeDir: directory },
          context: { signal: new AbortController().signal,
            machineAdmission: { actorAccountId: 'bob', custodianAccountId: accountMode === 'e2ee' ? 'bob' : 'alice', machineId: 'machine',
              installationId: host?.installation?.installationId ?? 'installation', role: 'use', encryptionMode: accountMode },
            verifyMachineAdmissionCurrent: async () => true },
        });
        if (!admitted) throw new Error('Missing real requester admission');
        const initial = initialBootstrap === undefined;
        initialBootstrap ??= admitted.admitted;
        // Machine permission was admitted once. The retained Home identity
        // observation still belongs to the runtime's local custody lifetime.
        admitted.admitted.bindRuntimeMachineAdmissionCurrentness(async () => true, async () => {
          if ((initial && (replacement === 'shared_predecessor_recovery' || replacement === 'concurrent_recovery'))
            || replacement === 'stop_publication_home_changed' || replacement === 'sign_in_withdrawn') {
            return (await axios.get('https://bob-home.test/initial-admission')).status === 200;
          }
          if (pauseIncumbentCurrentness) await axios.get('https://bob-home.test/incumbent-currentness-barrier');
          return true;
        });
        return admitted.admitted;
      };
      const createRuntime = async (bootstrap: AdmittedRequesterSessionBootstrap) => {
        const runtime = await createRequesterSessionRuntimeContext({ providerAccountUsageStore: createProviderAccountUsageStore(), bootstrap,
          activeServerDir: directory, connectedServicesMaterializationBaseDir: join(directory, 'materialized'),
          resolveQualifiedConnectedAccountV4Support: () => 'indeterminate',
          coordinatorInput: { machineId: 'machine', machineIdProvider: () => 'machine', runtimeId: 'runtime', happyHomeDir: directory,
            logger: { debug() {}, info() {}, warn() {} },
            processEnv: { HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: '0', HAPPIER_CONNECTED_SERVICES_QUOTAS_ENABLED: '0' },
            trackedSessionsByKey: trackedSessions, connectedServiceRuntimeRegistry: registry,
            connectedServiceAuthGroupPreTurnSwitchCoordinator: switchCoordinator },
        });
        if (!runtime) throw new Error('Missing real requester runtime');
        return runtime;
      };
      const createRequester = async () => await createRuntime(await admitBootstrap());
      requester = await createRequester();
      const initialRequester = requester;
      if (replacement === 'concurrent_recovery') {
        const key = legacyPidSessionTrackingKey(process.pid);
        const tracked: TrackedSession = { trackingKey: key, pid: process.pid, happySessionId: 'bob-session',
          startedBy: 'daemon', requesterSessionRuntimeContext: initialRequester };
        trackedSessions.set(key, tracked);
        const firstCurrentnessEntered = createDeferred();
        const releaseFirstCurrentness = createDeferred();
        let holdFirstCandidate = true;
        const resolveRequester = createRequesterSessionRuntimeContextResolver({ trackedSessions, recoverBootstrap: admitBootstrap,
          getCreateRuntime: () => async bootstrap => {
            const runtime = await createRuntime(bootstrap);
            if (holdFirstCandidate) {
              holdFirstCandidate = false;
              bootstrap.bindRuntimeMachineAdmissionCurrentness(async () => true, async () => {
                firstCurrentnessEntered.resolve();
                await releaseFirstCurrentness.promise;
                return true;
              });
            }
            return runtime;
          },
        });
        initialAdmissionAvailable = false;
        const attribution = initialRequester.bootstrap.attribution;
        const commitRecovery = resolveRequester('bob-session', attribution);
        try {
          await Promise.race([firstCurrentnessEntered.promise, commitRecovery.then(() => {
            throw new Error('Requester recovery settled before reaching the Home witness');
          })]);
          const startupRecovery = await resolveRequester('bob-session', attribution);
          if (!startupRecovery) throw new Error('Missing current requester from startup recovery');
          requester = startupRecovery;
          releaseFirstCurrentness.resolve();
          expect((await commitRecovery) === startupRecovery).toBe(true);
          expect(tracked.requesterSessionRuntimeContext).toBe(startupRecovery);
          expect(await startupRecovery.isCurrent()).toBe(true);
          expect(await resolveRequester('bob-session', { ...attribution, accountId: 'another-account' })).toBeNull();
        } finally {
          releaseFirstCurrentness.resolve();
          await commitRecovery;
        }
        return;
      }
      const launchScope = createProviderLaunchResourceScope();
      const retainsInitial = replacement === 'before_cleanup_registration' || replacement === 'shared_predecessor_recovery';
      if (!retainsInitial) launchScope.register(() => initialRequester.dispose());
      if (replacement === 'during_exit' || replacement === 'collision_during_exit') {
        // Pause the real reverse-order cleanup at a genuine HTTP boundary.
        launchScope.register(async () => { await axios.get('https://bob-home.test/exit-cleanup-barrier'); });
      }
      if (!retainsInitial) {
        await initialRequester.dispose();
        requester = await createRequester();
      }
      expect(await requester.isCurrent()).toBe(true);

      const child = spawn(process.execPath, ['-e', 'process.exitCode = 1'], { cwd: directory, stdio: 'ignore' });
      const exited = new Promise<Readonly<{ code: number | null; signal: NodeJS.Signals | null }>>((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', (code, signal) => resolve({ code, signal }));
      });
      const pid = child.pid;
      if (pid === undefined) throw new Error('Missing fixture process identity');
      const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(pid), pid, happySessionId: 'bob-session', startedBy: 'daemon',
        requesterSessionRuntimeContext: initialRequester };
      trackedSessions.set(tracked.trackingKey, tracked);
      const transferred = launchScope.transfer();
      if (!transferred && !retainsInitial) throw new Error('Missing real launch resource custody');
      const spawnCleanupByKey: SpawnResourceCleanupByKey = transferred ? new Map([[tracked.trackingKey, transferred]]) : new Map();
      const onChildExited = createOnChildExited({ trackedSessionsByKey: trackedSessions,
        spawnResourceCleanupByKey: spawnCleanupByKey, sessionAttachCleanupByKey: new Map(),
        getApiMachineForSessions: () => null });
      const exit = await exited;
      expect(exit.code).toBe(1);
      if (replacement === 'sign_in_withdrawn') {
        tracked.processStartTimeMs = 100;
        tracked.requesterSessionRuntimeContext = requester;
        initialAdmissionAvailable = false;
        pendingExit = host.runtime.onChildExited(pid, { reason: 'process-exited', ...exit });
        await pendingExit;
        expect(trackedSessions.size, 'An ended Session must not stay listed because its person signed out').toBe(0);
        return;
      }
      if (replacement === 'message_in_use') {
        tracked.requesterSessionRuntimeContext = requester;
        const installationId = host.installation!.installationId;
        const target = { kind: 'session' as const, sessionId: 'bob-session' };
        const envelope = { v: 1 as const, requestId: 'message-at-exit', target,
          input: { sessionId: 'bob-session', message: 'Sent while the Session ends', localId: 'message-at-exit', reply: 'none' } };
        const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
        onTestFinished(() => post.mockRestore());
        const message = await host.runtime.externalActionIngressOwner!.prepareRequesterAccountContext!({
          authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'bob-message', binding: {
            accountId: 'bob', custodianAccountId: 'alice', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
            serverIdentityId: 'srv_bob_home', machineId: 'machine', installationId, actionId: 'session.message.send', requestId: envelope.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), target } }) });
        if (!message) throw new Error('Expected the message to be admitted for its sender');
        const isCurrent = message.authorization.requesterAccountProjection!.isCurrent;
        expect(await isCurrent()).toBe(true);
        pendingExit = onChildExited(pid, { reason: 'process-exited', ...exit });
        await pendingExit;
        expect(trackedSessions.size).toBe(0);
        expect(await isCurrent(), 'A message taken before the Session ended keeps its sender\'s sign-in').toBe(true);
        await message.dispose?.();
        expect(await requester.isCurrent(), 'The end of the message releases the sign-in').toBe(false);
        return;
      }
      if (replacement.startsWith('stop_publication')) {
        const expectedRunner = { pid, startTimeMs: 100 };
        stopRunner = expectedRunner;
        tracked.processStartTimeMs = stopRunner.startTimeMs;
        tracked.requesterSessionRuntimeContext = requester;
        const custody = createRequesterSessionAccountContextCustody({ trackedSessions,
          resolveRequesterSessionRuntimeContext: async () => requester,
          releaseRequesterSessionRuntimeContext: context => releaseUnretainedRequesterSessionRuntimeContext(context,
            [...trackedSessions.values()].map(session => session.requesterSessionRuntimeContext)),
          externalActionAccountId: 'alice', serverId: 'bob-home', machineId: 'machine', isRetired: () => false });
        const patch = vi.spyOn(axios, 'patch').mockImplementation(async (_url, body) => {
          const tuple = SessionMetadataTuplePatchV1Schema.parse(body);
          if (tuple.mode !== 'owner' && tuple.mode !== 'owner_migration') throw new Error('Expected owner tuple mutation');
          if (replacement === 'stop_publication_failed') throw new Error('Fixture Home write failed');
          return { status: 200, data: { success: true, metadataLayoutVersion: 1,
            sharedMetadata: { version: (tuple.mode === 'owner' ? tuple.sharedMetadata.expectedVersion : tuple.source.metadata.version) + 1 },
            agentState: { version: tuple.mode === 'owner' ? tuple.agentState.expectedVersion : tuple.source.agentState.version } } };
        });
        try {
          const publication = custody.withSessionAccountContext('bob-session', async context => {
            if (!context) throw new Error('Missing admitted requester Account');
            pendingExit = onChildExited(pid, { reason: 'process-exited', ...exit });
            await pendingExit;
            expect(trackedSessions.size).toBe(0);
            if (replacement === 'stop_publication_home_changed') initialAdmissionAvailable = false;
            // Stop captured this Account before physical exit; its exact final
            // publication follows the real runner resource/requester cleanup.
            return await retireExactTerminalControlServiceability({ sessionId: 'bob-session',
              credentials: context.bootstrap.credentials, currentness: { verifyCurrent: () => context.isCurrent() },
              terminalMode: 'plain', expectedRunner, stoppedAt: 1234 });
          });
          if (replacement === 'stop_publication_failed') await expect(publication).rejects.toThrow('Fixture Home write failed');
          else if (replacement === 'stop_publication_home_changed') {
            await expect(publication).rejects.toMatchObject({ code: 'session_publisher_authority_lost' });
            expect(patch).not.toHaveBeenCalled();
          } else {
            await expect(publication).resolves.toBe('retired');
            const tuple = SessionMetadataTuplePatchV1Schema.parse(patch.mock.calls.at(-1)?.[1]);
            if (tuple.mode !== 'owner' && tuple.mode !== 'owner_migration') throw new Error('Expected owner tuple mutation');
            const envelope = tuple.mode === 'owner' ? tuple.ownerMetadata : tuple.target.ownerMetadata;
            const opened = openSessionOwnerMetadataEnvelopeV1(accountMode === 'e2ee'
              ? { accountMode, material, envelope } : { accountMode, envelope });
            expect(opened).toMatchObject({ ok: true, ownerMetadata: { runtime: { lifecycleState: 'stopped', lifecycleStateSince: 1234 } } });
          }
          expect(await requester.isCurrent(), 'Final publication releases the last operation custody').toBe(false);
          const retiredRequester = requester;
          expect(() => retiredRequester.subscribeAccountSettingsSnapshot(() => {}, {})).toThrow();
        } finally {
          patch.mockRestore();
        }
        return;
      }
      if (replacement === 'shared_predecessor_recovery') {
        retainedPredecessor = initialRequester;
        trackedSessions.set(legacyPidSessionTrackingKey(process.pid), { trackingKey: legacyPidSessionTrackingKey(process.pid),
          pid: process.pid, happySessionId: 'bob-session', startedBy: 'terminal',
          requesterSessionRuntimeContext: initialRequester });
        initialAdmissionAvailable = false;
        const resolveRequester = createRequesterSessionRuntimeContextResolver({ trackedSessions,
          recoverBootstrap: admitBootstrap,
          getCreateRuntime: () => async bootstrap => {
            initialAdmissionAvailable = true;
            return await createRuntime(bootstrap);
          },
        });
        const recovered = await resolveRequester('bob-session');
        if (!recovered) throw new Error('Missing actual recovered requester');
        requester = recovered;
        expect(tracked.requesterSessionRuntimeContext).toBe(recovered);
        // Failed admission withdraws authority; it must not be revived. The
        // published subscription API independently observes physical retirement.
        expect(await initialRequester.isCurrent()).toBe(false);
        expect(() => {
          const unsubscribe = initialRequester.subscribeAccountSettingsSnapshot(() => {}, {});
          unsubscribe();
        }, 'One replaced pointer must not physically retire another tracked PID\'s requester resources').not.toThrow();
      }
      if (replacement === 'before_exit' || replacement === 'shared_live_replacement' || replacement === 'shared_retiring_replacement') tracked.requesterSessionRuntimeContext = requester;
      if (replacement === 'shared_live_replacement') {
        // Foreground adoption can lend the same requester to a distinct live
        // tracked PID. The actual test process is its OS presence witness.
        trackedSessions.set(legacyPidSessionTrackingKey(process.pid), { trackingKey: legacyPidSessionTrackingKey(process.pid),
          pid: process.pid, happySessionId: 'bob-session', startedBy: 'terminal',
          requesterSessionRuntimeContext: requester });
      }
      if (replacement === 'shared_retiring_replacement') {
        const replacementChild = spawn(process.execPath, ['-e', 'process.exitCode = 1'], { cwd: directory, stdio: 'ignore' });
        const replacementExit = new Promise<Readonly<{ code: number | null; signal: NodeJS.Signals | null }>>((resolve, reject) => {
          replacementChild.once('error', reject);
          replacementChild.once('exit', (code, signal) => resolve({ code, signal }));
        });
        const replacementPid = replacementChild.pid;
        if (replacementPid === undefined) throw new Error('Missing replacement fixture process identity');
        const replacementTracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(replacementPid), pid: replacementPid, happySessionId: 'bob-session', startedBy: 'terminal',
          requesterSessionRuntimeContext: requester };
        trackedSessions.set(replacementTracked.trackingKey, replacementTracked);
        const replacementScope = createProviderLaunchResourceScope();
        replacementScope.register(async () => {
          await axios.get('https://bob-home.test/exit-cleanup-barrier');
          // The genuine dependent cleanup still consumes requester custody.
          expect(requester?.readAccountSettingsSnapshot()).toBeDefined();
        });
        const replacementCleanup = replacementScope.transfer();
        if (!replacementCleanup) throw new Error('Missing replacement fixture cleanup');
        spawnCleanupByKey.set(replacementTracked.trackingKey, replacementCleanup);
        const observedReplacementExit = await replacementExit;
        expect(observedReplacementExit.code).toBe(1);
        pendingReplacementExit = onChildExited(replacementPid, { reason: 'process-exited', ...observedReplacementExit });
        await exitCleanupEntered;
        expect(replacementTracked.reportMarkerCustody?.retiring).toBe(true);
      }
      if (replacement === 'collision_during_exit') {
        const incumbentRequester = requester;
        const resolveRequester = createRequesterSessionRuntimeContextResolver({ trackedSessions,
          recoverBootstrap: admitBootstrap,
          getCreateRuntime: () => async bootstrap => {
            const recovered = await createRuntime(bootstrap);
            if (pauseIncumbentCurrentness) return recovered;
            tracked.requesterSessionRuntimeContext = incumbentRequester;
            pauseIncumbentCurrentness = true;
            return recovered;
          },
        });
        pendingResolution = resolveRequester('bob-session');
        await incumbentCurrentnessEntered;
      }
      pendingExit = onChildExited(pid, { reason: 'process-exited', ...exit });
      if (replacement === 'during_exit' || replacement === 'collision_during_exit') {
        await exitCleanupEntered;
        expect(trackedSessions.get(tracked.trackingKey)).toBe(tracked);
        if (replacement === 'during_exit') {
          expect(tracked.requesterSessionRuntimeContext).toBe(initialRequester);
          tracked.requesterSessionRuntimeContext = requester;
        } else {
          expect(tracked.reportMarkerCustody?.retiring).toBe(true);
          releaseIncumbentCurrentness?.();
          const afterExit = await pendingResolution;
          if (!afterExit) throw new Error('A start must not be refused because the last runner is just ending');
          expect(afterExit === requester || afterExit === tracked.requesterSessionRuntimeContext,
            'The ending runner must not lend its own sign-in').toBe(false);
          expect(afterExit.bootstrap.attribution).toEqual(initialRequester.bootstrap.attribution);
          expect(await afterExit.isCurrent()).toBe(true);
          await afterExit.dispose();
        }
        releaseExitCleanup?.();
      }
      await pendingExit;
      const shared = replacement === 'shared_live_replacement' || replacement === 'shared_retiring_replacement';
      expect(trackedSessions.size).toBe(shared || replacement === 'shared_predecessor_recovery' ? 1 : 0);
      expect(await requester.isCurrent(), 'Requester authority must follow its remaining tracked owner').toBe(shared);
      if (replacement === 'shared_predecessor_recovery') {
        expect(() => {
          const unsubscribe = initialRequester.subscribeAccountSettingsSnapshot(() => {}, {});
          unsubscribe();
        }).not.toThrow();
      }
      if (replacement === 'shared_retiring_replacement') {
        releaseExitCleanup?.();
        await pendingReplacementExit;
        expect(trackedSessions.size).toBe(0);
        expect(await requester.isCurrent(), 'The final dependent cleanup must retire shared requester custody').toBe(false);
      }
    } finally {
      releaseExitCleanup?.();
      releaseIncumbentCurrentness?.();
      try {
        await Promise.all([pendingExit, pendingResolution, pendingReplacementExit]);
      } finally {
        try {
          await requester?.dispose();
          await retainedPredecessor?.dispose();
          await initialBootstrap?.dispose();
        } finally {
          try {
            await host?.dispose();
          } finally {
            get.mockRestore();
            await channel.close();
            await rm(directory, { recursive: true, force: true });
          }
        }
      }
    }
  },
);
