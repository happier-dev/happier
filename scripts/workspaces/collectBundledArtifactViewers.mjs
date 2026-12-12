import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { withIndexedBundledDeclaration } from '../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';

const declarationSource = new URL('../../packages/protocol/src/plugins/openableContentViewerV1.ts', import.meta.url);
const contributionKeySource = new URL('../../packages/protocol/src/plugins/contributionKey.ts', import.meta.url);

/** Host compilers use the installed source catalog and the same exact-kind view lookup. */
export async function collectBundledArtifactViewers(repoRoot) {
    const manifestDir = resolve(repoRoot, 'apps/cli/assets/bundled-plugin-manifests');
    if (!existsSync(manifestDir)) {
        return { viewers: new Map(), viewerIds: new Map(), inputPaths: [], manifestDir };
    }
    // The revision inventory reads manifests from an extracted tree without an install.
    await import('../../packages/cli-common/registerSourceRuntime.mjs');
    const {
        CORE_ARTIFACT_READ_ONLY_VIEWER_DECLARATIONS_V1,
        collectArtifactReadOnlyViewerDeclarationsV1,
        PluginOpenableContentViewerContributionV1Schema,
    } = await import(declarationSource.href);
    const { buildQualifiedPluginContributionKey } = await import(contributionKeySource.href);
    if (!Array.isArray(CORE_ARTIFACT_READ_ONLY_VIEWER_DECLARATIONS_V1) || typeof collectArtifactReadOnlyViewerDeclarationsV1 !== 'function') {
        return { viewers: new Map(), viewerIds: new Map(), inputPaths: [], manifestDir };
    }
    const inputPaths = [fileURLToPath(declarationSource), fileURLToPath(contributionKeySource)];
    const declarations = CORE_ARTIFACT_READ_ONLY_VIEWER_DECLARATIONS_V1.map(viewer => ({ owner: 'core', packageRoot: repoRoot, viewer }));
    for (const file of (await readdir(manifestDir)).filter(file => file.endsWith('.json')).sort()) {
        const path = resolve(manifestDir, file);
        inputPaths.push(path);
        const packageRoot = resolve(repoRoot, 'packages/plugins', basename(file, '.json'));
        const manifest = withIndexedBundledDeclaration(path, ({ manifest }) => manifest);
        for (const value of manifest.contributes.openableContentViewers ?? []) {
            declarations.push({ owner: manifest.id, packageRoot, viewer: PluginOpenableContentViewerContributionV1Schema.parse(value) });
        }
    }
    const admitted = collectArtifactReadOnlyViewerDeclarationsV1(declarations);
    const viewers = new Map([...admitted]
        .map(([kind, { packageRoot, viewer }]) => [kind, resolve(packageRoot, viewer.browserEntry)]));
    const viewerIds = new Map([...admitted].map(([kind, { owner, viewer }]) => [
        kind, buildQualifiedPluginContributionKey({ pluginId: owner, localId: viewer.id }),
    ]));
    return { viewers, viewerIds, inputPaths, manifestDir };
}
