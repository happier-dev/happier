import * as React from 'react';
import { afterEach, expect, it } from 'vitest';
import { pendingRequestOccurrenceKey } from '@happier-dev/session-core/pending';

import { buildSessionActivityAttention } from '@/activity/attention/buildSessionActivityAttention';
import { questionSet } from '@/components/tools/renderers/workflow/questionSet';
import { retainQuestionForm } from '@/components/tools/renderers/workflow/useQuestionForm';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { renderScreen } from '@/dev/testkit';
import { captureServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import type { PendingPermissionRequest } from '@/utils/sessions/sessionUtils';
import type { InboxItem } from '../inboxItems';
import { filterInboxQuestionsToFirstHome, projectInboxQuestions, type InboxQuestionModel } from './inboxQuestions';
import { useSyncOpenInboxQuestions } from './useSyncOpenInboxQuestions';

const scope = { serverId: 'inbox-questions-home', accountId: 'inbox-questions-account' };
const otherHome = 'inbox-questions-second-home';

const request = (id: string, createdAt: number, kind: PendingPermissionRequest['kind'] = 'user_action'): PendingPermissionRequest => ({
    id, createdAt, turnId: 'turn', tool: 'AskUserQuestion', kind, arguments: { questions: [{ question: 'Where?' }] },
});
function inboxRow(id: string, type: InboxItem['type'], serverId = scope.serverId): InboxItem {
    const kind = type === 'approval' ? 'approval' : 'session';
    return { key: id, producer: 'live', type, view: 'needs_you', title: id, context: null, createdAt: 0, read: false,
        focus: { kind, id, serverId }, pageRoute: '/inbox', source: { kind, id, serverId } };
}

function snapshot(entries: ReadonlyArray<Readonly<{ row: InboxItem; requests: readonly PendingPermissionRequest[]; locked?: true; warm?: true }>>,
    order?: InboxQuestionModel['order']): InboxQuestionModel {
    const sessionsNeedingAttention = entries.map(({ row, requests, locked, warm }) => {
        const session = createSessionFixture({ id: row.key, serverId: row.source.serverId, active: true,
            ...(locked ? { encryptionMode: 'e2ee', encryptedContentAvailability: 'encrypted_content_unavailable' } : {}) });
        return { candidate: buildSessionActivityAttention({ session, nowMs: 200 }),
            pendingPermissions: [], pendingUserActions: requests, ...(warm ? {} : { requestSession: session }) };
    });
    return { sessionCandidates: sessionsNeedingAttention.map(entry => entry.candidate), order, sessionPresentation: {
        sessionsNeedingAttention, readySessions: [], pendingRequestHydrationTargets: [], markAllReadTargets: [],
    } };
}

afterEach(() => questionSet.close());

it('follows Needs you section order and each Session order while excluding approvals, permissions and unreadable content', () => {
    captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope });
    captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope: { serverId: otherHome, accountId: 'other-account' } });
    const blocked = inboxRow('blocked', 'blocked');
    const first = inboxRow('first', 'decision', otherHome);
    const approval = inboxRow('approval', 'approval');
    const locked = inboxRow('locked', 'decision');
    const items = [blocked, first, approval, locked];
    const model = snapshot([
        { row: blocked, requests: [request('blocked-q', 1)] },
        { row: first, warm: true, requests: [request('first-q', 5), request('not-an-answer', 2, 'permission'), request('second-q', 3)] },
        { row: approval, requests: [request('approval-q', 2)] },
        { row: locked, locked: true, requests: [request('private-q', 2)] },
    ]);
    const result = projectInboxQuestions(items, model);
    expect(result.map(({ itemKey, member }) => [itemKey, member.request.id]))
        .toEqual([['first', 'first-q'], ['first', 'second-q'], ['blocked', 'blocked-q']]);
    expect(result[0]?.member.session).toMatchObject({ id: first.key, serverId: otherHome, active: true });
    expect(result[0]?.member.key).toBe(pendingRequestOccurrenceKey({
        serverId: otherHome, accountId: 'other-account', sessionId: 'first', requestId: 'first-q', turnId: 'turn', requestCreatedAt: 5,
    }));
    expect(filterInboxQuestionsToFirstHome(result)).toEqual(result.slice(0, 2));
    expect(projectInboxQuestions(items, { ...model, order: 'oldest' }).map(question => question.itemKey)).toEqual(['blocked', 'first', 'first']);
});

it('preserves both edits until a selected occurrence is replaced and ignores a different device answering outside the set', async () => {
    captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope });
    const selected = inboxRow('selected', 'decision');
    const elsewhere = inboxRow('outside', 'decision');
    const first = request('first', 1);
    const sibling = request('sibling', 2);
    const outside = request('outside', 3);
    const items = [selected, elsewhere];
    const original = snapshot([{ row: selected, requests: [first, sibling] }, { row: elsewhere, requests: [outside] }]);
    questionSet.start(projectInboxQuestions(items, original).filter(row => row.itemKey === selected.key).map(row => row.member));
    for (const [pending, text] of [[first, 'keep typed'], [sibling, 'sibling draft']] as const) {
        const form = retainQuestionForm(scope, selected.key, pending);
        form.update(state => ({ ...state, freeformAnswers: new Map([[0, text]]) }));
        form.dispose();
    }
    const Probe = ({ model }: { model: InboxQuestionModel }) => {
        useSyncOpenInboxQuestions(items, model, true);
        return null;
    };
    const screen = await renderScreen(<Probe model={original} />);
    const initial = questionSet.readState();
    const awaitingDetails = snapshot([]);
    await screen.update(<Probe model={{ ...awaitingDetails, sessionPresentation: {
        ...awaitingDetails.sessionPresentation, pendingRequestHydrationTargets: [{ serverId: scope.serverId, sessionId: selected.key }],
    } }} />);
    expect(questionSet.readState()).toBe(initial);
    await screen.update(<Probe model={snapshot([{ row: selected, requests: [first, sibling] }])} />);
    expect(questionSet.readState()).toBe(initial);
    await screen.update(<Probe model={snapshot([{ row: selected, requests: [request('first', 4), sibling] }])} />);
    expect(questionSet.readState().entries).toMatchObject([
        { outcome: 'replaced', heldText: ['keep typed'] },
        { outcome: null, words: ['sibling draft'], ready: true },
    ]);
    expect(questionSet.readState().arrivals.map(member => member.request.createdAt)).toEqual([4]);
});
