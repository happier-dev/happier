import { countClaudeCliOptionValues } from '@/backends/claude/cli/flagArity';
import {
  ensureRemoteStartingModeArgs,
  findStartingModeFlagIndexes,
  ensureUnifiedTerminalStartingModeArgs,
  HAPPY_STARTING_MODE_UNIFIED,
} from '@/terminal/tmux/headlessTmuxArgs';

export function ensureClaudeHeadlessTmuxStartingModeArgs(argv: string[]): string[] {
  const optionValueCount = countClaudeCliOptionValues;
  const unified = findStartingModeFlagIndexes(argv, optionValueCount)
    .some((index) => argv[index + 1] === HAPPY_STARTING_MODE_UNIFIED);
  return unified ? ensureUnifiedTerminalStartingModeArgs(argv, optionValueCount) : ensureRemoteStartingModeArgs(argv, optionValueCount);
}
