import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { describeDiscussionAudience, useDiscussionReviewedAudience, type DiscussionReviewedAudience } from '@/components/discussions/discussionAudience';
import { discussionFailureLabel, readersWithoutKeyLabel } from '@/components/discussions/discussionFailureLabel';
import { DiscussionRowMark, readDiscussionRowSecondLine } from '@/components/discussions/discussionRowContent';
import { useWritableDiscussions } from '@/components/discussions/useWritableDiscussions';
import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { documentShareRefusal } from '@/components/sharing/documents/documentShareRefusal';
import { useShareRecipientReadiness } from '@/components/sharing/useShareRecipientReadiness';
import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { FlowSelectField } from '@/components/ui/forms/dropdown/FlowSelectField';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { createDiscussionEditionPost, recipientsOf, type TaskReturnEdition } from '@/sync/ops/discussions/returnTaskEdition';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

const ONLY_YOU = 'only-you';
/** The menu asks for a search only once its rows no longer fit at a glance. */
const SEARCH_FROM = 8;

/**
 * Where a snapshot goes: to nobody else, or into one of the person's own Discussions. A Discussion is posted to with
 * the people the window showed, on the same road a Task's result takes.
 */
export function useSnapshotPlace(account: ServerAccountScope) {
    const { scope, repository, discussions } = useWritableDiscussions(account);
    const [selectedId, setSelectedId] = React.useState<string | null>(null);
    const chosen = discussions.find(row => row.id === selectedId) ?? null;
    const discussionId = chosen?.id ?? null;

    const readAudience = React.useCallback((signal?: AbortSignal) => repository && discussionId
        ? repository.participants(discussionId, signal, true) : Promise.resolve(null), [discussionId, repository]);
    const subject = scope && discussionId ? JSON.stringify([scope.serverId, scope.accountId, discussionId]) : null;
    const { audience, retry } = useDiscussionReviewedAudience({ subject, readAudience });
    const accountMode = useAccountEncryptionMode({ binding: useServerCredentialAccountScopeBinding(account.serverId).binding, enabled: chosen !== null });
    const readers = React.useMemo(() => audience.status !== 'ready' ? []
        : [...recipientsOf(audience.roster, account.accountId)].map(([key, ref]) => ({ key, ref })), [account.accountId, audience]);
    const readiness = useShareRecipientReadiness(account, readers);
    const [problem, setProblem] = React.useState<Readonly<{ reason: string; others: string | null }> | null>(null);
    // Where people can open a copy although its message isn't there. That stays so until the window closes, wherever the next one goes.
    const [openIn, setOpenIn] = React.useState<ReadonlyMap<string, true | 'perhaps'>>(new Map());
    const select = React.useCallback((id: string) => {
        setProblem(null);
        setSelectedId(id === ONLY_YOU ? null : id);
    }, []);

    const title = chosen?.title?.trim() ?? null;
    const discussion = React.useMemo(() => discussionId && title ? { discussionId, title } : null, [discussionId, title]);
    // One post for each place, so a second press there goes on with the copy it made.
    const posts = React.useRef(new Map<string, ReturnType<typeof createDiscussionEditionPost>>());
    const post = React.useCallback(async (edition: Omit<TaskReturnEdition, 'copyId'>, prepare: () => Promise<void>): Promise<Readonly<{ kind: 'posted' }> | Readonly<{ kind: 'failed'; message: string }>> => {
        if (!repository || !scope || !discussionId || !title || audience.status !== 'ready') return { kind: 'failed', message: t('keptPages.failed') };
        const key = JSON.stringify([edition.artifactId, discussionId]);
        const send = posts.current.get(key) ?? createDiscussionEditionPost({ scope, discussionId, edition });
        posts.current.set(key, send);
        setProblem(null);
        const result = await send({ shown: audience.roster, reviewedAudience: audience.receipt, prepare,
            readCurrent: () => repository.participants(discussionId, undefined, true, audience.receipt) });
        if (result.kind === 'posted') return result;
        const code = result.failure.errorCode;
        const reason = result.withoutKey ? readersWithoutKeyLabel(result.withoutKey) : documentShareRefusal(code, result.reader) ?? discussionFailureLabel(code);
        // Next to somebody who was refused, the ones who have it are the others.
        const others = result.shared === true && result.reader ? t('keptPages.snapshotOthersOpen', { title }) : null;
        setProblem({ reason, others });
        const { shared } = result;
        if (shared) setOpenIn(places => places.get(title) === true ? places : new Map(places).set(title, shared));
        // Who can read it now has to be seen before the next press.
        if (code === 'discussion_audience_changed') retry();
        return { kind: 'failed', message: [reason, others ?? (shared ? openCopyLabel(new Map([[title, shared]])) : null)].filter(Boolean).join(' ') };
    }, [audience, discussionId, repository, retry, scope, title]);

    const items = React.useMemo((): readonly DropdownMenuItem[] => !scope ? [] : [
        { id: ONLY_YOU, title: t('friends.peopleTeamOnlyYou'), subtitle: t('memoryContext.memory.accessPrivate'),
            icon: <OnlyYouMark /> },
        ...discussions.map((row): DropdownMenuItem => ({ id: row.id, title: row.title!.trim(), subtitle: readDiscussionRowSecondLine(row, scope), subtitleLines: 1,
            icon: <DiscussionRowMark discussion={row} viewerScope={scope} showKindMark slotSize={20} markSize={16} /> })),
    ], [discussions, scope]);
    return {
        /** The Discussion chosen, or null when only the person sees it. */
        discussion,
        ready: discussionId === null || audience.status === 'ready',
        /** Everybody there can open it for certain. Of an encrypted Account's copy that takes an answer about each person's key. */
        everybody: chosen !== null && audience.status === 'ready' && !audience.preview.includesFutureTeamMembers
            && (accountMode === 'plain' || accountMode === 'e2ee' && readers.every(({ key }) => readiness.get(key)?.readyCount === 1)),
        problem: problem?.reason ?? null,
        openAlready: problem?.others ?? openCopyLabel(openIn),
        /** The readers line stands under the field once it is read. */
        settled: audience.status,
        post,
        // Nothing to choose from: a snapshot stays the person's own.
        field: discussions.length === 0 ? null : <View style={styles.place}>
            <FlowSelectField testID="page-snapshot.where" label={t('keptPages.snapshotWhere')} items={items}
                selectedId={discussionId ?? ONLY_YOU} value={title ?? t('friends.peopleTeamOnlyYou')} search={discussions.length >= SEARCH_FROM} onSelect={select} />
            {discussionId === null ? null
                : <SnapshotReaders audience={audience} viewerAccountId={account.accountId} onRetry={retry} />}
        </View>,
    };
}

