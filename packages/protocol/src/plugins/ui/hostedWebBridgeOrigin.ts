import { isExactBridgeOriginV1 } from '../../frameBridge/frameBridgeOrigin.js';

const HOSTED_WEB_NATIVE_ARTIFACT_PARTITION_PATTERN = /^hpa_[a-f0-9]{64}$/u;
const HOSTED_WEB_ANDROID_ARTIFACT_FRAME_HOST_SUFFIX = '.plugins.happier.dev';

/**
 * iOS serves verified Artifact bytes through a token-qualified `WKURLSchemeHandler`.
 * This is intentionally the only non-HTTP frame address the bridge admits.
 */
export const PLUGIN_HOSTED_WEB_NATIVE_ARTIFACT_URL_SCHEME_V1 = 'happier-hosted-artifact';

/**
 * Native Artifact frames have three renderer adapters. Android's WebView asset
 * loader requires an HTTPS origin; iOS's `WKURLSchemeHandler` and the factual
 * macOS direct-Wry desktop adapter have no HTTP server and therefore use
 * Protocol's explicitly admitted token scheme. This does not claim a desktop
 * implementation on Windows or Linux.
 */
export type PluginHostedWebNativeArtifactFramePlatformV1 = 'ios' | 'android' | 'desktop';

/**
 * The one bridge-origin derivation for registered native Artifact frames.
 * Consumers receive only a verified opaque partition id and must not derive a
 * URL from an Artifact path, cache locator, bytes, or an author-provided URL.
 */
export function resolvePluginHostedWebNativeArtifactFrameOriginV1(input: Readonly<{
  platform: PluginHostedWebNativeArtifactFramePlatformV1;
  storagePartitionId: string;
}>): string | null {
  if (!HOSTED_WEB_NATIVE_ARTIFACT_PARTITION_PATTERN.test(input.storagePartitionId)) {
    return null;
  }
  const origin = input.platform === 'android'
    ? `https://${input.storagePartitionId}${HOSTED_WEB_ANDROID_ARTIFACT_FRAME_HOST_SUFFIX}`
    : `${PLUGIN_HOSTED_WEB_NATIVE_ARTIFACT_URL_SCHEME_V1}://${input.storagePartitionId}`;
  return isExactPluginHostedWebBridgeOriginV1(origin) ? origin : null;
}

function isExactNativeArtifactBridgeOrigin(value: string, parsed: URL): boolean {
  return parsed.protocol === `${PLUGIN_HOSTED_WEB_NATIVE_ARTIFACT_URL_SCHEME_V1}:`
    && HOSTED_WEB_NATIVE_ARTIFACT_PARTITION_PATTERN.test(parsed.hostname)
    && parsed.username === ''
    && parsed.password === ''
    && parsed.port === ''
    && parsed.pathname === ''
    && parsed.search === ''
    && parsed.hash === ''
    && parsed.href === value;
}

/** The protocol owner for an exact hosted frame bridge address. */
export function isExactPluginHostedWebBridgeOriginV1(value: string): boolean {
  try {
    const parsed = new URL(value);
    return isExactBridgeOriginV1(value)
      || isExactNativeArtifactBridgeOrigin(value, parsed);
  } catch {
    return false;
  }
}

/**
 * Normalize a concrete frame URL to the bridge address the bootstrap must echo.
 * HTTP(S) retains WHATWG's origin; the native token scheme has a null WHATWG
 * origin, so Protocol derives its one explicit canonical form here.
 */
export function readPluginHostedWebBridgeFrameOriginV1(url: URL): string | null {
  if (url.origin !== 'null' && isExactPluginHostedWebBridgeOriginV1(url.origin)) {
    return url.origin;
  }
  if (
    url.protocol === `${PLUGIN_HOSTED_WEB_NATIVE_ARTIFACT_URL_SCHEME_V1}:`
    && HOSTED_WEB_NATIVE_ARTIFACT_PARTITION_PATTERN.test(url.hostname)
    && url.username === ''
    && url.password === ''
    && url.port === ''
  ) {
    return `${PLUGIN_HOSTED_WEB_NATIVE_ARTIFACT_URL_SCHEME_V1}://${url.hostname}`;
  }
  return null;
}
