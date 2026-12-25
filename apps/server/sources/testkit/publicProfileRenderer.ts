import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { buildPublicProfileRenderer } from '../../scripts/buildPublicProfileRenderer.mjs';
import { PUBLIC_RENDERER_ASSET_PATHS } from '../../scripts/publicRendererAssetPaths.mjs';

/** Pages and reports are drawn by a built file that isn't in Git. A fresh copy of the repository builds it once. */
export async function ensurePublicProfileRenderer(): Promise<void> {
    const projectDir = resolve(import.meta.dirname, '../..');
    if (!existsSync(resolve(projectDir, PUBLIC_RENDERER_ASSET_PATHS.profile))) await buildPublicProfileRenderer({ projectDir });
}
