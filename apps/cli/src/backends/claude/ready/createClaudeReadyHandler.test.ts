import { describe, expect, it, vi } from 'vitest';

import { createClaudeReadyHandler } from './createClaudeReadyHandler';

function createReadySession() {
    return {
        sessionId: 'session-test',
        sendSessionEvent: vi.fn(),
        enqueueSessionEvent: vi.fn(async () => {}),
    };
}

describe('createClaudeReadyHandler', () => {
    it('admits ready to the transcript journal and sends the configured push', () => {
        const session = createReadySession();
        const pushSender = { sendToAllDevices: vi.fn() };
        const handler = createClaudeReadyHandler({
            session,
            pushSender,
            waitingForCommandLabel: 'Claude',
            logPrefix: '[test]',
            getPending: () => null,
            getQueueSize: () => 0,
        });

        handler();

        expect(session.enqueueSessionEvent).toHaveBeenCalledWith({ type: 'ready' });
        expect(session.sendSessionEvent).not.toHaveBeenCalled();
        expect(pushSender.sendToAllDevices).toHaveBeenCalledWith(
            expect.any(String), expect.any(String), { sessionId: session.sessionId },
        );
    });

    it('suppresses ready while genuinely-deliverable queued work remains', () => {
        const session = createReadySession();
        const handler = createClaudeReadyHandler({
            session,
            pushSender: null,
            waitingForCommandLabel: 'Claude',
            logPrefix: '[test]',
            getPending: () => null,
            getQueueSize: () => 1,
            hasOnlyBlockedPendingWork: () => false,
        });

        handler();

        expect(session.enqueueSessionEvent).not.toHaveBeenCalled();
    });

    it('still emits ready when the only pending work is blocked/undeliverable', () => {
        // A row escalated to a blocked (undeliverable) state must not suppress the
        // completed-turn ready event + push forever. A non-empty local queue whose canonical pending
        // work is entirely blocked cannot advance, so the completed turn must still notify.
        const session = createReadySession();
        const handler = createClaudeReadyHandler({
            session,
            pushSender: null,
            waitingForCommandLabel: 'Claude',
            logPrefix: '[test]',
            getPending: () => null,
            getQueueSize: () => 1,
            hasOnlyBlockedPendingWork: () => true,
        });

        handler();

        expect(session.enqueueSessionEvent).toHaveBeenCalledWith({ type: 'ready' });
    });
});
