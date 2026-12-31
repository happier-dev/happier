import * as React from 'react';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { randomUUID } from '@/platform/randomUUID';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { t } from '@/text';
import { createRemoteViewerClipboardShortcut } from '@/components/stream/remoteViewerClipboard';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import type {
    BrowserDaemonViewV1} from '@happier-dev/protocol/browser/control/v1';
import type {
    MachineLiveStreamCapsV1} from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import type {
    MachineLiveStreamControlSidebandV1} from '@happier-dev/protocol/machines/peer/mediation/stream/controlV1';
import type {
    BrowserEventV1,
} from '@happier-dev/protocol/browser/events/v1';
import { BrowserEventBatchV1Schema } from '@happier-dev/protocol/browser/events/v1';
import type { BrowserInputEventV1 } from '@happier-dev/protocol';
import { decodeBase64 } from '@/encryption/base64';

const sharedUtf8Decoder = new TextDecoder();

import { useSimulatorRelayIngestion, type SimulatorRelayTransport } from '@/components/devices/simulator/relay/useSimulatorRelayIngestion';
import { VIEWER_UNREACHABLE_STATE, useMachineLiveStreamRelaySocket } from '@/components/stream/useMachineLiveStreamRelaySocket';
import { useMachineLiveStreamId } from '@/components/stream/useMachineLiveStreamId';
import { isDaemonAuthoritativeBrowserView, isManagedBrowserView } from '@/sync/domains/browser/control/commands';
import { dispatchBrowserDaemonControlCommandViaMachineRpc, listBrowserDaemonViewsViaMachineRpc, watchBrowserDaemonViewsViaMachineRpc, type BrowserDaemonControlDispatchClientResult } from '@/sync/domains/browser/control/machineRpc';
import type { BrowserControlViewState } from '@/sync/domains/browser/control';
import { readChromeTabEnd } from '@/sync/domains/browser/control/chromeTabEnd';
import { resolveBrowserViewPageTarget, resolveExternalUrlTargetFromInput } from '@/sync/domains/browser/shell/address';
import { resolveBrowserDaemonStreamTarget } from '@/sync/domains/browser/store';
import { retainShallow } from '@/sync/domains/state/structuralSharing';
import { readBrowserSandboxInstallOutcome, type BrowserOpenFirstUse } from '@/sync/domains/browser/firstUse/browserFirstUse';

import type { BrowserStreamedSurfaceRuntime, BrowserViewerInputEvent } from '../adapters/BrowserStreamedTarget';
import { BrowserStreamedSurfaceScope } from './BrowserStreamedSurfaceScope';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createBrowserStreamInputRelay } from './inputRelay';
import { saveBrowserDownloadRanges } from '@/sync/runtime/files/browserDownload';
import { requestSaveFile } from '@/sync/runtime/files/requestSaveFile';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { alertActionExecutionFailure } from '@/sync/ops/actions/alertActionExecutionFailure';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import type { BrowserRuntimeControlAdapter } from '@/sync/domains/browser/actions/runtimeActionExecutor';
import { subscribeMachineRpcRecovery } from '@/sync/runtime/orchestration/serverScopedRpc/subscribeMachineRpcRecovery';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { applyBrowserDiscoveryEvent, reconcileBrowserDiscovery } from './discovery';
import { recoverBrowserSandbox } from './useBrowserSandboxAllowance';

/** The live-stream family every browser capture source registers under (`_CONTRACTS.md`). */
const BROWSER_STREAM_FAMILY = 'browser.streamed';
/** No viewer-proposed ceilings: the registered source and the server grant own the policy. */
const NO_VIEWER_CAPS: MachineLiveStreamCapsV1 = {};
type ViewerMetadata = Pick<NonNullable<BrowserStreamedSurfaceRuntime['input']>, 'viewport' | 'viewerInput' | 'editableTarget' | 'interaction' | 'hoveredLink'>
    & Readonly<{ navigationGeneration: number | undefined }>;

/** The retained picture owns the frame subscription; shell imports stay presentation-only. */
export function BrowserStreamedSurfaceRuntimeHost(props: Readonly<{
    input: Parameters<typeof useBrowserStreamedSurfaceRuntime>[0];
    children: React.ReactNode;
}>): React.ReactElement {
    const presented = useLayoutPresentationActive();
    const runtime = useBrowserStreamedSurfaceRuntime({ ...props.input,
        enabled: props.input.enabled !== false && presented });
    return React.createElement(BrowserStreamedSurfaceScope, { runtime, children: props.children });
}

