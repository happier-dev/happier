import { readBundledPluginUiAppArtifactAssetBytes } from './bundledPluginUiArtifactAssetReader';
import type {
    BundledPluginUiAppArtifact,
    BundledPluginUiAppArtifactInventory,
} from './bundledPluginUiArtifactInventory';
import { loadBundledPluginUiArtifacts } from './bundledPluginUiArtifactsLoader';
import type { PluginArtifactSourceCandidate, PluginSelectedArtifactIdentity } from './artifactLease';

export type { BundledPluginUiAppArtifactInventory } from './bundledPluginUiArtifactInventory';

export type BundledPluginUiAppExactArtifactSource = PluginArtifactSourceCandidate & Readonly<{
    kind: 'appExact';
}>;

type ReadBundledAssetBytes = (
    asset: BundledPluginUiAppArtifact['files'][number]['asset'],
) => Promise<Uint8Array | null>;

function findExactArtifact(
    inventory: BundledPluginUiAppArtifactInventory,
    artifact: PluginSelectedArtifactIdentity,
): BundledPluginUiAppArtifact | null {
    // Several packaged release occurrences can contain the same immutable bytes.
    // Selection/admission belongs to the lease; these bytes ship inside the app.
    return inventory.find((candidate) => candidate.digest === artifact.digest) ?? null;
}

async function readExactArtifactFiles(
    candidate: BundledPluginUiAppArtifact,
    readAssetBytes: ReadBundledAssetBytes,
): Promise<Map<string, Uint8Array> | null> {
    const entries = await Promise.all(
        candidate.files.map(async (file) => [file.relativePath, await readAssetBytes(file.asset)] as const),
    );
    const files = new Map<string, Uint8Array>();
    for (const [relativePath, bytes] of entries) {
        if (!bytes) return null;
        files.set(relativePath, bytes);
    }
    return files;
}

/**
 * The app-package byte source: the preseeded file set for the selected digest.
 * Build-owned digest addressing supplies already-admitted internal bytes;
 * selection and currentness remain with the lease.
 */
export function createBundledPluginUiAppExactArtifactSourceFromInventory(input: Readonly<{
    inventory: BundledPluginUiAppArtifactInventory;
    readBundledAssetBytes: ReadBundledAssetBytes;
}>): BundledPluginUiAppExactArtifactSource {
    return Object.freeze({
        kind: 'appExact' as const,
        fetch: async ({ artifact }) => {
            const candidate = findExactArtifact(input.inventory, artifact);
            if (!candidate) return null;
            return await readExactArtifactFiles(candidate, input.readBundledAssetBytes);
        },
    });
}

/** The app build's generated immutable byte inventory exposed as one appExact candidate. */
export function createBundledPluginUiAppExactArtifactSource(): BundledPluginUiAppExactArtifactSource {
    return Object.freeze({
        kind: 'appExact' as const,
        fetch: async ({ artifact }) => {
            const { BUNDLED_PLUGIN_UI_APP_ARTIFACTS } = await loadBundledPluginUiArtifacts();
            const candidate = findExactArtifact(BUNDLED_PLUGIN_UI_APP_ARTIFACTS ?? [], artifact);
            if (!candidate) return null;
            return await readExactArtifactFiles(candidate, readBundledPluginUiAppArtifactAssetBytes);
        },
    });
}
