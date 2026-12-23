import { join } from 'node:path';

import { hashModelPackManifest } from '@happier-dev/model-packs';
import { getModelPackCatalogEntry } from '@happier-dev/protocol/modelPacks/catalog';
import { parseModelPackManifest } from '@happier-dev/protocol/modelPacks/manifest';
import { resolveVoiceModelPackArtifactsV1 } from '@happier-dev/protocol/modelPacks/artifactRolesV1';
import type { ModelPackManifest, ModelPackRuntimeFamily, VoiceModelPackRuntimeV1, VoiceModelPackSupportArtifactV1 } from '@happier-dev/protocol';

import { createVoiceInferenceError } from '../voiceInferenceWorker.shared';

export type DaemonVoiceRuntimePackAdapter =
  | Readonly<{
      runtimeFamily: 'sherpa_zipformer_streaming';
      files: Readonly<{
        encoder: string;
        decoder: string;
        joiner: string;
        tokens: string;
      }>;
    }>
  | Readonly<{
      runtimeFamily: 'sherpa_parakeet_offline';
      files: Readonly<{
        encoder: string;
        decoder: string;
        joiner: string;
        tokens: string;
      }>;
    }>
  | Readonly<{
      runtimeFamily: 'sherpa_kokoro_offline';
      files: Readonly<{
        model: string;
        voices: string;
        tokens: string;
        dataDir: string;
      }>;
    }>;

export type DaemonVoiceRuntimeFamilyCapabilities = Readonly<Partial<
  Record<ModelPackRuntimeFamily, Readonly<{ abiVersion: number }>>
>>;

const SUPPORTED_RUNTIME_FAMILY_CAPABILITIES: DaemonVoiceRuntimeFamilyCapabilities = Object.freeze({
  transformers_onnx: Object.freeze({ abiVersion: 1 }),
  sherpa_zipformer_streaming: Object.freeze({ abiVersion: 1 }),
  sherpa_kokoro_offline: Object.freeze({ abiVersion: 1 }),
  sherpa_parakeet_offline: Object.freeze({ abiVersion: 1 }),
});

export function isDaemonVoiceRuntimeFamilySupported(runtimeFamily: ModelPackRuntimeFamily): boolean {
  return Object.hasOwn(SUPPORTED_RUNTIME_FAMILY_CAPABILITIES, runtimeFamily);
}

/**
 * The daemon runtime registry is the single owner of the runtime families and
 * ABI versions it can truthfully advertise to public model-pack projection.
 */
export function resolveDaemonVoiceRuntimeFamilyCapabilities(): DaemonVoiceRuntimeFamilyCapabilities {
  return SUPPORTED_RUNTIME_FAMILY_CAPABILITIES;
}

/**
 * Assert that downloaded metadata can actually satisfy the selected packaged
 * runtime adapter. Runtime-family support alone is insufficient: accepting a
 * same-id manifest with another kind or without the adapter's declared
 * files would record an unusable pack as successfully installed.
 */
export function assertDaemonVoiceRuntimeManifestCompatible(
  packId: string,
  manifest: ModelPackManifest,
): void {
  const entry = getModelPackCatalogEntry(packId);
  if (!entry) {
    throw createVoiceInferenceError('internal_error', 'voice_inference_model_pack_manifest_incompatible');
  }
  if (
    !isDaemonVoiceRuntimeFamilySupported(entry.runtimeFamily)
    || manifest.packId !== entry.packId
    || manifest.kind !== entry.kind
  ) {
    throw createVoiceInferenceError('internal_error', 'voice_inference_model_pack_manifest_incompatible');
  }

  try {
    if (entry.runtimeFamily === 'transformers_onnx') {
      if (hashModelPackManifest(manifest) !== hashModelPackManifest(parseModelPackManifest(entry.manifest))) throw new Error('inference_model_manifest_mismatch');
      return;
    }
    if (entry.runtimeFamily === 'sherpa_kokoro_offline') {
      resolveVoiceModelPackArtifactsV1({
        family: entry.runtimeFamily,
        artifacts: entry.runtimeArtifacts,
      }, manifest.files, entry.supportArtifacts);
    } else {
      resolveVoiceModelPackArtifactsV1({
        family: entry.runtimeFamily,
        artifacts: entry.runtimeArtifacts,
      }, manifest.files, entry.supportArtifacts);
    }
  } catch {
    throw createVoiceInferenceError('internal_error', 'voice_inference_model_pack_manifest_incompatible');
  }
}

/**
 * Resolve the daemon's executable adapter from the catalog's declared family
 * and semantic artifact roles. This is the sole packaged-daemon family
 * registry used by both installability projection and runtime loading.
 */
export function resolveDaemonVoiceRuntimePackAdapter(
  packId: string,
  packDir: string,
  manifest: Pick<ModelPackManifest, 'files'>,
  runtimeDescriptor?: VoiceModelPackRuntimeV1 | null,
  supportArtifacts?: readonly VoiceModelPackSupportArtifactV1[],
): DaemonVoiceRuntimePackAdapter | null {
  const entry = getModelPackCatalogEntry(packId);
  const runtime = runtimeDescriptor ?? (entry
    ? { family: entry.runtimeFamily, artifacts: entry.runtimeArtifacts }
    : null);
  if (runtime?.family === 'transformers_onnx') return null;
  const declaredSupportArtifacts = runtimeDescriptor ? supportArtifacts : entry?.supportArtifacts;
  if (!runtime || !isDaemonVoiceRuntimeFamilySupported(runtime.family)) {
    return null;
  }

  let resolved: ReturnType<typeof resolveVoiceModelPackArtifactsV1>;
  try {
    resolved = runtimeDescriptor
      ? resolveVoiceModelPackArtifactsV1(runtimeDescriptor, manifest.files, declaredSupportArtifacts)
      : entry?.runtimeFamily === 'sherpa_kokoro_offline'
        ? resolveVoiceModelPackArtifactsV1({
            family: entry.runtimeFamily,
            artifacts: entry.runtimeArtifacts,
          }, manifest.files, declaredSupportArtifacts)
        : entry && entry.runtimeFamily !== 'transformers_onnx'
          ? resolveVoiceModelPackArtifactsV1({
              family: entry.runtimeFamily,
              artifacts: entry.runtimeArtifacts,
            }, manifest.files, declaredSupportArtifacts)
          : (() => { throw new Error('voice_model_pack_runtime_missing'); })();
  } catch {
    return null;
  }

  if (
    runtime.family === 'sherpa_zipformer_streaming'
    || runtime.family === 'sherpa_parakeet_offline'
  ) {
    if (resolved.family === 'sherpa_kokoro_offline' || resolved.family === 'transformers_onnx') {
      return null;
    }
    return {
      runtimeFamily: runtime.family,
      files: {
        encoder: join(packDir, resolved.files.encoder),
        decoder: join(packDir, resolved.files.decoder),
        joiner: join(packDir, resolved.files.joiner),
        tokens: join(packDir, resolved.files.tokens),
      },
    };
  }

  if (runtime.family !== 'sherpa_kokoro_offline') {
    return null;
  }

  if (resolved.family !== 'sherpa_kokoro_offline') {
    return null;
  }
  return {
    runtimeFamily: runtime.family,
    files: {
      model: join(packDir, resolved.files.model),
      voices: join(packDir, resolved.files.voices),
      tokens: join(packDir, resolved.files.tokens),
      dataDir: join(packDir, resolved.files.dataDir),
    },
  };
}
