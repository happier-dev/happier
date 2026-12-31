import { resolveCanonicalModelPackId } from '@happier-dev/protocol/modelPacks/catalog';
import type { DaemonVoiceInferenceModelStatus } from '@happier-dev/protocol/daemon/voiceInference';
import type { VoiceLocalTtsSettings } from '@/sync/domains/settings/voiceLocalTtsSettings';
import { DaemonVoiceInferenceClient } from '@/voice/runtime/daemonInference/DaemonVoiceInferenceClient';
import { resolveDaemonVoiceInferenceExecution } from '@/voice/runtime/daemonInference/daemonVoiceInferencePolicy';
import { captureDaemonVoiceModelCatalogObservation } from '@/voice/settings/panels/modelCatalog/daemonVoiceModelCatalogObservation';
import { resolveDaemonTtsVoiceSelection } from '@/voice/settings/panels/localTts/resolveDaemonTtsVoiceSelection';
import { resolveKokoroDaemonTtsPackId } from './resolveKokoroDaemonTtsPackId';
import { readInstalledKokoroVoiceSelection } from './readInstalledKokoroVoices';

function hasUsableObservedDaemonTtsPack(
  statuses: readonly DaemonVoiceInferenceModelStatus[],
  packId: string,
): boolean {
  const canonicalPackId = resolveCanonicalModelPackId(packId);
  return statuses.some((status) => (
    status.kind === 'tts_sherpa'
    && resolveCanonicalModelPackId(status.packId) === canonicalPackId
    && status.installState === 'installed'
    && Array.isArray(status.voices)
    && status.voices.length > 0
  ));
}

async function readDaemonNeuralVoiceStatuses(input: Readonly<{
  packId: string;
  originMachineId?: string | null;
  requireFresh?: boolean;
  signal?: AbortSignal;
}>): Promise<readonly DaemonVoiceInferenceModelStatus[]> {
  input.signal?.throwIfAborted();
  const observation = captureDaemonVoiceModelCatalogObservation(input.originMachineId ?? null);
  const readReusableObserved = () => {
    if (input.requireFresh) return null;
    const snapshot = observation.getSnapshot();
    return snapshot.errorCode === null && hasUsableObservedDaemonTtsPack(snapshot.statuses, input.packId)
      ? snapshot.statuses
      : null;
  };
  const reusable = readReusableObserved();
  if (reusable) return reusable;

  const client = new DaemonVoiceInferenceClient();
  const statuses = await observation.read({
    client,
    packIds: [input.packId],
    requireNewObservation: input.requireFresh === true,
    signal: input.signal,
  });
  if (statuses !== null) return statuses;
  input.signal?.throwIfAborted();
  // A concurrent warm/observeModels call may have superseded our read while populating the pack.
  const refreshedObserved = readReusableObserved();
  if (refreshedObserved) return refreshedObserved;
  // Superseded by an unrelated query or mid-flight invalidation: read live instead of fabricating [].
  return await client.getModelsStatus(
    [input.packId],
    input.originMachineId ? { machineId: input.originMachineId } : undefined,
    input.signal,
  );
}

/** One selected-pack catalog for Work and Session playback, using the existing device/daemon owners. */
export async function readLocalNeuralVoiceCatalog(input: Readonly<{
  config: VoiceLocalTtsSettings['localNeural'];
  sessionId?: string | null;
  originMachineId?: string | null;
  resolvedExecution?: 'device' | 'daemon';
  requireFresh?: boolean;
  signal?: AbortSignal;
}>) {
  if (input.config.model !== 'kokoro') throw new Error('local_neural_tts_model_unavailable');
  const execution = input.resolvedExecution ?? await resolveDaemonVoiceInferenceExecution({
    requestedExecution: input.config.execution, sessionId: input.sessionId, surface: 'tts',
  });
  const packId = resolveKokoroDaemonTtsPackId(input.config.assetId);
  const selection = execution === 'daemon'
    ? resolveDaemonTtsVoiceSelection({
      packId,
      configuredVoiceId: input.config.voiceId,
      statuses: await readDaemonNeuralVoiceStatuses({
        packId,
        originMachineId: input.originMachineId,
        requireFresh: input.requireFresh,
        signal: input.signal,
      }),
    })
    : await readInstalledKokoroVoiceSelection({ packId, configuredVoiceId: input.config.voiceId });
  return { execution, selectedVoiceId: selection.selectedVoiceId,
    rows: selection.voices.map(voice => ({ id: voice.id, name: voice.title,
    ...(voice.subtitle ? { subtitle: voice.subtitle } : {}) })) };
}
