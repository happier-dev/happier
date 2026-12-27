import { tokenizeShellWords } from '@happier-dev/protocol/tools/shellWords';

type ShellSplitResult =
  | { ok: true; segments: string[] }
  | { ok: false };

type ShellSplitOp = 'seq' | 'pipe' | 'and' | 'or' | 'bg';
type ShellSplitItem = { segment: string; opBefore: ShellSplitOp | null };
type ShellSplitDetailedResult =
  | { ok: true; items: ShellSplitItem[] }
  | { ok: false };

function matchesPrefixTokenBoundary(command: string, prefix: string): boolean {
  if (!command || !prefix) return false;
  if (!command.startsWith(prefix)) return false;
  if (command.length === prefix.length) return true;
  if (prefix.endsWith(' ')) return true;
  return command[prefix.length] === ' ';
}

/**
 * Split a shell command into top-level segments by control operators (`&&`, `||`, `|`, `;`, `&`, newlines).
 *
 * This is a conservative parser:
 * - It respects single/double quotes and backslash escapes.
 * - If we detect command substitution/backticks (`$(` or `` ` ``), we fail-closed (ok: false).
 * - If quotes are unbalanced, we fail-closed (ok: false).
 */
export function splitShellCommandTopLevel(command: string): ShellSplitResult {
  const detailed = splitShellCommandTopLevelDetailed(command);
  if (!detailed.ok) return { ok: false };
  return { ok: true, segments: detailed.items.map((it) => it.segment) };
}

function splitShellCommandTopLevelDetailed(command: string, dropStderrRedirects = false): ShellSplitDetailedResult {
  const src = command.trim();
  if (!src) return { ok: true, items: [] };

  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  const items: ShellSplitItem[] = [];
  let current = '';
  let currentOpBefore: ShellSplitOp | null = null;

  const flush = () => {
    const trimmed = current.trim();
    if (trimmed.length > 0) items.push({ segment: trimmed, opBefore: currentOpBefore });
    current = '';
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];

    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }

    // Inside single quotes a backslash is an ordinary character.
    if (ch === '\\' && !inSingle) {
      current += ch;
      escaped = true;
      continue;
    }

    if (!inDouble && ch === '\'') {
      inSingle = !inSingle;
      current += ch;
      continue;
    }

    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      current += ch;
      continue;
    }

    // Substitution executes in double quotes too; single quotes alone make it literal.
    if (!inSingle) {
      if (ch === '`') return { ok: false };
      if (ch === '$' && /^\$(?:[(\\]|\{(?!\w+\}))/.test(src.slice(i))) return { ok: false };
    }
    if (!inSingle && !inDouble) {
      // $'…' has its own escapes, and a comment hides quotes from the shell.
      if (ch === '$' && src[i + 1] === '\'') return { ok: false };
      // Brackets start a subshell or a process substitution, or define a function.
      if (ch === '(' || ch === ')') return { ok: false };
      if (ch === '#' && (i === 0 || /[\s;&|]/.test(src[i - 1]))) return { ok: false };

      if (dropStderrRedirects && process.platform !== 'win32' && ch === '2' && (i === 0 || /[ \t]/.test(src[i - 1]))) {
        const redirect = ['2>/dev/null', '2>&1'].find(value =>
          src.startsWith(value, i) && /^(?:[ \t\n;|&]|$)/.test(src.slice(i + value.length, i + value.length + 1)));
        if (redirect) {
          current += ' ';
          i += redirect.length - 1;
          continue;
        }
      }

      // Control operators.
      if (ch === '\n' || ch === ';') {
        flush();
        currentOpBefore = 'seq';
        continue;
      }

      if (ch === '&') {
        const isAnd = src[i + 1] === '&';
        if (isAnd) i++; // consume second &
        flush();
        currentOpBefore = isAnd ? 'and' : 'bg';
        continue;
      }

      if (ch === '|') {
        const isOr = src[i + 1] === '|';
        if (isOr) i++; // consume second |
        flush();
        currentOpBefore = isOr ? 'or' : 'pipe';
        continue;
      }
    }

    current += ch;
  }

  if (escaped || inSingle || inDouble) return { ok: false };
  flush();
  return { ok: true, items };
}

type ShellAllowPattern =
  | { kind: 'exact'; value: string }
  | { kind: 'prefix'; value: string };

function isSegmentAllowed(segment: string, patterns: ShellAllowPattern[]): boolean {
  const raw = segment.trim();
  if (!raw) return false;

  for (const p of patterns) {
    if (p.kind === 'exact') {
      if (raw === p.value) return true;
    }
  }

  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(raw)) return false;
  const effective = raw;
  const firstWord = effective.split(/\s+/).filter(Boolean)[0] ?? '';

  for (const p of patterns) {
    if (p.kind !== 'prefix') continue;
    const normalizedPrefix = p.value.trim();
    if (!normalizedPrefix) continue;

    // Command-name pattern: `git:*` should match `git ...` but not `github ...`.
    if (!/\s/.test(normalizedPrefix)) {
      if (firstWord === normalizedPrefix) return true;
      continue;
    }

    if (matchesPrefixTokenBoundary(effective, normalizedPrefix)) return true;
  }

  return false;
}

/**
 * Check whether a shell command is allowed by a set of explicit allow patterns.
 *
 * If the command contains control operators, we only allow it when *every* top-level segment is allowed.
 * This prevents `git:*` from accidentally allowing `git status && rm -rf ...`.
 */
export function isShellCommandAllowed(command: string, patterns: ShellAllowPattern[]): boolean {
  const raw = command.trim();
  if (!raw) return false;

  // Exact match on the full command always wins (including chained/piped commands).
  for (const p of patterns) {
    if (p.kind === 'exact' && p.value === raw) return true;
  }

  if (hasUnquotedRedirection(raw)) return false;

  const split = splitShellCommandTopLevelDetailed(raw);
  if (!split.ok) return false;

  for (const item of split.items) {
    if (!isSegmentAllowed(item.segment, patterns)) return false;
  }

  return split.items.length > 0;
}

/** Every segment is a named reading command, or has literal words the caller accepts. */
export function isReadingShellCommandAllowed(
  command: string,
  patterns: ShellAllowPattern[],
  acceptsArgv: (argv: readonly string[]) => boolean,
): boolean {
  if (command.trim().includes('\r')) return false;
  const split = splitShellCommandTopLevelDetailed(command, true);
  return split.ok && split.items.length > 0 && split.items.every(({ segment }) => {
    if (hasUnquotedRedirection(segment)) return false;
    if (isSegmentAllowed(segment, patterns)) return true;
    // cmd.exe and PowerShell read these characters differently.
    if (process.platform === 'win32' && /[\\%'!^]/u.test(segment)) return false;
    const argv = tokenizeShellWords(segment, { allowEmbeddedTilde: true });
    return argv !== null && acceptsArgv(argv);
  });
}

function hasUnquotedRedirection(command: string): boolean {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (const ch of command) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      escaped = true;
      continue;
    }
    if (ch === '\'' && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && (ch === '<' || ch === '>')) return true;
  }

  return escaped || inSingle || inDouble;
}
