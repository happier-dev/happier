/** @moduleRealm browser */
import './configureZodLocale.js';
import {
    PLUGIN_UI_HOST_API_COPY_PICTURE_RANGE_V1,
    PLUGIN_UI_HOST_API_HOSTED_BASELINE_RANGE_V1,
    PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_RANGE_V1,
    PLUGIN_UI_HOST_API_NEW_SESSION_RECORD_RANGE_V1,
} from '@happier-dev/protocol/plugins/ui/hostApiVersions';
import { PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY } from '@happier-dev/protocol/plugins/ui/mountedRenderBridgeKindV1';
import { createPluginUiHostApiClientFromTransport, PluginUiHostApiClientError } from './clientTransport.js';
import {
    awaitHostedWebPluginUiHostApiClientBootstrapFromCurrentRealm,
    isHostedWebAccountDataCapabilityKnown,
    readHostedWebAccountDataTransport,
} from './hostedWebClientBootstrap.js';
import type { PluginUiHostApi, RenderContext } from './hostApi.js';
import {
    PLUGIN_UI_PRIVATE_HOSTED_WEB_ACCOUNT_DATA_TRANSPORT_KEY,
    PLUGIN_UI_PRIVATE_MOUNTED_COMPOSER_REF_KEY,
} from './privateCarrierKeys.js';

type CreatePluginUiHostApiClientOptions = Readonly<{
    signal?: AbortSignal;
    /** Ask for what a page of one file can use: its mounted head and Copy for a picture, where the host has them. */
    preferFileHead?: boolean;
    /** Pass a New Session's record association when the host can supply it. */
    preferNewSessionRecord?: boolean;
}>;

// Deliberately not exported through the public UI client entrypoint. The
// artifact wrapper is the sole consumer and copies the public RenderContext
// before author code runs, so hosted Data capability cannot become a second
// author-visible bootstrap contract.
async function requireBootstrap(options: CreatePluginUiHostApiClientOptions) {
    return awaitHostedWebPluginUiHostApiClientBootstrapFromCurrentRealm(options);
}

export const createPluginUiHostApiClient = async (
    options: CreatePluginUiHostApiClientOptions = {},
): Promise<PluginUiHostApi> => {
    const bootstrap = await requireBootstrap(options);
    return createPluginUiHostApiClientFromTransport({
        identity: bootstrap.identity,
        ...(bootstrap.authorPlugin === undefined ? {} : { authorPlugin: bootstrap.authorPlugin }),
        transport: bootstrap.transport,
        apiRange: hostedApiRange(bootstrap.apiRange, options),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
};

/**
 * Everything a hosted-web surface is mounted WITH, not just the host API.
 *
 * A React Native surface receives a `RenderContext`; a hosted-web surface used
 * to receive a bare `PluginUiHostApi`, so the two halves of the same product
 * disagreed about what a mounted surface knows. `openSurface(view, input)` could
 * not reach a hosted-web destination, an `appPage` could not read its own
 * `subPath`, and a retired surface had no signal to abort in-flight author work.
 *
 * This returns the SAME public `RenderContext` — no hosted-web-only type — built
 * from the host-issued surface binding:
 *
 * - `plugin` comes from installed source metadata; `surface.mount` is the one
 *   host-stamped destination-or-embedded mount fact;
 * - `surface` comes from the current host context; use `hostApi.watchContext` for changes;
 * - `launchInput` / `subPath` are the host's bounded launch facts, absent when
 *   the surface was opened without them;
 * - `signal` aborts when the host retires the surface or the client goes
 *   terminally offline, so an author can cancel work that no longer has a home.
 */
export const createPluginUiRenderContext = async (
    options: CreatePluginUiHostApiClientOptions = {},
): Promise<RenderContext> => {
    const bootstrap = await requireBootstrap(options);
    if (bootstrap.authorPlugin === undefined) {
        throw new PluginUiHostApiClientError('unavailable', 'A plugin RenderContext requires an installed plugin source.');
    }
    const retirement = new AbortController();
    let active = false;
    const activity = Object.freeze({
        get active(): boolean { return active; },
    });
    const hostApi = await createPluginUiHostApiClientFromTransport({
        identity: bootstrap.identity,
        authorPlugin: bootstrap.authorPlugin,
        transport: bootstrap.transport,
        apiRange: hostedApiRange(bootstrap.apiRange, options),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        onDisconnected: (reason) => { retirement.abort(reason); },
        onContextActivity: (next) => { active = next.active; },
    });
    const surface = await hostApi.context();
    const context = {
        plugin: Object.freeze({
            id: bootstrap.authorPlugin.id,
            version: bootstrap.authorPlugin.version,
        }),
        surface,
        hostApi,
        signal: retirement.signal,
        activity,
        // Absent stays absent: spreading an `undefined` key would make "opened
        // without input" indistinguishable from "opened with an explicit
        // undefined" for an author reading the key.
        ...(bootstrap.launchInput === undefined ? {} : { launchInput: bootstrap.launchInput }),
        ...(bootstrap.launch === undefined ? {} : { launch: bootstrap.launch }),
        ...(bootstrap.subPath === undefined ? {} : { subPath: bootstrap.subPath }),
    };
    const accountDataTransport = readHostedWebAccountDataTransport(bootstrap);
    if (isHostedWebAccountDataCapabilityKnown(bootstrap)) {
        Object.defineProperty(context, PLUGIN_UI_PRIVATE_HOSTED_WEB_ACCOUNT_DATA_TRANSPORT_KEY, {
            configurable: false,
            enumerable: false,
            writable: false,
            value: accountDataTransport
                ? Object.freeze({
                    kind: 'available' as const,
                    acquireTransport: async () => accountDataTransport,
                })
                : Object.freeze({ kind: 'unavailable' as const }),
        });
    }
    if (bootstrap.composerRef !== undefined) {
        Object.defineProperty(context, PLUGIN_UI_PRIVATE_MOUNTED_COMPOSER_REF_KEY, {
            configurable: false,
            enumerable: false,
            writable: false,
            value: bootstrap.composerRef,
        });
    }
    if (Object.hasOwn(bootstrap, PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY)) {
        Object.defineProperty(context, PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY, {
            value: Reflect.get(bootstrap, PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY),
        });
    }
    return Object.freeze(context);
};

function hostedApiRange(range: string | undefined, options: CreatePluginUiHostApiClientOptions): string {
    if (options.preferNewSessionRecord) return PLUGIN_UI_HOST_API_NEW_SESSION_RECORD_RANGE_V1;
    if (options.preferFileHead) return PLUGIN_UI_HOST_API_COPY_PICTURE_RANGE_V1;
    return range === undefined || range === PLUGIN_UI_HOST_API_HOSTED_BASELINE_RANGE_V1
        ? PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_RANGE_V1
        : range;
}
