import { describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io';
import { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import {
    evaluateAccountStoredContentCompatibility,
    writeAccountStoredContentCompatibilityForSocket,
} from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { eventRouter } from './eventRouter';
import { projectSessionDeliveryForSocket } from './sessionDeliveryProjection';
import type { LocalSocketRoomEmitter } from './socketRoomEmitter';
import type { SessionDeliveryAccessRow } from '@/app/session/access/sessionAccess';

function createSocket(
    id: string,
    overrides: Partial<Socket['data']> & { protocolVersion?: number } = {},
): Pick<Socket, 'id' | 'data'> {
    const { protocolVersion, ...dataOverrides } = overrides;
    const socket = {
        id,
        data: {
            userId: 'acc-1',
            authAuthority: 'present_user',
            clientType: 'user-scoped',
            clientPurpose: 'sync',
            sessionConsumption: {
                liveSessionIds: new Set(['sess-1']),
                durableSessionIds: new Set(['sess-1']),
            },
            ...dataOverrides,
        },
    } as unknown as Socket;
    const parseResult = {
        status: 'valid' as const,
        declaration: {
            ...CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
            ...(protocolVersion === undefined ? {} : { protocolVersion }),
        },
    };
    writeAccountStoredContentCompatibilityForSocket(socket, {
        parseResult,
        evaluation: evaluateAccountStoredContentCompatibility(parseResult),
    });
    return socket;
}

function createOwnerDeliveryAccess(): SessionDeliveryAccessRow {
    return {
        id: 'sess-1',
        accountId: 'acc-1',
        primaryTeamId: null,
        seq: 10,
        currentStorageState: 'hosted',
        acceptedThroughServerSeq: null,
        materializationPublicationId: null,
        materializedThroughSourceAt: null,
        publishedThroughServerSeq: null,
        metadataLayoutVersion: 2,
        account: { status: 'active' },
        grants: [],
    } as unknown as SessionDeliveryAccessRow;
}

describe('sessionDeliveryProjection fan-out batching cost contract', () => {
    it('shares one delta-append object and emits once across K delta-capable sockets', async () => {
        const sockets = Array.from({ length: 10 }, (_, index) =>
            createSocket(`sock-delta-${index}`, { clientPurpose: 'sync' }),
        );
        const deliveryPayload = {
            id: 'upd-1',
            seq: 11,
            createdAt: 1_700_000_000_000,
            body: {
                t: 'message-updated',
                sid: 'sess-1',
                delivery: 'full',
                message: {
                    id: 'msg-1',
                    seq: 11,
                    content: { t: 'plain', v: { text: 'hello world' } },
                    createdAt: 1_700_000_000_000,
                    updatedAt: 1_700_000_000_100,
                },
                append: {
                    base: { updatedAt: 1_700_000_000_000, length: 5 },
                    content: { t: 'plain', v: { text: ' world' } },
                },
            },
        };

        const projected = sockets.map(socket =>
            projectSessionDeliveryForSocket(socket.data, 'sess-1', 'update', deliveryPayload, true, 2),
        );
        expect(new Set(projected).size).toBe(1);
        expect((projected[0] as { body: Record<string, unknown> }).body.delivery).toBe('delta');

        const emitCalls: Array<{ targets: string | string[]; event: string; payload: unknown }> = [];
        const localIo: LocalSocketRoomEmitter = {
            in: () => ({ fetchSockets: async () => sockets }),
            to: (room) => ({
                emit: (eventName, payload) => { emitCalls.push({ targets: room, event: eventName, payload }); },
                disconnectSockets: vi.fn(),
            }),
        };

        await eventRouter.receiveCredentialQualifiedSessionDelivery(
            localIo,
            {
                v: 1,
                accountId: 'acc-1',
                sessionId: 'sess-1',
                eventName: 'update',
                payload: deliveryPayload,
            },
            createOwnerDeliveryAccess(),
        );

        expect(emitCalls).toHaveLength(1);
        expect(emitCalls[0]!.targets).toHaveLength(10);
        expect((emitCalls[0]!.payload as { body: Record<string, unknown> }).body.delivery).toBe('delta');
    });

    it('shares one stripped-append full payload across K non-delta sockets', () => {
        const sockets = Array.from({ length: 10 }, (_, index) =>
            createSocket(`sock-full-${index}`, { clientPurpose: 'concurrent-server-cache' }),
        );
        const deliveryPayload = {
            id: 'upd-2',
            seq: 12,
            createdAt: 1_700_000_000_000,
            body: {
                t: 'message-updated',
                sid: 'sess-1',
                delivery: 'full',
                message: {
                    id: 'msg-2',
                    seq: 12,
                    content: { t: 'plain', v: { text: 'full text' } },
                    createdAt: 1_700_000_000_000,
                    updatedAt: 1_700_000_000_100,
                },
                append: {
                    base: { updatedAt: 1_700_000_000_000, length: 4 },
                    content: { t: 'plain', v: { text: ' text' } },
                },
            },
        };

        const projected = sockets.map(socket =>
            projectSessionDeliveryForSocket(socket.data, 'sess-1', 'update', deliveryPayload, true, 2),
        );
        expect(new Set(projected).size).toBe(1);
        expect((projected[0] as { body: Record<string, unknown> }).body).not.toHaveProperty('append');
    });

    it('shares one projected payload across K api_token viewer sockets on update-session', () => {
        const sockets = Array.from({ length: 10 }, (_, index) =>
            createSocket(`sock-api-${index}`, { authTokenKind: 'api_token' }),
        );
        const deliveryPayload = {
            id: 'upd-3',
            seq: 13,
            createdAt: 1_700_000_000_000,
            body: {
                t: 'update-session',
                id: 'sess-1',
                access: { level: 'view' },
            },
        };

        const projected = sockets.map(socket =>
            projectSessionDeliveryForSocket(socket.data, 'sess-1', 'update', deliveryPayload, false, 2),
        );
        expect(new Set(projected).size).toBe(1);
        expect((projected[0] as { body: Record<string, unknown> }).body).not.toHaveProperty('access');
    });

    it('shares one waiting-turn compatibility projection across K legacy (<v4) sockets', () => {
        const sockets = Array.from({ length: 10 }, (_, index) =>
            createSocket(`sock-legacy-${index}`, { protocolVersion: 3 }),
        );
        const deliveryPayload = {
            id: 'upd-4',
            seq: 14,
            createdAt: 1_700_000_000_000,
            body: {
                t: 'update-session',
                id: 'sess-1',
                latestTurnStatus: 'waiting',
            },
        };

        const projected = sockets.map(socket =>
            projectSessionDeliveryForSocket(socket.data, 'sess-1', 'update', deliveryPayload, false, 2),
        );
        expect(new Set(projected).size).toBe(1);
        expect((projected[0] as { body: Record<string, unknown> }).body.latestTurnStatus).toBeNull();
    });
});
