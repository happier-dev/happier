import type { OperationalMemoryEmbeddingsSettings } from '@/daemon/memory/resolveOperationalMemoryEmbeddingsSettings';
import { logger } from '@/ui/logger';

import type { MemoryEmbeddingPackAcquisition, MemoryIndexerHost } from '../../memoryIndexerBoundary';
import { createLocalTransformersEmbeddingsProvider, MissingMemoryEmbeddingPackFileError } from './createLocalTransformersEmbeddingsProvider';
import { createOpenAiCompatibleEmbeddingsProvider } from './createOpenAiCompatibleEmbeddingsProvider';
import type { EmbeddingsProviderResolution } from './embeddingsProviderTypes';

function hasRequiredProviderConfig(
  providerConfig: NonNullable<OperationalMemoryEmbeddingsSettings['providerConfig']>,
): boolean {
  if (providerConfig.kind === 'local_transformers') {
    return String(providerConfig.modelId ?? '').trim().length > 0;
  }

  return (
    String(providerConfig.baseUrl ?? '').trim().length > 0 &&
    String(providerConfig.model ?? '').trim().length > 0 &&
    (
      String(providerConfig.apiKey?.value ?? '').trim().length > 0 ||
      String(providerConfig.apiKey?.encryptedValue?.c ?? '').trim().length > 0
    )
  );
}

export async function resolveEmbeddingsProvider(params: Readonly<{
  settings: OperationalMemoryEmbeddingsSettings | null;
  cacheDir: string;
  settingsSecretsReadKeys?: ReadonlyArray<Uint8Array | null | undefined>;
  acquireEmbeddingPack?: MemoryIndexerHost['acquireEmbeddingPack'];
  reportMissingEmbeddingPack?: MemoryIndexerHost['reportMissingEmbeddingPack'];
  signal?: AbortSignal;
}>): Promise<EmbeddingsProviderResolution> {
  const settings = params.settings;
  const unavailable = {
    provider: null,
    mode: settings?.mode ?? 'disabled',
    presetId: settings?.presetId ?? null,
    providerKind: settings?.providerKind ?? null,
    modelId: settings?.modelId ?? null,
    runtimeState: 'unavailable',
    usingFallback: false,
    lastError: null,
  } as const;
  const config = settings?.providerConfig;
  if (!settings?.enabled || !config || !hasRequiredProviderConfig(config)) return unavailable;

  const presetId = settings.mode === 'preset' ? settings.presetId : null;
  const { signal } = params;
  let pack: MemoryEmbeddingPackAcquisition | undefined;
  try {
    signal?.throwIfAborted();
    if (presetId) pack = await params.acquireEmbeddingPack?.(presetId, signal);
    signal?.throwIfAborted();
    if (settings.mode === 'preset' && !pack?.ok) {
      return { ...unavailable, usingFallback: true, lastError: pack?.code ?? 'memory_embedding_pack_unavailable' };
    }
    const provider = config.kind === 'local_transformers'
      ? await createLocalTransformersEmbeddingsProvider({ config, cacheDir: params.cacheDir, ...(pack?.ok ? { pack } : {}) })
      : await createOpenAiCompatibleEmbeddingsProvider({ config, settingsSecretsReadKeys: params.settingsSecretsReadKeys ?? [] });
    signal?.throwIfAborted();
    return { ...unavailable, provider, runtimeState: 'ready' };
  } catch (error) {
    if (signal?.aborted) return { ...unavailable, usingFallback: true, lastError: 'cancelled' };
    if (error instanceof MissingMemoryEmbeddingPackFileError && presetId && pack?.ok) {
      await params.reportMissingEmbeddingPack?.({ presetId, modelIdentity: pack.modelIdentity, filePath: error.filePath }, signal)
        .catch((reportError: unknown) => {
          if (!signal?.aborted) logger.warnLocalFile('inference_install_rejection_write_failed',
            reportError instanceof Error ? reportError.name : 'unknown');
        });
      return { ...unavailable, usingFallback: true, lastError: signal?.aborted ? 'cancelled' : error.message };
    }
    const message = error instanceof Error ? error.message : String(error);
    logger.warn('[memoryWorker] Embeddings unavailable; using keyword-search fallback', {
      providerKind: settings.providerKind, modelId: settings.modelId, message,
    });
    return { ...unavailable, runtimeState: 'error', usingFallback: true, lastError: message };
  }
}
