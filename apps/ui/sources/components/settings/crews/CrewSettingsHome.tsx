import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS, HappierCollectionListMark, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { CrewMark } from '@/agents/presentation/CrewMark';
import { readArtifactRowOwnerCaption, type ArtifactOwnerGroupId } from '@/components/artifacts/owner/groupArtifactsByOwner';
import { ArtifactCopyRowMenu } from '@/components/artifacts/owner/ArtifactCopyRowMenu';
import type { PopoverAnchor } from '@/components/ui/popover/_types';
import { useArtifactOwnerFilter } from '@/components/artifacts/owner/useArtifactOwnerFilter';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { RegistryShelf, type RegistryShelfProjection } from '@/components/capabilities/add/RegistryShelf';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { ItemAddRow } from '@/components/ui/lists/ItemAddRow';
import { ItemList } from '@/components/ui/lists/ItemList';
import { useCollectionDraftTitle } from '@/components/ui/lists/collection/CollectionDraftTitle';
import { COLLECTION_LIST_SEARCH_THRESHOLD, CollectionDraftRow, CollectionList, CollectionListGroupLabel, CollectionNavigationRow, CollectionRows } from '@/components/ui/lists/collection/CollectionList';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { CrewAddMenu, CrewDescribeAction, useDescribeCrew } from './CrewAddMenu';
import { readCrewOwnership, useCrewOwnerGroups, type CrewOwnerGroup } from './crewOwnerGroups';
import { useCrewSettingsCollection } from './useCrewCollection';
import { crewRoute, crewSettingsHref, NEW_CREW_SEGMENT, newCrewRoute } from './crewCollectionRoutes';
import type { CrewSummary } from './crewEditorActions';
import { crewMarkAgentIds } from './crewMarks';
import { preparePortableCrewDraft } from './preparePortableCrewDraft';
import { useBundledCrewStarters } from './useCrewBrowse';
import { useOpenCrewDraft } from './useOpenCrewDraft';
import { crewRosterNames } from './crewRowPresentation';
import { CrewCopyMark, crewCopyRosterNames } from './PortableCrewContents';
import { useBrowseCrews } from './useBrowseCrews';
import { showCrewCopyTo } from './copyCrew';

type Starter = ReturnType<typeof useBundledCrewStarters>[number];
const starterProjection: RegistryShelfProjection<Starter> = {
    keyOf: starter => starter.id,
    title: starter => starter.title,
    description: starter => starter.description,
    testID: starter => starter.id,
};

function describeCrewRow(item: CrewSummary, heading: ArtifactOwnerGroupId, context: string | null) {
    return joinHappierFacts(readArtifactRowOwnerCaption(readCrewOwnership(item), item.ownerDisplayName, heading), context);
}

