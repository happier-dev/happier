import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { findPackageJSON } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { preparePublicRendererAssets } from '../../../server/scripts/preparePublicRendererAssets.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

function resolveCurrentBunTarget() {
  const os = process.platform === 'win32' ? 'windows' : process.platform;
  return `bun-${os}-${process.arch}`;
}

function compileServer({ entrypoint, outfile, cwd = repoRoot, externals = ['redis'] }) {
  const result = spawnSync(
    process.env.HAPPIER_BUN_PATH || 'bun',
    [
      '--conditions=happier-source',
      join(repoRoot, 'packages', 'cli-common', 'scripts', 'buildServerBunBinary.mjs'),
      `--target=${resolveCurrentBunTarget()}`,
      `--entrypoint=${entrypoint}`,
      `--outfile=${outfile}`,
      ...externals.map(name => `--external=${name}`),
    ],
    { cwd, encoding: 'utf8' },
  );
  assert.equal(
    result.status,
    0,
    `server Bun graph must stay server-safe without an Expo/React Native external\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
  );
  assert.ok(statSync(outfile).size > 0, `compiled server binary is empty: ${outfile}`);
}

test('the server main and migration Bun graphs stay server-safe and their binary probes execute', async () => {
  const outputDir = mkdtempSync(join(tmpdir(), 'happier-node-bundle-import-boundary-'));
  try {
    await import(pathToFileURL(join(repoRoot, 'packages', 'cli-common', 'registerSourceRuntime.mjs')).href);
    const componentArtifacts = await import('@happier-dev/cli-common/componentArtifacts');
    const target = componentArtifacts.resolveCurrentBinaryTarget({
      availableTargets: componentArtifacts.SERVER_BINARY_TARGETS,
    });
    await preparePublicRendererAssets();
    const payloadDir = join(outputDir, 'server-payload');
    const buildDbProviders = 'all';
    const entries = await componentArtifacts.resolveServerRuntimeSupportEntries({
      repoRoot, target, buildDbProviders,
    });
    // Migration imports load Prisma before provider admission. Exercise the
    // actual packaged support layout, not a bare code-only executable.
    await componentArtifacts.buildServerRuntimeSupportPayload({
      repoRoot, payloadDir, entries, target, buildDbProviders,
    });
    for (const entrypointName of ['main.light.ts', 'main.ts']) {
      const outfile = join(payloadDir, `happier-server-${entrypointName}${target.exeExt}`);
      compileServer({
        entrypoint: join(repoRoot, 'apps', 'server', 'sources', entrypointName),
        outfile,
      });
      if (entrypointName === 'main.light.ts') {
        const probe = spawnSync(outfile, ['--probe-runtime-capabilities'], { cwd: payloadDir, encoding: 'utf8' });
        assert.equal(probe.status, 0, probe.stderr);
        assert.equal(JSON.parse(probe.stdout).component, 'happier-server-light');
      }
    }
    const migration = join(payloadDir, `happier-server-migrate${target.exeExt}`);
    compileServer({ entrypoint: join(repoRoot, 'apps/server/scripts/runtime/migrateFullRuntime.ts'), outfile: migration });
    // SQLite migrations belong to the in-process SQLite owner; this process
    // refusal probes the loaded migration graph without opening any database.
    const refused = spawnSync(migration, [], { cwd: payloadDir, encoding: 'utf8', env: {
      ...process.env, HAPPIER_DB_PROVIDER: 'sqlite', DATABASE_URL: '',
    } });
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /unsupported database provider: sqlite/);
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
  }
});

test('builds a plugin through the split launcher with esbuild in daemon support', async () => {
  await import(pathToFileURL(join(repoRoot, 'packages', 'cli-common', 'registerSourceRuntime.mjs')).href);
  const { buildCliBinaryArtifactCodePayload, execOrThrow } = await import('@happier-dev/cli-common/componentArtifacts');
  const { managedJavaScriptRuntimeBinPath } = await import('@happier-dev/cli-common/agents/managedJavaScriptRuntime');
  const { resolveInstalledRuntimePackage } = await import('@happier-dev/cli-common/workspaceRuntimeDependencies');
  const { linkDaemonSupportPayload } = await import('./build_daemon_artifact.mjs');
  const { artifactPayloadDir, writeArtifactManifest } = await import('../runtime/shared/artifact_manifest.mjs');
  const { resolveStackComponentArtifactDir } = await import('../runtime/shared/runtime_paths.mjs');

  const root = await mkdtemp(join(tmpdir(), 'split-launcher-plugin-build-'));
  const directoryLink = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    const artifactFingerprint = 'daemon-code';
    const supportFingerprint = 'daemon-dependencies';
    const artifactDir = resolveStackComponentArtifactDir({
      stackBaseDir: root, component: 'daemon', fingerprint: artifactFingerprint,
    });
    const codePayloadDir = artifactPayloadDir(artifactDir);
    const supportPayloadDir = artifactPayloadDir(resolveStackComponentArtifactDir({
      stackBaseDir: root, component: 'daemon-support', fingerprint: supportFingerprint,
    }));

    // Stage only the support files this command loads, using the installed esbuild
    // package and its real platform executable at the locations the publisher uses.
    const resolveFromPackageJsonPath = join(repoRoot, 'apps', 'cli', 'package.json');
    await mkdir(join(supportPayloadDir, 'tools'), { recursive: true });
    const esbuild = resolveInstalledRuntimePackage({ packageName: 'esbuild', resolveFromPackageJsonPath });
    const nativePackage = `@esbuild/${process.platform}-${process.arch}`;
    const native = resolveInstalledRuntimePackage({
      packageName: nativePackage, resolveFromPackageJsonPath: esbuild.packageJsonPath,
    });
    const supportModules = join(supportPayloadDir, 'node_modules');
    await mkdir(join(supportModules, '@esbuild'), { recursive: true });
    await cp(esbuild.packageDir, join(supportModules, 'esbuild'), { recursive: true, dereference: true });
    await cp(native.packageDir, join(supportModules, nativePackage), { recursive: true, dereference: true });
    for (const packageName of ['jiti', 'pino', 'thread-stream']) {
      const installed = resolveInstalledRuntimePackage({ packageName, resolveFromPackageJsonPath });
      await symlink(installed.packageDir, join(supportModules, packageName), directoryLink);
    }

    const prepareUi = join(repoRoot, 'apps', 'ui', 'scripts', 'prepareSourcePluginUiArtifacts.mjs');
    const { entrypoint } = await buildCliBinaryArtifactCodePayload({
      repoRoot,
      payloadDir: codePayloadDir,
      async runCommand(command, args, options) {
        // This subprocess produces unrelated bundled plugin UI assets. The
        // real CLI graph, native launcher and authored plugin still build.
        if (args.includes(prepareUi)) return;
        return await execOrThrow(command, args, options);
      },
    });
    await linkDaemonSupportPayload({ codePayloadDir, supportPayloadDir });
    await writeArtifactManifest({
      artifactDir,
      manifest: {
        version: 1, component: 'daemon', artifactFingerprint, sourceFingerprint: artifactFingerprint,
        daemonSupportArtifactFingerprint: supportFingerprint, payloadDir: 'payload', entrypoint,
      },
    });

    const author = join(root, 'author');
    await mkdir(author);
    await writeFile(join(author, 'package.json'), JSON.stringify({ name: 'author-fixture', type: 'module', main: './index.ts' }));
    await writeFile(join(author, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { module: 'NodeNext', outDir: 'dist', rootDir: '.', types: [] },
      files: ['index.ts'],
    }));
    const pluginManifest = {
      schemaVersion: 2, id: 'example.author-fixture', version: '1.0.0', displayName: 'Author fixture',
      engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 },
      entrypoints: { daemon: './.happier-plugin-build/daemon.js' }, contributes: {},
    };
    await writeFile(join(author, 'index.ts'),
      `export const manifest = ${JSON.stringify(pluginManifest)}; export function activate() {}\n`);
    const compiler = resolveInstalledRuntimePackage({
      packageName: '@typescript/native', resolveFromPackageJsonPath: join(repoRoot, 'package.json'),
    });
    for (const [name, path] of [
      ['@happier-dev/plugin-sdk', join(repoRoot, 'packages', 'plugin-sdk')],
      ['@typescript/native', compiler.packageDir],
    ]) {
      const link = join(author, 'node_modules', name);
      await mkdir(dirname(link), { recursive: true });
      await symlink(path, link, directoryLink);
    }

    const env = {
      ...process.env,
      HAPPIER_HOME_DIR: join(root, 'home'),
      HAPPIER_MANAGED_TOOLS_ROOT: join(root, 'managed-tools'),
      HAPPIER_CLI_PACKAGE_ROOT: '',
      HAPPIER_MANAGED_NODE_BIN: '',
      HAPPIER_NODE_PATH: '',
      NODE_OPTIONS: '',
    };
    const runtime = managedJavaScriptRuntimeBinPath(env);
    await mkdir(dirname(runtime), { recursive: true });
    if (process.platform === 'win32') {
      await writeFile(runtime, `@"${process.execPath}" %*\r\n`);
    } else {
      await symlink(process.execPath, runtime);
    }
    const result = spawnSync(join(codePayloadDir, entrypoint), ['plugins', 'dev', 'build', author, '--json'], {
      cwd: author, env: { ...env, HAPPIER_JS_RUNTIME_PATH: runtime }, encoding: 'utf8',
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const bundle = await import(pathToFileURL(join(author, pluginManifest.entrypoints.daemon)).href);
    assert.equal(bundle.manifest.id, pluginManifest.id);
    assert.equal(typeof bundle.activate, 'function');
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test('server native entries consume authored workspace exports despite poisoned dist and installed copies', () => {
  const root = mkdtempSync(join(tmpdir(), 'happier-server-source-exports-'));
  const write = (path, value) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, value);
  };
  try {
    write(join(root, 'apps/server/package.json'), '{"type":"module"}');
    write(join(root, 'packages/fixture/package.json'), JSON.stringify({
      name: '@happier-dev/fixture', type: 'module', exports: {
        '.': { 'happier-source': './src/index.ts', default: './dist/index.js' },
      },
    }));
    write(join(root, 'packages/fixture/src/index.ts'), 'export const value = "authored source";');
    write(join(root, 'packages/fixture/dist/index.js'), 'throw new Error("workspace dist consumed");');
    const installed = join(root, 'apps/server/node_modules');
    const serverManifest = pathToFileURL(join(repoRoot, 'apps/server/package.json'));
    for (const name of ['@electric-sql/pglite', 'pglite-pg17', '@electric-sql/pglite-tools']) {
      const path = join(installed, name);
      mkdirSync(dirname(path), { recursive: true });
      symlinkSync(dirname(findPackageJSON(name, serverManifest)), path, process.platform === 'win32' ? 'junction' : 'dir');
    }
    write(join(installed, '@happier-dev/fixture/package.json'), '{"main":"index.js"}');
    write(join(installed, '@happier-dev/fixture/index.js'), 'console.log("installed shadow consumed");');
    for (const name of ['main.light.ts', 'main.ts', 'migrateFullRuntime.ts']) {
      const entrypoint = join(root, 'apps/server', name);
      const outfile = join(root, `server-${name}`);
      write(entrypoint, 'import {value} from "@happier-dev/fixture"; console.log(value);');
      compileServer({ entrypoint, outfile, cwd: root, externals: [] });
      const ran = spawnSync(outfile, [], { cwd: root, encoding: 'utf8' });
      assert.equal(ran.status, 0, ran.stderr);
      assert.equal(ran.stdout.trim(), 'authored source');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
