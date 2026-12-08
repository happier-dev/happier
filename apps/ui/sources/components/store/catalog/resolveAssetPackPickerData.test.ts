import { describe, expect, it } from 'vitest';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { RegistryAssetPackPayloadV1Schema } from '@happier-dev/protocol/registries';

import {
    readInstalledAssetPacksFromArtifacts,
    resolveAssetPackPickerData,
} from './resolveAssetPackPickerData';

describe('installed asset packs in the expression picker', () => {
    it('uses the Store payload and emits only exact references for current pack members', () => {
        const pack = RegistryAssetPackPayloadV1Schema.parse({ kind: 'asset', itemType: 'sticker', version: '2', items: [
            { id: 'rocket', label: 'Launch', mediaType: 'image/png', contentBase64: 'Z2lm' },
        ] });
        const installed = [{ packId: 'space', pack }];
        const rocket = { kind: 'pack_asset', packId: 'space', assetId: 'rocket', version: '2', label: 'Launch' } as const;
        expect(resolveAssetPackPickerData(installed, 'emoji', [rocket])).toEqual({ items: [], recent: [] });
        expect(resolveAssetPackPickerData(installed, 'sticker', [
            { ...rocket, packId: 'uninstalled' }, { ...rocket, version: '1' }, { ...rocket, assetId: 'removed' },
            { ...rocket, label: 'Old name' }, rocket,
        ])).toEqual({ items: [rocket], recent: [rocket] });
    });

    it('projects admitted asset_pack.v1 artifacts once and ignores unloaded or non-asset artifacts', () => {
        const pack = RegistryAssetPackPayloadV1Schema.parse({
            kind: 'asset',
            itemType: 'emoji',
            version: '1',
            items: [{ id: 'ship', label: 'shipit', mediaType: 'image/png', contentBase64: 'Z2lm' }],
        });
        const packs = readInstalledAssetPacksFromArtifacts({
            'pack-1': {
                id: 'pack-1',
                title: 'Crew Emoji',
                rawHeader: { kind: ASSET_PACK_ARTIFACT_KIND_V1, title: 'Crew Emoji' },
                body: JSON.stringify(pack),
            },
            'pack-unloaded': {
                id: 'pack-unloaded',
                title: 'Unloaded Pack',
                rawHeader: { kind: ASSET_PACK_ARTIFACT_KIND_V1, title: 'Unloaded Pack' },
                body: undefined,
            },
            'note-1': {
                id: 'note-1',
                title: 'Regular Note',
                rawHeader: { kind: 'document.v1', title: 'Regular Note' },
                body: JSON.stringify(pack),
            },
        });
        expect(packs).toEqual([{ packId: 'pack-1', title: 'Crew Emoji', pack }]);
    });
});
