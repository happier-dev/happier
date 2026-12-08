import { ComposerRefV1Schema, type ComposerRefV1 } from '@happier-dev/protocol/plugins/ui/composerRef';
import { PluginHostedWebBridgeBootstrapPayloadV1Schema } from '@happier-dev/protocol/plugins/ui/hostedWebBridge';
import { PluginUiHostApiWireIdentityV1Schema, type PluginUiHostApiWireIdentityV1 } from '@happier-dev/protocol/plugins/ui/hostApiWire';
import { PluginUiLaunchInputV1Schema, PluginUiSubPathV1Schema } from '@happier-dev/protocol/plugins/ui/semanticCommands';

import type { JsonValue } from '../identity.js';
import type { PluginUiHostApiClientTransport } from './clientTransport.js';
import type { RenderContext } from './hostApi.js';

import { PLUGIN_UI_HOST_API_CLIENT_BOOTSTRAP_KEY } from './clientBootstrapKey.js';
export { PLUGIN_UI_HOST_API_CLIENT_BOOTSTRAP_KEY };

export interface PluginUiHostApiClientBootstrap {
    readonly identity: PluginUiHostApiWireIdentityV1;
    /** Installed source metadata, separate from the frame's opaque address. */
    readonly authorPlugin?: Readonly<{ id: string; version: string }>;
    readonly transport: PluginUiHostApiClientTransport;
    readonly apiRange?: string;
    /**
     * The launch facts the host bound to THIS mount (EU-8), parsed through the
     * same Protocol bounds the React Native mount's `RenderContext` uses. Both
     * are absent — not `undefined`-valued — when the surface was opened without
     * them, so an author reading the key still learns the difference.
     */
    readonly launchInput?: JsonValue;
    readonly launch?: RenderContext['launch'];
    readonly subPath?: string;
    /** Exact host-stamped Composer mount identity, never an author launch fact. */
    readonly composerRef?: ComposerRefV1;
}

export function readPluginUiHostApiClientBootstrap(): PluginUiHostApiClientBootstrap | undefined {
    const value: unknown = Reflect.get(globalThis, PLUGIN_UI_HOST_API_CLIENT_BOOTSTRAP_KEY);
    if (typeof value !== 'object' || value === null) return undefined;
    const identity = PluginUiHostApiWireIdentityV1Schema.safeParse(Reflect.get(value, 'identity'));
    const authorPlugin = PluginHostedWebBridgeBootstrapPayloadV1Schema.shape.authorPlugin.safeParse(
        Reflect.get(value, 'authorPlugin'),
    );
    const transportValue: unknown = Reflect.get(value, 'transport');
    if (!identity.success || !authorPlugin.success || typeof transportValue !== 'object' || transportValue === null) return undefined;
    const send: unknown = Reflect.get(transportValue, 'send');
    const subscribe: unknown = Reflect.get(transportValue, 'subscribe');
    const apiRange: unknown = Reflect.get(value, 'apiRange');
    if (typeof send !== 'function' || typeof subscribe !== 'function' || (apiRange !== undefined && typeof apiRange !== 'string')) return undefined;
    // Invalid explicit-open provenance must not become a restored mount.
    const launch = PluginHostedWebBridgeBootstrapPayloadV1Schema.shape.launch.safeParse(Reflect.get(value, 'launch'));
    if (!launch.success) return undefined;
    // Bounded at the Protocol owner, exactly as the mounted host parses them.
    // An out-of-bounds or illegal value is DROPPED rather than passed through:
    // the surface still mounts, and the author sees "no launch fact" instead of
    // one the host would never have produced.
    const rawLaunchInput: unknown = Reflect.get(value, 'launchInput');
    const launchInput = rawLaunchInput === undefined
        ? undefined
        : PluginUiLaunchInputV1Schema.safeParse(rawLaunchInput);
    const rawSubPath: unknown = Reflect.get(value, 'subPath');
    const subPath = rawSubPath === undefined
        ? undefined
        : PluginUiSubPathV1Schema.safeParse(rawSubPath);
    const rawComposerRef: unknown = Reflect.get(value, 'composerRef');
    const composerRef = rawComposerRef === undefined
        ? undefined
        : ComposerRefV1Schema.safeParse(rawComposerRef);
    return {
        identity: identity.data,
        ...(authorPlugin.data === undefined ? {} : { authorPlugin: authorPlugin.data }),
        ...(launchInput?.success ? { launchInput: launchInput.data as JsonValue } : {}),
        ...(launch.data === undefined ? {} : { launch: launch.data }),
        ...(subPath?.success ? { subPath: subPath.data } : {}),
        ...(composerRef?.success ? { composerRef: composerRef.data } : {}),
        transport: {
            send: async (message) => { await Reflect.apply(send, transportValue, [message]); },
            subscribe: (listener) => {
                const subscription: unknown = Reflect.apply(subscribe, transportValue, [listener]);
                if (typeof subscription !== 'object' || subscription === null) throw new TypeError('Invalid plugin UI host bootstrap subscription.');
                const dispose: unknown = Reflect.get(subscription, 'dispose');
                if (typeof dispose !== 'function') throw new TypeError('Invalid plugin UI host bootstrap subscription.');
                return { dispose: () => Reflect.apply(dispose, subscription, []) };
            },
        },
        ...(apiRange === undefined ? {} : { apiRange }),
    };
}
