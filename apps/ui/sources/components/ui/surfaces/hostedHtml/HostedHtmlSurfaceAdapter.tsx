import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { Item } from '@/components/ui/lists/Item';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { createPluginSurfaceHostApiError } from '@/components/plugins/surfaces/createPluginSurfaceHostApi';
import type { CallerHostedHtmlWaitingReason } from './useSessionCallerHostedHtmlRuntime';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';
import type { PluginSurfaceTarget, SurfaceContext } from '@happier-dev/plugin-sdk/ui';

import type {
    PluginHostedWebSecurityPolicyV1,
    PluginUiHostMethodV1,
    PluginUiJsonValueV1,
    PluginUiLaunchInputV1,
    PluginUiResourceSubscriptionEventV1,
} from '@happier-dev/protocol/plugins/ui';

import {
    createCallerHostedHtmlHostApiBridgeHandler,
    type CallerHostedHtmlHostApiRequest,
} from '@/components/plugins/hostApi/hostedWebAdapter';
import type { CallerHostedHtmlHostApiRequestHandler } from '@/components/plugins/hostApi/hostedWebAdapter';
import type { SessionCallerHostedHtmlRequestController } from './sessionCallerHostedHtmlRequestController';
import { useUiSurfaceLifetimeEffect } from '@/components/plugins/hostApi/useUiSurfaceOwnerLifetime';
import { useUiSurfaceRendererMount } from '@/components/plugins/hostApi/useUiSurfaceRendererMount';
import { BrowserFrameLoading } from '@/components/browser/frame/BrowserFrameLoading';
import { HostedFrameHost } from '@/components/ui/surfaces/framed/HostedFrameHost';
import { UiSurfaceRendererHost } from '@/components/ui/surfaces/UiSurfaceRendererHost';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useBodyHeightWithLine } from '@/components/ui/surfaces/useBodyHeightWithLine';
import { resolveFrameDeviceReason } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { t } from '@/text';
import { SessionWorkPageOwner } from '@/components/sessions/work/sessionWorkSources';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import type { HostedInlineDocumentFrameUnavailableCode } from '@/components/plugins/hostedWeb/hostedInlineDocumentFrameTypes';
import {
    createHostedHtmlVisualSnapshotExchange,
    HostedHtmlVisualSnapshotCaptureContext,
    type HostedHtmlPagePartsBinding,
    type HostedHtmlVisualSnapshotFailure,
} from '@/components/plugins/hostedWeb/hostedHtmlVisualSnapshotCapture';
import { createHostedFrameIntrinsicHeightReporter } from '@/components/plugins/hostApi/hostedFrameIntrinsicHeight';
import { createUiSurfaceMountIdentity } from '@/components/plugins/hostApi/createUiSurfaceMountIdentity';
import { useHostedFrameLifecycle } from '@/components/ui/surfaces/framed/useHostedFrameLifecycle';
import type { HostedHtmlMcpAppSurfaceProps } from './HostedHtmlMcpAppSurface';
import {
    createPluginSurfaceContext,
    getPluginSurfaceTargetMountKey,
    usePluginSurfaceEnvironment,
} from '@/components/plugins/surfaces/pluginSurfaceContext';
import { resolveLocalServicePreviewPlatform } from '@/sync/domains/local/services/preview/platform';
import { requestOpenExternalUrl as openExternalUrl } from '@/utils/url/requestOpenExternalUrl';
import { useLayoutPresentationActive, useLayoutPresentationSignal, usePluginSurfaceFocusEligibility } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { BrowserFrameHostMessageSend } from '@/components/browser/frame/types';

import {
    prepareCallerHostedHtmlSurface,
    type PreparedCallerHostedHtmlSurface,
} from './prepareCallerHostedHtmlSurface';

