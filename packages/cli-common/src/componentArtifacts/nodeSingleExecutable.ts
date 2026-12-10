import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SOURCE_CONDITION } from '../../sourceRuntimeEntries.mjs';
import { execOrThrow, type RunCommand } from './commands.js';
import type { BinaryTarget } from './targets.js';

/**
 * The shipped `happier` executable is an official Node.js release binary with the
 * Happier entry injected as a single-executable application. The Node version is the
 * repository's `.node-version` (the same runtime CI and development use); this table
 * holds the SHA-256 of each official release asset the build consumes for that version.
 * Bumping `.node-version` without adding its digests fails the build.
 */
const NODE_RELEASE_ASSET_SHA256: Readonly<Record<string, string>> = {
  'v26.14.0/node-v26.14.0-linux-x64.tar.gz': 'a7fa9204c3f21869de0e3e6658ad8fbd119ade99de373d5791c3b72a7f34341c',
  'v26.14.0/node-v26.14.0-linux-arm64.tar.gz': '206121672327663b8b41d73a3a72bd412f4e5d336aad55cbdb3abe4af06787c7',
  'v26.14.0/node-v26.14.0-darwin-x64.tar.gz': 'beb83702da2b17cef03a9b714ece776ccdc4cc424c21d6403e4f5d12d9a74ce8',
  'v26.14.0/node-v26.14.0-darwin-arm64.tar.gz': '1c65aaa7d4f1a86e3448f09c536ea45f6e23e2ef472390eee080e9a8deb9a1fe',
  'v26.14.0/win-x64/node.exe': '14c768f33959dd5678c37be4d8c31784f6821dedd3b7fe49831858d6d1345623',
};

const NODE_RELEASE_BASE_URL = 'https://nodejs.org/download/release';
// Node looks for this fuse to decide whether an injected blob exists.
const NODE_SEA_SENTINEL_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

/**
 * Embedded main of the single executable. It accepts exactly the two forms Happier
 * launches, both with Node semantics:
 *   happier [--no-warnings] [--no-deprecation] <absolute .js|.cjs|.mjs> ...args
 *     runs that script (CLI children, hook forwarders, relays). The two flags are the
 *     executable's own `execArgv`, so they are already in effect.
 *   happier ...args
 *     runs the Happier CLI from its canonical active payload root.
 * The Windows installer's copied runtime supplies HAPPIER_CLI_PACKAGE_ROOT for
 * that second form. Consume it here so child processes use their own payload.
 */
const NODE_SINGLE_EXECUTABLE_MAIN = `'use strict';
const { existsSync } = require('node:fs');
const { dirname, isAbsolute, join } = require('node:path');
const argv = process.argv;
const packageRoot = process.env.HAPPIER_CLI_PACKAGE_ROOT || resolveSelfContainedCliRuntimeRootPath() || dirname(process.execPath);
delete process.env.HAPPIER_CLI_PACKAGE_ROOT;
let index = 2;
while (argv[index] === '--no-warnings' || argv[index] === '--no-deprecation') index += 1;
const script = argv[index];
const isDirectScript = script !== undefined && isAbsolute(script) && /\\.[cm]?js$/u.test(script) && existsSync(script);
const firstCliArg = argv[2];
const isTopLevelVersion = !isDirectScript && argv.length === 3 && (firstCliArg === '--version' || firstCliArg === '-v' || firstCliArg === '-V');
if (process.env.HAPPIER_CLI_DIST_INTEGRITY_PROBE !== '1' && !isTopLevelVersion) {
  const shim = resolveManagedCliShimInstall(process.execPath, process.env);
  const ring = shim?.channel ?? 'stable';
  enableNodeCompileCacheForHappyHome({
    resolveDefaultDirectory: () => resolveHappyHomeCompileCacheDir(resolveHappyHomeDirFromEnvironment(process.env, ring)),
    quiet: true,
  });
}
if (isDirectScript) {
  argv.splice(1, index - 1);
} else {
  argv[1] = join(packageRoot, 'package-dist', 'index.mjs');
}
require('node:module').runMain();
`;

