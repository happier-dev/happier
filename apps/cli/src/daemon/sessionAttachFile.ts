import {
  assertSessionAttachFilePathWithinBaseDir,
  resolveInitialSessionTitleBaseDir,
  resolveSessionAttachBaseDir,
} from '@/agent/runtime/sessionAttachPaths';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import type { SessionAttachFilePayload } from '@/agent/runtime/sessionAttachPayload';
import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, readdir, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export type { SessionAttachFilePayload } from '@/agent/runtime/sessionAttachPayload';

function sanitizeHappySessionIdForFilename(happySessionId: string): string {
  const safe = happySessionId.replace(/[^A-Za-z0-9._-]+/g, '_');
  const trimmed = safe
    .replace(/_+/g, '_')
    .replace(/^[._-]+/, '')
    .replace(/[_-]+$/, '');

  const normalized = trimmed.length > 0 ? trimmed : 'session';
  return normalized.length > 96 ? normalized.slice(0, 96) : normalized;
}

async function pruneStaleSessionStartupFiles(baseDir: string): Promise<void> {
  const maxAgeMs = configuration.sessionAttachFileMaxAgeMs;
  if (maxAgeMs <= 0) return;

  try {
    const entries = await readdir(baseDir, { withFileTypes: true, encoding: 'utf8' });
    const nowMs = Date.now();
    for (const entry of entries) {
      if (!entry.name.endsWith('.json')) continue;
      if (!(entry.isFile() || entry.isSymbolicLink())) continue;

      const candidate = resolve(join(baseDir, entry.name));
      try {
        assertSessionAttachFilePathWithinBaseDir(baseDir, candidate);
        const s = await lstat(candidate);
        if (nowMs - s.mtimeMs <= maxAgeMs) continue;
        await unlink(candidate);
      } catch {
        // ignore: best-effort only
      }
    }
  } catch {
    return;
  }
}

async function createSessionStartupFile(params: {
  baseDir: string;
  fileLabel: string;
  payload: SessionAttachFilePayload | string;
}): Promise<{ filePath: string; cleanup: () => Promise<void> }> {
  const { baseDir } = params;
  await mkdir(baseDir, { recursive: true, mode: 0o700 });
  // Best-effort: mkdir does not update permissions for existing dirs.
  await chmod(baseDir, 0o700).catch(() => {});
  await pruneStaleSessionStartupFiles(baseDir);

  const safeFileLabel = sanitizeHappySessionIdForFilename(params.fileLabel);
  const filePath = resolve(join(baseDir, `${safeFileLabel}-${randomUUID()}.json`));
  assertSessionAttachFilePathWithinBaseDir(baseDir, filePath);

  const cleanup = async () => {
    try {
      await unlink(filePath);
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return;
      logger.infoFile('[daemon] Session attach-file cleanup incomplete (session_attach_cleanup_incomplete)');
      throw error;
    }
  };

  try {
    await writeFile(filePath, JSON.stringify(params.payload), { mode: 0o600 });
  } catch (error) {
    await cleanup().catch(() => {}); // The shared cleanup already reports failed removal.
    throw error;
  }

  logger.debug('[daemon] Created session attach file', { filePath });

  return { filePath, cleanup };
}

export async function createSessionAttachFile(params: {
  happySessionId: string;
  payload: SessionAttachFilePayload;
}): Promise<{ filePath: string; cleanup: () => Promise<void> }> {
  return await createSessionStartupFile({
    baseDir: resolveSessionAttachBaseDir(configuration.happyHomeDir, configuration.publicReleaseRing),
    fileLabel: params.happySessionId,
    payload: params.payload,
  });
}

export async function createInitialSessionTitleFile(title: string): Promise<{ filePath: string; cleanup: () => Promise<void> }> {
  return await createSessionStartupFile({
    baseDir: resolveInitialSessionTitleBaseDir(configuration.happyHomeDir, configuration.publicReleaseRing),
    fileLabel: 'initial-title',
    payload: title,
  });
}
