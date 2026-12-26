import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_RENDERER_ASSET_PATHS } from './publicRendererAssetPaths.mjs';

export { PUBLIC_RENDERER_ASSET_PATHS };

const metadataPrefix = '// Public renderer inputs: ';

async function readRendererInputs(projectDir) {
  const source = await readFile(resolve(projectDir, PUBLIC_RENDERER_ASSET_PATHS.profile), 'utf8')
    .catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (!source?.startsWith(metadataPrefix)) return null;
  return JSON.parse(source.slice(metadataPrefix.length, source.indexOf('\n')));
}

export async function publicRendererAssetsAreCurrent(projectDir) {
  const previous = await readRendererInputs(projectDir);
  return Boolean(previous?.fingerprint)
    && await fingerprintInputs(resolve(projectDir, '../..'), previous.paths) === previous.fingerprint;
}

async function fingerprintInputs(repoRoot, paths, { startedAt, sharePath } = {}) {
  const identities = await Promise.all(paths.map(async path => {
    try {
      const { size, mtimeNs } = await stat(resolve(repoRoot, path), { bigint: true });
      // The worker can update inode metadata while preserving file contents.
      if (startedAt !== undefined && path !== sharePath && mtimeNs >= startedAt) return null;
      return `${path}\0${size}\0${mtimeNs}`;
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      return `${path}\0missing`;
    }
  }));
  return identities.includes(null) ? null : createHash('sha256').update(identities.join('\n')).digest('hex');
}

export async function preparePublicRendererAssets({
  projectDir = resolve(dirname(fileURLToPath(import.meta.url)), '..'),
  traceInputs = false,
  incremental = false,
} = {}) {
  if (incremental) {
    const repoRoot = resolve(projectDir, '../..');
    const shareOutput = resolve(projectDir, PUBLIC_RENDERER_ASSET_PATHS.share);
    const sharePath = relative(repoRoot, shareOutput);
    if (await publicRendererAssetsAreCurrent(projectDir)) return [];

    // Include compiler-side imports that esbuild's browser and Node input graphs cannot see.
    const startedAt = BigInt(Date.now()) * 1_000_000n;
    const toolingInputs = new Set([fileURLToPath(import.meta.url)]);
    const hook = registerHooks({
      load(url, context, nextLoad) {
        if (url.startsWith('file:') && !url.includes('/node_modules/')) toolingInputs.add(fileURLToPath(url));
        return nextLoad(url, context);
      },
    });
    try {
      const { buildPublicShareViewerBundle } = await import('./buildPublicShareViewer.mjs');
      const { buildPublicProfileRenderer } = await import('./buildPublicProfileRenderer.mjs');
      const options = { projectDir, traceInputs: true };
      const share = await buildPublicShareViewerBundle(options);
      const profile = await buildPublicProfileRenderer({
        ...options,
        async sourcePrefix(profileInputs) {
          const paths = [...new Set([
            ...toolingInputs, ...share.inputPaths, ...profileInputs,
            resolve(projectDir, 'scripts/publicRendererAssetPaths.mjs'),
            resolve(projectDir, 'package.json'),
            resolve(projectDir, 'tsconfig.json'),
            resolve(projectDir, 'tsconfig.publicViewer.json'),
            resolve(repoRoot, 'pnpm-lock.yaml'),
            share.manifestDir, shareOutput,
          ].filter(Boolean).map(path => relative(repoRoot, path)))].sort();
          // Keep the source graph with the generated asset in the checkout, including the
          // other output's identity so a manual rebuild or removal invalidates both.
          return metadataPrefix + JSON.stringify({
            paths,
            fingerprint: await fingerprintInputs(repoRoot, paths, { startedAt, sharePath }),
          }) + '\n';
        },
      });
      return [...profile.inputPaths, ...share.inputPaths];
    } finally {
      hook.deregister();
    }
  }
  const { buildPublicProfileRenderer } = await import('./buildPublicProfileRenderer.mjs');
  const { buildPublicShareViewerBundle } = await import('./buildPublicShareViewer.mjs');
  const options = { projectDir, traceInputs };
  const profile = await buildPublicProfileRenderer(options);
  const share = await buildPublicShareViewerBundle(options);
  return [...profile.inputPaths, ...share.inputPaths];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await preparePublicRendererAssets();
}
