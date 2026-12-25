import { maybeParseJson } from './parseJson.js';
import { isShellToolNameAlias } from '../tools/v2/aliases.js';
import { tokenizeShellWords } from '../tools/shellWords.js';

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as UnknownRecord;
}

const GENERIC_EXECUTE_TITLES = new Set([
  'execute',
  'shell',
  'bash',
  'run shell command',
  'run terminal command',
  'run command',
  'execute shell command',
  'execute terminal command',
  'execute command',
  'shell command',
]);

function normalizeExecuteTitleLabel(value: string): string {
  return value.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
}

function normalizeTitleSourcedCommand(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const command = value.trim().replace(/\s+/g, ' ');
  if (!command) return null;
  if (GENERIC_EXECUTE_TITLES.has(normalizeExecuteTitleLabel(command))) return null;

  const prefixed = command.match(
    /^(shell|bash|execute|run shell command|run terminal command|run command|execute shell command|execute terminal command|execute command)\s*:\s*(.+)$/i,
  );
  const stripped = prefixed?.[2]?.trim();
  if (stripped && !GENERIC_EXECUTE_TITLES.has(normalizeExecuteTitleLabel(stripped))) return stripped;
  return command;
}

function isShellLikeToolCall(value: UnknownRecord): boolean {
  const kind = typeof value.kind === 'string' ? value.kind.trim().toLowerCase() : '';
  if (kind === 'execute') return true;
  const toolName = typeof value.toolName === 'string' ? value.toolName.trim() : '';
  return isShellToolNameAlias(toolName);
}

function extractCommandArrayLike(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const parts: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') return null;
    parts.push(item);
  }
  return parts;
}

function unwrapShellWrapper(argv: readonly string[]): string | null {
  if (
    argv.length >= 3 &&
    (argv[0] === 'bash' || argv[0] === '/bin/bash' || argv[0] === 'zsh' || argv[0] === '/bin/zsh') &&
    argv[1] === '-lc' &&
    typeof argv[2] === 'string'
  ) {
    return argv[2];
  }
  return null;
}

function extractStringCommand(command: string): string {
  const trimmed = command.trim();
  const argv = tokenizeShellWords(trimmed);
  // Decode only a complete literal wrapper; never hide trailing operations or arguments.
  return (argv?.length === 3 ? unwrapShellWrapper(argv) : null) ?? trimmed;
}

// Plain values set for the command that follows them. An assignment that stands alone (`A=1 && …`) or runs a
// command itself (`A=$(…)`) is part of what happens and stays.
const LEADING_ENV_ASSIGNMENTS = /^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"`$]*"|'[^']*'|[^\s"'`();&|<>]*)[^\S\n]+)+(?!\s*[;&|])/;

function stripLeadingEnvAssignments(input: string): string {
  return input.trim().replace(LEADING_ENV_ASSIGNMENTS, '');
}

function stripLeadingUnsetPrelude(input: string): string {
  const trimmed = input.trimStart();
  if (!trimmed.startsWith('unset ')) return input;
  const match = trimmed.match(/^unset(?:\s+[A-Za-z_][A-Za-z0-9_]*)+\s*;\s*/);
  if (!match) return input;
  return trimmed.slice(match[0].length);
}

export function stripShellCommandPreludeForDisplay(command: string): string {
  let out = command.trim();
  for (let i = 0; i < 5; i += 1) {
    const next = stripLeadingUnsetPrelude(stripLeadingEnvAssignments(out)).trim();
    if (next === out) break;
    out = next;
  }
  return out;
}

export function extractShellCommand(input: unknown): string | null {
  const parsed = maybeParseJson(input);

  const rawArgvArray = extractCommandArrayLike(parsed);
  if (rawArgvArray && rawArgvArray.length > 0) {
    return unwrapShellWrapper(rawArgvArray) ?? rawArgvArray.join(' ');
  }

  const obj = asRecord(parsed);
  if (!obj) return null;

  const command = obj.command;
  if (typeof command === 'string' && command.trim()) {
    return extractStringCommand(command);
  }

  const commandArray = extractCommandArrayLike(command);
  if (commandArray && commandArray.length > 0) {
    return unwrapShellWrapper(commandArray) ?? commandArray.join(' ');
  }

  const cmd = obj.cmd;
  if (typeof cmd === 'string' && cmd.trim()) {
    return extractStringCommand(cmd);
  }

  const cmdArray = extractCommandArrayLike(cmd);
  if (cmdArray && cmdArray.length > 0) {
    return extractShellCommand({ command: cmdArray });
  }

  const argvArray = extractCommandArrayLike(obj.argv);
  if (argvArray && argvArray.length > 0) {
    return extractShellCommand({ command: argvArray });
  }

  const itemsArray = extractCommandArrayLike(obj.items);
  if (itemsArray && itemsArray.length > 0) {
    return extractShellCommand({ command: itemsArray });
  }

  const toolCall = asRecord(obj.toolCall);
  if (toolCall) {
    const rawInput = toolCall ? asRecord(toolCall.rawInput) : null;
    if (rawInput) {
      const rawInputCommand = extractShellCommand(rawInput);
      if (rawInputCommand) return rawInputCommand;
    }

    if (isShellLikeToolCall(toolCall)) {
      return normalizeTitleSourcedCommand(toolCall.title);
    }
  }

  return null;
}
