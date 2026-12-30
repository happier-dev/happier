import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { Collection, useHappierCollection, type CollectionAnatomy } from '@happier-dev/plugin-ui';
import { DetailsPaneOpenAsPageButton } from '@happier-dev/plugin-ui/components';
import { HAPPIER_COLLECTION_LIST_METRICS, HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';

import { DetailsPaneHost } from '@/components/appShell/panes/details/DetailsPaneHost';
import { useDetailsPaneAvailable } from '@/components/appShell/panes/details/detailsPaneAvailability';
import { useIsFocused, useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { ArtifactProvenanceLabel, readArtifactProvenanceFallback } from '@/components/artifacts/ArtifactProvenance';
import { ArtifactVersionChoice } from '@/components/artifacts/ArtifactVersionChoice';
import { ArtifactView } from '@/components/artifacts/ArtifactView';
import { opensInArtifactView, readArtifactProvenance, resolveArtifactOpenRoute } from '@/components/artifacts/artifactBrowserModel';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { MainScreenHeader } from '@/components/navigation/shell/MainScreenHeader';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { useAddressedWorkspaceRefResolutionById } from '@/components/projects/detail/useWorkspaceRefById';
import { ProjectOpenResolutionPage } from '@/components/projects/ProjectOpenResolution';
import { resolveWorkspaceRefDisplayName } from '@/components/projects/resolveWorkspaceRefDisplayName';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { NavigationBackChromeProvider, useNavigationBackControl } from '@/components/ui/layout/NavigationBackChrome';
import { PageFrame } from '@/components/ui/layout/PageFrame';
import { PhonePageBackLine, usePhonePushedPageBack } from '@/components/ui/layout/usePageBackControl';
import { SkeletonRows } from '@/components/ui/lists/SkeletonRows';
import { VirtualizedList } from '@/components/ui/lists/virtualized';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { Text } from '@/components/ui/text/Text';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useAccountSettingsScope } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { formatShortRelativeTime } from '@/utils/time/formatShortRelativeTime';

import { RESULT_PICTURE_SIZE, ResultPicture } from './ResultPicture';
import { ResultRow, ResultSheet } from './WhatCameBack';
import { presentReturnedResult, readReturnedArtifactReference } from './returnedResult';
import { useReturnedResults, type ReturnedResultRow, type ReturnedResultsScope } from './useReturnedResults';

const LIST_MIN_WIDTH_PX = 320;
/** Below this the page is too narrow to keep the table beside an open result. */
const PAGE_MIN_WIDTH_PX = 560;

const readParam = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)?.trim() || null;

/** `/projects/results`: everything agents gave back to one project, or to one conversation. */
export function AllResultsScreen(): React.ReactElement {
    const params = useLocalSearchParams<Record<string, string | string[]>>();
    const serverId = readParam(params.serverId);
    const sessionId = readParam(params.sessionId);
    const workspaceRefId = sessionId ? null : readParam(params.workspaceRefId);
    const active = useAccountSettingsScope();
    // The results inventory belongs to the Home in use. Even a Project address needs a Home switch first.
    const elsewhere = (sessionId !== null || workspaceRefId !== null) && active != null && serverId !== null
        && !areServerProfileIdentifiersEquivalent(active.serverId, serverId);
    const project = useAddressedWorkspaceRefResolutionById(elsewhere ? null : workspaceRefId, serverId);
    const ref = project.kind === 'resolved' ? project.ref : null;
    const projectKey = ref ? projectWorkspaceRefV1(ref).projectKey : null;
    const scope = React.useMemo((): ReturnedResultsScope | null => {
        if (sessionId && serverId) return { kind: 'session', serverId, sessionId };
        return ref && projectKey ? { kind: 'project', serverId: ref.serverId, projectKey } : null;
    }, [projectKey, ref, serverId, sessionId]);
    const purpose = sessionId ? t('sessionWork.allResults.inSession')
        : ref ? t('sessionWork.allResults.inProject', { project: resolveWorkspaceRefDisplayName(ref) }) : null;
    if (elsewhere) return <AllResults rows={[]} purpose={purpose} state="otherHome" onRetry={() => {}} />;
    if (scope) return <ScopedResults scope={scope} purpose={purpose} />;
    return <ProjectOpenResolutionPage resolution={workspaceRefId ? project : undefined} />;
}

