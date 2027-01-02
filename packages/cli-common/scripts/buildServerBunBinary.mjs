#!/usr/bin/env bun

import { DEFAULT_BUN_COMPILE_OPTIONS, execOrThrow, resolveBunCompilerCommand } from '../src/componentArtifacts/commands.ts';

import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { SOURCE_CONDITION, createWorkspaceSourceResolver, readWorkspacePackages } from '../sourceRuntimeEntries.mjs';
import { createAsciiLegalCommentsPlugin } from './asciiLegalComments.mjs';

function readArg(name) {
  const prefix = `${name}=`;
  const inline = process.argv.slice(2).find((value) => value.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const index = process.argv.indexOf(name);
  return index >= 0 ? String(process.argv[index + 1] ?? '') : '';
}

const defines = Object.fromEntries(process.argv.slice(2)
  .filter(value => value.startsWith('--define='))
  .map(value => {
    const definition = value.slice('--define='.length);
    const separator = definition.indexOf('=');
    if (separator < 1) throw new Error(`Invalid compile definition: ${value}`);
    return [definition.slice(0, separator), definition.slice(separator + 1)];
  }));

const entrypointArg = readArg('--entrypoint');
const outfileArg = readArg('--outfile');
const target = readArg('--target');
const external = process.argv
  .slice(2)
  .filter((value) => value.startsWith('--external='))
  .map((value) => value.slice('--external='.length))
  .filter(Boolean);

if (!entrypointArg || !outfileArg || !target) {
  throw new Error('Expected --entrypoint, --outfile, and --target');
}
const entrypoint = resolve(entrypointArg);
const outfile = resolve(outfileArg);
const repoRoot = process.cwd();
resolveBunCompilerCommand({ bunCommand: process.execPath });
// The renderer generator uses Node's ESM hooks at build time.
await execOrThrow('node', [join(repoRoot, 'apps', 'server', 'scripts', 'preparePublicRendererAssets.mjs')], { cwd: repoRoot });
const workspacePackages = await readWorkspacePackages(repoRoot);
const requireFromProject = createRequire(pathToFileURL(join(repoRoot, 'apps/server/package.json')));
const pgliteDir = dirname(requireFromProject.resolve('@electric-sql/pglite'));
const pglitePg17Dir = dirname(requireFromProject.resolve('pglite-pg17'));
const pgliteDumpDir = dirname(requireFromProject.resolve('@electric-sql/pglite-tools/pg_dump'));
const legacyAssetsDirectory = await mkdtemp(join(tmpdir(), 'happier-pglite-pg17-'));
const legacyAssets = ['pglite.data', 'pglite.wasm'].map((name) => ({
  source: join(pglitePg17Dir, name),
  staged: join(legacyAssetsDirectory, `pg17-${name}`),
}));

const buildOptions = {
  entrypoints: [entrypoint],
  define: { __HAPPIER_GUEST_CLI_SOURCE__: JSON.stringify('public-release'),
    __HAPPIER_GUEST_CLI_CHANNEL__: JSON.stringify('publicdev'), ...defines,
    __HAPPIER_DEV_GUEST_CLI_EXPORT_AVAILABLE__: 'false',
    __HAPPIER_EMBED_LEGACY_PGLITE_ASSETS__: 'true' },
  conditions: [SOURCE_CONDITION],
  // Installed 0.2 Homes refuse a file over 256 MiB. Names stay, so errors remain readable.
  minify: { whitespace: true },
  external,
  compile: {
    ...DEFAULT_BUN_COMPILE_OPTIONS,
    // PGlite opens these assets by filename beside its bundled JavaScript.
    assets: [
      ...['pglite.data', 'pglite.wasm', 'initdb.wasm'].map((name) => join(pgliteDir, name)),
      join(pgliteDumpDir, 'pg_dump.wasm'),
      ...legacyAssets.map(({ staged }) => staged),
    ],
    // The server loads its generated Prisma clients from the payload beside the executable, and
    // their runtime requires the exports-only `@prisma/client-runtime-utils`; standalone Bun
    // resolves package entry points only with package.json autoload (as the CLI binary does).
    autoloadPackageJson: true,
    target,
    outfile,
    ...(process.argv.includes('--no-compile-autoload-bunfig') ? { autoloadBunfig: false }
      : process.argv.includes('--compile-autoload-bunfig') ? { autoloadBunfig: true } : {}),
  },
  plugins: [createWorkspaceSourceResolver({ workspacePackages, requireFromProject, externalPackages: [] }), createAsciiLegalCommentsPlugin(), {
    name: 'load-packaged-sharp-addon',
    setup(build) {
      // Sharp's public CJS entry uses static native imports. Its ESM entry uses
      // createRequire(import.meta.url), whose compiled Bun referrer is virtual.
      // Keep Sharp's own platform selection, CPU checks and error reporting.
      build.onResolve({ filter: /^sharp$/ }, (args) => ({
        path: createRequire(args.importer).resolve('sharp'),
      }));
      // Sharp's guarded platform hint must not embed every installed libvips.
      // The selected library is already staged beside its native addon.
      build.onResolve({ filter: /^@img\/sharp-libvips-[^/]+\/binary$/ }, (args) => {
        if (!/[/\\]node_modules[/\\]@img[/\\]sharp-[^/\\]+[/\\]/.test(args.importer)) return;
        return { path: args.path, external: true };
      });
      build.onResolve({ filter: /\.node$/ }, (args) => {
        if (!/[/\\]node_modules[/\\]@img[/\\]sharp-[^/\\]+[/\\]/.test(args.importer)
          || !args.path.startsWith('./lib/')) return;
        const path = resolve(dirname(args.importer), args.path);
        // Optional foreign-platform addons may be absent at build time.
        // Sharp selects the actual staged binding at runtime.
        return { path, namespace: 'sharp-sidecar' };
      });
      build.onLoad({ filter: /.*/, namespace: 'sharp-sidecar' }, (args) => {
        const nativePackage = args.path.match(/^(.*[/\\]node_modules[/\\]@img[/\\](sharp-[^/\\]+))[/\\]/);
        if (!nativePackage) throw new Error(`Invalid Sharp native addon path: ${args.path}`);
        const segments = ['node_modules', '@img', nativePackage[2], ...relative(nativePackage[1], args.path).split(/[/\\]/)];
        // Load the actual imported addon beside its packaged libvips libraries.
        // Embedded Bun assets are renamed and lose that native library layout.
        return {
          contents: `
            const { dirname, join } = require('node:path');
            const binding = { exports: {} };
            process.dlopen(binding, join(dirname(process.execPath), ...${JSON.stringify(segments)}));
            module.exports = binding.exports;
          `,
          loader: 'js',
        };
      });
    },
  }],
};

try {
  for (const { source, staged } of legacyAssets) await copyFile(source, staged);
  const result = await Bun.build(buildOptions);
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exitCode = 1;
  }
} finally {
  await rm(legacyAssetsDirectory, { recursive: true, force: true });
}