/** Where people can open a copy, and where they only may because the answer was lost. */
function openCopyLabel(places: ReadonlyMap<string, true | 'perhaps'>): string | null {
    const titles = (opened: true | 'perhaps') => [...places].flatMap(([title, value]) => value === opened ? [title] : []);
    const [certain, perhaps] = [titles(true), titles('perhaps')];
    return [certain.length > 0 ? t('keptPages.snapshotCopyWaits', { title: joinList(certain) }) : null,
        perhaps.length > 0 ? t('keptPages.snapshotCopyMayWait', { title: joinList(perhaps) }) : null].filter(Boolean).join(' ') || null;
}

/** Who can read the message, before it goes out. A Home that can't say so posts nothing from here. */
function SnapshotReaders({ audience, viewerAccountId, onRetry }: Readonly<{ audience: DiscussionReviewedAudience; viewerAccountId: string; onRetry: () => void }>) {
    if (audience.status === 'loading') return null;
    return audience.status === 'ready'
        ? <SurfaceStateCard testID="page-snapshot.readers" size="line" kind="empty" iconName="eye" accessibilitySemantics="status"
            title={describeDiscussionAudience(audience.preview, viewerAccountId)}
            reason={audience.preview.homeReadable ? t('session.collaboration.discussion.reviewedAudience.homeReadable') : undefined} />
        : <SurfaceStateCard testID="page-snapshot.readers-unavailable" size="line" kind="warning" accessibilitySemantics="status"
            title={t('session.collaboration.discussion.reviewedAudience.unavailable')}
            action={{ testID: 'page-snapshot.readers-retry', label: t('common.retry'), onPress: onRetry }} />;
}

function OnlyYouMark() {
    const { theme } = useUnistyles();
    return <Icon name="lock" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />;
}

const styles = StyleSheet.create(theme => ({
    place: { gap: theme.space.s6 },
}));
