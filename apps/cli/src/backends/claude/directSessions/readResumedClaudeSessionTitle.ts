import { readExplicitClaudeResumeSessionIdFromArgs } from '@/backends/claude/utils/claudeResumeArgs';
import { resolveClaudeNativeSessionLogPath } from '@/backends/claude/utils/resolveClaudeNativeSessionLogPath';
import { logger } from '@/ui/logger';

import { readClaudeSessionTitle } from './readClaudeSessionTitle';

/**
 * Title of the Claude conversation that a new Happier session resumes. Claude names a conversation
 * once, so without this the new session would keep showing only its folder name.
 */
export async function readResumedClaudeSessionTitle(params: Readonly<{
  claudeArgs: readonly string[] | undefined;
  workingDirectory: string;
}>): Promise<string | null> {
  const vendorResumeId = readExplicitClaudeResumeSessionIdFromArgs(params.claudeArgs);
  if (!vendorResumeId) return null;
  try {
    const transcriptPath = await resolveClaudeNativeSessionLogPath({
      vendorResumeId,
      metadata: { path: params.workingDirectory },
    });
    return transcriptPath ? await readClaudeSessionTitle(transcriptPath) : null;
  } catch (error) {
    // The title is optional; the session can still start without one.
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    logger.infoFile('[claude] Could not read the resumed conversation title', { code });
    return null;
  }
}
