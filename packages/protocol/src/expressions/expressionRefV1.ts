import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

const nonempty = z.string().check(z.minLength(1), z.refine(value => value.trim() === value && !value.includes('\0')));

export const PackAssetExpressionRefV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('pack_asset'),
  packId: nonempty,
  assetId: nonempty,
  version: nonempty,
  label: nonempty,
}));
export type PackAssetExpressionRefV1 = Readonly<z.infer<typeof PackAssetExpressionRefV1Schema>>;

/** A pack expression's identity excludes its display label. */
export function packAssetKey({ packId, assetId, version }: Pick<PackAssetExpressionRefV1, 'packId' | 'assetId' | 'version'>): string {
  return JSON.stringify([packId, assetId, version]);
}

export const LinkedGifExpressionRefV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('linked_gif'),
  providerId: nonempty,
  vendorId: nonempty,
  label: nonempty,
  attribution: nonempty,
}));
export type LinkedGifExpressionRefV1 = Readonly<z.infer<typeof LinkedGifExpressionRefV1Schema>>;

export const ExpressionRefV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  PackAssetExpressionRefV1Schema,
  LinkedGifExpressionRefV1Schema,
]));
export type ExpressionRefV1 = Readonly<z.infer<typeof ExpressionRefV1Schema>>;

export function formatExpressionFallbackV1(expression: ExpressionRefV1): string {
  return expression.kind === 'pack_asset' ? `:${expression.label}:` : expression.label;
}
