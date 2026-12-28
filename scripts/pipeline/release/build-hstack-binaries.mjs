#!/usr/bin/env node

// @ts-check

import { join } from 'node:path';
import { mkdir, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { bundleWorkspaceDeps } from '../../../apps/stack/scripts/bundleWorkspaceDeps.mjs';

import {
  CLI_STACK_TARGETS,
  commandExists,
  compileBunBinary,
  ensureFileExists,
  normalizeChannel,
  packageTargetBinary,
  parseArgs,
  parseCsv,
  readVersionFromPackageJson,
  resolveRepoRoot,
  resolveTargets,
  maybeSignFile,
  writeChecksumsFile,
} from './lib/binary-release.mjs';

const { readValidatedWindowsServiceLauncher } = await import('@happier-dev/cli-common/service');

async function main() {
  const repoRoot = resolveRepoRoot();
  const { kv } = parseArgs(process.argv.slice(2));

  if (!commandExists('bun')) {
    throw new Error('[release] bun is required to build binaries');
  }

  const channel = normalizeChannel(kv.get('--channel'));
  const version = String(kv.get('--version') ?? '').trim()
    || readVersionFromPackageJson(join(repoRoot, 'apps', 'stack', 'package.json'));
  const outDir = join(repoRoot, 'dist', 'release-assets', 'stack');
  // IMPORTANT: build scripts are invoked by multiple integration tests in parallel.
  // Never share a single temp directory across invocations, or concurrent builds will race on rm/mkdir.
  const tempBaseDir = join(repoRoot, 'dist', 'release-assets', '.tmp-stack-binaries');
  const tempDir = join(tempBaseDir, `build-${process.pid}-${randomUUID()}`);
  const entrypoint = String(kv.get('--entrypoint') ?? '').trim()
    || join(repoRoot, 'apps', 'stack', 'scripts', 'self_host.mjs');
  const externals = parseCsv(kv.get('--externals') ?? process.env.HAPPIER_STACK_BUN_EXTERNALS ?? '');
  const targets = resolveTargets({
    availableTargets: CLI_STACK_TARGETS,
    requested: kv.get('--targets'),
  });

  if (targets.some((target) => target.os === 'windows' && target.arch === 'x64')) {
    await readValidatedWindowsServiceLauncher(join(repoRoot, 'packages', 'cli-common', 'native', 'windows', 'bin', 'windows-x64', 'happier-service-launcher.exe'));
  }

  // Artifact publication requires the native files declared by the Iroh workspace.
  const { buildNodeAddon } = await import('../../../packages/iroh-native/scripts/build-node-addon.mjs');
  await buildNodeAddon({ packageDir: join(repoRoot, 'packages', 'iroh-native') });

  // The hstack binary compiles against the bundled workspace copies under apps/stack/node_modules.
  // Prepare that dependency tree first so bun can resolve vendored runtime deps like zod.
  await bundleWorkspaceDeps({
    repoRoot,
    stackDir: join(repoRoot, 'apps', 'stack'),
    publicationMode: 'artifact',
  });

  await ensureFileExists(entrypoint);
  await mkdir(tempBaseDir, { recursive: true });
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  await mkdir(outDir, { recursive: true });

  const artifacts = [];
  for (const target of targets) {
    const compiledPath = join(tempDir, `hstack-${target.os}-${target.arch}${target.exeExt}`);
    await compileBunBinary({
      repoRoot,
      entrypoint,
      bunTarget: target.bunTarget,
      outfile: compiledPath,
      cwd: repoRoot,
      externals,
      buildRunnerEntrypoint: join(repoRoot, 'apps', 'stack', 'scripts', 'build_bun_binary.mjs'),
    });
    const artifact = await packageTargetBinary({
      product: 'hstack',
      version,
      target,
      executableName: 'hstack',
      buildTempDir: tempDir,
      outDir,
      compiledPath,
      additionalStageEntries: target.os === 'windows' && target.arch === 'x64'
        ? [{
          sourcePath: join(repoRoot, 'packages', 'cli-common', 'native', 'windows', 'bin', 'windows-x64', 'happier-service-launcher.exe'),
          targetPath: 'happier-service-launcher.exe',
        }]
        : [],
    });
    artifacts.push(artifact);
  }

  const checksumsPath = await writeChecksumsFile({
    product: 'hstack',
    version,
    artifacts,
    outDir,
  });
  const signaturePath = await maybeSignFile({
    path: checksumsPath,
    trustedComment: `hstack ${version} ${channel}`,
  });

  // Best-effort cleanup to avoid unbounded temp build directories.
  await rm(tempDir, { recursive: true, force: true });

  const output = {
    product: 'hstack',
    channel,
    version,
    outDir,
    artifacts: artifacts.map((artifact) => artifact.name),
    checksums: checksumsPath,
    signature: signaturePath,
  };
  console.log(JSON.stringify(output, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
