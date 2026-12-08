import { z } from '../zodRuntimePolicy.js';

export const REGISTRY_ASSET_ITEM_TYPES_V1 = ['icon', 'illustration', 'photo', 'sticker', 'emoji'] as const;
export const RegistryAssetItemTypeV1Schema = z.enum(REGISTRY_ASSET_ITEM_TYPES_V1);
export type RegistryAssetItemTypeV1 = z.infer<typeof RegistryAssetItemTypeV1Schema>;
