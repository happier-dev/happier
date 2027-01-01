import { deriveMachineInstallationMlDsa65PublicKey } from '@happier-dev/protocol/machines/identity/installationSignature';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { decodeBase64 } from 'privacy-kit';
import { Server } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { deriveSessionCreationTagV1, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER, serializeAutomationStoredDefinitionExecutionRecipeV1 } from '@happier-dev/protocol';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { SESSION_MANAGER_NOTICE_HTTP_PATH_V1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { buildSessionFollowReceiverChangeEntityIdV1 } from '@happier-dev/protocol/sessions/follow/changes';
import { CURRENT_MACHINE_OPERATION_PROTOCOL_CAPABILITIES_V1 } from '../../../../../cli/src/api/apiMachine';
import { ApiClient } from '../../../../../cli/src/api/api';
import { mintSessionTrackingKey, trackSession, type TrackedSessionMap } from '../../../../../cli/src/daemon/sessions/sessionTrackingKey';
import { runWithServerHttpBaseUrl } from '../../../../../cli/src/api/client/serverHttpBaseUrl';
import { configuration } from '../../../../../cli/src/configuration';
import { fetchServerFeaturesSnapshot } from '../../../../../cli/src/features/serverFeaturesClient';
import { ConnectedServiceRuntimeRegistry } from '../../../../../cli/src/daemon/connectedServices/runtimeRegistry/registry';
import { readInstallationIdentityIfExistsSync, readOrCreateInstallationIdentity } from '../../../../../cli/src/daemon/identity/store';
import { bootstrapMachineSyncRuntime, retireMachineSyncRuntimeAttempt } from '../../../../../cli/src/daemon/machine/bootstrapMachineSyncRuntime';
import { withConfiguredDaemonTestHome } from '../../../../../cli/src/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createRequesterSessionControlRuntimeFixture } from '../../../../../cli/src/daemon/testkit/requesterSessionControlRuntimeFixture';
import { createRequesterSessionRuntimeContext } from '../../../../../cli/src/daemon/sessionEncryption/createRequesterSessionRuntimeContext';
import { bindRequesterSessionRuntimeMachineAdmissionCurrentness, createRequesterSessionCredentialCustody, createRequesterSessionRuntimeContextResolver,
    listRequesterSessionCredentialBindings, resolveRequesterSessionBootstrapFromCustody, type RequesterSessionRuntimeContext } from '../../../../../cli/src/daemon/sessionEncryption/requesterSessionCredentials';
import { releaseUnretainedRequesterSessionRuntimeContext } from '../../../../../cli/src/daemon/sessionEncryption/requesterSessionRuntimeContextLifetime';
import { readStoredCredentialsForServerId, writeStoredCredentialsForServerId } from '../../../../../cli/src/persistence';
import { createCliRegistryHostV1 } from '../../../../../cli/src/registries/createCliRegistryHost';
import { buildSessionMetadataEnvelopeCreateFields } from '../../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createTestMetadata } from '../../../../../cli/src/testkit/backends/sessionMetadata';
import { startSocket } from '@/app/api/socket';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { accountRoutes } from '@/app/api/routes/account/accountRoutes';
import { registerAuthPingRoute } from '@/app/api/routes/auth/registerAuthPingRoute';
import { changesRoutes } from '@/app/api/routes/changes/changesRoutes';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { sessionRoutes } from '@/app/api/routes/session/sessionRoutes';
import { auth } from '@/app/auth/auth';
import { claimAutomationRun } from '@/app/automations/automationClaimService';
import { cancelAutomationRun, failAutomationRun, startAutomationRun, succeedAutomationRun } from '@/app/automations/automationRunService';
import { stopLocalMachinePresenceTimeout } from '@/app/presence/timeout';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { readStoredSessionInputAdmissionReceipt } from '@/app/session/messages/sessionInputAdmission';
import { applySessionTurnMutation } from '@/app/session/sessionWriteService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAutomationSessionLifecycleFixtureFields } from '@/testkit/automationSessionLifecycleFixture';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { sourceKeyForSessionFollowSourceV1 } from './sessionFollowSourceIdentity';

// The Home's routes, change feed and sockets and the Machine daemon's own sync
// run for real over loopback. The test only ends the member's turn and its Run:
// it never reads, offers or delivers a notice itself.
describe('Crew lead notice after a member turn-end Run', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'follow-turn-end-run-', initAuth: true, env: {
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: 'true' } });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    // A Stop before the Run starts cancels it; a Stop while it runs leaves its outcome unknown. Both end it.
    it.each([
        ['succeeded', 'while the daemon is connected'],
        ['failed', 'while the daemon is connected'],
        ['cancelled', 'while the daemon is connected'],
        ['outcome_uncertain', 'while the daemon is connected'],
        // Turn and Run both end while the daemon's own connect reads run, before it reads what changed.
        ['cancelled', 'just as the daemon connects'],
        // The crew belongs to a person who only uses this computer; its daemon is signed in as the computer's owner.
        ['cancelled', 'while the daemon is connected', 'guest'],
        // Its own open sign-in hears of the change as well, so the lead is asked twice.
        ['cancelled', 'while the daemon is connected', 'guest whose lead is running'],
        ['cancelled', 'while the daemon is connected', 'guest who is not signed in on it'],
    ] as const)('tells the lead "finished" once when the Run ends %s %s, and nothing while it is open (crew of the %s)', async (ending, moment, person = 'owner') => {
        await withConfiguredDaemonTestHome({ prefix: 'follow-turn-end-run-', env: { HAPPIER_SOCKET_TRANSPORTS: 'websocket' } }, async ({ homeDir }) => {
            const serverId = configuration.activeServerId;
            const homeId = await getOrCreateServerIdentityId();
            const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const isGuest = person !== 'owner';
            const account = !isGuest ? owner : await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const installation = await readOrCreateInstallationIdentity();
            const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, active: true,
                installationId: installation.installationId, installationMlDsa65PublicKey: Uint8Array.from(deriveMachineInstallationMlDsa65PublicKey(Buffer.from(installation.privateKey, 'base64url'))),
                metadata: encodePlainMachineStoredContent({ host: 'crew', platform: process.platform, happyCliVersion: 'test', homeDir, happyHomeDir: homeDir }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                operationProtocolCapabilities: CURRENT_MACHINE_OPERATION_PROTOCOL_CAPABILITIES_V1, operationProtocolCapabilitiesRevision: 1 } });
            const token = await auth.createToken(owner.id, undefined, { signIn: 'new', kind: 'terminal', authority: 'account_automation' });
            await db.machine.update({ where: { id: machine.id }, data: { signInId: (await auth.verifyToken(token))?.signIn?.id } });
            await writeStoredCredentialsForServerId(serverId, { token, encryption: null });
            const credentials = await readStoredCredentialsForServerId(serverId);
            if (!credentials) throw new Error('The daemon sign-in was not stored');
            const createSession = async () => {
                const fields = buildSessionMetadataEnvelopeCreateFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
                    credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain', metadata: createTestMetadata({ machineId: machine.id }), agentState: null });
                const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), active: true, lastActiveAt: new Date(),
                    // Its runner is connected; without this the Home asks the daemon to start it again.
                    runtimeActivityState: 'idle', runtimeActivityObservedAt: BigInt(Date.now()), runtimeActivityRevision: 1n,
                    encryptionMode: 'plain', metadataLayoutVersion: fields.metadataLayoutVersion, metadata: fields.sharedMetadata.ciphertext,
                    ownerMetadata: JSON.stringify(fields.ownerMetadata), agentState: fields.agentState } });
                await db.accessKey.create({ data: { accountId: account.id, machineId: machine.id, sessionId: session.id, data: 'opaque-session-key' } });
                return await db.session.update({ where: { id: session.id }, data: { runtimeMachineTarget: { homeId, accountId: account.id,
                    sessionId: session.id, machineId: machine.id, installationId: installation.installationId } } });
            };
            if (isGuest) expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: machine.id,
                principal: { kind: 'account', accountId: account.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
            // The guest's Run belongs on a computer of their own; only its end matters here.
            const runMachine = !isGuest ? machine : await db.machine.create({ data: { id: randomUUID(), accountId: account.id, active: true,
                installationId: randomUUID(), metadata: encodePlainMachineStoredContent({ host: 'own', platform: process.platform, happyCliVersion: 'test', homeDir, happyHomeDir: homeDir }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                operationProtocolCapabilities: CURRENT_MACHINE_OPERATION_PROTOCOL_CAPABILITIES_V1, operationProtocolCapabilitiesRevision: 1 } });
            const member = await createSession();
            const lead = await createSession();
            await db.sessionFollowEdge.create({ data: { sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: member.id }),
                sourceSessionId: member.id, destinationSessionId: lead.id, relation: 'manager', managerSourceSessionId: member.id,
                policyJson: JSON.stringify({ preset: 'important' }) } });
            const definition = serializeAutomationStoredDefinitionExecutionRecipeV1({ v: 1, templateVersion: 1,
                template: { t: 'plain', v: { v: 1, prompt: 'Review the completed turn.' } }, triggerEvidence: null,
                target: { kind: 'newSession', spawn: { executionTarget: { serverId: homeId, machineId: runMachine.id },
                    directory: { kind: 'path', path: homeDir }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } } });
            if (definition.kind !== 'available') throw new Error('Turn-end Run definition unavailable');
            const automation = await db.automation.create({ data: { accountId: account.id, name: 'Turn review', enabled: true,
                targetType: 'new_session', templateCiphertext: definition.serialized, templateVersion: 1,
                assignments: { create: { machineId: runMachine.id, enabled: true } } } });
            await db.automationTrigger.create({ data: { automationId: automation.id, kind: 'sessionLifecycle',
                ...await createAutomationSessionLifecycleFixtureFields({ automationId: automation.id, kind: 'sessionLifecycle',
                    sourceSessionId: member.id, events: ['parentTurnCompleted'], policy: { kind: 'everyMatch' } }) } });

            const app = createAuthenticatedTestApp({ authentication: 'real' });
            let leadReads = 0;
            app.addHook('onResponse', async request => { if (request.url === `/v2/sessions/${lead.id}/follows/inactive-observations`) leadReads++; });
            const ownerReadsOfLead: string[] = [];
            app.addHook('onResponse', async request => {
                if (request.headers.authorization === `Bearer ${token}` && request.url.includes(lead.id)) ownerReadsOfLead.push(request.url);
            });
            const connectReads = Promise.withResolvers<void>();
            const endedOnConnect = Promise.withResolvers<void>();
            let endOnConnect = moment === 'just as the daemon connects';
            let catchingUp = false;
            app.addHook('onResponse', async request => { if (request.url.startsWith(SESSION_MANAGER_NOTICE_HTTP_PATH_V1)) connectReads.resolve(); });
            app.addHook('preHandler', async request => {
                if (!endOnConnect || !catchingUp || !request.url.startsWith('/v2/changes')) return;
                endOnConnect = false;
                await connectReads.promise;
                await completeTurn().then(run => cancelRun(run.id)).then(endedOnConnect.resolve, endedOnConnect.reject);
            });
            registerAuthPingRoute(app);
            accountRoutes(app);
            changesRoutes(app);
            featuresRoutes(app);
            machinesRoutes(app);
            sessionRoutes(app);
            sessionPendingRoutes(app);
            const closeSockets = startSocket(app);
            const io = app.machineDaemonPresence;
            if (!(io instanceof Server)) throw new Error('Expected the Home Socket.IO server');
            const origin = await app.listen({ port: 0, host: '127.0.0.1' });
            const api = await runWithServerHttpBaseUrl(origin, () => ApiClient.create(credentials));
            const opened = await runWithServerHttpBaseUrl(origin, () => api.getMachine(machine.id));
            if (!opened) throw new Error('Machine snapshot fixture was not readable');
            const client = await runWithServerHttpBaseUrl(origin, () => api.machineSyncClient(opened, undefined, {
                getServerFeaturesSnapshot: () => fetchServerFeaturesSnapshot({ serverUrl: origin }) }));
            // Connecting also pushes changes of its own, so only the daemon knows which read is its catch-up.
            const feed = client as unknown as { syncChangesOnConnect(demand: { reason: string }, signal?: AbortSignal): Promise<void> };
            const syncChanges = feed.syncChangesOnConnect.bind(client);
            feed.syncChangesOnConnect = (demand, signal) => { catchingUp = demand.reason !== 'live'; return syncChanges(demand, signal); };
            const caughtUpLeads: string[] = [];
            client.onSessionFollowRulesChanged(async change => { if (change?.continuityReset) caughtUpLeads.push(...change.receiverSessionIds ?? []); });
            // Counts what the daemon has finished doing about the lead since it connected.
            let handledWakes = 0;
            const followChanges = client as unknown as { notifySessionFollowRulesChanged(change: { receiverSessionIds?: readonly string[] }): Promise<void> };
            const notifyFollowChange = followChanges.notifySessionFollowRulesChanged.bind(client);
            followChanges.notifySessionFollowRulesChanged = async (change, ...rest) => {
                await notifyFollowChange(change, ...rest);
                if (change.receiverSessionIds?.includes(lead.id)) handledWakes++;
            };
            const connectCatchUp = new Promise<void>(resolve => { client.onSessionFollowRulesChanged(async change => { if (change?.continuityReset) resolve(); }); });
            const resolveCurrentMachineExecutionOriginContext = async () => ({ serverIdentityId: homeId, machineId: machine.id });
            const registry = new ConnectedServiceRuntimeRegistry();
            const trackedSessions: TrackedSessionMap = new Map();
            const attribution = { serverId, accountId: account.id, machineId: machine.id, installationId: installation.installationId };
            const boundary = { machineId: machine.id, daemonToken: credentials.token, readInstallation: readInstallationIdentityIfExistsSync,
                getObservedServerIdentityId: async () => homeId, isHomeCurrent: () => true };
            if (isGuest && person !== 'guest who is not signed in on it') for (const session of [member, lead]) await createRequesterSessionCredentialCustody({ happyHomeDir: homeDir,
                sessionId: session.id, attribution, homeServerIdentityId: homeId, credentials: { encryption: null,
                    token: await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' }) } });
            const requesterContexts = createRequesterSessionRuntimeContextResolver({ trackedSessions,
                recoverBootstrap: ({ sessionId, attribution: expectedAttribution, signal }) => resolveRequesterSessionBootstrapFromCustody({
                    happyHomeDir: homeDir, serverId, serverHttpBaseUrl: origin, sessionId, signal, machineAdmissionBoundary: boundary,
                    readInstalledAccountCredentials: async () => credentials, ...(expectedAttribution ? { expectedAttribution } : {}) }),
                getCreateRuntime: () => async bootstrap => {
                    bindRequesterSessionRuntimeMachineAdmissionCurrentness({ bootstrap, boundary });
                    return await createRequesterSessionRuntimeContext({ bootstrap, activeServerDir: configuration.activeServerDir,
                        providerAccountUsageStore: host.runtime.resolveProviderAccountUsageStore(bootstrap.attribution),
                        connectedServicesMaterializationBaseDir: join(homeDir, 'materialized'), resolveQualifiedConnectedAccountV4Support: () => 'indeterminate',
                        coordinatorInput: { machineId: machine.id, machineIdProvider: () => machine.id, runtimeId: 'crew', happyHomeDir: homeDir,
                            logger: { debug() {}, info() {}, warn() {} }, processEnv: { HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: '0', HAPPIER_CONNECTED_SERVICES_QUOTAS_ENABLED: '0' },
                            trackedSessionsByKey: trackedSessions, connectedServiceRuntimeRegistry: registry,
                            connectedServiceAuthGroupPreTurnSwitchCoordinator: host.runtime.connectedServiceAuthGroupPreTurnSwitchCoordinator } });
                } });
            // Tells the case when the daemon has finished asking for the guest's own Sessions on connect.
            let openContexts = 0, usedContexts = 0;
            const resolveRequesterSessionRuntimeContext: typeof requesterContexts = async (...args) => {
                openContexts++;
                const context = await requesterContexts(...args);
                if (context) usedContexts++; else openContexts--;
                return context;
            };
            const releaseRequesterSessionRuntimeContext = async (context: RequesterSessionRuntimeContext) => {
                await releaseUnretainedRequesterSessionRuntimeContext(context, [...trackedSessions.values()].map(tracked => tracked.requesterSessionRuntimeContext));
                openContexts--;
            };
            const host = await createRequesterSessionControlRuntimeFixture({ happyHomeDir: homeDir, activeServerDir: configuration.activeServerDir,
                serverId, serverHttpBaseUrl: origin, machineId: machine.id, custodianAccountId: owner.id, credentials,
                connectedServicesMaterializationBaseDir: join(homeDir, 'materialized'), registry, trackedSessions,
                getRequester: () => null, resolveRequesterSessionRuntimeContext, releaseRequesterSessionRuntimeContext, getApiMachineForSessions: () => client,
                resolveQualifiedConnectedAccountV4Support: () => 'indeterminate', startup: { resolveCurrentMachineExecutionOriginContext } });
            let ownSignInAsks = 0;
            const runLead = async () => {
                const context = await requesterContexts(lead.id, attribution);
                if (!context) throw new Error('The running lead has no sign-in');
                trackSession(trackedSessions, { trackingKey: mintSessionTrackingKey(), startedBy: 'daemon', pid: process.pid, happySessionId: lead.id,
                    requesterWorkAttributionV1: attribution, requesterSessionRuntimeContext: { ...context,
                        bindSessionFollowSourceReconciliation: (reconcile, signal) => context.bindSessionFollowSourceReconciliation(
                            async source => { await reconcile(source); ownSignInAsks++; }, signal) } });
            };
            const unexpectedStart = async () => { throw new Error('The running lead must not be started again'); };
            const notices = () => db.sessionPendingMessage.findMany({ where: { sessionId: lead.id } });
            // The daemon moves its feed position only after it has acted on every change before it.
            // A guest's changes are not in that feed: there it has acted once it asked again for the lead and let go of the guest's sign-in.
            let answeredReads = 0;
            const daemonCaughtUp = () => vi.waitFor(async () => {
                if (isGuest) {
                    expect(leadReads, 'the daemon asks for the lead of a guest').toBeGreaterThan(answeredReads);
                    expect(openContexts).toBe(0);
                    answeredReads = leadReads;
                    return;
                }
                const latest = await db.accountChange.findFirstOrThrow({ where: { accountId: account.id, OR: [{ kind: 'session' },
                    { entityId: buildSessionFollowReceiverChangeEntityIdV1(lead.id) }] }, orderBy: { cursor: 'desc' } });
                expect(client.readAccountChangesCheckpoint()?.after).toBeGreaterThanOrEqual(latest.cursor);
            }, { timeout: 15_000 });
            const turn = { v: 1, sessionId: member.id, turnId: 'member-turn' };
            const authentication = createPresentUserSessionAccessAuthentication({ env: {} });
            const startedAt = Date.now();
            expect(await applySessionTurnMutation({ actorUserId: account.id, authentication,
                mutation: { ...turn, action: 'begin', mutationId: 'begin', observedAt: startedAt, initiator: 'user' } })).toMatchObject({ ok: true, didApply: true });
            const completeTurn = async () => {
                // What the member's own runner writes before its turn settles.
                const answer = { type: 'codex', data: { type: 'message', message: 'The member is done.' } };
                const ready = { type: 'event', id: randomUUID(), data: { type: 'ready', completedTurnId: turn.turnId } };
                for (const [index, content] of [answer, ready].entries()) await db.sessionMessage.create({ data: { sessionId: member.id, seq: index + 1,
                    localId: 'id' in content ? content.id : randomUUID(), messageRole: 'id' in content ? 'event' : 'agent',
                    content: { t: 'plain', v: { role: 'agent', content } },
                    transcriptObservationProvenance: { kind: 'non_dependent', source: 'external' } } });
                await db.session.update({ where: { id: member.id }, data: { seq: 2, latestReadyEventSeq: 2, runtimeActivityState: 'idle',
                    runtimeActivityActiveCount: 0, runtimeActivityRevision: 1n, runtimeActivityObservedAt: BigInt(startedAt) } });
                expect(await applySessionTurnMutation({ actorUserId: account.id, authentication,
                    mutation: { ...turn, action: 'complete', mutationId: 'complete', observedAt: startedAt + 1 } })).toMatchObject({ ok: true, didApply: true });
                const run = await db.automationRun.findFirstOrThrow({ where: { causeSourceSessionId: member.id } });
                expect(run.state).toBe('queued');
                return run;
            };
            const cancelRun = async (runId: string) => expect(await cancelAutomationRun({ accountId: account.id, runId })).toMatchObject({ state: ending });
            const runtime = await runWithServerHttpBaseUrl(origin, () => bootstrapMachineSyncRuntime({ cliVersion: 'test', machineId: machine.id,
                credentials, machine: opened, requesterServerId: serverId, preferredHost: 'crew', happyHomeDir: homeDir, happyLibDir: homeDir,
                filesystemAccessPolicy: { kind: 'osUser' }, takeoverRequested: false, isShuttingDown: () => false,
                createConnectedApiMachine: () => client, attachTransferRuntimeStatePublisher: async () => {},
                startAutomationWorkerForMachine: () => null, startMemoryWorkerForMachine: async () => null, startVoiceInferenceWorkerForMachine: async () => null,
                spawnSessionForInternalResume: unexpectedStart, spawnSession: unexpectedStart, stopSession: async () => ({ status: 'stopped' }),
                isSessionAlreadyRunning: async () => true, resolveCurrentMachineExecutionOriginContext,
                // This Account has no connected accounts to reconcile.
                reconcileConnectedServicesProjection: async () => {},
                resolveRequesterSessionRuntimeContext, releaseRequesterSessionRuntimeContext,
                readRequesterSessionCredentialBindings: () => listRequesterSessionCredentialBindings({ happyHomeDir: homeDir, serverId,
                    machineId: machine.id, installationId: installation.installationId }),
                dispatchSessionFollowOccurrence: host.runtime.dispatchSessionFollowOccurrence, loadLocalSessionMetadataForHandoff: async () => null,
                beforeShutdown: async () => {}, requestShutdown: () => {}, directPeerServerLifecycle: null,
                directTransferRegistryHost: createCliRegistryHostV1(), connectedServiceRefreshLoopHandle: null,
                connectedServiceQuotasLoopHandle: null, daemonServerWorkScheduler: {} as never }));
            try {
                await vi.waitFor(() => expect(client.isMachineControlRegistrationReady()).toBe(true), { timeout: 15_000 });
                await connectCatchUp;
                await vi.waitFor(() => expect(client.hasCurrentAccountChangesFeed()).toBe(true), { timeout: 15_000 });
                if (person === 'guest who is not signed in on it') {
                    await cancelRun((await completeTurn()).id);
                    // One wake for the turn and one for the Run.
                    await vi.waitFor(() => expect(handledWakes).toBeGreaterThanOrEqual(2), { timeout: 15_000 });
                    expect(ownerReadsOfLead, 'the computer owner never asks for a guest').toEqual([]);
                    expect(await notices()).toEqual([]);
                    return;
                }
                if (moment === 'just as the daemon connects') {
                    await endedOnConnect.promise;
                    await daemonCaughtUp();
                    expect(caughtUpLeads, 'the catch-up is what named the lead').toContain(lead.id);
                    await vi.waitFor(async () => expect(await notices()).not.toEqual([]), { timeout: 15_000 });
                } else {
                    if (isGuest) {
                        await vi.waitFor(() => { expect(usedContexts).toBeGreaterThan(0); expect(openContexts).toBe(0); }, { timeout: 15_000 });
                        if (person === 'guest whose lead is running') await runLead();
                        answeredReads = leadReads;
                    }
                    const run = await completeTurn();
                    await daemonCaughtUp();
                    expect(leadReads).toBeGreaterThan(0);
                    expect(await notices()).toEqual([]);

                    if (ending === 'cancelled') await cancelRun(run.id);
                    else {
                        const claimed = await claimAutomationRun({ accountId: account.id, machineId: machine.id, leaseDurationMs: 60_000 });
                        if (claimed.run?.id !== run.id || !claimed.accountCurrentness) throw new Error('The turn-end Run was not claimed');
                        const attempt = { accountId: account.id, runId: run.id, machineId: machine.id, attempt: claimed.run.attempt };
                        const started = await startAutomationRun({ ...attempt, accountCurrentness: claimed.accountCurrentness });
                        if (!started) throw new Error('The turn-end Run did not start');
                        const produced = await db.session.create({ data: { accountId: account.id, encryptionMode: 'plain', metadata: '{}',
                            tag: deriveSessionCreationTagV1({ callerCreationNamespace: `automation:${automation.id}`, creationKey: `automation-run:${run.id}` }) } });
                        await daemonCaughtUp();
                        expect(await notices()).toEqual([]);
                        const report = { ...attempt, accountCurrentness: started.accountCurrentness };
                        expect(ending === 'succeeded' ? await succeedAutomationRun({ ...report, producedSessionId: produced.id })
                            : ending === 'failed' ? await failAutomationRun({ ...report, errorCode: 'review_failed' })
                                : await cancelAutomationRun({ accountId: account.id, runId: run.id })).toMatchObject({ state: ending });
                    }
                }
                await daemonCaughtUp();
                // One change can reach the daemon as several hints; the guest's last one is known only by its notice.
                if (isGuest) await vi.waitFor(async () => expect(await notices()).not.toEqual([]), { timeout: 15_000 });
                if (person === 'guest whose lead is running') await vi.waitFor(() => { expect(handledWakes).toBeGreaterThanOrEqual(2); expect(ownSignInAsks).toBeGreaterThan(0); }, { timeout: 15_000 });
                const delivered = await notices();
                expect(delivered.map(row => readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt)?.followDeliveryV1)).toMatchObject([
                    { original: { sourceSessionId: member.id, sourceTurn: { id: turn.turnId, status: 'completed' } } }]);

                // A reconnect asks again for everything the lead has not read; it still gets this one notice only.
                const readsBeforeReconnect = leadReads;
                for (const socket of io.sockets.sockets.values()) if (socket.data.machineId === machine.id) socket.conn.close();
                await vi.waitFor(() => expect(leadReads).toBeGreaterThan(readsBeforeReconnect), { timeout: 20_000 });
                await daemonCaughtUp();
                expect((await notices()).map(row => row.localId)).toEqual(delivered.map(row => row.localId));
            } finally {
                await retireMachineSyncRuntimeAttempt(runtime);
                for (const tracked of trackedSessions.values()) await tracked.requesterSessionRuntimeContext?.dispose();
                await client.shutdown();
                await host.dispose();
                await closeSockets();
                await stopLocalMachinePresenceTimeout();
                await app.close();
            }
        });
    }, 120_000);
});
