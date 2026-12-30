import * as React from 'react';
import type { DiscussionAudiencePreviewV1 } from '@happier-dev/protocol/discussions/participants';

import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';
import type { DiscussionClientOutcome } from '@/sync/api/discussions/discussionActions';

const NAMED_READERS_SHOWN = 4;

/** Everybody a post reaches besides its writer, from the Home's own preview of who can read the Discussion. */
export function describeDiscussionAudience(preview: DiscussionAudiencePreviewV1, viewerAccountId: string): string {
    const named = preview.namedReaders.filter(reader => reader.accountId !== viewerAccountId);
    const who = [
        ...named.slice(0, NAMED_READERS_SHOWN).map(reader => reader.name),
        ...(named.length > NAMED_READERS_SHOWN
            ? [t('session.collaboration.discussion.reviewedAudience.more', { count: named.length - NAMED_READERS_SHOWN })] : []),
        ...(preview.hasUnnamedReaders ? [t('session.collaboration.discussion.reviewedAudience.others')] : []),
        ...(preview.includesFutureTeamMembers ? [t('session.collaboration.discussion.reviewedAudience.future')] : []),
        ...(preview.publicReviewReplies ? [t('session.collaboration.discussion.reviewedAudience.link')] : []),
    ];
    return who.length === 0 ? t('session.collaboration.discussion.reviewedAudience.onlyYou')
        : t('session.collaboration.discussion.reviewedAudience.visibleTo', { who: joinList(who) });
}

/** Whether a post reaches this one Account and nobody else besides its writer. */
export function reachesOnlyAccount(preview: DiscussionAudiencePreviewV1, viewerAccountId: string, accountId: string): boolean {
    const others = preview.namedReaders.filter(reader => reader.accountId !== viewerAccountId);
    return others.length > 0 && others.every(reader => reader.accountId === accountId)
        && !preview.hasUnnamedReaders && !preview.includesFutureTeamMembers && !preview.publicReviewReplies;
}

type AudienceResult = Readonly<{ audiencePreview?: DiscussionAudiencePreviewV1 }>;

export type DiscussionReviewedAudience<T extends AudienceResult = AudienceResult> =
    | Readonly<{ status: 'none' | 'loading' }>
    | Readonly<{ status: 'unavailable'; /** Why the Home refused to say. */ errorCode?: string }>
    | Readonly<{ status: 'ready'; preview: DiscussionAudiencePreviewV1; receipt: string; roster: T }>;

const NONE = { status: 'none' } as const;
const LOADING = { status: 'loading' } as const;

/**
 * Who a draft with an excerpt or files reaches, read once for what the person is about to send, and once more when
 * the Home refused it because more people can read it now. Ordinary text asks nothing.
 */
export function useDiscussionReviewedAudience<T extends AudienceResult>(input: Readonly<{
    /** What is being reviewed: this draft, or a refused post. `null` needs no review. */
    subject: string | null;
    readAudience: (signal: AbortSignal) => Promise<DiscussionClientOutcome<T> | null>;
    requirePreview?: true;
}>): Readonly<{ audience: DiscussionReviewedAudience<T>; retry: () => void }> {
    const { subject, readAudience, requirePreview } = input;
    const [read, setRead] = React.useState<Readonly<{ subject: string; audience: DiscussionReviewedAudience<T> }> | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    React.useEffect(() => {
        if (subject === null) return;
        const controller = new AbortController();
        const settle = (audience: DiscussionReviewedAudience<T>) => {
            if (!controller.signal.aborted) setRead({ subject, audience });
        };
        setRead(null);
        void readAudience(controller.signal).then((outcome) => {
            if (outcome?.kind === 'failed') return settle({ status: 'unavailable', errorCode: outcome.errorCode });
            if (outcome?.kind !== 'succeeded') return settle({ status: 'unavailable' });
            const preview = outcome.value.audiencePreview;
            // An older Home gives no preview and compares nothing; the post goes out as it always did there.
            if (preview === undefined) return settle(requirePreview ? { status: 'unavailable' } : NONE);
            settle(preview.reviewedAudience === null ? { status: 'unavailable' }
                : { status: 'ready', preview, receipt: preview.reviewedAudience, roster: outcome.value });
        }, () => settle({ status: 'unavailable' }));
        return () => controller.abort();
    }, [attempt, readAudience, requirePreview, subject]);
    const retry = React.useCallback(() => setAttempt(value => value + 1), []);
    return { audience: subject === null ? NONE : read?.subject === subject ? read.audience : LOADING, retry };
}
