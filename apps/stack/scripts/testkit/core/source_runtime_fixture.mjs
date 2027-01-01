import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { captureBuildInputFiles } from '../../../../../scripts/workspaces/buildInputConvergence.mjs';
import { readWorkspaceBuildInputs } from '../../utils/fs/workspaceBuildInputs.mjs';
import { copyFile, mkdir, readFile, readdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runSourceBuildCommand } from '../../utils/proc/runSourceBuildCommand.mjs';
import { buildRunEnv } from './build_lock_fixture.mjs';
import { CLI_RUNTIME_SIDECAR_ENTRIES } from '../../../../../packages/cli-common/cliRuntimeSidecars.mjs';
import { readWorkspacePackages } from '../../../../../packages/cli-common/sourceRuntimeEntries.mjs';

/** Compiler/cache fixtures exercise the producer. QA fixtures name a separate
 * authority explicitly and retain the real consumer request path. */
export function sourceProducerFixtureOptions(options) {
  if (!options.stackBaseDir) return options;
  const env = options.env ?? process.env;
  return { ...options, env: { ...env, HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK:
    env.HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK || basename(options.stackBaseDir) } };
}

/** A copy of the source runtime builder below `root`, which a test may change. Everything it imports is the real one. */
export async function installSourceAdmissionFixture(root) {
  const runtimeSource = new URL('../../build/build_source_runtime.mjs', import.meta.url);
  const runtimePath = join(root,'native-owner/apps/stack/scripts/build/build_source_runtime.mjs');
  await mkdir(dirname(runtimePath),{recursive:true});
  await writeFile(runtimePath,(await readFile(runtimeSource,'utf8')).replace(/^((?:import|export) [^\n]*from )'(\.[^']+)'/gm,
    (_match,prefix,path) => `${prefix}${JSON.stringify(new URL(path,runtimeSource).href)}`)
    .replace(/import\('(\.[^']+)'\)/g, (_match, path) => `import(${JSON.stringify(new URL(path, runtimeSource).href)})`)
    .replace(/new URL\('(\.[^']+)', import.meta.url\)/g, (_match, path) => `new URL(${JSON.stringify(new URL(path, runtimeSource).href)})`));
  const {buildSourceRuntimeBundle:buildOwner} = await import(pathToFileURL(runtimePath));
  const build = options => buildOwner(sourceProducerFixtureOptions(options));
  const reloadSource = new URL('../runtime/launch/prepareSourceRuntimeReload.mjs', runtimeSource);
  const reloadPath = join(root, 'native-owner/apps/stack/scripts/runtime/launch/prepareSourceRuntimeReload.mjs');
  await mkdir(dirname(reloadPath), { recursive: true });
  await writeFile(reloadPath, (await readFile(reloadSource, 'utf8')).replace(
    /^((?:import|export) [^\n]*from )'(\.[^']+)'/gm, (_match, prefix, path) =>
      `${prefix}${JSON.stringify(path === '../../build/build_source_runtime.mjs'
        ? pathToFileURL(runtimePath).href : new URL(path, reloadSource).href)}`));
  const prepareReload = async options => {
    const { prepareSourceRuntimeReload } = await import(pathToFileURL(reloadPath));
    return await prepareSourceRuntimeReload(options);
  };
  const prepareTreeRuntime = async options => {
    const treeSource = new URL('./source_revision_tree.mjs', runtimeSource);
    const treePath = join(dirname(runtimePath), 'source_revision_tree.mjs');
    const source = (await readFile(treeSource, 'utf8'))
      .replace(/^((?:import|export) [^\n]*from )'(\.[^']+)'/gm, (_match, prefix, path) =>
        `${prefix}${JSON.stringify(new URL(path, treeSource).href)}`)
      .replace(/new URL\('(\.[^']+)', import.meta.url\)/g, (_match, path) =>
        `new URL(${JSON.stringify(new URL(path, treeSource).href)})`);
    await writeFile(treePath, source);
    const { prepareSourceTreeRuntimeComponents } = await import(pathToFileURL(treePath));
    return await prepareSourceTreeRuntimeComponents(options);
  };
  const env = buildRunEnv({ PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, ...await installManualGuestPayloadEnv(root) });
  return {runtimePath,build,prepareReload,prepareTreeRuntime,runSourceCommand:runSourceBuildCommand,env};
}