export function CrewSettingsHome() {
    const router = useRouter();
    const catalog = useCrewSettingsCollection();
    const { describe } = useDescribeCrew();
    const ownerGroups = useCrewOwnerGroups(catalog?.items ?? NO_CREWS);
    const { owner, picker } = useArtifactOwnerFilter(ownerGroups, 'settings.crews.home.ownerFilter');
    const groups = owner ? ownerGroups.filter(group => group.key === owner) : ownerGroups;
    const add = () => router.push(crewSettingsHref(newCrewRoute(), catalog?.serverId));
    const phone = useDeviceType() === 'phone';
    const [allYours, setAllYours] = React.useState(false);
    const open = (item: CrewSummary) => router.push(crewSettingsHref(crewRoute(item.crewId), catalog?.serverId));
    const openDraft = useOpenCrewDraft();
    const browse = useBrowseCrews();
    const starters = useBundledCrewStarters();
    const starterRosters = React.useMemo(() => new Map(starters.map(({ id, copy }) => [id, crewCopyRosterNames(copy)])), [starters]);
    if (!catalog) return null;
    const { binding, leadProblem } = catalog;
    const copy = binding ? (crewId: string, anchor?: PopoverAnchor) => showCrewCopyTo({
        scope: binding.scope, source: { crewId }, anchor,
        onCopied: id => router.push(crewSettingsHref(crewRoute(id), catalog.serverId)),
    }) : undefined;
    // A Crew that can't start says why where its description stands, and offers no Start.
    const projection: RegistryShelfProjection<CrewSummary> = {
        keyOf: item => item.crewId,
        title: item => item.name,
        description: item => leadProblem(item) ?? item.description ?? null,
        testID: item => item.crewId,
    };
    // A starter opens as an unsaved crew of your own; nothing is written until Create.
    const makeOwn = async (starter: Starter) => {
        if (binding) openDraft(await preparePortableCrewDraft(starter.copy, binding.scope), binding.scope);
    };
    const failure = catalog.failure ? presentActionExecutionFailure(catalog.failure, t('crews.loadFailed'), { transportTarget: 'home' }) : null;
    const empty = !catalog.pending && !failure && catalog.items.length === 0 && !catalog.lockedArtifactIds?.length;
    // The card's own action target (never the relationship preview slot): Start session on a crew you can start.
    const startControl = (item: CrewSummary) => item.startable && !leadProblem(item)
        ? <RoundButton testID={`settings.crews.${item.crewId}.start`} size="small" display="secondary"
            title={t('crews.start')} onPress={() => catalog.start(item.crewId)} /> : null;
    const glyph = (item: CrewSummary) => <CrewMark icon={item.icon} size={22}
        agentIds={crewMarkAgentIds(item, catalog.markId)} presentation="stack" />;
    const roster = (item: CrewSummary) => crewRosterNames(item.marks.map(catalog.rowTitle), item.startable) || null;
    return <ItemList testID="settings.crews.home">
        {empty ? <EmptyState layout="page" namesPage scene="exploring" testID="settings.crews.empty"
            title={t('crews.emptyTitle')} subtitle={t('crews.homeDescription')}
            primaryAction={{ label: t('crews.newCrew'), testID: 'settings.crews.empty.new', onPress: add }}
            secondaryAction={{ label: t('crews.describe'), testID: 'settings.crews.empty.describe', onPress: describe }} /> :
            <PageHeader title={t('crews.title')} description={t('crews.homeDescription')} alwaysShowTitle actionsPlacement="page"
                {...(phone ? {} : { actions: <CrewDescribeAction onNew={add} />,
                    primaryAction: { testID: 'settings.crews.new', title: t('crews.newCrew'), onPress: add } })} />}
        {/* A phone stacks both under the sentence, the main one first (lab crewsHome:p). */}
        {phone && !empty ? <View style={styles.phoneActions}>
            <RoundButton testID="settings.crews.new" title={t('crews.newCrew')} onPress={add} style={styles.phoneAction} />
            <CrewDescribeAction wide onNew={add} />
        </View> : null}
        {failure || catalog.pending && catalog.items.length === 0 ? <SurfaceStateCard testID="settings.crews.state"
            kind={failure ? 'error' : 'loading'} title={failure?.reason ?? t('common.loading')}
            action={failure ? { label: t('common.retry'), onPress: catalog.refresh } : undefined} /> : null}
        {picker}
        {/* Owner groups (lab crewsHome:many): Yours, From <Team> per owning Team, Shared with you. */}
        {phone ? <CrewGroupRows groups={groups} markId={catalog.markId} roster={item => leadProblem(item) ?? roster(item)} testID="settings.crews.row" page onOpen={open} onCopy={copy} />
            : groups.map(group => <RegistryShelf key={group.key} testID={`settings.crews.group.${group.key}`} title={group.title}
            count={group.items.length} items={group.key === 'yours' && !allYours ? group.items.slice(0, YOURS_SHOWN) : group.items} projection={projection} glyph={glyph} loading={false}
            where={item => <CrewCardRoster names={describeCrewRow(item, group.key, roster(item))}
                marks={<CrewMark agentIds={crewMarkAgentIds(item, catalog.markId)} size={ICON_SIZE.xs} presentation="line" />} />} action={startControl} onOpen={open} columnTitle={t('crews.title')} showAll
            browseAll={group.key === 'yours' && !allYours && group.items.length > YOURS_SHOWN ? {
                label: t('crews.showAllCrews', { count: group.items.length }), onPress: () => setAllYours(true),
            } : undefined} />)}
        {!owner ? renderLockedCrewRows(catalog, 'settings.crews.row', null,
            id => router.push(crewSettingsHref(crewRoute(id), catalog.serverId))) : null}
        {catalog.cursor ? <ItemAddRow testID="settings.crews.more" title={t('crews.more')} onPress={() => { void catalog.more(); }} /> : null}
        {binding && phone ? <>
            <CollectionListGroupLabel title={t('crews.fromHappier')} titleAccessory={<FromHappierSeal />} />
            <CollectionRows>
                {starters.map(starter => <CollectionNavigationRow key={starter.id} surface="page" selected={false}
                    testID={`settings.crews.starter.${starter.id}`} title={starter.title}
                    subtitle={starter.description ?? starterRosters.get(starter.id)}
                    icon={<HappierCollectionListMark><CrewCopyMark copy={starter.copy} size={20} /></HappierCollectionListMark>}
                    onPress={() => makeOwn(starter)} />)}
                {browse ? <CollectionNavigationRow key="store" surface="page" selected={false} testID="settings.crews.starters.browse"
                    title={t('crews.browseStore')} icon={<HappierCollectionListMark><Icon name="magnifying-glass" size={20} /></HappierCollectionListMark>}
                    onPress={browse} /> : null}
            </CollectionRows>
        </> : null}
        {binding && !phone ? <RegistryShelf testID="settings.crews.starters" title={t('crews.fromHappier')}
            description={t('crews.startersDescription')} count={starters.length}
            items={starters} projection={starterProjection} loading={false}
            glyph={({ copy }) => <CrewCopyMark copy={copy} size={22} presentation="stack" />}
            titleAccessory={<FromHappierSeal />}
            where={starter => <CrewCardRoster names={starterRosters.get(starter.id)}
                marks={<CrewCopyMark copy={starter.copy} size={ICON_SIZE.xs} presentation="line" />} />} onOpen={makeOwn} columnTitle={t('crews.title')} showAll
            action={starter => <RoundButton testID={`settings.crews.starter.${starter.id}.own`} size="small"
                display="secondary" title={t('crews.makeMyOwn')} onPress={() => makeOwn(starter)} />}
            browseAll={browse ? { label: t('crews.browseStore'), onPress: browse } : undefined} /> : null}
    </ItemList>;
}

