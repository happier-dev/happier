import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred, createSessionFixture, standardCleanup } from '@/dev/testkit';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { buildUiActionDispatchRequestV1 } from '@happier-dev/protocol/actions/clientDispatchV1';
import { createUiClientActionReverseHandler } from './clientActionReverseDispatch';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { PENDING_INPUT_PROTOCOL_VERSION_V4 } from '@happier-dev/protocol/clientCompatibility/primitives';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';

// HTTP, device credentials and native confirmation are the only substituted boundaries.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
const { Modal } = await import('@/modal');

beforeEach(async () => {
    await homes.reset();
    await loadSyncSingletonForTests();
    // A prior directly admitted action may leave a one-shot native decision unused.
    vi.mocked(Modal.confirm).mockReset();
    vi.mocked(Modal.confirm).mockResolvedValue(true);
    vi.mocked(Modal.alert).mockClear();
});
afterEach(async () => { await standardCleanup(); await homes.reset(); });

const actionIds = ['session.pending.markHandled', 'session.pending.dismiss', 'session.pending.sendAsNew', 'session.pending.action.set'] as const;
type RecoveryActionId = typeof actionIds[number];

async function targetFixture(actionId: RecoveryActionId, approval: boolean | 'ask' = false, indexCase?: {
    workflowsEnabled: boolean; indexReply: 'missing' | 'empty' | 'unreachable' | 'refused';
}) {
    const host = indexCase ? `pending-index-${indexCase.workflowsEnabled}-${indexCase.indexReply}` : 'pending-recovery';
    const serverId = await homes.addHome({ name: 'Pending Home', serverUrl: `https://${host}.test`, accountId: 'pending-owner', active: false });
    await homes.addHome({ name: 'Focused Home', serverUrl: 'https://pending-focused.test', accountId: 'focused-owner' });
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    const baseline = createRootLayoutFeaturesResponse();
    const features = createRootLayoutFeaturesResponse({ capabilities: { session: { ...baseline.capabilities.session,
        pendingInput: { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V4 } } } });
    if (indexCase) {
        expect(tryWriteServerEnabledBitInPlace(features, 'workflows', indexCase.workflowsEnabled)).toBe(true);
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    }
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    if (approval === 'ask') await homes.requireUiApproval(serverId, actionId);
    if (approval === true) await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
    const targetExecutionRunId = actionId === 'session.pending.markHandled' || actionId === 'session.pending.action.set' ? undefined : 'run/one';
    const owner = `/v2/sessions/session/pending`;
    const target = targetExecutionRunId ? '/v2/sessions/session/execution-runs/run%2Fone/pending' : owner;
    const operation = actionId === 'session.pending.markHandled' ? 'handled' : actionId === 'session.pending.dismiss' ? 'dismiss' : 'send-as-new';
    const path = actionId === 'session.pending.action.set' ? `${target}/input/action` : `${target}/input/delivery/${operation}`;
    const requestedAction = { v: 1, kind: 'enqueue' } as const;
    homes.answer(serverId, `${actionId === 'session.pending.action.set' ? 'PATCH' : 'POST'} ${path}`,
        { body: actionId === 'session.pending.action.set' ? { ok: true, didUpdate: true, requestedAction }
            : actionId === 'session.pending.sendAsNew' ? { ok: true, newLocalId: 'replacement' } : { ok: true } });
    homes.answer(serverId, `GET ${target}?includeDiscarded=1`, { body: { pending: [] } });
    const input = { sessionId: 'session', localId: 'input', serverId, ...(targetExecutionRunId ? { targetExecutionRunId } : {}),
        ...(actionId === 'session.pending.action.set' ? { requestedAction, resumeWhenAvailable: true } : {}) };
    const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId, expectedAccountId: 'pending-owner' };
    return { serverId, path, input, context };
}

