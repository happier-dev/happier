import { DOCUMENT_PREVIEWS_PLUGIN_ID } from '@happier-dev/plugins-document-previews/action-ids';

import { isAppServerBundledAssetGone } from '@/utils/assets/readBundledAssetBytes';

import { readBundledPluginUiAppArtifactAssetBytes } from './bundledPluginUiArtifactAssetReader';
import type {
    BundledPluginUiAppArtifact,
    BundledPluginUiAppArtifactInventory,
} from './bundledPluginUiArtifactInventory';
import { loadBundledPluginUiArtifacts } from './bundledPluginUiArtifactsLoader';
import {
    APP_EXACT_ASSET_GONE,
    PluginArtifactSourceError,
    type PluginArtifactSourceCandidate,
    type PluginBundledArtifactDirectory,
    type PluginSelectedArtifactIdentity,
} from './artifactLease';

export type { BundledPluginUiAppArtifactInventory } from './bundledPluginUiArtifactInventory';

export type BundledPluginUiAppExactArtifactSource = PluginArtifactSourceCandidate & Readonly<{
    kind: 'appExact';
}>;

export async function readBundledHostedWebArtifactPolicy(pluginId: string): Promise<
    | Readonly<{ status: 'installed' }>
    | Readonly<{ status: 'appPinned'; artifacts: BundledPluginUiAppArtifactInventory }>
> {
    const { BUNDLED_PLUGIN_UI_APP_ARTIFACTS } = await loadBundledPluginUiArtifacts();
    const artifacts = (BUNDLED_PLUGIN_UI_APP_ARTIFACTS ?? []).filter(artifact => (
        artifact.pluginId === pluginId && artifact.tier === 'hostedWeb'
    ));
    // Managed preview pages can read decrypted files. Only the App may
    // declare their executable graphs, regardless of the byte supplier.
    return pluginId === DOCUMENT_PREVIEWS_PLUGIN_ID || artifacts.some(artifact => artifact.pinToApp === true)
        ? { status: 'appPinned', artifacts }
        : { status: 'installed' };
}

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

async function readExactArtifactAsset(
    candidate: BundledPluginUiAppArtifact,
    readAssetBytes: ReadBundledAssetBytes,
    asset: BundledPluginUiAppArtifact['files'][number]['asset'],
): Promise<Uint8Array | null> {
    try {
        return await readAssetBytes(asset);
    } catch (error) {
        if (candidate.tier === 'hostedWeb' && isAppServerBundledAssetGone(error)) {
            throw new PluginArtifactSourceError(APP_EXACT_ASSET_GONE);
        }
        throw error;
    }
}

function openExactArtifactFiles(
    candidate: BundledPluginUiAppArtifact,
    readAssetBytes: ReadBundledAssetBytes,
): PluginBundledArtifactDirectory | null {
    if (!candidate.artifactGraph) return null;
    const assets = new Map(candidate.files.map(({ relativePath, asset }) => [relativePath, asset] as const));
    if (assets.size !== candidate.artifactGraph.files.length
        || !candidate.artifactGraph.files.every(file => assets.has(file.relativePath))) return null;
    return Object.freeze({
        files: candidate.artifactGraph.files,
        readFile: async (relativePath: string) => {
            const asset = assets.get(relativePath);
            return asset === undefined ? null : readExactArtifactAsset(candidate, readAssetBytes, asset);
        },
    });
}

async function readExactArtifactFiles(
    candidate: BundledPluginUiAppArtifact,
    readAssetBytes: ReadBundledAssetBytes,
): Promise<Map<string, Uint8Array> | null> {
    if (candidate.files.length === 0) return null;
    const entries = await Promise.all(
        candidate.files.map(async (file) => [file.relativePath, await readExactArtifactAsset(candidate, readAssetBytes, file.asset)] as const),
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
        openBundledDirectory: async ({ artifact }) => {
            const candidate = findExactArtifact(input.inventory, artifact);
            return candidate ? openExactArtifactFiles(candidate, input.readBundledAssetBytes) : null;
        },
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
        openBundledDirectory: async ({ artifact }) => {
            const { BUNDLED_PLUGIN_UI_APP_ARTIFACTS } = await loadBundledPluginUiArtifacts();
            const candidate = findExactArtifact(BUNDLED_PLUGIN_UI_APP_ARTIFACTS ?? [], artifact);
            return candidate ? openExactArtifactFiles(candidate, readBundledPluginUiAppArtifactAssetBytes) : null;
        },
        fetch: async ({ artifact }) => {
            const { BUNDLED_PLUGIN_UI_APP_ARTIFACTS } = await loadBundledPluginUiArtifacts();
            const candidate = findExactArtifact(BUNDLED_PLUGIN_UI_APP_ARTIFACTS ?? [], artifact);
            if (!candidate) return null;
            return await readExactArtifactFiles(candidate, readBundledPluginUiAppArtifactAssetBytes);
        },
    });
}
