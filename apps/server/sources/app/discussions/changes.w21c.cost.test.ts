import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Tx } from '@/storage/inTx';

const state = vi.hoisted(() => ({
    provider: 'postgres' as 'postgres' | 'sqlite',
    resolveAudienceCalls: [] as string[],
    resolveAudiencesCalls: [] as string[][],
    validations: [] as Array<(tx: Tx) => Promise<void>>,
    assertedAudiences: [] as string[][],
    afterTxCallbacks: [] as Array<() => void>,
    presenceNotifies: [] as string[],
    txContexts: new WeakMap<object, Record<PropertyKey, unknown>>(),
    audienceByDiscussion: new Map<string, string[]>(),
}));

vi.mock('@/storage/prisma', async (original) => ({
    ...await original<typeof import('@/storage/prisma')>(),
    getDbProviderFromEnv: () => state.provider,
}));

vi.mock('@/storage/inTx', async (original) => ({
    ...await original<typeof import('@/storage/inTx')>(),
    getTransactionContext: (tx: object) => {
        let ctx = state.txContexts.get(tx);
        if (!ctx) {
            ctx = {};
            state.txContexts.set(tx, ctx);
        }
        return ctx;
    },
    afterTx: (_tx: unknown, fn: () => void) => {
        state.afterTxCallbacks.push(fn);
    },
}));

vi.mock('@/app/changes/markAccountChanged', () => ({
    beforeAccountChangePublication: (
        _tx: unknown,
        _accountIds: readonly string[],
        validate: (tx: Tx) => Promise<void>,
    ) => {
        state.validations.push(validate);
    },
    assertAccountChangePublicationAudienceInTx: (_tx: unknown, accountIds: readonly string[]) => {
        state.assertedAudiences.push([...accountIds]);
    },
    markAccountsChanged: vi.fn(async (_tx: unknown, params: { accountIds: readonly string[] }) =>
        params.accountIds.map((accountId) => ({ accountId, resolveCursor: () => 1 })),
    ),
}));

vi.mock('@/app/session/humanPresence/sessionHumanPresenceService', () => ({
    notifyDiscussionHumanPresenceAccessChanged: ({ discussionId }: { discussionId: string }) => {
        state.presenceNotifies.push(discussionId);
    },
}));

vi.mock('./access', () => ({
    resolveDiscussionAudienceInTx: vi.fn(async (_tx: unknown, discussionId: string) => {
        state.resolveAudienceCalls.push(discussionId);
        return [...(state.audienceByDiscussion.get(discussionId) ?? ['owner-1'])];
    }),
    resolveDiscussionAudiencesInTx: vi.fn(async (_tx: unknown, discussionIds: readonly string[]) => {
        state.resolveAudiencesCalls.push([...discussionIds]);
        return new Map(discussionIds.map((id) => [id, state.audienceByDiscussion.get(id) ?? ['owner-1']]));
    }),
}));

import {
    captureDiscussionReaderPublicationInTx,
    markDiscussionAudiencesChangedInTx,
    markDiscussionReadersChangedInTx,
} from './changes';

afterEach(() => {
    state.provider = 'postgres';
    state.resolveAudienceCalls = [];
    state.resolveAudiencesCalls = [];
    state.validations = [];
    state.assertedAudiences = [];
    state.afterTxCallbacks = [];
    state.presenceNotifies = [];
    state.audienceByDiscussion.clear();
});

describe('discussions/changes W21-C cost contract', () => {
    it('coalesces N discussion publications in one Postgres TX into 1 batched beforeAccountChangePublication audience recheck and deduplicates afterTx presence notifications', async () => {
        state.provider = 'postgres';
        const tx = {} as Tx;
        const discussionIds = Array.from({ length: 12 }, (_, index) => `disc-${index + 1}`);
        for (const id of discussionIds) {
            state.audienceByDiscussion.set(id, ['owner-1', `member-${id}`]);
        }

        for (const discussionId of discussionIds) {
            await markDiscussionReadersChangedInTx({
                tx,
                discussionId,
                audienceAccountIds: ['owner-1', `member-${discussionId}`],
                accessChanged: true,
            });
        }
        // Repeat one discussion with accessChanged to verify presence notification dedupe
        await markDiscussionAudiencesChangedInTx(
            tx,
            new Map([[discussionIds[0]!, ['owner-1', `member-${discussionIds[0]!}`]]]),
            true,
        );

        // Flush terminal validations as inTx does
        for (const validate of state.validations) {
            await validate(tx);
        }
        for (const callback of state.afterTxCallbacks) {
            callback();
        }

        expect(state.validations.length).toBe(1);
        expect(state.resolveAudiencesCalls.length).toBe(1);
        expect(state.resolveAudiencesCalls[0]!.slice().sort()).toEqual(discussionIds.slice().sort());
        expect(state.presenceNotifies.slice().sort()).toEqual(discussionIds.slice().sort());
        expect(state.afterTxCallbacks.length).toBe(1);
    });

    it('memoizes repeated captureDiscussionReaderPublicationInTx audience reads within the same TX and invalidates on accessChanged', async () => {
        state.provider = 'postgres';
        const tx = {} as Tx;
        state.audienceByDiscussion.set('disc-1', ['owner-1', 'member-1']);

        await captureDiscussionReaderPublicationInTx({ tx, discussionId: 'disc-1', messageSeq: 1 });
        await captureDiscussionReaderPublicationInTx({ tx, discussionId: 'disc-1', messageSeq: 2 });
        expect(state.resolveAudienceCalls).toEqual(['disc-1']);

        // Access change invalidates TX-local memoization so fresh audience is read
        state.audienceByDiscussion.set('disc-1', ['owner-1', 'member-1', 'member-2']);
        const afterGrant = await captureDiscussionReaderPublicationInTx({
            tx,
            discussionId: 'disc-1',
            accessChanged: true,
        });
        expect(state.resolveAudienceCalls).toEqual(['disc-1', 'disc-1']);
        expect(afterGrant.audienceAccountIds).toEqual(['owner-1', 'member-1', 'member-2']);
    });

    it('skips redundant post-fence resolveDiscussionAudiencesInTx recheck on SQLite single-writer TX', async () => {
        state.provider = 'sqlite';
        const tx = {} as Tx;
        state.audienceByDiscussion.set('disc-sqlite', ['owner-1']);

        await captureDiscussionReaderPublicationInTx({
            tx,
            discussionId: 'disc-sqlite',
            audienceAccountIds: ['owner-1'],
        });
        for (const validate of state.validations) {
            await validate(tx);
        }

        expect(state.resolveAudiencesCalls).toEqual([]);
    });
});
