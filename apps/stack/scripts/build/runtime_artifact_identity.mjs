import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import {
  commandExists,
  resolveBunCommand,
  resolvePnpmCommand,
  SERVER_BINARY_DEFAULT_EXTERNALS,
} from '@happier-dev/cli-common/componentArtifacts';
import {
  resolveInternalWorkspacePackageNameClosure,
  resolveWorkspaceSourceDir,
} from '@happier-dev/cli-common/workspaces';

import { createRuntimeFingerprint } from '../runtime/shared/runtime_fingerprint.mjs';
import { runCapture } from '../utils/proc/proc.mjs';
import {
  readHappyCliRuntimeInputFreshness,
  resolveHappyCliRuntimeInputPaths,
  collectHappyCliRuntimePackageDirs,
  createHappyCliRuntimeInputIgnorePath,
} from '../utils/proc/cli_runtime_inputs.mjs';
import { readDevReloadWatchChangeSignatureAsync } from '../utils/dev/watchSignature.mjs';
import { createWorkspaceBuildInputIgnorePath, resolveWorkspaceBuildInputWatchPaths } from '../utils/fs/workspaceBuildInputs.mjs';
import { resolveBundledPluginGeneratorInputPaths } from '../../../cli/scripts/build-owned/bundledPlugins/authoringInputs.mjs';

const RUNTIME_COMPONENTS = Object.freeze(['web', 'server', 'daemon']);

function normalizeFingerprint(value, label) {
  const fingerprint = String(value ?? '').trim();
  if (!fingerprint || fingerprint === '.' || fingerprint === '..' || /[\\/\u0000]/.test(fingerprint)) {
    throw new Error(`[build] ${label} must be a non-empty fingerprint.`);
  }
  return fingerprint;
}

function readInternalWorkspaceDependencyNames(packageJsonPath) {
  let packageJson = null;
  try {
    packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
  } catch {
    return [];
  }
  return [...new Set([
    ...Object.keys(packageJson?.dependencies ?? {}),
    ...Object.keys(packageJson?.optionalDependencies ?? {}),
  ])]
    .filter((packageName) => packageName.startsWith('@happier-dev/'))
    .sort((left, right) => left.localeCompare(right));
}

function collectWorkspaceSourceDirs({ repoDir, hostDir }) {
  const dependencyNames = readInternalWorkspaceDependencyNames(join(hostDir, 'package.json'));
  const closure = resolveInternalWorkspacePackageNameClosure({
    repoRoot: repoDir,
    packageNames: dependencyNames,
  });
  return closure.map(packageName => resolveWorkspaceSourceDir({ repoRoot: repoDir, packageName }));
}

function collectWorkspaceSourcePaths({ repoDir, hostDir, existsSyncImpl = existsSync, includeShippedFiles = false, excludeGeneratedPluginArtifacts = false }) {
  return collectWorkspaceSourceDirs({ repoDir, hostDir }).flatMap(packageDir =>
    resolveWorkspaceBuildInputWatchPaths(packageDir, { existsSyncImpl, includeShippedFiles, excludeGeneratedPluginArtifacts }));
}

export function createRuntimeComponentSourceIgnorePath({ component, sourceMetadata, excludeGeneratedPluginArtifacts = false }) {
  const repoDir = sourceMetadata.repoDir;
  const cliDir = join(repoDir, 'apps/cli');
  if (component === 'daemon') return createHappyCliRuntimeInputIgnorePath({ cliDir, includeShippedFiles: true, excludeGeneratedPluginArtifacts });
  const hostDir = join(repoDir, 'apps', component === 'web' ? 'ui' : 'server');
  const packageDirs = collectWorkspaceSourceDirs({ repoDir, hostDir });
  if (component === 'web') packageDirs.push(...collectHappyCliRuntimePackageDirs({ cliDir }).map(({ dir }) => dir));
  return createWorkspaceBuildInputIgnorePath(packageDirs,
    { repoDir, hostDir, includeShippedFiles: true, excludeGeneratedPluginArtifacts });
}

