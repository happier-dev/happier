import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { loadPendingOutboxForSession, savePendingOutboxMessage } = await import('@/sync/domains/state/pendingOutboxPersistence');
const { storage } = await import('@/sync/domains/state/storage');
const { replayPersistedPendingOutboxForSession, retryPendingOutboxOperationV2 } = await import('./pendingQueueV2');

beforeEach(async () => { await homes.reset(); });
afterEach(async () => { await homes.reset(); });

describe('a queued message whose id Home already holds', () => {
    const sessionId = 'conflict-session';
    const localId = 'queued-message';
    const text = 'Run the checkout tests';
    const rawRecord = { role: 'user' as const, content: { type: 'text' as const, text }, meta: {} };

    it.each([
        { name: 'equal text settles it as accepted', stored: text, result: { accepted: true }, kept: [] },
        { name: 'another text keeps it unconfirmed', stored: 'Something else', result: { accepted: false, arrivalUnproven: true },
            kept: [expect.objectContaining({ localId })] },
        { name: 'no stored message keeps it unconfirmed', stored: null, result: { accepted: false, arrivalUnproven: true },
            kept: [expect.objectContaining({ localId })] },
    ])('$name', async ({ stored, result, kept }) => {
        const serverId = await homes.addHome({ name: 'Queue', serverUrl: 'https://queue-conflict.test', accountId: 'alice', currentAccount: true });
        const outboxScope = { serverId, accountId: 'alice' };
        homes.answer(serverId, `/v2/sessions/${sessionId}`, { body: { session: createPlainSessionCurrentProjectionRecordFixture({ id: sessionId }) } });
        homes.answer(serverId, `/v2/sessions/${sessionId}/messages/by-local-id/${localId}`, stored === null
            ? { status: 404, body: { error: 'not_found' } }
            : { body: { message: { id: 'committed', seq: 1, localId, createdAt: 1,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: stored } } } } } });
        await savePendingOutboxMessage({ sessionId, localId, createdAt: 1, text, rawRecord, request: { v: 1, body: JSON.stringify({
            localId, messageRole: 'user', content: { t: 'plain', v: rawRecord }, requestedAction: { v: 1, kind: 'enqueue' } }) } }, outboxScope);
        await replayPersistedPendingOutboxForSession(sessionId, outboxScope);

        await expect(retryPendingOutboxOperationV2({ sessionId, localId, outboxScope, serverWireMode: 'pending_input_v1',
            request: async () => Response.json({ error: 'conflict', code: 'session_input_idempotency_conflict' }, { status: 400 }),
        })).resolves.toEqual(result);

        expect(await loadPendingOutboxForSession(sessionId, outboxScope)).toEqual(kept);
        expect(storage.getState().sessionPending[sessionId]?.messages ?? []).toEqual(
            kept.length ? [expect.objectContaining({ localId, sendState: 'unconfirmed' })] : []);
    });
});
