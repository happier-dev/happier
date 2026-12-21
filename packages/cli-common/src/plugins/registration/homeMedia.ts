import type { FeaturesResponse } from '@happier-dev/protocol';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import {
    KLIPY_HOME_MEDIA_REQUESTS_V1,
    PluginMediaSourceAcquireResultV1Schema,
    PluginMediaSourceSearchResultV1Schema,
    type PluginMediaSourceAcquireInputV1,
    type PluginMediaSourceAcquireResultV1,
    type PluginMediaSourceSearchInputV1,
    type PluginMediaSourceSearchResultV1,
} from '@happier-dev/protocol/plugins/contributions/media-source';

export type HomeMediaFeatures = Pick<FeaturesResponse, 'features' | 'capabilities'>;

/** Admission and discovery consume the same Home decision; capabilities only describe credentials. */
export function resolveHomeMediaAvailability(features: HomeMediaFeatures | null | undefined) {
    return {
        enabled: !!features && readServerEnabledBit(features, 'happierCloud.builtInContentServices') === true,
        klipyConfigured: features?.capabilities.mediaSources?.klipyConfigured === true,
    };
}

export type HomeMediaRequest = Readonly<{ path: string; method: 'POST'; body: unknown }>;

/** One admitted requester supplies both Home facts and transport; the Home credential never leaves Home. */
export function createHomeMediaService(input: Readonly<{
    isBundled: boolean;
    /** Host-stamped execution surface, never diagnostic caller provenance. */
    surface: string;
    /** Existing admitted requester preference; UI keeps its mount-local consent. */
    readAskBeforeLoadingExternalGifs?(): boolean | undefined | Promise<boolean | undefined>;
    readFeatures(): HomeMediaFeatures | null | undefined | Promise<HomeMediaFeatures | null | undefined>;
    request(request: HomeMediaRequest): Promise<unknown>;
    fail(code: string): never;
}>) {
    async function klipy<T extends PluginMediaSourceSearchResultV1 | PluginMediaSourceAcquireResultV1>(
        { path, method }: Pick<HomeMediaRequest, 'path' | 'method'>, body: unknown, personal: () => Promise<T>,
        schema: { safeParse(raw: unknown): { success: true; data: T } | { success: false } },
    ): Promise<T | { kind: 'refused'; code: string }> {
        if (input.surface !== 'ui') {
            const askBeforeLoadingExternalGifs = await input.readAskBeforeLoadingExternalGifs?.();
            if (askBeforeLoadingExternalGifs === undefined) input.fail('requester_account_material_unavailable');
            if (askBeforeLoadingExternalGifs) return { kind: 'refused', code: 'consent_required' };
        }
        const availability = resolveHomeMediaAvailability(await input.readFeatures());
        if (input.isBundled && !availability.enabled) return { kind: 'refused', code: 'plugin_media_source_disabled' };
        const result = await personal();
        if (result.kind !== 'refused' || result.code !== 'klipy_not_configured'
            || !input.isBundled || !availability.klipyConfigured) return result;
        const raw = await input.request({ path, method, body });
        const home = schema.safeParse(raw);
        if (home.success) return home.data;
        if (raw && typeof raw === 'object' && 'error' in raw && typeof raw.error === 'string') input.fail(raw.error);
        return { kind: 'refused', code: 'klipy_unavailable' };
    }
    return {
        searchKlipy: (body: PluginMediaSourceSearchInputV1, personal: () => Promise<PluginMediaSourceSearchResultV1>) =>
            klipy(KLIPY_HOME_MEDIA_REQUESTS_V1.search, body, personal, PluginMediaSourceSearchResultV1Schema),
        acquireKlipy: (body: PluginMediaSourceAcquireInputV1, personal: () => Promise<PluginMediaSourceAcquireResultV1>) =>
            klipy(KLIPY_HOME_MEDIA_REQUESTS_V1.acquire, body, personal, PluginMediaSourceAcquireResultV1Schema),
    };
}
