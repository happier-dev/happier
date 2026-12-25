import { randomUUID } from '@/platform/randomUUID';
import type {
    DesktopOverlayInvoke,
    DesktopOverlayOwnerPort,
    DesktopOverlayPort,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

const OVERLAY_LABEL = 'native_overlay';
const FOCUS_RELEASED = 'happier:desktop-native-overlay-focus-released';
const CHANNEL_PARAM = 'nativeOverlayChannel';
const OWNER_PARAM = 'nativeOverlayOwner';

async function readTauriOverlayHost() {
    const host = await import('./desktopHost');
    if (host.desktopHostKind() !== 'tauri') throw { code: 'unsupported_platform' };
    return host;
}

/** Transport for the Tauri surface host. The owner window supplies content and lifecycle. */
export const invokeDesktopNativeOverlay: DesktopOverlayInvoke = async (...[command, input]) => {
    const { invokeDesktopHost } = await readTauriOverlayHost();
    await invokeDesktopHost<void>(command, input);
};

function overlayPort(host: Awaited<ReturnType<typeof readTauriOverlayHost>>, channel: string, target: string): DesktopOverlayPort {
    const event = `happier:desktop-native-overlay:${channel}`;
    return {
        listen: receive => host.listenDesktopHostEvent(event, receive),
        send: payload => host.invokeDesktopHost('plugin:event|emit_to', {
            target: { kind: 'AnyLabel', label: target }, event, payload,
        }),
    };
}

/** A window-scoped port carries renderer content without handing it to the native window owner. */
export async function createDesktopNativeOverlayPort(route: string): Promise<DesktopOverlayOwnerPort> {
    const host = await readTauriOverlayHost();
    const owner = host.getDesktopHostWindowLabel();
    if (!owner || owner === OVERLAY_LABEL) throw { code: 'surface_unavailable' };

    // The native host reuses its overlay label. An old renderer must never edit a replacement.
    const channel = randomUUID();
    const url = new URL(route, window.location.href);
    if (url.origin !== window.location.origin) throw { code: 'invalid_route' };
    url.searchParams.set(CHANNEL_PARAM, channel);
    url.searchParams.set(OWNER_PARAM, owner);
    return {
        ...overlayPort(host, channel, OVERLAY_LABEL),
        route: `${url.pathname}${url.search}${url.hash}`,
        onFocusReleased: receive => host.listenDesktopHostEvent(FOCUS_RELEASED, receive),
    };
}

export async function connectDesktopNativeOverlayPort(): Promise<DesktopOverlayPort | null> {
    const host = await readTauriOverlayHost();
    if (host.getDesktopHostWindowLabel() !== OVERLAY_LABEL) return null;
    const search = new URL(window.location.href).searchParams;
    const channel = search.get(CHANNEL_PARAM);
    const owner = search.get(OWNER_PARAM);
    if (!channel || !owner) return null;
    return overlayPort(host, channel, owner);
}
