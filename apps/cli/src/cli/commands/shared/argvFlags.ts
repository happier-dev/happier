export function argvBeforeOptionTerminator(argv: readonly string[]): readonly string[] {
  const index = argv.indexOf('--');
  return index < 0 ? argv : argv.slice(0, index);
}

const ROOT_PROMPT_FLAG = '--prompt';
const ROOT_PROMPT_FLAG_PREFIX = `${ROOT_PROMPT_FLAG}=`;

export type RootPromptFlagResult = Readonly<
  | { readonly ok: true; readonly applied: boolean; readonly text: string | null; readonly args: string[] }
  | { readonly ok: false; readonly error: string }
>;

const MISSING_PROMPT_VALUE = 'Missing value for --prompt. Usage: happier --prompt "<text>"';

/**
 * Reads the root `--prompt <text>` / `--prompt=<text>` flag off the invocation. `--prompt` before
 * the option terminator is reserved by Happier, whatever option precedes it, so a value is always
 * required; after `--` nothing is scanned. The returned `args` no longer contain the flag and never
 * contain the text: the consumer decides where the prompt goes. A prompt that starts with `-` is
 * refused: it would be re-read as a flag once it sits in the positional slot.
 */
export function readRootPromptFlag(args: readonly string[]): RootPromptFlagResult {
  const scanned = argvBeforeOptionTerminator(args);
  let flagIndex = -1;
  for (let index = 0; index < scanned.length; index += 1) {
    if (scanned[index] === ROOT_PROMPT_FLAG || scanned[index].startsWith(ROOT_PROMPT_FLAG_PREFIX)) {
      if (flagIndex >= 0) return { ok: false, error: '--prompt can only be given once.' };
      flagIndex = index;
    }
  }
  if (flagIndex < 0) return { ok: true, applied: false, text: null, args: [...args] };

  const inline = args[flagIndex].startsWith(ROOT_PROMPT_FLAG_PREFIX);
  const text = inline ? args[flagIndex].slice(ROOT_PROMPT_FLAG_PREFIX.length) : args[flagIndex + 1];
  if (text === undefined || text.trim().length === 0) {
    return { ok: false, error: MISSING_PROMPT_VALUE };
  }
  if (text.startsWith('-')) {
    return { ok: false, error: 'Invalid value for --prompt: the prompt cannot start with "-". Usage: happier --prompt "<text>"' };
  }

  const removedCount = inline ? 1 : 2;
  return {
    ok: true,
    applied: true,
    text,
    args: args.filter((_, index) => index < flagIndex || index >= flagIndex + removedCount),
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
