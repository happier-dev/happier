import {
  countClaudeCliOptionValues,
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
      const nativeValueCount = countClaudeCliOptionValues(args, index);
      // The terminal's positional prompt historically follows one separated option value.
      const valueCount = initialPrompt === undefined ? Math.min(1, nativeValueCount) : nativeValueCount;
      const end = index + 1 + valueCount;
      if (arg === '--mcp-config' && valueCount > 1) {
        // Repeated flags keep every config bound after the one-time prompt is consumed.
        for (const value of args.slice(index + 1, end)) passthroughArgs.push(arg, value);
      } else if (valueCount > 1 && isClaudeCliToolListOption(arg)) {
        // Claude accepts a comma-separated list. Keep the tool operands bound on legacy retries.
        passthroughArgs.push(arg, args.slice(index + 1, end).join(','));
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
