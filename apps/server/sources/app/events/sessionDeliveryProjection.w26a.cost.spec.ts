import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io';
import { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import {
    evaluateAccountStoredContentCompatibility,
    writeAccountStoredContentCompatibilityForSocket,
} from '@/app/clientCompatibility/accountStoredContentCompatibility';
import * as sessionConsumption from '@/app/api/socket/sessionConsumption';
import * as sessionAccess from '@/app/session/access/sessionAccess';
import type { SessionDeliveryAccessRow } from '@/app/session/access/sessionAccess';
import { buildUpdateSessionUpdate } from './eventPayloadBuilders';
import { eventRouter } from './eventRouter';
import { socketConsumesSessionDelivery } from './sessionDeliveryProjection';
import type { LocalSocketRoomEmitter } from './socketRoomEmitter';

function createSocket(
    id: string,
    overrides: Partial<Socket['data']> = {},
): Pick<Socket, 'id' | 'data'> {
    const socket = {
        id,
        data: {
            userId: 'acc-1',
            authAuthority: 'present_user',
            clientType: 'user-scoped',
            clientPurpose: 'sync',
            sessionConsumption: {
                liveSessionIds: new Set<string>(),
                durableSessionIds: new Set<string>(),
            },
            ...overrides,
        },
    } as unknown as Socket;
    const parseResult = {
        status: 'valid' as const,
        declaration: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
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
        metadataLayoutVersion: 1,
        account: { status: 'active' },
        grants: [],
    } as unknown as SessionDeliveryAccessRow;
}

describe('W26-A sessionDeliveryProjection fan-out pre-filter cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        eventRouter.clearIo();
    });

    it('cuts admitLiveSessionDelivery calls by >10x on live transcript deltas across 1 live viewer + 12 non-consuming sockets', async () => {
        const liveViewer = createSocket('ui-live-viewer', {
            clientType: 'user-scoped',
            clientPurpose: 'sync',
            sessionConsumption: {
                liveSessionIds: new Set(['sess-1']),
                durableSessionIds: new Set(['sess-1']),
            },
        });
        const idleTabs = Array.from({ length: 10 }, (_, index) =>
            createSocket(`ui-idle-tab-${index}`, {
                clientType: 'user-scoped',
                clientPurpose: 'sync',
                sessionConsumption: {
                    liveSessionIds: new Set(),
                    durableSessionIds: new Set(),
                },
            }),
        );
        const concurrentCache = createSocket('ui-concurrent-cache', {
            clientType: 'user-scoped',
            clientPurpose: 'concurrent-server-cache',
            sessionConsumption: {
                liveSessionIds: new Set(),
                durableSessionIds: new Set(['sess-1']),
            },
        });
        const scopedRpc = createSocket('ui-scoped-rpc', {
            clientType: 'user-scoped',
            clientPurpose: 'scoped-rpc',
        });
        const sockets = [liveViewer, ...idleTabs, concurrentCache, scopedRpc];

        const emitCalls: Array<{ targets: string | string[]; event: string; payload: unknown }> = [];
        const localIo: LocalSocketRoomEmitter = {
            in: () => ({ fetchSockets: async () => sockets }),
            to: (room) => ({
                emit: (eventName, payload) => {
                    emitCalls.push({ targets: room, event: eventName, payload });
                },
                disconnectSockets: vi.fn(),
            }),
        };

        const admitSpy = vi.spyOn(sessionConsumption, 'admitLiveSessionDelivery');
        const deltaPayload = {
            type: 'transcript-stream-segment-delta',
            sessionId: 'sess-1',
            message: {
                localId: 'seg-1',
                tick: 2,
                baseLength: 4,
                content: { t: 'plain', v: { text: ' more' } },
                createdAt: 1_700_000_000_000,
                updatedAt: 1_700_000_000_050,
            },
        };

        await eventRouter.receiveCredentialQualifiedSessionDelivery(localIo, {
            v: 1,
            accountId: 'acc-1',
            sessionId: 'sess-1',
            eventName: 'ephemeral',
            payload: deltaPayload,
        });

        expect(emitCalls).toHaveLength(1);
        expect(emitCalls[0]!.targets).toBe('ui-live-viewer');
        // RED (before W26-A): 13 (1 live viewer + 10 idle tabs + 1 concurrent cache + 1 scoped-rpc).
        // GREEN (after W26-A): 1 (live viewer only — 13x reduction per streaming token).
        expect(admitSpy).toHaveBeenCalledTimes(1);
    });

    it('spends 0 admissions and 0 wire frames on scoped-rpc sockets for execution-run-updated ephemerals', async () => {
        const scopedRpcSockets = Array.from({ length: 10 }, (_, index) =>
            createSocket(`scoped-rpc-${index}`, {
                clientType: 'user-scoped',
                clientPurpose: 'scoped-rpc',
            }),
        );
        const emitCalls: Array<{ targets: string | string[]; event: string; payload: unknown }> = [];
        const localIo: LocalSocketRoomEmitter = {
            in: () => ({ fetchSockets: async () => scopedRpcSockets }),
            to: (room) => ({
                emit: (eventName, payload) => {
                    emitCalls.push({ targets: room, event: eventName, payload });
                },
                disconnectSockets: vi.fn(),
            }),
        };

        const admitSpy = vi.spyOn(sessionConsumption, 'admitLiveSessionDelivery');
        const payload = {
            type: 'execution-run-updated',
            sessionId: 'sess-1',
            run: {
                runId: 'run-1',
                status: 'running',
            },
        };

        await eventRouter.receiveCredentialQualifiedSessionDelivery(localIo, {
            v: 1,
            accountId: 'acc-1',
            sessionId: 'sess-1',
            eventName: 'ephemeral',
            payload,
        });

        expect(admitSpy).not.toHaveBeenCalled();
        expect(emitCalls).toHaveLength(0);
    });

    it('drops composer draft ephemerals before access evaluation for CLI session-scoped runners and scoped-rpc sockets while delivering to UI sync and embedded sync sockets', async () => {
        const uiSync = createSocket('ui-sync', { clientType: 'user-scoped', clientPurpose: 'sync' });
        const uiLegacy = createSocket('ui-legacy', { clientType: 'user-scoped', clientPurpose: undefined });
        const embedSync = createSocket('embed-sync', {
            clientType: 'session-scoped',
            sessionId: 'sess-1',
            clientPurpose: 'sync',
        });
        const cliRunner = createSocket('cli-runner', {
            clientType: 'session-scoped',
            sessionId: 'sess-1',
            clientPurpose: 'cli',
        });
        const scopedRpc = createSocket('scoped-rpc', {
            clientType: 'user-scoped',
            clientPurpose: 'scoped-rpc',
        });
        const sockets = [uiSync, uiLegacy, embedSync, cliRunner, scopedRpc];

        const emitCalls: Array<{ targets: string | string[]; event: string; payload: unknown }> = [];
        const localIo: LocalSocketRoomEmitter = {
            in: () => ({ fetchSockets: async () => sockets }),
            to: (room) => ({
                emit: (eventName, payload) => {
                    emitCalls.push({ targets: room, event: eventName, payload });
                },
                disconnectSockets: vi.fn(),
            }),
        };
        const accessSpy = vi.spyOn(sessionAccess, 'resolveSessionAccessForOperation');

        for (const type of ['session-draft-updated', 'session-draft-v2-updated'] as const) {
            emitCalls.length = 0;
            accessSpy.mockClear();
            await eventRouter.receiveCredentialQualifiedSessionDelivery(
                localIo,
                {
                    v: 1,
                    accountId: 'acc-1',
                    sessionId: 'sess-1',
                    eventName: 'ephemeral',
                    payload: { type, v: 2, sessionDraftV2: true, address: { kind: 'session', sessionId: 'sess-1' }, revision: 3, status: 'present' },
                },
                createOwnerDeliveryAccess(),
            );

            expect(emitCalls.flatMap(call => [call.targets].flat()).sort()).toEqual(['embed-sync', 'ui-legacy', 'ui-sync']);
            expect(accessSpy).toHaveBeenCalledTimes(3);
        }
    });

    it('drops viewer-only read-cursor update-session frames before access evaluation for CLI session-scoped runners while preserving UI sync, embedded sync, and non-viewer session updates', async () => {
        const uiSync = createSocket('ui-sync', { clientType: 'user-scoped', clientPurpose: 'sync' });
        const embedSync = createSocket('embed-sync', {
            clientType: 'session-scoped',
            sessionId: 'sess-1',
            clientPurpose: 'sync',
        });
        const cliRunners = Array.from({ length: 10 }, (_, index) =>
            createSocket(`cli-runner-${index}`, {
                clientType: 'session-scoped',
                sessionId: 'sess-1',
                clientPurpose: 'cli',
            }),
        );
        const sockets = [uiSync, embedSync, ...cliRunners];

        const emitCalls: Array<{ targets: string | string[]; event: string; payload: unknown }> = [];
        const localIo: LocalSocketRoomEmitter = {
            in: () => ({ fetchSockets: async () => sockets }),
            to: (room) => ({
                emit: (eventName, payload) => {
                    emitCalls.push({ targets: room, event: eventName, payload });
                },
                disconnectSockets: vi.fn(),
            }),
        };
        const accessSpy = vi.spyOn(sessionAccess, 'resolveSessionAccessForOperation');

        const readCursorOnlyPayload = buildUpdateSessionUpdate(
            'sess-1',
            42,
            'read-cursor-1',
            undefined,
            undefined,
            {
                lastViewedSessionSeq: 12,
                viewer: {
                    v: 1,
                    readState: { state: 'tracking', lastViewedSessionSeq: 12, unreadSince: null },
                } as never,
            },
        );

        await eventRouter.receiveCredentialQualifiedSessionDelivery(
            localIo,
            {
                v: 1,
                accountId: 'acc-1',
                sessionId: 'sess-1',
                eventName: 'update',
                payload: readCursorOnlyPayload,
            },
            createOwnerDeliveryAccess(),
        );

        expect(emitCalls.flatMap(call => [call.targets].flat()).sort()).toEqual(['embed-sync', 'ui-sync']);
        // RED (before W26-A): 12 (uiSync + embedSync + 10 CLI runners).
        // GREEN (after W26-A): 2 (uiSync + embedSync only — 0 wasted admissions/frames for CLI runners).
        expect(accessSpy).toHaveBeenCalledTimes(2);

        // A session update carrying non-viewer state (e.g. active/metadata/agentState) MUST still reach CLI runners.
        const stateUpdatePayload = buildUpdateSessionUpdate(
            'sess-1',
            43,
            'state-update-1',
            undefined,
            { value: '{}', version: 2 },
            { lastViewedSessionSeq: 12 },
        );
        expect(socketConsumesSessionDelivery(cliRunners[0]!.data, 'update', stateUpdatePayload)).toBe(true);
    });
});
