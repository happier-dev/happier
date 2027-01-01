import * as React from 'react';

import { useShareRecipientReadiness } from '@/components/sharing/useShareRecipientReadiness';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readerName, recipientsOf } from '@/sync/ops/discussions/returnTaskEdition';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import { describeUnableReasons, type DiscussionReviewedAudience, type DiscussionUnableReader } from './discussionAudience';

const NOBODY: ServerAccountScope = { serverId: '', accountId: '' };
/** More of them than this are counted. */
const CLOSED_NAMED = 3;

/** Whom a copy posted into a Discussion is for, and who of them can't open it now. Read again whenever the audience is. */
export function useCopyReaders(account: ServerAccountScope | null, audience: DiscussionReviewedAudience<Parameters<typeof recipientsOf>[0]>) {
    const { serverId, accountId } = account ?? NOBODY;
    const scope = React.useMemo(() => ({ serverId, accountId }), [accountId, serverId]);
    const readers = React.useMemo(() => audience.status !== 'ready' || !accountId ? []
        : [...recipientsOf(audience.roster, accountId)].map(([key, ref]) => ({ key, ref })), [accountId, audience]);
    const readiness = useShareRecipientReadiness(scope, readers, audience);
    return React.useMemo(() => {
        const said = audience.status === 'ready' ? audience.cannotOpen : [];
        // Who can't open an encrypted Discussion is named by the line about its readers, so these are the others. A Team or
        // Group is never among them: somebody there may open it.
        const unsaid = audience.status !== 'ready' ? [] : readers.flatMap(({ key, ref }): DiscussionUnableReader[] => {
            const state = readiness.get(key);
            return ref.kind === 'account' && state?.readyCount === 0 && !said.some(reader => reader.key === key)
                ? [{ key, principal: ref, name: readerName(audience.roster, ref), readiness: state }] : [];
        });
        const closedTo: ReadonlySet<string> = new Set([...said.filter(({ principal }) => principal.kind === 'account'), ...unsaid].map(({ key }) => key));
        return { readers, readiness, closedTo, unsaid };
    }, [audience, readers, readiness]);
}

/** Who can't open the copy, for a surface that already shows who can't open the Discussion. */
export function describeCopyClosedTo(unsaid: readonly DiscussionUnableReader[]): string | null {
    if (unsaid.length === 0) return null;
    return withWhatTheyDo(unsaid.length > CLOSED_NAMED ? t('keptPages.snapshotManyCantOpen', { count: unsaid.length })
        : t('keptPages.snapshotCantOpen', { count: unsaid.length, names: joinList(unsaid.map(({ name }) => name ?? t('session.collaboration.unnamed'))) }), unsaid);
}

/** Where somebody among them can change it, the sentence goes on with what they have to do. */
export function withWhatTheyDo(sentence: string, closed: readonly DiscussionUnableReader[]): string {
    const reasons = closed.some(({ readiness }) => readiness.unavailableCounts.encryption_setup_required > 0) ? describeUnableReasons(closed) : null;
    return reasons ? `${sentence} ${reasons}` : sentence;
}
