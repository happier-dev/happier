import { appendArgvOptions, appendArgvPositionals, argvOptionIndices, type ArgvOptionValueCount } from '@/cli/commands/shared/argvFlags';

export const HAPPY_STARTING_MODE_REMOTE = 'remote';
export const HAPPY_STARTING_MODE_UNIFIED = 'unified';

const STARTING_MODE_FLAG = '--happy-starting-mode';
const TMUX_LAUNCH_FLAG = '--tmux';

export function extractTmuxLaunchFlag(
  argv: string[],
  optionValueCount?: ArgvOptionValueCount,
): { args: string[]; requested: boolean; removedIndices: ReadonlySet<number> } {
  const matches = new Set([...argvOptionIndices(argv, optionValueCount)].filter((index) => argv[index] === TMUX_LAUNCH_FLAG));
  if (matches.size === 0) return { args: argv, requested: false, removedIndices: matches };
  return { args: argv.filter((_, index) => !matches.has(index)), requested: true, removedIndices: matches };
}

export function argvForHeadlessTmuxChild(
  argv: readonly string[],
  request: ReturnType<typeof extractTmuxLaunchFlag>,
  positionalIndices: readonly number[],
): string[] {
  if (positionalIndices.length === 0) return request.args;
  // Removing --tmux must preserve the option boundary before each original positional.
  const excluded = new Set([...request.removedIndices, ...positionalIndices]);
  const remaining = argv.filter((_, index) => !excluded.has(index));
  return appendArgvPositionals(remaining, positionalIndices.map((index) => argv[index]));
}

export function startingModeFlagIndices(
  argv: readonly string[],
  optionValueCount?: ArgvOptionValueCount,
): number[] {
  return [...argvOptionIndices(argv, optionValueCount)].filter((index) => argv[index] === STARTING_MODE_FLAG);
}

function ensureStartingMode(
  argv: string[],
  requiredMode: typeof HAPPY_STARTING_MODE_REMOTE | typeof HAPPY_STARTING_MODE_UNIFIED,
  optionValueCount?: ArgvOptionValueCount,
): string[] {
  const modeFlagIndices = startingModeFlagIndices(argv, optionValueCount);
  if (modeFlagIndices.length === 0) {
    return appendArgvOptions(argv, [STARTING_MODE_FLAG, requiredMode]);
  }

  for (const index of modeFlagIndices) {
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) {
      throw new Error(`Missing value for --happy-starting-mode (expected "${requiredMode}")`);
    }
    if (value !== requiredMode) {
      throw new Error(requiredMode === HAPPY_STARTING_MODE_UNIFIED
        ? 'Headless tmux unified sessions require unified starting mode'
        : 'Headless tmux sessions require remote mode');
    }
  }

  return argv;
}

export function ensureRemoteStartingModeArgs(argv: string[], optionValueCount?: ArgvOptionValueCount): string[] {
  return ensureStartingMode(argv, HAPPY_STARTING_MODE_REMOTE, optionValueCount);
}

export function ensureUnifiedTerminalStartingModeArgs(argv: string[], optionValueCount?: ArgvOptionValueCount): string[] {
  return ensureStartingMode(argv, HAPPY_STARTING_MODE_UNIFIED, optionValueCount);
}
