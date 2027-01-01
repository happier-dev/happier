import * as React from 'react';
import { View } from 'react-native';
import { HappierBodyEdgeContext, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { reachesOnlyAccount, useDiscussionReviewedAudience } from '@/components/discussions/discussionAudience';
import { DiscussionAudienceLine } from '@/components/discussions/DiscussionAudienceLine';
import { discussionFailureLabel, readersWithoutKeyLabel } from '@/components/discussions/discussionFailureLabel';
import { DiscussionRowMark, readDiscussionRowSecondLine } from '@/components/discussions/discussionRowContent';
import { describeCopyClosedTo, useCopyReaders, withWhatTheyDo } from '@/components/discussions/useCopyReaders';
import { useWritableDiscussions } from '@/components/discussions/useWritableDiscussions';
import { usePluginUiPeopleDirectory } from '@/components/plugins/surfaces/usePluginUiPeopleDirectory';
import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { Avatar } from '@/components/ui/avatar/Avatar';
import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { FlowSelectField } from '@/components/ui/forms/dropdown/FlowSelectField';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { createDiscussionEditionPost, createPersonEditionPost, readPersonAudience, type TaskReturnEdition } from '@/sync/ops/discussions/returnTaskEdition';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import { documentShareRefusal } from './documentShareRefusal';

const NOWHERE = 'only-you';
const PEOPLE_MORE = 'people:more';
const PEOPLE_RETRY = 'people:retry';
const personRow = (accountId: string) => `person:${accountId}`;
/** The menu asks for a search only once its rows no longer fit at a glance. */
const SEARCH_FROM = 8;
const PERSON_MARK_PX = 20;

/** `handle`: said after the name where two people share it. */
type Somebody = Readonly<{ accountId: string; name: string; handle: string | null }>;
type Place = Readonly<{ kind: 'discussion'; title: string }> | (Somebody & Readonly<{ kind: 'person' }>);

/** What a window says about its own choice of a place. */
type CopyPlaceWords = Readonly<{
    testID: string;
    label: string;
    /** The first choice, where the copy goes to no Discussion and nobody gets a message. */
    nowhere: Readonly<{ title: string; subtitle?: string; icon: IconName }>;
    /** An earlier press may have delivered it. */
    mayHaveArrived: string;
}>;

/**
 * Where a copy of one version goes: nowhere, into one of the person's own Discussions, or to one person as a message. A
 * Discussion is posted to with the people the window showed, on the same road a Task's result takes.
 */
export function useCopyPlace(account: ServerAccountScope, { testID, label, nowhere, mayHaveArrived }: CopyPlaceWords) {
    const { scope, repository, discussions } = useWritableDiscussions(account);
    const [query, setQuery] = React.useState('');
    // A message to somebody starts a Discussion, so nobody is offered where this Home has none.
    const directory = usePluginUiPeopleDirectory({ scope: account, enabled: repository !== null, query });
    const people = React.useMemo(() => directory.people.filter(somebody => somebody.accountId !== account.accountId).map(({ accountId, name, handle }, _, all): Somebody =>
        ({ accountId, name, handle: handle && all.filter(other => other.name === name).length > 1 ? handle : null })), [account.accountId, directory.people]);
    const [selectedId, setSelectedId] = React.useState<string | null>(null);
    // Kept as they were chosen: a search lists other people.
    const [person, setPerson] = React.useState<Somebody | null>(null);
    const chosen = discussions.find(row => row.id === selectedId) ?? null;
    const discussionId = chosen?.id ?? null;

    // One person is read the same way: who a Discussion with only them reaches, before it is there.
    const readAudience = React.useCallback(async (signal: AbortSignal) => {
        if (person && scope) return { kind: 'succeeded' as const, value: await readPersonAudience(scope, person, signal) };
        return repository && discussionId ? await repository.participants(discussionId, signal, true) : null;
    }, [discussionId, person, repository, scope]);
    const at = person ? personRow(person.accountId) : discussionId;
    const subject = scope && at ? JSON.stringify([scope.serverId, scope.accountId, at]) : null;
    const { audience, retry } = useDiscussionReviewedAudience({ subject, readAudience, requirePreview: true });
    const discussionMode = useAccountEncryptionMode({ binding: useServerCredentialAccountScopeBinding(account.serverId).binding, enabled: chosen !== null });
    // For one person the audience read asked for the mode already, and its Retry asks again.
    const accountMode = !person ? discussionMode : audience.status !== 'ready' ? null : audience.preview.homeReadable ? 'plain' : 'e2ee';
    // They get the copy too, and the window says before anything goes out who can't open it.
    const { readers, readiness, closedTo, unsaid } = useCopyReaders(account, audience);
    const nobodyOpens = closedTo.size > 0 && closedTo.size === readers.length;
    const [problem, setProblem] = React.useState<Readonly<{ reason: string; others: string | null }> | null>(null);
    // Where people can open a copy although its message isn't there. That stays so until the window closes, wherever the next one goes.
    const [openIn, setOpenIn] = React.useState<OpenPlaces>(new Map());
    const { retry: retryPeople, continuation } = directory;
    const select = (id: string) => {
        if (id === PEOPLE_RETRY) return retryPeople();
        if (id === PEOPLE_MORE) return continuation?.load();
        setProblem(null);
        setPerson(people.find(somebody => personRow(somebody.accountId) === id) ?? null);
        setSelectedId(discussions.some(row => row.id === id) ? id : null);
    };

    const title = chosen?.title?.trim() ?? null;
    const place = React.useMemo((): Place | null => person ? { kind: 'person', ...person } : title ? { kind: 'discussion', title } : null, [person, title]);
    // One post for each place, so a second press there goes on with the copy it made.
    const posts = React.useRef(new Map<string, ReturnType<typeof createDiscussionEditionPost>>());
    const messages = React.useRef(new Map<string, ReturnType<typeof createPersonEditionPost>>());
    const post = React.useCallback(async (edition: Omit<TaskReturnEdition, 'copyId'>, prepare?: () => Promise<void>): Promise<Readonly<{ kind: 'posted'; discussionId: string }> | Readonly<{ kind: 'failed'; message: string }>> => {
        const failed = { kind: 'failed', message: t('keptPages.failed') } as const;
        if (!place || !at || !scope || audience.status !== 'ready') return failed;
        const key = JSON.stringify([edition.artifactId, at]);
        let result: Awaited<ReturnType<ReturnType<typeof createPersonEditionPost>>>;
        if (place.kind === 'person') {
            const send = messages.current.get(key) ?? createPersonEditionPost({ scope, person: place, edition });
            messages.current.set(key, send);
            setProblem(null);
            result = await send({ prepare });
        } else {
            if (!repository || !discussionId) return failed;
            const send = posts.current.get(key) ?? createDiscussionEditionPost({ scope, discussionId, edition });
            posts.current.set(key, send);
            setProblem(null);
            result = await send({ shown: audience.roster, reviewedAudience: audience.receipt, prepare,
                // Anybody else who holds no key at the press stops the post.
                closedTo,
                readCurrent: () => repository.participants(discussionId, undefined, true, audience.receipt) });
        }
        if (result.kind === 'posted') return result;
        const code = result.failure.errorCode;
        const label = result.withoutKey ? readersWithoutKeyLabel(result.withoutKey) : documentShareRefusal(code, result.reader) ?? discussionFailureLabel(code);
        // Other sentences follow it, and some of these labels are written without an end.
        const stopped = /[.!?\u3002]$/.test(label) ? label : `${label}${t('errors.sentenceEnd')}`;
        // Whether to write some other way depends on it, so a later refusal doesn't hide it.
        const reason = result.mayHaveArrived && code !== 'outcome_unknown' ? `${stopped} ${mayHaveArrived}` : stopped;
        // Next to somebody who was refused, the ones who have it are the others.
        const others = result.shared === true && result.reader && place.kind === 'discussion' ? t('keptPages.snapshotOthersOpen', { title: place.title }) : null;
        setProblem({ reason, others });
        const { shared } = result;
        if (shared) setOpenIn(places => places.get(at)?.opened === true ? places : new Map(places).set(at, { place, opened: shared }));
        // Who can read it now has to be seen before the next press.
        if (code === 'discussion_audience_changed' || result.withoutKey) retry();
        return { kind: 'failed', message: [reason, others ?? (shared ? openCopyLabel(new Map([[at, { place, opened: shared }]])) : null)].filter(Boolean).join(' ') };
    }, [at, audience, closedTo, discussionId, mayHaveArrived, place, repository, retry, scope]);

    const { title: nowhereTitle, subtitle: nowhereSubtitle, icon: nowhereIcon } = nowhere;
    const items = React.useMemo((): readonly DropdownMenuItem[] => [
        { id: NOWHERE, title: nowhereTitle, ...(nowhereSubtitle ? { subtitle: nowhereSubtitle } : {}), icon: <PlaceMark name={nowhereIcon} /> },
        ...discussions.map((row): DropdownMenuItem => ({ id: row.id, title: row.title!.trim(), subtitle: readDiscussionRowSecondLine(row, account), subtitleLines: 1,
            icon: <DiscussionRowMark discussion={row} viewerScope={account} showKindMark slotSize={PERSON_MARK_PX} markSize={16} /> })),
        ...people.map((somebody): DropdownMenuItem => ({ id: personRow(somebody.accountId), title: t('keptPages.snapshotMessageTo', { name: somebody.name }),
            subtitle: joinHappierFacts(t('keptPages.snapshotOnly', { name: somebody.name }), somebody.handle), subtitleLines: 1,
            icon: <Avatar id={somebody.accountId} size={PERSON_MARK_PX} /> })),
        ...(directory.status === 'failed' ? [{ id: PEOPLE_RETRY, title: t('keptPages.snapshotPeopleFailed'), subtitle: t('common.retry'),
            icon: <PlaceMark name="warning" />, keepMenuOpen: true, keepWhileSearching: true as const }]
            : continuation ? [{ id: PEOPLE_MORE, title: continuation.label, disabled: continuation.loading, keepMenuOpen: true, keepWhileSearching: true as const }]
                : directory.status === 'loading' ? [{ id: 'people:loading', title: t('common.loading'), disabled: true, keepWhileSearching: true as const }] : []),
    ], [account, continuation, directory.status, discussions, nowhereIcon, nowhereSubtitle, nowhereTitle, people]);
    // Nothing to choose from: there is no field. Once offered, the choice stays while a search lists others.
    const [offered, setOffered] = React.useState(false);
    if (!offered && (discussions.length > 0 || people.length > 0 || directory.status === 'failed')) setOffered(true);
    // The window's foot names this person as the only one who sees it. What is left to say is whether the Home can read it too.
    const namedBelow = person !== null && audience.status === 'ready' && reachesOnlyAccount(audience.preview, account.accountId, person.accountId, audience.cannotOpen);
    const closedSaid = !place || audience.status !== 'ready' ? null
        : nobodyOpens ? withWhatTheyDo(place.kind === 'person' ? t('keptPages.snapshotPersonCantOpen', { name: place.name }) : t('keptPages.snapshotNobodyOpens', { title: place.title }), unsaid)
            : describeCopyClosedTo(unsaid);
    /** Everybody there, or the one person, can open it for certain. Of an encrypted Account's copy that takes an answer about each person's key. */
    const everybody = place !== null && audience.status === 'ready' && !audience.preview.includesFutureTeamMembers
        && closedTo.size === 0 && (accountMode === 'plain' || accountMode === 'e2ee' && readers.every(({ key }) => readiness.get(key)?.readyCount === 1));
    return {
        /** The Discussion or the person chosen, or null when it goes nowhere from here. */
        place,
        /** Who sees what goes there. */
        reach: place === null ? null : place.kind === 'person' ? t(everybody ? 'keptPages.snapshotOnlySees' : 'keptPages.snapshotGoesOnlyTo', { name: place.name })
            : t(everybody ? 'keptPages.snapshotEverybody' : 'keptPages.snapshotGoesTo', { title: place.title }),
        ready: place === null || audience.status === 'ready' && !nobodyOpens,
        /** Nobody there could open it, so it goes nowhere. */
        nobodyOpens,
        problem: problem?.reason ?? null,
        openAlready: problem?.others ?? openCopyLabel(openIn),
        /** Something about who reads it stands under the field; other words, when more is known. */
        readersSaid: closedSaid ?? (place !== null && audience.status !== 'loading' && !(namedBelow && !audience.preview.homeReadable && audience.cannotOpen.length === 0)),
        post,
        field: !offered ? null : <View style={styles.place}>
            <FlowSelectField testID={`${testID}.where`} label={label} items={items}
                selectedId={person ? personRow(person.accountId) : discussionId ?? NOWHERE}
                value={person ? t('keptPages.snapshotMessageTo', { name: person.name }) : title ?? nowhereTitle} fact={person?.handle}
                search={discussions.length + people.length >= SEARCH_FROM || continuation !== undefined || query !== ''}
                searchControl={{ value: query, onValueChange: setQuery }} onSelect={select} />
            {place === null ? null
                : <HappierBodyEdgeContext.Provider value>
                    <DiscussionAudienceLine testID={`${testID}.readers`} audience={audience} viewerAccountId={account.accountId} onRetry={retry} readersSaid={namedBelow} />
                </HappierBodyEdgeContext.Provider>}
            {closedSaid ? <Text testID={`${testID}.closedTo`} variant="body" style={styles.closed} accessibilityLiveRegion="polite">{closedSaid}</Text> : null}
        </View>,
    };
}

type OpenPlaces = ReadonlyMap<string, Readonly<{ place: Place; opened: true | 'perhaps' }>>;

/** Who can open a copy, and who only may because the answer was lost. */
function openCopyLabel(places: OpenPlaces): string | null {
    const named = (kind: Place['kind'], opened: true | 'perhaps') => [...places.values()].flatMap(({ place, opened: value }) =>
        place.kind !== kind || value !== opened ? [] : [place.kind === 'person' ? place.name : place.title]);
    const [discussions, maybeDiscussions, people, maybePeople] = [named('discussion', true), named('discussion', 'perhaps'), named('person', true), named('person', 'perhaps')];
    return [discussions.length > 0 ? t('keptPages.snapshotCopyWaits', { title: joinList(discussions) }) : null,
        maybeDiscussions.length > 0 ? t('keptPages.snapshotCopyMayWait', { title: joinList(maybeDiscussions) }) : null,
        people.length > 0 ? t('keptPages.snapshotPersonOpens', { count: people.length, names: joinList(people) }) : null,
        maybePeople.length > 0 ? t('keptPages.snapshotPersonMayOpen', { count: maybePeople.length, names: joinList(maybePeople) }) : null].filter(Boolean).join(' ') || null;
}

function PlaceMark({ name }: Readonly<{ name: IconName }>) {
    const { theme } = useUnistyles();
    return <Icon name={name} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />;
}

/**
 * Says what came of a copy on its way. The window can be closed meanwhile, also when a lost connection keeps an answer
 * away: then a failure is said outside. Once it is there, the window closes and the way to it stands outside.
 */
export function useCopyOutcome(onClose: () => void, onOpen: (href: string) => void) {
    const open = React.useRef(true);
    React.useEffect(() => { open.current = true; return () => { open.current = false; }; }, []);
    return React.useMemo(() => ({
        failed: (key: string, message: string) => { if (!open.current) publishPresentationNotice({ key, severity: 'error', message }); },
        done: (key: string, message: string, href: string) => {
            publishPresentationNotice({ key, severity: 'info', message, action: { label: t('common.open'), run: () => onOpen(href) } });
            onClose();
        },
    }), [onClose, onOpen]);
}

const styles = StyleSheet.create(theme => ({
    place: { gap: theme.space.s6 },
    closed: { color: theme.colors.text.secondary },
}));
