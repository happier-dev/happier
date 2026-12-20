import { expect, it } from 'vitest';
import {
    ArtifactActionInputSchemasV1,
    decodeRegistryAssetPackBodyV1,
} from '@happier-dev/plugin-sdk/resources';
import { decodeBase64 } from '@happier-dev/plugin-sdk/protocol';

import { createDesignAssetPackArtifactInput } from './designAssetPack.js';
import { serializeDesignMarkup } from './designCode.js';
import { createDesignMediaLayers } from './designMediaImport.js';

it('DESIGN-DV2-143: saves imported bytes as the installed Asset pack Artifact with supplied attribution', () => {
    const bytes = new TextEncoder().encode('<svg viewBox="0 0 1 1"><path d="M0 0h1v1z"/></svg>');

    const create = createDesignAssetPackArtifactInput({
        name: 'Launch illustrations',
        itemType: 'illustration',
        licence: { label: 'CC BY 4.0', termsUrl: 'https://creativecommons.org/licenses/by/4.0/' },
        author: { text: 'Example Artist', url: 'https://example.com/artist' },
        items: [{ label: 'Launch mark', mime: 'image/svg+xml', bytes }],
    });

    const parsedCreate = ArtifactActionInputSchemasV1['artifact.create'].parse(create);
    expect(parsedCreate).toMatchObject({
        header: { kind: 'asset_pack.v1', title: 'Launch illustrations' },
    });
    if (!('body' in parsedCreate)) throw new Error('Expected inline asset pack body');
    const pack = decodeRegistryAssetPackBodyV1(new TextEncoder().encode(parsedCreate.body));
    expect(pack).toEqual({
        kind: 'asset',
        version: '1',
        itemType: 'illustration',
        rights: { label: 'CC BY 4.0', termsUrl: 'https://creativecommons.org/licenses/by/4.0/' },
        credit: { text: 'Example Artist', url: 'https://example.com/artist' },
        items: [{ id: 'item-1', label: 'Launch mark', mediaType: 'image/svg+xml', contentBase64: 'PHN2ZyB2aWV3Qm94PSIwIDAgMSAxIj48cGF0aCBkPSJNMCAwaDF2MXoiLz48L3N2Zz4=' }],
    });
    expect(decodeBase64(pack!.items[0]!.contentBase64)).toEqual(bytes);
});

it('DESIGN-DV2-143: does not manufacture pack attribution', () => {
    const create = createDesignAssetPackArtifactInput({
        name: 'Untitled icons',
        itemType: 'icon',
        items: [{ label: 'Mark', mime: 'image/png', bytes: Uint8Array.of(137, 80, 78, 71) }],
    });

    if (!('body' in create)) throw new Error('Expected inline asset pack body');
    expect(decodeRegistryAssetPackBodyV1(new TextEncoder().encode(create.body))).toEqual({
        kind: 'asset',
        version: '1',
        itemType: 'icon',
        items: [{ id: 'item-1', label: 'Mark', mediaType: 'image/png', contentBase64: 'iVBORw==' }],
    });
});

it('DESIGN-DV2-143: saves editable SVG layers as an image member', () => {
    const prepared = createDesignMediaLayers({
        label: 'Editable mark',
        mime: 'image/svg+xml',
        svgMode: 'editable',
        bytes: new TextEncoder().encode('<svg viewBox="0 0 8 8"><rect width="8" height="8"/></svg>'),
    });
    expect(prepared.asset).toBeUndefined();
    const serialized = new TextEncoder().encode(serializeDesignMarkup(prepared.layerTree, { syntax: 'xml' }));
    const create = createDesignAssetPackArtifactInput({
        name: 'Editable illustrations',
        itemType: 'illustration',
        items: [{ label: 'Editable mark', mime: 'image/svg+xml', bytes: serialized }],
    });

    if (!('body' in create)) throw new Error('Expected inline asset pack body');
    const pack = decodeRegistryAssetPackBodyV1(new TextEncoder().encode(create.body));
    expect(pack?.items[0]?.mediaType).toBe('image/svg+xml');
    expect(decodeBase64(pack!.items[0]!.contentBase64)).toEqual(serialized);
});
