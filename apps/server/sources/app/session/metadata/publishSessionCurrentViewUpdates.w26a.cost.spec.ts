import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    createPlainSessionOwnerMetadataEnvelopeV1,
    encodeSessionOwnerMetadataEnvelopeV1,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { eventRouter, type ClientConnection } from '@/app/events/eventRouter';
import { createFakeSocket } from '@/app/api/testkit/socketHarness';
import { publishSessionCurrentViewUpdates } from './publishSessionCurrentViewUpdates';

describe('W26-A publishSessionCurrentViewUpdates sender-echo cost contract', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        eventRouter.clearIo();
    });

    it('passes skipSenderConnection only to the sender account on envelope_tuple_v1 and awaits async emits', async () => {
        let resolvedEmits = 0;
        const emitSpy = vi.spyOn(eventRouter, 'emitUpdate').mockImplementation(async () => {
            await Promise.resolve();
            resolvedEmits += 1;
        });

        const ownerSender: ClientConnection = {
            connectionType: 'session-scoped',
            userId: 'owner',
            sessionId: 'sess-1',
            socket: createFakeSocket({ id: 'owner-runner-socket' }) as unknown as ClientConnection['socket'],
        };

        const result = await publishSessionCurrentViewUpdates({
            sessionId: 'sess-1',
            recipientCursors: [
                { accountId: 'owner', cursor: 10 },
                { accountId: 'collaborator', cursor: 20 },
            ],
            source: {
                kind: 'envelope_tuple_v1',
                sessionOwnerId: 'owner',
                ownerAccountMode: 'plain',
                sharedMetadata: { version: 3, value: JSON.stringify({ v: 1 }) },
                ownerMetadata: {
                    value: encodeSessionOwnerMetadataEnvelopeV1(createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 })),
                },
                agentState: { version: 2, value: '{}' },
            },
            skipSenderConnection: ownerSender,
        });

        expect(result).toEqual({ ok: true });
        expect(emitSpy).toHaveBeenCalledTimes(2);
        // Must have awaited both async emits before returning.
        expect(resolvedEmits).toBe(2);

        const ownerEmit = emitSpy.mock.calls.find(([arg]) => arg.userId === 'owner')?.[0];
        const collaboratorEmit = emitSpy.mock.calls.find(([arg]) => arg.userId === 'collaborator')?.[0];

        // RED (before W26-A): skipSenderConnection is undefined for envelope_tuple_v1 -> full metadata/agentState self-echo!
        // GREEN (after W26-A): owner skips sender connection; collaborator does not.
        expect(ownerEmit?.skipSenderConnection).toBe(ownerSender);
        expect(collaboratorEmit?.skipSenderConnection).toBeUndefined();
    });
});
