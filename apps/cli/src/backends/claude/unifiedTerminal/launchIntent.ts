import { appendArgvOptions } from '@/cli/commands/shared/argvFlags';
import {
  CLAUDE_CONTINUE_FLAGS,
  CLAUDE_RESUME_FLAGS,
  CLAUDE_SESSION_ID_FLAGS,
  stripClaudeSessionOptions,
} from '@/backends/claude/utils/claudeResumeArgs';

import type { ClaudeUnifiedStartupLifecycleIntent } from './startupLifecycle';

/**
 * Makes provider-session identity singular at the Claude CLI boundary. Every launch removes
 * competing continuation/session flags, then appends the exact native lifecycle intent.
 */
export function applyClaudeUnifiedTerminalLaunchIntent(
  args: readonly string[],
  intent: ClaudeUnifiedStartupLifecycleIntent,
): readonly string[] {
  const argsWithoutSessionIdentity = stripClaudeSessionOptions(args, [
    ...CLAUDE_CONTINUE_FLAGS, ...CLAUDE_RESUME_FLAGS, ...CLAUDE_SESSION_ID_FLAGS, '--fork-session',
  ]);

  if (intent.kind === 'resume_native') {
    return appendArgvOptions(argsWithoutSessionIdentity, ['--resume', intent.providerSessionId]);
  }
  if (intent.kind === 'continue_native') {
    return appendArgvOptions(argsWithoutSessionIdentity, ['--continue']);
  }
  return argsWithoutSessionIdentity;
}
