import { BACKGROUND_REMOVAL_TRANSFORMERS_LAYOUT_V1 } from './artifactRolesV1.js';
import { createTransformersModelPackCatalogEntry } from './transformersCatalogEntry.js';

export const BIREFNET_LITE_MODEL_PACK_ID = 'birefnet-lite-512-fp16';
export const BIREFNET_GENERAL_MODEL_PACK_ID = 'birefnet-general-512-fp16';

const liteSource = 'https://huggingface.co/shozebDev/birefnet-lite-512-onnx/resolve/a1ef059c89d8982b4b5f801915024d8e2d55ea87';
const generalSource = 'https://huggingface.co/onnx-community/BiRefNet_512x512-ONNX/resolve/b0b30aff33d009f6bcd7dacdc3cdcf2f8f42175b';
const { model: modelPath, config: configPath, processor: processorPath } = BACKGROUND_REMOVAL_TRANSFORMERS_LAYOUT_V1;
const runtimeArtifacts = {
  model: { type: 'file', path: modelPath },
  config: { type: 'file', path: configPath },
  processor: { type: 'file', path: processorPath },
} as const;

// General's processor metadata exactly matches the 512 × 512 Lite input.
const processorFile = {
  path: processorPath,
  url: `${generalSource}/${processorPath}`,
  sizeBytes: 389,
  sha256: 'a79663b311d8404dfb329f7b45bc9f970a0c155aeedae8ac15b6b77d76789613',
};

export const BUILTIN_BACKGROUND_REMOVAL_PACKS = [
  createTransformersModelPackCatalogEntry({
    packId: BIREFNET_LITE_MODEL_PACK_ID,
    model: 'birefnet-lite-512',
    displayName: 'BiRefNet Lite',
    task: 'background-removal',
    defaultFor: 'transformers_onnx',
    version: '1.0.0',
    runtimeArtifacts,
    license: { id: 'MIT', title: 'MIT License', url: `${liteSource}/README.md`, requiresAcceptance: false },
    files: [
      {
        path: modelPath,
        url: `${liteSource}/${modelPath}`,
        sizeBytes: 98_451_949,
        sha256: 'cdcc278ab17011c8507c83f368935527a7cde826dec4dff7f3dc6e18474f4a81',
      },
      {
        path: configPath,
        url: `${liteSource}/${configPath}`,
        sizeBytes: 81,
        sha256: '50acd2d700ee3d5facdcf3aab2312bb586372726dce8bdd5741bdae0ca6eb84f',
      },
      processorFile,
    ],
  }),
  createTransformersModelPackCatalogEntry({
    packId: BIREFNET_GENERAL_MODEL_PACK_ID,
    model: 'birefnet-general-512',
    displayName: 'BiRefNet General',
    task: 'background-removal',
    version: '1.0.0',
    runtimeArtifacts,
    license: { id: 'MIT', title: 'MIT License', url: `${generalSource}/README.md`, requiresAcceptance: false },
    files: [
      {
        path: modelPath,
        url: `${generalSource}/${modelPath}`,
        sizeBytes: 473_498_113,
        sha256: '1b254749feb1edf83667a4c9da710cc1962a1980b8d0b2f4432100278c9ac0af',
      },
      {
        path: configPath,
        url: `${generalSource}/${configPath}`,
        sizeBytes: 30,
        sha256: '88b20240c9078cf9cc3843dc7d69a42d274b8c242de56a3b2a41ef9995cb93bf',
      },
      processorFile,
    ],
  }),
] as const;