function ScopedResults({ scope, purpose }: Readonly<{ scope: ReturnedResultsScope; purpose: string | null }>) {
    const focused = useIsFocused();
    const { rows, loaded, failed, retry } = useReturnedResults(scope, { enabled: focused, reuseCurrent: true, snapshots: true });
    return <AllResults rows={rows} purpose={purpose} onRetry={retry}
        state={failed ? 'failed' : loaded ? 'ready' : 'reading'} />;
}

type AllResultsState = 'reading' | 'ready' | 'failed' | 'otherHome';

/** The table itself, over the rows it is given (the screen reads them; `/dev/all-results` binds fixtures). */
export function AllResults(props: Readonly<{
    rows: readonly ReturnedResultRow[];
    purpose: string | null;
    state: AllResultsState;
    onRetry: () => void;
}>): React.ReactElement {
    const { rows, state } = props;
    const router = useRouter();
    const phone = useDeviceType() === 'phone';
    const inheritedBack = useNavigationBackControl();
    const phoneBack = usePhonePushedPageBack('results:back');
    const besidePage = useDetailsPaneAvailable();
    const [query, setQuery] = React.useState('');
    const [openedAt, setOpenedAt] = React.useState<Readonly<{ key: string; bodyVersion: number }> | null>(null);
    const listed = React.useMemo(() => {
        const search = query.trim().toLocaleLowerCase();
        return rows.filter(row => !search || present(row).title.toLocaleLowerCase().includes(search))
            .sort((left, right) => right.artifact.updatedAt - left.artifact.updatedAt);
    }, [query, rows]);
    const rowByKey = React.useMemo(() => new Map(rows.map(row => [row.key, row])), [rows]);
    const open = React.useCallback((key: string | null) => {
        const row = key === null ? undefined : rowByKey.get(key);
        if (!row) { setOpenedAt(null); return; }
        // The page stays behind whatever opens over it, so Back finds the search, the open result and the scroll.
        if (!opensInArtifactView(row.artifact)) router.pushRetainingCurrent(resolveArtifactOpenRoute(row.artifact, row.serverId) as never);
        else if (besidePage) setOpenedAt({ key: row.key, bodyVersion: row.returnedVersion });
        else router.pushRetainingCurrent(artifactViewRoute(row.key, { serverId: row.serverId, bodyVersion: row.returnedVersion }) as never);
    }, [besidePage, router, rowByKey]);
    const close = React.useCallback(() => setOpenedAt(null), []);
    const opened = openedAt === null ? null : rowByKey.get(openedAt.key) ?? null;
    // The version that came back, until another one is chosen in the head.
    const shownVersion = openedAt?.bodyVersion ?? opened?.returnedVersion ?? 1;
    const showVersion = (bodyVersion: number) => { if (opened) setOpenedAt({ key: opened.key, bodyVersion }); };
    const model = useHappierCollection<ReturnedResultRow>({ items: listed, keyOf, openKey: opened?.key ?? null, onOpenChange: open });
    const anatomy = useAllResultsAnatomy(rows);
    const search = React.useMemo(() => rows.length === 0 ? null
        : { value: query, onChangeText: setQuery, placeholder: t('sessionWork.allResults.search'), testID: 'results:search' }, [query, rows.length]);

    // Above the table, so the title, the search and the column heads stay while the rows scroll.
    const head = <View style={styles.head}>
        <MainScreenHeader testID="results:header" title={t('sessionWork.allResults.title')} alwaysShowTitle
            description={props.purpose ?? undefined} search={search} />
        {state === 'failed' && rows.length > 0 ? <SurfaceFreshnessLine testID="results:stale" tone="warning"
            reason={t('sessionWork.allResults.stale')} action={{ label: t('common.retry'), onPress: props.onRetry }} /> : null}
        {state === 'reading' && rows.length > 0 ? <SurfaceFreshnessLine testID="results:pending" busy reason={t('artifacts.browser.loadingBody')} /> : null}
    </View>;
    const empty = state === 'otherHome' ? <EmptyState testID="results:otherHome" layout="page" iconName="stack"
            title={t('sessionWork.allResults.otherHomeTitle')} subtitle={t('sessionWork.allResults.otherHomeBody')} />
        : state === 'failed' && rows.length === 0 ? <EmptyState testID="results:failed" layout="page" iconName="warning-circle"
            title={t('sessionWork.allResults.failedTitle')} subtitle={t('sessionWork.allResults.failedBody')}
            primaryAction={{ label: t('common.retry'), onPress: props.onRetry }} />
        : query.trim() ? <EmptyState testID="results:noMatch" layout="line" title={t('sessionWork.allResults.noMatch', { query: query.trim() })} />
        : <EmptyState testID="results:empty" layout="page" iconName="stack"
            title={t('sessionWork.allResults.emptyTitle')} subtitle={t('sessionWork.allResults.emptyBody')} />;

    return <NavigationBackChromeProvider control={phone ? null : inheritedBack}>
        <View style={styles.screen}>
            {phone && !opened ? <PhonePageBackLine control={phoneBack} page /> : null}
            <DetailsPaneHost testID="results:detail"
                mainColumn={{
                    hideLabel: t('panes.mainColumn.hidePage', { title: t('sessionWork.allResults.title') }),
                    showLabel: t('panes.mainColumn.showPage', { title: t('sessionWork.allResults.title') }),
                    identity: { name: t('sessionWork.allResults.title') },
                }}
                main={<PageFrame column="wide" content="column" style={styles.column}>
                    {head}
                    <View style={[styles.rows, phone && styles.phoneRows]}>
                        {phone ? listed.length > 0
                            ? <VirtualizedList testID="results:list" keyboardShouldPersistTaps="handled" data={listed} keyExtractor={keyOf} contentContainerStyle={styles.cards}
                                renderItem={({ item }) => <ResultCard row={item} onOpen={open} />} />
                            : state === 'reading' && rows.length === 0 ? <SkeletonRows testID="results:loading" rows={4} rowHeight={RESULT_PICTURE_SIZE.regular.height + 24} accessibilityLabel={t('common.loading')} /> : empty
                        : <CoreCollectionScope>
                            <Collection<ReturnedResultRow> testID="results:collection" model={model} anatomy={anatomy}
                                accessibilityLabel={t('sessionWork.allResults.title')} presentation="table" detail="none"
                                minListWidth={LIST_MIN_WIDTH_PX} minDetailWidth={LIST_MIN_WIDTH_PX} preferredListRatio={1}
                                loading={state === 'reading' && rows.length === 0} empty={empty}
                                afterRows={listed.length > 0 ? PAGE_END : undefined} />
                        </CoreCollectionScope>}
                    </View>
                </PageFrame>}
                mainMinWidthPx={PAGE_MIN_WIDTH_PX}
                onCloseDetails={close}
                details={opened ? {
                    header: {
                        title: present(opened).title,
                        actions: <CorePluginUiPresentationScope>
                            <ArtifactVersionChoice artifactId={opened.key} bodyVersion={shownVersion} latestVersion={opened.latestVersion} onChoose={showVersion} />
                            <DetailsPaneOpenAsPageButton testID="results:detail:openAsPage"
                            accessibilityLabel={t('artifacts.browser.openAsPage')}
                            onPress={() => router.pushRetainingCurrent(artifactViewRoute(opened.key, { serverId: opened.serverId, bodyVersion: shownVersion }) as never)} />
                        </CorePluginUiPresentationScope>,
                    },
                    content: <ArtifactView key={opened.key} artifactId={opened.key} artifact={opened.artifact}
                        bodyVersion={shownVersion} onChooseVersion={showVersion} presentation="pane" onDeleted={close} />,
                } : null} />
        </View>
    </NavigationBackChromeProvider>;
}

