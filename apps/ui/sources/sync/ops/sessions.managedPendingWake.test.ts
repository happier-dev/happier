import { createSessionListSourceFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { indexedDB, IDBKeyRange } from 'fake-indexeddb';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createExternalActionAccountHttpBoundary, servedMachineActionRelayInstallationPublicKey } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { storage } from '@/sync/domains/state/storage';
import { enqueuePendingMessageV2 } from '@/sync/engine/pending/pendingQueueV2';
import { resetPendingQueueState, currentPendingEnqueueAck } from '@/sync/engine/pending/pendingQueueV2.testHelpers';
import { buildResumeSessionBaseOptionsFromSession } from '@/sync/domains/session/resume/resumeSessionBase';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import { ensureSessionRuntimeForPendingInput } from './sessions';
import { sync } from '@/sync/sync';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { SessionCurrentProjectionRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { ManagedMachineV1Schema, ManagedMachineInputRuntimeV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { observeMachinePresenceForTest } from '@/dev/testkit/harness/machinePresence';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';

vi.mock('socket.io-client', async (importOriginal) => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// Keep Machine routing, Account custody and codecs real through the Socket.IO boundary.
let runtimeRefusal: 'definite' | 'forbidden' | 'forbidden-acknowledgement' | 'unknown' | null = null;
const daemonRequests = installSessionActionRpcBoundary(request => {
    expect([`guest-a:${RPC_METHODS.SPAWN_HAPPY_SESSION}`, `guest-a:${RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE}`])
        .toContain(request.method);
    if (runtimeRefusal === 'forbidden') return { type: 'error', errorCode: RPC_ERROR_CODES.FORBIDDEN, errorMessage: 'Machine admission refused' };
    return runtimeRefusal === 'definite'
        // A definite non-hold launch refusal blocks the input; a person's Stop hold
        // instead stays queued (submitSessionUserMessage.test.ts "typed person hold").
        ? { type: 'error', errorCode: 'SPAWN_VALIDATION_FAILED', errorMessage: 'No connected account is available',
            errorDetail: { kind: 'launch_error', code: 'no_eligible_member', message: 'No connected account is available' } }
        : runtimeRefusal === 'unknown'
            ? { type: 'error', errorCode: 'SESSION_WEBHOOK_TIMEOUT', errorMessage: 'Runtime readiness is unknown' }
            : { type: 'success', sessionId: 'session-a' };
}, { transformAcknowledgement: acknowledgement => runtimeRefusal === 'forbidden-acknowledgement'
    ? { ok: false, error: 'Machine admission refused', errorCode: RPC_ERROR_CODES.FORBIDDEN } : acknowledgement });
installApprovalCommonModuleMocks();
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let disposeActionLoader: (() => void) | undefined;
beforeAll(async () => { await loadSyncSingletonForTests(); disposeActionLoader = await installRealActionExecutorModuleLoader(); });
afterAll(() => disposeActionLoader?.());
beforeEach(() => {
    runtimeRefusal = null;
    // This public submit persists custody before its HTTP enqueue. Keep that
    // owner real beneath an explicit browser persistence boundary.
    vi.stubGlobal('indexedDB', indexedDB);
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);
});
afterEach(async () => {
    await connection?.dispose();
    connection = undefined;
    resetRuntimeFetch(); invalidateAccountEncryptionModeCache(); vi.restoreAllMocks(); vi.unstubAllGlobals(); daemonRequests.length = 0;
});

// A new message goes to the Home, which queues it and wakes the computer (submitSessionDraft.test.ts).
// The App itself starts the Session for a message that already waits and is now sent by the person.
describe('queued managed input native prerequisite', () => {
    it.each(['cold-send-now', 'clone', 'stopped', 'running', 'shared-running', 'shared-native-unready', 'admitted-direct', 'admitted-wrong-target', 'runtime-refused', 'runtime-forbidden', 'runtime-forbidden-acknowledgement', 'runtime-unknown'] as const)('keeps queued input until its computer can run it (%s)', async (power) => {
        runtimeRefusal = power === 'runtime-refused' ? 'definite' : power === 'runtime-forbidden' ? 'forbidden'
            : power === 'runtime-forbidden-acknowledgement' ? 'forbidden-acknowledgement' : power === 'runtime-unknown' ? 'unknown' : null;
        const profileId = 'server-a';
        const accountId = 'wake-owner';
        const accountToken = createAccountTokenForTests(accountId, { currentAccount: true });
        await resetPendingQueueState({ serverId: profileId, accountId });
        const controller = power.startsWith('admitted-')
            ? null : { machineId: 'controller-a', installationId: 'installation-a' };
        const contribution = { pluginId: 'happier.machine.lima', localId: 'lima' };
        const session = createSessionFixture({
            id: 'session-a', serverId: profileId, active: false, activeAt: 1, presence: 0, pendingVersion: 2,
            metadata: { machineId: 'guest-a', path: '/project', flavor: 'claude', claudeSessionId: 'claude-a', claudeTranscriptPath: '/project/transcript.jsonl', host: 'guest',
                ...(power === 'clone' ? { homeDir: '/Users/lume' } : {}) },
            pendingActivationAuthorization: { status: 'waiting', requestId: 'request-a', requestedAt: 10, managedWakeTargetV1: {
                homeId: 'srv_home_a', managedId: 'managed-a', enrolledMachineId: 'guest-a', expectedIntentRevision: 1,
                ...(controller ? { controller } : {}), reason: 'admitted-work',
                origin: { kind: 'session-input', session: { homeId: 'srv_home_a', sessionId: 'session-a' }, pendingRequestId: 'request-a', requestedAt: 10 },
            } },
        });
        // The ordinary online-only wake has no managed-power admission. Another
        // Lume VM can share host/home strings; only the exact guest is started.
        if (power === 'clone' || runtimeRefusal) session.pendingActivationAuthorization = undefined;
        // Home signs the start of a Session on a managed computer; an ordinary own computer answers the App directly.
        const managed = power !== 'clone' && !runtimeRefusal;
        const opened: unknown[] = [];
        const signedOpen = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://server-a',
            serverIdentityId: 'srv_home_a', accountId, machineId: 'guest-a', actionId: 'session.open', tokenEpoch: 0,
            requesterInvocation: 'none', execute: input => {
                opened.push(input);
                return { ok: true, status: 'opened', sessionId: 'session-a', serverId: 'srv_home_a',
                    address: { serverId: 'srv_home_a', sessionId: 'session-a' } };
            },
        });
        // Every registered computer publishes its installation key; requests to it are sealed with that key.
        const installationPublicKey = await servedMachineActionRelayInstallationPublicKey();
        const machineRow = (id: string) => managed ? { ...createPlainMachineRowFixture({ id, accountId,
            machine: createMachineFixture({ id, installationPublicKey,
                ...(power === 'cold-send-now' ? { active: false, activeAt: 0 } : { activeAt: Date.now() }) }) }),
            managedMachineRef: { homeId: 'srv_home_a', managedId: 'managed-a' },
            managedInputRuntime: ManagedMachineInputRuntimeV1Schema.parse({ nativeReady: power !== 'shared-native-unready' && observedPower === 'running',
                wakeState: observedPower === 'stopped' ? 'asleep' : null }) }
            : createPlainMachineRowFixture({ id, accountId, machine: createMachineFixture({
            id, installationPublicKey, active: true, activeAt: Date.now(),
            metadata: { ...createMachineFixture().metadata!, host: 'guest', homeDir: '/Users/lume' },
        }) });
        const wireSession = SessionCurrentProjectionRecordV1Schema.parse({
            id: session.id, seq: session.seq, createdAt: session.createdAt, updatedAt: session.updatedAt,
            active: session.active, activeAt: session.activeAt, encryptionMode: 'plain',
            metadataLayoutVersion: 0, metadata: JSON.stringify(session.metadata), metadataVersion: session.metadataVersion,
            agentState: null, agentStateVersion: session.agentStateVersion, dataEncryptionKey: null, share: null,
            effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: session.access!.capabilities },
            responsibleAccountId: null, responsibleAccount: null, pendingVersion: session.pendingVersion, pendingCount: 0,
        });
        const paths: string[] = [];
        let admitted = false;
        let observedPower: 'stopped' | 'running' = power === 'running' || power.startsWith('shared-') || runtimeRefusal ? 'running' : 'stopped';
        const blockedReason = runtimeRefusal === 'definite' ? 'runtime_config_blocked' : 'session_input_target_unavailable';
        const blockedInputs: { localId: string; reason: string }[] = [];
        const managedRequests: string[] = [];
        connection = await restoreServerAccountForTest({
            serverUrl: 'https://server-a', serverIdentityId: 'srv_home_a', accountId,
            credentials: { token: accountToken },
            // Session reads by id use the batch wire; the boundary answers it from the per-Session facts below.
            request: createSessionReadBatchFetchBoundary(async (input, init) => {
                const url = new URL(String(input));
                expect(url.origin).toBe('https://server-a');
                if (url.pathname === '/v2/sessions/session-a/pending/request-a/delivery/block') {
                    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${accountToken}`);
                    const body: unknown = JSON.parse(String(init?.body));
                    expect(body).toEqual({ reason: blockedReason });
                    blockedInputs.push({ localId: 'request-a', reason: blockedReason });
                    return new Response(null, { status: 204 });
                }
                if (url.pathname === '/v2/sessions/session-a/pending' && init?.method !== 'POST') {
                    return Response.json({ pending: blockedInputs.length ? [{
                        localId: 'request-a', status: 'queued', position: 1, createdAt: 10, updatedAt: 11,
                        messageRole: 'user', authorAccountId: accountId, requestedAction: { v: 1, kind: 'enqueue' },
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Original queued input' }, meta: {} } },
                        deliveryState: 'blocked', deliveryBlockedReason: blockedReason,
                        deliveryStatus: { status: 'blocked', reason: blockedReason },
                        discardedAt: null, discardedReason: null,
                    }] : [] });
                }
                if (url.pathname === '/v2/sessions/session-a/pending/request-a/action' && init?.method === 'PATCH') {
                    const body: unknown = JSON.parse(String(init?.body));
                    expect(body).toEqual({ requestedAction: { v: 1, kind: 'send_now' } });
                    return Response.json({ didUpdate: true, requestedAction: { v: 1, kind: 'send_now' } });
                }
                if (url.pathname.startsWith('/v1/machines/managed/')) managedRequests.push(url.pathname);
                if (url.pathname === '/v1/features') {
                    const baseline = createRootLayoutFeaturesResponse();
                    return Response.json(createRootLayoutFeaturesResponse({ capabilities: {
                        session: { ...baseline.capabilities.session, pendingInput: { protocolVersion: 3 } },
                    } }));
                }
                if (url.pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
                if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (url.pathname === '/v1/account/encryption/currentness') return Response.json({
                    mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
                    recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
                });
                if (url.pathname === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
                if (url.pathname === '/v1/machines') return Response.json(power === 'clone'
                    ? [machineRow('guest-a'), machineRow('older-guest')] : [machineRow('guest-a')]);
                if (url.pathname === '/v1/machines/guest-a') return Response.json({ machine: machineRow('guest-a') });
                if (url.pathname === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body,
                    id => id === 'guest-a' || (power === 'clone' && id === 'older-guest') ? machineRow(id) : null);
                if (url.pathname === '/v2/sessions' || url.pathname === '/v2/sessions/active') {
                    // Keep the authoritative initial list and later refreshes on
                    // the same real Session, rather than racing a store override.
                    return Response.json(createSessionListSourceFixture({
                        sessions: url.pathname.endsWith('/active') ? [] : [{
                            ...wireSession,
                            ...(admitted ? { pendingActivationAuthorization: session.pendingActivationAuthorization ?? undefined } : {}),
                        }], nextCursor: null, hasNext: false,
                    }));
                }
                const signed = url.pathname.startsWith('/v1/actions/session.open') ? await signedOpen.handle(url, init) : null;
                if (signed) return signed;
                const bootstrap = createEmptyAccountBootstrapHttpResponse(url.pathname, init);
                if (bootstrap) return bootstrap;
                if (!['/v2/sessions/session-a/pending', '/v2/sessions/session-a', '/v1/machines/managed/actions/get', '/v1/machines/managed/actions/list'].includes(url.pathname)) {
                    return Response.json({ error: 'not_found' }, { status: 404 });
                }
                paths.push(url.pathname);
                if (url.pathname === '/v2/sessions/session-a/pending') {
                    admitted = true; return currentPendingEnqueueAck(init);
                }
                if (url.pathname === '/v2/sessions/session-a') {
                    return Response.json({ session: {
                        ...wireSession,
                        ...(admitted ? { pendingActivationAuthorization: session.pendingActivationAuthorization } : {}),
                    } });
                }
                expect(['/v1/machines/managed/actions/get', '/v1/machines/managed/actions/list']).toContain(url.pathname);
                if (power.startsWith('shared-')) return Response.json({ error: 'permission_denied' }, { status: 403 });
                const machine = ManagedMachineV1Schema.parse({
                    id: 'managed-a', homeId: 'srv_home_a', custodianAccountId: accountId,
                    launch: { provider: contribution, schemaVersion: 1, name: 'Guest', choices: {} },
                    resource: { contributionRef: contribution, schemaVersion: 1, value: {} },
                    controller, allocation: 'bound', creationState: 'active', enrolledMachineId: 'guest-a',
                    desired: 'start', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' },
                    wakeOnAcceptedMessage: controller !== null,
                    observation: { observedAt: 10, availability: 'present', power: observedPower, storage: 'retained' },
                });
                return Response.json(url.pathname.endsWith('/list') ? { machines: [machine] } : machine);
            }),
        });
        expect(connection.home).toMatchObject({ id: profileId, serverIdentityId: 'srv_home_a' });
        await sync.refreshSessions();
        await sync.ensureSessionVisibleForMessageRoute(session.id, { forceRefresh: true, hydrateMessages: false });
        expect(storage.getState().sessions[session.id], 'real HTTP list must hydrate the submitted Session').toMatchObject({ id: session.id });
        const account = await captureLazyActionAccountContext(profileId);
        // Public invocation custody uses the configured canonical profile key,
        // not the alias by which this Home was originally added.
        const scope = account.accountLifetime.scope;
        await sync.refreshMachines({ serverId: scope.serverId });
        observeMachinePresenceForTest(scope, power === 'clone' ? ['guest-a', 'older-guest'] : power === 'cold-send-now' ? [] : ['guest-a']);
        expect(scope.accountId).toBe(accountId);
        const beforeAdmission = storage.getState().sessions[session.id];
        if (!beforeAdmission) throw new Error('Real Session route did not hydrate the submitted Session');
        expect(beforeAdmission.serverId).toBe(scope.serverId);
        expect(beforeAdmission.pendingActivationAuthorization).toBeUndefined();
        const request = (path: string, init?: RequestInit) => account.request(path, init, { includeAuth: true });
        // The accepted-input refresh uses this real authority owner. Prove its
        // authenticated Account before attributing a failure to native wake.
        await runWithServerRequestAuthorityForServerAccountScope({ scope, activeRequest: request }, async (authority) => {
            expect(authority.scope).toEqual(scope);
            expect(account.accountLifetime.isCurrent()).toBe(true);
        });
        try {
            await enqueuePendingMessageV2({ sessionId: session.id, session: beforeAdmission, text: 'Original queued input',
                localId: 'request-a', encryption: null, outboxScope: scope, request, serverWireMode: 'pending_input_v3',
                requestedAction: { v: 1, kind: 'enqueue' }, accountLifetime: account.accountLifetime });
            expect(admitted).toBe(true);
            const queued = storage.getState().sessionPending[session.id]?.messages;
            expect(queued).toHaveLength(1);
            if (power.startsWith('admitted-')) {
                const originalInput = { sessionId: session.id, message: 'Original queued input' };
                const preparedWake = { action: 'machines.managed.power.set' as const, role: 'managed-wake',
                    input: { homeId: 'srv_home_a', managedId: power === 'admitted-wrong-target' ? 'other-managed' : 'managed-a',
                        when: 'now', expectedRevision: 1, intent: 'start' } };
                const invoked: unknown[] = [];
                const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user',
                    serverId: scope.serverId, actionRequestId: 'original-send', runtimeAccountId: accountId };
                const actionContext: ActionExecutorContext = { ...context,
                    hostReviewedChild: createHostReviewedChildPortV1({ actionId: 'session.message.send', input: originalInput,
                        context, plan: { children: [preparedWake] },
                        policies: [{ action: preparedWake.action, role: preparedWake.role, surface: 'ui', requiredActionIds: [] }],
                        // Native effect boundary deliberately refuses: this observes original custody,
                        // never fabricates a provider or claims a successful native power integration.
                        execute: async (input, _context, actionId) => {
                            expect(admitted, 'native power may only follow successful enqueue/ACK').toBe(true);
                            expect(actionId).toBe(preparedWake.action);
                            expect(input).toEqual(preparedWake.input);
                            invoked.push(input);
                            return { ok: false, errorCode: 'native_intent_unconfirmed', error: 'native_intent_unconfirmed' };
                        } }),
                };
                const resume = buildResumeSessionBaseOptionsFromSession({ sessionId: session.id, session,
                    resumeCapabilityOptions: {}, resumeTargetOverride: { machineId: 'guest-a', directory: '/project' } });
                if (!resume) throw new Error('Expected the original resumable Session');
                const current = await sync.refreshSessionForSubmit(session.id, { serverId: scope.serverId, accountLifetime: account.accountLifetime });
                if (!current?.pendingActivationAuthorization) throw new Error('Expected accepted input authority from Home');
                const ensured = await ensureSessionRuntimeForPendingInput({ ...resume, serverId: scope.serverId,
                    accountLifetime: account.accountLifetime, actionContext,
                    pendingActivationAuthorization: current.pendingActivationAuthorization,
                });
                expect(ensured).toMatchObject(power === 'admitted-wrong-target' ? { type: 'pending' }
                    : { type: 'error', rpcErrorCode: 'native_intent_unconfirmed' });
                expect(invoked).toEqual(power === 'admitted-wrong-target' ? [] : [preparedWake.input]);
                expect(storage.getState().sessionPending[session.id]?.messages).toHaveLength(1);
                expect(daemonRequests).toEqual([]);
                return;
            }
            const sendNow = () => sync.sendPendingMessageNow(session.id, { localId: 'request-a', createdAt: 10,
                text: 'Original queued input', rawRecord: queued?.[0]?.rawRecord }, { serverId: scope.serverId,
                accountLifetime: account.accountLifetime });
            if (runtimeRefusal) {
                await expect(sendNow()).rejects.toMatchObject({ code: runtimeRefusal === 'unknown' ? 'SESSION_WEBHOOK_TIMEOUT'
                    : runtimeRefusal === 'definite' ? 'no_eligible_member'
                    : runtimeRefusal === 'forbidden-acknowledgement' ? RPC_ERROR_CODES.FORBIDDEN : 'UNEXPECTED' });
                expect(daemonRequests).toHaveLength(1);
                expect(blockedInputs).toEqual([{ localId: 'request-a', reason: blockedReason }]);
                expect(storage.getState().sessionPending[session.id]?.messages).toMatchObject([{
                    localId: 'request-a', pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: blockedReason,
                }]);
                return;
            }
            const enqueueCount = paths.filter(path => path === '/v2/sessions/session-a/pending').length;
            const waits = power === 'stopped' || power === 'cold-send-now' || power === 'shared-native-unready';
            expect(await sendNow()).toEqual({ type: 'retry_scheduled' });
            const starts = () => managed ? opened.length : daemonRequests.length;
            expect(starts()).toBe(waits ? 0 : 1);
            if (power === 'stopped') {
                // The message keeps waiting; once its computer can run it, sending it again starts the Session.
                observedPower = 'running';
                await sync.refreshMachines({ serverId: scope.serverId });
                expect(await sendNow()).toEqual({ type: 'retry_scheduled' });
                expect(starts()).toBe(1);
            }
            expect(storage.getState().sessionPending[session.id]?.messages.map(message => message.localId)).toEqual(['request-a']);
            expect(paths.filter(path => path === '/v2/sessions/session-a/pending')).toHaveLength(enqueueCount);
            expect(blockedInputs).toEqual([]);
            expect(managedRequests.filter(path => path.endsWith('/power.set'))).toEqual([]);
        } finally { account.dispose(); }
    });
});
