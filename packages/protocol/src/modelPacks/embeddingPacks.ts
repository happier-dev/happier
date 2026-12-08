import { getMemoryEmbeddingsProfileMetadata } from '../memory/memoryEmbeddingsProfiles.js';
import type { MemoryEmbeddingsPresetId } from '../memory/memorySettings.js';
import { createTransformersModelPackCatalogEntry } from './transformersCatalogEntry.js';

const ARTIFACTS = {
  model: { type: 'file', path: 'onnx/model.onnx' },
  config: { type: 'file', path: 'config.json' },
  tokenizer: { type: 'file', path: 'tokenizer.json' },
  tokenizerConfig: { type: 'file', path: 'tokenizer_config.json' },
} as const;

type ArtifactKey = keyof typeof ARTIFACTS;

function createMemoryEmbeddingPack(params: Readonly<{
  presetId: MemoryEmbeddingsPresetId;
  packId: string;
  displayName: string;
  revision: string;
  files: Readonly<Record<ArtifactKey, readonly [sizeBytes: number, sha256: string]>>;
}>) {
  const { config } = getMemoryEmbeddingsProfileMetadata(params.presetId);
  const origin = `https://huggingface.co/${config.modelId}/resolve/${params.revision}`;
  return createTransformersModelPackCatalogEntry({
    packId: params.packId,
    model: config.modelId,
    displayName: params.displayName,
    task: 'feature-extraction',
    version: '1.0.0',
    runtimeArtifacts: ARTIFACTS,
    files: (Object.keys(ARTIFACTS) as ArtifactKey[]).map(key => {
      const { path } = ARTIFACTS[key];
      const [sizeBytes, sha256] = params.files[key];
      return { path, url: `${origin}/${path}`, sizeBytes, sha256 };
    }),
    license: {
      id: 'Apache-2.0',
      title: 'Apache License 2.0',
      url: 'https://www.apache.org/licenses/LICENSE-2.0',
      requiresAcceptance: false,
    },
  });
}

// Node CPU inference in Transformers.js 3.8.1 used fp32 for these presets.
// Pin the matching ONNX variant together with its config and tokenizer files.
export const BUILTIN_MEMORY_EMBEDDING_PACKS = {
  balanced: createMemoryEmbeddingPack({
    presetId: 'balanced',
    packId: 'memory-embeddings-minilm-v1',
    displayName: 'All-MiniLM-L6-v2',
    revision: '751bff37182d3f1213fa05d7196b954e230abad9',
    files: {
      model: [90_387_606, '759c3cd2b7fe7e93933ad23c4c9181b7396442a2ed746ec7c1d46192c469c46e'],
      config: [650, '7135149f7cffa1a573466c6e4d8423ed73b62fd2332c575bf738a0d033f70df7'],
      tokenizer: [711_661, 'da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0'],
      tokenizerConfig: [366, '9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3'],
    },
  }),
  long_context: createMemoryEmbeddingPack({
    presetId: 'long_context',
    packId: 'memory-embeddings-jina-v2-small-v1',
    displayName: 'Jina Embeddings v2 Small',
    revision: '523cadcb9c2e71c7153fc46016e1fe79acb4f58f',
    files: {
      model: [129_799_236, '8daf59cab0f24c7e0231a1e3ff9c348a97f6662e9a763dd4f15d2ca2f1614e05'],
      config: [1_150, '7472dfdbfafa39df639cc5e8a23a15f2bd7d26adfde3eb2d6da3612435c39f8e'],
      tokenizer: [711_573, 'e9f999ac74497843ed9f4303246a8f43d9f100ee8aab8e133667903f447ceb48'],
      tokenizerConfig: [367, '63d41f24b6076d8f189a9f6e7017655a8596f4f536a06bac5cc4da2c79f2b49d'],
    },
  }),
  quality: createMemoryEmbeddingPack({
    presetId: 'quality',
    packId: 'memory-embeddings-gte-modernbert-v1',
    displayName: 'GTE ModernBERT Base',
    revision: 'e7f32e3c00f91d699e8c43b53106206bcc72bb22',
    files: {
      model: [596_392_315, '947f31df7effaeec4edb57c50e4ed7e0f2034d9336063f92615b92e3e0d24d78'],
      config: [1_184, '8ba54dc3d35d7194f5178a4194b649f146753e02dabd22bdca5c5cbac15069ed'],
      tokenizer: [3_583_228, '6c8aaa9a542084f2457eab775d4eeb51f92a70c0fd9de28d5edb0ddec3c08d30'],
      tokenizerConfig: [20_867, '9654072f7c873161814043cf08cb5ed72f71d0b935abcd4e267935cb34352c21'],
    },
  }),
} satisfies Record<MemoryEmbeddingsPresetId, ReturnType<typeof createMemoryEmbeddingPack>>;
