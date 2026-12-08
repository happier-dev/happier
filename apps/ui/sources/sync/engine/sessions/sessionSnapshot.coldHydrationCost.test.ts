import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { encodeBase64 } from '@/encryption/base64';
import { storage } from '@/sync/domains/state/storage';
import * as structuralSharing from '@/sync/domains/state/structuralSharing';

import { fetchAndApplySessions as fetchAndApplySessionsSource, type SessionListEncryption } from './sessionSnapshot';

const initialState = storage.getState();

afterEach(() => {
    vi.restoreAllMocks();
    storage.setState(initialState, true);
});

describe('sessionSnapshot cold hydration cost contracts (W24-D)', () => {
    it('coalesces awaited list-projection hydration into a single applySessionListRenderablePatches commit instead of fragmented timer commits', async () => {
        const serverId = 'w24d-cold-batch-home';
        const secret = new Uint8Array(32).fill(7);
        const credentials = { token: 'w24d-token', secret: encodeBase64(secret) };
        const accountCurrentness = createLegacyAccountEncryptionCurrentnessFixture({ secret });
        const rowCount = 30;
        const rows = Array.from({ length: rowCount }, (_, i) => ({
            id: `sess-${i}`,
            seq: 1,
            createdAt: 1000 + i,
            updatedAt: 2000 + i,
            active: i < 5,
            activeAt: 2000 + i,
            archivedAt: null,
            encryptionMode: 'e2ee' as const,
            dataEncryptionKey: `fake-envelope-${i}`,
            metadata: `cipher-meta-${i}`,
            metadataVersion: 2,
            agentState: null,
            agentStateVersion: 0,
            share: null,
        }));

        const sessionDataKeys = new Map<string, Uint8Array>(
            rows.map((r) => [r.id, new Uint8Array(32).fill(1)]),
        );
        const sessionDataKeyEnvelopes = new Map<string, string>(
            rows.map((r) => [r.id, r.dataEncryptionKey]),
        );
        let inFlightDecrypts = 0;
        let maxConcurrentDecrypts = 0;
        const encryption: SessionListEncryption = {
            decryptEncryptionKeys: async (values) => values.map(() => new Uint8Array(32).fill(1)),
            initializeSessions: async () => {},
            removeSessionEncryption: () => {},
            getSessionEncryption: (sessionId) => ({
                decryptAgentState: async () => null,
                decryptAgentStateResult: async () => ({ status: 'available', value: null }),
                decryptMetadata: async (_version, value) => {
                    inFlightDecrypts += 1;
                    maxConcurrentDecrypts = Math.max(maxConcurrentDecrypts, inFlightDecrypts);
                    // Simulate realistic async E2EE decrypt latency (~5ms per row) spanning >16ms total.
                    await new Promise((resolve) => setTimeout(resolve, 5));
                    inFlightDecrypts -= 1;
                    return {
                        path: `/repo/${sessionId}`,
                        host: 'devbox',
                        summary: { text: `Title ${value}`, updatedAt: 2000 },
                    };
                },
            }),
        };

        const patchCalls: number[] = [];
        await fetchAndApplySessionsSource({
            serverId,
            credentials,
            accountCurrentness,
            encryption,
            sessionDataKeys,
            sessionDataKeyEnvelopes,
            firstPage: Promise.resolve({
                sessions: rows as never,
                nextCursor: null,
                hasNext: false,
                attentionNextCursor: null,
                attentionHasNext: false,
                metadataUpgradeRequiredCount: 0,
                source: 'v2',
            }),
            contentDemand: 'list-projection',
            requiredHydrationSessionIds: 'all',
            awaitSessionListHydration: true,
            // Intentionally omit sessionListBackgroundHydrationApplyBatchSize & ConcurrencyLimit (matches syncEngine.ts:8508).
            getExistingSession: () => null,
            getCurrentSessionListRenderable: (id) => storage.getState().sessionListRowsByServerId[serverId]?.[id] ?? null,
            applySessionListRenderables: (renderables) => {
                storage.getState().applyServerScopedSessionListRows(serverId, renderables, { source: 'ordinary', mode: 'replace' });
            },
            applySessionListRenderablePatches: (patches) => {
                patchCalls.push(patches.length);
                storage.getState().applyServerScopedSessionListRowPatches(serverId, patches);
            },
            applySessions: () => {},
            log: { log() {} },
        });

        // All 30 E2EE rows must be hydrated with readable metadata.
        const stored = storage.getState().sessionListRowsByServerId[serverId] ?? {};
        expect(Object.keys(stored)).toHaveLength(rowCount);
        expect(stored['sess-0']?.metadata?.summaryText).toBe('Title cipher-meta-0');
        expect(stored[`sess-${rowCount - 1}`]?.metadata?.summaryText).toBe(`Title cipher-meta-${rowCount - 1}`);

        // Cost contracts:
        // 1. Awaited list-projection hydration commits all 30 hydrated rows in 1 coalesced patch call (not N fragmented 16ms timer flushes).
        expect(patchCalls).toEqual([rowCount]);
        // 2. Awaited list-projection hydration uses bounded concurrency (>1) when caller omits background concurrency limit.
        expect(maxConcurrentDecrypts).toBeGreaterThan(1);
    });

    it('runs retainDeep at most once per unique patched row in applyServerScopedSessionListRowPatches', () => {
        const serverId = 'w24d-patch-retain-home';
        const rowCount = 30;
        const rows = Array.from({ length: rowCount }, (_, i) => ({
            id: `row-${i}`,
            serverId,
            seq: 1,
            createdAt: 1000,
            updatedAt: 1000,
            active: true,
            activeAt: 1000,
            archivedAt: null,
            metadataVersion: 1,
            agentStateVersion: 0,
            metadata: { path: `/p/${i}`, host: 'h', summaryText: `Old ${i}` },
            thinking: false,
            thinkingAt: 0,
            presence: 'online' as const,
        }));
        storage.getState().applyServerScopedSessionListRows(serverId, rows as never, { source: 'ordinary', mode: 'replace' });

        const retainDeepSpy = vi.spyOn(structuralSharing, 'retainDeep');
        storage.getState().applyServerScopedSessionListRowPatches(
            serverId,
            rows.map((r, i) => ({
                sessionId: r.id,
                patch: {
                    metadataVersion: 2,
                    metadata: { path: `/p/${i}`, host: 'h', summaryText: `New ${i}` },
                },
            })),
        );

        // Cost contract: unique sessionIds must NOT run retainDeep twice (once per loop).
        expect(retainDeepSpy).toHaveBeenCalledTimes(rowCount);
        expect(storage.getState().sessionListRowsByServerId[serverId]?.['row-0']?.metadata?.summaryText).toBe('New 0');
    });
});
