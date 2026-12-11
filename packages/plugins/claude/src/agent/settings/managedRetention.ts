import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

type ClaudeManagedRetention =
  | Readonly<{ status: 'present'; rawDays: unknown }>
  | Readonly<{ status: 'absent' | 'unreadable' }>;

export function claudeManagedRetentionPaths(systemSettingsDir: string) {
  return {
    settingsFile: join(systemSettingsDir, 'managed-settings.json'),
    dropInsDir: join(systemSettingsDir, 'managed-settings.d'),
  };
}

/** Observe local administrative declarations; Claude owns remote/MDM policy precedence. */
export async function readClaudeManagedRetention(systemSettingsDir: string): Promise<ClaudeManagedRetention> {
  try {
    const { settingsFile, dropInsDir } = claudeManagedRetentionPaths(systemSettingsDir);
    const entries = await readdir(dropInsDir).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    });
    const files = [settingsFile, ...entries
      .filter((name) => !name.startsWith('.') && name.endsWith('.json')).sort().map((name) => join(dropInsDir, name))];
    let retention: ClaudeManagedRetention = { status: 'absent' };
    for (const file of files) {
      const raw = await readFile(file, 'utf8').catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      });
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
