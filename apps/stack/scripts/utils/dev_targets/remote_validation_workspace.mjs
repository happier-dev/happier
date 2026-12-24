import { withDependencyConsumption } from '../proc/dependency_refresh.mjs';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { SOURCE_UI_ASSET_RECORD_FILENAME } from '../../../../ui/scripts/sourceUiAssetPaths.mjs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveWorkspaceBuildMode, WORKSPACE_BUILD_MODE_ENV } from '../../../../../scripts/workspaces/workspaceChildBuildEnv.mjs';
import { requiresTypeScriptAdmission } from '../../../../../scripts/workspaces/resolveTypeScriptCliInvocation.mjs';
import { runWorkspaceBuildAdmission } from '../proc/workspace_build_admission.mjs';
import { prepareCliSourceNativeCustody, resolveCliNativeCustodyOptions } from './native_custody_preparation.mjs';
import { resolveRemoteCommandPolicy } from './remote_commands.mjs';
import { writeJsonAtomic } from '../fs/json.mjs';
import { resolveRemoteValidationPreparationEnv } from './validation_env.mjs';
import { resolveRemoteValidationPreparationComponents } from './validation_preparation_policy.mjs';
import { prepareServerSourceAssets } from './remote_server_source_preparation.mjs';
import { CLI_IN_MEMORY_VITEST_CONFIG, CLI_SOURCE_ONLY_PREPARATION } from '../../../../cli/scripts/vitestPreparation.mjs';
export { resolveRemoteValidationPreparationEnv } from './validation_env.mjs';
export { sourceTestNativeScope } from './compiler_test_suites.mjs';

// The explicit batch prepares producers on this worker before invoking its reader.
async function prepareTypecheckBatch({ repoDir, componentRelativeDirs, batchReader, env, signal }) {
  if (typeof batchReader.command !== 'string' || !batchReader.command
    || !Array.isArray(batchReader.args) || batchReader.args.some(value => typeof value !== 'string')) {
    throw new Error('A typecheck batch requires a reader command');
  }
  const components = [...new Set(componentRelativeDirs)].map(component =>
    resolveComponentDir(repoDir, component).componentDir);
  if (!components.length || components.some(component => !existsSync(join(component, 'package.json')))) {
    throw new Error('Workspace build batch components must belong to one monorepo');
  }
  const owner = await withDependencyConsumption({ installDir: repoDir, env, signal },
    () => import('../../../../../scripts/workspaces/ensureWorkspacePackagesBuilt.mjs'));
  const cwd = resolveComponentDir(repoDir, relative(repoDir, batchReader.cwd ?? repoDir)).componentDir;
  const policy = resolveRemoteCommandPolicy([batchReader.command, ...batchReader.args], { cwd, repoRoot: repoDir });
  const readerAdmissionClass = policy.heavyClass || 'compilation';
  const prepared = await owner.ensureWorkspacePackagesBuiltForComponents(components, {
    env, signal, buildMode: 'strict', admissionClass: readerAdmissionClass,
  });
  if (prepared.skipped.length) throw new Error('Workspace build batch components must belong to one monorepo');
  // Publication ends with the finite producer worker. Readers own capacity
  // independently; a watch reader must never retain the producers' leases.
  const readerResult = await runWorkspaceBuildAdmission({
    command: batchReader.command, args: batchReader.args, cwd, env, signal,
    locks: [], admissionClass: readerAdmissionClass,
    admissionRequired: requiresTypeScriptAdmission({ env }), stdio: 'inherit',
  });
  if (readerResult.error) throw readerResult.error;
  if (readerResult.status !== 0 || readerResult.signal) {
    throw Object.assign(new Error('Typecheck batch reader failed'),
      { exitCode: readerResult.status, signal: readerResult.signal });
  }
  return { ok: true, batch: true };
}

// These Node configs resolve localeBundleLoaders.ts, which imports authored
// translations. Only its .native and .web siblings load the compiled maps.
// Keep generated worklets, browser modules and grammar imports in all cases.
function usesAuthoredTranslations(repoDir, component, config, uiAssetPreparation) {
  const known = (component === 'apps/cli' && (config === 'vitest.config.ts' || config === 'vitest.source.integration.config.ts'))
    || (component === 'apps/ui' && config === 'vitest.config.ts' && uiAssetPreparation === 'source-modules-authored')
    // Every packages/tests config resolves UI source through vitest.uiProductionHooks.ts, without platform siblings.
    || (component === 'packages/tests' && /^vitest(?:\.[\w-]+)*\.config\.ts$/u.test(config ?? ''));
  return known && existsSync(join(repoDir, component, config));
}