export function resolveRuntimeComponentSourcePaths({
  component,
  sourceMetadata,
  existsSyncImpl = existsSync,
  includeRuntimeSupportInputs = false,
  excludeGeneratedPluginArtifacts = false,
}) {
  const normalizedComponent = String(component ?? '').trim();
  if (!RUNTIME_COMPONENTS.includes(normalizedComponent)) {
    throw new Error(`[build] unknown runtime artifact component: ${normalizedComponent || '<empty>'}.`);
  }
  const repoDir = String(sourceMetadata?.repoDir ?? '').trim();
  if (!repoDir) throw new Error('[build] runtime artifact identity requires a repository directory.');

  if (normalizedComponent === 'daemon') {
    return resolveHappyCliRuntimeInputPaths({
      cliDir: join(repoDir, 'apps', 'cli'),
      existsSyncImpl,
      includeShippedFiles: includeRuntimeSupportInputs,
      excludeGeneratedPluginArtifacts,
    });
  }

  const hostDir = join(repoDir, 'apps', normalizedComponent === 'web' ? 'ui' : 'server');
  const ownPaths = normalizedComponent === 'web'
    ? [
        join(hostDir, 'sources'),
        join(hostDir, 'assets'),
        join(hostDir, 'app.config.js'),
        join(hostDir, 'babel.config.js'),
        join(hostDir, 'metro.config.js'),
        join(hostDir, 'package.json'),
        join(hostDir, 'tsconfig.json'),
        join(hostDir, 'patches'),
        join(hostDir, 'scripts', 'generateBundledPluginUiArtifacts.mjs'),
        ...resolveBundledPluginGeneratorInputPaths({ repoDir }),
        ...(includeRuntimeSupportInputs ? resolveHappyCliRuntimeInputPaths({ cliDir: join(repoDir, 'apps/cli'), existsSyncImpl, includeShippedFiles: true, excludeGeneratedPluginArtifacts }) : []),
        join(repoDir, 'scripts', 'workspaces'),
        join(repoDir, 'packages', 'cli-common', 'bundledPluginPublicationPolicy.mjs'),
        join(repoDir, 'packages', 'cli-common', 'workspaceBundleLock.mjs'),
        join(repoDir, 'packages', 'cli-common', 'workspaceLockLease.mjs'),
        join(repoDir, 'packages', 'cli-common', 'workspaceRuntimeDependencies.mjs'),
        join(repoDir, 'pnpm-lock.yaml'),
        join(repoDir, 'pnpm-workspace.yaml'),
      ]
    : [
        join(hostDir, 'sources'),
        join(hostDir, 'scripts'),
        join(hostDir, 'prisma'),
        join(hostDir, 'package.json'),
        join(hostDir, 'tsconfig.json'),
        join(hostDir, 'tsconfig.build.json'),
        join(repoDir, 'pnpm-lock.yaml'),
        join(repoDir, 'pnpm-workspace.yaml'),
      ];
  return [...new Set([
    ...ownPaths.filter((path) => existsSyncImpl(path)),
    ...collectWorkspaceSourcePaths({ repoDir, hostDir, existsSyncImpl, includeShippedFiles: includeRuntimeSupportInputs, excludeGeneratedPluginArtifacts }),
  ])].sort((left, right) => left.localeCompare(right));
}

async function readSourcePathFingerprint({ component, paths, repoDir, identityRepoDir, includeRuntimeSupportInputs, excludeGeneratedPluginArtifacts, inputEntries }) {
  let signature = await readDevReloadWatchChangeSignatureAsync(paths, includeRuntimeSupportInputs ? {
    ignorePath: createRuntimeComponentSourceIgnorePath({ component, sourceMetadata: { repoDir }, excludeGeneratedPluginArtifacts }), portableSymlinks: true,
  } : undefined);
  if (signature && inputEntries) for (const entry of signature.split('\n')) {
    const [path, ...values] = entry.split('\0');
    inputEntries[relative(repoDir, path).replaceAll('\\', '/')] = JSON.stringify(values);
  }
  if (signature && identityRepoDir) signature = signature.split(`${repoDir}/`).join(`${identityRepoDir}/`);
  if (!signature) {
    throw new Error(`[build] ${component} runtime artifact identity has no readable source inputs.`);
  }
  return createHash('sha256')
    .update(`happier:runtime-${component}-source:v1\0`)
    .update(signature)
    .digest('hex');
}

