import * as React from 'react';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { DiscussionAudiencePreviewV1, DiscussionParticipantsListResponseV1 } from '@happier-dev/protocol/discussions/participants';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { ResourceRecipientReadinessSummaryV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';

import { sharePrincipalKey } from '@/components/sharing/sharePrincipalPresentation';
import { shareRecipientReadinessLabels } from '@/components/sharing/shareRecipientReadinessLabels';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';
import type { DiscussionClientOutcome } from '@/sync/api/discussions/discussionActions';

const NAMED_READERS_SHOWN = 4;

type AudienceResult = Readonly<{ audiencePreview?: DiscussionAudiencePreviewV1; grants?: DiscussionParticipantsListResponseV1['grants'] }>;

/** An invited person, Team or Group that can't open the Discussion, or in which some people can't. */
export type DiscussionUnableReader = Readonly<{ key: string; principal: PrincipalRefV1; name: string | null; readiness: ResourceRecipientReadinessSummaryV1 }>;

/** Read from the grants beside the preview. A key that is still on its way arrives by itself, so it doesn't count. */
export function readDiscussionUnableReaders({ grants }: AudienceResult): readonly DiscussionUnableReader[] {
    return (grants ?? []).flatMap(({ principal, display, readiness }) => readiness && Object.values(readiness.unavailableCounts).some(count => count > 0)
        ? [{ key: sharePrincipalKey(principal), principal, name: display?.name ?? null, readiness }] : []);
}

/** Why they can't, each reason once. */
export function describeUnableReasons(cannotOpen: readonly DiscussionUnableReader[]): string | null {
    const reasons = cannotOpen.flatMap(({ readiness }) => shareRecipientReadinessLabels({ ...readiness, readyCount: 0, pendingCount: 0 }, true));
    return joinHappierFacts(...new Set(reasons)) || null;
}

const namedWhoCanOpen = (preview: DiscussionAudiencePreviewV1, viewerAccountId: string, cannotOpen: readonly DiscussionUnableReader[]) =>
    preview.namedReaders.filter(({ accountId }) => accountId !== viewerAccountId
        && !cannotOpen.some(({ principal }) => principal.kind === 'account' && principal.accountId === accountId));

/** In the order they are said. */
const UNABLE_REASONS = ['plain_account', 'encryption_setup_required', 'encryption_inconsistent'] as const;

/** "Nora and Sam can't open this Discussion: their accounts aren't encrypted", one sentence for each reason, or null when everybody can. */
export function describeUnableReaders(cannotOpen: readonly DiscussionUnableReader[]): string | null {
    return UNABLE_REASONS.flatMap((reason) => {
        const readers = cannotOpen.filter(({ readiness }) => readiness.unavailableCounts[reason] > 0);
        return readers.length > 0 ? [describeUnableFor(reason, readers)] : [];
    }).reduce<string | null>((first, second) => first === null ? second
        : t('session.collaboration.discussion.reviewedAudience.andThen', { first, second }), null);
}

function describeUnableFor(reason: typeof UNABLE_REASONS[number], readers: readonly DiscussionUnableReader[]): string {
    // Of a Team or Group with others in it, for whom this isn't the reason, only some are meant.
    const some = readers.filter(({ principal, name, readiness: { readyCount, pendingCount, unavailableCounts } }) => principal.kind !== 'account' && name !== null
        && readyCount + pendingCount + Object.values(unavailableCounts).reduce((sum, count) => sum + count, 0) > unavailableCounts[reason]);
    const unnamed = readers.filter(({ name }) => name === null);
    const names = readers.flatMap(reader => reader.name === null || some.includes(reader) ? [] : [reader.name]);
    const who = [
        ...names,
        ...some.flatMap(({ name }) => name === null ? [] : [t('session.collaboration.discussion.reviewedAudience.someIn', { name })]),
        ...(unnamed.length > 0 ? [t('session.collaboration.discussion.reviewedAudience.someOthers')] : []),
    ];
    // Our own words start the sentence with a capital; a name keeps the letters it has.
    if (names.length === 0 && !(some[0]?.name && who[0]!.startsWith(some[0].name))) who[0] = who[0]!.charAt(0).toUpperCase() + who[0]!.slice(1);
    // "Some people" is more than one, also when nobody else is named.
    const said = { who: joinList(who), count: some.length + unnamed.length > 0 ? 2 : who.length };
    if (reason === 'plain_account') return t('session.collaboration.discussion.reviewedAudience.cannotOpenPlain', said);
    return reason === 'encryption_setup_required' ? t('session.collaboration.discussion.reviewedAudience.cannotOpenSetup', said)
        : t('session.collaboration.discussion.reviewedAudience.cannotOpenRepair', said);
}

/** Everybody a post reaches besides its writer, from the Home's own preview of who can read the Discussion, and who can't open it. */
export function describeDiscussionAudience(preview: DiscussionAudiencePreviewV1, viewerAccountId: string, cannotOpen: readonly DiscussionUnableReader[]): string {
    const named = namedWhoCanOpen(preview, viewerAccountId, cannotOpen);
    const who = [
        ...named.slice(0, NAMED_READERS_SHOWN).map(reader => reader.name),
        ...(named.length > NAMED_READERS_SHOWN
            ? [t('session.collaboration.discussion.reviewedAudience.more', { count: named.length - NAMED_READERS_SHOWN })] : []),
        ...(preview.hasUnnamedReaders ? [t('session.collaboration.discussion.reviewedAudience.others')] : []),
        ...(preview.includesFutureTeamMembers ? [t('session.collaboration.discussion.reviewedAudience.future')] : []),
        ...(preview.publicReviewReplies ? [t('session.collaboration.discussion.reviewedAudience.link')] : []),
    ];
    const readers = who.length === 0 ? t('session.collaboration.discussion.reviewedAudience.onlyYou')
        : t('session.collaboration.discussion.reviewedAudience.visibleTo', { who: joinList(who) });
    const unable = describeUnableReaders(cannotOpen);
    return unable === null ? readers : t('session.collaboration.discussion.reviewedAudience.andThen', { first: readers, second: unable });
}

/** Whether this one Account and nobody else besides the writer can read a post. */
export function reachesOnlyAccount(preview: DiscussionAudiencePreviewV1, viewerAccountId: string, accountId: string, cannotOpen: readonly DiscussionUnableReader[]): boolean {
    const others = namedWhoCanOpen(preview, viewerAccountId, cannotOpen);
    return others.length > 0 && others.every(reader => reader.accountId === accountId)
        && !preview.hasUnnamedReaders && !preview.includesFutureTeamMembers && !preview.publicReviewReplies;
}

export type DiscussionReviewedAudience<T extends AudienceResult = AudienceResult> =
    | Readonly<{ status: 'none' | 'loading' }>
    | Readonly<{ status: 'unavailable'; /** Why the Home refused to say. */ errorCode?: string }>
    | Readonly<{ status: 'ready'; preview: DiscussionAudiencePreviewV1; receipt: string; roster: T;
        /** Who among them can't open it now. They were reviewed as readers too, so nothing changes once they can. */
        cannotOpen: readonly DiscussionUnableReader[] }>;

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
                : { status: 'ready', preview, receipt: preview.reviewedAudience, roster: outcome.value,
                    cannotOpen: readDiscussionUnableReaders(outcome.value) });
        }, () => settle({ status: 'unavailable' }));
        return () => controller.abort();
    }, [attempt, readAudience, requirePreview, subject]);
    const retry = React.useCallback(() => setAttempt(value => value + 1), []);
    return { audience: subject === null ? NONE : read?.subject === subject ? read.audience : LOADING, retry };
}
