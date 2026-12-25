import type {
  DaemonVoiceInferenceModelStatus} from '@happier-dev/protocol/daemon/voiceInference';
import type {
  ModelPackVoiceCatalogEntry,
} from '@happier-dev/protocol/modelPacks/manifest';
import { resolveCanonicalModelPackId } from '@happier-dev/protocol/modelPacks/catalog';
import { resolveKokoroVoice } from '@happier-dev/protocol/modelPacks/kokoro';

export type DaemonTtsVoiceSelection = Readonly<{
  voices: readonly ModelPackVoiceCatalogEntry[];
  selectedVoiceId: string | null;
}>;

/**
 * Resolves the voice picker from the selected daemon pack's projected status.
 * A stored voice the pack does not have shows the pack's default as selected,
 * because that is the voice the pack then speaks with.
 */
export function resolveDaemonTtsVoiceSelection(input: Readonly<{
  packId: string;
  configuredVoiceId: string | null | undefined;
  statuses: readonly DaemonVoiceInferenceModelStatus[];
}>): DaemonTtsVoiceSelection {
  const canonicalPackId = resolveCanonicalModelPackId(input.packId);
  const status = input.statuses.find((candidate) => (
    candidate.kind === 'tts_sherpa'
    && resolveCanonicalModelPackId(candidate.packId) === canonicalPackId
  ));
  const voices = status?.voices ?? [];
  const selected = resolveKokoroVoice(
    { voices: [...voices], defaultVoiceId: status?.defaultVoiceId ?? undefined },
    input.configuredVoiceId,
  );
  return { voices, selectedVoiceId: selected?.id ?? null };
}
