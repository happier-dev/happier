import type { MemoryEmbeddingsLocalTransformersConfig } from '@happier-dev/protocol';

import {
  loadTransformersRuntime,
  loadTransformersRuntimeWithFallback,
  readTransformersModuleFieldWithRecoverableRetry,
  type ImportTransformersModuleDependencies,
  type TransformersModule,
} from '@/daemon/inference/tasks/loadTransformersRuntime';

import type { EmbeddingsProvider } from './embeddingsProviderTypes';
import { tensorToVectors, type FeatureExtractionTensorLike } from './tensorToVectors';
import type { MemoryEmbeddingPackAcquisition } from '../../memoryIndexerBoundary';

type FeatureExtractionPipeline = (
  text: string | string[],
  options?: { pooling: 'mean'; normalize: boolean },
) => Promise<FeatureExtractionTensorLike>;

function applyCacheDir(env: unknown, cacheDir: string): void {
  if (!env || typeof env !== 'object' || !cacheDir.trim()) return;
  (env as { cacheDir?: string }).cacheDir = cacheDir;
}

async function createFeatureExtractionPipelineFromModule(params: Readonly<{
  mod: TransformersModule;
  modelId: string;
  cacheDir: string;
}>): Promise<FeatureExtractionPipeline> {
  const { value: env, error: envAccessError } = await readTransformersModuleFieldWithRecoverableRetry<unknown>(params.mod, 'env');
  applyCacheDir(env, params.cacheDir);
  const { value: pipeline, error: pipelineAccessError } = await readTransformersModuleFieldWithRecoverableRetry<(
    task: 'feature-extraction', modelId: string,
  ) => Promise<FeatureExtractionPipeline>>(params.mod, 'pipeline');
  if (typeof pipeline !== 'function') {
    if (pipelineAccessError) {
      throw pipelineAccessError;
    }
    throw new Error('transformers pipeline is unavailable');
  }
  try {
    return await pipeline('feature-extraction', params.modelId);
  } catch (error) {
    throw envAccessError ?? error;
  }
}

export async function createFeatureExtractionPipelineWithFallback(params: Readonly<{
  modelId: string;
  cacheDir: string;
}> & Partial<ImportTransformersModuleDependencies>): Promise<FeatureExtractionPipeline> {
  return await loadTransformersRuntimeWithFallback(
    async (mod) => await createFeatureExtractionPipelineFromModule({
      mod,
      modelId: params.modelId,
      cacheDir: params.cacheDir,
    }),
    params,
  );
}

function applyPrefix(text: string, prefix: string | null | undefined): string {
  const trimmed = String(text ?? '').trim();
  const normalizedPrefix = typeof prefix === 'string' ? prefix.trim() : '';
  if (!normalizedPrefix) return trimmed;
  return `${normalizedPrefix}${trimmed}`;
}

export async function createLocalTransformersEmbeddingsProvider(params: Readonly<{
  config: MemoryEmbeddingsLocalTransformersConfig;
  cacheDir: string;
  pack?: Extract<MemoryEmbeddingPackAcquisition, { ok: true }>;
}>): Promise<EmbeddingsProvider> {
  const { config, cacheDir, pack } = params;
  const extractor: FeatureExtractionPipeline = pack
    ? await (await loadTransformersRuntime(pack.runtimePath)).pipeline('feature-extraction', pack.localPath, {
      // The file cache is checked even with local_files_only.
      cache_dir: pack.localPath,
      dtype: 'fp32',
      local_files_only: true,
    })
    : await createFeatureExtractionPipelineWithFallback({ modelId: config.modelId, cacheDir });

  return {
    providerKind: 'local_transformers',
    modelId: pack?.modelIdentity ?? config.modelId,
    embedDocuments: async (texts, signal) => {
      signal?.throwIfAborted();
      const clean = texts.map((text) => applyPrefix(text, config.documentPrefix));
      if (clean.length === 0) return [];
      const out = await extractor(clean, { pooling: 'mean', normalize: true });
      signal?.throwIfAborted();
      return await tensorToVectors(out, clean.length);
    },
    embedQuery: async (text, signal) => {
      signal?.throwIfAborted();
      const out = await extractor(applyPrefix(text, config.queryPrefix), { pooling: 'mean', normalize: true });
      signal?.throwIfAborted();
      const rows = await tensorToVectors(out, 1);
      if (!rows[0]) throw new Error('No embedding produced');
      return rows[0];
    },
  };
}
