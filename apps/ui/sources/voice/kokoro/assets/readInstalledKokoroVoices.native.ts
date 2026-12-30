import { uriToFilePath } from '@/platform/fileUri';
import { getKokoroVoiceCatalog, resolveKokoroModelConfig, resolveKokoroVoice } from '@happier-dev/protocol/modelPacks/kokoro';
import { getOptionalHappierSherpaNativeModule } from '@happier-dev/sherpa-native';
import { getModelPackInstallSummary } from '@/voice/modelPacks/installer.native';

export type KokoroVoiceSummary = Readonly<{ id: string; title: string; subtitle?: string }>;
export type InstalledKokoroVoiceCatalogInput = Readonly<{
  packId: string;
  configuredVoiceId?: string | null;
  installSummary?: Awaited<ReturnType<typeof getModelPackInstallSummary>> | null;
}>;

export type InstalledKokoroVoiceSelection = Readonly<{
  voices: readonly KokoroVoiceSummary[];
  selectedVoiceId: string | null;
}>;

/** Settings, Work and playback read the installed model's actual catalog, never guessed voices. */
export async function readInstalledKokoroVoiceSelection(input: InstalledKokoroVoiceCatalogInput): Promise<InstalledKokoroVoiceSelection> {
  const summary = input.installSummary === undefined
    ? await getModelPackInstallSummary({ packId: input.packId }) : input.installSummary;
  const manifest = summary?.manifest;
  let speakerCount: number | null = null;
  if (manifest && !manifest.voices?.length && summary?.installed && summary.packDirUri) {
    try {
      const native = getOptionalHappierSherpaNativeModule();
      if (native && typeof native.listVoices === 'function') {
        const voices = await native.listVoices({ assetsDir: uriToFilePath(summary.packDirUri),
          frontend: resolveKokoroModelConfig(manifest) });
        speakerCount = Array.isArray(voices) ? voices.length : null;
      }
    } catch {
      // An unavailable native catalog is not permission to invent a speaker list.
    }
  }
  return {
    voices: manifest ? getKokoroVoiceCatalog(manifest, speakerCount) : [],
    selectedVoiceId: manifest ? resolveKokoroVoice(manifest, input.configuredVoiceId, speakerCount)?.id ?? null : null,
  };
}

export async function readInstalledKokoroVoices(input: InstalledKokoroVoiceCatalogInput): Promise<readonly KokoroVoiceSummary[]> {
  return (await readInstalledKokoroVoiceSelection(input)).voices;
}
