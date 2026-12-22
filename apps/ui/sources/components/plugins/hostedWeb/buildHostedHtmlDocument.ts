import { buildArtifactHtmlDocumentV1 } from '@happier-dev/protocol/artifacts/artifactHtmlDocumentV1';
import { Platform } from 'react-native';
import {
    UiSurfaceCapabilityRequestV1Schema,
    type UiSurfaceNetworkOriginV1,
} from '@happier-dev/protocol/plugins/contributions/ui/hostedHtmlCapabilitiesV1';
import type { PluginHostedHtmlSourceV1 } from '@happier-dev/protocol/plugins/contributions/ui/hostedHtmlSourceV1';
import { PluginHostedWebBridgeBootstrapConfigV1Schema, type PluginHostedWebBridgeBootstrapConfigV1 } from '@happier-dev/protocol/plugins/ui/hostedWebBridge';

type HostedHtmlDocumentIsolation = Readonly<{
    networkOrigins?: readonly UiSurfaceNetworkOriginV1[];
    network?: 'none' | 'open';
    externalHttpLinks?: boolean;
    generatedArtifactNonce?: string;
    /** Trusted plugin UI: no Artifact egress ceiling (owner ruling 2026-10-29). */
    pluginAuthored?: boolean;
}>;

let cachedGuestBootstrapScript: string | null = null;

/** The host's client for the guest, with the App's Inter: loaded with the first hosted page, never at boot. */
async function loadGuestBootstrapScript(): Promise<string> {
    const [face, client] = await Promise.all([import('./hostedInterFace'), import('./guestBootstrap.generated')]);
    return face.buildHostedInterFaceScript() + client.HOSTED_HTML_GUEST_BOOTSTRAP_SCRIPT;
}

function resolveBootstrapConfig(config: PluginHostedWebBridgeBootstrapConfigV1 | undefined) {
    if (config === undefined) return undefined;
    // WebIframeEngine hosts by-value HTML beneath its opaque URL wrapper.
    // The top-level desktop URL may use Tauri's custom scheme; it is not this peer.
    return PluginHostedWebBridgeBootstrapConfigV1Schema.parse(
        Platform.OS === 'web' ? { ...config, hostOrigin: 'null' } : config,
    );
}

function renderHostedHtmlDocument(
    bundle: PluginHostedHtmlSourceV1,
    parsedBootstrap: PluginHostedWebBridgeBootstrapConfigV1 | undefined,
    guestBootstrapScript: string | undefined,
    isolation?: HostedHtmlDocumentIsolation,
): string {
    const requestedCapabilities = UiSurfaceCapabilityRequestV1Schema.parse({
        ...(isolation?.network === undefined ? {} : { network: isolation.network }),
        ...(isolation?.networkOrigins === undefined ? {} : { networkOrigins: [...isolation.networkOrigins] }),
    });
    return buildArtifactHtmlDocumentV1(bundle, {
        bootstrapConfig: parsedBootstrap,
        guestBootstrapScript,
        externalHttpLinks: isolation?.externalHttpLinks,
        requestedCapabilities,
        generatedArtifactNonce: isolation?.generatedArtifactNonce,
        pluginAuthored: isolation?.pluginAuthored,
    });
}

/** Synchronous fast path when no guest bootstrap is needed or the bootstrap script is already cached in memory. */
export function tryBuildHostedHtmlDocumentSync(
    bundle: PluginHostedHtmlSourceV1,
    bootstrapConfig?: PluginHostedWebBridgeBootstrapConfigV1,
    isolation?: HostedHtmlDocumentIsolation,
): string | null {
    const parsedBootstrap = resolveBootstrapConfig(bootstrapConfig);
    if (parsedBootstrap !== undefined && cachedGuestBootstrapScript === null) return null;
    return renderHostedHtmlDocument(
        bundle,
        parsedBootstrap,
        parsedBootstrap === undefined ? undefined : cachedGuestBootstrapScript ?? undefined,
        isolation,
    );
}

/** Hosted and Artifact consumers share bundle resolution and sandbox policy. */
export async function buildHostedHtmlDocument(
    bundle: PluginHostedHtmlSourceV1,
    bootstrapConfig?: PluginHostedWebBridgeBootstrapConfigV1,
    isolation?: HostedHtmlDocumentIsolation,
): Promise<string> {
    const parsedBootstrap = resolveBootstrapConfig(bootstrapConfig);
    const guestBootstrapScript = parsedBootstrap === undefined ? undefined
        : (cachedGuestBootstrapScript ??= await loadGuestBootstrapScript());
    return renderHostedHtmlDocument(bundle, parsedBootstrap, guestBootstrapScript, isolation);
}
