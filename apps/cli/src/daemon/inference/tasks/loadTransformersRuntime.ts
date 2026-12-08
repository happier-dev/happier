import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { INSTALLABLE_KEYS } from '@happier-dev/protocol/installables/keys';

import { resolveCliRuntimeAssetPath } from '@/packagedRuntime/assets/resolveCliRuntimeAssetPath';

import {
  createInferenceRuntimeLoader,
  readInferenceRuntimeModuleFieldWithRecoverableRetry,
  type InferenceRuntimeModule,
} from '../inferenceRuntimeLoader';

function importExternalRuntime(url: string): Promise<typeof import('@huggingface/transformers')> {
  return import(/* @vite-ignore */ url);
}

export function loadTransformersRuntime(runtimePath: string): Promise<typeof import('@huggingface/transformers')> {
  return importExternalRuntime(pathToFileURL(runtimePath).href);
}

export type TransformersModule = InferenceRuntimeModule & {
  env?: unknown;
  pipeline?: unknown;
};

export type ImportTransformersModuleDependencies = Readonly<{
  packageImport: () => Promise<TransformersModule>;
  runtimeImport: (moduleUrl: string) => Promise<TransformersModule>;
  runtimeAssetExists: (path: string) => boolean;
}>;

function isTransformersModuleResolutionFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (message.includes("Cannot find module '@huggingface/transformers'") || message.includes("Cannot find package '@huggingface/transformers'")) {
    return true;
  }

  return (
    message.includes('Cannot find package') &&
    message.includes('/@huggingface/transformers/dist/transformers.node.mjs')
  );
}

function isRecoverableTransformersRuntimeFailure(error: unknown): boolean {
  if (isTransformersModuleResolutionFailure(error)) {
    return true;
  }

  const message = error instanceof Error ? error.message : String(error ?? '');
  return (
    message.includes("Cannot access 'env' before initialization") ||
    message.includes("Cannot access 'pipeline' before initialization")
  );
}

function resolveRuntimeTransformersImportUrls(runtimeAssetExists: (path: string) => boolean): string[] {
  return [
    resolveCliRuntimeAssetPath('scripts', 'runtime', 'loadTransformersFromRuntime.mjs'),
    resolveCliRuntimeAssetPath('node_modules', '@huggingface', 'transformers', 'dist', 'transformers.node.mjs'),
  ]
    .filter(runtimeAssetExists)
    .map((candidate) => pathToFileURL(candidate).href);
}

export function loadTransformersRuntimeWithFallback<T>(
  consumeModule: (mod: TransformersModule) => Promise<T>,
  deps?: Partial<ImportTransformersModuleDependencies>,
): Promise<T> {
  const packageImport = deps?.packageImport ?? (async () => await import('@huggingface/transformers'));
  const runtimeImport = deps?.runtimeImport ?? importExternalRuntime;
  const runtimeAssetExists = deps?.runtimeAssetExists ?? existsSync;
  const runtimeImportUrls = resolveRuntimeTransformersImportUrls(runtimeAssetExists);

  return createInferenceRuntimeLoader<T>({
    resolveCandidates: () => [
      async () => await consumeModule(await packageImport()),
      ...runtimeImportUrls.map((moduleUrl) => async () =>
        await consumeModule(await runtimeImport(moduleUrl))),
    ],
    isRecoverableLoadError: isRecoverableTransformersRuntimeFailure,
    onRecoverableExhaustion: async () => {
      const { ensureOptionalRuntime } = await import('@/packagedRuntime/installables/optionalRuntimes');
      const managedModule = await ensureOptionalRuntime(INSTALLABLE_KEYS.LOCAL_EMBEDDINGS);
      return await consumeModule(await runtimeImport(pathToFileURL(managedModule).href));
    },
  }).load('huggingface-transformers');
}

export async function importTransformersModuleWithFallback(
  deps?: Partial<ImportTransformersModuleDependencies>,
): Promise<TransformersModule> {
  return await loadTransformersRuntimeWithFallback(async (mod) => mod, deps);
}

export async function readTransformersModuleFieldWithRecoverableRetry<T>(
  mod: TransformersModule,
  field: 'env' | 'pipeline',
): Promise<Readonly<{ value: T | null; error: unknown | null }>> {
  return await readInferenceRuntimeModuleFieldWithRecoverableRetry<T>({
    mod,
    field,
    isRecoverableRuntimeError: isRecoverableTransformersRuntimeFailure,
  });
}
