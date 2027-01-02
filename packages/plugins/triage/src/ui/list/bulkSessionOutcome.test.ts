import { describe, expect, it } from 'vitest';

import {
    isTriageBulkEntryOutcomeIncompleteV1,
    projectTriageBulkEntryOutcomesV1,
    projectTriageBulkSeedOutcomesV1,
    summarizeTriageBulkSettlementV1,
    wasTriageTaskTakenFirstV1,
} from './bulkSessionOutcome.js';

describe('bulk per-entry settlement', () => {
    it('distinguishes confirmed Take refusals from lost or unavailable replies', () => {
        const pending = { v: 1, type: 'linkPending', sessionId: 'unused', disposition: 'created' } as const;
        expect(wasTriageTaskTakenFirstV1({ ...pending, outsideTake: { status: 'unavailable' } })).toBe(false);
        expect(wasTriageTaskTakenFirstV1({ ...pending, outsideTake: {
            status: 'refused', reason: 'on_hold', task: { ownerAccountId: 'account', taskId: 'task-a' },
        } })).toBe(true);
        expect(wasTriageTaskTakenFirstV1({ ...pending, outsideTake: {
            status: 'task_claimed', holder: { sessionId: 'other' }, task: { ownerAccountId: 'account', taskId: 'task-a' },
        } })).toBe(true);
    });

    const entries = [
        {
            entryRef: {
                source: { pluginId: 'happier.test', localId: 'entries' },
                kindId: 'issue',
                collisionScope: 'example',
                entryId: '17',
            },
        },
        {
            entryRef: {
                source: { pluginId: 'happier.test', localId: 'entries' },
                kindId: 'issue',
                collisionScope: 'example',
                entryId: '18',
            },
        },
    ];

    it.each(['accepted', 'alreadyAccepted', 'replied'] as const)('does not hide a secondary link failure behind a created Session and %s send', (delivery) => {
        const outcomes = projectTriageBulkEntryOutcomesV1({
            entries,
            start: {
                v: 1,
                type: 'opened',
                sessionId: 'session-a',
                disposition: 'created',
                delivery,
            },
            secondaryLinks: ['conflictedOrUnavailable'],
            compose: 'notRequested',
        });

        expect(outcomes.map((outcome) => outcome.link)).toEqual([
            'created',
            'conflictedOrUnavailable',
        ]);
        expect(outcomes.map((outcome) => outcome.attachment)).toEqual(['carried', 'carried']);
        expect(outcomes.map((outcome) => outcome.directSend)).toEqual(['applied', 'applied']);
        expect(outcomes.map(isTriageBulkEntryOutcomeIncompleteV1)).toEqual([false, true]);
    });

    it.each(['failed', 'cancelled', 'held'] as const)(
        'reports a %s direct send as incomplete',
        (delivery) => {
            const outcomes = projectTriageBulkEntryOutcomesV1({
                entries: [entries[0]!],
                start: {
                    v: 1,
                    type: 'opened',
                    sessionId: 'session-a',
                    disposition: 'created',
                    delivery,
                },
                secondaryLinks: [],
                compose: 'notRequested',
            });

            expect(outcomes[0]).toMatchObject({
                directSend: delivery === 'held' ? 'uncertain' : 'refused',
                attachment: delivery === 'held' ? 'uncertain' : 'refused',
            });
            expect(isTriageBulkEntryOutcomeIncompleteV1(outcomes[0]!)).toBe(true);
        },
    );

    it('reports a New Session seed refusal for every selected entry', () => {
        expect(projectTriageBulkSeedOutcomesV1(entries, 'refused').map((outcome) => ({
            attachment: outcome.attachment,
            seed: outcome.newSessionSeed,
        }))).toEqual([
            { attachment: 'refused', seed: 'refused' },
            { attachment: 'refused', seed: 'refused' },
        ]);
    });

    it('does not report an answered creation failure as a started Session', () => {
        const failed = projectTriageBulkEntryOutcomesV1({
            entries: [entries[0]!],
            start: {
                v: 1,
                type: 'creationFailed',
            },
            secondaryLinks: [],
            compose: 'notRequested',
        });
        const pending = projectTriageBulkEntryOutcomesV1({
            entries: [entries[1]!],
            start: {
                v: 1,
                type: 'creationPending',
                outcome: 'unknown',
            },
            secondaryLinks: [],
            compose: 'notRequested',
        });

        expect(summarizeTriageBulkSettlementV1({
            results: [
                { status: 'settled', outcome: { start: {
                    v: 1,
                    type: 'creationFailed',
                }, entries: failed } },
                { status: 'settled', outcome: { start: {
                    v: 1,
                    type: 'creationPending',
                    outcome: 'unknown',
                }, entries: pending } },
            ],
            unavailableCount: 0,
            refusalCount: 0,
        })).toEqual({ opened: 0, unknown: 1, notStarted: 1, left: 0 });
    });

    it.each([
        { type: 'opened' as const },
        { type: 'linked' as const },
        { type: 'openPending' as const, retryDelivery: true as const },
    ])('counts an uncertain %s delivery as unknown', ({ type, retryDelivery }) => {
        const start = {
            v: 1 as const,
            type,
            sessionId: 'session-a',
            disposition: 'created' as const,
            delivery: 'outcomeUnknown' as const,
            ...(retryDelivery ? { retryDelivery } : {}),
        };

        const confirmed = {
            v: 1, type: 'opened', sessionId: 'session-b', disposition: 'created', delivery: 'accepted',
        } as const;

        expect(summarizeTriageBulkSettlementV1({
            results: [start, confirmed].map((item, index) => ({
                status: 'settled',
                outcome: { start: item, entries: projectTriageBulkEntryOutcomesV1({
                    entries: [entries[index]!], start: item, secondaryLinks: [], compose: 'notRequested',
                }) },
            })),
            unavailableCount: 0,
            refusalCount: 0,
        })).toEqual({ opened: 1, unknown: 1, notStarted: 0, left: 0 });
    });
});