/**
 * This deliberately stays component-local. It reuses the existing package
 * closure and runtime-input readers rather than constructing a repository-wide
 * build graph or reusing whole-checkout git provenance as an invalidator.
 */
export async function readRuntimeComponentSourceFingerprint({
  component,
  sourceMetadata,
  identityRepoDir = process.env.HAPPIER_STACK_RUNTIME_IDENTITY_REPO_DIR,
  includeRuntimeSupportInputs = false,
  excludeGeneratedPluginArtifacts = false,
  inputEntries,
  readDaemonRuntimeInputFreshnessImpl = readHappyCliRuntimeInputFreshness,
  readSourcePathFingerprintImpl = readSourcePathFingerprint,
}) {
  const normalizedComponent = String(component ?? '').trim();
  if (!RUNTIME_COMPONENTS.includes(normalizedComponent)) {
    throw new Error(`[build] unknown runtime artifact component: ${normalizedComponent || '<empty>'}.`);
  }
  const repoDir = String(sourceMetadata?.repoDir ?? '').trim();
  if (!repoDir) throw new Error('[build] runtime artifact identity requires a repository directory.');

  if (normalizedComponent === 'daemon') {
    const freshness = await readDaemonRuntimeInputFreshnessImpl(join(repoDir, 'apps', 'cli'), { identityRepoDir, includeShippedFiles: includeRuntimeSupportInputs, excludeGeneratedPluginArtifacts, inputEntries });
    return normalizeFingerprint(freshness?.fingerprint, 'daemon runtime source identity');
  }
  const paths = resolveRuntimeComponentSourcePaths({
    component: normalizedComponent,
    sourceMetadata,
    includeRuntimeSupportInputs,
    excludeGeneratedPluginArtifacts,
  });
  return await readSourcePathFingerprintImpl({ component: normalizedComponent, paths, repoDir, identityRepoDir, includeRuntimeSupportInputs, excludeGeneratedPluginArtifacts, inputEntries });
}

export async function collectRuntimeComponentSourceFingerprints({
  selection,
  sourceMetadata,
  identityRepoDir = process.env.HAPPIER_STACK_RUNTIME_IDENTITY_REPO_DIR,
  includeRuntimeSupportInputs = false,
  excludeGeneratedPluginArtifacts = false,
  inputEntries,
  readRuntimeComponentSourceFingerprintImpl = readRuntimeComponentSourceFingerprint,
}) {
  const selected = RUNTIME_COMPONENTS.filter(component => Boolean(selection?.components?.[component]));
  const entriesByComponent = selected.map(component => ({
    component,
    componentEntries: inputEntries ? (inputEntries[component] = {}) : undefined,
  }));
  const resolved = await Promise.all(entriesByComponent.map(async ({ component, componentEntries }) => ([
    component,
    await readRuntimeComponentSourceFingerprintImpl({
      component,
      sourceMetadata,
      identityRepoDir,
      includeRuntimeSupportInputs,
      excludeGeneratedPluginArtifacts,
      inputEntries: componentEntries,
    }),
  ])));
  return Object.fromEntries(resolved);
}

export function assertSelectedBuildPrerequisites({
  selection,
  commandProbe = commandExists,
  env = process.env,
}) {
  const needsServerBinary = Boolean(selection?.components?.server);
  const needsDaemonBinary = Boolean(selection?.components?.daemon);
  if (needsServerBinary || needsDaemonBinary) {
    if (!resolveBunCommand({ commandProbe, processEnv: env })) {
      const targetLabel = needsServerBinary && needsDaemonBinary
        ? 'server and daemon'
        : needsServerBinary
          ? 'server'
          : 'daemon';
      throw new Error(`[build] bun is required before starting ${targetLabel} binary artifact builds.`);
    }
  }
  if (needsDaemonBinary) {
    resolvePnpmCommand({ commandProbe });
    if (!commandProbe('go')) {
      throw new Error('[build] Go is required before starting daemon support artifact builds.');
    }
  }
}

