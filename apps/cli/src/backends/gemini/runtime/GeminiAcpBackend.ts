import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { AcpBackend, type AcpBackendOptions } from '@/agent/acp/AcpBackend';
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

type GeminiResumeSource =
  | Readonly<{ kind: 'local'; happierSessionId: string; configHome: string }>
  | Readonly<{ kind: 'connected'; materializedEnv: Readonly<Record<string, string | undefined>> }>;
type GeminiDisposeOptions = NonNullable<Parameters<AcpBackend['dispose']>[0]> & Readonly<{ saveNativeJournal?: boolean }>;

export class GeminiAcpBackend extends AcpBackend {
  private readonly cwd: string;
  private readonly checkpointFile: string | null;
  private readonly launchEnv: Readonly<{ GEMINI_CLI_HOME: string }>;
  private liveSessionId: string | null = null;
  private journalWork: Promise<unknown> | undefined;
  private disposal: Promise<void> | undefined;

  constructor(
    options: AcpBackendOptions,
    private readonly launch: Readonly<{ cliHomeDir: string; cleanup: () => void }>,
    private readonly resumeSource?: GeminiResumeSource,
  ) {
    super(options);
    this.cwd = options.cwd;
    this.launchEnv = { GEMINI_CLI_HOME: launch.cliHomeDir };
    this.checkpointFile = resumeSource?.kind === 'local'
      ? join(
        configuration.activeServerDir,
        'gemini-journals',
        createHash('sha256').update(JSON.stringify([resumeSource.happierSessionId, resumeSource.configHome])).digest('hex'),
        'session-happier.jsonl',
      )
      : null;
  }

  override async startSession(initialPrompt?: string) {
    const result = await super.startSession(initialPrompt);
    this.liveSessionId = result.sessionId;
    return result;
  }

  // ACP's replay-capture path calls this same load method.
  override async loadSession(sessionId: string) {
    if (this.disposal) throw new Error('Backend has been disposed');

    const checkpoint = this.checkpointFile;
    const preparation = this.prepareJournalForResume(sessionId);
    this.journalWork = preparation;
    const restoredCheckpoint = await preparation;

    return this.loadAcpSession(sessionId, async (loadedId) => {
      if (this.disposal) throw new Error('Backend has been disposed');
      this.liveSessionId = loadedId;
      // The live journal now owns the conversation. A crash must not revive the older copy.
      if (restoredCheckpoint && checkpoint) {
        const retirement = this.retireCheckpoint(checkpoint);
        this.journalWork = retirement;
        await retirement;
      }
    });
  }

  override dispose(options?: GeminiDisposeOptions): Promise<void> {
    this.disposal ??= this.saveJournalAndDisposeLaunch(options);
    return this.disposal;
  }

  private async prepareJournalForResume(sessionId: string): Promise<boolean> {
    if (this.checkpointFile) return this.restoreCheckpoint(this.checkpointFile, sessionId);
    if (this.resumeSource?.kind === 'connected') {
      await importGeminiChatSessionForResume({
        cwd: this.cwd,
        sourceEnv: this.resumeSource.materializedEnv,
        targetHomeDir: this.launch.cliHomeDir,
        vendorResumeId: sessionId,
      });
    }
    return false;
  }

  private async restoreCheckpoint(checkpointFile: string, sessionId: string): Promise<boolean> {
    try {
      await verifyProtectedLocalStatePath(checkpointFile, 'file');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
    if (await readGeminiChatSessionFileSessionId(checkpointFile) !== sessionId) return false;
    const restore = await importGeminiChatSessionForResume({
      cwd: this.cwd,
      sourceEnv: this.launchEnv,
      targetHomeDir: this.launch.cliHomeDir,
      vendorResumeId: sessionId,
      candidatePersistedSessionFile: checkpointFile,
    });
    if (!restore.imported && restore.reason !== 'already_present') {
      throw new Error('Could not restore the saved Gemini conversation.');
    }
    return true;
  }

  private async retireCheckpoint(checkpoint: string): Promise<void> {
    try {
      await removeProtectedLocalStateFile(checkpoint);
    } catch (error) {
      // The unlink can succeed before directory sync fails. If the file is gone, the loaded session is still usable.
      const removed = await lstat(checkpoint).then(() => false, (failure: NodeJS.ErrnoException) => failure.code === 'ENOENT');
      if (!removed) throw error;
      logger.warnFile('[Gemini] Could not sync removal of the native conversation checkpoint.', error);
    }
  }

  private async saveJournalAndDisposeLaunch(options?: GeminiDisposeOptions): Promise<void> {
    try {
      await super.dispose(options).finally(async () => {
        // Resume reports its own errors. Teardown only needs the journal writes to settle.
        await this.journalWork?.catch(() => undefined);
      });
      if (options?.saveNativeJournal === false || !this.checkpointFile || !this.liveSessionId) return;
      try {
        const chat = await findGeminiChatSessionFile({
          cwd: this.cwd,
          geminiDir: resolveGeminiConfigPaths(this.launchEnv).geminiDir,
          sessionId: this.liveSessionId,
        });
        if (chat) await writeProtectedLocalStateFileAtomic(this.checkpointFile, await readFile(chat.filePath));
      } catch (error) {
        // A replacement session can still start with Happier's conversation history.
        logger.warnFile('[Gemini] Could not save the native conversation checkpoint.', error);
      }
    } finally {
      this.launch.cleanup();
    }
  }
}
