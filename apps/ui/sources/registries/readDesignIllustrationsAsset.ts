import { readBundledAssetBytes } from '@/utils/assets/readBundledAssetBytes';
import { DESIGN_ILLUSTRATIONS_ASSET } from './designIllustrationsAsset.generated';

let sharedUtf8Decoder: TextDecoder | null = null;

/** Reads the offline Design illustrations catalog from its packaged `.json.bundle` asset. */
export async function readDesignIllustrationsCatalogText(): Promise<string> {
    const bytes = await readBundledAssetBytes(DESIGN_ILLUSTRATIONS_ASSET);
    return (sharedUtf8Decoder ??= new TextDecoder()).decode(bytes);
}
