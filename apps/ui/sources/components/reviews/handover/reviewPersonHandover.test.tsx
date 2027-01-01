import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { InternalTaskSnapshotSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { projectReviewHandoverFactV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import type { ReviewListItemV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { changeTodoAskV1, createTodoItemV1, TodoAskChangeV1Schema, type TodoItemV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { buildTaskResourceChangeEntityIdV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { readReviewJsonResponse } from '@/sync/api/reviews/readReviewJsonResponse';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { t } from '@/text';

const seams = vi.hoisted(() => ({ execute: vi.fn(), post: vi.fn() }));
// The Home is the boundary: its Task Actions and its Task discussion.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorActionExecute: () => seams.execute,
}));
vi.mock('@/sync/api/discussions/discussionActions', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/api/discussions/discussionActions')>(),
    createDiscussionClient: () => ({ post: seams.post }),
}));

import { ReviewPersonHandedOver } from './ReviewHandedOver';
import { describeReviewHandoverRefusal, useReviewPersonHandover } from './reviewPersonHandover';

const address = { ownerAccountId: 'mira', taskId: 'job' };
const review: ReviewListItemV1 = { reviewId: 'review', projectSourceId: null, workflowId: null, subjectKind: 'comparison', sourceKind: 'direct', state: 'completed',
    currentRoundOrdinal: 3, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2, counts: { total: 1, needsDecision: 0 } };
const lifetimeOf = (accountId: string): ServerAccountScopeLifetime => ({ scope: { serverId: 'home', accountId }, isCurrent: () => true,
    onRetire: () => ({ dispose: () => undefined }) });

/** The Task as the Home keeps it, changed by the Home's own Ask rules. */
let todo: TodoItemV1;
let version: number;
let reader: string;
/** Why the Home refuses the Ask, where it does. */
let refused: string | null;
const open = new Set<string>();
beforeEach(() => {
    todo = createTodoItemV1({ id: 'job', title: 'Totals', owner: 'mira' }, 1);
    version = 1;
    reader = 'mira';
    refused = null;
    open.clear();
    const scope = { serverId: 'home', accountId: 'mira' };
    const applied = () => ({ ok: true, result: { status: 'applied', scope, todo: InternalTaskSnapshotSchema.parse({ ...todo, state: 'unstarted', version }) } });
    seams.post.mockReset().mockResolvedValue({ kind: 'posted' });
    seams.execute.mockReset().mockImplementation(async (action: string, input: unknown) => {
        if (action === 'tasks.internal.read') return applied();
        if (action === 'tasks.internal.grants') return { ok: true, result: { status: 'access', ...address, access: 'owner', ownerDisplayName: null,
            grants: [...open].map(accountId => ({ principal: { kind: 'account', accountId }, accessLevel: 'edit', createdByAccountId: 'mira', createdAt: 1, display: { name: null } })) } };
        if (action === 'tasks.internal.share') { open.add((input as { principal: { accountId: string } }).principal.accountId); return applied(); }
        if (action === 'tasks.internal.unshare') { open.clear(); return { ok: true, result: { status: 'access', ...address, access: 'owner', grants: [], ownerDisplayName: null } }; }
        if (action !== 'tasks.internal.edit') throw new Error(`Unexpected ${action}`);
        if (refused) return { ok: true, result: { status: 'refused', reason: refused } };
        const changed = changeTodoAskV1(todo, TodoAskChangeV1Schema.parse((input as { ask: unknown }).ask), reader, ++version);
        if (!changed.ok) return { ok: true, result: { status: 'refused', reason: changed.reason } };
        todo = changed.todo;
        return applied();
    });
});
afterEach(standardCleanup);

type Handover = ReturnType<typeof useReviewPersonHandover>;
async function mount(accountId: string, shown: ReviewListItemV1 = review) {
    let current!: Handover;
    const lifetime = lifetimeOf(accountId);
    function Probe() { current = useReviewPersonHandover({ lifetime, review: shown, round: 3, task: address }); return null; }
    const screen = await renderScreen(<Probe />);
    await vi.waitFor(() => expect(current.reading).toBe(false));
    return { screen, read: () => current };
}

