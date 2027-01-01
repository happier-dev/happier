import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { discussionFailureLabel } from '@/components/discussions/discussionFailureLabel';
import type { TaskDiscussionCorrection } from '@/components/discussions/useTaskDiscussionCorrection';
import { renderScreen } from '@/dev/testkit';
import { t } from '@/text';

import { ReviewRequestChangesForm } from './ReviewRequestChangesPanel';

const FINDING = { title: 'The total is wrong', summary: 'An old basket has no count.' };
const PREFIX = 'review-detail:task-correction';
const audience = { status: 'ready', receipt: 'r', cannotOpen: [], preview: { reviewedAudience: 'r', homeReadable: true, hasUnnamedReaders: false,
    includesFutureTeamMembers: false, namedReaders: [{ accountId: 'nora', name: 'Nora Lind' }] } } as unknown as NonNullable<TaskDiscussionCorrection['audience']>;

function draw(over: Partial<TaskDiscussionCorrection>, retry = vi.fn(async () => undefined), onOpenPullRequest?: () => void) {
    const correction: TaskDiscussionCorrection = { text: '', setText: () => undefined, canPost: true, responsible: { accountId: 'nora', name: 'Nora Lind' }, audience,
        sender: { accountId: 'sam', name: 'Sam Reyes' }, pullRequestUrl: null, failure: null, isSending: false, hasPendingDelivery: false, pendingText: null,
        send: async () => undefined, retry, ...over };
    return renderScreen(<ReviewRequestChangesForm correction={correction} viewerAccountId="you" chosen={[FINDING]} onClose={() => undefined} onCopy={() => undefined} onOpenPullRequest={onOpenPullRequest} />);
}

describe('ReviewRequestChangesForm', () => {
    it('says that nobody is responsible and whom to ask, instead of a dead Send', async () => {
        const screen = await draw({ responsible: null, canPost: false });
        expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.requestChangesNobody'));
        expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.requestChangesAsk', { name: 'Sam Reyes' }));
        await screen.unmount();
    });

    it('says who reads the pull request beside who reads the discussion, only where the pull request is offered', async () => {
        const readers = t('reviewWalkthrough.detail.requestChangesPullRequestReaders');
        const withPullRequest = await draw({}, undefined, () => undefined);
        expect(withPullRequest.getTextContent()).toContain('Nora Lind');
        expect(withPullRequest.getTextContent()).toContain(readers);
        await withPullRequest.unmount();
        const without = await draw({});
        expect(without.getTextContent()).not.toContain(readers);
        await without.unmount();
    });

    it('names who cannot open the Task when the message is refused, and keeps the words', async () => {
        const screen = await draw({ text: 'Please repair this', failure: { kind: 'failed', errorCode: 'discussion_task_share_required' } });
        expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.requestChangesShareFirst', { name: 'Nora Lind' }));
        expect(screen.findByTestId(`${PREFIX}:text`)?.props.value).toBe('Please repair this');
        await screen.unmount();
    });

    it('offers one way to read the Task again, and none while a message is on its way', async () => {
        const retry = vi.fn(async () => undefined);
        const unread = await draw({ readErrorCode: 'task_not_found', canPost: false, audience: null, responsible: null }, retry);
        expect(unread.getTextContent()).toContain(t('shareSheet.tasks.errors.notFound'));
        await unread.pressByTestIdAsync(`${PREFIX}:retry-read`);
        expect(retry).toHaveBeenCalledTimes(1);
        await unread.unmount();
        const pending = await draw({ readErrorCode: 'discussions_unavailable', audience: null, hasPendingDelivery: true, pendingText: 'Saved words' });
        expect(pending.findByTestId(`${PREFIX}:retry-read`)).toBeNull();
        expect(pending.findByTestId(`${PREFIX}:send`)).not.toBeNull();
        // Opened again without the failure in memory, the message still says that it isn't confirmed.
        expect(pending.getTextContent()).toContain(discussionFailureLabel('outcome_unknown'));
        await pending.unmount();
    });
});
