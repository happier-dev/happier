import { claudeCliFlagCanConsumeNextArg } from '@/backends/claude/cli/flagArity';
import {
  ensureRemoteStartingModeArgs,
  findStartingModeFlagIndexes,
  ensureUnifiedTerminalStartingModeArgs,
  HAPPY_STARTING_MODE_UNIFIED,
} from '@/terminal/tmux/headlessTmuxArgs';

export function ensureClaudeHeadlessTmuxStartingModeArgs(argv: string[]): string[] {
  const consumesValue = claudeCliFlagCanConsumeNextArg;
  const unified = findStartingModeFlagIndexes(argv, consumesValue)
    .some((index) => argv[index + 1] === HAPPY_STARTING_MODE_UNIFIED);
  return unified ? ensureUnifiedTerminalStartingModeArgs(argv, consumesValue) : ensureRemoteStartingModeArgs(argv, consumesValue);
}