export async function collectRuntimeBuildToolchainInputs({
  selection,
  env = process.env,
  commandProbe = commandExists,
  resolveBunCommandImpl = resolveBunCommand,
  resolvePnpmCommandImpl = resolvePnpmCommand,
  runCaptureImpl = runCapture,
  nodeVersion = process.version,
}) {
  const nodeInput = `node=${String(nodeVersion ?? '').trim()}`;
  const needsBun = Boolean(selection?.components?.server || selection?.components?.daemon);
  const needsPnpm = Boolean(selection?.components?.daemon);
  const bunCommand = needsBun ? resolveBunCommandImpl({ commandProbe, processEnv: env }) : null;
  if (needsBun && !bunCommand) {
    throw new Error('[build] bun is required before collecting runtime build toolchain identity.');
  }
  const pnpm = needsPnpm ? resolvePnpmCommandImpl({ commandProbe }) : null;
  const [bunInput, pnpmInput] = await Promise.all([
    needsBun
      ? Promise.resolve(runCaptureImpl(bunCommand, ['--version'], { env, timeoutMs: 10_000 })).then(raw => {
          const bunVersion = String(raw).trim();
          if (!bunVersion) throw new Error('[build] bun returned an empty version while collecting runtime build identity.');
          return `bun=${bunVersion}`;
        })
      : Promise.resolve(null),
    needsPnpm
      ? Promise.resolve(runCaptureImpl(pnpm.cmd, [...pnpm.args, '--version'], { env, timeoutMs: 10_000 })).then(raw => {
          const pnpmVersion = String(raw).trim();
          if (!pnpmVersion) throw new Error('[build] pnpm returned an empty version while collecting runtime build identity.');
          return `pnpm=${pnpmVersion}`;
        })
      : Promise.resolve(null),
  ]);
  return {
    web: selection?.components?.web ? [nodeInput] : [],
    server: selection?.components?.server ? [nodeInput, bunInput] : [],
    daemon: selection?.components?.daemon ? [nodeInput, bunInput, pnpmInput] : [],
  };
}

export function createRuntimeArtifactFingerprint({
  component,
  sourceMetadata,
  componentSourceFingerprint,
  toolchainInputs = [],
  supportArtifactFingerprint = '',
  stalePackages = [],
  env = process.env,
  platform = process.platform,
  arch = process.arch,
}) {
  const normalizedComponent = String(component ?? '').trim();
  if (!RUNTIME_COMPONENTS.includes(normalizedComponent)) {
    throw new Error(`[build] unknown runtime artifact component: ${normalizedComponent || '<empty>'}.`);
  }
  const buildInputs = [
    'runtimeArtifactRecipe=v2',
    `source=${normalizeFingerprint(componentSourceFingerprint, `${normalizedComponent} runtime source identity`)}`,
    ...(normalizedComponent === 'web' ? [`platform=${platform}`, `arch=${arch}`] : []),
    ...toolchainInputs.filter(Boolean),
  ];
  if (stalePackages.length) buildInputs.push(`qaLastGreen=${JSON.stringify(stalePackages
    .map(({ packageName, outputIdentity }) => ({ packageName, outputIdentity }))
    .sort((a, b) => a.packageName.localeCompare(b.packageName)))}`);
  if (normalizedComponent === 'server') {
    const defaultServerExternals = SERVER_BINARY_DEFAULT_EXTERNALS.join(',');
    buildInputs.push(
      `serverComponent=${String(sourceMetadata?.serverComponent ?? '').trim()}`,
      `dbProvider=${String(sourceMetadata?.dbProvider ?? '').trim()}`,
      `bunExternals=${String(env.HAPPIER_SERVER_BUN_EXTERNALS ?? defaultServerExternals).trim() || defaultServerExternals}`,
      `platform=${platform}`,
      `arch=${arch}`,
      `support=${normalizeFingerprint(supportArtifactFingerprint, 'server runtime support identity')}`,
    );
  }
  if (normalizedComponent === 'daemon') {
    buildInputs.push(
      `bunExternals=${String(env.HAPPIER_CLI_BUN_EXTERNALS ?? '').trim()}`,
      `platform=${platform}`,
      `arch=${arch}`,
      `support=${normalizeFingerprint(supportArtifactFingerprint, 'daemon runtime support identity')}`,
    );
  }
  return createRuntimeFingerprint({
    components: [normalizedComponent],
    buildInputs,
  });
}