/** Minimal daemon fixtures exercise preparation/adoption, not native CLI
 * compilation. Use the supported manual override; payload tests clear it. */
export async function installManualGuestPayloadEnv(root) {
  const payloadRoot = join(root, 'manual-guest-payload');
  await mkdir(payloadRoot);
  await writeFile(join(payloadRoot, 'happier'), '#!/bin/sh\nexit 0\n');
  return { HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT: payloadRoot };
}

export async function installSourcePreparationInputs(repoDir, component) {
  // Model the checkout inputs watched by the real preparation owner. Missing
  // fixture roots must not replace the source failure each test exercises.
  await mkdir(join(repoDir, 'scripts/workspaces'), { recursive: true });
  await mkdir(join(repoDir, 'apps/stack/scripts/build'), { recursive: true });
  const launcher = join(repoDir, 'apps/stack/scripts/stack.mjs');
  if (!existsSync(launcher)) await writeFile(launcher, 'export {};');
  if (!existsSync(join(repoDir, 'package.json'))) await writeFile(join(repoDir, 'package.json'),
    JSON.stringify({ private: true, workspaces: ['apps/*'] }));
  if (!existsSync(join(repoDir, 'pnpm-lock.yaml'))) await writeFile(join(repoDir, 'pnpm-lock.yaml'), '');
  await writeFile(join(repoDir, 'pnpm-workspace.yaml'), 'packages: []\n');
  if (component !== 'daemon') return;
  // Even tiny daemon graphs publish the required executable sidecar closure.
  for (const [name] of CLI_RUNTIME_SIDECAR_ENTRIES) {
    const path = join(repoDir, 'apps/cli/scripts', name, ...(name.endsWith('.cjs') ? [] : ['fixture.cjs']));
    if (!existsSync(path)) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, 'module.exports = {};');
    }
  }
  const sdk = join(repoDir, 'packages/plugin-sdk/package.json');
  if (existsSync(sdk) && JSON.parse(await readFile(sdk, 'utf8')).happier?.publicSdkRelease) {
    const canonicalRoot = fileURLToPath(new URL('../../../../../packages/cli-common/', import.meta.url));
    const sharedPackages = await realpath(join(repoDir, 'packages')) === await realpath(dirname(canonicalRoot));
    // Worker fixtures borrow the canonical packages through a link.
    // Capturing onto that same authority would unlink its source files.
    if (!sharedPackages) {
      await captureBuildInputFiles({ sourceDir: canonicalRoot, captureDir: join(repoDir, 'packages/cli-common'),
        readPaths: () => readWorkspaceBuildInputs(canonicalRoot) });
      // This physical clone includes the real source registry, whose authored
      // tool dependencies must resolve just as they do in the owning checkout.
      // Link each declared external through Node's own lookup from the owner.
      const manifest = JSON.parse(await readFile(join(canonicalRoot, 'package.json'), 'utf8'));
      await mkdir(join(repoDir, 'packages/cli-common/node_modules'), { recursive: true });
      for (const dependency of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
        if (dependency.startsWith('@happier-dev/')) continue;
        let directory = canonicalRoot;
        while (!existsSync(join(directory, 'node_modules', dependency)) && dirname(directory) !== directory) directory = dirname(directory);
        const installed = join(directory, 'node_modules', dependency);
        if (!existsSync(installed)) continue;
        const target = join(repoDir, 'packages/cli-common/node_modules', dependency);
        await mkdir(dirname(target), { recursive: true });
        await symlink(await realpath(installed), target, process.platform === 'win32' ? 'junction' : 'dir');
      }
      // That registry is also the authority for the Stack source worker's own
      // workspace imports (for example Protocol's plugin failure projection), as
      // in a real checkout. Provide each declared Stack workspace dependency the
      // fixture does not author itself; linked directories keep its installation.
      const canonicalRepo = dirname(dirname(canonicalRoot));
      const canonicalPackages = await readWorkspacePackages(canonicalRepo);
      const stackManifest = JSON.parse(await readFile(join(canonicalRepo, 'apps/stack/package.json'), 'utf8'));
      for (const name of Object.keys(stackManifest.dependencies ?? {})) {
        const owner = canonicalPackages.get(name);
        const target = owner && join(repoDir, relative(canonicalRepo, owner.root));
        if (!target || existsSync(target)) continue;
        await mkdir(target, { recursive: true });
        for (const entry of await readdir(owner.root, { withFileTypes: true })) {
          if (entry.isFile()) await copyFile(join(owner.root, entry.name), join(target, entry.name));
          else await symlink(join(owner.root, entry.name), join(target, entry.name), process.platform === 'win32' ? 'junction' : 'dir');
        }
      }
    }
  }
  await mkdir(join(repoDir, 'apps/ui/scripts'), { recursive: true });
  // The fixture models the canonical publisher's process boundary. Its actual
  // authored-source drift semantics are covered by sourceGenerator.test.ts.
  const pluginChecker = join(repoDir, 'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts');
  await mkdir(dirname(pluginChecker), { recursive: true });
  if (!existsSync(pluginChecker)) await writeFile(pluginChecker, `
    import {cpSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
    import {join,dirname} from 'node:path';
    const daemonRootIndex = process.argv.indexOf('--daemon-output-root');
    const packagedRootIndex = process.argv.indexOf('--packaged-registry-root');
    const rootIndex = packagedRootIndex >= 0 ? packagedRootIndex : daemonRootIndex;
    const root = process.argv[rootIndex + 1];
    if (packagedRootIndex >= 0) {
      const directory = join(root, 'assets/bundled-plugin-manifests');
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'resolved-registry-fields.v2.jsonl'), '');
      writeFileSync(join(directory, 'resolved-registry.v3.json'), JSON.stringify([
        '', { rows: [], fieldRanges: [] },
      ]));
      process.exit(0);
    }
    const source = 'apps/cli/src/plugins/projection/registry/sources/generatedBundledPluginManifests.ts';
    const locator = join(root, source);
    mkdirSync(dirname(locator), {recursive:true});
    writeFileSync(locator, existsSync(source) ? readFileSync(source) : 'export const BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS = [];');
    if (existsSync('apps/cli/assets')) cpSync('apps/cli/assets', join(root,'apps/cli/assets'), {recursive:true});
    const failures = join(root,'apps/cli/.project/tmp/bundled-plugin-publication/failures.json');
    mkdirSync(dirname(failures), {recursive:true});
    writeFileSync(failures,'[]');
  `);
  for (const [path, contents] of [
    ['apps/ui/package.json', JSON.stringify({ name: '@happier-dev/ui' })],
    ['apps/ui/scripts/prepareSourcePluginUiArtifacts.mjs', ''],
    ['apps/ui/scripts/generateBundledPluginUiArtifacts.mjs', ''],
  ]) if (!existsSync(join(repoDir, path))) await writeFile(join(repoDir, path), contents);
}

/** Supply the real compiler and authored inputs consumed by a stub daemon's
 * immutable source producer. The producer, capture and runtime probe stay real. */
export async function installStubDaemonSourceBuildInputs(repoDir) {
  const cliDir = join(repoDir, 'apps/cli');
  const manifestPath = join(cliDir, 'package.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  await writeFile(manifestPath, JSON.stringify({ ...manifest, type: 'module', exports: {} }));
  if (!existsSync(join(repoDir, 'package.json'))) {
    await writeFile(join(repoDir, 'package.json'), JSON.stringify({ private: true, workspaces: ['apps/*'] }));
  }
  await writeFile(join(cliDir, 'tsconfig.json'), '{}');
  await mkdir(join(cliDir, 'node_modules'), { recursive: true });
  await symlink(dirname(createRequire(import.meta.url).resolve('esbuild/package.json')),
    join(cliDir, 'node_modules/esbuild'), process.platform === 'win32' ? 'junction' : 'dir');
  await installSourcePreparationInputs(repoDir, 'daemon');
  await writeFile(join(repoDir, 'pnpm-workspace.yaml'), 'packages:\n  - "apps/*"\n');
}
