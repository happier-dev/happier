import type { OperationalMemoryEmbeddingsSettings } from '@/daemon/memory/resolveOperationalMemoryEmbeddingsSettings';
import { logger } from '@/ui/logger';

import type { MemoryIndexerHost } from '../../memoryIndexerBoundary';
import { createLocalTransformersEmbeddingsProvider } from './createLocalTransformersEmbeddingsProvider';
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

  try {
    const pack = settings.mode === 'preset' && settings.presetId && params.acquireEmbeddingPack
      ? await params.acquireEmbeddingPack(settings.presetId)
      : undefined;
    if (settings.mode === 'preset' && !pack?.ok) {
      return { ...unavailable, usingFallback: true, lastError: pack?.code ?? 'memory_embedding_pack_unavailable' };
    }
    const provider = config.kind === 'local_transformers'
      ? await createLocalTransformersEmbeddingsProvider({ config, cacheDir: params.cacheDir, ...(pack?.ok ? { pack } : {}) })
      : await createOpenAiCompatibleEmbeddingsProvider({ config, settingsSecretsReadKeys: params.settingsSecretsReadKeys ?? [] });
    return { ...unavailable, provider, runtimeState: 'ready' };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn('[memoryWorker] Embeddings unavailable; using keyword-search fallback', {
      providerKind: settings.providerKind, modelId: settings.modelId, message,
    });
    return { ...unavailable, runtimeState: 'error', usingFallback: true, lastError: message };
  }
}