type Discovery =
    | Readonly<{ status: 'idle' }>
    | Readonly<{ status: 'discovering' }>
    | Readonly<{ status: 'ready'; views: readonly BrowserDaemonViewV1[]; machineId: string; scope: string;
        failure?: Extract<BrowserDaemonControlDispatchClientResult, { ok: false }> }>
    | Readonly<{ status: 'failed'; result: Extract<BrowserDaemonControlDispatchClientResult, { ok: false }> }>;

/**
 * The live picture of the agent's browser for one daemon-owned view.
 *
 * It consumes the daemon's contract (W3C) and adds no client-side one: the view's capture source
 * comes from the daemon's session-filtered discovery (`listBrowserDaemonViewsViaMachineRpc`), the
 * stream opens on that exact `sourceId` under `browser.streamed` through the shared relay socket and
 * ingestion owner the simulator uses, and viewer input goes back on the same relay as the source's
 * registered sideband controls (the daemon turns tap/type/scroll into a human takeover). A view
 * without a registered capture source is reported unavailable, never guessed.
 */
export function useBrowserStreamedSurfaceRuntime(input: Readonly<{
    view: BrowserControlViewState | null;
    browserSessionId?: string | null;
    profileId?: string;
    refreshKey?: string;
    enabled?: boolean;
    machineId?: string | null;
    /** A Session reached through its own route: the Machine it runs on, only to hear when that Machine is back. */
    sessionMachineId?: string | null;
    sessionRpcSessionId?: string | null;
    interactionEnabled?: boolean;
    retainPictureWithoutStream?: boolean;
    serverId?: string | null;
    machineName?: string | null;
    /** The Session's latest Machine-targeted open, read from the typed Action operation owner. */
    firstUse?: BrowserOpenFirstUse | null;
    onBrowserEvent?: (event: BrowserEventV1) => void;
    onDiscoveredViews?: (views: readonly BrowserDaemonViewV1[]) => void;
    onDownloadOwnerChange?: (owner: BrowserRuntimeControlAdapter['saveDownload'] | null) => void;
}>): BrowserStreamedSurfaceRuntime | null {
    const view = input.view && isDaemonAuthoritativeBrowserView(input.view) ? input.view : null;
    const requestedMachineId = input.machineId?.trim() ?? '';
    const sessionRpcSessionId = input.sessionRpcSessionId?.trim() || undefined;
    const serverId = input.serverId?.trim() ?? '';
    const browserSessionId = view?.browserSessionId ?? input.browserSessionId ?? null;
    const viewId = view?.viewId ?? null;
    const { binding: accountBinding, executeForPresentation, isCurrent: isActionCurrent } = useMountedActionExecution(serverId);
    const writeClipboard = useClipboardWrite(accountBinding?.scope ?? null, { enabled: input.enabled !== false });
    const [discovery, setDiscovery] = React.useState<Discovery>({ status: 'idle' });
    const [attempt, setAttempt] = React.useState(0);
    const [viewerMetadata, setViewerMetadata] = React.useState<Readonly<{
        sourceId: string; streamId: string; value: ViewerMetadata;
    }> | null>(null);
    const inputSequence = React.useRef(0);
    const inputRelayRef = React.useRef<ReturnType<typeof createBrowserStreamInputRelay> | null>(null);
    const discoveryAccountId = accountBinding?.accountId ?? null;
    const discoveryScope = JSON.stringify([discoveryAccountId, serverId, requestedMachineId, sessionRpcSessionId, browserSessionId]);
    const machineId = requestedMachineId || (discovery.status === 'ready' && discovery.scope === discoveryScope ? discovery.machineId : '');
    const recoveryMachineId = machineId || (input.sessionMachineId?.trim() ?? '');
    const viewerKey = accountBinding && viewId ? JSON.stringify([accountBinding.serverId, accountBinding.accountId, machineId, browserSessionId, viewId]) : undefined;
    const discoveryBaseline = React.useRef<Readonly<{ scope: string; views: readonly BrowserDaemonViewV1[] }> | null>(null);
    const onBrowserEventRef = React.useRef(input.onBrowserEvent);
    onBrowserEventRef.current = input.onBrowserEvent;
    const currentDiscovery = discovery.status === 'ready' && discovery.scope === discoveryScope ? discovery : null;
    const listedView = React.useMemo(() => currentDiscovery?.views.find(candidate => candidate.viewId === viewId),
        [currentDiscovery, viewId]);
    const discoveredView = React.useMemo(() => listedView && resolveBrowserDaemonStreamTarget(listedView) ? listedView : null,
        [listedView]);
    const missingView = Boolean(viewId && currentDiscovery && !currentDiscovery.failure && !listedView);
    const reconcileDiscoveredViews = useEventCallback((views: readonly BrowserDaemonViewV1[], sourceMachineId?: string) => {
        const previous = discoveryBaseline.current?.scope === discoveryScope ? discoveryBaseline.current.views : undefined;
        const reconciled = reconcileBrowserDiscovery(previous, views);
        discoveryBaseline.current = { scope: discoveryScope, views: reconciled.views };
        for (const event of reconciled.events) onBrowserEventRef.current?.(event);
        if (reconciled.views !== previous) input.onDiscoveredViews?.(reconciled.views);
        setDiscovery(previous => retainShallow(previous, { status: 'ready', machineId: requestedMachineId || sourceMachineId || '', scope: discoveryScope,
            views: reconciled.views }));
    });

    React.useEffect(() => {
        if (!browserSessionId || !serverId || !discoveryAccountId || input.enabled === false
            || (!requestedMachineId && !sessionRpcSessionId)) return undefined;
        // A failed watch settles until the existing Home/Machine transport reports recovery.
        return subscribeMachineRpcRecovery({ machineId: recoveryMachineId, serverId, expectedAccountId: discoveryAccountId },
            () => setAttempt(current => current + 1));
    }, [browserSessionId, discoveryAccountId, input.enabled, recoveryMachineId, requestedMachineId, serverId, sessionRpcSessionId]);

    React.useEffect(() => {
        if (!browserSessionId || (!requestedMachineId && !sessionRpcSessionId) || !serverId) {
            setDiscovery({ status: 'idle' });
            return undefined;
        }
        // Discovery's retained snapshot belongs to the resolved Account. Visibility and
        // credential resolution suspend reads without discarding that snapshot.
        if (!discoveryAccountId || input.enabled === false) return undefined;
        const abort = new AbortController();
        setDiscovery(previous => previous.status === 'ready' ? previous : { status: 'discovering' });
        void (async () => {
            const scope = { ...(sessionRpcSessionId ? { sessionId: sessionRpcSessionId } : { machineId: requestedMachineId }),
                serverId, accountId: discoveryAccountId, browserSessionId, signal: abort.signal };
            const result = await listBrowserDaemonViewsViaMachineRpc(scope);
            if (abort.signal.aborted) return;
            let views: readonly BrowserDaemonViewV1[] = [];
            if (result.ok) {
                views = result.views.filter(candidate => candidate.browserSessionId === browserSessionId);
                reconcileDiscoveredViews(views, result.machineId);
            } else setDiscovery({ status: 'failed', result });
            // The broker is observable before Chromium is installed. Approval replay can
            // open its first view without publishing an operation into this client's store.
            while (!abort.signal.aborted) {
                const changed = await watchBrowserDaemonViewsViaMachineRpc({ ...scope,
                    knownViewIds: views.map(view => view.viewId) });
                if (abort.signal.aborted) return;
                // An older daemon has only one-shot discovery. Keep that result and
                // its existing user retry path; an unavailable watch never polls.
                if (!changed.ok) {
                    if (changed.reason !== 'unavailable' && readActionFailureEnvelope(changed)) {
                        setDiscovery(previous => previous.status === 'ready' ? { ...previous, failure: changed }
                            : { status: 'failed', result: changed });
                    }
                    return;
                }
                views = changed.views.filter(candidate => candidate.browserSessionId === browserSessionId);
                reconcileDiscoveredViews(views, changed.machineId);
            }
        })();
        return () => abort.abort();
    }, [attempt, browserSessionId, discoveryAccountId, input.enabled, input.refreshKey, requestedMachineId, sessionRpcSessionId, reconcileDiscoveredViews, serverId]);

    const captureSource = discoveredView?.captureSource ?? null;
    const sourceId = captureSource ? discoveredView?.sourceId ?? null : null;
    const sourceOccurrenceId = discoveredView?.sourceOccurrenceId;
    const { socket, failure: socketFailure, retry: retrySocket } = useMachineLiveStreamRelaySocket({
        machineId,
        serverId,
        ...(sessionRpcSessionId ? { sessionId: sessionRpcSessionId } : {}),
        enabled: Boolean(sourceId),
        disconnectTag: 'browser-live-stream-relay-disconnect',
    });
    const transport = React.useMemo<SimulatorRelayTransport | null>(() => (socket
        ? {
            send: (_event, envelope) => socket.sendEnvelope(envelope),
            onEnvelope: (listener) => socket.onEnvelope(listener),
        }
        : null), [socket]);
    const viewerSocketId = socket?.socketId ?? '';
    const enabled = input.enabled !== false;
    const [presentation, setPresentation] = React.useState({ enabled, occurrence: 0 });
    if (presentation.enabled !== enabled) {
        setPresentation({ enabled, occurrence: presentation.occurrence + (enabled ? 1 : 0) });
    }
    // A resumed presentation needs a new subscription. Its start RPC can reach the daemon
    // before the socket stop of the previous subscription.
    const streamId = useMachineLiveStreamId(sourceId && socket && viewerSocketId
        ? `browser-live:${socket.machineId}:${sourceId}:${sourceOccurrenceId ?? ''}:${viewerSocketId}:${input.interactionEnabled === false ? 'watch' : 'drive'}:${presentation.occurrence}`
        : '');
    const ingestion = useSimulatorRelayIngestion({
        enabled: enabled && Boolean(streamId && transport),
        transport,
        serverId,
        ...(sessionRpcSessionId ? { sessionId: sessionRpcSessionId } : {}),
        sourceMachineId: socket?.machineId ?? '',
        targetMachineId: socket?.machineId ?? '',
        viewerSocketId,
        simulatorId: sourceId ?? '',
        streamId,
        streamFamily: BROWSER_STREAM_FAMILY,
        ...(sourceId ? { sourceId } : {}),
        ...(sourceOccurrenceId ? { sourceOccurrenceId } : {}),
        caps: NO_VIEWER_CAPS,
        sourceCodecs: captureSource?.supportedCodecs ?? [],
        onReceipt: receipt => {
            // A terminal capture is not proof of a closed native view. Reconcile once through
            // discovery, which projects a confirmed removal into the existing workspace close path.
            if (receipt.terminal && receipt.reasonCode === 'capture_source_unavailable') setAttempt(current => current + 1);
        },
        onMetadataFrame: frame => {
            try {
                const batch = BrowserEventBatchV1Schema.safeParse(JSON.parse(sharedUtf8Decoder.decode(decodeBase64(frame.payloadBase64, 'base64'))));
                if (!batch.success) return;
                if (batch.data.inputResult) inputRelayRef.current?.accept(batch.data.inputResult);
                let observedNavigationGeneration: number | undefined;
                let navigationTransition = false;
                let viewClosed = false;
                for (const event of batch.data.events) {
                    if (event.kind === 'viewOpened' && event.browserSessionId === browserSessionId && event.openerViewId === viewId) {
                        // The child event announces adoption. Discovery supplies its registered
                        // capture source and daemon tuple before the workspace opens its tab.
                        setAttempt(current => current + 1);
                        continue;
                    }
                    if (event.browserSessionId === browserSessionId && 'viewId' in event && event.viewId === viewId) {
                        const baseline = discoveryBaseline.current;
                        if (baseline?.scope === discoveryScope) discoveryBaseline.current = {
                            scope: discoveryScope, views: applyBrowserDiscoveryEvent(baseline.views, event),
                        };
                        if (event.kind === 'navigationStateChanged' || event.kind === 'navigationStarted' || event.kind === 'navigationCommitted') {
                            observedNavigationGeneration = event.navigationGeneration ?? observedNavigationGeneration;
                            navigationTransition ||= event.kind !== 'navigationStateChanged';
                        }
                        viewClosed ||= event.kind === 'viewClosed';
                        onBrowserEventRef.current?.(event);
                    }
                }
                if (!sourceId || !streamId) return;
                setViewerMetadata(previous => {
                    const current = previous?.sourceId === sourceId && previous.streamId === streamId ? previous.value : null;
                    const viewport = batch.data.viewport ?? current?.viewport ?? null;
                    const viewerInput = batch.data.viewerInput ?? current?.viewerInput ?? null;
                    // Latest-wins: a batch without interaction state leaves the last one standing.
                    const nextInteraction = batch.data.interactionState ?? current?.interaction ?? null;
                    const interaction = current?.interaction && nextInteraction
                        && sameStrictJsonValue(current.interaction, nextInteraction, { omitUndefinedObjectMembers: true }) ? current.interaction : nextInteraction;
                    const navigationGeneration = observedNavigationGeneration ?? current?.navigationGeneration ?? view?.navigationGeneration;
                    const samePage = !navigationTransition && navigationGeneration === current?.navigationGeneration;
                    const editableTarget = viewClosed || !viewerInput?.controlling ? null : batch.data.editableTarget
                        ?? (samePage && viewerInput.controlEpoch === current?.viewerInput?.controlEpoch ? current?.editableTarget ?? null : null);
                    const hoveredLink = viewClosed || !viewerInput?.controlling ? null : batch.data.hoveredLink !== undefined
                        ? batch.data.hoveredLink
                        : samePage && viewerInput.controlEpoch === current?.viewerInput?.controlEpoch ? current?.hoveredLink ?? null : null;
                    const sameViewport = current?.viewport?.width === viewport?.width && current?.viewport?.height === viewport?.height
                        && current?.viewport?.deviceScaleFactor === viewport?.deviceScaleFactor
                        && current?.viewport?.emulation?.kind === viewport?.emulation?.kind
                        && (current?.viewport?.emulation?.kind !== 'preset' || viewport?.emulation?.kind === 'preset'
                            && current.viewport.emulation.presetId === viewport.emulation.presetId);
                    const sameViewer = current?.viewerInput?.controlling === viewerInput?.controlling
                        && current?.viewerInput?.controlEpoch === viewerInput?.controlEpoch;
                    const oldTarget = current?.editableTarget;
                    const sameTarget = oldTarget?.editable === editableTarget?.editable && (!oldTarget?.editable
                        || editableTarget?.editable && oldTarget.inputMode === editableTarget.inputMode
                            && oldTarget.multiline === editableTarget.multiline && oldTarget.secret === editableTarget.secret);
                    if (current && sameViewport && sameViewer && sameTarget && hoveredLink === current.hoveredLink && interaction === current.interaction
                        && navigationGeneration === current.navigationGeneration) return previous;
                    return { sourceId, streamId, value: { viewport, viewerInput, editableTarget, interaction, navigationGeneration, hoveredLink } };
                });
            } catch { /* Malformed metadata never changes controller or view state. */ }
        },
    });

    const sendControl = React.useMemo(() => {
        if (input.interactionEnabled === false || !socket || !streamId || !sourceId || captureSource?.inputMode === 'none') return null;
        return (control: MachineLiveStreamControlSidebandV1) => socket.sendEnvelope({
            v: 1,
            sourceMachineId: socket.machineId,
            targetMachineId: socket.machineId,
            ...(viewerSocketId ? { viewerSocketId } : {}),
            message: { kind: 'sideband_control', control },
        });
    }, [captureSource?.inputMode, input.interactionEnabled, socket, sourceId, streamId, viewerSocketId]);

    const streamPlayerState = socketFailure ? VIEWER_UNREACHABLE_STATE : sourceId ? ingestion.playerStatesBySimulatorId[sourceId] ?? null : null;
    // An ended Chrome view or a suspended group preview can keep its own last picture.
    const chromeTabEnded = readChromeTabEnd(view) !== null;
    const lastPicture = React.useRef<Readonly<{
        scope: string; viewId: string; playerState: NonNullable<typeof streamPlayerState>;
    }> | null>(null);
    if (viewId && discoveryAccountId && streamPlayerState?.lastFrameUrl) {
        lastPicture.current = { scope: discoveryScope, viewId, playerState: streamPlayerState };
    }
    const retainedPicture = lastPicture.current?.scope === discoveryScope && lastPicture.current.viewId === viewId
        ? lastPicture.current.playerState : null;
    const playerState = input.retainPictureWithoutStream && !streamPlayerState?.lastFrameUrl
        ? retainedPicture ?? streamPlayerState
        : streamPlayerState ?? (chromeTabEnded ? retainedPicture : null);
    const metadata = viewerMetadata?.sourceId === sourceId && viewerMetadata.streamId === streamId ? viewerMetadata.value : null;
    // Human interactions (dialog answers, chosen files, download ranges, viewport) carry the epoch the
    // daemon last projected to this stream; it refuses a stale one, so no epoch means nothing to send.
    const controlEpoch = metadata?.viewerInput?.controlEpoch;
    const inputStopped = playerState?.phase === 'stopped' || playerState?.phase === 'error';
    const hasControlEpoch = controlEpoch !== undefined;
    const sendInputEvent = useEventCallback((event: BrowserViewerInputEvent, eventId: string, sequence: number) => {
        if (!sendControl || !sourceId || !streamId || controlEpoch === undefined) throw new Error('stream_closed');
        sendControl({ v: 1, kind: 'browser_input', streamId, sourceId, eventId,
            // Spreading a member of the operand union keeps its kind; TS cannot re-narrow the spread.
            controlEpoch, event: { ...event, target: 'page', sequence } as BrowserInputEventV1 });
    });
    // A takeover updates the next input's epoch without closing requests already on this stream.
    const inputRelay = React.useMemo(() => {
        if (!sendControl || !sourceId || !streamId || !hasControlEpoch || input.enabled === false || inputStopped) return null;
        return createBrowserStreamInputRelay({ streamId, nextSequence: () => inputSequence.current++, send: sendInputEvent });
    }, [hasControlEpoch, input.enabled, inputStopped, sendControl, sendInputEvent, sourceId, streamId]);
    inputRelayRef.current = inputRelay;
    React.useEffect(() => () => inputRelay?.dispose(), [inputRelay]);
    const sendInput = inputRelay?.send;
    const saveDownloadFile = useEventCallback(async (args: Parameters<NonNullable<BrowserRuntimeControlAdapter['saveDownload']>>[0]) => {
        const download = metadata?.interaction?.downloads.find(candidate => candidate.downloadId === args.downloadId);
        if (!inputRelay || args.machineId !== machineId || args.viewId !== viewId || !download) throw new Error('browser_download_unavailable');
        return saveBrowserDownloadRanges({ download, fileName: args.fileName, signal: args.signal,
            request: inputRelay.request, maxFrameBytes: ingestion.negotiatedCaps?.maxFrameBytes });
    });
    const onDownloadOwnerChange = input.onDownloadOwnerChange;
    React.useEffect(() => {
        onDownloadOwnerChange?.(inputRelay && viewId ? saveDownloadFile : null);
        return () => onDownloadOwnerChange?.(null);
    }, [inputRelay, onDownloadOwnerChange, saveDownloadFile, viewId]);
    const saveDownload = useEventCallback(async (downloadId: string) => {
        const download = metadata?.interaction?.downloads.find(candidate => candidate.downloadId === downloadId);
        if (!download || !viewId || !browserSessionId || !accountBinding) return;
        const result = await requestSaveFile({ fileName: download.name, source: { kind: 'browserDownload',
            reference: { machineId, browserSessionId, viewId, downloadId } } }, accountBinding.scope);
        if (result.status === 'failed') {
            const presentation = presentActionExecutionFailure(result);
            alertActionFailure({ reason: presentation.reason, code: result.errorCode, requestId: result.requestId,
                context: Object.fromEntries(presentation.technicalDetails
                    .filter(line => line.key !== 'code' && line.key !== 'requestId')
                    .map(line => [line.key, line.value])) });
        }
    });
    const clipboardShortcut = React.useMemo(() => inputRelay && metadata?.viewerInput?.controlling
        ? createRemoteViewerClipboardShortcut({
            write: async text => { await inputRelay.request({ kind: 'clipboard', action: 'paste', text }); },
            read: async action => {
                const result = await inputRelay.request({ kind: 'clipboard', action });
                if (result?.kind !== 'clipboard') throw new Error('clipboard_unavailable');
                return result.text;
            },
        }, writeClipboard) : undefined, [inputRelay, metadata?.viewerInput?.controlling, writeClipboard]);
    const retryPicture = socketFailure ? retrySocket : ingestion.retry;
    const pictureFailed = streamPlayerState?.phase === 'error';
    const retry = React.useCallback(() => {
        setAttempt((current) => current + 1);
        // The page may be found again unchanged, and an unchanged page never reopens a picture that failed.
        if (pictureFailed) retryPicture();
    }, [pictureFailed, retryPicture]);
    const discoveredViews = currentDiscovery?.views;
    const retainedOpen = React.useMemo(() => discoveredViews?.find(candidate => candidate.closedAfterRestart)?.closedAfterRestart,
        [discoveredViews]);
    const closedAfterRestart = view ? listedView?.closedAfterRestart : retainedOpen;
    const reopenMissingView = missingView && isManagedBrowserView(view);
    // The watch knows pages by their id, so it can miss that the page it last told as closed was opened again
    // before it began. The page shown again says so.
    const closedViewId = retainedOpen?.viewId;
    const previousViewId = React.useRef(viewId);
    React.useEffect(() => {
        const openedAgain = previousViewId.current === null && viewId !== null && viewId === closedViewId;
        previousViewId.current = viewId;
        if (!openedAgain) return;
        setDiscovery({ status: 'discovering' });
        setAttempt((current) => current + 1);
    }, [closedViewId, viewId]);
    const reopen = useEventCallback(async (address?: string) => {
        if ((!closedAfterRestart && !reopenMissingView) || input.interactionEnabled === false
            || (!requestedMachineId && !sessionRpcSessionId)) return;
        const target = address === undefined ? closedAfterRestart?.target ?? resolveBrowserViewPageTarget(view)
            : resolveExternalUrlTargetFromInput(address);
        const profileId = input.profileId ?? retainedOpen?.profileId;
        const page = closedAfterRestart ?? (view && {
            kind: 'openView' as const,
            browserSessionId: view.browserSessionId,
            viewId: view.viewId,
            platform: view.platform,
            focus: true,
            ...(profileId ? { profileId } : {}),
        });
        if (!target || !page) {
            if (address === undefined) retry();
            return;
        }
        // A typed address replaces both address hints from the retained open.
        const destination = { target, engineOverride: 'managed' as const,
            ...(address === undefined ? {} : { currentUrl: address, currentUrlExpiresAt: undefined }),
        };
        if (!requestedMachineId) {
            // Somebody the Session is shared with has no Machine to address the Action to; without one it would open the
            // page on their own device. Their command goes through the Session, as every other one does.
            const sent = await dispatchBrowserDaemonControlCommandViaMachineRpc({
                sessionId: sessionRpcSessionId, serverId, command: { ...page, ...destination, commandId: randomUUID() },
            });
            const code = !sent.ok ? sent.errorCode ?? sent.reason : sent.result.status === 'failed' ? sent.result.error.code : null;
            if (!code || isActionOutcomeUnknownErrorCodeV1(code)) retry();
            if (!code) return;
            alertActionFailure({ reason: presentActionExecutionFailure({ ok: false, errorCode: code, error: code }).reason, code });
            return;
        }
        const operation = { defaultSessionId: browserSessionId ?? undefined,
            externalActionTarget: { kind: 'machine' as const, machineId: requestedMachineId } };
        const allowSandbox = async () => {
            const result = await executeForPresentation('browser.sandbox.install', { machineId: requestedMachineId }, operation);
            return result ? readBrowserSandboxInstallOutcome(result) : null;
        };
        const open = async (): Promise<void> => {
            const result = await executeForPresentation('browser.view.open',
                { ...page, ...destination, commandId: randomUUID() }, operation);
            if (!result) return;
            if (result.ok || isActionOutcomeUnknownErrorCodeV1(result.errorCode)) retry();
            if (result.ok) return;
            alertActionExecutionFailure(result, result.errorCode === 'sandbox_unavailable' ? {
                title: t('browserPresence.stream.sandboxNeededTitle'),
                fallbackMessage: t('browserPresence.chromeEnd.openFailed'),
                closedCodesOnly: true,
                recovery: {
                    label: t('browserPresence.stream.sandboxAllow'),
                    onPress: async () => { if (await recoverBrowserSandbox(allowSandbox, isActionCurrent)) await open(); },
                },
            } : undefined);
        };
        await open();
    });
    const machineName = input.machineName ?? null;
    const interactionEnabled = input.interactionEnabled !== false;
    const discoveryStatus = discovery.status;
    const failedDiscovery = discovery.status === 'failed' ? discovery.result
        : discovery.status === 'ready' ? discovery.failure ?? null : null;
    const unavailableReason = failedDiscovery?.reason;
    // An open that went through has its page discovered next: that wait is still Connecting, and it
    // ends as soon as discovery settles, whether or not it found the page.
    const firstUseKind = input.firstUse?.kind;
    const firstUseFailure = input.firstUse?.actionFailure;
    // An open still in flight past provisioning is Connecting for as long as its operation runs.
    const firstUse = firstUseKind === 'dispatched'
        ? (discovery.status === 'discovering' || discovery.status === 'idle' ? 'opening' as const : undefined)
        : firstUseKind === 'connecting' ? 'opening' as const : firstUseKind;
    const firstUseTargetUrl = firstUse === 'preparing' || firstUse === 'opening' ? input.firstUse?.targetUrl : undefined;

    return React.useMemo<BrowserStreamedSurfaceRuntime | null>(() => {
        // Before any view exists the empty Session Browser still explains what keeps the agent's
        // browser from opening: the typed first-use state of its open, or an actionable prerequisite
        // discovery names. Any other discovery failure stays quiet.
        if (!discoveredView && closedAfterRestart && !view) return { machineName, playerState: null, closedAfterRestart,
            ...(interactionEnabled ? { onReopen: () => reopen() } : {}) };
        if (view && !discoveredView && (closedAfterRestart || reopenMissingView)) return {
            machineName,
            playerState: null,
            terminal: true,
            closedAfterRestart,
            ...(missingView ? { missingView: true } : {}),
            ...(!closedAfterRestart && view.loadingState === 'failed' && view.lastError ? { diagnosticCode: view.lastError } : {}),
            // The editor can refresh discovery after restoring its own page and request rules.
            ...(interactionEnabled ? { onReopen: reopen, onRetry: retry } : {}),
        };
        if (!view) {
            const prerequisite = unavailableReason === 'managed_package_missing' || unavailableReason === 'session_not_running'
                ? unavailableReason : undefined;
            return firstUse || prerequisite
                ? { machineName, playerState: null, ...(prerequisite ? { unavailableReason: prerequisite } : {}),
                    ...(firstUse ? { firstUse } : {}), ...(firstUseTargetUrl ? { firstUseTargetUrl } : {}),
                    ...(firstUseFailure ? { firstUseFailure } : {}), onRetry: retry }
                : null;
        }
        const discoveryFailure = readActionFailureEnvelope(failedDiscovery);
        const connecting = !discoveryFailure && (discoveryStatus === 'discovering'
            || (Boolean(sourceId) && !socketFailure && (!socket || !playerState)));
        return {
            machineName,
            connecting,
            terminal: missingView || view.adapterRefreshStatus === 'error',
            ...(missingView ? { missingView: true } : {}),
            ...(unavailableReason ? { unavailableReason } : {}),
            ...(discoveryFailure ? { discoveryFailure } : {}),
            ...(view.loadingState === 'failed' && view.lastError ? { diagnosticCode: view.lastError } : {}),
            playerState,
            onRetry: retry,
            input: sendControl && sourceId && streamId
                ? { sourceId, streamId, viewerKey, send: sendControl, ...metadata, ...(sendInput ? { sendInput } : {}),
                    saveDownload, clipboardShortcut, ...(inputStopped ? { hoveredLink: null } : {}) }
                : null,
        };
    }, [closedAfterRestart, discoveredView, interactionEnabled, reopen, reopenMissingView, clipboardShortcut, inputStopped, discoveryStatus, failedDiscovery, firstUse, firstUseFailure, firstUseTargetUrl, machineName, metadata, missingView, playerState, retry, saveDownload, sendControl, sendInput, socket, socketFailure, sourceId, streamId, unavailableReason, view, viewerKey]);
}
