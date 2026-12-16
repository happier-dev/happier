#!/usr/bin/env node

// @ts-check

import { join, resolve } from 'node:path';

import {
  commandExists,
  execOrThrow,
  normalizeChannel,
  parseArgs,
  readVersionFromPackageJson,
  resolveRepoRoot,
  resolveYarnCommand,
} from './lib/binary-release.mjs';
import { createUiWebReleaseArtifacts } from './lib/ui-web-bundle.mjs';
import { applyExpoWebModalEnv } from '../expo/expoWebModalEnv.mjs';

async function main() {
  const repoRoot = resolveRepoRoot();
  const { kv, flags } = parseArgs(process.argv.slice(2));

  if (!commandExists('tar')) {
    throw new Error('[release] tar is required to build the ui web bundle artifact');
  }

  const channel = normalizeChannel(kv.get('--channel'));
  const version = String(kv.get('--version') ?? '').trim()
    || readVersionFromPackageJson(join(repoRoot, 'apps', 'ui', 'package.json'));

  const outDir = String(kv.get('--out-dir') ?? '').trim() || join(repoRoot, 'dist', 'release-assets', 'ui-web');
  const distDir = resolve(String(kv.get('--dist-dir') ?? '').trim() || join(repoRoot, 'apps', 'ui', 'dist'));
  const skipBuild = flags.has('--skip-build');
  const includeSourceMaps = flags.has('--source-maps');

  if (!skipBuild) {
    // Metro resolves internal workspace packages via `package.json#exports` which points to `dist/**`.
    // Ensure all `@happier-dev/*` workspace deps used by the UI have been built before `expo export`.
    execOrThrow(process.execPath, ['apps/ui/scripts/ensureWorkspacePackagesBuilt.mjs'], {
      cwd: repoRoot,
      env: applyExpoWebModalEnv({
        ...process.env,
        CI: process.env.CI ?? '1',
      }),
    });

    const yarn = resolveYarnCommand({});
    execOrThrow(
      yarn.cmd,
      [...yarn.args, '--cwd', 'apps/ui', '-s', 'expo', 'export', '--platform', 'web',
        '--output-dir', distDir, ...(includeSourceMaps ? ['--source-maps'] : [])],
      {
        cwd: repoRoot,
        env: applyExpoWebModalEnv({
          ...process.env,
          CI: process.env.CI ?? '1',
        }),
      },
    );
  }

  const result = await createUiWebReleaseArtifacts({
    version,
    distDir,
    outDir,
    includeSourceMaps,
  });

  console.log(JSON.stringify({ ...result, channel }, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
