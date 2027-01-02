import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatCalendarDate } from '@/utils/datetime/cachedIntlFormatters';
import { useDeviceType } from '@/utils/platform/responsive';

import { ConnectedFlags, type ConnectedFlagsView } from './ConnectedFlags';
import type { DeploymentChangeView, DeploymentClosedEnvironmentView, DeploymentVersionDraftView, DeploymentVersionView } from './deploymentVersionViews';
import { FLAG_PLACES, flagPlaceEffect, flagPosition, hasChosen } from './flagPlaces';
import { flagKeptEnvironments, flagPublishedAt, flagTidy } from './flagTidy';
import { FlagApps, flagAppName } from './FlagApps';
import { FlagPile } from './FlagPile';
import { servedChoice } from './servedChange';
import { ShareBar } from './ShareBar';
import { testWaits } from './testNow';
import { VersionNotes } from './VersionNotes';
import { VersionPicture } from './VersionPicture';
import { VersionsEmpty } from './VersionsEmpty';
import { MANY_VERSIONS, VersionsToolbar } from './VersionsToolbar';
import { audienceWords, changeTitle, countWord, offForWords, sentenceStart, versionTestHolds, versionValueWords } from './versionWords';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';

const COLUMN_PX = 132;
/** Room for what a flag can do now, at the end of its row. */
const ACTION_PX = 168;
const APP_PX = 130;
/** Of each kind so many are shown first. */
const FIRST_FLAGS = 5;

/** How many get it in one Environment: a bar for a share, two dots for people chosen by name. */
const AudienceBar = React.memo(function AudienceBar({ version, beside = false, fills = false }: Readonly<{ version: DeploymentVersionView | undefined; /** Its words stand beside it. */ beside?: boolean; /** It is as wide as the place it stands in. */ fills?: boolean }>) {
    if (!version) return <View style={fills ? null : styles.column} />;
    const chosenOnly = !version.off && version.audience.share === 0 && hasChosen(version.audience);
    const offFor = offForWords(version);
    const share = version.off ? 0 : version.audience.share;
    return (
        <View style={beside ? styles.barBeside : fills ? null : styles.column}>
            <ShareBar share={chosenOnly ? 'chosen' : share} />
            <Text variant="meta" style={[styles.who, beside ? styles.whoBeside : null]} numberOfLines={beside ? 1 : 2}>{audienceWords(version)}</Text>
            {offFor ? <Text variant="meta" style={styles.who} numberOfLines={1}>{t('visitorVersions.offFor', { who: offFor })}</Text> : null}
        </View>
    );
});

type FlagState = 'nobody' | 'some' | 'everybody' | 'test';
/** Where a flag stands in a long list. */
type FlagSection = 'waits' | 'run' | 'nobody' | 'everybody' | 'stays' | 'removable' | 'unchanged';
const SECTIONS: readonly FlagSection[] = ['waits', 'run', 'nobody', 'everybody', 'stays', 'removable', 'unchanged'];

function sectionTitle(section: FlagSection): string {
    switch (section) {
        case 'waits': return t('visitorVersions.waitsForYou');
        case 'run': return t('visitorVersions.someSeeIt');
        case 'nobody': return t('visitorVersions.nobodySeesIt');
        case 'everybody': return t('visitorVersions.everybodySeesIt');
        case 'stays': return t('visitorVersions.staysOnPurpose');
        case 'removable': return t('visitorVersions.canGoShort');
        case 'unchanged': return t('visitorVersions.unchangedShort');
    }
}

/** What a flag is in the Environment people use: the last one, Production where there is one. */
function shownVersion(change: DeploymentChangeView): DeploymentVersionView | undefined {
    return change.environments.find((version) => version.production) ?? change.environments.at(-1);
}

function flagState(version: DeploymentVersionView | undefined): FlagState {
    if (!version) return 'nobody';
    if (versionTestHolds(version)) return 'test';
    const position = flagPosition(version);
    return position === 0 ? 'nobody' : position >= FLAG_PLACES.length - 1 ? 'everybody' : 'some';
}

const NO_CLOSED: readonly DeploymentClosedEnvironmentView[] = [];
const NO_DRAFTS: readonly DeploymentVersionDraftView[] = [];

