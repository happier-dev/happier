import type {
    PluginHostedWebBridgeBootstrapConfigV1} from '@happier-dev/protocol/plugins/ui/hostedWebBridge';
import type {
    PluginHostedWebSecurityPolicyV1,
} from '@happier-dev/protocol/plugins/contributions/ui/hostedWebSecurity';
import type { UiSurfaceNetworkOriginV1 } from '@happier-dev/protocol/plugins/ui';
import * as React from 'react';
import type { ArtifactHtmlBundleV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { StyleSheet, View } from 'react-native';

import type {
    BrowserDiagnosticsEngineBridgeConfig,
    BrowserFrameNavigationCommand,
    BrowserFrameHostMessageAttachment,
} from '@/components/browser/frame/types';
import { HostedPluginTarget } from '@/components/browser/adapters/HostedPluginTarget.native';
import { BrowserFrameLoading } from '@/components/browser/frame/BrowserFrameLoading';
import { KeyboardAwareModalFrame } from '@/components/ui/keyboardAvoidance';

import type { PluginHostedWebSandboxPolicy } from './sandbox';
import {
    HostedArtifactFrame,
    HostedInlineDocumentFrame,
} from './HostedArtifactFrame.native';
import type { HostedInlineDocumentFrameUnavailableCode } from './hostedInlineDocumentFrameTypes';
import { createPluginHostedWebNativeMessageBridge, type PluginHostedWebNativeBridgeConfig } from './nativeMessageBridge';
import type { McpAppFramePresentation } from './mcpAppFramePresentation';

type PluginHostedWebFrameProps = Readonly<{
    title: string;
    /** Present only for the legacy daemon/session endpoint frame path. */
    url?: string;
    bundle?: ArtifactHtmlBundleV1;
    mcpApp?: McpAppFramePresentation;
    /** Browser-only generated Artifact profile; intentionally inert on native. */
    generatedArtifact?: boolean;
    networkOrigins?: readonly UiSurfaceNetworkOriginV1[];
    network?: 'none' | 'open';
    bootstrapConfig?: PluginHostedWebBridgeBootstrapConfigV1;
    sandbox: PluginHostedWebSandboxPolicy;
    security: PluginHostedWebSecurityPolicyV1;
    testID: string;
    navigationKey?: string;
    navigationCommand?: BrowserFrameNavigationCommand;
    diagnostics?: BrowserDiagnosticsEngineBridgeConfig;
    /** Browser-only capability transport; intentionally inert on native. */
    opaqueArtifactFrame?: boolean;
    /** Reports retirement when a registered document attempts native navigation. */
    onUnexpectedNavigation?: () => void;
    onLoadStart?: () => void;
    onLoad?: () => void;
    onError?: () => void;
    externalHttpLinks?: boolean;
    /** Trusted plugin UI: no Artifact egress ceiling (owner ruling 2026-10-29). */
    pluginAuthored?: boolean;
    bridge?: (PluginHostedWebNativeBridgeConfig & Partial<BrowserFrameHostMessageAttachment>) | null;
    /**
     * A selected Artifact has already been registered by the native registrar.
     * This branch receives only its opaque token and host-built correlation
     * query; it deliberately has no URL, bytes, or cache locator input.
     */
    nativeArtifact?: Readonly<{
        artifactHandleToken: string;
        initialPathAndQuery: string;
    }> | null;
    /** Platform-neutral surface compatibility; direct Wry exists only on desktop/web. */
    desktopArtifact?: Readonly<{
        artifactHandleToken: string;
        initialPathAndQuery: string;
    }> | null;
    onNativeArtifactUnavailable?: () => void;
    onNativeHostedHtmlUnavailable?: (code: HostedInlineDocumentFrameUnavailableCode) => void;
    /** Pane-owned presentation state; native only forwards real view events. */
    nativeArtifactLoadState?: 'loading' | 'ready';
    onNativeArtifactLoadStart?: (event: unknown) => void;
    onNativeArtifactLoadEnd?: (event: unknown) => void;
    onNativeArtifactLoadError?: (event: unknown) => void;
    onNativeArtifactHistoryStateChange?: (canGoBack: boolean) => void;
    onNativeArtifactGoBackResult?: (handled: boolean) => void;
    /**
     * The frame fills its place on a page, so it ends above an open keyboard. Left out where it stands in a
     * list: the list moves, and the keyboard there belongs to the composer.
     */
    endsAboveKeyboard?: boolean;
}>;

/** Neither Android (edge to edge) nor iOS makes an embedded page shorter for the keyboard. */
export function PluginHostedWebFrame(props: PluginHostedWebFrameProps): React.ReactElement {
    const endsAboveKeyboard = props.endsAboveKeyboard === true;
    return (
        // Always the same parent: a new one would reload the page and lose what was typed. Padding, as in dialogs, also
        // holds when the device turns; the offset is the frame's own place, so nothing below it counts twice.
        <KeyboardAwareModalFrame enabled={endsAboveKeyboard} automaticOffset={endsAboveKeyboard} style={styles.frame}>
            <PhysicalHostedWebFrame {...props} />
        </KeyboardAwareModalFrame>
    );
}

function PhysicalHostedWebFrame(props: PluginHostedWebFrameProps): React.ReactElement {
    const artifact = props.nativeArtifact;
    if (artifact) {
        return (
            <NativeArtifactHostedWebFrame
                title={props.title}
                artifact={artifact}
                allowedNavigationOrigins={props.security.allowedNavigationOrigins}
                bridge={props.bridge}
                nativeArtifactLoadState={props.nativeArtifactLoadState}
                navigationCommand={props.navigationCommand}
                onNativeArtifactUnavailable={props.onNativeArtifactUnavailable}
                onNativeArtifactLoadStart={props.onNativeArtifactLoadStart}
                onNativeArtifactLoadEnd={props.onNativeArtifactLoadEnd}
                onNativeArtifactLoadError={props.onNativeArtifactLoadError}
                onNativeArtifactHistoryStateChange={props.onNativeArtifactHistoryStateChange}
                onNativeArtifactGoBackResult={props.onNativeArtifactGoBackResult}
                testID={props.testID}
            />
        );
    }
    if (props.mcpApp !== undefined || props.bundle !== undefined) {
        const source = props.mcpApp ? { mcpApp: props.mcpApp } : { bundle: props.bundle! };
        return (
            <HostedInlineDocumentFrame
                title={props.title}
                {...source}
                networkOrigins={props.networkOrigins}
                network={props.network}
                bootstrapConfig={props.bootstrapConfig}
                allowedNavigationOrigins={props.security.allowedNavigationOrigins}
                {...(props.bridge ? { bridge: props.bridge } : {})}
                {...(props.onNativeHostedHtmlUnavailable
                    ? { onUnavailable: props.onNativeHostedHtmlUnavailable }
                    : {})}
                onLoadStart={props.onLoadStart}
                onLoadEnd={props.onLoad}
                onLoadError={props.onError}
                onBlockedNavigation={props.mcpApp ? props.onUnexpectedNavigation : undefined}
                externalHttpLinks={props.externalHttpLinks}
                pluginAuthored={props.pluginAuthored}
                testID={props.testID}
            />
        );
    }
    if (!props.url) return <></>;
    return (
        <HostedPluginTarget
            title={props.title}
            url={props.url}
            onUnexpectedNavigation={props.onUnexpectedNavigation}
            sandbox={props.sandbox}
            security={props.security}
            testID={props.testID}
            navigationCommand={props.navigationCommand}
            diagnostics={props.diagnostics}
            bridge={props.bridge}
            onLoadStart={props.onLoadStart}
            onLoad={props.onLoad}
            onError={props.onError}
        />
    );
}

const NativeArtifactHostedWebFrame = React.memo(function NativeArtifactHostedWebFrame(props: Readonly<{
    title: string;
    artifact: Readonly<{
        artifactHandleToken: string;
        initialPathAndQuery: string;
    }>;
    allowedNavigationOrigins: readonly string[];
    bridge?: (PluginHostedWebNativeBridgeConfig & Partial<BrowserFrameHostMessageAttachment>) | null;
    nativeArtifactLoadState?: 'loading' | 'ready';
    navigationCommand?: BrowserFrameNavigationCommand;
    onNativeArtifactUnavailable?: () => void;
    onNativeArtifactLoadStart?: (event: unknown) => void;
    onNativeArtifactLoadEnd?: (event: unknown) => void;
    onNativeArtifactLoadError?: (event: unknown) => void;
    onNativeArtifactHistoryStateChange?: (canGoBack: boolean) => void;
    onNativeArtifactGoBackResult?: (handled: boolean) => void;
    testID: string;
}>): React.ReactElement {
    const bridge = props.bridge;
    const nativeMessageBridge = React.useMemo(
        () => (bridge ? createPluginHostedWebNativeMessageBridge({ bridge }) : undefined),
        [bridge],
    );
    const onUnavailableRef = React.useRef(props.onNativeArtifactUnavailable);
    onUnavailableRef.current = props.onNativeArtifactUnavailable;
    const hasOnUnavailable = props.onNativeArtifactUnavailable !== undefined;
    const handleUnavailable = React.useCallback(() => {
        onUnavailableRef.current?.();
    }, []);
    const goBackCommandId = props.navigationCommand?.kind === 'goBack'
        ? props.navigationCommand.commandId
        : undefined;
    const artifactNavigationCommand = React.useMemo(
        () => (goBackCommandId !== undefined
            ? { commandId: goBackCommandId, kind: 'goBack' as const }
            : undefined),
        [goBackCommandId],
    );
    const loading = props.nativeArtifactLoadState === 'loading';
    return (
        <View style={styles.root}>
            <View
                collapsable={false}
                accessibilityElementsHidden={loading}
                importantForAccessibility={loading ? 'no-hide-descendants' : 'auto'}
                style={styles.frame}
            >
                <HostedArtifactFrame
                    title={props.title}
                    artifactHandleToken={props.artifact.artifactHandleToken}
                    initialPathAndQuery={props.artifact.initialPathAndQuery}
                    allowedNavigationOrigins={props.allowedNavigationOrigins}
                    {...(bridge?.attachHostMessages ? { attachHostMessages: bridge.attachHostMessages } : {})}
                    {...(nativeMessageBridge ? { onMessage: nativeMessageBridge } : {})}
                    {...(hasOnUnavailable ? { onUnavailable: handleUnavailable } : {})}
                    {...(props.onNativeArtifactLoadStart ? { onLoadStart: props.onNativeArtifactLoadStart } : {})}
                    {...(props.onNativeArtifactLoadEnd ? { onLoadEnd: props.onNativeArtifactLoadEnd } : {})}
                    onLoadError={props.onNativeArtifactLoadError}
                    onBlockedNavigation={props.onNativeArtifactLoadError}
                    {...(props.onNativeArtifactHistoryStateChange
                        ? { onHistoryStateChange: props.onNativeArtifactHistoryStateChange }
                        : {})}
                    {...(artifactNavigationCommand
                        ? { navigationCommand: artifactNavigationCommand }
                        : {})}
                    {...(props.onNativeArtifactGoBackResult
                        ? { onGoBackResult: props.onNativeArtifactGoBackResult }
                        : {})}
                    testID={props.testID}
                />
            </View>
            {loading ? (
                <View pointerEvents="auto" style={styles.loadingOverlay}>
                    <BrowserFrameLoading testID={props.testID} />
                </View>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create({
    root: {
        flex: 1,
        minWidth: 0,
        minHeight: 0,
    },
    frame: {
        flex: 1,
        minWidth: 0,
        minHeight: 0,
    },
    loadingOverlay: {
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
    },
});