// Everything the native custody check reads or produces, and its own code.
const NATIVE_CUSTODY_FILES = ['apps/cli/native/processcustody', 'apps/cli/tools/unpacked', 'apps/cli/src/test-setup.ts',
  'packages/cli-common/src/componentArtifacts', 'packages/iroh-native/rust/Cargo.toml', 'packages/iroh-native/rust/Cargo.lock',
  'packages/iroh-native/rust/happier-session-holder', 'packages/iroh-native/rust-toolchain.toml',
  'packages/iroh-native/scripts', 'packages/iroh-native/native'];
const PREPARATION_FILES = ['pnpm-lock.yaml', 'apps/stack/scripts/utils/dev_targets'];

// Run the checkout's producers in one existing admission. A
// focused test run placed on this machine starts without the shared admission
// queue (owner ruling 2026-11-16), so its preparation runs the same producers
// in this process: they reuse current outputs and compile only what changed.
async function prepareUiSourceAssets({
  repoDir, env, signal, focusedTest, pairedUiAssets, includeLocaleBundles = true, uiAssetPreparation,
}) {
  const uiPackageDir = resolve(repoDir, 'apps/ui');
  const outputDir = resolve(uiPackageDir, '.expo/hstack/source-assets');
  const browserProducer = resolve(uiPackageDir, 'scripts/prepareUiBrowserBundles.mjs');
  const includeBrowserModules = uiAssetPreparation === 'source-modules-authored' && !includeLocaleBundles
    && existsSync(browserProducer);
  // [module, export, options]: one producer list for both execution forms.
  const steps = [
    ...(includeBrowserModules || uiAssetPreparation === 'payload-bundles' ? [] : [
      [browserProducer, 'prepareUiBrowserBundles', { uiPackageDir }],
    ]),
    [resolve(repoDir, 'apps/ui/scripts/prepareSourceUiAssets.mjs'), 'prepareSourceUiAssets', {
      uiPackageDir, outputDir, recordPath: join(outputDir, SOURCE_UI_ASSET_RECORD_FILENAME),
      pairedPreparation: pairedUiAssets, includeLocaleBundles, includeBrowserModules,
      includePublicBrowserWorkers: !['source-modules', 'source-modules-authored'].includes(uiAssetPreparation),
    }],
  ].filter(([module]) => existsSync(module));
  if (!steps.length) return;
  if (focusedTest) {
    const producers = await withDependencyConsumption({ installDir: repoDir, env, signal },
      () => Promise.all(steps.map(([module]) => import(pathToFileURL(module).href))));
    let prepared;
    for (const [index, [, name, options]] of steps.entries()) prepared = await producers[index][name](options);
    // The browser producer, and an asset producer from an older checkout, report no files.
    return steps.length === 1 && prepared ? [...prepared.inputPaths, ...prepared.outputPaths, ...prepared.assetPaths].filter(existsSync) : undefined;
  }
  const source = steps.map(([module, name, options]) =>
    `const { ${name} } = await import(${JSON.stringify(pathToFileURL(module).href)}); await ${name}(${JSON.stringify(options)});`);
  const result = await runWorkspaceBuildAdmission({ command: process.execPath,
    args: ['--input-type=module', '--eval', source.join('\n')],
    cwd: repoDir, env, signal, admissionClass: 'source-asset', stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0 || result.signal) {
    throw Object.assign(new Error('UI source compilation failed'), { exitCode: result.status, signal: result.signal });
  }
}

// A component whose Vitest configurations load UI source through the UI
// production hooks (packages/tests/vitest.uiProductionHooks.ts) imports the
// modules these producers generate, like apps/ui's own tests
// (TRIAGE-JOURNEY-E2E 2026-11-18: backdropWorkletCore.generated).
function componentLoadsUiSource(repoDir, componentPath) {
  if (componentPath === 'apps/ui') return true;
  const componentDir = resolve(repoDir, componentPath);
  let names;
  try { names = readdirSync(componentDir); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  return names.some(name => /^vitest(?:\.[\w-]+)*\.config\.[cm]?ts$/u.test(name)
    && /\bfrom\s*['"][^'"]*\/vitest\.uiProductionHooks(?:\.ts)?['"]/u.test(readFileSync(join(componentDir, name), 'utf8')));
}

function resolveComponentDir(repoDir, componentRelativeDir) {
  const repositoryRoot = resolve(repoDir);
  const raw = String(componentRelativeDir ?? '.').trim() || '.';
  if (/\0|\r|\n/.test(raw) || raw.replaceAll('\\', '/').split('/').includes('..')) {
    throw new Error('[dev-targets] validation component must stay inside the synchronized repository');
  }
  const componentDir = resolve(repositoryRoot, raw);
  const componentPath = relative(repositoryRoot, componentDir);
  if (componentPath === '..' || componentPath.startsWith(`..${sep}`)) {
    throw new Error('[dev-targets] validation component must stay inside the synchronized repository');
  }
  return { componentDir, componentPath };
}

export async function prepareRemoteValidationWorkspace({
  repoDir = resolve(process.cwd()),
  componentRelativeDir = '.',
  componentRelativeDirs = [componentRelativeDir],
  batchReader,
  validationKind = 'runtime',
  requiredTools = '',
  preparationScope = '',
  executionPlacement = 'remote',
  focusedTest = false,
  pairedUiAssets,
  vitestConfig,
  uiAssetPreparation,
  defaultBuildMode = validationKind === 'runtime' ? 'source-dev' : 'strict',
  env = process.env,
  signal,
  loadWorkspaceBuildOwner = async () => await import('../proc/pm.mjs'),
  loadCliBuildOwner = async () => await import('../../../../cli/scripts/buildSharedDeps.mjs'),
} = {}) {
  if (validationKind === 'typecheck' && batchReader) {
    return await prepareTypecheckBatch({ repoDir, componentRelativeDirs, batchReader,
      env: { ...env, [WORKSPACE_BUILD_MODE_ENV]: 'strict' }, signal });
  }
  env = { ...env, [WORKSPACE_BUILD_MODE_ENV]: resolveWorkspaceBuildMode({
    buildMode: env[WORKSPACE_BUILD_MODE_ENV] ?? defaultBuildMode, env,
  }) };
  const { componentDir, componentPath } = resolveComponentDir(repoDir, componentRelativeDir);
  if (!componentPath) return { ok: true, built: [], skipped: ['repository-root-script-owned'] };
  const normalizedComponentPath = componentPath.replaceAll('\\', '/');
  if (validationKind === 'source-test') {
    if (normalizedComponentPath === 'apps/cli' && preparationScope === CLI_SOURCE_ONLY_PREPARATION
      && vitestConfig === CLI_IN_MEMORY_VITEST_CONFIG) {
      return { ok: true, built: [], skipped: [CLI_SOURCE_ONLY_PREPARATION] };
    }
    const nativeCustody = resolveCliNativeCustodyOptions({
      componentRelativeDir: normalizedComponentPath, validationKind, requiredTools, preparationScope,
    });
    if (nativeCustody) await prepareCliSourceNativeCustody(repoDir, env, nativeCustody);
    let assetFiles;
    if (componentLoadsUiSource(repoDir, normalizedComponentPath)) {
      const authored = focusedTest && usesAuthoredTranslations(repoDir, normalizedComponentPath, vitestConfig, uiAssetPreparation);
      assetFiles = await prepareUiSourceAssets({ repoDir, env, signal, focusedTest, pairedUiAssets,
        includeLocaleBundles: !authored,
        // Direct CLI Node suites import UI modules but never serve the public worker URLs.
        uiAssetPreparation: uiAssetPreparation ?? (authored && normalizedComponentPath === 'apps/cli' ? 'source-modules-authored' : undefined),
      });
    }
    if (normalizedComponentPath === 'apps/server') {
      await prepareServerSourceAssets({ repoDir, executionPlacement, focusedTest, env, signal });
    }
    return { ok: true, built: [], skipped: ['workspace-source-test'],
      ...(assetFiles ? { files: [...assetFiles, ...[...PREPARATION_FILES, ...(nativeCustody ? NATIVE_CUSTODY_FILES : [])]
        .map(path => resolve(repoDir, path))] } : {}) };
  }
  if (validationKind === 'typecheck') {
    // Automatic declaration preparation is withdrawn after the DECLPREP C3
    // fleet rollback criterion fired. Typechecks remain readers until an
    // approved continuation establishes a replacement at the compiler owner.
    return { ok: true, built: [], skipped: ['workspace-typecheck-reader'] };
  }
  env = resolveRemoteValidationPreparationEnv(env, validationKind, defaultBuildMode);
  const components = resolveRemoteValidationPreparationComponents(normalizedComponentPath, validationKind, preparationScope);
  const livePluginHost = components.some(component => component === 'apps/cli' || component === 'apps/ui');
  const buildOptions = { env, ...(livePluginHost ? { isolatePluginFailures: true } : {}) };

  const { ensureWorkspacePackagesBuiltForComponent } = await withDependencyConsumption({ installDir: repoDir, env, signal }, loadWorkspaceBuildOwner);
  if (livePluginHost) {
    const {
      resolveCliBundledWorkspacePackageNames,
      publishBundledPluginArtifactsAfterWorkspaceBuild,
    } = await withDependencyConsumption({ installDir: repoDir, env, signal }, loadCliBuildOwner);
    // The CLI bundled selection mixes host workspaces with bundled plugins.
    // The canonical publication owner selects the bundled-plugin subset — and
    // skips publication when it is empty — so mixed selections never reach the
    // plugin-only generator CLI.
    await publishBundledPluginArtifactsAfterWorkspaceBuild({
      repoRoot: resolve(repoDir),
      workspaceNames: resolveCliBundledWorkspacePackageNames({ repoRoot: resolve(repoDir) }),
      env,
      publicationMode: 'live',
      // The entire .happier-plugin tree is replica-owned, including plugin.json.
      // Materialize it from synchronized CLI declaration assets; leave those
      // controller-owned declarations and source projections untouched.
      bundledPluginArtifactPublication: { mode: 'write', targetOwnedOnly: true },
    });
  }
  const result = await ensureWorkspacePackagesBuiltForComponent(resolve(repoDir, components[0]), buildOptions);
  for (const component of components.slice(1)) {
    // The UI owns only its bundled UI package subset. The publisher above
    // makes source-derived plugin manifests and immutable artifact outputs
    // current before either component preparation can validate a newly
    // declared artifact, while this pass still prepares the complete CLI host
    // closure consumed by the UI validation command.
    await ensureWorkspacePackagesBuiltForComponent(resolve(repoDir, component), buildOptions);
  }
  if (components.includes('apps/ui')) {
    // This inventory is replica-owned too. Current package outputs do not
    // imply that its declaration references were regenerated on this host.
    const { generateBundledPluginUiArtifacts } = await import(pathToFileURL(
      join(repoDir, 'apps/ui/scripts/generateBundledPluginUiArtifacts.mjs'),
    ).href);
    await generateBundledPluginUiArtifacts({ repoRoot: resolve(repoDir), mode: 'write', publicationMode: 'live' });
  }
  if (normalizedComponentPath !== 'apps/ui' && componentLoadsUiSource(repoDir, normalizedComponentPath)) {
    await prepareUiSourceAssets({ repoDir, env, signal, focusedTest });
  }
  return result;
}

function readComponentRelativeDir(argv) {
  const argument = argv.find((value) => value.startsWith('--component-relative-dir='));
  if (!argument) throw new Error('usage: remote_validation_preparation.mjs --component-relative-dir=PATH');
  return argument.slice('--component-relative-dir='.length);
}

function readValidationKind(argv) {
  const argument = argv.find((value) => value.startsWith('--validation-kind='));
  return argument ? argument.slice('--validation-kind='.length) : 'runtime';
}

export async function runRemoteValidationPreparationCli() {
  if (process.argv[2] === '--typecheck-batch-worker') {
    const request = JSON.parse(process.argv[3]);
    try {
      const owner = await withDependencyConsumption({ installDir: request.repoDir },
        () => import('../../../../../scripts/workspaces/ensureWorkspacePackagesBuilt.mjs'));
      await owner.runWorkspaceBuildBatchWorker(request);
    }
    catch (error) {
      if (!existsSync(request.resultPath)) await writeJsonAtomic(request.resultPath, { code: error.code, message: error.message });
      console.error(error.message);
      process.exitCode = 1;
    }
  } else if (process.argv[2] === '--typecheck-batch') {
    const args = process.argv.slice(3);
    const delimiter = args.indexOf('--');
    if (delimiter < 0 || !args[delimiter + 1]) throw new Error('Typecheck batch requires -- followed by its reader command');
    const options = args.slice(0, delimiter);
    const repo = options.find(value => value.startsWith('--repo-dir='));
    const repoDir = repo ? resolve(repo.slice('--repo-dir='.length)) : resolve(process.cwd());
    const cwd = options.find(value => value.startsWith('--reader-cwd='));
    try {
      await prepareRemoteValidationWorkspace({ repoDir, validationKind: 'typecheck',
        componentRelativeDirs: options.filter(value => value.startsWith('--component-relative-dir='))
          .map(value => value.slice('--component-relative-dir='.length)),
        batchReader: { command: args[delimiter + 1], args: args.slice(delimiter + 2),
          cwd: cwd ? resolve(repoDir, cwd.slice('--reader-cwd='.length)) : repoDir },
      });
    } catch (error) { console.error(error.message); process.exitCode = error.exitCode ?? 1; }
  } else {
  const repo = process.argv.slice(2).find(value => value.startsWith('--repo-dir='));
  const repoDir = repo ? resolve(repo.slice('--repo-dir='.length)) : resolve(process.cwd());
  const executorRepoRoot = fileURLToPath(new URL('../../../../../', import.meta.url));
  const kind = readValidationKind(process.argv.slice(2));
  const preparationScope = process.argv.slice(2).find(value => value.startsWith('--preparation-scope='))?.slice('--preparation-scope='.length) ?? '';
  const mode = process.argv.slice(2).find(value => value.startsWith('--default-build-mode='))?.slice('--default-build-mode='.length)
    ?? (kind === 'runtime' ? 'source-dev' : 'strict');
  const env = { ...process.env, [WORKSPACE_BUILD_MODE_ENV]: resolveWorkspaceBuildMode({
    buildMode: process.env[WORKSPACE_BUILD_MODE_ENV] ?? mode, env: process.env,
  }) };
  if (repo && resolve(repoDir) !== resolve(executorRepoRoot) && kind !== 'source-test' && kind !== 'typecheck') {
    // The selected checkout owns its package graph and emitted output.
    const { ensureWorkspacePackagesBuiltForComponent } = await withDependencyConsumption({ installDir: repoDir, env },
      () => import(pathToFileURL(resolve(repoDir, 'scripts/workspaces/ensureWorkspacePackagesBuilt.mjs')).href));
    const components = resolveRemoteValidationPreparationComponents(readComponentRelativeDir(process.argv.slice(2)), kind, preparationScope);
    for (const component of components) {
      await ensureWorkspacePackagesBuiltForComponent(resolveComponentDir(repoDir, component).componentDir, { env: resolveRemoteValidationPreparationEnv(env, kind, mode) });
    }
  } else {
    const { files } = await prepareRemoteValidationWorkspace({
      repoDir,
      componentRelativeDir: readComponentRelativeDir(process.argv.slice(2)),
      validationKind: kind,
      preparationScope,
      focusedTest: process.argv.includes('--focused-test'),
      // The local launcher and a selected --repo helper can be different revisions.
      executionPlacement: env.HAPPIER_HSTACK_EXECUTION === '1' && env.HAPPIER_DEV_TARGET_EXECUTION !== '1'
        && !env.HAPPIER_REMOTE_EXECUTION_ID ? 'local' : 'remote',
      vitestConfig: process.argv.slice(2).find(value => value.startsWith('--vitest-config='))?.slice('--vitest-config='.length),
      uiAssetPreparation: process.argv.slice(2).find(value => value.startsWith('--ui-asset-preparation='))?.slice('--ui-asset-preparation='.length),
      requiredTools: process.argv.slice(2).find(value => value.startsWith('--required-tools='))?.slice('--required-tools='.length) ?? '',
      env,
    });
    // The direct test launcher skips this process while none of these files changed.
    const record = process.argv.slice(2).find(value => value.startsWith('--record='))?.slice('--record='.length);
    if (record && files) writeFileSync(record, files.map(path => `${path}\n`).join(''));
  }
  }
}
