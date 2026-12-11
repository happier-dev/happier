import { argvOptionIndices } from '@/cli/commands/shared/argvFlags';
import { claudeCliFlagCanConsumeNextArg } from '@/backends/claude/cli/flagArity';
import {
  ensureRemoteStartingModeArgs,
  ensureUnifiedTerminalStartingModeArgs,
  HAPPY_STARTING_MODE_UNIFIED,
} from '@/terminal/tmux/headlessTmuxArgs';

const STARTING_MODE_FLAG = '--happy-starting-mode';

function hasExplicitUnifiedStartingMode(argv: readonly string[]): boolean {
  for (const index of argvOptionIndices(argv, claudeCliFlagCanConsumeNextArg)) {
    if (argv[index] === STARTING_MODE_FLAG && argv[index + 1] === HAPPY_STARTING_MODE_UNIFIED) {
      return true;
    }
  }
  return false;
}

export function ensureClaudeHeadlessTmuxStartingModeArgs(argv: string[]): string[] {
  if (hasExplicitUnifiedStartingMode(argv)) {
    return ensureUnifiedTerminalStartingModeArgs(argv);
  }
  return ensureRemoteStartingModeArgs(argv);
}