it('gives a Review that belongs to a Task through the Task, with the message in its discussion, and takes it back there', async () => {
    const giver = await mount('mira');
    expect(giver.read()).toMatchObject({ holder: null, canGive: true });
    await act(async () => { expect(await giver.read().give({ accountId: 'sam', name: 'Sam' }, 'Please go on.')).toBeNull(); });
    expect(seams.post).toHaveBeenCalledTimes(1);
    const { localId, content } = seams.post.mock.calls[0]![0];
    expect(content.parts).toEqual([{ t: 'text', text: 'Please go on.' }]);
    expect(todo.ask).toMatchObject({ to: 'sam', by: 'mira', reviewHandover: { reviewId: 'review', roundOrdinal: 3, noteId: localId } });
    expect(giver.read()).toMatchObject({ holder: { recipientAccountId: 'sam', onTask: true, taken: false }, mine: false, canGive: false });

    const recipient = await mount('sam');
    expect(recipient.read()).toMatchObject({ holder: { giverAccountId: 'mira', onTask: true }, mine: true });
    // The Task asks them itself, so the Review doesn't ask a second time.
    const card = await renderScreen(<ReviewPersonHandedOver person={recipient.read()} rounds={3} worker={null} openCount={1} canEdit />);
    expect(card.getTextContent()).toContain(t('reviewImprove.isYours'));
    expect(card.findHostByTestId('review-detail:not-now')).toBeNull();
    await card.unmount();
    await recipient.screen.unmount();

    await act(async () => giver.read().takeBack());
    expect(todo.ask).toBeUndefined();
    expect(giver.read()).toMatchObject({ holder: null, refusal: null, canGive: true });
    await giver.screen.unmount();
});

it.each([
    ['review_handover_recipient_access_required', () => t('reviewImprove.giveNeedsAccess', { name: 'Sam' })],
    ['review_handover_task_owned', () => t('reviewImprove.giveOnTask')],
])('says the same next step when the Task refuses with %s, and leaves nothing given', async (reason, words) => {
    const giver = await mount('mira');
    refused = reason;
    let answer: string | null = null;
    await act(async () => { answer = await giver.read().give({ accountId: 'sam', name: 'Sam' }, 'Please go on.'); });
    expect(answer).toBe(words());
    expect(giver.read()).toMatchObject({ holder: null, canGive: true });
    expect([...open]).toEqual([]);
    expect(seams.post).not.toHaveBeenCalled();
    await giver.screen.unmount();
});

it('learns from the Home that the Task was given on another device, and ignores an Ask about the Task alone', async () => {
    const page = await mount('mira');
    const ask = async (change: Parameters<typeof changeTodoAskV1>[1]) => {
        const changed = changeTodoAskV1(todo, change, 'mira', ++version);
        if (changed.ok) todo = changed.todo;
        await act(async () => publishHomeAccountChange('home', [buildTaskResourceChangeEntityIdV1(address)], { changeKinds: ['kv'] }));
    };
    await ask({ ask: 'sam' });
    expect(page.read()).toMatchObject({ holder: null, canGive: true });
    await ask({ ask: 'sam', reviewHandover: { reviewId: 'review', roundOrdinal: 3 } });
    await vi.waitFor(() => expect(page.read().holder?.recipientAccountId).toBe('sam'));
    await page.screen.unmount();
});

it('shows who has a Review that was given without the Task, when it is opened from the Task', async () => {
    const note = { t: 'plain' as const, v: { reviewId: 'review', roundOrdinal: 3, fromAccountId: 'mira', toAccountId: 'sam', message: 'Please go on.' } };
    const page = await mount('mira', { ...review, handover: projectReviewHandoverFactV1({ handoverRecipientAccountId: 'sam', readerAccountId: 'mira',
        handover: { roundOrdinal: 3, giverAccountId: 'mira', note } }) });
    expect(page.read()).toMatchObject({ holder: { recipientAccountId: 'sam', onTask: false }, canGive: false });
    await page.screen.unmount();
});

// Status and body as the Home's route sends them (reviewHandoverRoutes.sqlite.composed.integration.spec.ts).
it.each([
    [403, 'present_user_required', () => t('reviewImprove.giveSignedIn')],
    [400, 'review_invalid_request', () => t('welcome.serverIncompatibleTitle')],
    [404, 'review_not_found', () => t('reviewImprove.giveGone')],
    [403, 'review_access_forbidden', () => t('reviewImprove.giveNeedsEdit')],
    [403, 'review_handover_forbidden', () => t('reviewImprove.giveNeedsEdit')],
    [409, 'review_handover_task_owned', () => t('reviewImprove.giveOnTask')],
    [403, 'review_handover_recipient_access_required', () => t('reviewImprove.giveNeedsAccess', { name: 'Sam' })],
    [400, 'review_handover_round_mismatch', () => t('reviewImprove.giveNewRound')],
    [400, 'review_handover_note_required', () => t('reviewImprove.giveNeedsMessage')],
    [400, 'review_handover_content_mode_mismatch', () => t('reviewImprove.giveNotSaved')],
    [400, 'review_handover_content_mismatch', () => t('reviewImprove.giveNotSaved')],
    [404, 'Not found', () => t('welcome.serverIncompatibleTitle')],
])('says what to do after %s %s', async (status, error, words) => {
    const refusal = await readReviewJsonResponse(Response.json({ error }, { status }), 'action_failed').catch((cause: unknown) => cause);
    expect(describeReviewHandoverRefusal(refusal, 'Sam')).toBe(words());
});
