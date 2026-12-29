import { describe, expect, it } from 'vitest';

import { socketTranscriptStreamSegmentAssembler as assembler } from '@/sync/engine/socket/socketTranscriptStreamSegmentAssembler';
import type { RawRecord } from '@happier-dev/session-core/raw';

import {
    clearAllSessionTranscriptDerivedCaches,
    clearSessionTranscriptDerivedCachesForSession,
    registerSessionTranscriptDerivedCacheClear,
} from './sessionTranscriptDerivedCaches';

describe('sessionTranscriptDerivedCaches', () => {
    it('discards socket transcript bases when the client scope is reset', () => {
        const sessionId = 'same-session';
        const localId = 'same-segment';
        const messageId = 'same-message';
        const record = {
            role: 'agent',
            content: { type: 'acp', agentId: 'codex', data: { type: 'message', message: 'old' } },
            meta: { happierStreamSegmentV1: { v: 1, segmentKind: 'assistant', segmentLocalId: localId, segmentState: 'streaming' } },
        } satisfies RawRecord;
        const base = { sessionId, localId, messageId, base: { updatedAt: 1, length: 3 } };
        clearAllSessionTranscriptDerivedCaches();
        try {
            assembler.noteTranscriptStreamSegmentSnapshot({ sessionId, localId, record, tick: 1 });
            assembler.noteTranscriptStreamSegmentDurableRevision({ sessionId, localId, messageId, updatedAt: 1, record });
            expect(assembler.isTranscriptStreamSegmentAssemblyReady(sessionId, localId)).toBe(true);
            expect(assembler.holdsTranscriptStreamSegmentDurableBase(base)).toBe(true);

            clearAllSessionTranscriptDerivedCaches();

            expect.soft(assembler.isTranscriptStreamSegmentAssemblyReady(sessionId, localId)).toBe(false);
            expect.soft(assembler.holdsTranscriptStreamSegmentDurableBase(base)).toBe(false);
        } finally {
            assembler.releaseTranscriptStreamSegmentAssemblyForSession(sessionId);
        }
    });

    it('fans a session release out to every registered cache clearer', () => {
        const first = new Map<string, string>([['s1', 'a'], ['s2', 'b']]);
        const second = new Map<string, string>([['s1', 'c']]);

        const unregisterFirst = registerSessionTranscriptDerivedCacheClear((sessionId) => {
            first.delete(sessionId);
        });
        const unregisterSecond = registerSessionTranscriptDerivedCacheClear((sessionId) => {
            second.delete(sessionId);
        });

        try {
            clearSessionTranscriptDerivedCachesForSession('s1');
            expect(first.has('s1')).toBe(false);
            expect(second.has('s1')).toBe(false);
            expect(first.get('s2')).toBe('b');
        } finally {
            unregisterFirst();
            unregisterSecond();
        }
    });

    it('stops invoking a clearer after it unregisters', () => {
        const cache = new Map<string, string>([['s1', 'a']]);
        const unregister = registerSessionTranscriptDerivedCacheClear((sessionId) => {
            cache.delete(sessionId);
        });
        unregister();

        clearSessionTranscriptDerivedCachesForSession('s1');
        expect(cache.get('s1')).toBe('a');
    });
});
