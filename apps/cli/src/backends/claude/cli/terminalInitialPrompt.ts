import {
  countClaudeCliOptionValues,
  countClaudeTerminalOptionValues,
  formatClaudeOptionalValueForRelaunch,
  isClaudeCliToolListOption,
  isClaudePrintFlag,
} from './flagArity';

export type ClaudeTerminalInitialPromptExtraction = Readonly<{
  prompt: string | null;
  claudeArgs: string[];
}>;

function appendPromptPart(parts: string[], value: string | null): void {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed) parts.push(trimmed);
}

export function extractClaudeTerminalInitialPrompt(
  claudeArgs: readonly string[] | null | undefined,
  initialPrompt?: string,
  options?: Readonly<{ keepPrintMode?: boolean }>,
): ClaudeTerminalInitialPromptExtraction {
  const passthroughArgs: string[] = [];
  const promptParts: string[] = initialPrompt === undefined ? [] : [initialPrompt];
  const args = claudeArgs ?? [];

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (typeof arg !== 'string') continue;

    if (arg === '--') {
      appendPromptPart(promptParts, args.slice(index + 1).join(' '));
      break;
    }

    const equals = arg.indexOf('=');
    const flag = equals < 0 ? arg : arg.slice(0, equals);
    if (isClaudePrintFlag(flag)) {
      if (options?.keepPrintMode) passthroughArgs.push(flag);
      if (equals >= 0) {
        appendPromptPart(promptParts, arg.slice(equals + 1));
      } else {
        const value = args[index + 1];
        if (value && !value.startsWith('-')) {
          appendPromptPart(promptParts, value);
          index += 1;
        }
      }
      continue;
    }

    if (arg.startsWith('-')) {
      const countOptionValues = initialPrompt === undefined ? countClaudeTerminalOptionValues : countClaudeCliOptionValues;
      const valueCount = countOptionValues(args, index);
      const end = index + 1 + valueCount;
      const inlineOptionalValue = initialPrompt !== undefined && valueCount === 1
        ? formatClaudeOptionalValueForRelaunch(arg, args[index + 1])
        : null;
      if (inlineOptionalValue) {
        passthroughArgs.push(inlineOptionalValue);
      } else if (valueCount > 1 && isClaudeCliToolListOption(arg)) {
        // Claude accepts a comma-separated tool list.
        passthroughArgs.push(arg, args.slice(index + 1, end).join(','));
      } else if (valueCount > 1) {
        // Keep each operand attached during relaunches after the first prompt is consumed.
        for (const value of args.slice(index + 1, end)) passthroughArgs.push(arg, value);
      } else {
        passthroughArgs.push(...args.slice(index, end));
      }
      index += valueCount;
      continue;
    }

    appendPromptPart(promptParts, arg);
  }

  return {
    prompt: promptParts.length > 0 ? promptParts.join(' ') : null,
    claudeArgs: passthroughArgs,
  };
}
