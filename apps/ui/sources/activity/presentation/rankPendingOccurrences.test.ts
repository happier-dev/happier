import { describe, expect, it } from 'vitest';
import type { SessionPendingRequest } from '@happier-dev/session-core/pending';

import { comparePendingOccurrences, rankPendingRequest, selectFirstSessionPendingRequest, sortSessionPendingRequests } from './rankPendingOccurrences';

describe('pending occurrence order', () => {
    const waiting = { id: 'B', kind: 'user_action', tool: 'AskUserQuestion', arguments: {}, createdAt: 1030,
        questionV1: { mode: 'wait', lasting: false } } satisfies SessionPendingRequest;
    const continuing = { ...waiting, id: 'A', createdAt: 1000,
        questionV1: { mode: 'continue', lasting: false, assumption: 'Blue' } } satisfies SessionPendingRequest;
    const olderWithoutMode = { ...waiting, id: 'legacy', createdAt: 990, questionV1: undefined };
    const approval = { ...waiting, id: 'permission', kind: 'permission', createdAt: 1100, questionV1: undefined } satisfies SessionPendingRequest;

    it('uses explicit request facts and keeps required approvals first in both orders', () => {
        expect(rankPendingRequest(olderWithoutMode).kind).toBe('other');
        expect(sortSessionPendingRequests([olderWithoutMode, continuing, approval, waiting])).toEqual([approval, waiting, continuing, olderWithoutMode]);
        expect(sortSessionPendingRequests([olderWithoutMode, continuing, approval, waiting], 'oldest')).toEqual([approval, olderWithoutMode, continuing, waiting]);
        expect(selectFirstSessionPendingRequest([continuing, waiting])).toBe(waiting);
        expect(selectFirstSessionPendingRequest([continuing, waiting], 'oldest')).toBe(continuing);
    });

    it('orders equal ages by Home, Session, and request id and places unknown ages last', () => {
        const first = { ...rankPendingRequest(waiting), serverId: 'home-a', sessionId: 'same' };
        const sameOtherHome = { ...first, serverId: 'home-b' };
        const sameOtherSession = { ...first, sessionId: 'second' };
        const sameOtherRequest = { ...first, requestId: 'Z' };
        const unknownAge = { ...first, createdAt: null };
        const ordered = [first, sameOtherRequest, sameOtherSession, sameOtherHome, unknownAge];
        for (const order of ['holding_up_work', 'oldest'] as const) {
            expect([...ordered].reverse().sort((a, b) => comparePendingOccurrences(a, b, order))).toEqual(ordered);
        }
    });
});