const keyOf = (row: ReturnedResultRow) => row.key;

const entryOf = (row: ReturnedResultRow) => ({ serverId: row.serverId, artifactId: row.key, bodyVersion: row.returnedVersion });

/** The same words and mark the small What came back gives it. */
const present = ({ artifact, returned }: ReturnedResultRow) => {
    const said = presentReturnedResult(readReturnedArtifactReference(artifact));
    return isSnapshot(returned) ? { ...said, fact: t('sessionWork.allResults.snapshot') } : said;
};

const isSnapshot = (returned: ReturnedResultRow['returned']) => returned.by.kind === 'account';

const versionWords = (row: ReturnedResultRow) => t('artifacts.browser.history.version', { n: row.returnedVersion });

/** Said beside the returned version once somebody has saved a newer one; the opened result offers it. */
const latestWords = (row: ReturnedResultRow) => row.latestVersion !== undefined && row.latestVersion > row.returnedVersion
    ? t('sessionWork.allResults.latest', { n: row.latestVersion }) : null;

const changedWords = (row: ReturnedResultRow) => formatShortRelativeTime(row.artifact.updatedAt);

function MadeBy({ row }: Readonly<{ row: ReturnedResultRow }>) {
    const provenance = readArtifactProvenance(row.artifact);
    const fallback = readArtifactProvenanceFallback(row.artifact);
    return !hasOrigin(row) ? null
        : <ArtifactProvenanceLabel provenance={provenance} fallback={fallback ?? ''} returned={row.returned} serverId={row.serverId} presentation="line" testID={`results:row:${row.key}:by`} />;
}

