import { argvOptionIndices } from '@/cli/commands/shared/argvFlags';
import {
  CLAUDE_CONTINUE_FLAGS,
  CLAUDE_RESUME_FLAGS,
  claudeCliFlagCanConsumeNextArg,
  claudeCliFlagHasOptionalValue,
  claudeCliFlagHasRequiredValue,
} from '@/backends/claude/cli/flagArity';

export { CLAUDE_CONTINUE_FLAGS, CLAUDE_RESUME_FLAGS };
export const CLAUDE_SESSION_ID_FLAGS = ['--session-id'] as const;

function readClaudeSessionOptionAt(args: readonly string[], index: number, names: readonly string[]): {
  index: number;
  length: number;
  name: string;
  value: string | null;
} | null {
  const arg = args[index];
  const equals = arg.indexOf('=');
  const name = equals < 0 ? arg : arg.slice(0, equals);
  if (!names.includes(name)) return null;

  if (equals >= 0) return { index, name, length: 1, value: arg.slice(equals + 1).trim() || null };

  const next = args[index + 1];
  const takesValue = claudeCliFlagHasOptionalValue(name) || claudeCliFlagHasRequiredValue(name);
  if (takesValue && next && !next.startsWith('-')) {
    return { index, name, length: 2, value: next.trim() || null };
  }
  return { index, name, length: 1, value: null };
}

export function findClaudeSessionOption(args: readonly string[] | null | undefined, names: readonly string[]) {
  if (!args) return null;
  for (const index of argvOptionIndices(args, claudeCliFlagCanConsumeNextArg)) {
    const option = readClaudeSessionOptionAt(args, index, names);
    if (option) return option;
  }
  return null;
}

export function stripClaudeSessionOptions(args: readonly string[], names: readonly string[]): string[] {
  const removed = new Set<number>();
  for (const index of argvOptionIndices(args, claudeCliFlagCanConsumeNextArg)) {
    const option = readClaudeSessionOptionAt(args, index, names);
    if (!option) continue;
    for (let i = index; i < index + option.length; i += 1) removed.add(i);
  }
  return args.filter((_, index) => !removed.has(index));
}

export function readExplicitClaudeResumeSessionIdFromArgs(args: readonly string[] | null | undefined): string | null {
  return findClaudeSessionOption(args, CLAUDE_RESUME_FLAGS)?.value ?? null;
}
