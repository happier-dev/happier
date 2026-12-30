import * as React from 'react';
import { expect, it, vi } from 'vitest';
import { createHappierListMultiSelectionStore } from '@happier-dev/plugin-ui/presentation';

import { buildSessionActivityAttention } from '@/activity/attention/buildSessionActivityAttention';
import { questionSet } from '@/components/tools/renderers/workflow/questionSet';
import { CoreSelectionBarOverflowMenu } from '@/components/ui/selection/selectionBarPresentation';
import { renderScreen } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createAccountNoticeArtifactFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';
import type { InboxModel } from '@/hooks/inbox/useInboxModel';
import { Modal, type ModalShowConfig } from '@/modal';
import { captureServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { AccountNoticeArtifactHeaderV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { SESSION_ATTENTION_REMINDER_CUSTOM_ID } from '@/components/reminders/laterMenu/sessionAttentionReminderAction';
import { InboxSelectionBar } from './InboxSelection';
import type { InboxItem } from './inboxItems';
import { AnswerQuestionsAction } from './questions/AnswerQuestionsAction';
import type { InboxQuestion } from './questions/inboxQuestions';

it('opens both question verbs for one Home and schedules Later through the admitted Session and notice writers', async () => {
    const scope = { serverId: 'selection-home', accountId: 'selection-person' };
    captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope });
    const makeRow = (id: string, kind: 'session' | 'notice' | 'approval', serverId = scope.serverId): InboxItem => ({
        key: id, title: id, producer: kind === 'notice' ? 'notice' : 'live', type: kind === 'approval' ? 'approval' : 'decision',
        view: 'needs_you', context: null, createdAt: 0, read: false, pageRoute: '/inbox',
        focus: { id, kind, serverId }, source: { id, kind, serverId },
    });
    const first = makeRow('session', 'session');
    const remote = makeRow('remote', 'session', 'other-selection-home');
    const approval = makeRow('approval', 'approval');
    const notice = makeRow('notice', 'notice');
    const rows = [first, remote, approval, notice];
    const makeQuestion = (row: InboxItem, id: string): InboxQuestion => ({ itemKey: row.key,
        member: { key: id, request: { kind: 'user_action', tool: 'AskUserQuestion', id, createdAt: 2,
            arguments: { questions: [{ question: 'Where?' }] } }, address: { sessionId: row.key, serverId: row.source.serverId },
        sessionTitle: row.title } });
    const questions = [makeQuestion(first, 'first'), makeQuestion(first, 'sibling'), makeQuestion(remote, 'remote'), makeQuestion(approval, 'approval')];
    const session = createSessionFixture({ id: first.key, serverId: scope.serverId, agentStateVersion: 37 });
    const artifact = createAccountNoticeArtifactFixture({ id: notice.key });
    const entry = { artifact, header: AccountNoticeArtifactHeaderV1Schema.parse(artifact.header) };
    const setReminder = vi.fn<InboxModel['setReminder']>(async () => {});
    const setAccountNoticeReminder = vi.fn<InboxModel['setAccountNoticeReminder']>(async () => {});
    const model: Pick<InboxModel, 'items' | 'sessionCandidates' | 'targetBySessionAddress' | 'accountNotices' | 'readUnavailableReasonBySessionAddress'
        | 'setReminder' | 'setAccountNoticeReminder'> = { items: rows, sessionCandidates: [buildSessionActivityAttention({ session, nowMs: 200 })],
        targetBySessionAddress: new Map(), accountNotices: [entry],
        readUnavailableReasonBySessionAddress: new Map(), setReminder, setAccountNoticeReminder };
    const keys = rows.map(row => row.key);
    const store = createHappierListMultiSelectionStore({ scopeKey: scope.serverId, visibleOrderedKeys: keys });
    const showModal = vi.fn<(config: ModalShowConfig) => string>(() => 'inbox-selection-modal');
    const unregister = Modal.registerProvider({ showModal, hideModal: () => {}, hideAllModals: () => {}, updateCustomModalProps: () => {} });
    const latestModal = () => {
        const modal = showModal.mock.lastCall?.[0];
        if (modal?.type !== 'custom') throw new Error('Expected a custom modal');
        return modal;
    };
    try {
        const head = await renderScreen(<AnswerQuestionsAction selection={store} itemKeys={keys} questions={[questions[0], questions[2]]} />);
        expect(head.findByTestId('inbox.questions.answer')).toBeFalsy();
        await head.update(<AnswerQuestionsAction selection={store} itemKeys={keys} questions={questions.slice(0, 3)} />);
        await head.pressByTestIdAsync('inbox.questions.answer');
        expect(questionSet.readState().entries.map(row => row.member.request.id)).toEqual(['first', 'sibling']);
        await React.act(async () => { questionSet.close(); store.setSelectedKeys(keys); });
        const screen = await renderScreen(<InboxSelectionBar store={store} model={model as InboxModel} questions={questions} />);
        await screen.pressByTestIdAsync('inbox.selection.answer');
        expect(latestModal().chrome?.testID).toBe('answer-together');
        expect(questionSet.readState().entries.map(row => row.member.request.id)).toEqual(['first', 'sibling']);
        await screen.pressByTestIdAsync('inbox.selection.ask');
        expect(latestModal().chrome?.testID).toBe('ask-somebody');
        expect(latestModal().props).toMatchObject({ scope, items: [
            { occurrence: { requestId: 'first', accountId: scope.accountId } },
            { occurrence: { requestId: 'sibling', accountId: scope.accountId } },
        ] });
        await screen.pressByTestIdAsync('inbox.selection.later');
        // The times open at the verb itself; one press writes the same time through both owners.
        const times = screen.tree.root.findAllByType(CoreSelectionBarOverflowMenu)
            .find(menu => menu.props.items.some((choice: { id: string }) => choice.id === SESSION_ATTENTION_REMINDER_CUSTOM_ID))!;
        await React.act(async () => { times.props.onSelect(times.props.items[0].id); });
        await vi.waitFor(() => { expect(setAccountNoticeReminder).toHaveBeenCalledTimes(1); });
        const at = setReminder.mock.lastCall?.[1];
        expect(at).toBeGreaterThan(Date.now());
        expect(setReminder).toHaveBeenCalledExactlyOnceWith(session, at, undefined);
        expect(setAccountNoticeReminder).toHaveBeenCalledExactlyOnceWith(entry, at, undefined);
        expect([...store.getSnapshot().selectedKeys]).toEqual([remote.key, approval.key]);
    } finally {
        unregister();
        await React.act(async () => { questionSet.close(); });
    }
});
