import type { DaemonVoiceInferenceModelStatus } from '@happier-dev/protocol/daemon/voiceInference';
import { getModelPackCatalogEntry } from '@happier-dev/protocol/modelPacks/catalog';

export function isDaemonVoiceModelRuntimeSupported(status: DaemonVoiceInferenceModelStatus | null | undefined): boolean {
  if (status?.runtimeSupported !== true) return false;
  const builtIn = getModelPackCatalogEntry(status.packId);
  return builtIn ? status.runtimeFamily === builtIn.runtimeFamily : status.pluginIdentity != null;
}
