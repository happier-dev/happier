import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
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

async function setup(appKey: string | null) {
    const request = vi.fn<Parameters<typeof createPluginHttpFixture>[0]['request']>()
        .mockResolvedValue(vendorResponse(result));
    vi.stubGlobal('fetch', async () => { throw new Error('Bypassed the client HTTP service'); });
    const unused = (): never => { throw new Error('Unexpected settings operation'); };
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: {
        http: createPluginHttpFixture({ request }),
        settings: { forScope: () => ({ get: vi.fn().mockResolvedValue(appKey),
            snapshot: unused, describe: unused, set: unused, reset: unused, watch: unused }) },
    } });
    onTestFinished(async () => {
        vi.unstubAllGlobals();
        await kit.dispose();
    });
    const source = plugin.manifest.contributes.mediaSource.find(candidate => candidate.kinds.includes('gif'));
    if (!source) throw new Error('Expected the bundled GIF source');
    const invoke = (localId: string, input: { kind: 'gif'; query: string; cursor?: string; filters?: { rating: string } } | { itemRef: string }) =>
        kit.invokeAction(localId, input, { surface: 'ui', accountScope: { serverId: 'home', accountId: 'viewer' } });
    return { request, invoke, source };
}

function vendorResponse(body: unknown) {
    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)) };
}

it('searches and resolves a KLIPY GIF in the viewing client using vendor slugs and transient direct links', async () => {
    const { request, invoke, source } = await setup('example-app-key');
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
});

it('returns unavailable without outbound requests if the operator clears the app key', async () => {
    const { request, invoke, source } = await setup('');
    expect(await invoke(source.search, { kind: 'gif', query: 'hello' })).toEqual({ kind: 'refused', code: 'klipy_not_configured' });
    expect(await invoke(source.acquire, { itemRef: 'hello-hi-662' })).toEqual({ kind: 'refused', code: 'klipy_not_configured' });
    expect(request).not.toHaveBeenCalled();
});

it('keeps vendor requests behind the mounted media source when the Home switch is off', () => {
    const source = plugin.manifest.contributes.mediaSource.find(candidate => candidate.kinds.includes('gif'));
    if (!source) throw new Error('Expected the bundled GIF source');
    const actions = plugin.manifest.contributes.actions ?? [];
    expect(actions.find(action => action.id === source.search)?.placementBindings).toEqual([]);
    expect(actions.find(action => action.id === source.acquire)?.placementBindings).toEqual([]);
});

it('treats a removed GIF as unavailable and never opens a stale media URL', async () => {
    const { request, invoke, source } = await setup('example-app-key');
    request.mockResolvedValueOnce(vendorResponse({ result: true, data: { data: [] } }));
    expect(await invoke(source.acquire, { itemRef: 'hello-hi-662' })).toEqual({ kind: 'refused', code: 'klipy_item_unavailable' });
    expect(request).toHaveBeenCalledTimes(1);
});
