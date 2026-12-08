import { readBundledAssetJson } from '@/utils/assets/readBundledAssetBytes';

import { decodeBundledDeclarationJson } from './bundledDeclarationJsonCodec.mjs';
import type { BundledPluginUiAppArtifactFile, PluginHostBundledUiDeclaration, PluginHostBundledUiTargetedDeclaration } from './bundledPluginUiArtifactInventory';

export { readBundledAssetBytes as readBundledPluginUiAppArtifactAssetBytes } from '@/utils/assets/readBundledAssetBytes';

const inFlightBundledJsonReads = new Map<BundledPluginUiAppArtifactFile['asset'], Promise<unknown>>();

async function readBundledPluginUiJsonAsset<T>(asset: BundledPluginUiAppArtifactFile['asset']): Promise<T> {
    const existing = inFlightBundledJsonReads.get(asset);
    if (existing) return existing as Promise<T>;
    const operation = readBundledAssetJson<T>(asset)
        .then(parsed => decodeBundledDeclarationJson(parsed) as T)
        .finally(() => {
            if (inFlightBundledJsonReads.get(asset) === operation) {
                inFlightBundledJsonReads.delete(asset);
            }
        });
    inFlightBundledJsonReads.set(asset, operation);
    return operation;
}

/** The build-owned declaration is trusted data; selection stays with its caller. */
export function readBundledPluginUiDeclarationAsset(
    asset: BundledPluginUiAppArtifactFile['asset'],
): Promise<PluginHostBundledUiDeclaration> {
    return readBundledPluginUiJsonAsset(asset);
}

export function readBundledPluginUiTargetedDeclarationAsset(
    asset: BundledPluginUiAppArtifactFile['asset'],
): Promise<PluginHostBundledUiTargetedDeclaration> {
    return readBundledPluginUiJsonAsset(asset);
}
