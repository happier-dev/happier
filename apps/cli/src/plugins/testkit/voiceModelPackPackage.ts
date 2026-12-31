import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ZIPFORMER_VOICE_MODEL_PACK_FIXTURE_PLUGIN_ID = 'dev.happier.fixture.voice.zipformer';
export const ZIPFORMER_VOICE_MODEL_PACK_FIXTURE_LOCAL_ID = 'zipformer-en-20m';

export const ZIPFORMER_VOICE_MODEL_PACK_FIXTURE_ROOT = fileURLToPath(
  new URL('./fixtures/voice-model-packs/zipformer/', import.meta.url),
);

export async function materializeZipformerVoiceModelPackPluginFixture(targetRoot: string): Promise<void> {
  await mkdir(join(targetRoot, '.happier-plugin'), { recursive: true });
  // Written, not copied: a read-only checkout must not make the package read-only for the next use.
  for (const file of [join('.happier-plugin', 'plugin.json'), 'daemon.mjs']) {
    await writeFile(join(targetRoot, file), await readFile(join(ZIPFORMER_VOICE_MODEL_PACK_FIXTURE_ROOT, file)));
  }
}
