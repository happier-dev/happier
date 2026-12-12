import { countClaudeCliOptionValues } from '@/backends/claude/cli/flagArity';
import {
  ensureRemoteStartingModeArgs,
  ensureUnifiedTerminalStartingModeArgs,
  HAPPY_STARTING_MODE_UNIFIED,
  startingModeFlagIndices,
} from '@/terminal/tmux/headlessTmuxArgs';

export function ensureClaudeHeadlessTmuxStartingModeArgs(argv: string[]): string[] {
  const requestsUnified = startingModeFlagIndices(argv, countClaudeCliOptionValues)
    .some((index) => argv[index + 1] === HAPPY_STARTING_MODE_UNIFIED);
  const ensureStartingMode = requestsUnified ? ensureUnifiedTerminalStartingModeArgs : ensureRemoteStartingModeArgs;
  return ensureStartingMode(argv, countClaudeCliOptionValues);
}
