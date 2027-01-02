import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { ArtifactBlobReferenceV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import { FileViewerBody, type FileViewerStageHandle } from '@/components/workspaces/files/file/FileViewerBody';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { useFilePreviewSource, type UseFilePreviewSourceInput } from '@/components/ui/media/useFilePreviewSource';
import { resolveFileViewerKind } from '@/scm/utils/filePresentation';
import { createArtifactActionsClient, createMountedArtifactActionExecute, type ArtifactActionsClient } from './artifactActionsClient';
import { useArtifactDownload } from './useArtifactDownload';
import { useArtifactFrame, useArtifactWorkHeight } from './useArtifactWorkHeight';
import { artifactOpenFailedTitle } from './artifactKindPresentation';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { HappyError } from '@/utils/errors/errors';
import { formatFilePageBytes } from '@/components/workspaces/files/file/FilePageStates';
import type { PdfPageInfo } from '@/components/ui/media/pdf/PdfViewerStates';
import type { PdfZoom } from '@/components/ui/media/pdf/pdfZoom';
import { usePublishArtifactBodyActions, type ArtifactBodyActions } from './artifactBodyActions';
import { createPluginSurfaceHostedFileHead, type PluginSurfaceHostedFileHead } from '@/components/plugins/surfaces/pluginSurfaceHostedFileHead';
import { PluginSurfacePlacementHost } from '@/components/plugins/surfaces/LazyPluginSurfaceHost';
import type { ArtifactFilePosition } from './artifactDetailsTab';
import { resolveArtifactFileViewer } from './artifactFileViewer';
import { HomePluginUi } from '@/components/plugins/projection/HomePluginUi';
import { resolvePluginUiClientExecutablePlatform, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { resolvePluginUiRuntimeFormFactor } from '@/components/appShell/panes/layout/resolveMultiPaneDeviceType';
import { useDeviceType } from '@/utils/platform/responsive';
import { resolveAccountDisplayLabelV1 } from '@happier-dev/protocol/account/accountDisplayProfileV1';
import type { JsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { useShareViewerProfile } from '@/components/sharing/useShareViewerProfile';

/** A PDF well fits one page at the column's width (US Letter, the common page; taller A4 pages scroll a few points). */
const PDF_PAGE_ASPECT = 11 / 8.5;

type Preview = Readonly<{ key: string }> & (
    | Readonly<{ phase: 'loading' }>
    | Readonly<{ phase: 'failed'; failure: unknown }>
    | Readonly<{ phase: 'ready'; bytes: Uint8Array; signal: AbortSignal }>
);

/** The mounted client handoff and its existing in-place approval recipient. */
export function useArtifactBinaryActions(injectedActions?: Pick<ArtifactActionsClient, 'exportArtifact'>,
    capturedScope?: ServerAccountScope | null) {
    const activeScope = useActiveServerAccountScope();
    const scope = capturedScope === undefined ? activeScope : capturedScope;
    const mounted = useMountedActionExecution(scope, { retainInvocation: true });
    const actions = React.useMemo(() => scope
        ? createArtifactActionsClient(scope, createMountedArtifactActionExecute(mounted.execute)) : null,
    [scope, mounted.execute]);
    return { actions: injectedActions ?? actions, ready: mounted.ready, approval: mounted.approval, scope };
}

type ArtifactViewerMountProps = Pick<React.ComponentProps<typeof PluginSurfacePlacementHost>,
    'placement' | 'pluginUiProjection' | 'serverId' | 'platform' | 'formFactor'> & Readonly<{
    bind: NonNullable<ReturnType<typeof resolveArtifactFileViewer>>['bind'];
    source: NonNullable<ReturnType<typeof resolveArtifactFileViewer>>['source'];
    fallback: React.ReactElement;
    maxHeight: number;
    authorName?: string;
    launch?: JsonObject;
    /** The newest version the App read, for a page that opens it in place. */
    edition?: Parameters<ReturnType<NonNullable<ReturnType<typeof resolveArtifactFileViewer>>['bind']>['follow']>[0];
    /** This page doesn't follow its file: the newest version needs a page of its own. */
    onOutdated?: () => void;
    pointedAt: PluginSurfaceHostedFileHead;
}>;

function ArtifactViewerMount({ bind, source, fallback, maxHeight, authorName, launch: currentLaunch, edition, onOutdated, pointedAt, ...host }: ArtifactViewerMountProps) {
    const [mounted] = React.useState(() => ({ bind, source, launch: currentLaunch }));
    const [openableContent, setOpenableContent] = React.useState<ReturnType<typeof bind>>();
    React.useEffect(() => {
        const controller = new AbortController();
        setOpenableContent(mounted.bind(controller.signal));
        return () => controller.abort();
    }, [mounted]);
    React.useEffect(() => {
        if (edition && openableContent && !openableContent.follow(edition)) onOutdated?.();
    }, [openableContent, edition, onOutdated]);
    // Later versions reach the page through its binding; its launch stays the one it was opened with.
    const launch = edition ? mounted.launch : currentLaunch;
    const binding = React.useMemo(() => openableContent ? { openableContent, fileHead: pointedAt } : undefined, [openableContent, pointedAt]);
    const launchInput = React.useMemo(() => openableContent ? { ref: openableContent.ref, source: mounted.source,
        ...launch, ...(openableContent.reviewRef ? { reviewRef: openableContent.reviewRef } : {}), ...(authorName ? { authorName } : {}) } : undefined, [openableContent, mounted, launch, authorName]);
    const frame = useArtifactFrame(maxHeight);
    if (!binding) return fallback;
    // A hosted page fills its frame and has no height of its own; a native viewer grows to its content.
    return <View {...(host.placement.renderer.kind === 'hostedWeb' ? { ref: frame.ref, onLayout: frame.onLayout, style: { height: frame.height } } : { style: { maxHeight } })}>
        <PluginSurfacePlacementHost {...host} optionalContent={fallback} binding={binding}
            launchInput={launchInput} />
    </View>;
}

type ArtifactBinaryBodyProps = Readonly<{ artifactId: string; name: string; reference: ArtifactBlobReferenceV1;
    /** The version these bytes belong to: Download saves the same one, also after a newer save. */
    bodyVersion?: number;
    writableRevision?: ArtifactRevisionV1;
    /** The Document as it is now, in contrast to one version in History: a page that can follow it stays through later versions. */
    followsNewest?: true;
    officeWordReview?: unknown;
    previousPictureMayRemain?: true;
    /** Bytes that are no saved version, such as an editor's refused save: read here, never quoted as the Document's. */
    readOnlySnapshot?: true;
    filePosition?: ArtifactFilePosition;
    readBytes: (artifactId: string, reference: ArtifactBlobReferenceV1, signal?: AbortSignal) => Promise<Uint8Array>;
    /** Bytes opened by the parent view's completed finite Account operation. */
    initialBytes?: Uint8Array;
    onRetry?: () => void;
    /** History retains the original Account even when another Home is focused. */
    scope?: ServerAccountScope | null;
    actions?: Pick<ArtifactActionsClient, 'exportArtifact'>;
    /** Told once the read owner settles that these bytes cannot be read again (a deleted document). */
    onReadFailedForGood?: () => void;
}>;

/** A file a plugin shows is opened with the plugins, and so the computers, of its own Home and Account. */
export function ArtifactBinaryBody(props: ArtifactBinaryBodyProps) {
    const activeScope = useActiveServerAccountScope();
    const scope = props.scope === undefined ? activeScope : props.scope;
    const { previewable } = resolveFileViewerKind({ path: props.name, mimeType: props.reference.mime, isBinaryContent: true });
    if (previewable || props.bodyVersion === undefined || !scope) return <ArtifactBinaryContent {...props} projection={null} />;
    return <HomePluginUi serverId={scope.serverId}>{home => <ArtifactBinaryContent {...props}
        projection={areServerAccountScopesEqual(home.accountLifetime?.scope, scope) ? home.pluginUiProjection : null} />}</HomePluginUi>;
}

/** Binary transport stays with Sync; temporary sources belong to the shared preview owner. */
function ArtifactBinaryContent({ projection, ...props }: ArtifactBinaryBodyProps & Readonly<{ projection: PluginUiProjectionModel | null }>) {
    const { theme } = useUnistyles();
    const reference = props.reference;
    const { actions, scope } = useArtifactBinaryActions(props.actions, props.scope);
    const key = `${props.artifactId}:${reference.blobId}:${reference.sha256}`;
    const viewer = resolveFileViewerKind({ path: props.name, mimeType: reference.mime, isBinaryContent: true });
    const previewable = viewer.previewable;
    const platform = resolvePluginUiClientExecutablePlatform();
    const formFactor = resolvePluginUiRuntimeFormFactor({ deviceType: useDeviceType() });
    const pluginViewer = React.useMemo(() => {
        if (!projection || !scope || props.bodyVersion === undefined) return null;
        return resolveArtifactFileViewer({ artifactId: props.artifactId, bodyVersion: props.bodyVersion,
            name: props.name, mime: reference.mime, reference, readBytes: props.readBytes, initialBytes: props.initialBytes,
            scope, projection, platform, formFactor, writableRevision: props.writableRevision, officeWordReview: props.officeWordReview,
            previousPictureMayRemain: props.previousPictureMayRemain, readOnlySnapshot: props.readOnlySnapshot, filePosition: props.filePosition });
    }, [projection, scope, props.artifactId, props.bodyVersion, props.name, props.writableRevision, props.readBytes,
        props.initialBytes, reference, platform, formFactor, props.officeWordReview, props.previousPictureMayRemain, props.readOnlySnapshot, props.filePosition]);
    const [pages, setPages] = React.useState(0);
    const openAnotherPage = React.useCallback(() => setPages(count => count + 1), []);
    const edition = React.useMemo(() => props.followsNewest && props.bodyVersion !== undefined ? {
        revision: props.writableRevision ?? { headerVersion: 0, bodyVersion: props.bodyVersion }, reference, name: props.name,
        initialBytes: props.initialBytes, officeWordReview: props.officeWordReview,
        ...(props.previousPictureMayRemain ? { previousPictureMayRemain: props.previousPictureMayRemain } : {}),
    } : undefined, [props.followsNewest, props.writableRevision, props.bodyVersion, reference, props.name, props.initialBytes, props.officeWordReview,
        props.previousPictureMayRemain]);
    const wordAuthor = useShareViewerProfile(pluginViewer?.keptWord ? scope : null);
    const wordAuthorName = wordAuthor ? resolveAccountDisplayLabelV1(wordAuthor) ?? undefined : undefined;
    const [preview, setPreview] = React.useState<Preview>({ key, phase: 'loading' });
    const [attempt, setAttempt] = React.useState(0);
    const { download, downloading, failed: downloadFailed, previousPictureMayRemain } = useArtifactDownload({ actions, artifactId: props.artifactId,
        bodyVersion: props.bodyVersion, reference, fileName: props.name, previousPictureMayRemain: props.previousPictureMayRemain });
    const [stage, setStage] = React.useState<FileViewerStageHandle | null>(null);
    const [pdfZoom, setPdfZoom] = React.useState<PdfZoom>('fit-width');
    const [pdfPages, setPdfPages] = React.useState<Readonly<{ key: string; total: number }> | null>(null);
    const onPdfPageInfo = React.useCallback((info: PdfPageInfo) => {
        setPdfPages(current => current?.key === key && current.total === info.total ? current : { key, total: info.total });
    }, [key]);
    React.useEffect(() => {
        if (!previewable) return;
        const controller = new AbortController();
        setPreview({ key, phase: 'loading' });
        void (async () => {
            const bytes = props.initialBytes ?? await props.readBytes(props.artifactId, reference, controller.signal);
            controller.signal.throwIfAborted();
            setPreview({ key, phase: 'ready', bytes, signal: controller.signal });
        })().catch(failure => {
            if (!controller.signal.aborted) setPreview({ key, phase: 'failed', failure });
        });
        return () => {
            controller.abort();
        };
    }, [props.artifactId, props.name, props.readBytes, props.initialBytes, reference.blobId, reference.mime, reference.sha256, reference.sizeBytes, previewable, key, attempt]);
    const ready = preview.key === key && preview.phase === 'ready' ? preview : null;
    // The read owner says whether another attempt can succeed; a deleted or refused file stays that way.
    // An offline Home answers again, and its Account can be signed in again, so those keep Retry.
    const readFailedForGood = preview.key === key && preview.phase === 'failed'
        && preview.failure instanceof HappyError && !preview.failure.canTryAgain
        && preview.failure.code !== 'endpoint_offline' && preview.failure.code !== 'action_account_scope_changed';
    // Read after commit, so a caller's inline callback never re-runs this effect.
    const onReadFailedForGood = React.useRef(props.onReadFailedForGood);
    onReadFailedForGood.current = props.onReadFailedForGood;
    React.useEffect(() => { if (readFailedForGood) onReadFailedForGood.current?.(); }, [readFailedForGood, key]);
    const previewInput = React.useMemo<UseFilePreviewSourceInput>(() => ({
        enabled: previewable && ready !== null,
        source: ready ? { kind: 'bytes', bytes: ready.bytes, name: props.name } : { kind: 'uri', uri: '' },
        cacheScopeId: props.artifactId,
        cacheKey: key,
        mimeType: reference.mime,
        sizeBytes: reference.sizeBytes,
    }), [previewable, ready?.bytes, props.name, props.artifactId, key, reference.mime, reference.sizeBytes]);
    const filePreview = useFilePreviewSource(previewInput);
    const [columnWidth, setColumnWidth] = React.useState<number | null>(null);
    const openFullScreen = stage?.open ?? null;
    const pdfPageCount = viewer.kind === 'pdf' && pdfPages?.key === key ? pdfPages.total : null;
    const facts = [t(viewer.labelKey as never), formatFilePageBytes(reference.sizeBytes),
        ...(pdfPageCount === null ? [] : [t('files.viewer.pdfPageCount', { count: pdfPageCount })])].join(' · ');
    // Download reads the same bytes, so it is not offered once the read has failed for good.
    const hasBodyActions = (previewable || pluginViewer !== null) && !readFailedForGood;
    const [pointedAt] = React.useState(() => createPluginSurfaceHostedFileHead({ presses: false }));
    const readEditing = () => { const head = pointedAt.read(); return head !== null && head.mode !== 'view'; };
    const editing = React.useSyncExternalStore(pointedAt.subscribe, readEditing, readEditing);
    const viewerPluginId = pluginViewer?.placement.pluginId;
    const readSelection = React.useCallback(() => {
        const selection = pointedAt.read()?.selection;
        return viewerPluginId && selection ? { pluginId: viewerPluginId, attachment: selection } : null;
    }, [pointedAt, viewerPluginId]);
    const bodyActions = React.useMemo((): ArtifactBodyActions | null => hasBodyActions ? {
        facts: previewable ? facts : undefined, openFullScreen, download, downloading, previousPictureMayRemain, readSelection,
        ...(editing ? { editing } : {}),
    } : null, [hasBodyActions, previewable, facts, openFullScreen, download, downloading, previousPictureMayRemain, readSelection, editing]);
    // In the Artifact view these sit in its action row beside Share; a History version keeps them under its body.
    const hosted = usePublishArtifactBodyActions(bodyActions);
    const scrollingWellHeight = useArtifactWorkHeight();
    const wellHeight = viewer.kind === 'pdf' && columnWidth !== null
        // The page sits inside the well's gap on every side (the PDF page CSS uses the same step).
        ? Math.min(scrollingWellHeight, Math.round((columnWidth - theme.space.s16 * 2) * PDF_PAGE_ASPECT) + theme.space.s16 * 2)
        : scrollingWellHeight;
    const openFailedTitle = artifactOpenFailedTitle(viewer.kind === 'image' || viewer.kind === 'pdf' ? viewer.kind : 'file');
    const card = <View style={{ gap: theme.space.s8 }} testID="artifact:fileCard">
        <Icon name={reference.mime.startsWith('image/') ? 'image' : 'file'} size={24} color={theme.colors.text.secondary} />
        <Text>{props.name}</Text>
    </View>;
    const binaryFallback = !previewable ? <FileViewerBody viewer={viewer} title={props.name} source={previewInput}
        sizeBytes={reference.sizeBytes} isActive findSurfaceId={`artifact:${props.artifactId}`}
        onDownload={hasBodyActions ? undefined : download} testID="artifact" /> : null;
    return <View style={{ gap: theme.space.s16 }} testID="artifact:binaryBody">
        {previewable && !(hosted && hasBodyActions) ? <Text variant="meta" style={{ color: theme.colors.text.secondary }} testID="artifact:binaryFacts">{facts}</Text> : null}
        {ready && filePreview.status === 'loaded' ? (
            // Pages, players and wells are the File page's bodies over these bytes (lab files AD1); a
            // scrolling page bounds the scrolling kinds to most of the window so the page still scrolls past.
            <View style={viewer.kind === 'pdf' || viewer.kind === 'video' ? { height: wellHeight } : null}
                onLayout={(event) => setColumnWidth(event.nativeEvent.layout.width)}>
                <FileViewerBody viewer={viewer} title={props.name} source={previewInput} sizeBytes={reference.sizeBytes}
                    isActive findSurfaceId={`artifact:${props.artifactId}`} layout="inline" stageRef={setStage}
                    pdf={{ zoom: pdfZoom, onZoomChange: setPdfZoom, onPageInfo: onPdfPageInfo }} testID="artifact:viewerBody" />
            </View>
        )
            : previewable && preview.key === key && (preview.phase === 'failed' || filePreview.status === 'error') ? <SurfaceStateCard testID="artifact:previewFailed" kind="error"
                title={readFailedForGood ? resolveActionExecutionErrorMessage(preview.failure, openFailedTitle) : openFailedTitle}
                reason={readFailedForGood ? undefined : preview.phase === 'failed'
                    ? resolveActionExecutionErrorMessage(preview.failure, t('artifacts.browser.loadFailedBody'), { safeToRetry: true, transportTarget: 'home' })
                    : filePreview.error === t('files.imagePreviewTooLarge') ? filePreview.error : t('artifacts.browser.loadFailedBody')}
                detail={filePreview.error ?? undefined}
                action={readFailedForGood ? undefined : { label: t('common.retry'), onPress: props.onRetry ?? (() => setAttempt(value => value + 1)) }} />
            : binaryFallback ? pluginViewer ? <ArtifactViewerMount
                key={JSON.stringify([scope?.serverId, scope?.accountId, pluginViewer.placement.id, ...(edition
                    ? [props.artifactId, props.writableRevision !== undefined, props.filePosition, pages]
                    : [key, props.bodyVersion, props.name, props.writableRevision?.headerVersion])])}
                bind={pluginViewer.bind} source={pluginViewer.source} placement={pluginViewer.placement}
                edition={edition} onOutdated={openAnotherPage} pointedAt={pointedAt} authorName={wordAuthorName} launch={pluginViewer.launch} pluginUiProjection={projection}
                serverId={scope?.serverId} platform={platform} formFactor={formFactor}
                fallback={binaryFallback} maxHeight={scrollingWellHeight} /> : binaryFallback : card}
        {!hasBodyActions || hosted ? null : <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 }}>
            {stage ? <RoundButton testID="artifact:fullScreen" title={t('files.viewer.viewFullScreen')} size="small" display="secondary" onPress={stage.open} /> : null}
            <RoundButton testID="artifact:download" title={t('files.repositoryTree.actions.download')} size="small" display="secondary" loading={downloading} onPress={download} />
            {previousPictureMayRemain ? <Text variant="meta" testID="artifact:download-picture-warning">
                {t('files.pane.page.previousPictureMayRemain')}
            </Text> : null}
        </View>}
        {downloadFailed ? <Text accessibilityRole="alert" testID="artifact:downloadFailed">{t('artifacts.browser.loadFailedBody')}</Text> : null}
    </View>;
}
