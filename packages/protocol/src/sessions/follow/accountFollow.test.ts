import { describe, expect, it } from 'vitest';

import { matchesPersonalFollowOnceOccurrenceV1 } from './accountFollow.js';

describe('personal turn-finished one-shot ownership', () => {
    const once = { kind: 'turn_finished' as const, sourceTurnId: 'turn-1' };
    const baseline = { agentStateVersion: 4 };

    it('fulfils on the source turn, or the first later turn without helper work', () => {
        expect(matchesPersonalFollowOnceOccurrenceV1({
            once, baseline, occurrence: { event: 'ready', turnId: 'turn-1', agentStateVersion: 5 },
        })).toBe(true);
        expect(matchesPersonalFollowOnceOccurrenceV1({
            once, baseline, occurrence: {
                event: 'ready', turnId: 'turn-2', helpersOut: undefined, agentStateVersion: 6,
            },
        })).toBe(true);
        expect(matchesPersonalFollowOnceOccurrenceV1({
            once, baseline, occurrence: {
                event: 'ready', turnId: 'turn-3', helpersOut: 'other_requests', agentStateVersion: 7,
            },
        })).toBe(false);
        expect(matchesPersonalFollowOnceOccurrenceV1({
            once, baseline, occurrence: {
                event: 'ready', turnId: 'turn-4', helpersOut: 'this_request', agentStateVersion: 8,
            },
        })).toBe(false);
    });

    it('does not let helper work from a later turn fulfil the wish', () => {
        expect(matchesPersonalFollowOnceOccurrenceV1({
            once, baseline, occurrence: {
                event: 'ready', turnId: 'turn-5', helpersOut: 'other_requests', agentStateVersion: 9,
            },
        })).toBe(false);
    });
});
