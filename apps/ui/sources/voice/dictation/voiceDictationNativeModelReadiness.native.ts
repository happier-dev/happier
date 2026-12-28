import type { VoiceReadinessFact } from '@/voice/registry/readiness';
import { getModelPackInstallSummary } from '@/voice/modelPacks/installer.native';
import { readNativeSherpaSttPackRefusal } from '@/voice/sherpa/stt/sherpaStreamingSttPacks';

/**
 * Passive native model readiness for the exact Dictation-selected pack. The
 * installer owns filesystem reconciliation and installed-pack validity.
 */
export async function readVoiceDictationNativeModelReadiness(
  packId: string | null,
  language: string | null = null,
): Promise<VoiceReadinessFact> {
  if (!packId) return 'unknown';
  if (readNativeSherpaSttPackRefusal(packId, language)) return 'incompatible';

  try {
    const summary = await getModelPackInstallSummary({ packId });
    return summary.installed ? 'ready' : 'missing';
  } catch {
    return 'unknown';
  }
}