const CALLER_FRAME_MESSAGES = new Set(['ready', 'error', 'heightChanged', 'hostApi', 'openExternal']);
const HostedHtmlMcpAppSurface = React.lazy(async () => ({
    default: (await import('./HostedHtmlMcpAppSurface')).HostedHtmlMcpAppSurface,
}));
const openCallerExternalLink = async (url: string): Promise<void> => { await openExternalUrl(url); };
const CALLER_SURFACE_STYLE = Object.freeze({ flex: 1, minHeight: 0 });
const CALLER_MOUNT = Object.freeze({ kind: 'embedded' as const, role: 'callerHostedHtml', presentation: 'content' as const });
const subscribeNoChange = () => () => {};
const ready = () => true;
const CALLER_TRANSLATIONS = Object.freeze({});
const CALLER_SANDBOX = Object.freeze({
    scripts: true,
    sameOrigin: false,
    popups: false,
    topNavigation: false,
    mixedContent: false,
});

function isJsonRecord(
    value: PluginUiJsonValueV1 | undefined,
): value is Readonly<Record<string, PluginUiJsonValueV1>> {
    return value !== null
        && value !== undefined
        && typeof value === 'object'
        && !Array.isArray(value);
}
export type CallerHostedHtmlRuntime = Readonly<{
    serverIdentityId: string;
    accountId: string;
    accountEncryptionMode: SurfaceContext['accountEncryptionMode'];
    hostOrigin: string;
    purpose?: 'questionPage';
    workScope?: ServerAccountScope;
    isHostOffline?: () => boolean;
    isRequestReady?: () => boolean;
    subscribeRequestReadiness?: (listener: () => void) => () => void;
    readWaitingReason?: () => CallerHostedHtmlWaitingReason | null;
    openSessionWork?: () => void;
    admittedHostMethods: readonly PluginUiHostMethodV1[];
    createRequestController: (
        publishResourceEvent: (event: PluginUiResourceSubscriptionEventV1) => void,
        mount?: Readonly<{
            mountInstanceKey: string;
            input?: PluginUiLaunchInputV1;
            target?: PluginSurfaceTarget;
            contentFromAnotherPerson?: boolean;
            boardActionContentWrittenByViewer?: true;
            sessionWork?: true;
            canOpenSessionWorkRow?: boolean;
            onWorkAccessEnded?: () => void;
            onWorkRefusal?: (code: 'approval_required' | 'action_disabled') => void;
        }>,
    ) => Readonly<{
        handleRequest: CallerHostedHtmlHostApiRequestHandler;
        dispose(): void;
    }> & Partial<Omit<SessionCallerHostedHtmlRequestController, 'handleRequest' | 'dispose'>>;
    lifetime: Readonly<{
        isCurrent: () => boolean;
        onRetire: (listener: () => void) => Readonly<{ dispose: () => void }>;
    }>;
}>;

/**
 * Session-authored HTML's thin authority adapter around the incumbent frame.
 * The outer Session record supplies revision/currentness and admitted policy; the
 * shared bridge supplies transport, negotiation, subscriptions and teardown.
 */
type CallerHostedHtmlSurfaceProps = Readonly<{
    sessionId?: string;
    title: string;
    recordRevision: string;
    approvalSubject: string;
    source: unknown;
    requestedCapabilities?: unknown;
    input?: PluginUiLaunchInputV1;
    target: PluginSurfaceTarget;
    /** The mounting host's fact about this record: another person than the viewer wrote this HTML. */
    contentFromAnotherPerson?: boolean;
    boardActionContentWrittenByViewer?: true;
    runtime: CallerHostedHtmlRuntime;
    pageParts?: HostedHtmlPagePartsBinding | null;
    onIntrinsicHeightChange?: (height: number) => void;
    onFramePhaseChange?: (phase: 'loading' | 'unavailable' | 'ready') => void;
    testID: string;
}>;

export function HostedHtmlSurfaceAdapter(props: CallerHostedHtmlSurfaceProps | HostedHtmlMcpAppSurfaceProps): React.ReactElement | null {
    if ('mcpApp' in props) return <React.Suspense fallback={props.fallback}>
        <HostedHtmlMcpAppSurface {...props} />
    </React.Suspense>;
    return <CallerHostedHtmlSurface {...props} />;
}

