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
import { useDeviceType } from '@/utils/platform/responsive';

import type { DeploymentChangeView, DeploymentClosedEnvironmentView, DeploymentVersionDraftView, DeploymentVersionView } from './deploymentVersionViews';
import { FLAG_PLACES, flagPlaceEffect, flagPosition, hasChosen } from './flagPlaces';
import { flagQuietDays, flagTidy, type FlagTidy } from './flagTidy';
import { FlagPile } from './FlagPile';
import { servedChoice } from './servedChange';
import { ShareBar } from './ShareBar';
import { VersionNotes } from './VersionNotes';
import { VersionPicture } from './VersionPicture';
import { VersionsEmpty } from './VersionsEmpty';
import { MANY_VERSIONS, VersionsToolbar } from './VersionsToolbar';
import { audienceWords, changeTitle, offForWords, versionTestHolds, versionValueWords } from './versionWords';
import { RoundButton } from '@/components/ui/buttons/RoundButton';

const COLUMN_PX = 132;

/** How many get it in one Environment: a bar for a share, two dots for people chosen by name. */
const AudienceBar = React.memo(function AudienceBar({ version }: Readonly<{ version: DeploymentVersionView | undefined }>) {
    if (!version) return <View style={styles.column} />;
    const chosenOnly = !version.off && version.audience.share === 0 && hasChosen(version.audience);
    const offFor = offForWords(version);
    const share = version.off ? 0 : version.audience.share;
    return (
        <View style={styles.column}>
            <ShareBar share={chosenOnly ? 'chosen' : share} />
            <Text variant="meta" style={styles.who} numberOfLines={1}>{audienceWords(version)}</Text>
            {offFor ? <Text variant="meta" style={styles.who} numberOfLines={1}>{t('visitorVersions.offFor', { who: offFor })}</Text> : null}
        </View>
    );
});

type FlagState = 'nobody' | 'some' | 'everybody' | 'test';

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
    const { theme } = useUnistyles();
    const { key, environmentId, environmentName, sentence, choices } = draft;
    const names = choices.slice(1).flatMap((choice) => choice.name ? [choice] : []).slice(0, 2);
    return (
        <Pressable testID={`visitor-flags.draft.${key}.${environmentId}`} accessibilityRole="button" accessibilityLabel={`${changeTitle(draft)}. ${t('visitorVersions.notPublished')}. ${environmentName}`}
            onPress={() => onOpen(key, environmentId)} style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.row, phone ? styles.rowPhone : null, hovered ? styles.rowHovered : null]}>
            <View style={phone ? styles.picturePhone : styles.picture}><View style={[styles.unmade, phone ? styles.unmadePhone : null]}>
                {names.map((choice) => <Text key={choice.id} variant="meta" style={styles.unmadeWords} numberOfLines={1}>{choice.name}</Text>)}
            </View></View>
            <View style={styles.main}><View style={styles.words}>
                <Text variant="label" emphasis="semiBold" style={styles.title} numberOfLines={2}>{changeTitle(draft)}</Text>
                {sentence ? <Text variant="body" style={styles.sentence} numberOfLines={2}>{sentence}</Text> : null}
                <Text variant="meta" style={styles.sentence}>{environmentName}</Text>
            </View></View>
            {phone ? null : <Icon name="caret-right" size={14} color={theme.colors.text.secondary} />}
        </Pressable>
    );
});

