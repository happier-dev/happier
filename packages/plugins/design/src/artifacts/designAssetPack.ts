import {
    ASSET_PACK_ARTIFACT_KIND_V1,
    ArtifactActionInputSchemasV1,
    RegistryAssetItemTypeV1Schema,
    RegistryAssetMediaTypeV1Schema,
    RegistryAssetPackPayloadV1Schema,
} from '@happier-dev/plugin-sdk/resources';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { z } from 'zod/v4';

const text = z.string().trim().min(1);
const assetPackFields = RegistryAssetPackPayloadV1Schema.shape;

/** One image member supplied by the import picker, before Asset Pack serialization. */
export const DesignAssetPackSaveItemV1Schema = z.strictObject({
    label: text,
    mime: RegistryAssetMediaTypeV1Schema,
    bytes: z.custom<Uint8Array>(value => value instanceof Uint8Array && value.byteLength > 0),
});
export type DesignAssetPackSaveItemV1 = z.infer<typeof DesignAssetPackSaveItemV1Schema>;

/** A newly saved Asset Pack's explicit title, contents, and optional pack-wide attribution. */
export const DesignAssetPackSaveInputV1Schema = z.strictObject({
    name: text,
    itemType: RegistryAssetItemTypeV1Schema,
    items: z.array(DesignAssetPackSaveItemV1Schema).min(1),
    licence: assetPackFields.rights,
    author: assetPackFields.credit,
});
export type DesignAssetPackSaveInputV1 = z.infer<typeof DesignAssetPackSaveInputV1Schema>;

/**
 * Builds the existing generic Artifact create input for an installed Asset Pack.
 *
 * Item identifiers are local to this new pack version. The input stays as bytes so
 * SVG is serialized as an image member without parsing or executing its markup.
 */
export function createDesignAssetPackArtifactInput(input: DesignAssetPackSaveInputV1) {
    const saved = DesignAssetPackSaveInputV1Schema.parse(input);
    const pack = RegistryAssetPackPayloadV1Schema.parse({
        kind: 'asset',
        version: '1',
        itemType: saved.itemType,
        ...(saved.licence ? { rights: saved.licence } : {}),
        ...(saved.author ? { credit: saved.author } : {}),
        items: saved.items.map((item, index) => ({
            id: `item-${index + 1}`,
            label: item.label,
            mediaType: item.mime,
            contentBase64: encodeBase64(item.bytes),
        })),
    });
    return ArtifactActionInputSchemasV1['artifact.create'].parse({
        header: { kind: ASSET_PACK_ARTIFACT_KIND_V1, title: saved.name },
        body: JSON.stringify(pack),
    });
}