/** A change that has only words so far: a page that isn't there yet, and what it is about. */
const DraftRow = React.memo(function DraftRow({ draft, phone, onOpen }: Readonly<{ draft: DeploymentVersionDraftView; phone: boolean; onOpen: (key: string, environmentId: string) => void }>) {
    const { key, environmentId, environmentName, sentence, choices } = draft;
    const names = choices.slice(1).flatMap((choice) => choice.name ? [choice] : []).slice(0, 2);
    return (
        <Pressable testID={`visitor-flags.draft.${key}.${environmentId}`} accessibilityRole="button" accessibilityLabel={`${changeTitle(draft)}. ${t('visitorVersions.notPublished')}. ${environmentName}`}
            onPress={() => onOpen(key, environmentId)} style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.row, phone ? styles.rowPhone : null, hovered ? styles.rowHovered : null]}>
            <View style={phone ? styles.picturePhone : styles.picture}><View style={styles.unmade}>
                {names.map((choice) => <Text key={choice.id} variant="meta" style={styles.unmadeWords} numberOfLines={1}>{choice.name}</Text>)}
            </View></View>
            <View style={styles.main}><View style={styles.words}>
                <Text variant="heading" emphasis="semiBold" style={styles.name} numberOfLines={2}>{changeTitle(draft)}</Text>
                {sentence ? <Text variant="body" style={styles.sentence} numberOfLines={2}>{sentence}</Text> : null}
                <Text variant="meta" style={styles.sentence}>{`${t('visitorVersions.notPublished')} · ${environmentName}`}</Text>
            </View></View>
        </Pressable>
    );
});

