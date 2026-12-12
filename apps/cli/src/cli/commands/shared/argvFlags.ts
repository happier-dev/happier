export function argvBeforeOptionTerminator(argv: readonly string[]): readonly string[] {
  const index = argv.indexOf('--');
  return index < 0 ? argv : argv.slice(0, index);
}

export function appendArgvOptions(argv: readonly string[], addedOptions: readonly string[]): string[] {
  const options = argvBeforeOptionTerminator(argv);
  return [...options, ...addedOptions, ...argv.slice(options.length)];
}

export function appendArgvPositionals(argv: string[], positionals: readonly string[]): string[] {
  if (positionals.length === 0) return argv;
  const options = argvBeforeOptionTerminator(argv);
  return [...options, '--', ...positionals, ...argv.slice(options.length + 1)];
}

export type ArgvOptionValueCount = (argv: readonly string[], optionIndex: number) => number;

/** Enumerates options before the terminator, excluding values owned by another option. */
export function* argvOptionIndices(
  argv: readonly string[],
  optionValueCount?: ArgvOptionValueCount,
): IterableIterator<number> {
  const options = argvBeforeOptionTerminator(argv);
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (!option.startsWith('-')) continue;
    yield index;
    index += optionValueCount?.(options, index) ?? 0;
  }
}

const ROOT_PROMPT_FLAG = '--prompt';
const ROOT_PROMPT_FLAG_PREFIX = `${ROOT_PROMPT_FLAG}=`;

export type RootPromptFlagResult =
  | { readonly ok: true; readonly text: string | undefined; readonly removedIndices: readonly number[] }
  | { readonly ok: false; readonly error: string };

export function readRootPromptFlag(args: string[], optionValueCount?: ArgvOptionValueCount): RootPromptFlagResult {
  let flagIndex = -1;
  for (const index of argvOptionIndices(args, optionValueCount)) {
    if (args[index] === ROOT_PROMPT_FLAG || args[index].startsWith(ROOT_PROMPT_FLAG_PREFIX)) {
      if (flagIndex >= 0) return { ok: false, error: '--prompt can only be given once.' };
      flagIndex = index;
    }
  }
  if (flagIndex < 0) return { ok: true, text: undefined, removedIndices: [] };

  const inline = args[flagIndex].startsWith(ROOT_PROMPT_FLAG_PREFIX);
  const text = inline ? args[flagIndex].slice(ROOT_PROMPT_FLAG_PREFIX.length) : args[flagIndex + 1];
  if (text === undefined || text.trim().length === 0) {
    return { ok: false, error: 'Missing value for --prompt. Usage: happier --prompt "<text>"' };
  }
  if (text.startsWith('-')) {
    return { ok: false, error: 'Invalid value for --prompt: the prompt cannot start with "-". Usage: happier --prompt "<text>"' };
  }

  return {
    ok: true,
    text,
    removedIndices: inline ? [flagIndex] : [flagIndex, flagIndex + 1],
  };
}

export function hasFlag(argv: readonly string[], flag: string): boolean {
  return argv.includes(flag);
}

export function readCommandPositionals(
  argv: readonly string[],
  options: Readonly<{
    startIndex?: number;
    valueFlags?: readonly string[];
  }> = {},
): string[] {
  const positionals: string[] = [];
  const valueFlags = new Set(options.valueFlags ?? []);
  let positionalOnly = false;

  for (let index = options.startIndex ?? 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (positionalOnly) {
      positionals.push(value.trim());
      continue;
    }
    if (value === '--') {
      positionalOnly = true;
      continue;
    }
    if (value.startsWith('-')) {
      if (valueFlags.has(value)) index += 1;
      continue;
    }
    positionals.push(value.trim());
  }

  return positionals;
}

export function readFlagValue(
  argv: readonly string[],
  flag: string,
  options?: Readonly<{ preserveWhitespace?: boolean }>,
): string | null {
  const idx = argv.findIndex((value) => value === flag);
  if (idx < 0) return null;
  const raw = argv[idx + 1];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return options?.preserveWhitespace ? raw : trimmed;
}

export function readIntFlagValue(
  argv: readonly string[],
  flag: string,
  options: Readonly<{ min?: number; max?: number }> = {},
): number | null {
  if (!hasFlag(argv, flag)) return null;
  const raw = readFlagValue(argv, flag);
  const parsed = raw !== null && /^-?\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (
    !Number.isSafeInteger(parsed)
    || (options.min !== undefined && parsed < options.min)
    || (options.max !== undefined && parsed > options.max)
  ) {
    const error = new Error(`Invalid ${flag}: expected an integer within the supported range.`);
    (error as Error & { code?: string }).code = 'invalid_arguments';
    throw error;
  }
  return parsed;
}

export function readJsonFlagValue(argv: readonly string[], flag: string): unknown | null {
  const raw = readFlagValue(argv, flag);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
