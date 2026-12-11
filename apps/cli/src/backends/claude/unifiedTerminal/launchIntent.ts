import { isClaudeCliContinueFlag } from '@/backends/claude/cli/flagArity';

import type { ClaudeUnifiedStartupLifecycleIntent } from './startupLifecycle';

/**
 * Makes provider-session identity singular at the Claude CLI boundary. Every launch removes
 * competing continuation/session flags, then appends the exact native lifecycle intent.
 */
export function applyClaudeUnifiedTerminalLaunchIntent(
  args: readonly string[],
  intent: ClaudeUnifiedStartupLifecycleIntent,
): readonly string[] {
  const argsWithoutSessionIdentity: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (isClaudeCliContinueFlag(arg) || arg === '--fork-session') continue;
    if (arg === '--resume' || arg === '-r' || arg === '--session-id') {
      const next = args[index + 1];
      if (typeof next === 'string' && !next.startsWith('-')) index += 1;
      continue;
    }
    if (
      arg.startsWith('--resume=')
      || arg.startsWith('-r=')
      || arg.startsWith('--session-id=')
      || arg.startsWith('--fork-session=')
    ) {
      continue;
    }
    argsWithoutSessionIdentity.push(arg);
  }

  if (intent.kind === 'resume_native') {
    return [...argsWithoutSessionIdentity, '--resume', intent.providerSessionId];
  }
  if (intent.kind === 'continue_native') {
    return [...argsWithoutSessionIdentity, '--continue'];
  }
  return argsWithoutSessionIdentity;
}
