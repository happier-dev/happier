import { randomUUID } from 'node:crypto';
import { installBundledPluginUiArtifactsForTests, installBundledPluginUiDeclarationsForTests, prepareAuthenticationInventory,
  type BundledPluginUiAppArtifactInventory, type PluginHostBundledUiDeclaration } from '@happier-tests/ui-action-client';
import { vi } from 'vitest';

type ExpoAsset = { uri: string; localUri: string | null; downloaded: boolean };
type ExpoAssetPort = { fromModule(source: number | string | Readonly<{ uri: string; width: number; height: number }>): ExpoAsset; fromURI(uri: string): ExpoAsset };
type ExpoFilePort = Readonly<{ write(content: Uint8Array): void; delete(): void }>;

/**
 * Puts what a built App carries of a plugin into the App of a test: its declaration and the code it runs for the Account.
 * Only the App's own package files are stood in for; the plugin's source is really compiled, admitted and run.
 */
export async function installAppPluginAccountRuntime(...inputs: Parameters<typeof prepareAuthenticationInventory>[1][]): Promise<() => void> {
  // Expo's own declarations replace Node's process and timer globals, so its modules cross as structural ports.
  const assetModule = 'expo-asset';
  const fileSystemModule = 'expo-file-system';
  const { Asset } = await import(assetModule) as { Asset: ExpoAssetPort };
  const { File } = await import(fileSystemModule) as { File: new (uri: string) => ExpoFilePort };
  const packaged = { artifacts: [] as unknown[], declarations: [] as unknown[], files: new Map<number, Uint8Array>(), reads: 0 };
  for (const input of inputs) await prepareAuthenticationInventory(packaged, input);
  const restoreArtifacts = installBundledPluginUiArtifactsForTests(packaged.artifacts as BundledPluginUiAppArtifactInventory);
  const restoreDeclarations = installBundledPluginUiDeclarationsForTests(packaged.declarations as readonly PluginHostBundledUiDeclaration[]);
  const name = randomUUID();
  const uriOf = (id: number) => `file:///${name}-${id}.js`;
  const localFiles = [...packaged.files].map(([id, bytes]) => {
    const file = new File(uriOf(id));
    file.write(bytes);
    return file;
  });
  const original = Asset.fromModule;
  const assets = vi.spyOn(Asset, 'fromModule').mockImplementation(asset => {
    if (typeof asset !== 'number' || !packaged.files.has(asset)) return original(asset);
    const result = Asset.fromURI(uriOf(asset));
    result.localUri = result.uri;
    result.downloaded = true;
    return result;
  });
  return () => {
    assets.mockRestore();
    restoreDeclarations();
    restoreArtifacts();
    for (const file of localFiles) file.delete();
  };
}
