import { afterEach, expect, it, vi } from 'vitest';
import { createRegistryHostV1 } from '@happier-dev/protocol/registries';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-design/manifest';

import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { publishAccountRegistrySourcesFixture } from '@/plugins/testkit/accountRegistrySources';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createCliRegistryHostV1 } from './createCliRegistryHost';
import { readIndexedBundledDeclarationManifest } from '../plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { PluginManifestV2LoadSchema } from '@happier-dev/protocol/plugins/manifest';

afterEach(() => { resetActiveAccountSettingsSnapshotForTests(); vi.restoreAllMocks(); });

it('lists the shipped Design illustration packs and reads credited SVGs through the packaged registry', async () => {
    const shipped = PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(
        new URL('../../assets/bundled-plugin-manifests/design.json', import.meta.url),
    ));
    const authoredSource = PLUGIN_MANIFEST.contributes?.registrySources?.find(entry => entry.id === 'illustrations');
    const sourceId = `${shipped.id}/illustrations`;
    const source = shipped.contributes?.registrySources?.find(entry => entry.id === 'illustrations');
    if (!source?.packageContent) throw new Error('Design does not declare its illustration packs');
    expect(source).toEqual(authoredSource);
    const path = source.packageContent.path;
    const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [shipped.id] } });
    try {
        publishAccountRegistrySourcesFixture();
        const cli = createCliRegistryHostV1({ pluginRuntime: runtime.controller });
        expect((await cli.readSources()).find(candidate => candidate.id === sourceId)).toMatchObject({
            id: sourceId, kinds: ['asset'], packageContent: { path },
        });
        const host = createRegistryHostV1({ host: 'node', ...cli.fetchContext, readSources: cli.readSources });
        const list = await host.fetchRequest({ op: 'list', sourceId, kind: 'asset' });
        if (list.op === 'error') throw new Error(`Could not list Design packs: ${JSON.stringify(list.status)}`);
        const makers = [['humaaans', 'CC0-1.0', 'Pablo Stanley'], ['open-peeps', 'CC0-1.0', 'Pablo Stanley'],
            ['open-doodles', 'CC0-1.0', 'Pablo Stanley'], ['ira-design', 'MIT', 'Creative Tim']] as const;
        expect(list).toMatchObject({ op: 'list', page: { items: makers.map(([itemId, license]) => ({ itemId, license,
            assetPackMetadata: { itemType: 'illustration' }, version: '1' })) } });
        for (const [itemId, license, author] of makers) {
            const selected = await host.fetchRequest({ op: 'read', sourceId, kind: 'asset', itemId, version: '1' });
            if (selected.op !== 'read' || selected.item.payload.kind !== 'asset') throw new Error(`Could not read ${itemId}`);
            expect(selected.item.payload).toMatchObject({ itemType: 'illustration', rights: { label: license }, credit: { text: author } });
            expect(selected.item.payload.items.length).toBeGreaterThan(1);
            for (const item of selected.item.payload.items) {
                expect(item.mediaType).toBe('image/svg+xml');
                const svg = Buffer.from(item.contentBase64, 'base64').toString('utf8');
                expect(svg).toContain('<svg');
                if (license === 'MIT') expect(svg).toContain('Copyright (c) 2013-2021 Creative Tim');
            }
        }
    } finally { await runtime.dispose(); }
});
