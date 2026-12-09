import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    createSessionTranscriptRetentionController,
    planSessionTranscriptEviction,
} from './sessionTranscriptRetention';
import {
    clearMountedSessionRealtimeTranscriptConsumers,
    readMountedSessionTranscriptConsumerSessionIdsForRetention,
    registerSessionRealtimeTranscriptConsumer,
    registerSessionTranscriptRetentionConsumer,
} from '@/sync/runtime/sessionRealtimeTranscriptConsumers';
import {
    markSessionSurfaceHidden,
    markSessionSurfaceVisible,
    resetSessionSurfaceVisibilityForTests,
} from '@/sync/domains/session/sessionSurfaceVisibility';
import {
    readRetainedSessionLayerKeepCount,
    selectUnmountedHiddenSessionLayers,
} from '@/components/sessions/shell/retainedSessionLayers';
import { EncryptionCache } from '@/sync/encryption/encryptionCache';
import type { DecryptedMessage } from '@/sync/domains/state/storageTypes';

const MINUTE_MS = 60_000;

function makeMessage(id: string, content: unknown): DecryptedMessage {
    return {
        id,
        seq: 1,
        localId: null,
        messageRole: null,
        createdAt: 1,
        content: content as never,
    } as DecryptedMessage;
}

function nestPayload(depth: number, leaf: unknown): Record<string, unknown> {
    let current: unknown = leaf;
    for (let i = 0; i < depth; i += 1) {
        current = { level: i, child: current };
    }
    return current as Record<string, unknown>;
}

