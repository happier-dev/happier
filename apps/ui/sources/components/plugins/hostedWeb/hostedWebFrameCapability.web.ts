import { Platform } from 'react-native';

import {
    DaemonHostedWebFrameCapabilityV1Schema,
    type DaemonHostedWebFrameCapabilityV1,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import { invokeDesktopHost, isDesktopHost } from '@/utils/platform/desktopHost';

export const DESKTOP_HOSTED_ARTIFACT_WAYLAND_UNAVAILABLE = 'desktop_hosted_artifact_wayland_gtk_container_unimplemented';

type HostedWebFrameAvailability = Readonly<
    | { kind: 'available'; capability: DaemonHostedWebFrameCapabilityV1 }
    | { kind: 'unavailable'; code: string }
>;

function exactCapability(value: unknown): HostedWebFrameAvailability | null {
    const parsed = DaemonHostedWebFrameCapabilityV1Schema.safeParse(value);
    return parsed.success ? Object.freeze({ kind: 'available', capability: Object.freeze({ ...parsed.data }) }) : null;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactlyKeys(value: Readonly<Record<string, unknown>>, expected: readonly string[]): boolean {
    const actual = Object.keys(value);
    return actual.length === expected.length && expected.every((key) => Object.hasOwn(value, key));
}

function readNativeHostedArtifactFrameAvailability(value: unknown): HostedWebFrameAvailability | null {
    if (!isRecord(value)) return null;
    if (value.kind === 'unavailable' && hasExactlyKeys(value, ['kind', 'code'])
        && typeof value.code === 'string' && value.code) {
        return Object.freeze({ kind: 'unavailable', code: value.code });
    }
    return value.kind === 'available' && hasExactlyKeys(value, ['kind', 'capability'])
        ? exactCapability(value.capability) : null;
}

/**
 * Reports the physical hosted-frame adapter selected by the running web
 * shell. This publishes a host fact only; Artifact admission,
 * source selection, and renderer fallback remain daemon/registry-owned.
 */
let hostAvailability: Promise<HostedWebFrameAvailability | null> | undefined;

export async function resolveHostedWebFrameCapability(): Promise<DaemonHostedWebFrameCapabilityV1 | null> {
    const availability = await resolveHostedWebFrameAvailability();
    return availability?.kind === 'available' ? availability.capability : null;
}

export function resolveHostedWebFrameAvailability(): Promise<HostedWebFrameAvailability | null> {
    if (Platform.OS !== 'web') return Promise.resolve(null);
    if (hostAvailability) return hostAvailability;
    // A pre-DOM read has no physical host to probe yet. Once mounted, the
    // adapter is a fact of this shell, independent of Machine, plugin or Account.
    if (!isDesktopHost() && !globalThis.document?.body) return Promise.resolve(null);
    return hostAvailability = detectHostedWebFrameAvailability().then(availability => {
        // Share the active probe and retain a proven adapter. A failed probe
        // is not a permanent host fact: the next real demand can try again.
        if (availability?.kind !== 'available') hostAvailability = undefined;
        return availability;
    });
}

async function detectHostedWebFrameAvailability(): Promise<HostedWebFrameAvailability | null> {
    // A native child paints above the whole shell, including Share and floating
    // Side Chat. Prefer a composited frame for generated web documents even
    // inside Tauri. Probe once, before projection and adoption, never when a
    // panel opens: swapping a running editor would discard its local state.
    if (!isDesktopHost()) return probeSandboxedFrame();
    try {
        const native = readNativeHostedArtifactFrameAvailability(await invokeDesktopHost<unknown>(
            'desktop_hosted_artifact_get_frame_capability',
        ));
        // Retain the packaged shell's platform refusals (notably Wayland).
        if (native?.kind !== 'available' || native.capability.adapter !== 'wry') return native;
        return probeSandboxedFrame() ?? native;
    } catch {
        return null;
    }
}

function probeSandboxedFrame(): HostedWebFrameAvailability | null {
    const document = globalThis.document;
    const body = document?.body;
    if (!document || !body || typeof document.createElement !== 'function') return null;

    let frame: HTMLIFrameElement | null = null;
    let attached = false;
    try {
        const candidate = document.createElement('iframe');
        if (
            candidate.nodeName.toLowerCase() !== 'iframe'
            || typeof candidate.setAttribute !== 'function'
            || !('contentWindow' in candidate)
        ) {
            return null;
        }
        candidate.setAttribute('sandbox', '');
        body.appendChild(candidate);
        frame = candidate;
        attached = true;
        if (!candidate.contentWindow) return null;

        return exactCapability({ platform: 'web', adapter: 'domIframe' });
    } catch {
        return null;
    } finally {
        if (attached && frame) {
            try {
                body.removeChild(frame);
            } catch {
                // This is only a best-effort cleanup for the short-lived probe.
            }
        }
    }
}