/** All flags of one app, with who gets each in every Environment. */
export const DeploymentFlagsView = React.memo(function DeploymentFlagsView({ changes, drafts = NO_DRAFTS, nowMs, closedEnvironments = NO_CLOSED, complete = closedEnvironments.length === 0, visible, onOpen, onOpenDraft, onNew, onRemoveFromCode, onAskAgent, onSetUpGroups, connected = null }: Readonly<{
    changes: readonly DeploymentChangeView[];
    /** Changes with private words only. */
    drafts?: readonly DeploymentVersionDraftView[];
    nowMs: number;
    closedEnvironments?: readonly DeploymentClosedEnvironmentView[];
    /** Every Environment of the app was read. */
    complete?: boolean;
    visible: boolean;
    onOpen: (key: string) => void;
    onOpenDraft?: (key: string, environmentId: string) => void;
    onNew?: () => void;
    /** Several flags whose old code nobody needs any more. */
    onRemoveFromCode?: (keys: readonly string[]) => void;
    onAskAgent?: (keys: readonly string[]) => void;
    /** Lets the app tell the Home who is signed in and which groups they are in. */
    onSetUpGroups?: () => void;
    /** The flags of the PostHog project chosen for one Environment. */
    connected?: ConnectedFlagsView | null;
}>) {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const environments = React.useMemo(() => {
        const found = new Map<string, { id: string; name: string; production: boolean }>();
        for (const change of changes) for (const version of change.environments) {
            found.set(version.environmentId, { id: version.environmentId, name: version.environmentName, production: version.production });
        }
        for (const closed of closedEnvironments) {
            found.set(closed.environmentId, { id: closed.environmentId, name: closed.environmentName, production: closed.production });
        }
        if (connected && !found.has(connected.environment.id)) found.set(connected.environment.id, connected.environment);
        return [...found.values()].sort((a, b) => Number(a.production) - Number(b.production));
    }, [changes, closedEnvironments, connected]);
    const [query, setQuery] = React.useState('');
    const [state, setState] = React.useState<string | null>(null);
    const [person, setPerson] = React.useState<string | null>(null);
    const [app, setApp] = React.useState<string | null>(null);
    const [whole, setWhole] = React.useState<ReadonlySet<string>>(() => new Set());
    const sectionOf = React.useCallback((change: DeploymentChangeView): FlagSection => {
        if (change.environments.some((version) => testWaits(version.test))) return 'waits';
        if (flagKeptEnvironments(change).length > 0) return 'stays';
        const seenBy = flagState(shownVersion(change));
        return flagTidy(change, nowMs, complete) ?? (seenBy === 'nobody' || seenBy === 'everybody' ? seenBy : 'run');
    }, [complete, nowMs]);
    const people = React.useMemo(() => [...new Set(changes.flatMap((change) => shownVersion(change)?.changedByName ?? []))].sort((a, b) => a.localeCompare(b)), [changes]);
    const apps = React.useMemo(() => [...new Set(changes.flatMap((change) => shownVersion(change)?.askedBy ?? []))], [changes]);
    const found = React.useMemo(() => {
        const wanted = query.trim().toLocaleLowerCase();
        return changes.filter((change) => {
            const version = shownVersion(change);
            const words = [changeTitle(change), change.key, change.sentence, ...(version?.choices.flatMap((choice) => [choice.name, versionValueWords(choice)]) ?? [])].filter(Boolean).join(' ').toLocaleLowerCase();
            return words.includes(wanted) && (state === null || sectionOf(change) === state) && (person === null || version?.changedByName === person) && (app === null || (version?.askedBy ?? []).some((kind) => kind === app));
        });
    }, [app, changes, person, query, sectionOf, state]);
    // Nobody gets a draft yet, so it leaves with every other choice about who sees it.
    const foundDrafts = !onOpenDraft || person !== null || app !== null || (state !== null && state !== 'nobody') ? NO_DRAFTS
        : drafts.filter((draft) => [changeTitle(draft), draft.key, draft.sentence, ...draft.choices.map((choice) => choice.name)].filter(Boolean).join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
    if (changes.length === 0 && drafts.length === 0 && !connected) {
        return <VersionsEmpty kind="flags" visible={visible} />;
    }
    const many = changes.length >= MANY_VERSIONS;
    const bars = (change: DeploymentChangeView) => environments.map((environment) => {
        const version = change.environments.find((candidate) => candidate.environmentId === environment.id);
        return (
            <View key={environment.id} style={phone ? styles.phoneColumn : version ? styles.barColumn : null}>
                {phone ? <Text variant="meta" style={styles.head} numberOfLines={1}>{environment.name}</Text> : null}
                {!version && closedEnvironments.some((candidate) => candidate.environmentId === environment.id)
                    ? <View style={[styles.closed, phone ? null : styles.column]}><Icon name="lock" size={14} color={theme.colors.text.secondary} /><Text variant="body" style={styles.head} numberOfLines={1}>{t('visitorVersions.closedShort')}</Text></View>
                    : <AudienceBar version={version} fills={phone} />}
            </View>
        );
    });
    const day = (atMs: number) => formatCalendarDate(new Date(atMs), undefined, nowMs);
    const row = (change: DeploymentChangeView, { waits = false, section = null }: Readonly<{ waits?: boolean; section?: FlagSection | null }> = {}) => {
        const latest = shownVersion(change);
        const tidy = flagTidy(change, nowMs, complete);
        const shown = latest && servedChoice(latest);
        const next = waits && latest ? FLAG_PLACES.find((place, index) => index > flagPosition(latest) && place !== 'us') : undefined;
        const removes = tidy === 'removable' && onRemoveFromCode && section === null;
        const action = next && latest ? <RoundButton testID={`visitor-flags.${change.key}.next`} size="small" display="secondary" title={latest.test ? t('visitorVersions.openTest') : flagPlaceEffect(next, latest.audience).button} onPress={() => onOpen(change.key)} />
            : removes ? <RoundButton testID={`visitor-flags.${change.key}.remove`} size="small" display="secondary" title={t('visitorVersions.removeFromCode')} onPress={() => onRemoveFromCode([change.key])} /> : null;
        const settled = section === 'removable' || section === 'unchanged';
        const line = settled && latest ? t(section === 'removable' && flagState(latest) === 'everybody' ? 'visitorVersions.hasItSince' : 'visitorVersions.asItIsSince', { when: day(flagPublishedAt(change)) })
            : removes && latest && flagState(latest) === 'everybody' ? t('visitorVersions.everybodySince', { when: day(latest.publishedAtMs ?? latest.changedAtMs) }) : change.sentence;
        return (
            <View key={change.key} style={[styles.row, phone ? styles.rowPhone : many ? styles.rowMany : null]}>
                <Pressable testID={`visitor-flags.${change.key}`} accessibilityRole="button"
                    accessibilityLabel={[changeTitle(change), ...(many ? [...(latest?.askedBy ?? []).map(flagAppName), latest?.changedByName ?? []].flat() : []), ...change.environments.map((version) => `${version.environmentName}: ${audienceWords(version)}`)].join('. ')}
                    onPress={() => onOpen(change.key)}
                    style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.press, hovered ? styles.rowHovered : null]} />
                <View pointerEvents="none" style={phone || many ? styles.picturePhone : styles.picture}>{shown ? <VersionPicture version={shown} page /> : null}</View>
                <View pointerEvents="box-none" style={styles.main}>
                    <View pointerEvents="none" style={styles.words}>
                        <Text variant="heading" emphasis="semiBold" style={styles.name} numberOfLines={2}>{changeTitle(change)}</Text>
                        {line ? <Text variant="body" style={styles.sentence} numberOfLines={2}>{line}</Text> : null}
                        {many && phone && latest ? <><FlagApps version={latest} line /><AudienceBar version={latest} beside /></> : phone ? <View style={styles.phoneBars}>{bars(change)}</View> : null}
                    </View>
                    {phone && action ? <View style={styles.next}>{action}</View> : null}
                </View>
                {phone ? null : many ? <View pointerEvents="none" style={styles.bars}><View style={styles.app}>{latest ? <FlagApps version={latest} /> : null}</View><AudienceBar version={latest} /></View> : <View pointerEvents="none" style={styles.bars}>{bars(change)}</View>}
                {phone ? null : <View pointerEvents="box-none" style={styles.action}>{action}</View>}
            </View>
        );
    };
    // Few flags each carry their own button; many of them stand in sections, and those that can go together in a pile.
    const inSection = (section: FlagSection) => found.filter((change) => sectionOf(change) === section);
    const waiting = inSection('waits');
    const narrowed = query.trim() !== '' || state !== null || person !== null || app !== null;
    const piled = many && !narrowed;
    // The filters ask for what only one's own flags know; the words find a flag of PostHog by its name too.
    const wanted = query.trim().toLocaleLowerCase();
    const named = connected && wanted ? connected.read.rows.filter((row) => row.title.toLocaleLowerCase().includes(wanted)) : null;
    const listed = !connected || state !== null || person !== null || app !== null || named?.length === 0 ? null
        : named ? { ...connected, read: { ...connected.read, rows: named } } : connected;
    const removable = piled ? inSection('removable') : [], unchanged = piled ? inSection('unchanged') : [];
    const sections: readonly Readonly<{ id: FlagSection | 'all'; rows: readonly DeploymentChangeView[] }>[] = many
        ? SECTIONS.filter((section) => section !== 'waits' && (narrowed || (section !== 'removable' && section !== 'unchanged'))).map((id) => ({ id, rows: inSection(id) }))
        : [{ id: 'all', rows: found.filter((change) => !waiting.includes(change)) }];
    const everybodyHas = removable.every((change) => flagState(shownVersion(change)) === 'everybody');
    const count = (flags: readonly unknown[]) => countWord(flags.length);
    const pictures = (flags: readonly DeploymentChangeView[]) => flags.flatMap((change) => {
        const version = shownVersion(change);
        return (version && servedChoice(version)) ?? [];
    });
    const head = (title: string, count: number, waits = false) => !many ? null : (
        <View style={styles.groupHead} accessibilityRole="header">
            {waits ? <View style={styles.waits} /> : null}
            <Text variant="label" emphasis="semiBold" style={styles.title}>{title}</Text>
            <Text variant="label" style={styles.sentence}>{count}</Text>
        </View>
    );
    return (
        <ItemList testID="visitor-flags" pageColumn="wide">
            <PageHeader title={t('visitorVersions.flags')} {...(phone ? {} : { alwaysShowTitle: true, actionsPlacement: 'page' as const, description: t('visitorVersions.flagsPurpose') })}
                {...(onNew ? { primaryAction: { title: t('visitorVersions.newFlag'), icon: 'plus', testID: 'visitor-flags.new', onPress: onNew } } : {})} />
            <ItemGroup surface="none" header="none"><BareSectionContent>
                <View style={styles.list}>
                    {many ? <VersionsToolbar testID="visitor-flags" query={query} onQueryChange={setQuery} placeholder={t('visitorVersions.searchFlags')} anyLabel={t('visitorVersions.all')} filters={[
                        { id: 'state', title: t('visitorVersions.filterState'), value: state, onChange: setState, choices: SECTIONS.map((id) => ({ id, title: sectionTitle(id) })) },
                        { id: 'app', title: t('visitorVersions.filterApp'), value: app, onChange: setApp, choices: apps.map((id) => ({ id, title: flagAppName(id) })) },
                        { id: 'person', title: t('visitorVersions.filterPerson'), value: person, onChange: setPerson, choices: people.map((name) => ({ id: name, title: name })) },
                    ]} /> : null}
                    {changes.length + drafts.length > 0 && found.length + foundDrafts.length === 0 && !(narrowed && listed?.read.rows.length) ? <EmptyState testID="visitor-flags.none" layout="centered" title={t('visitorVersions.noFlagFound')}
                        primaryAction={{ label: t('visitorVersions.showAllFlags'), onPress: () => { setQuery(''); setState(null); setPerson(null); setApp(null); } }} /> : null}
                    {phone || many || (found.length === 0 && !connected?.read.rows.length) ? null : (
                        <View style={styles.heads}>
                            {environments.map((environment) => <Text key={environment.id} variant="body" style={[styles.head, styles.column]} numberOfLines={1}>{environment.name === environment.id ? '' : environment.name}</Text>)}
                        </View>
                    )}
                    {waiting.length > 0 ? <View style={styles.group}>{head(t('visitorVersions.waitsForYou'), waiting.length, true)}{waiting.map((change) => row(change, { waits: true, section: 'waits' }))}</View> : null}
                    {removable.length > 0 || unchanged.length > 0 ? (
                        <View style={[styles.group, styles.piles]}>
                            {removable.length > 0 ? <FlagPile testID="visitor-flags.removable" phone={phone} title={removable.length === 1 ? t('visitorVersions.canGoOne') : sentenceStart(t('visitorVersions.canGo', { count: count(removable) }))}
                                body={t(!everybodyHas ? 'visitorVersions.canGoBody' : removable.length === 1 ? 'visitorVersions.canGoLongOne' : 'visitorVersions.canGoLong')} pictures={pictures(removable)}
                                action={onRemoveFromCode ? { title: removable.length === 1 ? t('visitorVersions.removeOne') : t('visitorVersions.removeAll', { count: count(removable) }), onPress: () => onRemoveFromCode(removable.map((change) => change.key)) } : null}>{removable.map((change) => row(change, { section: 'removable' }))}</FlagPile> : null}
                            {unchanged.length > 0 ? <FlagPile testID="visitor-flags.unchanged" phone={phone} title={unchanged.length === 1 ? t('visitorVersions.unchangedOne') : sentenceStart(t('visitorVersions.unchanged', { count: count(unchanged) }))}
                                body={t('visitorVersions.leftSince', { when: day(Math.max(...unchanged.map(flagPublishedAt))) })} pictures={pictures(unchanged)}
                                action={onAskAgent ? { title: t('visitorVersions.askAgent'), onPress: () => onAskAgent(unchanged.map((change) => change.key)) } : null}>{unchanged.map((change) => row(change, { section: 'unchanged' }))}</FlagPile> : null}
                        </View>
                    ) : null}
                    {onOpenDraft && foundDrafts.length > 0 ? <View style={styles.group}>{head(t('visitorVersions.notPublished'), foundDrafts.length)}{foundDrafts.map((draft) => <DraftRow key={`${draft.environmentId}:${draft.key}`} draft={draft} phone={phone} onOpen={onOpenDraft} />)}</View> : null}
                    {sections.map(({ id, rows }) => {
                        if (rows.length === 0) return null;
                        // One more than fits is shown rather than counted.
                        const cut = many && !narrowed && !whole.has(id) && rows.length > FIRST_FLAGS + 1;
                        return <View key={id} style={styles.group}>
                            {id === 'all' ? null : head(sectionTitle(id), rows.length)}
                            {(cut ? rows.slice(0, FIRST_FLAGS) : rows).map((change) => row(change, id === 'all' ? {} : { section: id }))}
                            {cut ? <View style={styles.all}><TextLinkButton testID={`visitor-flags.all.${id}`} label={t('visitorVersions.showAllCount', { count: rows.length })} onPress={() => setWhole((was) => new Set(was).add(id))} /></View> : null}
                        </View>;
                    })}
                    {listed ? <ConnectedFlags connected={listed} environments={environments} phone={phone} mayChange={onNew !== undefined} columnPx={COLUMN_PX} appPx={many ? APP_PX : null} actionPx={ACTION_PX} /> : null}
                    <View style={styles.notes}><VersionNotes notes={[
                        { id: 'protects', icon: 'info', text: t('visitorVersions.flagsProtect') },
                        ...(onSetUpGroups ? [{ id: 'groups', icon: 'users' as const, text: t('visitorVersions.appGroupsLine'), action: { label: t('visitorVersions.appGroupsSetUp'), onPress: onSetUpGroups } }] : []),
                    ]} /></View>
                </View>
            </BareSectionContent></ItemGroup>
        </ItemList>
    );
});

