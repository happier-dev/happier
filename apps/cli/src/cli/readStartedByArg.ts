import { argvOptionIndices, type ArgvOptionValueCount } from '@/cli/commands/shared/argvFlags';

/**
 * Reads the wrapper's `--started-by` option. Pass the provider's option arity when known, so a value
 * that belongs to a provider option (for example a prompt text) is never read as this option.
 * Arguments after the option terminator belong to the provider, as in the session parsers.
 */
export function readStartedByArg(
  args: ReadonlyArray<string>,
  optionValueCount?: ArgvOptionValueCount,
): Readonly<{
  present: boolean;
  value: 'daemon' | 'terminal' | null;
}> {
  for (const index of argvOptionIndices(args, optionValueCount)) {
    const arg = args[index];
    if (arg === '--started-by') return { present: true, value: normalizeStartedBy(args[index + 1]) };
    if (arg.startsWith('--started-by=')) {
      return { present: true, value: normalizeStartedBy(arg.slice('--started-by='.length)) };
    }
  }
  return { present: false, value: null };
}

function normalizeStartedBy(raw: string | undefined): 'daemon' | 'terminal' | null {
  const normalized = raw?.trim();
  return normalized === 'daemon' || normalized === 'terminal' ? normalized : null;
}