/** A card's last line: the Agents it runs on, then who is in it (lab crewsHome:few). */
function CrewCardRoster({ marks, names }: Readonly<{ marks: React.ReactNode; names?: string }>) {
    return names ? <View style={styles.roster}>{marks}<Text variant="meta" numberOfLines={1} style={styles.names}>{names}</Text></View> : null;
}

/** Happier made these. The heading beside it says so in words. */
function FromHappierSeal() {
    const { theme } = useUnistyles();
    return <View aria-hidden><Icon name="seal-check" weight="fill" size={ICON_SIZE.xs} color={theme.colors.accent.blue} /></View>;
}

const styles = StyleSheet.create(theme => ({
    roster: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, minWidth: 0, flexShrink: 1 },
    phoneActions: { gap: theme.space.s8, marginTop: theme.space.s12, paddingHorizontal: HAPPIER_PAGE_METRICS.sheetInsetPx },
    phoneAction: { alignSelf: 'stretch' },
    names: { flexShrink: 1, minWidth: 0, color: theme.colors.text.secondary },
}));

function renderLockedCrewRows(catalog: NonNullable<ReturnType<typeof useCrewSettingsCollection>>, testID: string,
    selectedId: string | null, onOpen: (crewId: string) => void) {
    if (!catalog.lockedArtifactIds?.length) return null;
    return <CollectionRows>{catalog.lockedArtifactIds.map(id => {
        const row = catalog.locked.get(id);
        return row?.kind === 'locked' ? <CollectionNavigationRow key={id} surface="page" testID={`${testID}.${id}`}
            title={row.title} subtitle={row.hint} selected={selectedId === id}
            icon={<HappierCollectionListMark><Icon name="lock" size={20} /></HappierCollectionListMark>}
            onPress={() => onOpen(id)} /> : null;
    })}</CollectionRows>;
}

const NO_CREWS: readonly CrewSummary[] = Object.freeze([]);
/** Two rows of three cards; the rest open in place (lab crewsHome:many). */
const YOURS_SHOWN = 6;