function CallerHostedHtmlSurface(props: CallerHostedHtmlSurfaceProps): React.ReactElement | null {
    const router = useRouter();
    const requestReady = React.useSyncExternalStore(
        props.runtime.subscribeRequestReadiness ?? subscribeNoChange,
        props.runtime.isRequestReady ?? ready,
    );
    const registerVisualSnapshot = React.useContext(HostedHtmlVisualSnapshotCaptureContext);
    const visualSnapshotEnabled = registerVisualSnapshot !== null;
    const widgetViewportHeight = useWidgetPresentation()?.geometry?.height;
    const presentationActive = useLayoutPresentationActive();
    const presentation = useLayoutPresentationSignal();
    const focusEligible = usePluginSurfaceFocusEligibility();
    const followsIntrinsicHeight = props.onIntrinsicHeightChange !== undefined;
    const activityRef = React.useRef({ active: presentationActive });
    activityRef.current = { active: presentationActive };
    const launchInputKey = React.useMemo(() => stableJsonStringify(props.input), [props.input]);
    // Launch input belongs to the physical mount. Equivalent parent snapshots must
    // not dispose its request controller or disconnect the still-running frame.
    const launchInput = React.useMemo(() => props.input, [launchInputKey]);
    const targetKey = React.useMemo(() => stableJsonStringify(props.target), [props.target]);
    // This transport boundary retains an equal accepted disclosure separately
    // from physical identity, so Resource updates never replace the document.
    const target = React.useMemo(() => props.target, [targetKey]);
    const logicalMountKey = React.useMemo(() => stableJsonStringify({
        serverIdentityId: props.runtime.serverIdentityId,
        accountId: props.runtime.accountId,
        purpose: props.runtime.purpose,
        sessionId: props.sessionId,
        target: getPluginSurfaceTargetMountKey(target),
        accountEncryptionMode: props.runtime.accountEncryptionMode,
        approvalSubject: props.approvalSubject,
        recordRevision: props.recordRevision,
        source: props.source,
        requestedCapabilities: props.requestedCapabilities,
        input: launchInput,
        followsIntrinsicHeight,
    }), [
        props.runtime.serverIdentityId,
        props.runtime.accountId,
        props.runtime.purpose,
        props.sessionId,
        target,
        props.runtime.accountEncryptionMode,
        props.approvalSubject,
        props.recordRevision,
        props.source,
        props.requestedCapabilities,
        launchInput,
        followsIntrinsicHeight,
    ]);
    const logicalInstanceId = React.useMemo(
        () => createUiSurfaceMountIdentity()?.instanceId ?? null,
        [logicalMountKey],
    );
    const frameSink = React.useRef<BrowserFrameHostMessageSend | null>(null);
    const bridgeRef = React.useRef<ReturnType<typeof createCallerHostedHtmlHostApiBridgeHandler> | null>(null);
    const captureExchangeRef = React.useRef<ReturnType<typeof createHostedHtmlVisualSnapshotExchange> | null>(null);
    const captureFailureRef = React.useRef<HostedHtmlVisualSnapshotFailure | null>('frame_missing');
    const lifecycle = useHostedFrameLifecycle({
        lifetimeKey: logicalMountKey,
        restartsWhenShownAgain: true,
        // The engine alone lends and takes back `frameSink`: it has already lent it to the
        // replacement document when the previous attempt retires.
        onRetireAttempt: (reason) => {
            bridgeRef.current?.dispose();
            const failed = reason === 'guest_error' || reason === 'load_failed' || reason === 'unexpected_navigation';
            captureExchangeRef.current?.cancel(failed ? 'frame_unavailable' : 'frame_replaced');
        },
    });
    const mount = useUiSurfaceRendererMount({
        lifetime: props.runtime.lifetime,
        mountKey: `${logicalMountKey}\u001f${lifecycle.attempt}`,
        instanceId: logicalInstanceId,
        interactionEnabled: presentationActive,
        focusEligible,
    });
    const frameIdentity = mount.identity;
    const captureExchange = React.useMemo(
        () => visualSnapshotEnabled && frameIdentity ? createHostedHtmlVisualSnapshotExchange(frameIdentity, mount.signal) : null,
        [frameIdentity, mount.signal, visualSnapshotEnabled],
    );
    const [frameUnavailable, setFrameUnavailable] = React.useState<HostedInlineDocumentFrameUnavailableCode | null>(null);
    React.useLayoutEffect(() => {
        setFrameUnavailable(null);
    }, [mount.identity]);
    const handleFrameUnavailable = React.useCallback((code: HostedInlineDocumentFrameUnavailableCode) => {
        if (code === 'native_inline_document_load_failed') {
            lifecycle.fail('load_failed');
            return;
        }
        captureExchangeRef.current?.cancel('frame_unavailable');
        setFrameUnavailable(code);
    }, [lifecycle.fail]);
    const admittedHostMethodsKey = React.useMemo(
        () => stableJsonStringify(props.runtime.admittedHostMethods),
        [props.runtime.admittedHostMethods],
    );
    // Record projections can allocate equal JSON again on presentation updates. Admission follows
    // the same canonical source/policy identity as the physical mount, not those object references;
    // otherwise a still-current frame briefly becomes loading and loses its document.
    const prepared = React.useMemo<PreparedCallerHostedHtmlSurface | null>(() => {
        if (frameIdentity === null) return null;
        try {
            return prepareCallerHostedHtmlSurface({
                source: props.source,
                requestedCapabilities: props.requestedCapabilities,
                purpose: props.runtime.purpose,
                admittedHostMethods: props.runtime.admittedHostMethods,
                canOpenSessionWorkRow: Platform.OS === 'web' && props.sessionId !== undefined,
            });
        } catch {
            return { kind: 'rejected', code: 'source_invalid' };
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps -- logicalMountKey and admittedHostMethodsKey encode the complete canonical inputs.
    }, [frameIdentity, logicalMountKey, admittedHostMethodsKey, props.runtime.hostOrigin]);
    const sessionWork = prepared?.kind === 'admitted' && prepared.sessionWork === true;
    const workInSession = sessionWork && props.sessionId !== undefined;
    const [endedWork, setEndedWork] = React.useState<string | null>(null);
    const [workRefusal, setWorkRefusal] = React.useState<Readonly<{
        mountNonce: string;
        code: 'approval_required' | 'action_disabled';
    }> | null>(null);
    const ended = frameIdentity !== null && endedWork === frameIdentity.mountNonce;
    const refusal = frameIdentity !== null && workRefusal?.mountNonce === frameIdentity.mountNonce ? workRefusal.code : null;
    const nativeWork = sessionWork && Platform.OS !== 'web' && props.runtime.openSessionWork
        ? <Item title={t('sessionBoard.item.workOpen')} testID={`${props.testID}-open-work`} onPress={props.runtime.openSessionWork} />
        : null;
    const { reportBodyHeight, onLineLayout } = useBodyHeightWithLine(props.onIntrinsicHeightChange, refusal !== null || nativeWork !== null);
    const reportHeight = React.useRef(reportBodyHeight);
    reportHeight.current = reportBodyHeight;
    const heightReporter = React.useMemo(() => createHostedFrameIntrinsicHeightReporter({
        publish: (height) => reportHeight.current(height),
        scheduleFrame: (callback) => requestAnimationFrame(callback),
        cancelFrame: (handle) => cancelAnimationFrame(handle),
    }), [mount.identity]);
    useUiSurfaceLifetimeEffect(() => () => heightReporter.dispose(), [heightReporter]);
    React.useLayoutEffect(() => {
        // The physical document can outlive its presenter. A replacement needs
        // its published room even when the guest's dimensions have not changed.
        const height = heightReporter.readPublishedHeight();
        if (height !== null && mount.isCurrent()) reportBodyHeight(height);
    }, [heightReporter, mount.isCurrent, reportBodyHeight]);
    const { boardActionContentWrittenByViewer, contentFromAnotherPerson } = props;
    const createRequestController = props.runtime.createRequestController;
    const requestController = React.useMemo(
        () => frameIdentity === null || (sessionWork && !workInSession) || ended
            ? null
            : createRequestController(
                (event) => {
                    bridgeRef.current?.publishResourceSubscriptionEvent(event, workInSession && event.kind === 'error'
                        && event.diagnostics?.includes('session_work_access_ended') === true);
                },
                {
                    mountInstanceKey: frameIdentity.instanceId,
                    contentFromAnotherPerson,
                    boardActionContentWrittenByViewer,
                    target,
                    ...(workInSession ? {
                        sessionWork: true,
                        canOpenSessionWorkRow: Platform.OS === 'web',
                        onWorkAccessEnded: () => setEndedWork(frameIdentity.mountNonce),
                        onWorkRefusal: (code) => setWorkRefusal({ mountNonce: frameIdentity.mountNonce, code }),
                    } : { input: launchInput }),
                },
            ),
        [createRequestController, frameIdentity, launchInput, contentFromAnotherPerson, boardActionContentWrittenByViewer, sessionWork, workInSession, ended],
    );
    React.useLayoutEffect(() => { requestController?.updateSurfaceTarget?.(target); }, [requestController, target]);
    React.useLayoutEffect(() => {
        requestController?.setPresentationActive?.(presentationActive && requestReady);
    }, [presentationActive, requestController, requestReady]);
    useUiSurfaceLifetimeEffect(() => {
        // Ended access reaches the page at once, also a hidden one, which doesn't render.
        const registration = props.runtime.lifetime.onRetire(() => {
            requestController?.retireWork?.('stale_surface');
            bridgeRef.current?.dispose();
        });
        return () => registration.dispose();
    }, [props.runtime.lifetime, requestController]);
    const authorizeRequest = React.useCallback((request: CallerHostedHtmlHostApiRequest): boolean => {
        if (prepared?.kind !== 'admitted') return false;
        if (request.method !== 'readResource'
            && request.method !== 'watchResource'
            && request.method !== 'executeAction') return true;
        if (!isJsonRecord(request.payload)) return false;
        const reference = request.method === 'executeAction'
            ? request.payload.action
            : request.payload.resource;
        if (reference === undefined) return false;
        const admitted = request.method === 'executeAction'
            ? prepared.capabilityManifest.requested.actions
            : prepared.capabilityManifest.requested.resources;
        const referenceKey = stableJsonStringify(reference);
        return admitted.some((candidate) => stableJsonStringify(candidate) === referenceKey);
    }, [prepared]);
    // The bridge belongs to the physical mount and its authority, not to the identity of the
    // context object. Context changes travel through the bridge's own `pushSurfaceContext`,
    // which already suppresses semantically identical snapshots; rebuilding the bridge instead
    // disposed it, and `dispose` tells a still-running frame it was `disconnected`.
    const environment = usePluginSurfaceEnvironment(resolveLocalServicePreviewPlatform());
    const surfaceSnapshot = React.useMemo(() => (
        prepared?.kind === 'admitted'
            ? createPluginSurfaceContext({
                mount: CALLER_MOUNT,
                target: sessionWork ? { kind: 'app' } : target,
                accountEncryptionMode: props.runtime.accountEncryptionMode,
                environment: sessionWork ? { ...environment, openedFrom: undefined } : environment,
                translations: CALLER_TRANSLATIONS,
            })
            : null
    ), [environment, prepared, sessionWork, target, props.runtime.accountEncryptionMode]);
    // Read at bridge construction so the first negotiation already carries the current
    // environment (before reveal); later changes are pushed, never a new bridge.
    const surfaceSnapshotRef = React.useRef(surfaceSnapshot);
    surfaceSnapshotRef.current = surfaceSnapshot;
    const bridge = React.useMemo(() => {
        if (frameIdentity === null || requestController === null || prepared?.kind !== 'admitted' || surfaceSnapshotRef.current === null) return null;
        return createCallerHostedHtmlHostApiBridgeHandler({
            callerAuthority: {
                kind: props.runtime.purpose ?? 'callerHostedHtml',
                ...(props.sessionId ? { sessionId: props.sessionId } : {}),
                recordRevision: props.recordRevision,
            },
            requestIdPrefix: sessionWork ? 'session-work' : `session-html:${props.sessionId}:${props.recordRevision}`,
            identity: frameIdentity,
            handleRequest: (request, options) => {
                if (props.runtime.isRequestReady?.() === false && request.method !== 'disposeHostResource') {
                    return createPluginSurfaceHostApiError('unavailable', ['home_unreachable']);
                }
                // A page in a hidden tab goes on reading; what a person would notice waits until they see the page.
                if ((request.method === 'notify' || request.method === 'executeAction' || request.method === 'openResource') && !presentation.get()) {
                    return createPluginSurfaceHostApiError('unavailable', ['scopeClosed']);
                }
                return requestController.handleRequest(request, options);
            },
            authorizeRequest,
            canonicalHostApi: {
                identity: frameIdentity,
                surface: surfaceSnapshotRef.current,
                methods: prepared.advertisedHostMethods,
                activity: activityRef.current,
            },
            readInstalledMethods: () => prepared.advertisedHostMethods,
            postToFrame: (message) => frameSink.current?.(message),
            canPublishCallerResourceResult: requestController.canPublishWork,
            bootstrap: {
                frameOrigin: 'null',
                ...(sessionWork || launchInput === undefined ? {} : { launchInput }),
            },
            isCurrent: mount.isCurrent,
            isHostOffline: props.runtime.isHostOffline,
            onReadyStateChange: (state) => {
                if (state.state === 'ready') lifecycle.markReady();
            },
            onGuestError: () => lifecycle.fail('guest_error'),
            ...(sessionWork || props.runtime.purpose === 'questionPage' ? {} : { onOpenExternal: openCallerExternalLink }),
            ...(followsIntrinsicHeight ? { onHeightChanged: heightReporter.report } : {}),
        });
    }, [authorizeRequest, frameIdentity, followsIntrinsicHeight, heightReporter, lifecycle.fail, lifecycle.markReady, mount.isCurrent, prepared, presentation, launchInput, props.recordRevision,
        props.runtime.isHostOffline, props.runtime.isRequestReady, props.runtime.purpose, props.sessionId, requestController, sessionWork]);
    React.useEffect(() => {
        bridgeRef.current = bridge;
        return () => {
            if (bridgeRef.current === bridge) bridgeRef.current = null;
            bridge?.dispose();
        };
    }, [bridge]);
    React.useEffect(() => {
        // The whole surface snapshot, exactly as the bridge was constructed with it: this is the
        // mount's context producer, and `pushSurfaceContext` republishes nothing when the
        // snapshot is semantically identical.
        if (surfaceSnapshot !== null) bridge?.pushSurfaceContext(surfaceSnapshot, { active: presentationActive });
    }, [bridge, surfaceSnapshot, presentationActive]);
    React.useEffect(() => () => requestController?.dispose(), [requestController]);
    const attachHostMessages = React.useCallback((send: BrowserFrameHostMessageSend) => {
        frameSink.current = send;
        return () => {
            if (frameSink.current !== send) return;
            frameSink.current = null;
            captureExchangeRef.current?.cancel('frame_replaced');
        };
    }, []);
    const bridgeConfig = React.useMemo(() => (
        frameIdentity && bridge ? {
            expectedOrigin: 'null' as const,
            identity: frameIdentity,
            allowedMessageKinds: CALLER_FRAME_MESSAGES,
            attachHostMessages,
            onMessage: bridge,
            ...(captureExchange ? { onVisualSnapshotResponse: captureExchange.receive } : {}),
        } : null
    ), [attachHostMessages, bridge, captureExchange, frameIdentity]);
    const callerConnect = prepared?.kind === 'admitted' && prepared.callerConnect;
    const bootstrapConfig = React.useMemo(() => (
        frameIdentity ? {
            identity: frameIdentity,
            frameOrigin: 'null' as const,
            hostOrigin: props.runtime.hostOrigin,
            ...(callerConnect ? { callerConnect: true as const } : {}),
        } : null
    ), [callerConnect, frameIdentity, props.runtime.hostOrigin]);
    const securityPolicy = React.useMemo<PluginHostedWebSecurityPolicyV1 | null>(() => (
        prepared?.kind === 'admitted' ? {
            allowedNavigationOrigins: [],
            allowedCallbackOrigins: [],
            allowedConnectOrigins: [...prepared.frameSource.networkOrigins],
            csp: {
                connectSrc: prepared.frameSource.networkOrigins.length > 0 ? 'declaredOrigins' : 'none',
                allowDataUrls: true,
                allowBlobUrls: false,
                allowInlineStyles: true,
                allowEval: false,
            },
            sourceMaps: 'disabled',
            mixedContent: 'deny',
        } : null
    ), [prepared]);
    const handleFrameLoadError = React.useCallback(() => lifecycle.fail('load_failed'), [lifecycle.fail]);
    React.useLayoutEffect(() => {
        captureFailureRef.current = lifecycle.failure || frameUnavailable || prepared?.kind !== 'admitted'
            ? 'frame_unavailable'
            : !lifecycle.ready || !lifecycle.loaded
                ? 'frame_missing'
                : null;
    }, [frameUnavailable, lifecycle.failure, lifecycle.loaded, lifecycle.ready, prepared]);
    React.useLayoutEffect(() => {
        if (!registerVisualSnapshot) return;
        captureExchangeRef.current = captureExchange;
        let current = true;
        const unregister = registerVisualSnapshot(async (sourceRevision, signal) => {
            if (!current || sourceRevision !== props.recordRevision || (frameIdentity !== null && !mount.isCurrent())) {
                return { ok: false, code: 'frame_replaced' };
            }
            if (sessionWork) {
                const html = requestController?.readWorkSnapshot?.();
                return html ? { ok: true, html, unavailablePlaces: 0 } : { ok: false, code: 'frame_unavailable' };
            }
            if (captureFailureRef.current) return { ok: false, code: captureFailureRef.current };
            const send = frameSink.current;
            if (!send || !captureExchange) return { ok: false, code: 'frame_missing' };
            return captureExchange.request(send, signal);
        });
        return () => {
            current = false;
            captureExchangeRef.current = null;
            captureExchange?.cancel('frame_replaced');
            unregister();
        };
    }, [captureExchange, frameIdentity, mount.isCurrent, props.recordRevision, registerVisualSnapshot, requestController, sessionWork]);
    React.useLayoutEffect(() => {
        const send = frameSink.current;
        if (sessionWork || captureFailureRef.current || !presentationActive || !mount.isCurrent() || !send || !props.pageParts) return;
        return captureExchange?.watchParts(send, props.pageParts);
    }, [captureExchange, frameUnavailable, lifecycle.failure, lifecycle.loaded, lifecycle.ready, mount.isCurrent,
        prepared, presentationActive, props.pageParts, sessionWork]);
    const unavailable = frameIdentity === null || prepared?.kind !== 'admitted' || frameUnavailable !== null || lifecycle.failure !== null;
    const phase = unavailable ? 'unavailable' : lifecycle.loaded && lifecycle.ready ? 'ready' : 'loading';
    React.useEffect(() => { props.onFramePhaseChange?.(phase); }, [phase, props.onFramePhaseChange]);
    if (unavailable && props.runtime.purpose === 'questionPage') return null;
    if (ended || (sessionWork && !workInSession)) {
        return <SurfaceStateCard testID={`${props.testID}-work-unavailable`} kind="unavailable"
            title={ended ? t('sessionBoard.item.workAccessEnded') : t('sessionBoard.item.workOutsideSession')} accessibilitySemantics="status" />;
    }
    if (frameIdentity === null || prepared === null) {
        return (
            <SurfaceStateCard
                testID={`${props.testID}-unavailable`}
                kind="unavailable"
                title={t('sessionBoard.item.rendererUnavailable.title')}
                reason={t('sessionBoard.item.rendererUnavailable.reason')}
                diagnosticCode="hosted_web_profile_isolation_unavailable"
                accessibilitySemantics="status"
            />
        );
    }
    if (prepared.kind !== 'admitted') {
        return (
            <SurfaceStateCard
                testID={`${props.testID}-unavailable`}
                kind="unavailable"
                title={t('sessionBoard.item.rendererUnavailable.title')}
                reason={t('sessionBoard.item.rendererUnavailable.reason')}
                diagnosticCode={prepared.code}
                accessibilitySemantics="status"
            />
        );
    }
    if (frameUnavailable) {
        return <>
            <SurfaceStateCard
                testID={`${props.testID}-unavailable`}
                kind="unavailable"
                title={t('sessionBoard.item.rendererUnavailable.title')}
                reason={resolveFrameDeviceReason(frameUnavailable) ?? t('sessionBoard.item.rendererUnavailable.reason')}
                diagnosticCode={frameUnavailable}
                accessibilitySemantics="status"
            />
            {nativeWork}
        </>;
    }
    if (lifecycle.failure) {
        return (
            <SurfaceStateCard
                testID={`${props.testID}-error`}
                kind="error"
                title={t('browserShell.frame.errorTitle')}
                diagnosticCode={`hosted_frame_${lifecycle.failure}`}
                action={{ label: t('browserShell.toolbar.reloadAfterCrash'), onPress: lifecycle.reload }}
                accessibilitySemantics="alert"
            />
        );
    }
    if (!bridge || !bridgeConfig || !bootstrapConfig || !securityPolicy) return null;

    const workScope = props.runtime.workScope;
    const hostedHtmlRenderer = () => (
        <View style={widgetViewportHeight === undefined ? CALLER_SURFACE_STYLE : { height: widgetViewportHeight }}>
          {workInSession && presentationActive && workScope && props.sessionId !== undefined
            ? <SessionWorkPageOwner accountScope={workScope} sessionId={props.sessionId} /> : null}
          <View style={CALLER_SURFACE_STYLE}>
          <HostedFrameHost
            title={props.title}
            bundle={prepared.frameSource.bundle}
            network={prepared.frameSource.network}
            networkOrigins={prepared.frameSource.networkOrigins}
            externalHttpLinks={!sessionWork && props.runtime.purpose !== 'questionPage'}
            bootstrapConfig={bootstrapConfig}
            sandbox={CALLER_SANDBOX}
            security={securityPolicy}
            testID={props.testID}
            onNativeHostedHtmlUnavailable={handleFrameUnavailable}
            onLoad={lifecycle.markLoaded}
            onError={handleFrameLoadError}
            onUnexpectedNavigation={lifecycle.endDocument}
            bridge={bridgeConfig}
          />
          {/* The mounted frame is blank until its document speaks or has loaded; a question page's own card says so itself. */}
          {!lifecycle.ready && !lifecycle.loaded && props.runtime.purpose !== 'questionPage'
            ? <View pointerEvents="none" style={StyleSheet.absoluteFill}><BrowserFrameLoading testID={props.testID} /></View> : null}
          </View>
          {(nativeWork || refusal) && <View testID={`${props.testID}-work-line`} onLayout={onLineLayout}>
            {nativeWork}
            {refusal && <SurfaceStateCard testID={`${props.testID}-work-permission`} kind="denied" size="line" title={t('sessionBoard.item.workNeedsPermission')}
              action={{ label: t('sessionBoard.item.workPermissionSettings'), onPress: () => router.push('/settings/actions/session.work.get') }}
              secondaryAction={{ label: t('common.retry'), onPress: lifecycle.reload }} />}
          </View>}
        </View>
    );
    return (
        <UiSurfaceRendererHost
            kind="hostedHtml"
            renderers={{
                declarative: () => null,
                hostedHtml: hostedHtmlRenderer,
                hostedWeb: () => null,
                reactNative: () => null,
            }}
        />
    );
}
