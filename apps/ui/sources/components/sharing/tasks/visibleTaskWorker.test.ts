import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit';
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

async function prepareViewer() {
    const serverUrl = 'https://task-worker-projection.test';
    const accountId = 'nora';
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
            kind: 'unavailable', responsibleAccountId, reason: 'recipient_encryption_setup_required',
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
