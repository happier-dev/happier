import * as React from 'react';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, isDesignArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ARTIFACT_HTML_BUNDLE_MIME_V1, isArtifactHtmlHeaderV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { readArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { PANE_TEXT_INSET_PX } from '@/components/ui/layout/headerBand';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { usePublishCurrentUiContext } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import type { CurrentUiContextMountedEnrichment } from '@/components/appShell/currentUiContext/currentUiContextModel';
import { Redirect, useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { PageHeader, type PageHeaderMetaFact } from '@/components/ui/layout/PageHeader';
import { PageHeaderCountAction, PageHeaderMenu, type PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { NavigationChromeTitle } from '@/components/ui/layout/navigationTitleChrome';
import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { formatRelativeTime, formatRelativeTimeShort, formatShortRelativeTime } from '@/utils/time/formatShortRelativeTime';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { PaneLoadingFallback } from '@/components/ui/panels/PaneLoadingFallback';
import { Text } from '@/components/ui/text/Text';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { useAccountContentRelink } from '@/components/settings/account/useAccountContentRelink';
import { t } from '@/text';
import { selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { artifactEditRoute, artifactViewRoute } from './artifactViewRoute';
import { ArtifactBodyReadFailure, readArtifactSignInTeamId } from './ArtifactBodyReadFailure';
import { ArtifactNotFound } from './ArtifactNotFound';

import {
    classifyArtifactBrowserKind,
    classifyArtifactViewKind,
    isArtifactTextDocument,
    readArtifactCodeLanguage,
    readArtifactProvenance,
    isArtifactReaderRoute,
    opensInArtifactView,
    resolveArtifactOpenRoute,
} from './artifactBrowserModel';
import { artifactKindFact, artifactKindLabel } from './artifactKindPresentation';
import { presentLockedArtifact } from './presentLockedArtifact';
import { ArtifactFileProvenance, ArtifactProvenanceLabel, readArtifactProvenanceFallback, type ArtifactFileProvenanceAddress } from './ArtifactProvenance';
import { useArtifactOperations } from './useArtifactOperations';
import { useArtifactNetworkEditor } from './useArtifactNetworkEditor';
import { isArtifactKindRefused, readArtifactKindRefusalHeader, useArtifactBody } from './useArtifactBody';
import { ArtifactBodyActionsProvider, useArtifactBodyActionsHost, type ArtifactBodyActions } from './artifactBodyActions';
import { ArtifactBody } from './ArtifactBody';
import { useArtifactVersion, type ArtifactVersionRead } from './useArtifactVersion';
import { ArtifactVersionChoice } from './ArtifactVersionChoice';
import { useArtifactDownload } from './useArtifactDownload';
import { useArtifactBinaryActions } from './ArtifactBinaryBody';
import { TeamSignInRequiredCard } from '@/components/teams/entry/TeamSignInRequiredCard';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { useDocCollaboration, type DocCollaboration } from './useDocCollaboration';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginAppPageRoutePath';
import { isReviewArtifact, ReviewDetailHost } from '@/components/reviews/detail/ReviewDetailHost';
import { ReviewDetailState } from '@/components/reviews/detail/ReviewDetailView';
import type { PluginReviewPageSelection } from '@/components/plugins/pages/pluginPageRoute';
import { ArtifactPassageThreadCardPlaceholder } from './ArtifactPassageThreadCard';
import { clearDocReturn, peekDocReturn, trackDocScroll } from './docThreadReturn';
import { HomeReachabilityGate, useActiveHomeUnavailable } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { useDeviceType } from '@/utils/platform/responsive';
import { MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS, Popover } from '@/components/ui/popover';
import type { ScrollView, NativeScrollEvent, NativeSyntheticEvent } from 'react-native';

/**
 * One artifact, read: in the browser's details pane (`pane`: the pane band carries the title) or as
 * its own page (`page`: the entity header). Edit, History, Share and ⋯ Delete act on it; Share is the
 * one document share sheet for every ordinary kind.
 */
export function ArtifactView(props: Readonly<{
    artifactId: string;
    /** The store's artifact for `artifactId` (`null` when it is not, or no longer, there). */
    artifact: DecryptedArtifact | null;
    presentation: 'pane' | 'page';
    onDeleted?: () => void;
    lifetime?: ServerAccountScopeLifetime;
    /** Opened at this passage thread (`artifactViewRoute(…, { thread })`): its passage is marked and its card brought beside it. */
    focusThreadId?: string;
    pluginPageSelection?: PluginReviewPageSelection | null;
    /** Opened at exactly this version (`artifactViewRoute(…, { bodyVersion })`); without it, the newest. */
    bodyVersion?: number;
    /** Shows another version of an opened one in the same place. A pane's own head carries the choice (`ArtifactVersionChoice`). */
    onChooseVersion?: (bodyVersion: number) => void;
    /** Told the entry as it stands now once it is read, for a head outside the view. */
    onOpened?: (latest: DecryptedArtifact) => void;
}>): React.ReactElement {
    const directReview = Boolean(props.artifact?.isDecrypted && isReviewArtifact(props.artifact));
    // Once an unknown Artifact enters through ArtifactKindView, keep it mounted for this id so
    // publishing its opened row to the store does not unmount it and drop openedReviewContent.
    const entryRef = React.useRef<Readonly<{ artifactId: string; kindView: boolean }>>({
        artifactId: props.artifactId,
        kindView: !directReview,
    });
    if (entryRef.current.artifactId !== props.artifactId) {
        entryRef.current = { artifactId: props.artifactId, kindView: !directReview };
    }
    // A Review opens its rounds on its own page. Every other kind can be read at the version its link names.
    if (props.bodyVersion !== undefined && !directReview) {
        return <ArtifactVersionView key={`${props.artifactId}:${props.bodyVersion}`} {...props} bodyVersion={props.bodyVersion} />;
    }
    // Retained browser selections can bypass the click-time destination check.
    // Delegate before mounting any Document reader, including for a cached body.
    if (props.artifact && !opensInArtifactView(props.artifact)) {
        return <Redirect href={resolveArtifactOpenRoute(props.artifact) as Href} />;
    }
    if (!entryRef.current.kindView && directReview && props.artifact) {
        return <ReviewDetailHost artifact={props.artifact} focusThreadId={props.focusThreadId}
            pluginPageSelection={props.pluginPageSelection} onDeleted={props.onDeleted} />;
    }
    return <ArtifactKindView {...props} />;
}

/**
 * Open unknown kinds through the Artifact reader; known Reviews enter their own owner above.
 * Every other kind reads as a Document.
 */
function ArtifactKindView(props: React.ComponentProps<typeof ArtifactView>): React.ReactElement {
    const body = useArtifactBody(props.artifactId, props.artifact, { readPolicy: 'addressed', lifetime: props.lifetime });
    const artifact = body.result?.artifact ?? props.artifact;
    const signInTeamId = body.state === 'failed' ? readArtifactSignInTeamId(body.failure) : null;
    const activeScope = useActiveServerAccountScope();
    const activeServerId = activeScope?.serverId ?? null;
    // An opened Review stays on screen while its next revision is read: closing it would cancel what the person just
    // started there, such as a new round, and drop the tab they are on.
    const readerScope = props.lifetime?.scope ?? activeScope;
    const reviewKey = JSON.stringify([readerScope?.serverId, readerScope?.accountId, props.artifactId]);
    const openedReviewRef = React.useRef<Readonly<{ key: string; artifact: DecryptedArtifact;
        content: NonNullable<typeof body.result>['openedReviewContent'] }> | null>(null);
    if (body.state === 'ready' && artifact?.isDecrypted && isReviewArtifact(artifact)) {
        openedReviewRef.current = { key: reviewKey, artifact, content: body.result?.openedReviewContent };
    } else if (body.state !== 'loading' || openedReviewRef.current?.key !== reviewKey) {
        openedReviewRef.current = null;
    }
    const openedReview = openedReviewRef.current;
    if (signInTeamId) {
        const card = <TeamSignInRequiredCard testID="artifact:teamSignInRequired" teamId={signInTeamId}
            serverId={props.lifetime?.scope.serverId ?? activeServerId} />;
        return props.presentation === 'page'
            ? <><NavigationChromeTitle title={t('artifacts.kind')} pageTitle={t('teams.entry.ssoRequiredTitle')} />{card}</> : card;
    }
    if (props.lifetime) {
        const serverId = props.lifetime.scope.serverId;
        // A kind this reader refuses (an approval) still opens on its own page there.
        const refusedHeader = readArtifactKindRefusalHeader(body);
        const opened = refusedHeader ? { id: props.artifactId, header: refusedHeader } : artifact?.isDecrypted ? artifact : null;
        const href = opened && resolveArtifactOpenRoute(opened, serverId);
        if (href && !isArtifactReaderRoute(href, props.artifactId, serverId)) return <Redirect href={href as Href} />;
    }
    if (openedReview) {
        return <ReviewDetailHost artifact={openedReview.artifact} openedContent={openedReview.content} bodyState="ready" onRetry={body.retry}
            addressedScope={props.lifetime?.scope} focusThreadId={props.focusThreadId} pluginPageSelection={props.pluginPageSelection} onDeleted={props.onDeleted} />;
    }
    if (artifact && artifact.isDecrypted !== false && isReviewArtifact(artifact)) {
        // The Artifact read owns opening failures; a kind reader starts only after that read settles.
        return <>
            <NavigationChromeTitle title={artifact.title || t('detailsSurface.review.title')} />
            {body.state === 'loading' ? <ReviewDetailState kind="loading" />
                : body.state === 'missing' ? <ReviewDetailState kind="missing" reason={t('reviewWalkthrough.detail.unreadable')} />
                : <ArtifactBodyReadFailure
                failure={body.failure} onRetry={body.retry} testID="review-detail:failed"
                title={t('reviewWalkthrough.detail.failedTitle')} replacesContent />}
        </>;
    }
    return <ArtifactDocumentView {...props} body={body} />;
}

/** Exactly the version a link names. While it is the newest it is the ordinary page; a later save leaves it open. */
function ArtifactVersionView(props: React.ComponentProps<typeof ArtifactView> & Readonly<{ bodyVersion: number }>): React.ReactElement {
    const read = useArtifactVersion(props.artifactId, props.bodyVersion, props.lifetime);
    const router = useRouter();
    const latestHref = artifactViewRoute(props.artifactId, { serverId: read.lifetime?.scope.serverId });
    // A pane shows it in the same place; a page keeps the earlier version for Back.
    const latestVersion = read.latest?.bodyVersion;
    const { onOpened } = props;
    const latest = read.latest;
    React.useEffect(() => { if (latest) onOpened?.(latest); }, [latest, onOpened]);
    const viewLatest = () => {
        if (props.presentation === 'page') router.push(latestHref as never);
        else if (props.onChooseVersion && latestVersion !== undefined) props.onChooseVersion(latestVersion);
        else router.pushRetainingCurrent(latestHref as never);
    };
    const opened = read.latest?.isDecrypted ? read.latest : null;
    // A kind the document reader refuses, and a Review, open where they live.
    const refused = readArtifactKindRefusalHeader(read);
    const elsewhere = refused ? { id: props.artifactId, header: refused } : opened && isReviewArtifact(opened) ? opened : null;
    if (elsewhere) return <Redirect href={resolveArtifactOpenRoute(elsewhere, read.lifetime?.scope.serverId) as Href} />;
    const signInTeamId = read.state === 'failed' ? readArtifactSignInTeamId(read.failure) : null;
    if (signInTeamId) return <TeamSignInRequiredCard testID="artifact:teamSignInRequired" teamId={signInTeamId}
        serverId={read.lifetime?.scope.serverId ?? null} />;
    if (read.unavailable) {
        const card = <SurfaceStateCard testID="artifact:versionUnavailable" kind="unavailable"
            title={t('artifacts.browser.history.retainedUnavailable')}
            reason={t('artifacts.browser.history.retainedUnavailableReason', { n: props.bodyVersion })}
            action={{ label: t('artifacts.browser.history.viewLatest'), testID: 'artifact:viewLatest', onPress: viewLatest }}
            accessibilitySemantics="status" />;
        return props.presentation === 'page'
            ? <><NavigationChromeTitle title={props.artifact?.title || t('artifacts.kind')} />{card}</> : card;
    }
    return <ArtifactDocumentView {...props} artifact={null} pressed={props.artifact} body={read} latestVersion={latestVersion}
        earlier={read.latest?.bodyVersion !== undefined && read.latest.bodyVersion > props.bodyVersion
            ? { latest: read.latest, bodyVersion: props.bodyVersion, onViewLatest: viewLatest } : null} />;
}

/** A newer version exists: which one is open is said by the facts line, this says that it isn't the newest. */
type EarlierVersion = Readonly<{ latest: DecryptedArtifact; bodyVersion: number; onViewLatest: () => void }>;

function EarlierVersionLine(props: Readonly<{ earlier: EarlierVersion; onCompare: () => void }>) {
    return <View style={stylesheet.unreachable}><SurfaceFreshnessLine
        testID="artifact:earlierVersion"
        glyph="clock-counter-clockwise"
        reason={t('artifacts.browser.history.earlier')}
        actions={[
            { label: t('artifacts.browser.history.compareLatest'), testID: 'artifact:compareLatest', onPress: props.onCompare },
            { label: t('artifacts.browser.history.viewLatest'), testID: 'artifact:viewLatest', emphasis: 'primary', onPress: props.earlier.onViewLatest },
        ]}
    /></View>;
}

function ArtifactDocumentView(props: React.ComponentProps<typeof ArtifactView> & Readonly<{
    body: ReturnType<typeof useArtifactBody> | ArtifactVersionRead;
    earlier?: EarlierVersion | null;
    latestVersion?: number;
    /** The row the app holds for it, which names what was pressed while the read itself has nothing to show. */
    pressed?: DecryptedArtifact | null;
}>): React.ReactElement {
    const { body } = props;
    // A result opens at one version; an ordinary document reads as its newest.
    const openedVersion = props.bodyVersion;
    const phone = useDeviceType() === 'phone';
    const earlier = props.earlier ?? null;
    const artifact = isArtifactKindRefused(body) ? null : body.result?.artifact ?? props.artifact;
    const [bodyActions, publishBodyActions] = useArtifactBodyActionsHost();
    // Deleting the row retires its toolbar, not this destination's pending operation.
    const addressedScope = props.lifetime?.scope;
    // History, and what may be done, belong to the document as it stands now; the page shows the version that was opened.
    const inventory = props.artifact;
    const operationsArtifact = !addressedScope && props.bodyVersion === undefined && artifact && inventory
        && inventory.id === artifact.id && inventory.sourceServerId === artifact.sourceServerId
        ? {
            ...artifact,
            publicAudience: inventory.publicAudience ?? artifact.publicAudience,
            hasOpenDesignPreviewLink: inventory.hasOpenDesignPreviewLink,
            hasOpenLinkedPublication: inventory.hasOpenLinkedPublication,
        }
        : earlier?.latest ?? artifact;
    const operations = useArtifactOperations(operationsArtifact, props.onDeleted, addressedScope);
    // Membership is an independent authenticated read: the known Artifact identity starts it
    // beside the body read, while prose-dependent thread placement waits for opened content.
    const collaboration = useDocCollaboration(earlier ? null : artifact, operations.canEdit, addressedScope, body.state === 'loading');
    const activeScope = useActiveServerAccountScope();
    const scope = addressedScope ?? activeScope;
    // The full page is the foreground reader. The collection owns context while its preview sits beside the list.
    const opened = props.presentation === 'page' && body.state === 'ready' && artifact?.isDecrypted ? artifact : null;
    const artifactId = opened?.id;
    const title = opened?.title;
    const sourceServerId = opened?.sourceServerId;
    const mountedContext = React.useMemo<CurrentUiContextMountedEnrichment | null>(() => {
        if (!artifactId) return null;
        const recordScope = addressedScope ?? (sourceServerId ? selectActiveServerAccountScopeForServer(activeScope, sourceServerId) : activeScope);
        if (!recordScope) return null;
        return {
            recordRef: { kind: 'artifact', id: artifactId },
            recordScope,
            entity: { kind: 'artifact', label: title || t('artifacts.untitled') },
        };
    }, [activeScope, addressedScope, artifactId, sourceServerId, title]);
    usePublishCurrentUiContext(mountedContext);
    const menuKey = collaboration && scope ? JSON.stringify([scope.serverId, scope.accountId, props.artifactId]) : null;
    const [threadMenu, setThreadMenu] = React.useState<Readonly<{ key: string | null; open: boolean }>>({ key: null, open: false });
    const onThreadMenuOpenChange = React.useCallback((open: boolean) => setThreadMenu({ key: menuKey, open }), [menuKey]);
    const openThreadList = React.useCallback(() => onThreadMenuOpenChange(true), [onThreadMenuOpenChange]);
    const threadMenuOpen = menuKey !== null && threadMenu.key === menuKey && threadMenu.open;
    // Preserve the former conditional menu's unmount lifetime after lifting its
    // single open state to the Doc owner; a later Doc must not inherit it.
    React.useEffect(() => {
        setThreadMenu(current => current.key === menuKey ? current : { key: menuKey, open: false });
    }, [menuKey]);
    // Opened at a passage (a Discussion's quote): the Doc's own thread focus marks it once its thread is placed.
    const focusThreadId = props.focusThreadId;
    const onFocusThread = collaboration?.selectThread;
    const focusPlaced = Boolean(focusThreadId && collaboration?.margin.passages.some(passage => passage.id === focusThreadId));
    const focusedOnOpen = React.useRef<string | null>(null);
    React.useEffect(() => {
        if (!focusThreadId || !focusPlaced || !onFocusThread || focusedOnOpen.current === focusThreadId) return;
        focusedOnOpen.current = focusThreadId;
        onFocusThread(focusThreadId);
    }, [focusPlaced, focusThreadId, onFocusThread]);
    // Without thread cards the comments column says where its threads are: coming, none yet, or unavailable.
    const columnStatus = collaboration && collaboration.margin.passages.length === 0 ? collaboration.commentCountStatus : null;
    const hasLockedGuestComments = collaboration?.hasLockedGuestComments ?? false;
    const margin = React.useMemo(() => collaboration ? {
        ...collaboration.margin,
        onOpenThreadList: openThreadList,
        idle: columnStatus === null ? null : <DocCommentsColumnState status={columnStatus} locked={hasLockedGuestComments} />,
    } : undefined, [collaboration?.margin, columnStatus, hasLockedGuestComments, openThreadList]);
    const styles = stylesheet;
    // Back from a passage's thread lands where the reader was (lab K1-Ap/Rp).
    const scroller = React.useRef<ScrollView>(null);
    const [restoreTo] = React.useState(() => peekDocReturn(props.artifactId));
    const restored = React.useRef(restoreTo === null);
    React.useEffect(() => clearDocReturn(props.artifactId), [props.artifactId]);
    const onScroll = React.useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
        trackDocScroll(props.artifactId, event.nativeEvent.contentOffset.y);
    }, [props.artifactId]);
    const onContentSizeChange = React.useCallback((_width: number, height: number) => {
        if (restored.current || restoreTo === null || height < restoreTo) return;
        restored.current = true;
        scroller.current?.scrollTo({ y: restoreTo, animated: false });
    }, [restoreTo]);
    // A Doc's page always takes the wide column: the body keeps its reading measure on the left and its
    // comments column stands beside it from the first frame, so nothing moves when threads arrive (lab K1-A/R).
    const docColumn = collaboration !== null;

    const onRelink = useAccountContentRelink(useRouter(), scope);
    const known = artifact ?? props.pressed ?? null;
    const kind = known?.isDecrypted ? classifyArtifactViewKind(known) : null;
    const failure = body.state === 'failed' ? <ArtifactBodyReadFailure kind={kind} failure={body.failure} onRetry={body.retry} onRelink={onRelink} /> : null;
    // A state standing in for the page names the phone header itself (its route title is only the parent's "Artifacts"):
    // leave the header title empty while the Artifact is unknown, then name the Artifact once it settles, so the header never
    // repeats the state the body says (G3b). A pane leaves its host's title.
    // A settled state also names its desktop tab, which has no row or census to name a cold link (the tab's
    // missing-Artifact title, "Artifact not found", or its kind).
    const titled = (title: string | null, node: React.ReactElement, pageTitle?: string) => props.presentation === 'page'
        ? <><NavigationChromeTitle title={title} pageTitle={pageTitle} />{node}</> : node;
    if (artifact === null || body.state === 'missing') {
        if (body.state === 'loading') return titled(null, <PaneLoadingFallback testID="artifact:bodyLoading" />);
        if (failure) {
            const name = (known?.isDecrypted && known.title) || (kind ? artifactKindLabel(kind) : t('artifacts.kind'));
            return titled(name, failure, name);
        }
        return titled(t('artifacts.kind'),
            <ArtifactNotFound testID="artifact:notFound" ownPage={props.presentation === 'page'} />,
            t('artifacts.notFound'),
        );
    }
    if (artifact.isDecrypted === false) {
        const locked = presentLockedArtifact(artifact);
        const relink = artifact.availability.reason === 'decryption_failed' ? onRelink : undefined;
        return titled(t('artifacts.kind'),
            <SurfaceStateCard
                testID="artifact:locked"
                kind="warning"
                title={relink ? t('status.encryptedRepairNeeded') : locked.title}
                reason={locked.body ?? null}
                action={relink ? { label: t('connect.signInShowQr'), onPress: relink } : undefined}
                {...(operations.canManage ? { secondaryAction: { label: t('artifacts.delete'), testID: 'artifact:locked:delete',
                    busy: operations.deleting, onPress: () => operations.remove() } } : {})}
            />,
        );
    }

    const content = failure ?? (body.state === 'loading' ? (
        <PaneLoadingFallback testID="artifact:bodyLoading" />
    ) : (
        <ArtifactBodyActionsProvider value={publishBodyActions}>
            <ArtifactBody artifact={body.result?.artifact ?? artifact} prepared={body.result} onRetry={body.retry} margin={margin} lifetime={props.lifetime}
                canEdit={operations.canEdit && !props.earlier} />
        </ArtifactBodyActionsProvider>
    ));

    const fileSourceServerId = artifact.sourceServerId ?? addressedScope?.serverId ?? null;
    const activeFileSourceScope = selectActiveServerAccountScopeForServer(activeScope, fileSourceServerId);
    const fileSourceLifetime = props.lifetime && selectActiveServerAccountScopeForServer(props.lifetime.scope, fileSourceServerId)
        ? props.lifetime : null;
    const useActiveFileSource = !props.lifetime || (fileSourceLifetime && fileSourceLifetime.scope.accountId === activeFileSourceScope?.accountId);
    const provenanceAddress: ArtifactFileProvenanceAddress = {
        serverId: fileSourceServerId,
        activeScope: useActiveFileSource ? activeFileSourceScope : null,
        lifetime: fileSourceLifetime,
    };
    const unreachable = <>
        <DocHomeUnreachable serverId={addressedScope?.serverId} />
        {earlier ? <EarlierVersionLine earlier={earlier} onCompare={() => operations.history(undefined, earlier.bodyVersion)} /> : null}
    </>;
    const actions = { artifact, earlier, operations, collaboration, threadMenuOpen, onThreadMenuOpenChange, addressedScope, bodyActions };
    // An opened result reads as one: what it is, then who made it, with what can be done pinned under it.
    const bar = openedVersion !== undefined && (props.presentation === 'pane' || phone)
        ? <ArtifactActions {...actions} presentation="bar" page={props.presentation === 'page'} /> : null;
    const madeBy = openedVersion === undefined ? null
        : <ArtifactMadeBy artifact={artifact} collaboration={collaboration} provenanceAddress={provenanceAddress} />;
    if (props.presentation === 'pane') {
        if (bar) return (
            <View style={styles.result}>
                <ItemList testID="artifact:pane">
                    <View style={styles.paneColumn}>
                        <ArtifactFacts artifact={artifact} result collaboration={collaboration} provenanceAddress={provenanceAddress} />
                        <View style={styles.resultBody}><DocHomeUnreachable serverId={addressedScope?.serverId} />{content}</View>
                        {madeBy}
                    </View>
                </ItemList>
                {bar}
            </View>
        );
        return (
            <ItemList testID="artifact:pane">
                <View style={styles.paneColumn}>
                    <ArtifactFacts artifact={artifact} collaboration={collaboration} provenanceAddress={provenanceAddress} />
                    <ArtifactActions {...actions} presentation="pane" />
                    <View style={styles.paneRule} />
                    {unreachable}
                    {content}
                </View>
            </ItemList>
        );
    }
    const page = (
        <ItemList testID="artifact:page" ref={scroller} pageColumn={docColumn ? 'wide' : 'reading'}
            onScroll={onScroll} scrollEventThrottle={64} onContentSizeChange={onContentSizeChange}>
            <ArtifactPageHeader artifact={artifact} result={openedVersion !== undefined} collaboration={collaboration} openThreadList={openThreadList} provenanceAddress={provenanceAddress}
                versionChoice={openedVersion !== undefined && props.onChooseVersion ? <ArtifactVersionChoice artifactId={artifact.id} bodyVersion={openedVersion}
                    latestVersion={props.latestVersion} home={addressedScope} onChoose={props.onChooseVersion} /> : null} />
            <ItemGroup surface="none">
                {/* The title keeps the whole column; the artifact's operations sit under its facts, as in the pane. */}
                {bar ? <DocHomeUnreachable serverId={addressedScope?.serverId} /> : <>
                    <ArtifactActions {...actions} presentation="page" />
                    <View style={styles.paneRule} />
                    {unreachable}
                </>}
                <BareSectionContent>{content}</BareSectionContent>
                {madeBy ? <BareSectionContent>{madeBy}</BareSectionContent> : null}
            </ItemGroup>
        </ItemList>
    );
    return bar ? <View style={styles.result}>{page}{bar}</View> : page;
}

function readFacts(artifact: DecryptedArtifact, collaboration: DocCollaboration | null, result: boolean,
    openThreadList?: () => void): readonly PageHeaderMetaFact[] {
    const kind = artifactKindFact(classifyArtifactViewKind(artifact), readArtifactCodeLanguage(artifact));
    const audience = collaboration?.audience ?? null;
    // A Doc with collaboration leads with the version being read and ends with who it reaches (K1-R);
    // a fact that is not known yet is left out rather than guessed.
    // An opened result's version stands in its head.
    const lead: PageHeaderMetaFact = !result && collaboration && collaboration.version !== null
        ? { key: 'version', text: t('artifacts.browser.facts.version', { n: collaboration.version }), icon: kind.icon }
        : { key: 'kind', text: kind.label, icon: kind.icon };
    // A page snapshot is dated by what it shows, not by when it was filed.
    const header = artifact.rawHeader ?? artifact.header;
    const returned = header == null ? null : readArtifactReturnedV1(header);
    const snapshotAt = returned?.by.kind === 'account' && returned.source ? returned.at : null;
    // Open suggestions on the version being read, beside it (lab K1-A "Revision 14 · 1 suggestion"). Pressing it
    // shows the suggestion with Accept and Decline: beside its passage, or on a phone, its thread.
    const suggestions = collaboration?.suggestionCount ?? 0;
    const suggestionsText = t('artifacts.browser.facts.suggestions', { count: suggestions });
    return [
        lead,
        ...(suggestions > 0 && collaboration ? [{ key: 'suggestions', text: suggestionsText, testID: 'artifact:facts.suggestions',
            accessibilityLabel: suggestionsText,
            ...(openThreadList ? { onPress: () => collaboration.openSuggestions(openThreadList) } : {}) }] : []),
        // Who accepted the edit that made this version is said once, on its thread's receipt (with Undo) and in History.
        { key: 'edited', text: snapshotAt !== null ? t('widgetDefinition.asOf', { time: formatAsOfTime(snapshotAt) })
            : t('artifacts.browser.facts.edited', { age: formatRelativeTimeShort(artifact.updatedAt, Date.now()) }) },
        ...(audience?.shared == null ? [] : [audience.shared
            ? { key: 'audience', icon: 'users' as const, text: audience.team
                ? t('artifacts.browser.facts.sharedWithTeam', { team: audience.team })
                : t('artifacts.browser.facts.shared') }
            : { key: 'audience', icon: 'lock' as const, text: t('artifacts.browser.facts.onlyYou') }]),
    ];
}

/** Where it came from: a real source, or who shared it; nothing when it is simply the viewer's own. */
function showsProvenanceChip(artifact: DecryptedArtifact, collaboration: DocCollaboration | null): boolean {
    // A Doc's audience line already says whose it is and who has it; the fallback chip would repeat it.
    return readArtifactProvenance(artifact) !== null || (collaboration === null && readArtifactProvenanceFallback(artifact) !== null);
}

type ArtifactFactsProps = Readonly<{
    artifact: DecryptedArtifact;
    collaboration: DocCollaboration | null;
    provenanceAddress: ArtifactFileProvenanceAddress;
    /** Opened as a result, at one version: its head carries the version, and who made it closes it. */
    result?: boolean;
}>;

function ArtifactProvenanceChip(props: ArtifactFactsProps) {
    if (!showsProvenanceChip(props.artifact, props.collaboration)) return null;
    const provenance = readArtifactProvenance(props.artifact);
    const header = props.artifact.rawHeader ?? props.artifact.header;
    // What an agent gave back says whose work it is, whatever kind of file it is and wherever it lay.
    const returned = header == null ? null : readArtifactReturnedV1(header);
    // Bundled HTML publications can name a directory in the same source envelope.
    if (provenance && returned === null && header?.mime !== ARTIFACT_HTML_BUNDLE_MIME_V1) {
        return <ArtifactFileProvenance provenance={provenance} createdAt={props.artifact.createdAt}
            address={props.provenanceAddress} testID="artifact:provenance" />;
    }
    return (
        <ArtifactProvenanceLabel
            provenance={provenance}
            fallback={readArtifactProvenanceFallback(props.artifact) ?? ''}
            returned={returned}
            presentation="chip"
            serverId={props.provenanceAddress.serverId}
            testID="artifact:provenance"
        />
    );
}

/** The pane's identity line: where it came from, then its kind and age (the pane band holds the title). */
function ArtifactFacts(props: ArtifactFactsProps) {
    const styles = stylesheet;
    const facts = readFacts(props.artifact, props.collaboration, props.result === true);
    return (
        <View style={styles.facts}>
            {props.result ? null : <ArtifactProvenanceChip {...props} />}
            <Text style={styles.factLine}>{facts.map((fact) => fact.text).join(' · ')}</Text>
        </View>
    );
}

/** Who made an opened result, and when: the last thing on it (lab agents-at-work, story 2 "Look at one"). */
function ArtifactMadeBy(props: ArtifactFactsProps) {
    if (!showsProvenanceChip(props.artifact, props.collaboration)) return null;
    const header = props.artifact.rawHeader ?? props.artifact.header;
    const returned = header == null ? null : readArtifactReturnedV1(header);
    // A file that was copied says from where and when by itself.
    const made = returned !== null && returned.by.kind !== 'account';
    return <View style={stylesheet.madeBy} testID="artifact:madeBy">
        {made ? <Text variant="meta" style={stylesheet.madeByWords}>{t('sessionWork.allResults.madeBy')}</Text> : null}
        <ArtifactProvenanceChip {...props} />
        {made ? <Text variant="meta" style={stylesheet.madeByWords}>{formatRelativeTimeShort(returned.at, Date.now())}</Text> : null}
    </View>;
}

function ArtifactPageHeader(props: ArtifactFactsProps & Readonly<{ openThreadList: () => void; versionChoice: React.ReactNode }>) {
    return (
        <PageHeader
            testID="artifact:header"
            title={props.artifact.title || t('artifacts.untitled')}
            alwaysShowTitle
            meta={readFacts(props.artifact, props.collaboration, props.result === true, props.openThreadList)}
            navigationTrailing={props.versionChoice ?? undefined}
            details={props.result || !showsProvenanceChip(props.artifact, props.collaboration) ? undefined : (
                <View style={stylesheet.headerDetails}>
                    <ArtifactProvenanceChip {...props} />
                </View>
            )}
        />
    );
}

/**
 * Edit and History quiet, Share bordered, rare operations (Delete) behind ⋯ — in the pane and on the page. Under an
 * opened result the same operations stand in a pinned `bar`: the quiet ones as icons, History behind ⋯, Share primary.
 */
function ArtifactActions(props: Readonly<{ artifact: DecryptedArtifact;
    /** An earlier version is read, compared, downloaded and shared; changing the document starts from the newest one. */
    earlier: EarlierVersion | null; presentation: 'pane' | 'page' | 'bar';
    /** The bar of a phone's page is its bottom chrome; a pane's stands inside the pane. */
    page?: boolean; operations: ReturnType<typeof useArtifactOperations>; collaboration: DocCollaboration | null;
    threadMenuOpen: boolean; onThreadMenuOpenChange: (open: boolean) => void;
    /** A file body's View full screen and Download, quiet beside History. */
    bodyActions: ArtifactBodyActions | null; addressedScope?: ServerAccountScope }>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const styles = stylesheet;
    const { artifact } = props;
    const { deleting, remove, history, share } = props.operations;
    const canEdit = props.operations.canEdit && !props.earlier;
    const canManage = props.operations.canManage && !props.earlier;
    const { canShare } = props.operations;
    // A file body publishes its own Download. Text and pages are saved from here: beside History on an earlier version,
    // which people open to keep, and behind ⋯ on the newest, where Edit and Share lead.
    const saves = props.bodyActions === null && typeof artifact.body === 'string'
        && (isArtifactTextDocument(artifact) || isArtifactHtmlHeaderV1(artifact.rawHeader ?? artifact.header));
    const textDownload = useArtifactDownload({ actions: useArtifactBinaryActions(undefined, props.addressedScope).actions,
        artifactId: artifact.id, bodyVersion: artifact.bodyVersion, fileName: artifact.title || t('artifacts.untitled') });
    const downloads = props.bodyActions ?? (saves && props.earlier ? textDownload : null);
    const anchorRef = React.useRef<View>(null);
    const network = useArtifactNetworkEditor(artifact, canEdit, anchorRef, props.addressedScope);
    const activeScope = useActiveServerAccountScope();
    const kind = (artifact.rawHeader ?? artifact.header)?.kind;
    // Studio reads the Home the app is on, so a Design read from another Home stays a reading.
    const opensStudio = canEdit && isDesignArtifactKindV1(kind) && kind !== DESIGN_PREVIEW_ARTIFACT_KIND_V1 && (!props.addressedScope
        || selectActiveServerAccountScopeForServer(activeScope, props.addressedScope.serverId)?.accountId === props.addressedScope.accountId);
    const openStudio = async () => {
        const design = await import('@happier-dev/plugins-design');
        const subPath = design.resolveDesignStudioArtifactPath(kind, artifact.id);
        if (subPath) router.push(buildPluginAppPageRoutePath({ pluginId: design.DESIGN_PLUGIN_ID, localId: design.DESIGN_STUDIO_ID, subPath }) as Href);
    };
    const menu: PageHeaderMenuAction[] = [
        // What a saved HTML page may reach is changed here, as on its Board card (UD1028-03).
        ...(network.available ? [{ id: 'network', title: t('sessionBoard.item.actions.network'), loading: network.opening,
            testID: 'artifact:networkAction', onSelect: network.open }] : []),
        ...(saves && !props.earlier ? [{ id: 'download', title: t('files.repositoryTree.actions.download'), loading: textDownload.downloading,
            testID: 'artifact:download', onSelect: textDownload.download }] : []),
        ...(canManage ? [{ id: 'delete', title: t('artifacts.delete'), destructive: true, loading: deleting, testID: 'artifact:delete',
            onSelect: async () => { await remove(); } }] : []),
    ];
    const bar = props.presentation === 'bar';
    // Only a text document opens the text editor; a Design, a saved widget or a dashboard is edited where it lives.
    const edits = opensStudio || canEdit && (!props.addressedScope || opensInArtifactView(artifact)) && classifyArtifactBrowserKind(artifact) !== 'widget'
        && isArtifactTextDocument(artifact) && (artifact.body === undefined || artifact.body === null || typeof artifact.body === 'string');
    const edit = () => opensStudio ? openStudio() : router.push(artifactEditRoute(artifact.id, props.addressedScope?.serverId) as never);
    const openHistory = () => history(props.collaboration?.acceptedVersions);
    if (bar) {
        const { earlier } = props;
        const fullScreen = props.bodyActions?.openFullScreen;
        const viewer = [
            ...(fullScreen ? [{ id: 'fullScreen', title: t('files.viewer.viewFullScreen'), testID: 'artifact:fullScreen', icon: 'arrows-out' as const, busy: false, run: fullScreen }] : []),
            ...(downloads ? [{ id: 'saveCopy', title: t('files.repositoryTree.actions.download'), testID: 'artifact:download', icon: 'download' as const,
                busy: downloads.downloading, run: downloads.download }] : []),
        ];
        const more: PageHeaderMenuAction[] = [
            // Under an earlier version the bar only says so and leads to the latest; what it can do waits here.
            ...(earlier && canShare ? [{ id: 'share', title: t('artifacts.browser.actions.share'), testID: 'artifact:share',
                onSelect: () => share({ kind: 'view', ref: anchorRef }, artifact) }] : []),
            ...(earlier ? viewer.map(action => ({ id: action.id, title: action.title, testID: action.testID, loading: action.busy, onSelect: () => { void action.run(); } })) : []),
            ...(earlier ? [{ id: 'compare', title: t('artifacts.browser.history.compareLatest'), testID: 'artifact:compareLatest',
                onSelect: () => { history(undefined, earlier.bodyVersion); } }] : []),
            { id: 'history', title: t('artifacts.browser.actions.history'), testID: 'artifact:history', onSelect: () => { openHistory(); } },
            ...menu,
        ];
        return <PagePinnedBar testID="artifact:bar" appearance={props.page ? 'page' : 'embedded'} style={props.page ? undefined : styles.paneBar}>
            <View ref={anchorRef} collapsable={false} style={styles.bar} testID="artifact:actions">
                <View style={styles.barStart}>
                    {earlier ? <Text variant="meta" testID="artifact:earlierVersion" style={styles.madeByWords}>{t('artifacts.browser.history.earlier')}</Text> : null}
                    {edits ? <IconButton testID="artifact:edit" variant="plain" iconName="pencil-simple" accessibilityLabel={t('artifacts.browser.actions.edit')}
                        tooltip={t('artifacts.browser.actions.edit')} tooltipPlacement="top" onPress={edit} /> : null}
                    {earlier ? null : viewer.map(action => <IconButton key={action.id} variant="plain" testID={action.testID} iconName={action.icon} accessibilityLabel={action.title}
                        tooltip={action.title} tooltipPlacement="top" busy={action.busy} onPress={action.run} />)}
                    {props.collaboration ? <ArtifactThreadsMenu collaboration={props.collaboration} open={props.threadMenuOpen} onOpenChange={props.onThreadMenuOpenChange} /> : null}
                </View>
                <PageHeaderMenu testID="artifact:more" actions={more} />
                {earlier ? <RoundButton testID="artifact:viewLatest" size={props.page ? 'normal' : 'small'}
                    title={earlier.latest.bodyVersion === undefined ? t('artifacts.browser.history.viewLatest')
                        : t('sessionWork.allResults.goToVersion', { n: earlier.latest.bodyVersion })} onPress={earlier.onViewLatest} />
                    : canShare ? <RoundButton testID="artifact:share" size={props.page ? 'normal' : 'small'} title={t('artifacts.browser.actions.share')}
                        onPress={(event) => share(resolvePressTriggerAnchor(event), artifact)} /> : null}
                {network.panel}
            </View>
        </PagePinnedBar>;
    }
    return (
        <View ref={anchorRef} collapsable={false} style={[styles.actions, props.presentation === 'pane' ? styles.paneActions : null]} testID="artifact:actions">
            {edits ? (
                <RoundButton
                    testID="artifact:edit"
                    size="small"
                    display="inverted"
                    title={t('artifacts.browser.actions.edit')}
                    leading={<Icon name="pencil-simple" size={14} color={theme.colors.text.secondary} />}
                    textStyle={{ color: theme.colors.text.secondary }}
                    onPress={edit}
                />
            ) : null}
            {props.collaboration ? <ArtifactThreadsMenu collaboration={props.collaboration} open={props.threadMenuOpen} onOpenChange={props.onThreadMenuOpenChange} /> : null}
            <RoundButton
                testID="artifact:history"
                size="small"
                display="inverted"
                title={t('artifacts.browser.actions.history')}
                leading={<Icon name="clock-counter-clockwise" size={14} color={theme.colors.text.secondary} />}
                textStyle={{ color: theme.colors.text.secondary }}
                onPress={openHistory}
            />
            {props.bodyActions?.openFullScreen ? (
                <RoundButton
                    testID="artifact:fullScreen"
                    size="small"
                    display="inverted"
                    title={t('files.viewer.viewFullScreen')}
                    leading={<Icon name="arrows-out" size={14} color={theme.colors.text.secondary} />}
                    textStyle={{ color: theme.colors.text.secondary }}
                    onPress={props.bodyActions.openFullScreen}
                />
            ) : null}
            {downloads ? (
                <RoundButton
                    testID="artifact:download"
                    size="small"
                    display="inverted"
                    title={t('files.repositoryTree.actions.download')}
                    leading={<Icon name="download" size={14} color={theme.colors.text.secondary} />}
                    textStyle={{ color: theme.colors.text.secondary }}
                    loading={downloads.downloading}
                    onPress={downloads.download}
                />
            ) : null}
            {canShare ? (
                <RoundButton
                    testID="artifact:share"
                    size="small"
                    display="secondary"
                    title={t('artifacts.browser.actions.share')}
                    leading={<Icon name="share" size={14} color={theme.colors.text.primary} />}
                    onPress={(event) => share(resolvePressTriggerAnchor(event), artifact)}
                />
            ) : null}
            {menu.length > 0 ? <PageHeaderMenu testID="artifact:more" actions={menu} /> : null}
            {network.panel}
        </View>
    );
}

/**
 * The comment count, and the Doc's threads behind it: each names its passage, then who started it and
 * what they wrote, so two threads on one passage read apart. Replies, the newest comment's age and a
 * changed passage stand at the right. Choosing one shows it beside its passage, or opens it.
 */
function ArtifactThreadsMenu(props: Readonly<{ collaboration: DocCollaboration; open: boolean; onOpenChange: (open: boolean) => void }>) {
    const { theme } = useUnistyles();
    const { collaboration, open, onOpenChange: setOpen } = props;
    const items = React.useMemo(() => [...collaboration.threads.map((thread) => {
        const comment = thread.preview ? `${thread.author}: ${thread.preview}` : thread.author;
        const changed = thread.changed ? t('artifacts.browser.passage.changed') : null;
        const replies = thread.replies > 0 ? t('artifacts.browser.passage.threadReplies', { n: thread.replies }) : null;
        return {
            id: thread.id,
            testID: `artifact:comments.thread:${thread.id}`,
            // A guest's comment on the whole Doc marks no words: it leads with what was written.
            title: thread.quote || comment,
            subtitle: thread.quote ? comment : undefined,
            subtitleLines: 1,
            accessibilityLabel: [thread.quote, comment, changed, replies, formatRelativeTime(thread.lastActivityAt)].filter(Boolean).join(', '),
            rightElement: (
                <View style={stylesheet.threadMeta}>
                    {changed ? (
                        <Text variant="meta" emphasis="medium" numberOfLines={1} style={{ color: theme.colors.state.warning.textForeground }}>
                            {changed}
                        </Text>
                    ) : null}
                    <Text variant="meta" numberOfLines={1} style={stylesheet.threadReplies}>
                        {[replies, formatShortRelativeTime(thread.lastActivityAt)].filter(Boolean).join(' · ')}
                    </Text>
                </View>
            ),
        };
    }), ...collaboration.unreadableThreadIds.map(id => ({
        id, testID: `artifact:comments.thread:${id}`, title: t('session.collaboration.discussion.contentUnavailable'), disabled: true,
    })), ...((collaboration.threads.length > 0 || collaboration.unreadableThreadIds.length > 0) && collaboration.hasLockedGuestComments ? [{
        id: 'locked', testID: 'artifact:comments.locked', title: t('artifacts.browser.passage.threadsTitle'),
        subtitle: t('artifacts.browser.passage.commentsLocked'), subtitleLines: 3, disabled: true,
    // `open`: the ages are those of the moment the list is opened.
    }] : [])], [open, collaboration.hasLockedGuestComments, collaboration.threads, collaboration.unreadableThreadIds, theme.colors.state.warning.textForeground]);
    const count = collaboration.openCommentCount;
    const countStatus = collaboration.commentCountStatus;
    const anchorRef = React.useRef<View>(null);
    const sheetThreadId = collaboration.sheetThreadId;
    return (
        <>
        <View ref={anchorRef} collapsable={false}>
        <DropdownMenu
            testID="artifact:comments.menu"
            open={open}
            onOpenChange={setOpen}
            items={items}
            allowEmptySelection
            // Beside the body the comments column already says there are none; the list only says it where no column shows.
            emptyLabel={countStatus === 'ready' && count === 0 && !collaboration.marginShown
                ? <DocCommentsColumnState status="ready" locked={collaboration.hasLockedGuestComments} /> : null}
            onSelect={(id) => {
                setOpen(false);
                collaboration.selectThread(id);
            }}
            placement="bottom"
            // A body tap far down the Doc opens this list too: a phone's anchored panel flips above the tap when below is short.
            popoverAccessibilityLabel={t('artifacts.browser.passage.threadsTitle')}
            // A phone lists the Doc's threads in the shared bottom sheet over the Doc (lab L8-STp).
            popoverPhonePresentation="sheet"
            popoverAnchorAlign="start"
            matchTriggerWidth={false}
            showCategoryTitles={false}
            popoverPortalWebTarget="body"
            trigger={({ toggle }) => (
                <PageHeaderCountAction testID="artifact:comments" count={count} icon="chat-circle"
                    accessibilityLabel={countStatus === 'loading'
                        ? t('artifacts.browser.passage.threadsTitle')
                        : countStatus === 'unavailable'
                            ? t('artifacts.browser.passage.countUnavailable')
                            : t('artifacts.browser.passage.count', { count: count ?? 0 })}
                    disabled={countStatus !== 'ready' || (items.length === 0 && (count !== 0 || collaboration.marginShown))}
                    onPress={toggle}
                />
            )}
        />
        </View>
        {/* Without a margin, a chosen thread's card comes up over the Doc: the same card as beside the passage. */}
        {sheetThreadId ? (
            <Popover
                open
                anchorRef={anchorRef}
                placement="bottom"
                maxWidthCap={420}
                phonePresentation="sheet"
                accessibilityLabel={t('artifacts.browser.passage.threadsTitle')}
                onRequestClose={collaboration.closeThreadSheet}
                backdrop={{ enabled: false }}
                portal={MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS}
            >
                {() => <View style={stylesheet.threadSheet}>{collaboration.margin.renderCard(sheetThreadId)}</View>}
            </Popover>
        ) : null}
        </>
    );
}

/** The Doc stays readable from what the app already holds; one quiet line says why nothing new arrives. */
function DocHomeUnreachable({ serverId }: Readonly<{ serverId?: string }>) {
    const unavailable = useActiveHomeUnavailable();
    if (!unavailable) return null;
    return <View style={stylesheet.unreachable}><HomeReachabilityGate variant="line" relevantServerIds={serverId ? [serverId] : undefined}>{null}</HomeReachabilityGate></View>;
}

/** The comments column without thread cards (lab L8 ST loading / none): coming, none yet, or unavailable. */
function DocCommentsColumnState(props: Readonly<{ status: DocCollaboration['commentCountStatus']; locked: boolean }>) {
    const { theme } = useUnistyles();
    if (props.status === 'loading') return <ArtifactPassageThreadCardPlaceholder />;
    if (props.status === 'ready' && !props.locked) return <NoCommentsYet />;
    return (
        <View style={stylesheet.noComments} testID={props.status === 'ready' ? 'artifact:comments.locked' : 'artifact:comments.unavailable'}>
            <Icon name="chat-circle" size={20} color={theme.colors.text.tertiary} />
            <Text variant="meta" style={stylesheet.noCommentsHint}>{props.status === 'ready' ? t('artifacts.browser.passage.commentsLocked')
                : t('artifacts.browser.passage.commentsUnavailable')}</Text>
        </View>
    );
}

/** No comments yet: how to start, in the Doc's own words (lab L8 ST none), in its column or the Comments list. */
function NoCommentsYet() {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    return (
        <View style={styles.noComments} testID="artifact:comments.empty">
            <Icon name="chat-circle" size={20} color={theme.colors.text.tertiary} />
            <Text variant="label" emphasis="semiBold" style={styles.noCommentsTitle}>{t('artifacts.browser.passage.noComments')}</Text>
            <Text variant="meta" style={styles.noCommentsHint}>{t('artifacts.browser.passage.noCommentsHint')}</Text>
        </View>
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    // The thread card over the Doc keeps the page's gutters, as the margin keeps the column's.
    threadSheet: { paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s16 },
    unreachable: {
        marginBottom: theme.space.s12,
    },
    threadMeta: { flexDirection: 'row', alignItems: 'center', flexShrink: 0, gap: theme.space.s8 },
    threadReplies: { color: theme.colors.text.tertiary, fontVariant: ['tabular-nums'] },
    noComments: {
        alignSelf: 'stretch',
        alignItems: 'center',
        gap: theme.space.s6,
        paddingHorizontal: theme.space.s20,
        paddingVertical: theme.space.s20,
    },
    noCommentsTitle: {
        color: theme.colors.text.primary,
    },
    noCommentsHint: {
        color: theme.colors.text.secondary,
        textAlign: 'center',
    },
    // The pane's one text edge, the inset its header title uses, so facts, actions and body start under the title (F8).
    paneColumn: {
        paddingHorizontal: PANE_TEXT_INSET_PX,
        paddingTop: theme.space.s4,
        paddingBottom: theme.space.s32,
    },
    facts: {
        gap: theme.space.s8,
    },
    factLine: {
        fontSize: 12.5,
        lineHeight: 17,
        color: theme.colors.text.tertiary,
        fontVariant: ['tabular-nums'],
    },
    actions: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: theme.space.s6,
    },
    paneActions: {
        marginTop: 14,
    },
    result: { flex: 1, minHeight: 0, minWidth: 0 },
    resultBody: { marginTop: theme.space.s12 },
    // The lab's closing line: a hairline, then the maker on one row.
    madeBy: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: theme.space.s6,
        marginTop: theme.space.s20,
        paddingTop: theme.space.s12,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.subtle,
    },
    madeByWords: { color: theme.colors.text.secondary },
    paneBar: {
        paddingHorizontal: PANE_TEXT_INSET_PX,
        paddingVertical: theme.space.s10,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.subtle,
    },
    bar: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    barStart: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: theme.space.s4 },
    paneRule: {
        height: 1,
        backgroundColor: theme.colors.border.subtle,
        marginTop: 14,
        marginBottom: theme.space.s16,
    },
    headerDetails: {
        marginTop: theme.space.s10,
        marginBottom: theme.space.s6,
    },
}));