/** All flags of one app, with who gets each in every Environment. */
export const DeploymentFlagsView = React.memo(function DeploymentFlagsView({ changes, drafts = NO_DRAFTS, nowMs, closedEnvironments = NO_CLOSED, complete = closedEnvironments.length === 0, visible, onOpen, onOpenDraft, onNew, onRemoveFromCode, onAskAgent, onSetUpGroups }: Readonly<{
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
        return [...found.values()].sort((a, b) => Number(a.production) - Number(b.production));
    }, [changes, closedEnvironments]);
    const [query, setQuery] = React.useState('');
    const [state, setState] = React.useState<string | null>(null);
    const [person, setPerson] = React.useState<string | null>(null);
    const people = React.useMemo(() => [...new Set(changes.flatMap((change) => shownVersion(change)?.changedByName ?? []))].sort((a, b) => a.localeCompare(b)), [changes]);
    const found = React.useMemo(() => {
        const wanted = query.trim().toLocaleLowerCase();
        return changes.filter((change) => {
            const version = shownVersion(change);
            const words = [changeTitle(change), change.key, change.sentence, ...(version?.choices.flatMap((choice) => [choice.name, versionValueWords(choice.value)]) ?? [])].filter(Boolean).join(' ').toLocaleLowerCase();
            return words.includes(wanted) && (state === null || flagState(version) === state) && (person === null || version?.changedByName === person);
        });
    }, [changes, person, query, state]);
    // Nobody gets a draft yet, so it leaves with every other choice about who sees it.
    const foundDrafts = !onOpenDraft || person !== null || (state !== null && state !== 'nobody') ? NO_DRAFTS
        : drafts.filter((draft) => [changeTitle(draft), draft.key, draft.sentence, ...draft.choices.map((choice) => choice.name)].filter(Boolean).join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
    if (changes.length === 0 && drafts.length === 0) {
        return <VersionsEmpty kind="flags" visible={visible} onNew={onNew} />;
    }
    const bars = (change: DeploymentChangeView) => environments.map((environment) => {
        const version = change.environments.find((candidate) => candidate.environmentId === environment.id);
        return (
            <View key={environment.id} style={phone ? styles.phoneColumn : null}>
                {phone ? <Text variant="meta" style={styles.head} numberOfLines={1}>{environment.name}</Text> : null}
                {!version && closedEnvironments.some((candidate) => candidate.environmentId === environment.id)
                    ? <View style={[styles.closed, phone ? null : styles.column]}><Icon name="lock" size={14} color={theme.colors.text.secondary} /><Text variant="body" style={styles.head} numberOfLines={1}>{t('visitorVersions.closedShort')}</Text></View>
                    : <AudienceBar version={version} />}
            </View>
        );
    });
    const row = (change: DeploymentChangeView, waits = false, quiet = false) => {
        const latest = shownVersion(change);
        const shown = latest && servedChoice(latest);
        const next = waits && latest ? FLAG_PLACES.find((place, index) => index > flagPosition(latest) && place !== 'chosen') : undefined;
        return (
            <View key={change.key} style={[styles.row, phone ? styles.rowPhone : null]}>
                <Pressable testID={`visitor-flags.${change.key}`} accessibilityRole="button"
                    accessibilityLabel={[changeTitle(change), ...change.environments.map((version) => `${version.environmentName}: ${audienceWords(version)}`)].join('. ')}
                    onPress={() => onOpen(change.key)}
                    style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.press, hovered ? styles.rowHovered : null]} />
                <View pointerEvents="none" style={phone ? styles.picturePhone : styles.picture}>{shown ? <VersionPicture version={shown} heightPx={phone ? 52 : 70} /> : null}</View>
                <View pointerEvents="box-none" style={styles.main}>
                    <View pointerEvents="none" style={styles.words}>
                        <Text variant="label" emphasis="semiBold" style={styles.title} numberOfLines={2}>{changeTitle(change)}</Text>
                        {quiet ? <Text variant="body" style={styles.sentence}>{t('visitorVersions.quietFor', { days: flagQuietDays(change, nowMs) })}</Text> : change.sentence ? <Text variant="body" style={styles.sentence} numberOfLines={2}>{change.sentence}</Text> : null}
                        {phone ? <View style={styles.phoneBars}>{bars(change)}</View> : null}
                    </View>
                    {next ? <View style={styles.next}><RoundButton testID={`visitor-flags.${change.key}.next`} size="small" display="secondary" title={latest?.test ? t('visitorVersions.openTest') : flagPlaceEffect(next).button} onPress={() => onOpen(change.key)} /></View> : null}
                </View>
                {phone ? null : <View pointerEvents="none" style={styles.bars}>{bars(change)}<Icon name="caret-right" size={14} color={theme.colors.text.secondary} /></View>}
            </View>
        );
    };
    const waiting = found.filter((change) => change.environments.some((version) => version.test?.state === 'decide'));
    const rest = found.filter((change) => !waiting.includes(change));
    const pile = (wanted: FlagTidy) => rest.filter((change) => flagTidy(change, nowMs, complete) === wanted);
    const removable = pile('removable'), unchanged = pile('unchanged');
    const some = rest.filter((change) => !removable.includes(change) && !unchanged.includes(change));
    const many = changes.length >= MANY_VERSIONS;
    const grouped = many || waiting.length > 0 || foundDrafts.length > 0;
    const of = (wanted: readonly FlagState[]) => some.filter((change) => wanted.includes(flagState(shownVersion(change))));
    const groups = grouped ? [
        { id: 'some', title: t('visitorVersions.someSeeIt'), rows: of(['some', 'test']) },
        { id: 'nobody', title: t('visitorVersions.nobodySeesIt'), rows: of(['nobody']) },
        { id: 'everybody', title: t('visitorVersions.everybodySeesIt'), rows: of(['everybody']) },
    ] : [{ id: 'all', title: null, rows: some }];
    const pictures = (flags: readonly DeploymentChangeView[]) => flags.flatMap((change) => {
        const version = shownVersion(change);
        return (version && servedChoice(version)) ?? [];
    });
    const head = (title: string, count: number, waits = false) => (
        <View style={styles.groupHead} accessibilityRole="header">
            {waits ? <View style={styles.waits} /> : null}
            <Text variant="label" emphasis="semiBold" style={styles.title}>{title}</Text>
            <Text variant="label" style={styles.sentence}>{count}</Text>
        </View>
    );
    return (
        <ItemList testID="visitor-flags" pageColumn="wide">
            <PageHeader title={t('visitorVersions.flags')} alwaysShowTitle description={t('visitorVersions.flagsPurpose')} actionsPlacement="page"
                {...(onNew ? { primaryAction: { title: t('visitorVersions.newFlag'), testID: 'visitor-flags.new', onPress: onNew } } : {})} />
            <ItemGroup surface="none" header="none"><BareSectionContent>
                <View style={styles.list}>
                    {many ? <VersionsToolbar testID="visitor-flags" query={query} onQueryChange={setQuery} placeholder={t('visitorVersions.searchFlags')} anyLabel={t('visitorVersions.all')} filters={[
                        { id: 'state', title: t('visitorVersions.filterState'), value: state, onChange: setState, choices: [
                            { id: 'nobody', title: t('visitorVersions.nobodySeesIt') }, { id: 'some', title: t('visitorVersions.someSeeIt') },
                            { id: 'everybody', title: t('visitorVersions.everybodySeesIt') }, { id: 'test', title: t('visitorVersions.inTest') }] },
                        { id: 'person', title: t('visitorVersions.filterPerson'), value: person, onChange: setPerson, choices: people.map((name) => ({ id: name, title: name })) },
                    ]} /> : null}
                    {found.length + foundDrafts.length === 0 ? <EmptyState testID="visitor-flags.none" layout="centered" title={t('visitorVersions.noFlagFound')}
                        primaryAction={{ label: t('visitorVersions.showAllFlags'), onPress: () => { setQuery(''); setState(null); setPerson(null); } }} /> : null}
                    {phone || found.length === 0 ? null : (
                        <View style={styles.heads}>
                            {environments.map((environment) => <Text key={environment.id} variant="body" style={[styles.head, styles.column]} numberOfLines={1}>{environment.name}</Text>)}
                        </View>
                    )}
                    {waiting.length > 0 ? <View style={styles.group}>{head(t('visitorVersions.waitsForYou'), waiting.length, true)}{waiting.map((change) => row(change, true))}</View> : null}
                    {removable.length > 0 || unchanged.length > 0 ? (
                        <View style={[styles.group, styles.piles]}>
                            {removable.length > 0 ? <FlagPile testID="visitor-flags.removable" phone={phone} title={t('visitorVersions.canGo', { count: removable.length })} body={t('visitorVersions.canGoBody')} pictures={pictures(removable)}
                                action={onRemoveFromCode ? { title: t('visitorVersions.removeFromCode'), onPress: () => onRemoveFromCode(removable.map((change) => change.key)) } : null}>{removable.map((change) => row(change, false, true))}</FlagPile> : null}
                            {unchanged.length > 0 ? <FlagPile testID="visitor-flags.unchanged" phone={phone} title={t('visitorVersions.unchanged', { count: unchanged.length })} body={t('visitorVersions.unchangedBody')} pictures={pictures(unchanged)}
                                action={onAskAgent ? { title: t('visitorVersions.askAgent'), onPress: () => onAskAgent(unchanged.map((change) => change.key)) } : null}>{unchanged.map((change) => row(change, false, true))}</FlagPile> : null}
                        </View>
                    ) : null}
                    {onOpenDraft && foundDrafts.length > 0 ? <View style={styles.group}>{head(t('visitorVersions.notPublished'), foundDrafts.length)}{foundDrafts.map((draft) => <DraftRow key={`${draft.environmentId}:${draft.key}`} draft={draft} phone={phone} onOpen={onOpenDraft} />)}</View> : null}
                    {groups.map((group) => group.rows.length === 0 ? null : <View key={group.id} style={styles.group}>{group.title ? head(group.title, group.rows.length) : null}{group.rows.map((change) => row(change))}</View>)}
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
    closed: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    heads: { flexDirection: 'row', justifyContent: 'flex-end', gap: theme.space.s20, paddingRight: 34 },
    head: { color: theme.colors.text.secondary },
    column: { width: COLUMN_PX },
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s20, paddingVertical: theme.space.s14, borderRadius: theme.borderRadius.lg },
    press: { ...StyleSheet.absoluteFill, borderRadius: theme.borderRadius.lg },
    bars: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s20 },
    words: { gap: theme.space.s2 },
    next: { flexDirection: 'row' },
    rowPhone: { alignItems: 'flex-start', gap: theme.space.s14 },
    rowHovered: { backgroundColor: theme.colors.surface.hover },
    picture: { width: 124 },
    picturePhone: { width: 92 },
    unmade: { height: 70, alignItems: 'center', justifyContent: 'center', padding: theme.space.s8, borderRadius: theme.borderRadius.lg, borderWidth: 1, borderStyle: 'dashed', borderColor: theme.colors.border.default },
    unmadePhone: { height: 52 },
    unmadeWords: { color: theme.colors.text.secondary, textAlign: 'center' },
    main: { flex: 1, minWidth: 0, gap: theme.space.s8 },
    title: { color: theme.colors.text.primary },
    sentence: { color: theme.colors.text.secondary },
    phoneBars: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s12, marginTop: theme.space.s8 },
    phoneColumn: { gap: theme.space.s4, flexGrow: 1, flexBasis: 100 },
    who: { color: theme.colors.text.secondary, marginTop: theme.space.s6 },
    notes: { marginTop: theme.space.s24 },
}));
