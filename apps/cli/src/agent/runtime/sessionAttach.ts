import { decodeBase64 } from '@/api/encryption';
import {
  assertSessionAttachFilePathWithinBaseDir,
  HAPPIER_DAEMON_INITIAL_TITLE_FILE_ENV_KEY,
  resolveInitialSessionTitleBaseDir,
  resolveSessionAttachBaseDir,
} from '@/agent/runtime/sessionAttachPaths';
import { SessionAttachPayloadSchema } from '@/agent/runtime/sessionAttachPayload';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { expandHomeDirPath } from '@/utils/path/expandHomeDirPath';
import { lstat, readFile, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';

export type SessionAttachSecret =
  | Readonly<{ encryptionMode: 'plain'; lastObservedMessageSeq?: number; initialTranscriptAfterSeq?: number }>
  | Readonly<{ encryptionMode: 'e2ee'; encryptionKey: Uint8Array; encryptionVariant: 'legacy' | 'dataKey'; lastObservedMessageSeq?: number; initialTranscriptAfterSeq?: number }>;

function readNonNegativeIntegerProperty(payload: unknown, key: string): number | undefined {
  if (!payload || typeof payload !== 'object' || !(key in payload)) return undefined;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

async function consumeSessionStartupFile(
  env: NodeJS.ProcessEnv,
  envKey: string,
  resolveBaseDir = resolveSessionAttachBaseDir,
): Promise<string | null> {
  const rawPath = env[envKey]?.trim();
  if (!rawPath) return null;
  delete env[envKey];

  const filePath = resolve(expandHomeDirPath(rawPath, env));
  const baseDir = resolveBaseDir(configuration.happyHomeDir, configuration.publicReleaseRing);

  // Safety: require attach file to live within the session-attach temp dir.
  // This prevents accidental reads from arbitrary locations when a user sets env vars manually.
  assertSessionAttachFilePathWithinBaseDir(baseDir, filePath);

  try {
    const s = await lstat(filePath);
    if (!s.isFile()) {
      throw new Error('Invalid session attach file');
    }
    if (process.platform !== 'win32') {
      // Ensure file is not readable by group/others (0600).
      if ((s.mode & 0o077) !== 0) {
        throw new Error('Session attach file permissions are too permissive');
      }
    }

    return await readFile(filePath, 'utf-8');
  } finally {
    // Keep private startup data short-lived on disk.
    try {
      await unlink(filePath);
    } catch {
      // ignore
    }
  }
}

export async function readSessionAttachFromEnv(): Promise<SessionAttachSecret | null> {
  const raw = await consumeSessionStartupFile(process.env, 'HAPPIER_SESSION_ATTACH_FILE');
  if (raw === null) return null;
  const parsed = SessionAttachPayloadSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) {
    logger.debug('[sessionAttach] Failed to parse attach file', parsed.error);
    throw new Error('Invalid session attach file');
  }

  const payload = parsed.data;
  const lastObservedMessageSeq = readNonNegativeIntegerProperty(payload, 'lastObservedMessageSeq');
  const initialTranscriptAfterSeq = readNonNegativeIntegerProperty(payload, 'initialTranscriptAfterSeq');
  const cursorFields = {
    ...(lastObservedMessageSeq !== undefined ? { lastObservedMessageSeq } : {}),
    ...(initialTranscriptAfterSeq !== undefined ? { initialTranscriptAfterSeq } : {}),
  };
  if ('encryptionMode' in payload && payload.encryptionMode === 'plain') {
    return { encryptionMode: 'plain', ...cursorFields };
  }

  const key = decodeBase64(payload.encryptionKeyBase64, 'base64');
  if (key.length !== 32) throw new Error('Invalid session encryption key length');
  return {
    encryptionMode: 'e2ee',
    encryptionKey: key,
    encryptionVariant: payload.encryptionVariant,
    ...cursorFields,
  };
}

export async function readInitialSessionTitleFromEnv(env: NodeJS.ProcessEnv): Promise<string | null> {
  if (env[HAPPIER_DAEMON_INITIAL_TITLE_FILE_ENV_KEY] === undefined) return null;
  try {
    const raw = await consumeSessionStartupFile(env, HAPPIER_DAEMON_INITIAL_TITLE_FILE_ENV_KEY, resolveInitialSessionTitleBaseDir);
    if (raw === null) return null;
    const title: unknown = JSON.parse(raw);
    if (typeof title === 'string' && title.trim()) return title;
  } catch {
    // The title is optional; the first-input committer can still start the Session.
  }
  logger.infoFile('[sessionAttach] Initial title handoff unavailable (initial_title_handoff_failed)');
  return null;
}
