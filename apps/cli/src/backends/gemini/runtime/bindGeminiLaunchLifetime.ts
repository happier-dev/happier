import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AcpBackend } from '@/agent/acp/AcpBackend';
import {
  findGeminiChatSessionFile,
  importGeminiChatSessionForResume,
  readGeminiChatSessionFileSessionId,
} from '@/backends/gemini/connectedServices/geminiChatSessionFiles';
import { resolveGeminiConfigPaths } from '@/backends/gemini/utils/resolveGeminiConfigPaths';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import {
  removeProtectedLocalStateFile,
  verifyProtectedLocalStatePath,
  writeProtectedLocalStateFileAtomic,
} from '@/utils/fs/protectedLocalState';

export function bindGeminiLaunchLifetime(params: {
  backend: AcpBackend;
  launch: Readonly<{ cliHomeDir: string; cleanup: () => void }>;
  cwd: string;
  nativeSession?: Readonly<{ happierSessionId: string; configHome: string }>;
}): AcpBackend {
  const { backend, launch, cwd, nativeSession } = params;
  const launchEnv = { GEMINI_CLI_HOME: launch.cliHomeDir };
  const { geminiDir: launchGeminiDir } = resolveGeminiConfigPaths(launchEnv);
  const checkpointFile = nativeSession
    ? join(
      configuration.activeServerDir,
      'gemini-journals',
      createHash('sha256').update(JSON.stringify([nativeSession.happierSessionId, nativeSession.configHome])).digest('hex'),
      'session-happier.jsonl',
    )
    : null;
  let liveSessionId: string | null = null;
  let disposal: Promise<void> | undefined;

  async function restoreJournal(sessionId: string): Promise<boolean> {
    if (!checkpointFile) return false;
    try {
      await verifyProtectedLocalStatePath(checkpointFile, 'file');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
    if (await readGeminiChatSessionFileSessionId(checkpointFile) !== sessionId) return false;
    const restore = await importGeminiChatSessionForResume({
      cwd,
      sourceEnv: launchEnv,
      targetHomeDir: launch.cliHomeDir,
      vendorResumeId: sessionId,
      candidatePersistedSessionFile: checkpointFile,
    });
    if (!restore.imported && restore.reason !== 'already_present') {
      throw new Error('Could not restore the saved Gemini conversation.');
    }
    return true;
  }

  return new Proxy(backend, {
    get(target, prop, receiver) {
      if (prop === 'startSession' && checkpointFile) {
        return async (...args: Parameters<AcpBackend['startSession']>) => {
          const result = await target.startSession(...args);
          liveSessionId = result.sessionId;
          return result;
        };
      }
      if (prop === 'loadSession' && checkpointFile) {
        return async (sessionId: string) => {
          const restored = await restoreJournal(sessionId);
          const result = await target.loadSession(sessionId);
          // The live journal now owns the conversation. A crash must not revive the older copy.
          if (restored) await removeProtectedLocalStateFile(checkpointFile);
          liveSessionId = result.sessionId;
          return result;
        };
      }
      if (prop === 'dispose') {
        return (...args: Parameters<AcpBackend['dispose']>) => {
          disposal ??= (async () => {
            try {
              await target.dispose(...args);
              if (checkpointFile && liveSessionId) {
                try {
                  const chat = await findGeminiChatSessionFile({ cwd, geminiDir: launchGeminiDir, sessionId: liveSessionId });
                  if (chat) await writeProtectedLocalStateFileAtomic(checkpointFile, await readFile(chat.filePath));
                } catch (error) {
                  logger.warnFile('[Gemini] Could not save the journal for native resume.', error);
                }
              }
            } finally {
              launch.cleanup();
            }
          })();
          return disposal;
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