describe('W55-B H5: single canonical transcript retention owner (no WorkspaceShell + retention double-stacking)', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(100 * MINUTE_MS);
        clearMountedSessionRealtimeTranscriptConsumers();
        resetSessionSurfaceVisibilityForTests();
    });

    afterEach(() => {
        clearMountedSessionRealtimeTranscriptConsumers();
        resetSessionSurfaceVisibilityForTests();
        vi.useRealTimers();
    });

    it('collapses WorkspaceShell hidden layers + sessionTranscriptRetention onto one recentKeepCount budget (7 -> 4 on 10-session workload)', () => {
        const recentKeepCount = 3;
        const graceMs = 3 * MINUTE_MS;
        const allSessions = Array.from({ length: 10 }, (_, i) => `s${i}`);
        const hydrated = new Set<string>(allSessions);
        const lastViewedAt: Record<string, number> = {};
        const presentedOrder = new Map<string, number>();
        const releaseHolds = new Map<string, () => void>();
        const evicted: string[] = [];

        // Simulate navigating s0 -> s1 -> ... -> s9 in WorkspaceShell:
        // s9 is active/visible; hidden layers are pruned via selectUnmountedHiddenSessionLayers(..., 3)
        // so s8, s7, s6 stay mounted hidden, and s5..s0 unmount.
        let clock = 0;
        for (const id of allSessions) {
            clock += 1;
            presentedOrder.set(id, clock);
            lastViewedAt[id] = clock * 1_000;
            releaseHolds.set(id, registerSessionTranscriptRetentionConsumer(id));
        }

        const activeSessionId = 's9';
        markSessionSurfaceVisible(activeSessionId);

        const hiddenIds = allSessions.filter((id) => id !== activeSessionId);
        const unmountedHidden = selectUnmountedHiddenSessionLayers(hiddenIds, presentedOrder, recentKeepCount);
        for (const id of unmountedHidden) {
            releaseHolds.get(id)?.();
            releaseHolds.delete(id);
        }

        expect(readMountedSessionTranscriptConsumerSessionIdsForRetention().sort()).toEqual([
            's6', 's7', 's8', 's9',
        ]);

        const controller = createSessionTranscriptRetentionController({
            readHydratedSessionIds: () => Array.from(hydrated),
            readProtectedSessionIds: () => new Set(readMountedSessionTranscriptConsumerSessionIdsForRetention()),
            readLastViewedAtBySessionId: () => ({ ...lastViewedAt }),
            evictSessionTranscript: (sessionId) => {
                evicted.push(sessionId);
                hydrated.delete(sessionId);
            },
            tuning: {
                recentKeepCount,
                graceMs,
                sweepDebounceMs: 1_000,
            },
        });

        try {
            controller.scheduleSweep();
            vi.advanceTimersByTime(1_000);
            vi.advanceTimersByTime(graceMs);
        } finally {
            controller.dispose();
            for (const release of releaseHolds.values()) release();
            markSessionSurfaceHidden(activeSessionId);
        }

        // Hidden retained layers (s6, s7, s8) already consume the 3 recentKeepCount slots.
        // Zero extra unmounted transcripts (s3, s4, s5) may stack on top of them.
        expect([...hydrated].sort()).toEqual(['s6', 's7', 's8', 's9']);
        expect(hydrated.size).toBe(4);
        expect(evicted.sort()).toEqual(['s0', 's1', 's2', 's3', 's4', 's5']);
    });

    it('keeps only the 3 hidden mounted transcripts when user switches to a non-session tab (6 -> 3)', () => {
        const recentKeepCount = 3;
        const graceMs = 3 * MINUTE_MS;
        const allSessions = Array.from({ length: 10 }, (_, i) => `s${i}`);
        const hydrated = new Set<string>(allSessions);
        const lastViewedAt: Record<string, number> = {};
        const presentedOrder = new Map<string, number>();
        const releaseHolds = new Map<string, () => void>();

        let clock = 0;
        for (const id of allSessions) {
            clock += 1;
            presentedOrder.set(id, clock);
            lastViewedAt[id] = clock * 1_000;
            releaseHolds.set(id, registerSessionTranscriptRetentionConsumer(id));
        }

        // User switched to Sessions List or Settings: ALL 10 sessions are hidden,
        // and WorkspaceShell retains only the 3 most recent hidden session layers (s9, s8, s7).
        const unmountedHidden = selectUnmountedHiddenSessionLayers(allSessions, presentedOrder, recentKeepCount);
        for (const id of unmountedHidden) {
            releaseHolds.get(id)?.();
            releaseHolds.delete(id);
        }

        const controller = createSessionTranscriptRetentionController({
            readHydratedSessionIds: () => Array.from(hydrated),
            readProtectedSessionIds: () => new Set(readMountedSessionTranscriptConsumerSessionIdsForRetention()),
            readLastViewedAtBySessionId: () => ({ ...lastViewedAt }),
            evictSessionTranscript: (sessionId) => {
                hydrated.delete(sessionId);
            },
            tuning: {
                recentKeepCount,
                graceMs,
                sweepDebounceMs: 1_000,
            },
        });

        try {
            controller.scheduleSweep();
            vi.advanceTimersByTime(1_000);
            vi.advanceTimersByTime(graceMs);
        } finally {
            controller.dispose();
            for (const release of releaseHolds.values()) release();
        }

        expect([...hydrated].sort()).toEqual(['s7', 's8', 's9']);
        expect(hydrated.size).toBe(3);
    });

    it('fills only the remaining keep slots when fewer than K hidden layers are mounted, and never penalizes active realtime consumers', () => {
        const recentKeepCount = 3;
        const graceMs = 3 * MINUTE_MS;
        const allSessions = ['s0', 's1', 's2', 's3', 's4', 's5', 's6'];
        const hydrated = new Set<string>(allSessions);
        const lastViewedAt: Record<string, number> = {
            s0: 1_000, s1: 2_000, s2: 3_000, s3: 4_000, s4: 5_000, s5: 6_000, s6: 7_000,
        };

        // s6 is active/visible, s5 is 1 hidden retained layer, s0 is an active realtime consumer (e.g. voice/detail).
        const r6 = registerSessionTranscriptRetentionConsumer('s6');
        markSessionSurfaceVisible('s6');
        const r5 = registerSessionTranscriptRetentionConsumer('s5');
        const r0 = registerSessionRealtimeTranscriptConsumer('s0');

        const controller = createSessionTranscriptRetentionController({
            readHydratedSessionIds: () => Array.from(hydrated),
            readProtectedSessionIds: () => new Set(readMountedSessionTranscriptConsumerSessionIdsForRetention()),
            readLastViewedAtBySessionId: () => ({ ...lastViewedAt }),
            evictSessionTranscript: (sessionId) => {
                hydrated.delete(sessionId);
            },
            tuning: {
                recentKeepCount,
                graceMs,
                sweepDebounceMs: 1_000,
            },
        });

        try {
            controller.scheduleSweep();
            vi.advanceTimersByTime(1_000);
            vi.advanceTimersByTime(graceMs);
        } finally {
            controller.dispose();
            r6();
            r5();
            r0();
            markSessionSurfaceHidden('s6');
        }

        // Protected active/realtime: s6, s0 (do NOT consume recentKeepCount).
        // Hidden retained layer: s5 (consumes 1 of 3 slots -> 2 unmounted slots left: s4, s3).
        // Evicted: s1, s2.
        expect([...hydrated].sort()).toEqual(['s0', 's3', 's4', 's5', 's6']);
    });

    it('re-exports the canonical keep-count policy from sessionTranscriptRetention without changing PhoneRetainedSessionViews', async () => {
        const canonical = await import('./sessionTranscriptRetention');
        expect((canonical as Record<string, unknown>).readRetainedSessionLayerKeepCount).toBe(readRetainedSessionLayerKeepCount);
        expect((canonical as Record<string, unknown>).selectUnmountedHiddenSessionLayers).toBe(selectUnmountedHiddenSessionLayers);
        expect(planSessionTranscriptEviction({
            hydratedSessionIds: ['active', 'hidden-1', 'hidden-2', 'hidden-3', 'unmounted-1', 'unmounted-2'],
            protectedSessionIds: new Set(['active', 'hidden-1', 'hidden-2', 'hidden-3']),
            budgetConsumingProtectedSessionIds: new Set(['hidden-1', 'hidden-2', 'hidden-3']),
            lastViewedAtBySessionId: {
                active: 60_000,
                'hidden-1': 50_000,
                'hidden-2': 40_000,
                'hidden-3': 30_000,
                'unmounted-1': 20_000,
                'unmounted-2': 10_000,
            },
            idleSinceAtBySessionId: new Map([
                ['unmounted-1', 0],
                ['unmounted-2', 0],
            ]),
            nowMs: 100 * MINUTE_MS,
            recentKeepCount: 3,
            graceMs: 3 * MINUTE_MS,
        } as Parameters<typeof planSessionTranscriptEviction>[0]).evictSessionIds).toEqual(['unmounted-1', 'unmounted-2']);
    });
});

