import * as React from 'react';
import { BackHandler, Platform, View, useWindowDimensions } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_ICON_BUTTON_SIZE } from '@happier-dev/plugin-ui/presentation';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { JsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import type { PluginHostedWebSecurityPolicyV1 } from '@happier-dev/protocol/plugins/ui';

import { BrowserFrameLoading } from '@/components/browser/frame/BrowserFrameLoading';
import { createHostedFrameIntrinsicHeightReporter } from '@/components/plugins/hostApi/hostedFrameIntrinsicHeight';
import { useUiSurfaceLifetimeEffect } from '@/components/plugins/hostApi/useUiSurfaceOwnerLifetime';
import type { McpAppSandboxCsp } from '@/components/plugins/hostedWeb/mcpAppFramePresentation';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import {
    RetainedPresentationSlotBinder,
    RetainedPresentationViewportContext,
    useOptionalRetainedPresentationSlotsStore,
    type RetainedPresentationRect,
} from '@/components/ui/presentation/retainedPresentationSlots';
import { HostedFrameHost } from '@/components/ui/surfaces/framed/HostedFrameHost';
import { useHostedFrameLifecycle } from '@/components/ui/surfaces/framed/useHostedFrameLifecycle';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { ESCAPE_LAYER_PRIORITIES, useEscapeLayer } from '@/keyboard/escape';
import { resolveFrameDeviceReason } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { t } from '@/text';

import { createMcpAppChannel, type McpAppDisplayMode } from './mcpAppChannel';

const SANDBOX = { scripts: true, sameOrigin: false, popups: false, topNavigation: false, mixedContent: false };
const SECURITY: PluginHostedWebSecurityPolicyV1 = {
    allowedNavigationOrigins: [], allowedCallbackOrigins: [], allowedConnectOrigins: [],
    csp: { connectSrc: 'none', allowDataUrls: true, allowBlobUrls: false, allowInlineStyles: true, allowEval: false },
    sourceMaps: 'disabled', mixedContent: 'deny',
};
const INLINE_ONLY: readonly McpAppDisplayMode[] = ['inline'];
const DISPLAY_MODES: readonly McpAppDisplayMode[] = ['inline', 'fullscreen'];
const RESERVED_INLINE_HEIGHT = 286;
const retireWithRow = () => false;

function mcpAppInlineHeightLimit(windowHeight: number): number {
    return Math.round(windowHeight * 0.6);
}

/** The App's card before its document exists: the same material and reserved height the live frame opens at. */
export function McpAppFrameLoading({ testID }: Readonly<{ testID: string }>) {
    const { height } = useWindowDimensions();
    return <SurfaceCard padding="none" style={{ minHeight: Math.min(mcpAppInlineHeightLimit(height), RESERVED_INLINE_HEIGHT), overflow: 'hidden' }}>
        <BrowserFrameLoading testID={testID} />
    </SurfaceCard>;
}

export type HostedHtmlMcpAppSurfaceProps = Readonly<{
    title: string;
    testID: string;
    mcpApp: Readonly<{
        mountKey: string;
        html: string;
        csp: McpAppSandboxCsp;
        input: JsonObject;
        result: JsonObject;
        callTool: (name: string, args: JsonObject, signal: AbortSignal) => Promise<ActionExecuteResult>;
    }>;
    fallback: React.ReactNode;
    onToolFailure?: (failure: ActionExecuteFailure) => void;
    fullscreenBottomInset?: number;
    onFullscreenChange?: (fullscreen: boolean) => void;
}>;

/** Transcript-facing presentation of the MCP Apps document profile. */
export function HostedHtmlMcpAppSurface(props: HostedHtmlMcpAppSurfaceProps): React.ReactElement {
    const [frameAttempt, setFrameAttempt] = React.useState(0);
    const reloadFrame = React.useCallback(() => setFrameAttempt(current => current + 1), []);
    return <HostedMcpAppDocument key={JSON.stringify([props.mcpApp.mountKey, frameAttempt])} {...props} onReload={reloadFrame} />;
}

function HostedMcpAppDocument({
    title, testID, mcpApp, fallback, onReload, onToolFailure, fullscreenBottomInset = 0, onFullscreenChange,
}: HostedHtmlMcpAppSurfaceProps & Readonly<{ onReload: () => void }>) {
    const lifecycle = useHostedFrameLifecycle({ lifetimeKey: mcpApp.mountKey });
    const [unavailable, setUnavailable] = React.useState<string | null>(null);
    const [height, setHeight] = React.useState<number | null>(null);
    const [appFullscreen, setAppFullscreen] = React.useState(false);
    const [expanded, setExpanded] = React.useState(false);
    const [fullscreenViewport, setFullscreenViewport] = React.useState<RetainedPresentationRect | null>(null);
    const viewport = React.useContext(RetainedPresentationViewportContext);
    const retainedSlots = useOptionalRetainedPresentationSlotsStore();
    const usesRetainedSlot = viewport !== null && retainedSlots !== null;
    const slotId = React.useId();
    const { width: windowWidth, height: windowHeight } = useWindowDimensions();
    const { theme } = useUnistyles();
    const maxHeight = mcpAppInlineHeightLimit(windowHeight);
    const chromeHeight = HAPPIER_ICON_BUTTON_SIZE + theme.space.s2 * 2 + StyleSheet.hairlineWidth;
    const inlineHeight = Math.min(height === null ? RESERVED_INLINE_HEIGHT : height + chromeHeight, maxHeight);
    const fullscreenHeight = fullscreenViewport
        ? Math.min(fullscreenViewport.height, windowHeight - fullscreenBottomInset - fullscreenViewport.y)
        : 0;
    const fullscreen = usesRetainedSlot && expanded && fullscreenHeight > 0;
    const fullscreenBounds = fullscreen && fullscreenViewport ? { ...fullscreenViewport, height: fullscreenHeight } : undefined;
    const context = React.useMemo(() => ({
        displayMode: fullscreen ? 'fullscreen' as const : 'inline' as const,
        availableDisplayModes: usesRetainedSlot ? DISPLAY_MODES : INLINE_ONLY,
        containerDimensions: fullscreen
            ? { height: Math.max(0, fullscreenHeight - chromeHeight) }
            : { maxHeight: Math.max(0, maxHeight - chromeHeight) },
        theme: theme.dark ? 'dark' as const : 'light' as const,
        platform: Platform.OS === 'web' ? 'web' as const : 'mobile' as const,
    }), [chromeHeight, fullscreen, fullscreenHeight, maxHeight, theme.dark, usesRetainedSlot]);
    const callTool = useEventCallback(mcpApp.callTool);
    const reportToolFailure = useEventCallback((failure: ActionExecuteFailure) => onToolFailure?.(failure));
    const heightReporter = React.useMemo(() => createHostedFrameIntrinsicHeightReporter({
        publish: setHeight,
        // Browsers refuse these functions when called as another object's method.
        scheduleFrame: callback => requestAnimationFrame(callback),
        cancelFrame: handle => cancelAnimationFrame(handle),
    }), []);
    useUiSurfaceLifetimeEffect(() => () => heightReporter.dispose(), [heightReporter]);
    // The stored initial payload and channel belong to the exact mount key.
    const [channel] = React.useState(() => createMcpAppChannel({
        input: mcpApp.input,
        result: mcpApp.result,
        context,
        callTool,
        onToolFailure: reportToolFailure,
        onFailure: setUnavailable,
        onSize: heightReporter.report,
        onReady: lifecycle.markReady,
        onFullscreenSupport: setAppFullscreen,
    }));
    React.useLayoutEffect(() => channel.updateContext(context), [channel, context]);
    const presentation = React.useMemo(() => ({
        html: mcpApp.html,
        csp: mcpApp.csp,
        channel,
    }), [channel, mcpApp.csp, mcpApp.html]);
    const onUnexpectedNavigation = React.useCallback(() => lifecycle.fail('unexpected_navigation'), [lifecycle.fail]);
    const onLoadError = React.useCallback(() => lifecycle.fail('load_failed'), [lifecycle.fail]);

    React.useLayoutEffect(() => {
        if (!expanded || !viewport) return;
        let current = true;
        viewport.measure(bounds => { if (current) setFullscreenViewport(bounds); });
        return () => { current = false; };
    }, [expanded, fullscreenBottomInset, viewport, windowHeight, windowWidth]);
    React.useLayoutEffect(() => {
        if (!expanded) return;
        onFullscreenChange?.(true);
        return () => onFullscreenChange?.(false);
    }, [expanded, onFullscreenChange]);
    const exitFullscreen = React.useCallback(() => {
        setExpanded(false);
        setFullscreenViewport(null);
        return true;
    }, []);
    useEscapeLayer({ priority: ESCAPE_LAYER_PRIORITIES.overlay, enabled: expanded, onEscape: exitFullscreen });
    React.useEffect(() => {
        if (!expanded || Platform.OS !== 'android') return;
        const back = BackHandler.addEventListener('hardwareBackPress', exitFullscreen);
        return () => back.remove();
    }, [expanded, exitFullscreen]);
    const toggleFullscreen = useEventCallback(() => {
        if (expanded) exitFullscreen();
        else setExpanded(true);
    });

    const failure = unavailable ?? lifecycle.failure;
    const reloadUnavailable = failure === 'mcp_app_protocol_unsupported'
        || failure === 'native_frame_adapter_unavailable'
        || failure === 'hosted_web_profile_isolation_unavailable';
    const fullscreenLabel = expanded ? t('common.close') : t('files.viewer.viewFullScreen');
    // The portal places the same document over either the row or the transcript viewport,
    // leaving the Session composer available for pending approvals in both positions.
    // Loading keeps only the reserved card, so nothing moves when the App arrives; the ordinary result reads
    // under the card only when the App itself cannot show.
    return <>
        <View style={{ height: inlineHeight }}>
            <RetainedPresentationSlotBinder enabled={usesRetainedSlot} slotId={slotId} windowGeometry={fullscreenBounds}
                retainOnUnmount={retireWithRow} accessibilityLabel={title}>
                <SurfaceCard padding="none" style={styles.card} fill>
                    <View style={styles.root} testID={testID}>
                        <View style={styles.chrome}>
                            <Text numberOfLines={1} style={styles.title}>{title}</Text>
                            {usesRetainedSlot && appFullscreen && (failure === null || expanded) ? (
                                <IconButton testID={`${testID}-fullscreen`} accessibilityLabel={fullscreenLabel} tooltip={fullscreenLabel}
                                    iconName={expanded ? 'arrows-in' : 'arrows-out'} onPress={toggleFullscreen} />
                            ) : null}
                            {failure === null ? (
                                <IconButton testID={`${testID}-reload`} accessibilityLabel={t('browserShell.toolbar.reloadAfterCrash')}
                                    tooltip={t('browserShell.toolbar.reloadAfterCrash')} iconName="arrow-clockwise" onPress={onReload} />
                            ) : null}
                        </View>
                        {failure === null ? (
                            <View style={styles.frame}>
                                {!lifecycle.ready ? <View style={styles.loading}><BrowserFrameLoading testID={testID} /></View> : null}
                                <View style={[styles.frame, lifecycle.ready ? undefined : styles.hiddenFrame]}
                                    pointerEvents={lifecycle.ready ? 'auto' : 'none'} accessibilityElementsHidden={!lifecycle.ready}
                                    importantForAccessibility={lifecycle.ready ? 'auto' : 'no-hide-descendants'}>
                                    <HostedFrameHost title={title} mcpApp={presentation} sandbox={SANDBOX} security={SECURITY}
                                        testID={`${testID}-frame`} onNativeHostedHtmlUnavailable={setUnavailable}
                                        onUnexpectedNavigation={onUnexpectedNavigation}
                                        onError={onLoadError} />
                                </View>
                            </View>
                        ) : (
                            <View style={styles.failure}>
                                <SurfaceStateCard testID={`${testID}-unavailable`} kind="error" size="pane"
                                    title={t(reloadUnavailable ? 'browserShell.frame.errorTitle' : 'browserShell.frame.appStoppedTitle')}
                                    reason={resolveFrameDeviceReason(failure) ?? undefined} diagnosticCode={failure}
                                    action={reloadUnavailable ? undefined : { label: t('browserShell.toolbar.reload'), onPress: onReload }} />
                            </View>
                        )}
                    </View>
                </SurfaceCard>
            </RetainedPresentationSlotBinder>
        </View>
        {failure === null ? null : fallback}
    </>;
}

const styles = StyleSheet.create((theme) => ({
    card: { overflow: 'hidden' },
    root: { flex: 1, backgroundColor: theme.colors.surface.base },
    chrome: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s2,
        paddingLeft: theme.space.s12,
        paddingRight: theme.space.s4,
        paddingVertical: theme.space.s2,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: theme.colors.border.divider,
    },
    title: {
        flex: 1,
        minWidth: 0,
        ...Typography.variant('meta', 'medium'),
        color: theme.colors.text.secondary,
    },
    failure: { flex: 1, justifyContent: 'center' },
    frame: { flex: 1 },
    hiddenFrame: { opacity: 0 },
    loading: { ...StyleSheet.absoluteFill },
}));
