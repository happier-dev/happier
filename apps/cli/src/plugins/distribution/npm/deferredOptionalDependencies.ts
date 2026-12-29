import { mkdir, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

import { isNetworkConnectionErrorCode, readNormalizedConnectionErrorCode } from '@/api/client/classifyServerEndpointError';
import { PUBLIC_NPM_REGISTRY_ORIGIN_V1 } from '@happier-dev/protocol/marketplace/communityNpmDiscoveryV1';
import { PluginError } from '@happier-dev/plugin-sdk';

import { extractPortableTarGzipArchive } from '../archive/extract';
import { downloadResolvedNpmArtifact } from './download';
import { createNpmRegistryHttpsClient } from './httpsClient';
import { normalizeNpmArtifactSelector, normalizeNpmPackageName } from './normalize';

const targetSchema = z.string().regex(/^[a-z0-9]+-[a-z0-9]+(?:-musl)?$/u);
const dependencySchema = z.strictObject({
  name: z.string().refine((value) => {
    try { return normalizeNpmPackageName(value) === value; } catch { return false; }
  }),
  version: z.string().refine((value) => {
    try {
      const selector = normalizeNpmArtifactSelector(value);
      return selector.kind === 'exact' && selector.value === value;
    } catch { return false; }
  }),
  integrity: z.string().regex(/^sha512-[A-Za-z0-9+/]{86}==$/u),
});
const dependenciesSchema = z.record(targetSchema, dependencySchema);
type DeferredDependencies = Readonly<z.infer<typeof dependenciesSchema>>;

export async function readDeferredOptionalDependencies(root: string): Promise<DeferredDependencies | undefined> {
  const packageJson = await readFile(join(root, 'package.json'), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  const raw: unknown = packageJson === null ? undefined : JSON.parse(packageJson)?.happier?.deferredOptionalDependencies;
  if (raw === undefined) return undefined;
  const parsed = dependenciesSchema.safeParse(raw);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    throw new Error('Invalid deferred optional npm dependencies in plugin package.json');
  }
  return parsed.data;
}

export function selectDeferredOptionalDependency(
  dependencies: DeferredDependencies,
  target: Readonly<{ platform: NodeJS.Platform; arch: string; musl?: boolean }>,
): z.infer<typeof dependencySchema> | undefined {
  const suffix = target.platform === 'linux' && target.musl ? '-musl' : '';
  return dependencies[`${target.platform}-${target.arch}${suffix}`];
}

function usesMusl(): boolean {
  const report: unknown = process.report.getReport();
  return !z.object({ header: z.object({ glibcVersionRuntime: z.string().min(1) }) }).safeParse(report).success;
}

export async function materializeDeferredOptionalDependency(input: Readonly<{
  root: string;
  operationRoot: string;
  signal?: AbortSignal;
}>): Promise<void> {
  const dependencies = await readDeferredOptionalDependencies(input.root);
  if (!dependencies) return;
  const { platform, arch } = process;
  const dependency = selectDeferredOptionalDependency(dependencies, { platform, arch, musl: platform === 'linux' && usesMusl() });
  if (!dependency) {
    throw new PluginError({ code: 'plugin_change_preparation_failed', message: 'This plugin has no native dependency for this Machine.' });
  }
  const registryOrigin = PUBLIC_NPM_REGISTRY_ORIGIN_V1;
  const tarballName = dependency.name.split('/').at(-1);
  const tarballUrl = new URL(`/${dependency.name}/-/${tarballName}-${dependency.version}.tgz`, registryOrigin).href;
  const destinationPath = join(input.operationRoot, 'native-dependency.tgz');
  const client = createNpmRegistryHttpsClient({ registryOrigin });
  const download = await downloadResolvedNpmArtifact({
    resolved: {
      registryOrigin,
      packageName: dependency.name,
      version: dependency.version,
      integrity: dependency.integrity,
      tarballUrl,
      versionMetadata: {},
      signatures: [],
    },
    destinationPath,
    client,
    signal: input.signal,
  }).catch((error: unknown) => {
    input.signal?.throwIfAborted();
    if (isNetworkConnectionErrorCode(readNormalizedConnectionErrorCode(error))) {
      throw new PluginError({
        code: 'plugin_change_preparation_failed',
        message: 'Could not download the plugin’s native dependency. Connect this Machine to the internet and retry the install.',
      });
    }
    throw error;
  });

  // This is the same npm tarball extraction and SRI admission used for the plugin.
  const extracted = await extractPortableTarGzipArchive({
    archivePath: destinationPath,
    expectedArchiveBytes: download.byteLength,
    expectedIntegrity: dependency.integrity,
    stagingParentPath: input.operationRoot,
    stripRootDirectory: 'package',
    signal: input.signal,
  });
  const identity = JSON.parse(await readFile(join(extracted.rootPath, 'package.json'), 'utf8'));
  if (identity?.name !== dependency.name || identity?.version !== dependency.version) {
    throw new Error('Downloaded native npm dependency does not match the pinned package identity');
  }
  const parts = dependency.name.split('/');
  const nodeModules = join(input.root, 'node_modules');
  await mkdir(join(nodeModules, ...parts.slice(0, -1)), { recursive: true });
  input.signal?.throwIfAborted();
  await rename(extracted.rootPath, join(nodeModules, ...parts));
}