describe('registered UI Pending recovery Action delivery', () => {
    it.each([
        { workflowsEnabled: false, indexReply: 'missing', reads: [0, 0, 0] },
        // Each new invocation can recover a failed index read.
        { workflowsEnabled: true, indexReply: 'missing', reads: [1, 1, 1] },
        { workflowsEnabled: true, indexReply: 'empty', reads: [1, 0, 0] },
        // A dropped idempotent Home request gets one transport retry per demanded read.
        { workflowsEnabled: true, indexReply: 'unreachable', reads: [2, 2, 2] },
        { workflowsEnabled: true, indexReply: 'refused', reads: [1, 1, 1] },
    ] as const)('uses index demand for Workflows enabled=$workflowsEnabled and a $indexReply index', async ({ workflowsEnabled, indexReply, reads }) => {
        const { path, serverId, input, context } = await targetFixture('session.pending.action.set', false, { workflowsEnabled, indexReply });
        const indexPath = AUTOMATION_ACTION_INDEX_HTTP_PATH_V1;
        const indexReplies = {
            missing: { status: 404, body: { error: 'not_found' } },
            empty: { body: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) },
            unreachable: { dispatchThenFail: true },
            refused: { status: 503, body: { error: 'database_connection_unavailable' } },
        };
        homes.answer(serverId, `GET ${indexPath}`, indexReplies[indexReply]);
        const result = { ok: true, result: { didUpdate: true, requestedAction: { v: 1, kind: 'enqueue' } } };
        const reason = workflowsEnabled ? {
            missing: 'not_found', empty: null, unreachable: 'server_unreachable', refused: 'database_connection_unavailable',
        }[indexReply] : null;
        const notices = reason ? { automationNotices: [{ code: 'action_automations_not_checked', reason }] } : {};
        const counts: number[] = [];
        for (let i = 0; i < reads.length; i++) {
            const before = homes.requestsFor(indexPath).length;
            const execution = await createDefaultActionExecutor().execute('session.pending.action.set', input, context);
            counts.push(homes.requestsFor(indexPath).length - before);
            expect(execution).toEqual({ ...result, ...notices });
        }
        expect(counts).toEqual(reads);
        expect(homes.requestsFor(path)).toHaveLength(3);
    });

    it.each([undefined, 'run/one'])('requeues the exact discarded identity for %s through the existing restore owner', async targetExecutionRunId => {
        const { serverId, context } = await targetFixture('session.pending.action.set');
        const base = targetExecutionRunId ? '/v2/sessions/session/execution-runs/run%2Fone/pending' : '/v2/sessions/session/pending';
        const path = `${base}/input/restore`;
        homes.answer(serverId, `POST ${path}`, { body: { ok: true } });
        homes.answer(serverId, `GET ${base}?includeDiscarded=1`, { body: { pending: [] } });
        expect(await createDefaultActionExecutor().execute(ActionIdSchema.parse('session.pending.requeue'),
            { sessionId: 'session', localId: 'input', serverId, ...(targetExecutionRunId ? { targetExecutionRunId } : {}) }, context))
            .toEqual({ ok: true, result: { ok: true } });
        expect(homes.requestsFor(path)).toMatchObject([{ serverId }]);
        expect(homes.requests.filter(request => request.method === 'DELETE')).toEqual([]);
    });

    it('preserves a custody refusal when Remove executes withdrawal instead of legacy deletion', async () => {
        const { serverId, context } = await targetFixture('session.pending.action.set');
        const path = '/v2/sessions/session/pending/input/withdraw';
        homes.answer(serverId, `POST ${path}`, { body: { ok: true, outcome: 'already_delivered' } });
        expect(await createDefaultActionExecutor().execute('session.pending.withdraw',
            { sessionId: 'session', localId: 'input', serverId }, context))
            .toEqual({ ok: true, result: { outcome: 'already_delivered' } });
        expect(homes.requestsFor(path)).toMatchObject([{ serverId }]);
        expect(homes.requests.filter(request => request.method === 'DELETE')).toEqual([]);
    });

    it.each([
        { deliveryIntent: 'steer_now', outcome: 'updated' },
        { deliveryIntent: 'interrupt_and_send', outcome: 'updated' },
        { deliveryIntent: 'steer_now', outcome: 'delivering' },
        { deliveryIntent: 'interrupt_and_send', outcome: 'committed' },
        { deliveryIntent: 'interrupt_and_send', outcome: 'already-sent' },
        { deliveryIntent: 'interrupt_and_send', outcome: 'removed' },
    ] as const)('answers $deliveryIntent on the exact Home when the Pending input is $outcome', async ({ deliveryIntent, outcome }) => {
        const serverIdentityId = 'srv_pending_recovery';
        const serverId = await homes.addHome({ name: 'Pending Home', serverUrl: 'https://pending-recovery.test',
            serverIdentityId, accountId: 'pending-owner', currentAccount: true, active: false });
        await homes.addHome({ name: 'Focused Home', serverUrl: 'https://pending-focused.test', accountId: 'focused-owner' });
        const baseline = createRootLayoutFeaturesResponse();
        const features = createRootLayoutFeaturesResponse({ capabilities: {
            serverIdentity: { serverIdentityId },
            session: { ...baseline.capabilities.session, pendingInput: { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V4 } },
        } });
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        await answerExternalActionAccountForHome(homes, serverId, {
            actionId: 'session.open', machineId: 'pending-machine', tokenEpoch: 0,
            custodian: { accountId: 'machine-owner', displayName: 'Machine owner' },
            requesterInvocation: 'credentials',
            execute(input, { requestId }) {
                expect(input).toMatchObject({ sessionId: 'session', intent: 'resume' });
                expect(requestId).toBe('input');
                return { status: 'opened', sessionId: 'session', serverId: serverIdentityId };
            },
        });
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId, expectedAccountId: 'pending-owner' };
        const { storage } = await import('@/sync/domains/state/storage');
        const session = createSessionFixture({ id: 'session', serverId, encryptionMode: 'plain', active: true,
            thinking: true, thinkingAt: Date.now(), presence: 'online',
            metadata: { path: '/repo', host: 'machine', machineId: 'pending-machine', flavor: 'claude', version: '999.0.0' } });
        storage.setState({ sessions: { session } });
        homes.answer(serverId, 'GET /v2/sessions/session', { body: createPlainSessionByIdResponseFixture(session) });
        storage.getState().upsertPendingMessage('session', { id: 'input', localId: 'input', text: 'Retain this input',
            source: 'server_pending', deliveryStatus: 'accepted', pendingOutboxScope: { serverId: serverIdentityId, accountId: 'pending-owner' },
            createdAt: 1, updatedAt: 1, rawRecord: { role: 'user', content: { type: 'text', text: 'Retain this input' }, meta: {} } });
        const path = '/v2/sessions/session/pending/input/action';
        const requestedAction = { v: 1, kind: deliveryIntent === 'steer_now' ? 'steer_now' : 'send_now' };
        if (outcome === 'updated') {
            homes.answer(serverId, `PATCH ${path}`, { body: { ok: true, didUpdate: true, requestedAction } });
            const result = await createDefaultActionExecutor().execute('session.pending.sendNow',
                { sessionId: 'session', localId: 'input', serverId, deliveryIntent }, context);
            expect(result, result.ok ? undefined : result.errorCode).toMatchObject({ ok: true, result: { type: 'retry_scheduled' } });
        } else {
            const message = storage.getState().sessionPending.session!.messages[0]!;
            const deliveryRow = outcome === 'delivering' ? [{
                localId: message.localId, content: { t: 'plain', v: message.rawRecord }, status: 'queued',
                deliveryState: 'delivering', position: 1, createdAt: 1, updatedAt: 2,
            }] : [];
            const patchResponse = outcome === 'delivering' ? { status: 409, body: { error: 'action-conflict' } }
                : outcome === 'already-sent' ? { status: 409, body: { error: 'already-sent' } }
                : { status: 404, body: { error: 'not-found' } };
            homes.answer(serverId, `PATCH ${path}`, patchResponse);
            const pendingSnapshot = '/v2/sessions/session/pending?includeDiscarded=1&includeNativeAnswers=1';
            homes.answer(serverId, `GET ${pendingSnapshot}`, { body: { pending: deliveryRow, pendingVersion: 2 } });
            const lookup = '/v2/sessions/session/messages/by-local-id/input';
            homes.answer(serverId, `GET ${lookup}`, outcome === 'committed'
                ? { body: { message: { id: 'committed', seq: 1, localId: message.localId, createdAt: 1, updatedAt: 2,
                    content: { t: 'plain', v: message.rawRecord } } } } : { status: 404 });
            await homes.setActionPolicy(serverId, 'session.pending.sendNow', 'ui', 'allowed');
            vi.mocked(Modal.confirm).mockResolvedValue(false);
            const { sendPendingMessageWithIntent } = await import('@/components/sessions/pending/pendingMessageSendActions');
            await sendPendingMessageWithIntent({ sessionId: 'session', serverId, expectedAccountId: 'pending-owner',
                session, message, deliveryIntent, executor: createDefaultActionExecutor() });
            if (outcome === 'committed') {
                expect(Modal.confirm).toHaveBeenCalledWith(expect.any(String), expect.any(String),
                    expect.objectContaining({ destructive: true }));
            } else {
                expect(Modal.confirm).not.toHaveBeenCalled();
            }
            expect(Modal.alert).toHaveBeenCalledTimes(outcome === 'removed' ? 1 : 0);
            if (outcome === 'already-sent') {
                expect(homes.requestsFor(pendingSnapshot)).toMatchObject([{ serverId, method: 'GET' }]);
                expect(storage.getState().sessionPending.session?.messages).toEqual([]);
            }
            expect(homes.requestsFor(lookup)).toEqual(outcome === 'delivering' || outcome === 'already-sent'
                ? [] : [expect.objectContaining({ serverId })]);
        }
        expect(homes.requestsFor(path)).toMatchObject([{ serverId }]);
        expect(homes.requestsFor('/v1/actions/session.open')).toEqual([]);
        expect(homes.requests.filter(request => request.method === 'DELETE')).toEqual([]);
    });
    it.each(['person', 'agent', 'approved agent', 'only waits'] as const)('lets the Home release a held message to a Machine that runs the Session without the person\'s sign-in (%s)', async release => {
        const { serverId, context } = await targetFixture('session.pending.action.set');
        const session = createSessionFixture({ id: 'session', serverId, encryptionMode: 'plain', active: false,
            metadata: { path: '/repo', host: 'machine', machineId: 'shared-machine', flavor: 'claude', version: '999.0.0',
                sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestedAtMs: 30, requestId: 'stop' } } });
        const { storage } = await import('@/sync/domains/state/storage');
        storage.setState({ sessions: { session } });
        homes.answer(serverId, 'GET /v2/sessions/session', { body: createPlainSessionByIdResponseFixture(session) });
        await publishMachineInventoryForTest({ serverId, accountId: 'pending-owner' }, [createHydratedPlainMachineFixture({ id: 'shared-machine',
            accountId: 'machine-owner', machine: { activeAt: Date.now(), access: { custodian: { accountId: 'machine-owner', displayName: 'Machine owner' },
                role: 'use', resourceMode: 'plain', accessState: 'ready', sessionStart: 'scoped' } } })]);
        storage.getState().upsertPendingMessage('session', { id: 'input', localId: 'input', text: 'Retain this input',
            source: 'server_pending', deliveryStatus: 'accepted', pendingOutboxScope: { serverId, accountId: 'pending-owner' },
            createdAt: 20, updatedAt: 25, rawRecord: { role: 'user', content: { type: 'text', text: 'Retain this input' }, meta: {} } });

        const released: unknown[] = [];
        homes.answer(serverId, 'PATCH /v2/sessions/session/pending/input/action', { select: (body, { init }) => {
            released.push({ body, ceiling: new Headers(init?.headers).get(AUTHORITY_CEILING_HEADER_V1) });
            return { body: { didUpdate: true, requestedAction: { v: 1, kind: 'enqueue' } } };
        } });

        const starts = release !== 'only waits';
        const requestedAction = { v: 1, kind: 'enqueue' } as const;
        const input = { sessionId: 'session', localId: 'input', serverId };
        const releaseInput = { ...input, deliveryIntent: 'deliver_and_resume' as const };
        const caller = { kind: 'session' as const, sessionId: 'agent-session', turnDepth: 0, starterDepth: 0 };
        const actions = createDefaultActionExecutor();
        const result = await (async () => {
            if (!starts) return actions.execute('session.pending.action.set', { ...input, requestedAction }, context);
            if (release === 'agent') {
                const receive = createUiClientActionReverseHandler({ serverId, accountId: 'pending-owner', isCurrent: () => true });
                const agent = createActionExecutor({
                    clientActionExecute: async request => (await receive(buildUiActionDispatchRequestV1(request),
                        { signal: new AbortController().signal })).execution,
                });
                return agent.execute('session.pending.sendNow', releaseInput, {
                    surface: 'agent', authority: 'account_automation', actionRequestId: 'agent-action', actionCaller: caller,
                    serverId, runtimeAccountId: 'pending-owner', defaultSessionMachineId: 'shared-machine',
                    actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'session.pending.sendNow': ['agent'] } }),
                });
            }
            return actions.execute('session.pending.sendNow', releaseInput, release === 'approved agent' ? {
                ...context, approvedActionReplay: { artifactId: 'agent-ask', origin: { authority: 'account_automation', surface: 'agent', caller } },
            } : context);
        })();

        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: starts ? { type: 'retry_scheduled' } : { didUpdate: true } });
        expect(released).toEqual([{ body: { requestedAction, ...(starts ? { resumeWhenAvailable: true } : {}) },
            ceiling: release === 'agent' || release === 'approved agent' ? 'account_automation' : null }]);
        expect(homes.requests.filter(request => request.path.startsWith('/v1/actions/'))).toEqual([]);
        // Only the person's own press ends their Stop.
        const stopEnded = () => homes.requests.some(request => request.method === 'PATCH' && request.path === '/v2/sessions/session'
            && !JSON.stringify((request.input as { ownerMetadata?: unknown }).ownerMetadata).includes('sessionExplicitStopV1'));
        if (release === 'person') await vi.waitFor(() => expect(stopEnded()).toBe(true));
        else {
            await new Promise(resolve => setTimeout(resolve, 100));
            expect(stopEnded()).toBe(false);
        }
    });
    it.each([[false, 'held'], [true, 'accepted']] as const)('tells a guest that a message to a stopped Session waits (running: %s)', async (active, status) => {
        const { serverId } = await targetFixture('session.pending.action.set');
        const session = createSessionFixture({ id: 'session', serverId, encryptionMode: 'plain', active, accessLevel: 'edit', ownerMetadataView: null });
        const { storage } = await import('@/sync/domains/state/storage');
        storage.setState({ sessions: { session } });
        homes.answer(serverId, 'GET /v2/sessions/session', { body: createPlainSessionByIdResponseFixture({ ...session, ownerMetadataView: session.metadata }) });
        homes.answer(serverId, 'POST /v2/sessions/session/pending', { select: body => {
            const { localId, requestedAction } = body as { localId: string; requestedAction: unknown };
            return { body: { didWrite: true, pending: { localId, requestedAction }, requestedAction } };
        } });
        // Only the owner's computer decides whether the Session starts for it, so Voice may not say that it was sent.
        const sent = await createDefaultActionExecutor().execute('session.message.send', { sessionId: 'session', message: 'Paint the van' },
            { surface: 'voice', authority: 'present_user', serverId, expectedAccountId: 'pending-owner' });
        expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: { status } });
        expect(homes.requestsFor('/v2/sessions/session/pending')).toHaveLength(1);
    });
    it.each([
        { stopAt: 10, shared: false, expected: { ok: true, result: { type: 'retry_scheduled' } } },
        { stopAt: 30, shared: false, expected: { ok: false, errorCode: 'held_by_person' } },
        { stopAt: 10, shared: true, expected: { ok: false, errorCode: 'forbidden' } },
        { stopAt: 10, shared: false, ask: true, expected: { ok: true, result: { type: 'retry_scheduled' } } },
        { stopAt: 30, shared: false, ask: true, expected: { ok: false, errorCode: 'held_by_person' } },
        { stopAt: 10, shared: false, blocked: 'changed', expected: { ok: true, result: { type: 'retry_scheduled' } } },
        { stopAt: 30, shared: false, blocked: 'changed', expected: { ok: false, errorCode: 'held_by_person' } },
        { stopAt: 10, shared: false, blocked: 'refused', expected: { ok: false } },
        // The person's own press is a Resume of now, however long the message has waited.
        { stopAt: 30, shared: false, blocked: 'changed', pressed: true, expected: { ok: true } },
        { stopAt: 30, shared: false, pressed: true, expected: { ok: true } },
        // Approving an Agent's older request here is no Resume.
        { stopAt: 30, shared: false, pressed: true, forAgent: true, expected: { ok: false, errorCode: 'held_by_person' } },
    ])('delivers the stale-Team held original for Stop $stopAt, shared Session $shared, Ask $ask, blocked message $blocked and pressed by the person $pressed (for an Agent $forAgent)', async ({ stopAt, shared, ask, blocked, pressed, forAgent, expected }) => {
        const serverIdentityId = 'srv_held_delivery';
        const serverId = await homes.addHome({ name: 'Held Delivery', serverUrl: 'https://held-delivery.test',
            serverIdentityId, accountId: 'pending-owner', currentAccount: true, active: false });
        const baseline = createRootLayoutFeaturesResponse();
        const features = createRootLayoutFeaturesResponse({ capabilities: {
            serverIdentity: { serverIdentityId },
            session: { ...baseline.capabilities.session, pendingInput: { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V4 } },
        } });
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        let currentStopAt = ask ? 10 : stopAt;
        const session = createSessionFixture({ id: 'session', serverId, encryptionMode: 'plain', active: false,
            ...(shared ? { accessLevel: 'edit' } : {}),
            lastRuntimeIssue: { v: 1, scope: 'primary_session', status: 'failed', source: 'dependency_failure',
                code: 'team_credential_binding_not_current', occurredAt: 22 },
            metadata: { path: '/repo', host: 'machine', machineId: 'pending-machine', flavor: 'claude', version: '999.0.0',
                claudeSessionId: 'held-thread',
                sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestedAtMs: currentStopAt, requestId: 'stop' } } });
        const { storage } = await import('@/sync/domains/state/storage');
        storage.setState({ sessions: { session } });
        homes.answer(serverId, 'GET /v2/sessions/session', { body: createPlainSessionByIdResponseFixture(session) });
        storage.getState().upsertPendingMessage('session', { id: 'pending-row', localId: 'held-original', text: 'Retain this input',
            source: 'server_pending', deliveryStatus: 'accepted', pendingOutboxScope: { serverId: serverIdentityId, accountId: 'pending-owner' },
            ...(blocked ? { pendingDeliveryStatus: 'blocked' as const, pendingDeliveryBlockedReason: 'provider_unavailable_before_acceptance' as const } : {}),
            createdAt: 20, updatedAt: 25, rawRecord: { role: 'user', content: { type: 'text', text: 'Retain this input' }, meta: {} } });
        // The Home takes the block off with this change; a start alone leaves the message blocked.
        const changes: unknown[] = [];
        homes.answer(serverId, 'PATCH /v2/sessions/session/pending/held-original/action', { select: body => {
            changes.push({ body, startsBefore: homes.requestsFor('/v1/actions/session.open').length });
            return blocked === 'refused' ? { status: 409, body: { error: 'action-conflict' } }
                : { body: { didUpdate: true, requestedAction: { v: 1, kind: 'send_now' } } };
        } });
        let startDatedAt: number | undefined;
        await answerExternalActionAccountForHome(homes, serverId, {
            actionId: 'session.open', machineId: 'pending-machine', tokenEpoch: 0,
            custodian: { accountId: 'machine-owner', displayName: 'Machine owner' },
            requesterInvocation: 'credentials', accessClass: 'full',
            // The computer refuses a start dated before the Stop.
            failure: () => startDatedAt !== undefined && currentStopAt > startDatedAt ? { errorCode: 'held_by_person', error: 'Session is held after explicit Stop' } : null,
            execute(input, { requestId }) {
                expect(input).toMatchObject({ sessionId: 'session', intent: 'resume', resumeRequest: {
                    executionAuthorization: { provenance: 'user_request', requestId: 'held-original' },
                } });
                startDatedAt = (input as { resumeRequest: { executionAuthorization: { requestedAt?: number } } })
                    .resumeRequest.executionAuthorization.requestedAt;
                if (!pressed) expect(startDatedAt).toBe(20);
                expect(requestId).toBe('held-original');
                return { status: 'opened', sessionId: 'session', serverId: serverIdentityId };
            },
        });
        if (pressed) {
            const { sendPendingMessageWithIntent } = await import('@/components/sessions/pending/pendingMessageSendActions');
            const { sessions, sessionPending } = storage.getState();
            const results: unknown[] = [];
            const actions = createDefaultActionExecutor();
            const executor: Pick<typeof actions, 'execute'> = { execute: async (actionId, input, context) => {
                const result = await actions.execute(actionId, input, forAgent ? { ...context, approvedActionReplay: {
                    artifactId: 'agent-ask', origin: { authority: 'account_automation', surface: 'agent', caller: { kind: 'session', sessionId: 'agent-session', turnDepth: 0, starterDepth: 0 } } } } : context);
                results.push(result);
                return result;
            } };
            await sendPendingMessageWithIntent({ sessionId: 'session', serverId, session: sessions.session!,
                message: sessionPending.session!.messages.find(message => message.localId === 'held-original')!, executor,
                expectedAccountId: 'pending-owner', deliveryIntent: 'deliver_and_resume' });
            expect(results, JSON.stringify(results)).toMatchObject([expected]);
            expect(Modal.alert).toHaveBeenCalledTimes(expected.ok ? 0 : 1);
            expect(homes.requestsFor('/v1/actions/session.open')).toHaveLength(1);
            expect(changes).toHaveLength(blocked ? 1 : 0);
            return;
        }
        const receive = createUiClientActionReverseHandler({ serverId, accountId: 'pending-owner', isCurrent: () => true });
        let approval: ApprovalRequest | null = null;
        const agent = createActionExecutor({
            approvalsCreate: async ({ request }) => { approval = request; return { artifactId: 'held-delivery-ask' }; },
            approvalsGet: async () => approval,
            approvalsUpdate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
            isApprovalExecutionOriginCurrent: async () => true,
            // The approval receipt goes back to the proposing Agent's Session.
            sessionSendMessage: async ({ localId }) => ({ status: 'accepted', localId }),
            clientActionExecute: async request => (await receive(buildUiActionDispatchRequestV1(request),
                { signal: new AbortController().signal })).execution,
        });
        const result = await agent.execute('session.pending.sendNow',
            { serverId, sessionId: 'session', localId: 'held-original', deliveryIntent: 'deliver_and_resume' },
            { surface: 'agent', authority: 'account_automation', actionRequestId: 'agent-action',
                actionCaller: { kind: 'session', sessionId: ask ? 'session' : 'agent-session', turnDepth: 0, starterDepth: 0 },
                ...(ask ? { defaultSessionId: 'session' } : {}), serverId, serverIdentityId, runtimeAccountId: 'pending-owner', defaultSessionMachineId: 'pending-machine',
                actionsSettings: normalizeActionsSettingsV1(ask
                    ? { v: 1, actions: { 'session.pending.sendNow': { approvalRequiredSurfaces: ['agent'] } } }
                    : { v: 1, approvalWaivedSurfaces: { 'session.pending.sendNow': ['agent'] } }) });
        if (ask) {
            expect(result).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'held-delivery-ask' } });
            expect(homes.requestsFor('/v1/actions/session.open')).toHaveLength(0);
            currentStopAt = stopAt;
            const decision = await agent.execute('approval.request.decide', { artifactId: 'held-delivery-ask', decision: 'approve' }, {
                surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, serverIdentityId,
                runtimeAccountId: 'pending-owner', defaultSessionId: 'session', defaultSessionMachineId: 'pending-machine',
            });
            expect(decision, decision.ok ? undefined : decision.errorCode)
                .toMatchObject({ ok: true, result: { status: expected.ok ? 'executed' : 'failed', execution: expected } });
        } else {
            expect(result, result.ok ? undefined : result.errorCode).toMatchObject(expected);
        }
        expect(homes.requestsFor('/v1/actions/session.open')).toHaveLength(shared || blocked === 'refused' ? 0 : 1);
        expect(changes).toEqual(blocked ? [{ body: { requestedAction: { v: 1, kind: 'send_now' }, resumeWhenAvailable: false }, startsBefore: 0 }] : []);
        expect(homes.requests.filter(request => request.method !== 'GET' && request.path.includes('/pending'))).toHaveLength(blocked ? 1 : 0);
    });

    it.each(actionIds)('executes %s at the captured background Home with its declared UI confirmation policy', async actionId => {
        const { path, serverId, input, context } = await targetFixture(actionId);
        expect(await createDefaultActionExecutor().execute(actionId, input, context)).toEqual({ ok: true,
            result: actionId === 'session.pending.sendAsNew' ? { newLocalId: 'replacement' }
                : actionId === 'session.pending.action.set' ? { didUpdate: true, requestedAction: { v: 1, kind: 'enqueue' } } : { ok: true } });
        expect(Modal.confirm).toHaveBeenCalledTimes(actionId === 'session.pending.sendAsNew' ? 1 : 0);
        expect(homes.requestsFor(path)).toMatchObject([{ serverId }]);
        expect(homes.requests.filter(request => request.path.includes('/delivery/') || request.path.endsWith('/input/action'))).toHaveLength(1);
    });

    it('honors an explicit Ask for reversible pending rearm', async () => {
        const { path, serverId, input, context } = await targetFixture('session.pending.action.set', 'ask');
        vi.mocked(Modal.confirm).mockResolvedValueOnce(false);
        expect(await createDefaultActionExecutor().execute('session.pending.action.set', input, context))
            .toMatchObject({ ok: false, errorCode: 'approval_canceled' });
        expect(Modal.confirm).toHaveBeenCalledTimes(1);
        expect(homes.artifacts(serverId).list()).toHaveLength(0);
        expect(homes.requestsFor(path)).toEqual([]);
    });

    it('honors an Always allow choice without opening a confirmation', async () => {
        const { path, input, context } = await targetFixture('session.pending.markHandled', true);
        expect(await createDefaultActionExecutor().execute('session.pending.markHandled', input, context)).toEqual({ ok: true, result: { ok: true } });
        expect(Modal.confirm).not.toHaveBeenCalled();
        expect(homes.requestsFor(path)).toHaveLength(1);
    });

    it('does not mutate a dismissal when a saved Ask is declined', async () => {
        const actionId = 'session.pending.dismiss';
        const { path, input, context } = await targetFixture(actionId, 'ask');
        vi.mocked(Modal.confirm).mockResolvedValueOnce(false);
        expect(await createDefaultActionExecutor().execute(actionId, input, context)).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
        expect(homes.requestsFor(path)).toEqual([]);
    });

    it('does not borrow replacement Account authority for send-as-new after a confirmation is left open', async () => {
        const actionId = 'session.pending.sendAsNew';
        const { path, serverId, input, context } = await targetFixture(actionId);
        const confirming = createDeferred<void>();
        const decision = createDeferred<boolean>();
        vi.mocked(Modal.confirm).mockImplementationOnce(() => { confirming.resolve(undefined); return decision.promise; });
        const action = createDefaultActionExecutor().execute(actionId, input, context);
        await confirming.promise;
        await homes.switchAccount(serverId, 'replacement-owner');
        decision.resolve(true);
        expect(await action).toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });
        expect(homes.requestsFor(path)).toEqual([]);
    });

    it('does not borrow replacement Account authority for direct rearm while its captured policy is loading', async () => {
        const { path, serverId, input, context } = await targetFixture('session.pending.action.set');
        const reading = createDeferred<void>();
        const response = createDeferred<void>();
        homes.answer(serverId, 'GET /v2/account/settings', { select: async () => {
            reading.resolve(undefined);
            await response.promise;
            return { body: { content: { t: 'plain', v: {} }, version: 1 } };
        } });
        const action = createDefaultActionExecutor().execute('session.pending.action.set', input, context);
        await reading.promise;
        await homes.switchAccount(serverId, 'replacement-owner');
        response.resolve(undefined);
        expect(await action).toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });
        expect(homes.requestsFor(path)).toEqual([]);
    });
});