/** The owner groups as rows: the rail beside a crew, and the whole list on a phone (lab crewsHome:p). */
function CrewGroupRows({ groups, markId, roster, selectedId, testID, page, onOpen, onCopy }: Readonly<{
    groups: readonly CrewOwnerGroup[];
    markId: NonNullable<ReturnType<typeof useCrewSettingsCollection>>['markId'];
    /** Who is in each crew, under its name. */
    roster: (item: CrewSummary) => string | null;
    selectedId?: string | null;
    testID: string;
    /** The whole phone page: its first group keeps a section's gap from the header above. */
    page?: boolean;
    onOpen: (item: CrewSummary) => void;
    onCopy?: (crewId: string, anchor?: PopoverAnchor) => void;
}>) {
    return groups.map((group, index) => <React.Fragment key={group.key}>
        <CollectionListGroupLabel title={group.title} first={!page && index === 0} />
        <CollectionRows>{group.items.map(item => <CollectionNavigationRow key={item.crewId} surface="page"
            testID={`${testID}.${item.crewId}`} title={item.name}
            subtitle={describeCrewRow(item, group.key, roster(item)) || undefined}
            selected={selectedId === item.crewId}
            icon={<HappierCollectionListMark>
                <CrewMark icon={item.icon} agentIds={crewMarkAgentIds(item, markId)} size={20} />
            </HappierCollectionListMark>}
            rowMenu={onCopy && <ArtifactCopyRowMenu testID={`${testID}.${item.crewId}.menu`}
                onCopy={anchor => onCopy(item.crewId, anchor)} />}
            onPress={() => onOpen(item)} />)}</CollectionRows>
    </React.Fragment>);
}

/**
 * The rail beside a crew (lab crewsHome): "Crews 12" with +, a search field once the list outgrows a glance, and
 * the same owner groups as the home. Rows carry the mark, the name and who is in the crew (lab crewPage); a
 * crew's description lives on its page and its home card (U9).
 */
export function CrewCollectionRail(props: Readonly<{ selectedId: string | null; onOpen: (crewId: string) => void; onNew: () => void }>) {
    const catalog = useCrewSettingsCollection();
    const draftTitle = useCollectionDraftTitle();
    const [query, setQuery] = React.useState('');
    const items = catalog?.items ?? NO_CREWS;
    const searchable = items.length > COLLECTION_LIST_SEARCH_THRESHOLD || query.length > 0;
    const ownerGroups = useCrewOwnerGroups(items);
    const { owner, picker } = useArtifactOwnerFilter(ownerGroups, 'settings.crews.ownerFilter');
    const needle = query.trim().toLocaleLowerCase();
    const groups = ownerGroups.flatMap(group => {
        if (owner && group.key !== owner) return [];
        const matches = needle ? group.items.filter(item => item.name.toLocaleLowerCase().includes(needle)) : group.items;
        return matches.length ? [{ ...group, items: matches }] : [];
    });
    if (!catalog) return null;
    const binding = catalog.binding;
    return <CollectionList testID="settings.crews.rail" title={t('crews.title')}
        count={catalog.pending && items.length === 0 && !catalog.lockedArtifactIds?.length
            ? undefined : items.length + (catalog.lockedArtifactIds?.length ?? 0)}
        headerAction={<CrewAddMenu onNew={props.onNew} />}
        search={searchable ? { value: query, onChangeText: setQuery, placeholder: t('crews.searchPlaceholder'),
            testID: 'settings.crews.rail.search' } : null}>
        {picker}
        {props.selectedId === NEW_CREW_SEGMENT ? <CollectionDraftRow rowRole="item" testID="settings.crews.rail.draft"
            titles={draftTitle} placeholder={t('crews.newCrew')} subtitle={t('crews.notSavedYet')}
            mark={<HappierCollectionListMark><CrewMark agentIds={[]} size={20} /></HappierCollectionListMark>} /> : null}
        {groups.length === 0 && searchable && query.trim() ? <EmptyState testID="settings.crews.rail.noMatches"
            layout="line" title={t('common.noMatches')} /> : null}
        <CrewGroupRows groups={groups} markId={catalog.markId} roster={item => crewRosterNames(item.marks.map(catalog.rowTitle), item.startable) || null} selectedId={props.selectedId} testID="settings.crews.rail"
            onOpen={item => props.onOpen(item.crewId)}
            onCopy={binding ? (crewId, anchor) => showCrewCopyTo({
                scope: binding.scope, source: { crewId }, anchor, onCopied: props.onOpen,
            }) : undefined} />
        {!owner && !needle ? renderLockedCrewRows(catalog, 'settings.crews.rail', props.selectedId, props.onOpen) : null}
    </CollectionList>;
}
