import { describe, expect, it, vi } from 'vitest';
import {
    buildConnectedServicesAccountChangeV1,
    HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1,
    TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1,
} from '@happier-dev/protocol/changes';

import { publishHomeAccountChange, publishHomeAccountChangeWake } from '@/sync/runtime/orchestration/homeAccountChange';
import { planSyncActionsFromChanges, plannedChangesAffectSessionListQuery } from '@/sync/runtime/orchestration/changesPlanner';

import { createSessionListQueryHomeController } from './sessionListQueryController';
import {
    invalidateSessionListQueryHome,
    resolveSessionListQueryInvalidationForAccountChange,
    subscribeSessionListQueryHomeInvalidation,
} from './sessionListQueryInvalidation';

describe('filtered-list Account-change invalidation', () => {
    it('does not invalidate Session membership for a qualified Artifact-only receipt', () => {
        expect(resolveSessionListQueryInvalidationForAccountChange({
            serverId: 'home-a', entityIds: ['artifact-a'], changeKinds: ['artifact'],
        })).toBe('none');
    });

    it('keeps mixed and explicitly membership-changing Artifact wakes conservative', () => {
        expect(resolveSessionListQueryInvalidationForAccountChange({
            serverId: 'home-a', entityIds: ['artifact-a', 'session-a'], changeKinds: ['artifact', 'session'],
        })).toBe('all');
        expect(resolveSessionListQueryInvalidationForAccountChange({
            serverId: 'home-a', entityIds: ['artifact-a'], changeKinds: ['artifact'], sessionListQueryAffects: true,
        })).toBe('all');
    });

    it('invalidates only the mounted controller for an exact local deadline Home', () => {
        const invalidateA = vi.fn();
        const invalidateB = vi.fn();
        const dispose = subscribeSessionListQueryHomeInvalidation(() => new Map([
            ['home-a', { invalidate: invalidateA, retire: vi.fn() }],
            ['home-b', { invalidate: invalidateB, retire: vi.fn() }],
        ]));

        invalidateSessionListQueryHome('home-b');

        expect(invalidateA).not.toHaveBeenCalled();
        expect(invalidateB).toHaveBeenCalledTimes(1);
        dispose();
    });

    it('invalidates only the mounted controller for the exact changed Home', () => {
        const invalidateA = vi.fn();
        const invalidateB = vi.fn();
        const dispose = subscribeSessionListQueryHomeInvalidation(() => new Map([
            ['home-a', { invalidate: invalidateA, retire: vi.fn() }],
            ['home-b', { invalidate: invalidateB, retire: vi.fn() }],
        ]));

        publishHomeAccountChange('home-b', ['session-1']);
        expect(invalidateA).not.toHaveBeenCalled();
        expect(invalidateB).toHaveBeenCalledTimes(1);

        dispose();
        publishHomeAccountChange('home-b', ['session-2']);
        expect(invalidateB).toHaveBeenCalledTimes(1);
    });

    it('obeys the canonical detailed decision and retains unknown conservative wakes', () => {
        const invalidate = vi.fn();
        const dispose = subscribeSessionListQueryHomeInvalidation(() => new Map([
            ['home-a', { invalidate, retire: vi.fn() }],
        ]));

        publishHomeAccountChange('home-a', ['self'], { sessionListQueryAffects: false });
        expect(invalidate).not.toHaveBeenCalled();

        publishHomeAccountChange('home-a', ['self'], { sessionListQueryAffects: true });
        expect(invalidate).toHaveBeenCalledTimes(1);

        publishHomeAccountChange('home-a');
        expect(invalidate).toHaveBeenCalledTimes(2);

        // Row-level Session writes reach only corpora whose structural selection may move.
        publishHomeAccountChange('home-a', ['session-1'], { sessionListQueryAffects: 'structural' });
        expect(invalidate).toHaveBeenCalledTimes(3);
        expect(invalidate).toHaveBeenLastCalledWith('structural');

        dispose();
    });
    it('leaves focused-Home row and Machine wakes to the consumed feed page: N wakes, 0 list re-queries', () => {
        const invalidate = vi.fn();
        const dispose = subscribeSessionListQueryHomeInvalidation(() => new Map([
            ['home-a', { invalidate, retire: vi.fn() }],
        ]));

        // A streamed turn and busy Machines publish many content-free wakes; each is
        // followed by the catch-up page that the canonical planner classifies.
        for (let index = 0; index < 10; index += 1) {
            publishHomeAccountChangeWake('home-a', {
                t: 'account-change', changeKinds: ['session'], entityIds: [`session-${index}`], sessionSystemRecords: [],
            }, 'catch-up-pending');
            publishHomeAccountChangeWake('home-a', {
                t: 'account-change', changeKinds: ['machine'], entityIds: [`machine-${index}`],
            }, 'catch-up-pending');
        }
        expect(invalidate).toHaveBeenCalledTimes(0);

        // The consumed page still re-queries a genuinely structural change.
        publishHomeAccountChange('home-a', ['session-1'], { feedPageConsumed: true, sessionListQueryAffects: true });
        expect(invalidate).toHaveBeenCalledTimes(1);
        dispose();
    });

    it('re-reads Session lists only for unseen governance visibility changes', async () => {
        const fetchPage = vi.fn(async () => ({
            sessionIds: [], nextCursor: null, hasNext: false, attentionNextCursor: null,
            attentionHasNext: false, current: true, source: 'v2' as const,
        }));
        const controller = createSessionListQueryHomeController({ serverId: 'home-a', fetchPage });
        const dispose = subscribeSessionListQueryHomeInvalidation(() => new Map([['home-a', controller]]));
        try {
            await controller.update({ selected: true, online: true, supported: true, query: {
                v: 1, storage: 'active', scope: 'my_work', includeInactive: true, attention: 'any',
                audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] },
            } });
            expect(controller.getSnapshot().phase).toBe('ready');
            fetchPage.mockClear();

            const entityId = HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1;
            const governance = (facet: string, sessionVisibilityChangedAtCursor: number | null) =>
                ({ homeGovernance: { v: 1, facet, sessionVisibilityChangedAtCursor } });
            const publishPage = (afterCursor: number, cursor: number, hint: unknown) => {
                const plan = planSyncActionsFromChanges([{ kind: 'account', entityId, cursor, changedAt: cursor, hint }], { afterCursor });
                publishHomeAccountChange('home-a', [entityId], {
                    feedPageConsumed: true, changeKinds: ['account'],
                    sessionListQueryAffects: plannedChangesAffectSessionListQuery(plan),
                });
            };
            publishHomeAccountChangeWake('home-a', {
                t: 'account-change', changeKinds: ['account'], entityIds: [entityId],
            }, 'catch-up-pending');
            publishPage(7, 8, governance('profile', null));
            expect(fetchPage).toHaveBeenCalledTimes(0);

            publishPage(8, 9, governance('policy', 9));
            await vi.waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(1));

            publishPage(9, 10, governance('profile', 9));
            expect(fetchPage).toHaveBeenCalledTimes(1);

            // The profile write replaced a policy row the list has yet to see.
            publishPage(10, 12, governance('profile', 11));
            await vi.waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(2));

            publishPage(12, 13, null);
            await vi.waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(3));
        } finally {
            dispose();
            controller.dispose();
        }
    });

    it('uses zero Session-list requests for successive service and unknown Account pages', async () => {
        const fetchPage = vi.fn(async () => ({
            sessionIds: [], nextCursor: null, hasNext: false, attentionNextCursor: null,
            attentionHasNext: false, current: true, source: 'v2' as const,
        }));
        const controller = createSessionListQueryHomeController({ serverId: 'home-a', fetchPage });
        const dispose = subscribeSessionListQueryHomeInvalidation(() => new Map([['home-a', controller]]));
        try {
            await controller.update({ selected: true, online: true, supported: true, query: {
                v: 1, storage: 'active', scope: 'my_work', includeInactive: true, attention: 'any',
                audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] },
            } });
            expect(controller.getSnapshot().phase).toBe('ready');
            expect(fetchPage).toHaveBeenCalledTimes(1);
            fetchPage.mockClear();

            const publishPage = (cursor: number, change: { kind: 'account'; entityId: string; hint?: unknown }) => {
                const plan = planSyncActionsFromChanges([{ ...change, cursor, changedAt: cursor }]);
                publishHomeAccountChange('home-a', [change.entityId], {
                    feedPageConsumed: true, changeKinds: ['account'],
                    sessionListQueryAffects: plannedChangesAffectSessionListQuery(plan),
                });
                return plan;
            };
            for (let cursor = 1; cursor <= 3; cursor++) {
                const change = { kind: 'account' as const, entityId: `future-account-row-${cursor}`, hint: null };
                for (const source of ['socket', 'catch-up-pending'] as const) {
                    publishHomeAccountChangeWake('home-a', {
                        t: 'account-change', changeKinds: ['account'], entityIds: [change.entityId],
                    }, source);
                }
                expect(publishPage(cursor * 2 - 1, change).invalidate).toMatchObject({
                    settings: true, profile: true, sessions: false,
                });
                const service = buildConnectedServicesAccountChangeV1(
                    { pluginId: 'acme.accounts', localId: 'api-key' }, { sharedSource: true },
                );
                publishHomeAccountChangeWake('home-a', {
                    t: 'account-change', changeKinds: ['account'], entityIds: [service.entityId],
                }, 'socket');
                // A Team's sign-in source changes the shown Connected Accounts, never the person's saved Secrets.
                expect(publishPage(cursor * 2, service).invalidate).toMatchObject({
                    profile: true, savedSecretResources: false, sessions: false,
                });
            }
            expect(fetchPage).toHaveBeenCalledTimes(0);

            // A Team row alone reads no list: Sessions the person gains or loses arrive as their own Session rows.
            publishPage(7, { kind: 'account', entityId: TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1, hint: null });
            publishPage(8, { kind: 'account', entityId: HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1, hint: null });
            await vi.waitFor(() => expect(fetchPage).toHaveBeenCalled());
            expect(fetchPage).toHaveBeenCalledTimes(1);
        } finally {
            dispose();
            controller.dispose();
        }
    });
});