/** Embed the same managed-shim root owner used after the CLI graph loads. */
export async function buildNodeSingleExecutableMain(): Promise<string> {
  const { build } = await import('esbuild');
  const result = await build({
    stdin: {
      contents: [
        "import { resolveSelfContainedCliRuntimeRootPath } from '../firstPartyRuntime/resolveSelfContainedCliRuntimeRoot.ts';",
        "import { resolveManagedCliShimInstall } from '../firstPartyRuntime/managedCliShimInstall.ts';",
        "import { enableNodeCompileCacheForHappyHome, resolveHappyHomeCompileCacheDir } from '../firstPartyRuntime/nodeCompileCache.ts';",
        "import { resolveHappyHomeDirFromEnvironment } from '../agents/resolveHappyHomeDir.ts';",
        NODE_SINGLE_EXECUTABLE_MAIN,
      ].join("\n"),
      resolveDir: dirname(fileURLToPath(import.meta.url)),
      sourcefile: 'nodeSingleExecutableMain.ts',
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    conditions: [SOURCE_CONDITION],
    write: false,
    logLevel: 'silent',
  });
  return result.outputFiles[0]!.text;
}

export type NodeReleaseAsset = Readonly<{
  version: string;
  /** Path below the release root, e.g. `v26.14.0/node-v26.14.0-linux-x64.tar.gz`. */
  path: string;
  sha256: string;
  /** Archive member holding the binary, or null when the asset is the binary itself. */
  archiveMember: string | null;
}>;

export function readPinnedNodeVersion(repoRoot: string): string {
  const raw = readFileSync(join(repoRoot, '.node-version'), 'utf8').trim().replace(/^v/u, '');
  if (!/^\d+\.\d+\.\d+$/u.test(raw)) {
    throw new Error(`[component-artifacts] .node-version must name an exact Node release, found "${raw}"`);
  }
  return raw;
}

export function resolveNodeReleaseAsset({ version, target }: { version: string; target: BinaryTarget }): NodeReleaseAsset {
  const platform = target.os === 'windows' ? 'win' : target.os;
  if (!['linux', 'darwin', 'win'].includes(platform) || !['x64', 'arm64'].includes(target.arch)) {
    throw new Error(`[component-artifacts] no Node release for ${target.os}-${target.arch}`);
  }
  const path = platform === 'win'
    ? `v${version}/${platform}-${target.arch}/node.exe`
    : `v${version}/node-v${version}-${platform}-${target.arch}.tar.gz`;
  const sha256 = NODE_RELEASE_ASSET_SHA256[path];
  if (!sha256) {
    throw new Error(
      `[component-artifacts] no pinned SHA-256 for Node release asset ${path}; add it from the release's SHASUMS256.txt`,
    );
  }
  return {
    version,
    path,
    sha256,
    archiveMember: platform === 'win' ? null : `node-v${version}-${platform}-${target.arch}/bin/node`,
  };
}

// Build-tool cache in this checkout, shared by every build and test that runs the tool.
const NODE_RUNTIME_CACHE_DIR = fileURLToPath(new URL('../../../../node_modules/.cache/happier-node-runtime/', import.meta.url));

/**
 * Official Node binary for `target` at the `.node-version` of `repoRoot`, verified against
 * its pinned digest and cached by digest so repeated builds download it once.
 */
export async function ensurePinnedNodeBinary({
  repoRoot,
  target,
  fetchImpl = globalThis.fetch,
  cacheRoot = NODE_RUNTIME_CACHE_DIR,
}: {
  repoRoot: string;
  target: BinaryTarget;
  fetchImpl?: typeof fetch;
  cacheRoot?: string;
}): Promise<string> {
  const asset = resolveNodeReleaseAsset({ version: readPinnedNodeVersion(repoRoot), target });
  const cacheDir = join(cacheRoot, asset.sha256);
  const binaryPath = join(cacheDir, target.os === 'windows' ? 'node.exe' : 'node');
  if (existsSync(binaryPath)) return binaryPath;

  const response = await fetchImpl(`${NODE_RELEASE_BASE_URL}/${asset.path}`);
  if (!response.ok) {
    throw new Error(`[component-artifacts] failed to download Node release asset ${asset.path} (${response.status})`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== asset.sha256) {
    throw new Error(`[component-artifacts] Node release asset ${asset.path} has SHA-256 ${digest}, expected ${asset.sha256}`);
  }

  await mkdir(dirname(cacheDir), { recursive: true });
  const stagingDir = await mkdtemp(`${cacheDir}.staging-`);
  try {
    const stagedBinary = join(stagingDir, target.os === 'windows' ? 'node.exe' : 'node');
    if (asset.archiveMember) {
      const archivePath = join(stagingDir, 'release.tar.gz');
      await writeFile(archivePath, bytes);
      const tar = await import('tar');
      await tar.x({ file: archivePath, cwd: stagingDir, filter: (entry) => entry === asset.archiveMember });
      await rename(join(stagingDir, asset.archiveMember), stagedBinary);
      await rm(archivePath, { force: true });
      await rm(join(stagingDir, asset.archiveMember.split('/')[0]!), { recursive: true, force: true });
    } else {
      await writeFile(stagedBinary, bytes);
    }
    await chmod(stagedBinary, 0o755);
    await rename(stagingDir, cacheDir).catch(async (error: NodeJS.ErrnoException) => {
      // A concurrent build published the same verified digest first.
      if (!existsSync(binaryPath)) throw error;
    });
  } finally {
    await rm(stagingDir, { recursive: true, force: true });
  }
  return binaryPath;
}

/**
 * Build the `happier` single executable for `target` (the build host's own platform):
 * the pinned Node binary plus the embedded main above. macOS output is ad-hoc signed so
 * it runs locally; release signing replaces that signature with the Developer ID one.
 */
export async function compileNodeSingleExecutable({
  repoRoot,
  target,
  outfile,
  runCommand = execOrThrow,
  ensureNodeBinary = ensurePinnedNodeBinary,
}: {
  repoRoot: string;
  target: BinaryTarget;
  outfile: string;
  runCommand?: RunCommand;
  ensureNodeBinary?: typeof ensurePinnedNodeBinary;
}): Promise<void> {
  const nodeBinary = await ensureNodeBinary({ repoRoot, target });
  const { inject } = createRequire(import.meta.url)('postject') as {
    inject: (file: string, name: string, data: Buffer, options: Readonly<Record<string, string>>) => Promise<void>;
  };
  const workDir = await mkdtemp(join(dirname(outfile), '.node-sea-'));
  try {
    const mainPath = join(workDir, 'main.cjs');
    const blobPath = join(workDir, 'sea.blob');
    const configPath = join(workDir, 'sea-config.json');
    await writeFile(mainPath, await buildNodeSingleExecutableMain());
    await writeFile(configPath, JSON.stringify({
      main: mainPath,
      output: blobPath,
      disableExperimentalSEAWarning: true,
      useSnapshot: false,
      useCodeCache: true,
      execArgv: ['--no-warnings', '--no-deprecation'],
    }));
    await runCommand(nodeBinary, ['--experimental-sea-config', configPath], { cwd: workDir });

    await rm(outfile, { force: true });
    await copyFile(nodeBinary, outfile);
    await chmod(outfile, 0o755);
    if (target.os === 'linux') await runCommand('strip', [outfile]);
    if (target.os === 'darwin') await runCommand('codesign', ['--remove-signature', outfile]);
    await inject(outfile, 'NODE_SEA_BLOB', await readFile(blobPath), {
      sentinelFuse: NODE_SEA_SENTINEL_FUSE,
      ...(target.os === 'darwin' ? { machoSegmentName: 'NODE_SEA' } : {}),
    });
    if (target.os === 'darwin') await runCommand('codesign', ['--sign', '-', '--force', outfile]);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
