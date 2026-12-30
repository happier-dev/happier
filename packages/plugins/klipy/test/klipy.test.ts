import { PluginError } from '@happier-dev/plugin-sdk';
import { createPluginHomeMediaFixture, createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { expect, it, onTestFinished, vi } from 'vitest';

import * as plugin from '../src/manifest.js';

const preview = 'https://static.klipy.com/preview.gif?delivery=unchanged';
const media = 'https://static.klipy.com/media.gif?delivery=unchanged';
const result = {
    result: true,
    data: {
        data: [{ slug: 'hello-hi-662', title: 'Hello', type: 'gif', file: {
            sm: { gif: { url: preview } }, md: { gif: { url: media } },
        } }],
        current_page: 2,
        has_next: true,
    },
};

async function setup(appKey: string | null | PluginError, enabled: boolean | undefined = true, homeConfigured = false) {
    const request = vi.fn<Parameters<typeof createPluginHttpFixture>[0]['request']>()
        .mockResolvedValue(vendorResponse(result));
    vi.stubGlobal('fetch', async () => { throw new Error('Bypassed the client HTTP service'); });
    const unused = (): never => { throw new Error('Unexpected settings operation'); };
    const homeRequest = vi.fn<(request: unknown) => Promise<unknown>>().mockResolvedValue({ kind: 'results', items: [] });
    const homeMedia = createPluginHomeMediaFixture({
        surface: 'ui', readAskBeforeLoadingExternalGifs: () => true,
        isBundled: true,
        features: { features: { happierCloud: { builtInContentServices: { enabled } } },
            capabilities: { mediaSources: { klipyConfigured: homeConfigured } } },
        request: homeRequest,
    });
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: {
        homeMedia,
        http: createPluginHttpFixture({ request }),
        secrets: {
            async get() {
                if (appKey instanceof PluginError) throw appKey;
                if (appKey === null) throw new PluginError({ code: 'plugin_secret_missing' });
                return appKey;
            },
            status: unused, set: unused, delete: unused, saveShared: unused, readSavedSecret: unused,
        },
    } });
    onTestFinished(async () => {
        vi.unstubAllGlobals();
        await kit.dispose();
    });
    const source = plugin.manifest.contributes.mediaSource.find(candidate => candidate.kinds.includes('gif'));
    if (!source) throw new Error('Expected the bundled GIF source');
    const invoke = (localId: string, input: { kind: 'gif'; query: string; cursor?: string; filters?: { rating: string } } | { itemRef: string }) =>
        kit.invokeAction(localId, input, { surface: 'ui', accountScope: { serverId: 'home', accountId: 'viewer' } });
    return { request, homeRequest, invoke, source };
}

function vendorResponse(body: unknown) {
    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)) };
}

it('prefers the personal key over the configured Home using vendor slugs and transient direct links', async () => {
    const { request, homeRequest, invoke, source } = await setup('example-app-key', true, true);
    expect(await invoke(source.search, { kind: 'gif', query: 'hello world', cursor: '2', filters: { rating: 'off' } })).toEqual({
        kind: 'results', items: [{ itemRef: 'hello-hi-662', label: 'Hello', previewUrl: preview }], nextCursor: '3',
    });
    expect(await invoke(source.acquire, { itemRef: 'hello-hi-662' })).toEqual({
        kind: 'link', url: media, rights: { label: 'KLIPY API Terms', termsUrl: 'https://klipy.com/support/api-terms' }, credit: { text: 'KLIPY' },
    });
    const calls = request.mock.calls.map(([input]) => new URL(input.url));
    expect(calls.map(url => [url.origin, url.pathname, Object.fromEntries(url.searchParams)])).toEqual([
        ['https://api.klipy.com', '/api/v1/example-app-key/gifs/search', { q: 'hello world', page: '2', content_filter: 'high' }],
        ['https://api.klipy.com', '/api/v1/example-app-key/gifs/items', { slugs: 'hello-hi-662' }],
    ]);
    expect(homeRequest).not.toHaveBeenCalled();
});

it('returns unavailable without outbound requests if the operator clears the app key', async () => {
    const { request, invoke, source } = await setup(null);
    expect(await invoke(source.search, { kind: 'gif', query: 'hello' })).toEqual({ kind: 'refused', code: 'klipy_not_configured' });
    expect(await invoke(source.acquire, { itemRef: 'hello-hi-662' })).toEqual({ kind: 'refused', code: 'klipy_not_configured' });
    expect(request).not.toHaveBeenCalled();
});

it('does not contact the vendor when Home disables built-in media, even with a personal key', async () => {
    const { request, invoke, source, homeRequest } = await setup('example-app-key', false, true);
    expect(await invoke(source.search, { kind: 'gif', query: 'hello' })).toEqual({ kind: 'refused', code: 'plugin_media_source_disabled' });
    expect(request).not.toHaveBeenCalled();
    expect(homeRequest).not.toHaveBeenCalled();
});

it('falls back to the admitted Home only when the personal key is absent', async () => {
    const { request, homeRequest, invoke, source } = await setup(null, true, true);
    expect(await invoke(source.search, { kind: 'gif', query: 'hello' })).toEqual({ kind: 'results', items: [] });
    homeRequest.mockResolvedValueOnce({ kind: 'link', url: media, rights: { label: 'KLIPY API Terms' }, credit: null });
    expect(await invoke(source.acquire, { itemRef: 'hello-hi-662' })).toEqual({ kind: 'link', url: media, rights: { label: 'KLIPY API Terms' }, credit: null });
    expect(request).not.toHaveBeenCalled();
    expect(homeRequest).toHaveBeenCalledWith({ path: '/v1/media-sources/klipy/acquire', method: 'POST', body: { itemRef: 'hello-hi-662' } });
    expect(homeRequest).toHaveBeenCalledWith({ path: '/v1/media-sources/klipy/search', method: 'POST', body: { kind: 'gif', query: 'hello' } });
});

it('preserves a typed Home refusal instead of replacing it with provider unavailability', async () => {
    const { request, homeRequest, invoke, source } = await setup(null, true, true);
    homeRequest.mockResolvedValueOnce({ error: 'credential_scope_denied' });
    await expect(invoke(source.search, { kind: 'gif', query: 'hello' }))
        .rejects.toMatchObject({ code: 'credential_scope_denied' });
    expect(request).not.toHaveBeenCalled();
});

it('treats a removed GIF as unavailable and never opens a stale media URL', async () => {
    const { request, invoke, source } = await setup('example-app-key');
    request.mockResolvedValueOnce(vendorResponse({ result: true, data: { data: [] } }));
    expect(await invoke(source.acquire, { itemRef: 'hello-hi-662' })).toEqual({ kind: 'refused', code: 'klipy_item_unavailable' });
    expect(request).toHaveBeenCalledTimes(1);
});

it('preserves a personal secret read failure without using the configured Home', async () => {
    const { request, homeRequest, invoke, source } = await setup(new PluginError({ code: 'plugin_secret_unavailable' }), true, true);
    await expect(invoke(source.search, { kind: 'gif', query: 'hello' }))
        .rejects.toMatchObject({ code: 'plugin_secret_unavailable' });
    await expect(invoke(source.acquire, { itemRef: 'hello-hi-662' }))
        .rejects.toMatchObject({ code: 'plugin_secret_unavailable' });
    expect(request).not.toHaveBeenCalled();
    expect(homeRequest).not.toHaveBeenCalled();
});
