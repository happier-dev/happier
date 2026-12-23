import { countClaudeCliOptionValues } from '@happier-dev/agents/cli/claude-argv';

export type ClaudeUnifiedTerminalLaunchIntent =
  | Readonly<{ kind: 'new_session' }>
  | Readonly<{ kind: 'resume_native'; providerSessionId: string }>;

/**
 * Makes provider-session identity singular at the Claude CLI boundary. Every launch
 * removes competing continuation/session flags; resume then appends the exact ID.
 */
export function applyClaudeUnifiedTerminalLaunchIntent(
  args: readonly string[],
  intent: ClaudeUnifiedTerminalLaunchIntent,
): readonly string[] {
  const argsWithoutSessionIdentity: string[] = [];
  const terminator = args.indexOf('--');
  const end = terminator < 0 ? args.length : terminator;
  for (let index = 0; index < end; index += 1) {
    const arg = args[index];
    const valueCount = countClaudeCliOptionValues(args, index, 'terminalPositionalPrompt');
    if (arg === '--continue' || arg === '-c' || arg === '--fork-session') continue;
    if (arg === '--resume' || arg === '-r' || arg === '--session-id') {
      index += valueCount;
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
    argsWithoutSessionIdentity.push(...args.slice(index, index + valueCount + 1));
    index += valueCount;
  }

  if (intent.kind === 'resume_native') argsWithoutSessionIdentity.push('--resume', intent.providerSessionId);
  return [...argsWithoutSessionIdentity, ...args.slice(end)];
}