describe('W55-B H5: honest EncryptionCache.estimateValueBytes() accounting (no 3-4x UTF-16 / depth-12 undercount)', () => {
    it('accounts for UTF-16 string bytes (2 bytes per code unit) and object overhead without JSON.stringify', () => {
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        try {
            const cache = new EncryptionCache({ maxMessageBytes: 10 * 1024 * 1024 });
            const chars = 4_096;
            const text = 'a'.repeat(chars);
            cache.setCachedMessage('msg-utf16', makeMessage('msg-utf16', { role: 'agent', content: { type: 'text', text } }), 'fp-utf16', 's1');

            expect(stringifySpy).not.toHaveBeenCalled();
            // Real UTF-16 string storage alone is 4096 * 2 = 8192 bytes, plus message/wrapper objects.
            expect(cache.getStats().messageBytes).toBeGreaterThanOrEqual(chars * 2 + 200);
        } finally {
            stringifySpy.mockRestore();
        }
    });

    it('honestly accounts for deeply nested payloads beyond depth 12 instead of billing them as 64 bytes', () => {
        const cache = new EncryptionCache({ maxMessageBytes: 10 * 1024 * 1024 });
        const leafChars = 32_768; // 65,536 UTF-16 bytes
        const deeplyNested = nestPayload(16, { text: 'x'.repeat(leafChars) });
        cache.setCachedMessage('msg-deep', makeMessage('msg-deep', deeplyNested), 'fp-deep', 's1');

        expect(cache.getStats().messageBytes).toBeGreaterThanOrEqual(leafChars * 2);
    });

    it('accounts for ArrayBuffer, Map, and Set contents and enforces maxMessageBytes honestly', () => {
        const cache = new EncryptionCache({ maxMessageBytes: 10 * 1024 * 1024 });
        const binary = new ArrayBuffer(16_384);
        const map = new Map<string, string>([['k1', 'v'.repeat(2_048)]]);
        const set = new Set<string>(['s'.repeat(2_048)]);
        cache.setCachedMessage('msg-containers', makeMessage('msg-containers', { binary, map, set }), 'fp-c', 's1');

        // 16,384 (ArrayBuffer) + 4,096 (Map value) + 4,096 (Set entry) = 24,576+ bytes
        expect(cache.getStats().messageBytes).toBeGreaterThanOrEqual(24_576);

        // Enforce 100 KB budget honestly against 40 x 4096-char messages (~320+ KB actual UTF-16)
        const bounded = new EncryptionCache({ maxMessageBytes: 100_000 });
        for (let i = 0; i < 40; i += 1) {
            bounded.setCachedMessage(
                `m-${i}`,
                makeMessage(`m-${i}`, { role: 'agent', content: { type: 'text', text: 'q'.repeat(4_096) } }),
                `fp-${i}`,
                's1',
            );
        }
        // Each 4096-char message takes >= 8.4 KB UTF-16 -> at most 11 messages fit in 100 KB (old buggy estimator retained 23+!)
        expect(bounded.getStats().messages).toBeLessThanOrEqual(11);
        expect(bounded.getStats().messageBytes).toBeLessThanOrEqual(100_000);
    });

    it('handles cyclic object graphs safely without throwing or infinite loops', () => {
        const cache = new EncryptionCache({ maxMessageBytes: 1024 * 1024 });
        const cyclic: Record<string, unknown> = { payload: 'c'.repeat(1_024) };
        cyclic.self = cyclic;
        cache.setCachedMessage('msg-cycle', makeMessage('msg-cycle', cyclic), 'fp-cycle', 's1');

        expect(cache.getStats().messageBytes).toBeGreaterThanOrEqual(2_048);
    });
});
