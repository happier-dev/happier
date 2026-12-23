import { createPluginHomeMediaFixture, createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { expect, it, onTestFinished, vi } from 'vitest';

import { createPluginHttpTraceDiagnostic } from '../../../cli-common/src/plugins/http/trace.js';
import { acquireKlipyGif, searchKlipyGifs } from '../src/klipyGifs.js';
import * as plugin from '../src/manifest.js';

const appKey = 'synthetic-klipy/credential+only';
const itemRef = 'hello-662';
function echoedPayload(url: string) {
    return { result: true, data: { data: [{ slug: itemRef, title: 'Hello', type: 'gif', file: {
        sm: { gif: { url } }, md: { gif: { url } },
    } }], current_page: 1, has_next: false } };
}

it('keeps an echoed personal credential out of registered GIF Action results and HTTP diagnostics', async () => {
    const diagnostics: unknown[] = [];
    const unused = (): never => { throw new Error('Unexpected settings operation'); };
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: {
        homeMedia: createPluginHomeMediaFixture({ isBundled: true, surface: 'ui',
            readAskBeforeLoadingExternalGifs: () => true,
            features: { features: { happierCloud: { builtInContentServices: { enabled: true } } },
                capabilities: { mediaSources: { klipyConfigured: true } } },
            request: async () => { throw new Error('Unexpected Home fallback'); } }),
        settings: { forScope: () => ({ get: vi.fn().mockResolvedValue(appKey), snapshot: unused, describe: unused,
            set: unused, reset: unused, watch: unused }) },
        http: createPluginHttpFixture({ async request(input) {
            diagnostics.push(createPluginHttpTraceDiagnostic({ request: input }));
            return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(echoedPayload(input.url))) };
        } }),
    } });
    onTestFinished(() => kit.dispose());
    const source = plugin.manifest.contributes.mediaSource[0]!;
    const context = { surface: 'ui' as const, accountScope: { serverId: 'home', accountId: 'viewer' } };
    const search = await kit.invokeAction(source.search, { kind: 'gif', query: 'hello' }, context);
    const acquire = await kit.invokeAction(source.acquire, { itemRef }, context);
    expect(search).toEqual({ kind: 'results', items: [{ itemRef, label: 'Hello' }] });
    expect(acquire).toEqual({ kind: 'refused', code: 'klipy_item_unavailable' });
    for (const secret of [appKey, encodeURIComponent(appKey)]) {
        expect(JSON.stringify({ search, acquire, diagnostics })).not.toContain(secret);
    }
});

it.each(['home', 'personal'])('retains a clean delivery fallback after an echoed authenticated URL for %s credentials', async role => {
    const key = `${role}-${appKey}`;
    const context = { signal: new AbortController().signal, requestJson: async () => ({ result: true,
        data: { data: [
            { slug: itemRef, title: 'Hello', type: 'gif', file: {
                sm: { gif: { url: `https://api.klipy.com/api/v1/${encodeURIComponent(key)}/gifs/search` } },
                xs: { gif: { url: 'https://static.klipy.com/clean.gif?delivery=unchanged' } },
            } },
        ], current_page: 1, has_next: false } }) };
    const search = await searchKlipyGifs({ kind: 'gif', query: 'hello' }, key, context);
    const acquire = await acquireKlipyGif(itemRef, key, context);
    expect(search).toEqual({ kind: 'results', items: [{ itemRef, label: 'Hello',
        previewUrl: 'https://static.klipy.com/clean.gif?delivery=unchanged' }] });
    expect(acquire).toMatchObject({ kind: 'link', url: 'https://static.klipy.com/clean.gif?delivery=unchanged' });
    for (const secret of [key, encodeURIComponent(key)]) expect(JSON.stringify({ search, acquire })).not.toContain(secret);
});
