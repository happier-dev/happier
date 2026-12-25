/** @vitest-environment jsdom */
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';

import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from './projection';
import { createPluginUiTranslationRuntime, usePluginLocalizedTextResolver } from './i18n';

// As in the App: React draws on its own, not only when a test lets it.
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

it('redraws a reader once for the words of many plugins that arrive one right after the other', async () => {
    const ids = Array.from({ length: 20 }, (_, index) => `acme.plugin${index}`);
    const projection: PluginUiProjectionModel = {
        ...EMPTY_PLUGIN_UI_PROJECTION,
        translationsByPluginId: Object.fromEntries(ids.map(id => [id, {
            id: `translations:${id}`, pluginId: id, contributionKind: 'translations', locales: ['en'], resourceIdsByLocale: { en: 'copy.en' },
        }])),
    };
    const finish = new Map<string, (value: Uint8Array) => void>();
    const runtime = createPluginUiTranslationRuntime({
        projection, readResourceBytes: (_projection, id) => new Promise(resolve => { finish.set(id, resolve); }),
    });
    let renders = 0;
    function Reader() {
        renders += 1;
        const localize = usePluginLocalizedTextResolver({ projection, runtime, locale: 'en' });
        return <>{ids.map(id => localize(id, { key: 'title', fallback: 'Fallback' })).join(' ')}</>;
    }
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
        root.render(<Reader />);
        await expect.poll(() => finish.size).toBe(ids.length);
        const before = renders;
        for (const id of ids) {
            finish.get(id)!(new TextEncoder().encode(JSON.stringify({ title: id })));
            await runtime.demand(id, 'en');
            await Promise.resolve();
        }
        await expect.poll(() => container.textContent).toBe(ids.join(' '));
        expect(renders - before).toBe(1);
    } finally { root.unmount(); runtime.dispose(); }
});