const styles = StyleSheet.create((theme) => ({
    list: { paddingTop: theme.space.s16, paddingBottom: theme.space.s40 },
    group: { marginBottom: theme.space.s16 },
    groupHead: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, marginTop: theme.space.s8, marginBottom: theme.space.s4 },
    waits: { width: 7, height: 7, borderRadius: 4, backgroundColor: theme.colors.state.warning.foreground },
    piles: { gap: theme.space.s10 },
    // The bars of one row stay level, however many lines their words take.
    barColumn: { alignSelf: 'flex-start' },
    closed: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    heads: { flexDirection: 'row', justifyContent: 'flex-end', gap: theme.space.s20, paddingRight: ACTION_PX + 20 },
    head: { color: theme.colors.text.secondary },
    column: { width: COLUMN_PX },
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s20, paddingVertical: theme.space.s14, borderRadius: theme.borderRadius.lg },
    press: { ...StyleSheet.absoluteFill, borderRadius: theme.borderRadius.lg },
    bars: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s20 },
    words: { gap: theme.space.s2 },
    next: { flexDirection: 'row' },
    action: { width: ACTION_PX, flexDirection: 'row', justifyContent: 'flex-end' },
    rowPhone: { alignItems: 'flex-start', gap: theme.space.s14 },
    rowHovered: { backgroundColor: theme.colors.surface.hover },
    picture: { width: 124 },
    picturePhone: { width: 92 },
    unmade: { aspectRatio: 320 / 236, alignItems: 'center', justifyContent: 'center', padding: theme.space.s8, borderRadius: theme.borderRadius.lg, borderWidth: 1, borderStyle: 'dashed', borderColor: theme.colors.border.default },
    unmadeWords: { color: theme.colors.text.secondary, textAlign: 'center' },
    main: { flex: 1, minWidth: 0, gap: theme.space.s8 },
    title: { color: theme.colors.text.primary },
    name: { color: theme.colors.text.primary, fontSize: 16, lineHeight: 22, letterSpacing: -0.2 },
    sentence: { color: theme.colors.text.secondary },
    phoneBars: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s12, marginTop: theme.space.s8 },
    phoneColumn: { gap: theme.space.s4, flexGrow: 1, flexBasis: 100 },
    rowMany: { paddingVertical: theme.space.s8 },
    app: { width: APP_PX },
    barBeside: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, marginTop: theme.space.s4 },
    whoBeside: { marginTop: 0, flexShrink: 1 },
    all: { alignItems: 'flex-start', paddingLeft: 92 + theme.space.s14, paddingVertical: theme.space.s8 },
    who: { color: theme.colors.text.secondary, marginTop: theme.space.s6 },
    notes: { marginTop: theme.space.s24 },
}));
