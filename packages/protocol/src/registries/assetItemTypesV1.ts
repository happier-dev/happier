import { z } from '../zodRuntimePolicy.js';

const expressionItemTypes = ['sticker', 'emoji'] as const;
export const RegistryExpressionItemTypeV1Schema = z.enum(expressionItemTypes);
export type RegistryExpressionItemTypeV1 = z.infer<typeof RegistryExpressionItemTypeV1Schema>;

export const REGISTRY_ASSET_ITEM_TYPES_V1 = ['icon', 'illustration', 'photo', ...expressionItemTypes] as const;
export const RegistryAssetItemTypeV1Schema = z.enum(REGISTRY_ASSET_ITEM_TYPES_V1);
export type RegistryAssetItemTypeV1 = z.infer<typeof RegistryAssetItemTypeV1Schema>;
