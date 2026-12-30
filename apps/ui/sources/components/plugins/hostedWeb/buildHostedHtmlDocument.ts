import { buildArtifactHtmlDocumentV1 } from '@happier-dev/protocol/artifacts/artifactHtmlDocumentV1';
import { Platform } from 'react-native';

import {
    UiSurfaceCapabilityRequestV1Schema,
    type UiSurfaceNetworkOriginV1,
} from '@happier-dev/protocol/plugins/contributions/ui/hostedHtmlCapabilitiesV1';
import type { PluginHostedHtmlSourceV1 } from '@happier-dev/protocol/plugins/contributions/ui/hostedHtmlSourceV1';
import { PluginHostedWebBridgeBootstrapConfigV1Schema, type PluginHostedWebBridgeBootstrapConfigV1 } from '@happier-dev/protocol/plugins/ui/hostedWebBridge';

import { HOSTED_HTML_PAGE_PARTS_CHANGED, HOSTED_HTML_PAGE_PARTS_METHOD, HOSTED_HTML_VISUAL_SNAPSHOT_METHOD } from './hostedHtmlVisualSnapshotCapture';

type HostedHtmlDocumentIsolation = Readonly<{
    networkOrigins?: readonly UiSurfaceNetworkOriginV1[];
    network?: 'none' | 'open';
    externalHttpLinks?: boolean;
    generatedArtifactNonce?: string;
    /** Trusted plugin UI: no Artifact egress ceiling (owner ruling 2026-10-29). */
    pluginAuthored?: boolean;
    deferredResources?: Readonly<Record<string, string>>;
    visualSnapshotCapture?: boolean;
}>;

let cachedGuestBootstrapScript: string | null = null;
let cachedVisualSnapshotCaptureScript: string | null = null;

/** The host's client for the guest, with the App's Inter: loaded with the first hosted page, never at boot. */
async function loadGuestBootstrapScript(): Promise<string> {
    const [face, client] = await Promise.all([import('./hostedInterFace'), import('./guestBootstrap.generated')]);
    return face.buildHostedInterFaceScript() + client.HOSTED_HTML_GUEST_BOOTSTRAP_SCRIPT;
}

function withVisualSnapshotReceiver(script: string, capture: string, identity: PluginHostedWebBridgeBootstrapConfigV1['identity']): string {
    return `(() => {
'use strict';
const page = (${capture});
const identity = ${JSON.stringify(identity)};
const captureMethod = ${JSON.stringify(HOSTED_HTML_VISUAL_SNAPSHOT_METHOD)};
const partsMethod = ${JSON.stringify(HOSTED_HTML_PAGE_PARTS_METHOD)};
const __happierAnswerPrivateHtmlHostMessage = (message, reply) => {
    if (message?.jsonrpc !== '2.0' || (message.method !== captureMethod && message.method !== partsMethod)
        || typeof message.id !== 'string' || message.params?.identity?.instanceId !== identity.instanceId
        || message.params?.identity?.mountNonce !== identity.mountNonce) return;
    try {
        const result = message.method === captureMethod
            ? page.capture()
            : page.arrange(message.params, (parts) => reply({
                jsonrpc: '2.0', method: ${JSON.stringify(HOSTED_HTML_PAGE_PARTS_CHANGED)}, params: { watchId: message.id, parts }
            }));
        return { jsonrpc: '2.0', id: message.id, result };
    } catch {
        return { jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'Private page request failed' } };
    }
};
${script}
})();`;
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
        guestBootstrapScript: parsedBootstrap && guestBootstrapScript && isolation?.visualSnapshotCapture && cachedVisualSnapshotCaptureScript !== null
            ? withVisualSnapshotReceiver(guestBootstrapScript, cachedVisualSnapshotCaptureScript, parsedBootstrap.identity)
            : guestBootstrapScript,
        externalHttpLinks: isolation?.externalHttpLinks,
        requestedCapabilities,
        generatedArtifactNonce: isolation?.generatedArtifactNonce,
        pluginAuthored: isolation?.pluginAuthored,
        deferredResources: isolation?.deferredResources,
    });
}

/** Synchronous fast path when no guest bootstrap is needed or the bootstrap script is already cached in memory. */
export function tryBuildHostedHtmlDocumentSync(
    bundle: PluginHostedHtmlSourceV1,
    bootstrapConfig?: PluginHostedWebBridgeBootstrapConfigV1,
    isolation?: HostedHtmlDocumentIsolation,
): string | null {
    const parsedBootstrap = resolveBootstrapConfig(bootstrapConfig);
    if (parsedBootstrap && (cachedGuestBootstrapScript === null || (isolation?.visualSnapshotCapture && cachedVisualSnapshotCaptureScript === null))) return null;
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
    if (!parsedBootstrap) return renderHostedHtmlDocument(bundle, undefined, undefined, isolation);
    const [guestBootstrapScript] = await Promise.all([
        cachedGuestBootstrapScript ?? loadGuestBootstrapScript().then((script) => (cachedGuestBootstrapScript = script)),
        isolation?.visualSnapshotCapture && cachedVisualSnapshotCaptureScript === null
            ? import('./visualSnapshotCaptureGuest').then((module) => {
                cachedVisualSnapshotCaptureScript = module.VISUAL_SNAPSHOT_CAPTURE_GUEST_SCRIPT;
            })
            : undefined,
    ]);
    return renderHostedHtmlDocument(bundle, parsedBootstrap, guestBootstrapScript, isolation);
}
