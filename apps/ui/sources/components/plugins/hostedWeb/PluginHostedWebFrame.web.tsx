import type {
    PluginHostedWebSecurityPolicyV1} from '@happier-dev/protocol/plugins/contributions/ui/hostedWebSecurity';
import type {
    PluginHostedWebBridgeBootstrapConfigV1,
} from '@happier-dev/protocol/plugins/ui/hostedWebBridge';
import type { UiSurfaceNetworkOriginV1 } from '@happier-dev/protocol/plugins/ui';
import * as React from 'react';
import type { ArtifactHtmlBundleV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';

import type {
    BrowserDiagnosticsEngineBridgeConfig,
    BrowserFrameNavigationCommand,
} from '@/components/browser/frame/types';
import {
    HostedPluginTarget,
    type HostedPluginBridgeConfig,
} from '@/components/browser/adapters/HostedPluginTarget.web';

import { PluginHostedArtifactDesktopViewHost } from './PluginHostedArtifactDesktopViewHost';
import type { PluginHostedWebSandboxPolicy } from './sandbox';
import type { HostedInlineDocumentFrameUnavailableCode } from './hostedInlineDocumentFrameTypes';
import type { HostedArtifactRuntimeResources } from './replyToHostedArtifactResourceRequest';
import type { McpAppFramePresentation } from './mcpAppFramePresentation';
const McpAppSandboxFrame = React.lazy(async () => ({
    default: (await import('./McpAppSandboxFrame.web')).McpAppSandboxFrame,
}));

export function PluginHostedWebFrame(props: Readonly<{
    title: string;
    /** Ordinary browser frames require URLs; desktop Artifact frames are direct Wry children. */
    url?: string;
    bundle?: ArtifactHtmlBundleV1;
    mcpApp?: McpAppFramePresentation;
    /** Host-selected generated Artifact profile; never a caller HTML grant. */
    generatedArtifact?: boolean;
    runtimeResources?: HostedArtifactRuntimeResources;
    networkOrigins?: readonly UiSurfaceNetworkOriginV1[];
    network?: 'none' | 'open';
    bootstrapConfig?: PluginHostedWebBridgeBootstrapConfigV1;
    sandbox: PluginHostedWebSandboxPolicy;
    security: PluginHostedWebSecurityPolicyV1;
    testID: string;
    navigationKey?: string;
    navigationCommand?: BrowserFrameNavigationCommand;
    diagnostics?: BrowserDiagnosticsEngineBridgeConfig;
    /** Browser Artifact capability routes must remain opaque to the host origin. */
    opaqueArtifactFrame?: boolean;
    /** Browser-only retirement hook for an opaque Artifact replacement document. */
    onUnexpectedNavigation?: (cause?: 'frameMoved') => void;
    onLoad?: () => void;
    onError?: () => void;
    externalHttpLinks?: boolean;
    /** Trusted plugin UI: no Artifact egress ceiling (owner ruling 2026-10-29). */
    pluginAuthored?: boolean;
    bridge?: HostedPluginBridgeConfig | null;
    /** Compatibility-only native-frame input; desktop uses `desktopArtifact` below. */
    nativeArtifact?: Readonly<{
        artifactHandleToken: string;
        initialPathAndQuery: string;
    }> | null;
    /** Desktop-only direct child input; never routed through the web browser target. */
    desktopArtifact?: Readonly<{
        artifactHandleToken: string;
        initialPathAndQuery: string;
    }> | null;
    onNativeArtifactUnavailable?: () => void;
    /** Native-only inline-document failure signal; inert on web. */
    onNativeHostedHtmlUnavailable?: (code: HostedInlineDocumentFrameUnavailableCode) => void;
    /**
     * Compatibility-only fields on the pane's platform-neutral frame surface.
     * The web renderer has no native Artifact route and intentionally does not
     * inspect these native-view lifecycle facts.
     */
    nativeArtifactLoadState?: 'loading' | 'ready';
    presentationEligible?: boolean;
    onNativeArtifactLoadStart?: (event: unknown) => void;
    onNativeArtifactLoadEnd?: (event: unknown) => void;
    onNativeArtifactLoadError?: (event: unknown) => void;
    onNativeArtifactHistoryStateChange?: (canGoBack: boolean) => void;
    onNativeArtifactGoBackResult?: (handled: boolean) => void;
    /** Native-only: a browser makes room for its keyboard itself. */
    endsAboveKeyboard?: boolean;
}>): React.ReactElement {
    if (props.mcpApp) {
        return <React.Suspense fallback={null}>
            <McpAppSandboxFrame title={props.title} testID={props.testID} presentation={props.mcpApp}
                onError={props.onError} onRetired={props.onUnexpectedNavigation} />
        </React.Suspense>;
    }
    if (props.desktopArtifact) {
        return (
            <PluginHostedArtifactDesktopViewHost
                title={props.title}
                artifact={props.desktopArtifact}
                bridge={props.bridge}
                testID={props.testID}
                nativeArtifactLoadState={props.nativeArtifactLoadState}
                presentationEligible={props.presentationEligible}
                onNativeArtifactUnavailable={props.onNativeArtifactUnavailable}
                onNativeArtifactLoadStart={props.onNativeArtifactLoadStart}
                onNativeArtifactLoadEnd={props.onNativeArtifactLoadEnd}
                onNativeArtifactLoadError={props.onNativeArtifactLoadError}
                navigationCommand={props.navigationCommand}
                onNativeArtifactHistoryStateChange={props.onNativeArtifactHistoryStateChange}
                onNativeArtifactGoBackResult={props.onNativeArtifactGoBackResult}
            />
        );
    }
    const source = props.bundle !== undefined
        ? { bundle: props.bundle }
        : props.url !== undefined ? { url: props.url } : null;
    if (!source) return <></>;
    return (
        <HostedPluginTarget
            title={props.title}
            {...source}
            generatedArtifact={props.generatedArtifact}
            runtimeResources={props.runtimeResources}
            networkOrigins={props.networkOrigins}
            network={props.network}
            bootstrapConfig={props.bootstrapConfig}
            sandbox={props.sandbox}
            security={props.security}
            testID={props.testID}
            navigationKey={props.navigationKey}
            navigationCommand={props.navigationCommand}
            diagnostics={props.diagnostics}
            bridge={props.bridge}
            opaqueArtifactFrame={props.opaqueArtifactFrame}
            onUnexpectedNavigation={props.onUnexpectedNavigation}
            onLoad={props.onLoad}
            onError={props.onError}
            externalHttpLinks={props.externalHttpLinks}
            pluginAuthored={props.pluginAuthored}
        />
    );
}
