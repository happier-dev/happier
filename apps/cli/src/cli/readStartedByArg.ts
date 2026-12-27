import { argvOptionIndices, type ArgvOptionValueCount } from '@/cli/commands/shared/argvFlags';

export type SessionLaunchOrigin = 'daemon' | 'terminal';
export type StartedByArg = Readonly<{
  present: boolean;
  value: SessionLaunchOrigin | null;
}>;

const STARTED_BY_FLAG = '--started-by';
const STARTED_BY_PREFIX = `${STARTED_BY_FLAG}=`;

export function readStartedByOption(args: readonly string[], index: number): Readonly<{
  raw: string | undefined;
  value: SessionLaunchOrigin | null;
  nextIndex: number;
}> | null {
  const arg = args[index];
  const separate = arg === STARTED_BY_FLAG;
  if (!separate && !arg.startsWith(STARTED_BY_PREFIX)) return null;
  const raw = separate ? args[index + 1] : arg.slice(STARTED_BY_PREFIX.length);
  return {
    raw,
    value: raw === 'daemon' || raw === 'terminal' ? raw : null,
    nextIndex: separate ? index + 1 : index,
  };
}

/**
 * Reads the wrapper's `--started-by` option. Pass the provider's option arity when known, so a value
 * that belongs to a provider option (for example a prompt text) is never read as this option.
 * Arguments after the option terminator belong to the provider, as in the session parsers.
 */
export function readStartedByArg(
  args: ReadonlyArray<string>,
  optionValueCount?: ArgvOptionValueCount,
): StartedByArg {
  let value: SessionLaunchOrigin | null = null;
  for (const index of argvOptionIndices(args, optionValueCount)) {
    const option = readStartedByOption(args, index);
    if (!option) continue;
    if (!option.value) return { present: true, value: null };
    value = option.value;
  }
  return { present: value !== null, value };
}
