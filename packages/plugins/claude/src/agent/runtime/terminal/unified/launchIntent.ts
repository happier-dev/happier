import { PluginError } from '@happier-dev/plugin-sdk';
import { countClaudeCliOptionValues } from '@happier-dev/plugin-sdk/agents';

export type ClaudeUnifiedTerminalLaunchIntent =
  | Readonly<{ kind: 'new_session' }>
  | Readonly<{ kind: 'resume_native'; providerSessionId: string }>;

const startupSelectors = new Set([
  '-c', '--continue', '-r', '--resume', '--session-id', '--fork-session', '--from-pr',
]);

/** Retain native options for this runtime, with conversation selectors available for its first launch only. */
export function createClaudeNativeLaunchArgs(args: readonly string[] = []) {
  const repeatArgs: string[] = [];
  for (let index = 0; index < args.length;) {
    const arg = args[index]!;
    if (arg === '--') {
      repeatArgs.push(...args.slice(index));
      break;
    }
    const next = index + 1 + countClaudeCliOptionValues(args, index);
    if (!startupSelectors.has(arg.split('=', 1)[0]!)) repeatArgs.push(...args.slice(index, next));
    index = next;
  }

  let firstLaunch = true;
  return {
    read(hasManagedIdentity: boolean): readonly string[] {
      if (hasManagedIdentity) return repeatArgs;
      if (firstLaunch) return args;
      if (repeatArgs.length !== args.length) {
        throw new PluginError({
          code: 'agent_startup_transport_failed',
          retryable: false,
          message: 'Happier cannot restart Claude until it can identify the conversation from the first launch.',
        });
      }
      return repeatArgs;
    },
    consumeStartupSelectors(): void {
      firstLaunch = false;
    },
  };
}
