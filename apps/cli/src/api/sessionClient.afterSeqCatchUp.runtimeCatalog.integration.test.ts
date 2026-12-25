import { createTestApiSessionClient } from '@/testkit/backends/createTestApiSessionClient';
import { describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { encodeBase64, encrypt } from './encryption';
import { ApiSessionClient } from './session/sessionClient';
import { writeAccountChangesCursor } from '@/persistence';
import { createMockSession } from '@/testkit/backends/sessionFixtures';
import { bindApiSessionSocketPairMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';

const { mockIo } = vi.hoisted(() => ({
    mockIo: vi.fn(),
}));

vi.mock('socket.io-client', () => ({
    io: mockIo,
}));

vi.mock('@/persistence', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/persistence')>(),
    readCredentials: vi.fn(async () => null),
    readStoredCredentials: vi.fn(async () => null),
    readAccountChangesCursor: vi.fn(async () => 0),
    writeAccountChangesCursor: vi.fn(async () => {}),
}));

vi.mock('axios', async (importOriginal) => {
    const actual = await importOriginal<typeof import('axios')>();
    return { ...actual, default: { ...actual.default, get: vi.fn(), post: vi.fn() } };
});

describe('ApiSessionClient reconnect transcript catch-up (afterSeq)', () => {
    it('fetches /v1/sessions/:id/messages?afterSeq=... on reconnect when /v2/changes indicates a session change', async () => {
        const mockSocket = createApiSessionSocketStub();
        const mockUserSocket = createApiSessionSocketStub();
        bindApiSessionSocketPairMock(mockIo, { sessionSocket: mockSocket, userSocket: mockUserSocket });

        const encryptionKey = new Uint8Array(32).fill(7);
        const encryptionVariant = 'legacy' as const;
        const sessionId = 'test-session-id';

        const lastObservedMessageSeq = 10;
        const nextMessageSeq = lastObservedMessageSeq + 1;
        const userMessage = {
            role: 'user' as const,
            content: { type: 'text' as const, text: 'hello from catch-up' },
            localId: 'local-1',
        };
        const encrypted = encodeBase64(encrypt(encryptionKey, encryptionVariant, userMessage));

        (axios.get as any).mockImplementation(async (url: string, config?: any) => {
            if (url.endsWith('/v1/account/profile')) {
                return { status: 200, data: { id: 'account-1' } };
            }

            if (url.includes('/v2/changes')) {
                return {
                    status: 200,
                    data: {
                        changes: [
                            {
                                cursor: 1,
                                kind: 'session',
                                entityId: sessionId,
                                changedAt: Date.now(),
                                hint: null,
                            },
                        ],
                        nextCursor: 1,
                    },
                };
            }

            if (url.includes(`/v1/sessions/${sessionId}/messages`)) {
                expect(config?.params?.afterSeq).toBe(lastObservedMessageSeq);
                return {
                    status: 200,
                    data: {
                        messages: [
                            {
                                id: 'm-11',
                                seq: nextMessageSeq,
                                localId: userMessage.localId,
                                createdAt: Date.now(),
                                content: { t: 'encrypted', c: encrypted },
                            },
                        ],
                        nextAfterSeq: null,
                    },
                };
            }

            throw new Error(`Unexpected axios.get: ${url}`);
        });

        const client = createTestApiSessionClient(ApiSessionClient,
            'fake-token',
            createMockSession({
                id: sessionId,
                encryptionKey,
                encryptionVariant,
            }),
        );

        // Avoid snapshot side effects in this unit test.
        (client as any).syncSessionSnapshotFromServer = vi.fn(async () => {});

        // Simulate a reconnect (the constructor wires the handler; we can bypass the first connect).
        (client as any).hasConnectedOnce = true;
        (client as any).lastObservedMessageSeq = lastObservedMessageSeq;

        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);

        mockSocket.trigger('connect');
        await vi.waitFor(() => {
            expect(vi.mocked(axios.get).mock.calls.filter(([url]) => url.includes(`/v1/sessions/${sessionId}/messages`))).toHaveLength(1);
        });
        // What an earlier connection may have delivered already is read, never delivered as a new message.
        expect(onUserMessage).not.toHaveBeenCalled();
        // The Machine owns the stored Account cursor; a Session must not move it past what the Machine read.
        expect(writeAccountChangesCursor).not.toHaveBeenCalled();

        await client.close();
    });
});
