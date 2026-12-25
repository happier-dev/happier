import { readFile } from 'node:fs/promises';
import { claudeManagedSettingsPaths, isMissingFile, listClaudeManagedSettingsDropIns } from './nativeSettingsFiles.js';

type ClaudeManagedRetention =
  | Readonly<{ status: 'present'; rawDays: unknown }>
  | Readonly<{ status: 'absent' | 'unreadable' }>;

/** Observe local administrative declarations; Claude owns remote/MDM policy precedence. */
export async function readClaudeManagedRetention(systemSettingsDir: string): Promise<ClaudeManagedRetention> {
  try {
    const readOptionalUtf8 = (file: string) => readFile(file, 'utf8').catch((error: unknown) => {
      if (isMissingFile(error)) return null;
      throw error;
    });
    const { settingsFile, dropInsDir } = claudeManagedSettingsPaths(systemSettingsDir);
    const [baseRaw, dropInRaws] = await Promise.all([
      readOptionalUtf8(settingsFile),
      listClaudeManagedSettingsDropIns(dropInsDir).then(files => Promise.all(files.map(readOptionalUtf8))),
    ]);
    let retention: ClaudeManagedRetention = { status: 'absent' };
    for (const raw of [baseRaw, ...dropInRaws]) {
      if (raw === null) continue;
      const parsed: unknown = raw.trim() ? JSON.parse(raw) : {};
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { status: 'unreadable' };
      if ('cleanupPeriodDays' in parsed && parsed.cleanupPeriodDays != null) {
        retention = { status: 'present', rawDays: parsed.cleanupPeriodDays };
      }
    }
    return retention;
  } catch {
    return { status: 'unreadable' };
  }
}