const hasOrigin = (row: ReturnedResultRow) => isSnapshot(row.returned) || readArtifactProvenance(row.artifact) !== null || readArtifactProvenanceFallback(row.artifact) !== null;

/** A phone has no table: each result is the same card an Overview shows, with its version, its age and who made it. */
function ResultCard({ row, onOpen }: Readonly<{ row: ReturnedResultRow; onOpen: (key: string) => void }>) {
    const said = present(row);
    return <View style={styles.card}><ResultSheet>
        <ResultRow testID={`results:row:${row.key}`} icon={said.icon} entry={entryOf(row)} title={said.title}
            fact={[isSnapshot(row.returned) ? said.fact : versionWords(row), latestWords(row), changedWords(row)].filter(Boolean).join(' · ')}
            below={<MadeBy row={row} />} open={{ label: said.open ?? said.title, onPress: () => onOpen(row.key) }} />
    </ResultSheet></View>;
}

function useAllResultsAnatomy(rows: readonly ReturnedResultRow[]): CollectionAnatomy<ReturnedResultRow> {
    // A column nobody has a fact for isn't drawn.
    const origins = rows.some(hasOrigin);
    return React.useMemo((): CollectionAnatomy<ReturnedResultRow> => ({
        glyph: row => <ResultPicture icon={present(row).icon} entry={entryOf(row)} size="regular" />,
        glyphPicture: PICTURE,
        title: row => present(row).title,
        // The picture says what kind of thing it is; a snapshot looks like the page it was taken of, so it says so.
        titleSuffix: (row: ReturnedResultRow) => isSnapshot(row.returned) ? present(row).fact : null,
        ...(origins ? { where: (row: ReturnedResultRow) => <MadeBy row={row} /> } : {}),
        fields: [{ key: 'version', title: t('sessionWork.allResults.version'), minWidth: 160, priority: 8, leading: true,
            render: (row: ReturnedResultRow) => <Text variant="body" style={styles.fact}>{[versionWords(row), latestWords(row)].filter(Boolean).join(' · ')}</Text> },
        // A field, not the narrow age slot: its heading needs the room.
        { key: 'changed', title: t('sessionWork.allResults.changed'), minWidth: 96, maxWidth: 120, priority: 9, align: 'end',
            render: (row: ReturnedResultRow) => <Text variant="body" style={styles.fact}>{changedWords(row)}</Text> }],
        accessibilityLabel: row => [present(row).title, present(row).fact, versionWords(row), latestWords(row)].filter(Boolean).join(', '),
        testID: row => `results:row:${row.key}`,
        columnTitles: { title: t('sessionWork.allResults.result'), where: t('sessionWork.allResults.madeBy') },
    }), [origins]);
}

const PICTURE = { widthPx: RESULT_PICTURE_SIZE.regular.width, heightPx: RESULT_PICTURE_SIZE.regular.height } as const;
const PAGE_END = <View style={{ height: HAPPIER_PAGE_METRICS.pagePaddingBottomPx }} />;

const styles = StyleSheet.create(theme => ({
    screen: { flex: 1 },
    column: { flex: 1, minHeight: 0 },
    head: { gap: theme.space.s12, paddingBottom: HAPPIER_PAGE_METRICS.collectionHeaderGapPx },
    // The rows' own inset brings their text to the title's edge.
    rows: { flex: 1, minHeight: 0, paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.rowInset },
    phoneRows: { paddingHorizontal: theme.space.s16 },
    cards: { paddingBottom: HAPPIER_PAGE_METRICS.pagePaddingBottomPx },
    card: { paddingBottom: theme.space.s8 },
    fact: { color: theme.colors.text.secondary, flexShrink: 0 },
}));
