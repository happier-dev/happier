import { readBundledAssetBytes } from '@/utils/assets/readBundledAssetBytes';

import type { BundledPluginUiAppArtifactFile, PluginHostBundledUiDeclaration, PluginHostBundledUiTargetedDeclaration } from './bundledPluginUiArtifactInventory';

export { readBundledAssetBytes as readBundledPluginUiAppArtifactAssetBytes } from '@/utils/assets/readBundledAssetBytes';

async function readBundledPluginUiJsonAsset<T>(asset: BundledPluginUiAppArtifactFile['asset']): Promise<T> {
    const bytes = await readBundledAssetBytes(asset);
    return JSON.parse(new TextDecoder().decode(bytes));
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
