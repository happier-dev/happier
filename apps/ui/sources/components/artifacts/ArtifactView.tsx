import * as React from 'react';
import type { ReviewRoundEvidenceAddressV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';

import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, isDesignArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ARTIFACT_HTML_BUNDLE_MIME_V1, isArtifactHtmlHeaderV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import type { ArtifactRevisionAcceptanceV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { readArtifactReviewTextV1 } from '@happier-dev/protocol/artifacts/artifactExportV1';
import { readArtifactReturnedV1, readReturnedBodyVersionV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { readReturnedItemArtifactV1 } from '@happier-dev/protocol/artifacts/returnedItemArtifactV1';
import { PANE_TEXT_INSET_PX } from '@/components/ui/layout/headerBand';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { Platform, View, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { usePublishCurrentUiContext } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import type { CurrentUiContextMountedEnrichment } from '@/components/appShell/currentUiContext/currentUiContextModel';
import { Redirect, useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton, RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { PageHeader, type PageHeaderMetaFact } from '@/components/ui/layout/PageHeader';
import { PageHeaderCountAction, PageHeaderMenu, type PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { NavigationChromeTitle } from '@/components/ui/layout/navigationTitleChrome';
import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { formatRelativeTime, formatShortRelativeTime } from '@/utils/time/formatShortRelativeTime';
import { ResultAccepted, ResultChecks } from '@/components/results/ResultChecks';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { PaneLoadingFallback } from '@/components/ui/panels/PaneLoadingFallback';
import { Text } from '@/components/ui/text/Text';
import type { ArtifactAudience } from '@/sync/domains/artifacts/artifactAudience';
import { projectArtifactOwnerFacts } from '@/sync/domains/artifacts/artifactOwnerAccess';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { useCompactRelativeTime } from '@/components/sessions/agents/presentation/agentActivityClock';
import { useAccountContentRelink } from '@/components/settings/account/useAccountContentRelink';
import { t } from '@/text';
import { selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { artifactEditRoute, artifactViewRoute } from './artifactViewRoute';
import { ArtifactConnectedEditor, useArtifactConnectedEditor } from './ArtifactConnectedEditor';
import { ArtifactOfficeComputerAway, readArtifactOfficeFormat } from './ArtifactOfficeComputerAway';
import { ArtifactBodyReadFailure, readArtifactSignInTeamId } from './ArtifactBodyReadFailure';
import { ArtifactNotFound } from './ArtifactNotFound';
import { ReturnedItemAddress } from './ReturnedItemAddress';

import {
    readArtifactBodyText,
    classifyArtifactBrowserKind,
    classifyArtifactViewKind,
    isArtifactTextDocument,
    readArtifactCodeLanguage,
    readArtifactMakerSessionId,
    readArtifactProvenance,
    artifactTextNamesItself,
    isArtifactReaderRoute,
    opensInArtifactView,
    resolveArtifactOpenRoute,
} from './artifactBrowserModel';
import { artifactKindFact, artifactKindLabel } from './artifactKindPresentation';
import { presentLockedArtifact } from './presentLockedArtifact';
import { ArtifactFileProvenance, ArtifactProvenanceLabel, isSharedReader, readArtifactProvenanceFallback, ResultTaskLink, useResultTask, type ArtifactFileProvenanceAddress } from './ArtifactProvenance';
import { useArtifactAudience } from './useArtifactAudience';
import { readArtifactOperationCapabilities, useArtifactOperations } from './useArtifactOperations';
import { useArtifactNetworkEditor } from './useArtifactNetworkEditor';
import { isArtifactKindRefused, readArtifactKindRefusalHeader, useArtifactBody, type ArtifactBodyState } from './useArtifactBody';
import { ArtifactBodyActionsProvider, useArtifactBodyActionsHost, type ArtifactBodyActions } from './artifactBodyActions';
import { ArtifactBody } from './ArtifactBody';
import type { ArtifactFilePosition } from './artifactDetailsTab';
import { endsOpenedArtifact, useArtifactVersion, type ArtifactVersionRead } from './useArtifactVersion';
import { ArtifactVersionChoice } from './ArtifactVersionChoice';
import { useAskForChange } from './useAskForChange';
import { useArtifactDownload } from './useArtifactDownload';
import { useArtifactBinaryActions } from './ArtifactBinaryBody';
import { TeamSignInRequiredCard } from '@/components/teams/entry/TeamSignInRequiredCard';
import { useActiveServerAccountScope, useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { buildConnectedEditorRows } from '@/components/workspaces/files/file/FilePageHeader';
import { useDocCollaboration, type DocCollaboration } from './useDocCollaboration';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginAppPageRoutePath';
import { isReviewArtifact, ReviewDetailHost } from '@/components/reviews/detail/ReviewDetailHost';
import { ReviewDetailState } from '@/components/reviews/detail/ReviewDetailView';
import type { PluginReviewPageSelection } from '@/components/plugins/pages/pluginPageRoute';
import { ArtifactPassageThreadCardPlaceholder } from './ArtifactPassageThreadCard';
import { clearDocReturn, peekDocReturn, trackDocScroll } from './docThreadReturn';
import { HomeReachabilityGate, useActiveHomeUnavailable } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { UseResultAgainButton } from '@/components/workflows/repeat/UseResultAgainButton';
import { useRepeatResultRow } from '@/components/workflows/repeat/useRepeatResultRow';
import { useDeviceType } from '@/utils/platform/responsive';
import { MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS, Popover } from '@/components/ui/popover';
import type { ScrollView, NativeScrollEvent, NativeSyntheticEvent } from 'react-native';
import { useDocumentReview } from './review/useDocumentReview';
import { useDocumentReviewMargin } from './review/useDocumentReviewMargin';
import { useDocumentReviewSteps, type DocumentReviewSteps } from './review/DocumentReviewSteps';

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
    owningTask?: TaskResourceAddressV1;
    reviewAddress?: ReviewRoundEvidenceAddressV1;
    /** The place in that version to open at, for a file whose viewer reads places. */
    filePosition?: ArtifactFilePosition;
    /** Shows another version of an opened one in the same place. A pane's own head carries the choice (`ArtifactVersionChoice`). */
    onChooseVersion?: (bodyVersion: number) => void;
    /** Told the entry as it stands now once it is read, for a head outside the view. */
    onOpened?: (latest: DecryptedArtifact) => void;
    /** Told whether the entry isn't there for this person, so a head outside the view offers nothing on it. */
    onNotFound?: (notFound: boolean) => void;
    /** The conversation a pane stands beside. */
    besideSessionId?: string;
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
    // A file's page stays too: it opens the next version in its own frame, and shows the one before while that one can't be read.
    const openedFileRef = React.useRef<Readonly<{ key: string; listed: boolean; body: typeof body }> | null>(null);
    const listed = props.artifact !== null;
    if (body.state === 'ready' && artifact?.isDecrypted && artifact.body !== null && typeof artifact.body === 'object') {
        openedFileRef.current = { key: reviewKey, listed, body: { ...body, result: body.result ?? { artifact } } };
    } else if (openedFileRef.current?.key !== reviewKey || (openedFileRef.current.listed && !listed) || props.artifact?.isDecrypted === false
        || !(body.state === 'loading' || (body.state === 'failed' && !endsOpenedArtifact(body.failure)))) {
        openedFileRef.current = null;
    }
    const openedFile = body.state === 'ready' ? null : openedFileRef.current?.body ?? null;
    if (signInTeamId) {
        const card = <TeamSignInRequiredCard testID="artifact:teamSignInRequired" teamId={signInTeamId}
            serverId={props.lifetime?.scope.serverId ?? activeServerId} />;
        return props.presentation === 'page'
            ? <><NavigationChromeTitle title={t('artifacts.kind')} pageTitle={t('teams.entry.ssoRequiredTitle')} />{card}</> : card;
    }
    const item = readReturnedItemArtifactV1(readArtifactKindRefusalHeader(body) ?? (artifact?.isDecrypted ? artifact.rawHeader ?? artifact.header : null));
    if (item) return <ReturnedItemAddress item={item} serverId={props.lifetime?.scope.serverId ?? activeServerId} page={props.presentation === 'page'} />;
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
    return <ArtifactDocumentView {...props} body={openedFile ?? body} readFailure={openedFile && body.state === 'failed' ? body : undefined} />;
}

/** Exactly the version a link names. While it is the newest it is the ordinary page; a later save leaves it open. */
function ArtifactVersionView(props: React.ComponentProps<typeof ArtifactView> & Readonly<{ bodyVersion: number }>): React.ReactElement {
    const read = useArtifactVersion(props.artifactId, props.bodyVersion, props.lifetime);
    const router = useRouter();
    const latestHref = artifactViewRoute(props.artifactId, { serverId: read.lifetime?.scope.serverId });
    const latestVersion = read.latest?.bodyVersion;
    const { onOpened } = props;
    const latest = read.latest;
    React.useEffect(() => { if (latest) onOpened?.(latest); }, [latest, onOpened]);
    const shown = read.result?.artifact ?? latest;
    // A result stays one: its newest version opens in the same place, as its version menu does. Any other Document's page
    // leads to the page it is edited on, except for a reader, who would find less there than here.
    const staysHere = props.presentation === 'pane'
        || shown !== null && (readReturnedMark(shown) !== null || !readArtifactOperationCapabilities(latest).canEdit);
    const viewLatest = () => {
        if (staysHere && props.onChooseVersion && latestVersion !== undefined) props.onChooseVersion(latestVersion);
        else if (props.presentation === 'page') router.push(latestHref as never);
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

/** Marks work that came back: whose it is, and when. Null for any other Document. */
function readReturnedMark(artifact: DecryptedArtifact) {
    return readArtifactReturnedV1(artifact.provenance);
}

/** Whether this very version is what a helper gave back: not a later one saved over it, nor a person's own. */
function cameBackAs(artifact: DecryptedArtifact, bodyVersion: number): boolean {
    const returned = readReturnedMark(artifact);
    return returned !== null && returned.by.kind !== 'account' && readReturnedBodyVersionV1(returned) === bodyVersion;
}

/** A newer version exists than the one that is open. */
type EarlierVersion = Readonly<{ latest: DecryptedArtifact; bodyVersion: number; onViewLatest: () => void }>;

function ArtifactDocumentView(props: React.ComponentProps<typeof ArtifactView> & Readonly<{
    body: ReturnType<typeof useArtifactBody> | ArtifactVersionRead;
    earlier?: EarlierVersion | null;
    latestVersion?: number;
    /** The row the app holds for it, which names what was pressed while the read itself has nothing to show. */
    pressed?: DecryptedArtifact | null;
    /** The next version couldn't be read: the one before stands, with this said above it. */
    readFailure?: Readonly<{ failure?: unknown; retry: () => void }>;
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
    // History uses the newest revision. Sharing changes arrive on the Home's row independently of a body revision.
    const currentArtifact = earlier?.latest ?? artifact;
    const inventory = props.pressed ?? props.artifact;
    const liveArtifact = React.useMemo(() => !addressedScope && currentArtifact && inventory
        && inventory.id === currentArtifact.id && inventory.sourceServerId === currentArtifact.sourceServerId
        ? {
            ...currentArtifact,
            publicAudience: inventory.publicAudience ?? currentArtifact.publicAudience,
            hasOpenDesignPreviewLink: inventory.hasOpenDesignPreviewLink,
            hasOpenLinkedPublication: inventory.hasOpenLinkedPublication,
        }
        : currentArtifact, [addressedScope, currentArtifact, inventory]);
    const operations = useArtifactOperations(liveArtifact, props.onDeleted, addressedScope);
    // Membership is an independent authenticated read: the known Artifact identity starts it
    // beside the body read, while prose-dependent thread placement waits for opened content.
    const collaboration = useDocCollaboration(earlier ? null : liveArtifact, operations.canEdit, addressedScope, body.state === 'loading');
    const activeScope = useActiveServerAccountScope();
    const scope = addressedScope ?? (artifact?.sourceServerId && activeScope
        ? selectActiveServerAccountScopeForServer(activeScope, artifact.sourceServerId) : activeScope);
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
    // Who read this Document, version by version; what they found stands among its comments.
    const text = body.state === 'ready' && artifact?.isDecrypted && isArtifactTextDocument(artifact) && typeof artifact.body === 'string' ? artifact.body : null;
    // A reader gets the words, not the envelope some kinds are stored in, so its findings are placed in those words.
    const readText = React.useMemo(() => text === null || artifact === null ? null : readArtifactBodyText(artifact, text), [artifact, text]);
    const canReviewText = React.useMemo(() => {
        if (body.state !== 'ready' || !artifact?.isDecrypted) return false;
        return readArtifactReviewTextV1({ header: artifact.rawHeader ?? artifact.header ?? null, body: artifact.body ?? null }).ok;
    }, [artifact, body.state]);
    const review = useDocumentReview({ artifactId: props.artifactId, owningTask: props.owningTask, shownVersion: artifact?.bodyVersion,
        reviewAddress: props.reviewAddress, scope, enabled: canReviewText });
    const router = useRouter();
    const { onChooseVersion } = props;
    const openVersion = React.useCallback((bodyVersion: number) => {
        if (onChooseVersion) onChooseVersion(bodyVersion);
        else router.push(artifactViewRoute(props.artifactId, { serverId: scope?.serverId, bodyVersion }) as never);
    }, [onChooseVersion, props.artifactId, router, scope?.serverId]);
    const findings = React.useMemo(() => review.findings && earlier !== null ? { ...review.findings, onLeave: null, onUndo: null } : review.findings,
        [earlier !== null, review.findings]);
    // Comment threads are placed in the stored body; inside an envelope their places would fall on other words.
    const readMargin = useDocumentReviewMargin({ threads: readText === text ? margin : undefined, findings, source: readText,
        revision: artifact?.bodyVersion === undefined ? null : { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion }, onOpenVersion: openVersion });
    const activeLifetime = useActiveServerAccountScopeLifetime();
    // The Tasks page shows the Home the app is on, so only a result from there leads to its Task.
    const returnedBy = artifact === null || isSharedReader(artifact.access) ? undefined : readReturnedMark(artifact)?.by.kind;
    const mayHaveTask = returnedBy !== undefined && returnedBy !== 'account' && areServerAccountScopesEqual(scope, activeScope);
    const task = useResultTask(mayHaveTask ? activeLifetime : null, props.artifactId, openedVersion);
    const [accepted, setAccepted] = React.useState<Readonly<{ read: typeof body.result; acceptance: ArtifactRevisionAcceptanceV1 }> | null>(null);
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
    // Under the text who read it, at the page's foot what the person asks for (agents-at-work lab, story 6).
    const steps = useDocumentReviewSteps({ review, owningTask: props.owningTask, artifact: canReviewText ? artifact : null, scope, lifetime: props.lifetime ?? (areServerAccountScopesEqual(scope, activeScope) ? activeLifetime : null),
        canChange: operations.canEdit, canStart: areServerAccountScopesEqual(scope, activeScope), column: props.presentation === 'pane' ? null : docColumn ? 'wide' : 'reading', earlier: earlier !== null });

    const askForChange = useAskForChange({ artifactId: props.artifactId, title: artifact?.title || t('artifacts.untitled'), bodyVersion: artifact?.bodyVersion,
        sessionId: openedVersion !== undefined && artifact?.isDecrypted && !earlier && (text === null || operations.canEdit) ? readArtifactMakerSessionId(artifact) ?? props.besideSessionId ?? null : null,
        scope,
        besideSessionId: props.besideSessionId });

    const onRelink = useAccountContentRelink(router, scope);
    const known = artifact ?? props.pressed ?? null;
    const kind = known?.isDecrypted ? classifyArtifactViewKind(known) : null;
    const notFound = body.state === 'missing' || (artifact === null && body.state === 'ready');
    const { onNotFound } = props;
    React.useEffect(() => { onNotFound?.(notFound); }, [notFound, onNotFound]);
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
            <ArtifactBody artifact={body.result?.artifact ?? artifact} prepared={body.result} onRetry={body.retry} margin={readMargin} lifetime={props.lifetime}
                canEdit={operations.canEdit && !props.earlier} filePosition={props.filePosition} />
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
    const officeScope = fileSourceLifetime?.scope ?? activeFileSourceScope;
    const computerAway = officeScope && !earlier && operations.canEdit && body.state === 'ready'
        ? <ArtifactOfficeComputerAway artifact={body.result?.artifact ?? artifact} scope={officeScope} readSelection={bodyActions?.readSelection} /> : null;
    const unreachable = <>
        <DocHomeUnreachable serverId={addressedScope?.serverId} />
        {computerAway}
        <ConnectedEditorNotice />
        {props.readFailure ? <ArtifactBodyReadFailure title={t('artifacts.browser.newerNotShown')} failure={props.readFailure.failure} onRetry={props.readFailure.retry} /> : null}
    </>;
    // Whether exactly this version was accepted, as its read says; the answer to a press stands until that read comes back.
    const acceptance = openedVersion === undefined ? undefined : accepted?.read === body.result ? accepted.acceptance : body.result?.acceptance;
    const accept = openedVersion !== undefined && acceptance === null && !earlier && operations.canEdit ? async () => {
        const read = body.result;
        const receipt = await operations.accept(openedVersion);
        if (receipt) setAccepted({ read, acceptance: receipt });
        body.retry();
    } : null;
    const actions = { artifact, earlier, operations, collaboration, threadMenuOpen, onThreadMenuOpenChange, addressedScope, bodyActions, askForChange };
    const facts = { artifact, collaboration, provenanceAddress, fileFacts: bodyActions?.facts };
    // Any saved Document shows its versions there; other kinds once they were opened as a result. A side pane's head has its own.
    const newestVersion = artifact.bodyVersion;
    const versionChoice = openedVersion !== undefined && props.presentation === 'page' && onChooseVersion
        || openedVersion === undefined && text !== null && newestVersion !== undefined && newestVersion > 1
        ? <ArtifactVersionChoice artifactId={artifact.id} bodyVersion={openedVersion ?? artifact.bodyVersion!} latestVersion={openedVersion === undefined ? newestVersion : props.latestVersion} home={addressedScope} onChoose={openVersion} /> : null;
    // An opened result reads as one, wherever it stands: the work, what can be done with it, what it is, and who made it.
    // On a phone a Document's actions stand at the page's foot (labs 4-3, 6-review); a page or a picture keeps them right under it (lab 2-8).
    const pinned = phone && classifyArtifactViewKind(artifact) === 'document';
    const resultActions = openedVersion === undefined || body.state === 'loading' ? null
        : <ArtifactActions {...actions} presentation="result" pinned={pinned ? props.presentation : undefined} review={steps.steps} asking={steps.asking} onAccept={accept} />;
    const result = openedVersion === undefined ? null : <>
        {unreachable}
        {content}
        <ResultAccepted acceptance={acceptance} bodyVersion={openedVersion} actionsFollow={!pinned} />
        {!pinned ? resultActions : acceptance || earlier ? null : <View style={styles.factsUnderWork} />}
        {earlier ? null : <ArtifactResultFacts {...facts} artifact={liveArtifact ?? artifact} openThreadList={openThreadList} />}
        {openedVersion === undefined ? null : <ResultChecks checks={artifact.provenance?.checks} bodyVersion={openedVersion}
            cameBack={cameBackAs(artifact, openedVersion)} serverId={fileSourceServerId} />}
        <ArtifactMadeBy {...facts} task={task} />
        {steps.end}
    </>;
    // An opened result has those steps among its actions, which a Document on a phone pins at its foot; one request under way stands there everywhere.
    const foot = result && !steps.asking ? pinned ? resultActions : null : steps.bar;
    // The page keeps its place, and what is open in it, when its foot comes and goes.
    const withFoot = (page: React.ReactElement, head: React.ReactNode = null) => {
        const whole = <View style={styles.withFoot}>{page}{foot}</View>;
        const format = readArtifactOfficeFormat(artifact);
        return format === null ? whole : <ArtifactConnectedEditor artifact={artifact} format={format} prepared={body.result} head={head}
            requester={areServerAccountScopesEqual(officeScope, activeScope) ? activeLifetime : null} lifetime={props.lifetime} canEdit={operations.canEdit}
            superseded={earlier !== null || props.readFailure !== undefined || (inventory?.bodyVersion ?? 0) > (artifact.bodyVersion ?? 0)}
            onViewLatest={earlier?.onViewLatest} onRetry={body.retry} onDownload={bodyActions?.download ?? undefined}
            editing={bodyActions?.editing === true}>{whole}</ArtifactConnectedEditor>;
    };
    if (props.presentation === 'pane') {
        if (result) return withFoot(<ItemList testID="artifact:pane"><View style={styles.paneColumn}>{result}</View></ItemList>);
        return withFoot(
            <ItemList testID="artifact:pane">
                <View style={styles.paneColumn}>
                    <View style={styles.paneHead}>
                        <View style={styles.paneFacts}><ArtifactFacts {...facts} versionShown={versionChoice !== null} /></View>
                        {versionChoice}
                    </View>
                    <ArtifactActions {...actions} presentation="pane" />
                    <View style={styles.paneRule} />
                    {unreachable}
                    {content}
                    {steps.end}
                </View>
            </ItemList>
        );
    }
    const pageHead = <ArtifactPageHeader {...facts} result={openedVersion !== undefined} bodyState={body.state} openThreadList={openThreadList}
        versionChoice={versionChoice} />;
    return withFoot(
        <ItemList testID="artifact:page" ref={scroller} pageColumn={docColumn ? 'wide' : 'reading'}
            onScroll={onScroll} scrollEventThrottle={64} onContentSizeChange={onContentSizeChange}>
            {pageHead}
            <ItemGroup surface="none">
                {result ? <BareSectionContent>{result}</BareSectionContent> : <>
                    {/* The title keeps the whole column; the artifact's operations sit under its facts, as in the pane. */}
                    <ArtifactActions {...actions} presentation="page" />
                    <View style={styles.paneRule} />
                    {unreachable}
                    <BareSectionContent>{content}</BareSectionContent>
                    {steps.end ? <BareSectionContent>{steps.end}</BareSectionContent> : null}
                </>}
            </ItemGroup>
        </ItemList>, pageHead
    );
}

/** What came back from the person's own editor, over the file. */
function ConnectedEditorNotice() {
    return <>{useArtifactConnectedEditor().notice}</>;
}

function readFacts(artifact: DecryptedArtifact, collaboration: DocCollaboration | null, options: Readonly<{
    /** How long ago it was edited, from the clock of the component that shows it. */
    age: string;
    versionShown: boolean;
    result?: boolean;
    openThreadList?: () => void;
    fileFacts?: string;
    audience?: ArtifactAudience | null;
}>): readonly PageHeaderMetaFact[] {
    const { age, versionShown, result, openThreadList, fileFacts, audience = collaboration?.audience ?? null } = options;
    const kind = artifactKindFact(classifyArtifactViewKind(artifact), readArtifactCodeLanguage(artifact));
    // A Doc with collaboration leads with the version being read and ends with who it reaches (K1-R);
    // a fact that is not known yet is left out rather than guessed.
    // A version that stands in the head isn't said a second time.
    const lead: PageHeaderMetaFact = !versionShown && collaboration && collaboration.version !== null
        ? { key: 'version', text: t('artifacts.browser.facts.version', { n: collaboration.version }), icon: kind.icon }
        : { key: 'kind', text: fileFacts ?? kind.label, icon: kind.icon };
    // A page snapshot is dated by what it shows, not by when it was filed.
    const returned = readReturnedMark(artifact);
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
            : t('artifacts.browser.facts.edited', { age }) },
        ...(audience?.shared == null ? [] : [audience.shared
            ? { key: 'audience', icon: 'users' as const, text: audience.team
                ? t('artifacts.browser.facts.sharedWithTeam', { team: audience.team })
                : t('artifacts.browser.facts.shared') }
            : { key: 'audience', icon: 'lock' as const, text: t(result ? 'memoryContext.memory.accessPrivate' : 'artifacts.browser.facts.onlyYou') }]),
    ];
}

/** When an agent gave it back: an opened result ends with that, also when no file stands behind it. */
function readAgentReturnedAt(artifact: DecryptedArtifact): number | undefined {
    const returned = readReturnedMark(artifact);
    return returned && returned.by.kind !== 'account' ? returned.at : undefined;
}

/** Where it came from: a real source, or who shared it; nothing when it is simply the viewer's own. */
function showsProvenanceChip(artifact: DecryptedArtifact, collaboration: DocCollaboration | null, dated = false): boolean {
    if (dated && readAgentReturnedAt(artifact) !== undefined) return true;
    // A Doc's audience line already says whose it is and who has it; the fallback chip would repeat it.
    return readArtifactProvenance(artifact) !== null || (collaboration === null && readArtifactProvenanceFallback(artifact) !== null);
}

type ArtifactFactsProps = Readonly<{
    artifact: DecryptedArtifact;
    collaboration: DocCollaboration | null;
    provenanceAddress: ArtifactFileProvenanceAddress;
    /** What the open file says about itself, for its kind alone. */
    fileFacts?: string;
    /** Opened as a result, at one version: its head carries the version, and who made it closes it. */
    result?: boolean;
    /** The version stands beside these facts as a choice. */
    versionShown?: boolean;
}>;

function ArtifactProvenanceChip(props: ArtifactFactsProps & Readonly<{ dated?: boolean }>) {
    if (!showsProvenanceChip(props.artifact, props.collaboration, props.dated)) return null;
    const provenance = readArtifactProvenance(props.artifact);
    const header = props.artifact.rawHeader ?? props.artifact.header;
    // What an agent gave back says whose work it is, whatever kind of file it is and wherever it lay.
    const returned = readReturnedMark(props.artifact);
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
            access={props.artifact.access}
            // A file that was copied says from where and when by itself.
            madeAt={props.dated ? readAgentReturnedAt(props.artifact) : undefined}
            presentation="chip"
            serverId={props.provenanceAddress.serverId}
            testID="artifact:provenance"
        />
    );
}

/** The pane's identity line: where it came from, then its kind and age (the pane band holds the title). */
function ArtifactFacts(props: ArtifactFactsProps) {
    const styles = stylesheet;
    const age = useCompactRelativeTime(props.artifact.updatedAt);
    const facts = readFacts(props.artifact, props.collaboration, { age, versionShown: props.versionShown === true, fileFacts: props.fileFacts });
    return (
        <View style={styles.facts}>
            <ArtifactProvenanceChip {...props} />
            <Text style={styles.factLine}>{facts.map((fact) => fact.text).join(' · ')}</Text>
        </View>
    );
}

/** Under the newest version of an opened result and its actions: what it is. An earlier one says so among its actions (lab agents-at-work, story 2 "Look at one"). */
function ArtifactResultFacts(props: Omit<React.ComponentProps<typeof ArtifactResultFactsLine>, 'audience'> & Pick<ArtifactFactsProps, 'provenanceAddress'>) {
    const { artifact } = props;
    // A Doc's own page already reads who has it; any other result asks once, here, where it is said.
    const audience = useArtifactAudience(props.collaboration ? null : {
        artifactId: artifact.id, header: artifact.rawHeader ?? {}, ...projectArtifactOwnerFacts(artifact),
        access: artifact.access, publicAudience: artifact.publicAudience,
    }, props.provenanceAddress.serverId ?? undefined);
    return <ArtifactResultFactsLine {...props} audience={props.collaboration?.audience ?? audience} />;
}

export function ArtifactResultFactsLine(props: Pick<ArtifactFactsProps, 'artifact' | 'collaboration' | 'fileFacts'>
    & Readonly<{ openThreadList: () => void; audience: ArtifactAudience | null }>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const age = useCompactRelativeTime(props.artifact.updatedAt);
    const facts = readFacts(props.artifact, props.collaboration, { age, versionShown: true, result: true, openThreadList: props.openThreadList, fileFacts: props.fileFacts, audience: props.audience });
    const audience = facts.find(fact => fact.key === 'audience');
    return <View style={styles.resultFactRow} testID="artifact:facts">
        <Text style={[styles.factLine, styles.resultFacts]}>{facts.filter(fact => fact !== audience).map((fact, index) => <React.Fragment key={fact.key}>
            {index > 0 ? ' · ' : null}
            {fact.onPress ? <Text testID={fact.testID} accessibilityRole="button" accessibilityLabel={fact.accessibilityLabel} style={styles.factPress} onPress={fact.onPress}>{fact.text}</Text> : fact.text}
        </React.Fragment>)}</Text>
        {audience ? <View style={styles.resultAudience}>
            <Icon name={audience.icon ?? 'lock'} size={14} color={theme.colors.text.secondary} />
            <Text style={[styles.factLine, styles.resultFacts]}>{audience.text}</Text>
        </View> : null}
    </View>;
}

/** Who made an opened result, when, and for which Task: the last thing on it (lab agents-at-work, story 2 "Look at one"). */
function ArtifactMadeBy({ task, ...props }: ArtifactFactsProps & Readonly<{ task: React.ComponentProps<typeof ResultTaskLink>['task'] | null }>) {
    if (!task && !showsProvenanceChip(props.artifact, props.collaboration, true)) return null;
    return <View style={stylesheet.madeBy} testID="artifact:madeBy">
        <ArtifactProvenanceChip {...props} dated />
        {task ? <ResultTaskLink task={task} /> : null}
    </View>;
}

function ArtifactPageHeader(props: ArtifactFactsProps & Readonly<{ openThreadList: () => void; versionChoice: React.ReactNode;
    bodyState: ArtifactBodyState }>) {
    // A text that begins with its own title is the page's heading; the head still names the tab and a phone's bar.
    // Without that text, the head says what couldn't be opened.
    const namesItself = props.bodyState !== 'failed' && artifactTextNamesItself(props.artifact);
    const age = useCompactRelativeTime(props.artifact.updatedAt);
    return (
        <PageHeader
            testID="artifact:header"
            title={props.artifact.title || t('artifacts.untitled')}
            // A phone names an opened result in its bar, beside Back, so the work itself comes first.
            alwaysShowTitle={props.result !== true && namesItself !== true}
            alwaysShowBack={props.result !== true}
            titleControl={namesItself ? <View /> : undefined}
            titlePending={namesItself === null && props.bodyState === 'loading'}
            meta={props.result ? undefined : readFacts(props.artifact, props.collaboration, { age, versionShown: props.versionChoice !== null, openThreadList: props.openThreadList, fileFacts: props.fileFacts })}
            navigationTrailing={props.versionChoice ?? undefined}
            {...(props.versionChoice === null || props.result && !namesItself ? {} : { actionsLayout: 'inline' as const })}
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
 * opened `result` one leads (open the page, save the file, or go to the newest), the way back to its Agent stands
 * beside it, and everything rarer waits behind ⋯. While nobody accepted the newest version, accepting it leads. Once
 * a reader found something, putting that right leads. `pinned` at a phone's foot, the leading one stands on the right, or as wide as the screen when it puts something right.
 */
export function ArtifactActions(props: Readonly<{ artifact: DecryptedArtifact;
    /** An earlier version is read, compared, downloaded and shared; changing the document starts from the newest one. */
    earlier: EarlierVersion | null; presentation: 'pane' | 'page' | 'result';
    askForChange: (() => void) | null;
    /** Pinned at the foot of a phone's page, or of a pane on it. */
    pinned?: 'pane' | 'page';
    /** What can be asked for about a Document somebody read; while one request is under way nothing else is asked for. */
    review?: DocumentReviewSteps | null; asking?: boolean; operations: ReturnType<typeof useArtifactOperations>; collaboration: DocCollaboration | null;
    /** Accepts that version, for who may. */
    onAccept?: (() => void) | null;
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
    const saves = !props.bodyActions?.download && typeof artifact.body === 'string'
        && (isArtifactTextDocument(artifact) || isArtifactHtmlHeaderV1(artifact.rawHeader ?? artifact.header));
    const textDownload = useArtifactDownload({ actions: useArtifactBinaryActions(undefined, props.addressedScope).actions,
        artifactId: artifact.id, bodyVersion: artifact.bodyVersion, fileName: artifact.title || t('artifacts.untitled') });
    const result = props.presentation === 'result';
    const isPage = isArtifactHtmlHeaderV1(artifact.rawHeader ?? artifact.header);
    const downloads = props.bodyActions?.download ? props.bodyActions : saves && (props.earlier || result && !isPage) ? textDownload : null;
    const phone = useDeviceType() === 'phone';
    const anchorRef = React.useRef<View>(null);
    const network = useArtifactNetworkEditor(artifact, canEdit, anchorRef, props.addressedScope);
    const activeScope = useActiveServerAccountScope();
    const resultServerId = props.addressedScope?.serverId ?? activeScope?.serverId ?? null;
    const again = useRepeatResultRow(result && !props.earlier ? artifact : null, artifact.bodyVersion, resultServerId) !== null;
    const kind = (artifact.rawHeader ?? artifact.header)?.kind;
    // Studio reads the Home the app is on, so a Design read from another Home stays a reading.
    const opensStudio = canEdit && isDesignArtifactKindV1(kind) && kind !== DESIGN_PREVIEW_ARTIFACT_KIND_V1 && (!props.addressedScope
        || selectActiveServerAccountScopeForServer(activeScope, props.addressedScope.serverId)?.accountId === props.addressedScope.accountId);
    const openStudio = async () => {
        const design = await import('@happier-dev/plugins-design/studio-paths');
        const subPath = design.resolveDesignStudioArtifactPath(kind, artifact.id);
        if (subPath) router.push(buildPluginAppPageRoutePath({ pluginId: design.DESIGN_PLUGIN_ID, localId: design.DESIGN_STUDIO_ID, subPath }) as Href);
    };
    // This menu is one ungrouped list: a group of its own would stand below Delete.
    const editorRows = buildConnectedEditorRows(useArtifactConnectedEditor().reviews).map(row => ({ ...row, category: undefined }));
    const menu: PageHeaderMenuAction[] = [
        // What a saved HTML page may reach is changed here, as on its Board card (UD1028-03).
        ...(network.available ? [{ id: 'network', title: t('sessionBoard.item.actions.network'), loading: network.opening,
            testID: 'artifact:networkAction', onSelect: network.open }] : []),
        ...(saves && downloads === null ? [{ id: 'download', title: t('files.repositoryTree.actions.download'), loading: textDownload.downloading,
            testID: 'artifact:download', onSelect: textDownload.download }] : []),
        ...editorRows,
        ...(canManage ? [{ id: 'delete', title: t('artifacts.delete'), destructive: true, loading: deleting, testID: 'artifact:delete',
            onSelect: async () => { await remove(); } }] : []),
    ];
    // Only a text document opens the text editor; a Design, a saved widget or a dashboard is edited where it lives.
    const edits = opensStudio || canEdit && (!props.addressedScope || opensInArtifactView(artifact)) && classifyArtifactBrowserKind(artifact) !== 'widget'
        && isArtifactTextDocument(artifact) && (artifact.body === undefined || artifact.body === null || typeof artifact.body === 'string');
    const edit = () => opensStudio ? openStudio() : router.push(artifactEditRoute(artifact.id, props.addressedScope?.serverId) as never);
    const openHistory = () => history(props.collaboration?.acceptedVersions);
    const pictureWarning = downloads?.previousPictureMayRemain ? <Text variant="meta" style={styles.pictureWarning}
        testID="artifact:download-picture-warning">{t('files.pane.page.previousPictureMayRemain')}</Text> : null;
    if (result) {
        const { earlier } = props;
        const review = props.review ?? null;
        const askForChange = props.asking ? null : props.askForChange;
        const fix = review?.fix ?? null;
        const asks = askForChange !== null || review !== null;
        const onAccept = props.asking ? null : props.onAccept ?? null;
        const size = phone ? 'normal' : 'small';
        const openPage = props.bodyActions?.openFullScreen ?? null;
        const { bodyVersion } = artifact;
        const save = downloads ? { id: 'saveCopy', title: t('files.repositoryTree.actions.download'), testID: 'artifact:download',
            loading: downloads.downloading, onSelect: downloads.download ?? (() => {}) } : null;
        const toShare = (anchor: Parameters<typeof share>[0]) => share(anchor, artifact);
        // One line of a phone holds two worded buttons and ⋯, no third.
        const shareInMenu = canShare && Boolean(earlier || phone && (asks || again));
        // There using it again, or accepting a page and opening it, keep their words, so asking its Agent moves behind ⋯. What a reader found is put right in the row.
        const listedAsk = phone && fix === null && (again || onAccept !== null && !props.pinned) ? askForChange ?? review?.onAsk ?? null : null;
        const more: PageHeaderMenuAction[] = [
            ...(listedAsk ? [{ id: 'askForChange', title: t('sessionWork.allResults.askForChange'), testID: 'artifact:askForChange', onSelect: listedAsk }] : []),
            ...(shareInMenu ? [{ id: 'share', title: t('artifacts.browser.actions.share'), testID: 'artifact:share',
                onSelect: () => toShare({ kind: 'view', ref: anchorRef }) }] : []),
            ...((!isPage || fix && phone) && openPage ? [{ id: 'fullScreen', title: t('files.viewer.viewFullScreen'), testID: 'artifact:fullScreen', onSelect: openPage }] : []),
            ...(save && (isPage || fix || onAccept && props.pinned) ? [save] : []),
            ...(edits ? [{ id: 'edit', title: t('artifacts.browser.actions.edit'), testID: 'artifact:edit', onSelect: () => { void edit(); } }] : []),
            ...(earlier ? [{ id: 'compare', title: t('artifacts.browser.history.compareLatest'), testID: 'artifact:compareLatest',
                onSelect: () => { history(undefined, earlier.bodyVersion); } }] : []),
            { id: 'history', title: t('artifacts.browser.actions.history'), testID: 'artifact:history', onSelect: () => { openHistory(); } },
            ...menu,
        ];
        const lead = earlier ? <RoundButton testID="artifact:viewLatest" size={size}
            title={earlier.latest.bodyVersion === undefined ? t('artifacts.browser.history.viewLatest')
                : t('sessionWork.allResults.goToVersion', { n: earlier.latest.bodyVersion })} onPress={earlier.onViewLatest} /> : null;
        const earlierWords = earlier ? <Text style={[styles.factLine, styles.resultFacts]} testID="artifact:earlierVersion">{t('artifacts.browser.history.earlier')}</Text> : null;
        const page = (display: 'default' | 'secondary') => <RoundButton testID="artifact:openPage" size={size} display={display} disabled={openPage === null}
            title={earlier && bodyVersion !== undefined ? t('sessionWork.allResults.openVersion', { n: bodyVersion }) : t('sessionWork.cameBack.open.page')}
            onPress={openPage ?? undefined} />;
        const wide = props.pinned !== undefined && fix !== null;
        const work = fix ? <RoundButtonSizeScope size={wide ? 'large' : size} presentation="uniform">{fix}</RoundButtonSizeScope>
            : isPage ? page(earlier || onAccept ? 'secondary' : 'default')
            : save && !(onAccept && props.pinned) ? <RoundButton testID={save.testID} size={size} display={earlier || onAccept ? 'secondary' : 'default'} loading={save.loading}
                title={save.title} onPress={save.onSelect} /> : null;
        // It steps back while something is left to put right, or a reader is still in this version.
        const acceptButton = onAccept ? <RoundButton testID="artifact:accept" size={wide ? 'large' : size} display={fix || review?.reading ? 'secondary' : 'default'}
            loading={props.operations.accepting} title={t('artifacts.browser.proposal.accept')} onPress={onAccept} /> : null;
        const ask = listedAsk ? null : !earlier && askForChange ? <RoundButton testID="artifact:askForChange" size={wide ? 'large' : size} display="secondary"
            title={t('sessionWork.allResults.askForChange')} onPress={askForChange} />
            : review ? <RoundButtonSizeScope size={wide ? 'large' : size} presentation="uniform">{review.ask}</RoundButtonSizeScope> : null;
        const useAgain = again ? <UseResultAgainButton artifact={artifact} bodyVersion={bodyVersion} serverId={resultServerId} size={size} iconOnly={phone && fix !== null} /> : null;
        const rest = <>
            {shareInMenu || !canShare ? null : phone
                ? <IconButton testID="artifact:share" variant="plain" iconName="share" accessibilityLabel={t('artifacts.browser.actions.share')}
                    onPress={(event) => toShare(resolvePressTriggerAnchor(event))} />
                : <RoundButton testID="artifact:share" size={size} display="secondary" title={t('artifacts.browser.actions.share')}
                    onPress={(event) => toShare(resolvePressTriggerAnchor(event))} />}
            {props.collaboration ? <ArtifactThreadsMenu collaboration={props.collaboration} open={props.threadMenuOpen} onOpenChange={props.onThreadMenuOpenChange} /> : null}
            <PageHeaderMenu testID="artifact:more" actions={more} />
            {network.panel}
        </>;
        if (props.pinned) return <PagePinnedBar testID="artifact:foot" appearance={props.pinned === 'pane' ? 'embedded' : 'page'} style={props.pinned === 'pane' ? styles.paneFoot : undefined}>
            <View ref={anchorRef} collapsable={false} style={fix || earlier ? styles.phoneFix : null} testID="artifact:actions">
                {earlierWords}
                {pictureWarning ? <View style={styles.actions}>{pictureWarning}</View> : null}
                {fix ? work : null}
                <RoundButtonSizeScope size={wide ? 'large' : size} presentation="uniform"><View style={styles.phoneRow}>
                    {fix ? <><View style={styles.phoneAsk}>{ask}</View>{acceptButton}</> : lead ? work : null}
                    {useAgain}
                    {fix || lead ? null : ask}
                    {fix ? null : <View style={styles.phoneGap} />}
                    {rest}
                    {fix ? null : lead ?? acceptButton ?? work}
                </View></RoundButtonSizeScope>
            </View>
        </PagePinnedBar>;
        const buttons = <>
            {useAgain}{fix ? <>{work}{acceptButton}</> : <>{acceptButton}{work}</>}{fix && isPage && !phone ? page('secondary') : null}{ask}{rest}{lead}
        </>;
        return <View ref={anchorRef} collapsable={false} style={[styles.resultActions, Platform.OS === 'web' && !phone ? [styles.resultFoot, earlier ? styles.earlierFoot : null] : null]} testID="artifact:actions">
            {earlier ? <>{earlierWords}<View style={styles.earlierButtons}>{buttons}</View></> : buttons}
            {pictureWarning}
        </View>;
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
                    onPress={downloads.download ?? undefined}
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
            {pictureWarning}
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
    withFoot: { flex: 1, minHeight: 0, minWidth: 0 },
    paneHead: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s12 },
    paneFacts: { flex: 1, minWidth: 0 },
    pictureWarning: { flexBasis: '100%', color: theme.colors.text.secondary },
    resultActions: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: theme.space.s8, paddingVertical: theme.space.s12 },
    // Straight under the work. Of a long letter they stay in reach at the pane's bottom edge until its end is on screen.
    // It reaches as far out as a finding's slip, so none shows beside it.
    resultFoot: { position: 'sticky' as ViewStyle['position'], bottom: 0, zIndex: 1, backgroundColor: theme.colors.surface.base,
        marginHorizontal: -theme.space.s12, paddingHorizontal: theme.space.s12 },
    // The words on the left, the step to the newest on the right; where both don't fit, the words stand above the buttons.
    earlierFoot: { marginTop: theme.space.s12, marginHorizontal: -PANE_TEXT_INSET_PX, paddingHorizontal: PANE_TEXT_INSET_PX,
        borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.subtle },
    earlierButtons: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: theme.space.s8, marginLeft: 'auto', maxWidth: '100%' },
    paneFoot: { paddingHorizontal: PANE_TEXT_INSET_PX, paddingVertical: theme.space.s12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.subtle },
    phoneFix: { gap: theme.space.s8 },
    phoneRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: theme.space.s8 },
    phoneAsk: { flex: 1 },
    phoneGap: { flex: 1 },
    // With the buttons at the phone's foot, the facts keep the distance those would bring.
    factsUnderWork: { height: theme.space.s12 },
    resultFactRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s12, rowGap: theme.space.s4 },
    resultAudience: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, flexShrink: 1 },
    resultFacts: { color: theme.colors.text.secondary },
    factPress: { textDecorationLine: 'underline' },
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
