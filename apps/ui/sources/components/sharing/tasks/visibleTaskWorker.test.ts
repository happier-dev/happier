import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { createLockedEncryptedSessionByIdResponseFixture, createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const homes = createHomeGovernanceHarness();
const boundary = { ...homes, request: createSessionReadBatchFetchBoundary(homes.request) };
installHomeGovernanceBoundaries(boundary);
installDisconnectedServerSocketBoundary();

const { getStorage } = await import('@/sync/domains/state/storage');
const initialStorage = getStorage().getState();
let runtime: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

beforeEach(async () => {
    await homes.reset();
    installHomeGovernanceBoundaries(boundary);
});

afterEach(async () => {
    await standardCleanup();
    await runtime?.dispose();
    runtime = undefined;
    getStorage().setState(initialStorage, true);
});

async function prepareViewer(accountId = 'nora') {
    const serverUrl = 'https://task-worker-projection.test';
    const serverId = await homes.addHome({ name: 'Viewer Home', accountId, serverUrl, currentAccount: true });
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    runtime = await restoreServerAccountForTest({ serverUrl, accountId, credentials, request: boundary.request });
    await vi.waitFor(() => expect(getStorage().getState().isDataReady).toBe(true));
    return { serverId, accountId };
}

describe('Task worker projection', () => {
    it('carries the Home refusal and hides a revoked Session on the next Task open', async () => {
        const { readVisibleTaskWorker } = await import('./visibleTaskWorker');
        const scope = await prepareViewer();
        const claim = { sessionId: 'sam-worker', runId: 'worker-run' };
        const responsibleAccountId = 'sam';
        const path = '/v2/sessions/sam-worker';
        const session = createPlainSessionByIdResponseFixture(createSessionFixture({
            id: claim.sessionId,
            serverId: scope.serverId,
            access: createSessionAccessFixture('view'),
        })).session;
        homes.answer(scope.serverId, path, { body: { session: { ...session, ownerAccountId: responsibleAccountId } } });

        await expect(readVisibleTaskWorker({ scope, responsibleAccountId, claim })).resolves.toEqual({
            kind: 'open', responsibleAccountId, session: { serverId: scope.serverId, sessionId: claim.sessionId },
        });

        homes.answer(scope.serverId, path, {
            status: 403, body: { error: 'team_authentication_required', signInTeamId: 'task-team' },
        });
        await expect(readVisibleTaskWorker({ scope, responsibleAccountId, claim })).resolves.toEqual({
            kind: 'unavailable', responsibleAccountId, reason: 'team_authentication_required',
        });

        homes.answer(scope.serverId, path, { status: 404, body: { error: 'session_not_found' } });
        await expect(readVisibleTaskWorker({ scope, responsibleAccountId, claim })).resolves.toMatchObject({
            kind: 'unavailable', responsibleAccountId,
        });

        await expect(readVisibleTaskWorker({ scope, responsibleAccountId })).resolves.toEqual({ kind: 'none' });
    });

    it('carries the viewer’s key setup requirement for an encrypted worker they can discover', async () => {
        const { readVisibleTaskWorker } = await import('./visibleTaskWorker');
        const scope = await prepareViewer();
        const claim = { sessionId: 'sam-worker' };
        const responsibleAccountId = 'sam';
        const { session } = await createLockedEncryptedSessionByIdResponseFixture(createSessionFixture({
            id: claim.sessionId,
            serverId: scope.serverId,
            access: createSessionAccessFixture('view'),
            encryptionMode: 'e2ee',
            encryptedContentAvailability: 'encrypted_access_pending',
        }));
        homes.answer(scope.serverId, '/v2/sessions/sam-worker', { body: { session: { ...session, ownerAccountId: responsibleAccountId } } });

        await expect(readVisibleTaskWorker({ scope, responsibleAccountId, claim })).resolves.toEqual({
            kind: 'locked', responsibleAccountId, reason: 'recipient_encryption_setup_required',
            session: { serverId: scope.serverId, sessionId: claim.sessionId },
        });
    });

    it('does not present a previous Responsible person’s Session after the Task is reassigned', async () => {
        const { readVisibleTaskWorker } = await import('./visibleTaskWorker');
        const scope = await prepareViewer();
        const claim = { sessionId: 'sam-worker' };
        const session = createPlainSessionByIdResponseFixture(createSessionFixture({
            id: claim.sessionId,
            serverId: scope.serverId,
            access: createSessionAccessFixture('view'),
        })).session;
        homes.answer(scope.serverId, '/v2/sessions/sam-worker', { body: { session: { ...session, ownerAccountId: 'sam' } } });

        await expect(readVisibleTaskWorker({ scope, responsibleAccountId: 'alex', claim })).resolves.toEqual({
            kind: 'unavailable', responsibleAccountId: 'alex', reason: 'task_worker_responsibility_mismatch',
        });
    });
});

describe('Working Task page', () => {
    it.each([
        ['shows whoever owns the Session of a Task nobody was asked to take', 'open'],
        ['keeps it closed for a reader without access to that Session', 'closed'],
        ['doesn’t call it closed while the Home doesn’t answer', 'unread'],
    ] as const)('%s', async (_, kind) => {
        const scope = await prepareViewer();
        const claim = { sessionId: 'agent-worker' };
        const session = createPlainSessionByIdResponseFixture(createSessionFixture({
            id: claim.sessionId, serverId: scope.serverId, access: createSessionAccessFixture('view'),
        })).session;
        homes.answer(scope.serverId, '/v2/sessions/agent-worker', kind === 'open' ? { body: { session: { ...session, ownerAccountId: 'sam' } } }
            : kind === 'closed' ? { status: 404, body: { error: 'Session not found' } } : { status: 503, body: { error: 'service_unavailable' } });
        const { useTaskWorker } = await import('./useTaskWorker');
        const hook = await renderHook(() => useTaskWorker({ scope, claim }));
        await vi.waitFor(() => expect(hook.getCurrent()).toEqual(kind === 'closed' ? { kind }
            : { kind, session: { serverId: scope.serverId, sessionId: claim.sessionId } }));
    });

    it('closes on a revocation and opens again on a grant through the same mounted viewer', async () => {
        const { readVisibleTaskWorker } = await import('./visibleTaskWorker');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const scope = await prepareViewer();
        const claim = { sessionId: 'sam-worker', runId: 'worker-run' };
        const responsibleAccountId = 'sam';
        const path = '/v2/sessions/sam-worker';
        const session = createPlainSessionByIdResponseFixture(createSessionFixture({
            id: claim.sessionId,
            serverId: scope.serverId,
            access: createSessionAccessFixture('view'),
        })).session;
        const open = { kind: 'open', session: { serverId: scope.serverId, sessionId: claim.sessionId } };
        const grant = { body: { session: { ...session, ownerAccountId: responsibleAccountId } } };
        homes.answer(scope.serverId, path, grant);
        const input = { scope, responsibleAccountId, claim };
        await expect(readVisibleTaskWorker(input)).resolves.toEqual({ ...open, responsibleAccountId });

        const { useTaskWorker } = await import('./useTaskWorker');
        const hook = await renderHook(() => useTaskWorker(input));
        await vi.waitFor(() => expect(hook.getCurrent()).toEqual(open));

        homes.answer(scope.serverId, path, { status: 404, body: { error: 'session_not_found' } });
        const reads = () => homes.requests.filter(request => new URL(request.path, request.serverUrl).pathname === path).length;
        const beforeRevocation = reads();
        await act(async () => {
            publishHomeAccountChange(scope.serverId, ['another-session'], { changeKinds: ['share'] });
            publishHomeAccountChange(scope.serverId, [claim.sessionId], { sessionAccessAffects: false });
        });
        expect(reads()).toBe(beforeRevocation);
        expect(hook.getCurrent()).toEqual(open);

        await act(async () => publishHomeAccountChange(scope.serverId, [claim.sessionId], { changeKinds: ['share'] }));
        await vi.waitFor(() => expect(hook.getCurrent()).toEqual({ kind: 'closed' }));
        expect(reads()).toBe(beforeRevocation + 1);

        homes.answer(scope.serverId, path, grant);
        await act(async () => publishHomeAccountChange(scope.serverId, [claim.sessionId], { changeKinds: ['share'] }));
        await vi.waitFor(() => expect(hook.getCurrent()).toEqual(open));
    });

    it.each([
        ['keeps their own Session while it can’t be read', 'sam', 'unread'],
        ['shows nobody else’s Session behind their own claim', 'nora', 'closed'],
    ] as const)('%s', async (_, ownerAccountId, kind) => {
        const scope = await prepareViewer('sam');
        const claim = { sessionId: 'sam-worker' };
        const session = createPlainSessionByIdResponseFixture(createSessionFixture({
            id: claim.sessionId, serverId: scope.serverId, access: createSessionAccessFixture('view'),
        })).session;
        homes.answer(scope.serverId, '/v2/sessions/sam-worker', kind === 'unread'
            ? { status: 503, body: { error: 'service_unavailable' } } : { body: { session: { ...session, ownerAccountId } } });
        const { useTaskWorker } = await import('./useTaskWorker');
        const hook = await renderHook(() => useTaskWorker({ scope, responsibleAccountId: 'sam', claim }));
        await vi.waitFor(() => expect(hook.getCurrent()).toEqual(kind === 'closed' ? { kind }
            : { kind, session: { serverId: scope.serverId, sessionId: claim.sessionId } }));
    });
});
