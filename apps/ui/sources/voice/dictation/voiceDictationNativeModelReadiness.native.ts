import { getModelPackCatalogEntry } from '@happier-dev/protocol/modelPacks/catalog';
import type { VoiceReadinessFact } from '@/voice/registry/readiness';
import { getModelPackInstallSummary } from '@/voice/modelPacks/installer.native';
import { supportsNativeSherpaStreamingStt } from '@/voice/sherpa/stt/sherpaStreamingSttPacks';

/**
 * Passive native model readiness for the exact Dictation-selected pack. The
 * installer owns filesystem reconciliation and installed-pack validity.
 */
export async function readVoiceDictationNativeModelReadiness(
  packId: string | null,
): Promise<VoiceReadinessFact> {
  if (!packId) return 'unknown';
  const entry = getModelPackCatalogEntry(packId);
  if (entry && !supportsNativeSherpaStreamingStt(entry)) return 'incompatible';

  try {
    const summary = await getModelPackInstallSummary({ packId });
    return summary.installed ? 'ready' : 'missing';
  } catch {
    return 'unknown';
  }
}
