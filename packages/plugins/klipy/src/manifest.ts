import {
    definePlugin,
    isPluginError,
    PluginError,
    PluginMediaSourceAcquireInputV1Schema,
    PluginMediaSourceAcquireResultV1Schema,
    PluginMediaSourceSearchInputV1Schema,
    PluginMediaSourceSearchResultV1Schema,
    type DefinedPluginManifest,
    type PluginAccountApi,
    type PluginApi,
    type PluginCleanup,
} from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';

import { KLIPY_ACTION_IDS } from './klipyActionIds.js';
import { acquireKlipyGif, searchKlipyGifs, type KlipyGifRequestContext } from './klipyGifs.js';

const APP_KEY_SETTING = 'app-key';
// The picker and posted GIF reader own consent on the invoking Account.
const accountExecution = {
    target: 'account',
    invokingUi: true,
    account: { artifactId: 'account-runtime', exportName: 'activateAccount' },
} as const;

async function readAppKey(context: PluginAccountActionContext): Promise<string | null> {
    try {
        const key = (await context.services.secrets.get(APP_KEY_SETTING, { signal: context.signal })).trim();
        if (!key) throw new PluginError({ code: 'plugin_secret_unavailable' });
        return key;
    } catch (error) {
        if (isPluginError(error) && error.code === 'plugin_secret_missing') return null;
        throw error;
    }
}

function gifRequestContext(context: PluginAccountActionContext): KlipyGifRequestContext {
    return {
        signal: context.signal,
        async requestJson(url, signal) {
            const response = await context.services.http.request({ url, method: 'GET', redirect: 'error' }, { signal });
            if (response.status < 200 || response.status >= 300) return null;
            return JSON.parse(new TextDecoder().decode(response.body));
        },
    };
}

const plugin = definePlugin({
    id: 'happier.klipy',
    version: '0.0.0',
    displayName: 'KLIPY',
    description: { key: 'bundledPlugins.klipy.description', fallback: 'Find and share linked GIFs from KLIPY.' },
    entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
    mediaSource: {
        klipy: { kinds: ['gif'], search: KLIPY_ACTION_IDS.search, acquire: KLIPY_ACTION_IDS.acquire },
    },
    settings: {
        service: {
            version: 1,
            title: 'KLIPY',
            target: { kind: 'plugin' },
            scope: 'account',
            fields: [{
                id: APP_KEY_SETTING,
                title: { key: 'bundledPlugins.klipy.text.applicationKey', fallback: 'Application key' },
                description: { key: 'bundledPlugins.klipy.text.setAKlipyApplicationKeyConfiguredFor', fallback: 'Set a KLIPY application key configured for family-safe GIFs. Clear it to use the Home’s key when one is configured.' },
                schema: { type: 'string' },
                secret: true,
            }],
        },
    },
    actions: {
        [KLIPY_ACTION_IDS.search]: {
            title: { key: 'bundledPlugins.klipy.text.searchKlipy', fallback: 'Search KLIPY' },
            scopes: ['global'],
            surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'],
            placementBindings: [],
            dangerLevel: 'safe',
            execution: accountExecution,
            inputSchema: PluginMediaSourceSearchInputV1Schema,
            resultSchema: PluginMediaSourceSearchResultV1Schema,
            async run(input, context) {
                if (!context.services.homeMedia) return { kind: 'refused', code: 'plugin_media_source_disabled' };
                return context.services.homeMedia.searchKlipy(input, async () => {
                    const appKey = await readAppKey(context);
                    return appKey !== null ? searchKlipyGifs(input, appKey, gifRequestContext(context)) : { kind: 'refused', code: 'klipy_not_configured' };
                });
            },
        },
        [KLIPY_ACTION_IDS.acquire]: {
            title: { key: 'bundledPlugins.klipy.text.loadKlipyGif', fallback: 'Load KLIPY GIF' },
            scopes: ['global'],
            surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'],
            placementBindings: [],
            dangerLevel: 'safe',
            execution: accountExecution,
            inputSchema: PluginMediaSourceAcquireInputV1Schema,
            resultSchema: PluginMediaSourceAcquireResultV1Schema,
            async run(input, context) {
                if (!context.services.homeMedia) return { kind: 'refused', code: 'plugin_media_source_disabled' };
                return context.services.homeMedia.acquireKlipy(input, async () => {
                    const appKey = await readAppKey(context);
                    return appKey !== null ? acquireKlipyGif(input.itemRef, appKey, gifRequestContext(context)) : { kind: 'refused', code: 'klipy_not_configured' };
                });
            },
        },
    },
});

export const PLUGIN_MANIFEST: DefinedPluginManifest = plugin.manifest;
export const manifest: DefinedPluginManifest = PLUGIN_MANIFEST;
export const activate: (api: PluginApi) => void | PluginCleanup | Promise<void | PluginCleanup> = plugin.activate;
export const activateAccount = (api: PluginAccountApi): void | PluginCleanup | Promise<void | PluginCleanup> =>
    plugin.activateAccount(api, accountExecution.account);
