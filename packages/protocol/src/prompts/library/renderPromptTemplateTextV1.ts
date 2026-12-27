export type RenderedPromptTemplateTextV1 = Readonly<{ text: string; argumentRange?: readonly [number, number] }>;

/** The shared prompt dialect, with UTF-16 selection coordinates in rendered text. */
export function renderPromptTemplateTextV1(args: Readonly<{ templateMarkdown: string; argsText: string }>): RenderedPromptTemplateTextV1 {
  const markdown = String(args.templateMarkdown ?? '');
  const trimmedArgs = String(args.argsText ?? '').trim();
  let hasPlaceholder = false;
  let removedLength = 0;
  let tokens: string[] | undefined;
  let argumentRange: readonly [number, number] | undefined;
  let text = markdown.replace(/\$ARGUMENTS|\$([1-9]\d*)/g, (match, rawIndex: string | undefined, offset: number) => {
    hasPlaceholder = true;
    if (rawIndex === undefined) {
      if (!trimmedArgs && !argumentRange) {
        const position = offset - removedLength;
        argumentRange = [position, position];
      }
      return trimmedArgs;
    }
    if (!trimmedArgs) {
      removedLength += match.length;
      return '';
    }
    tokens ??= trimmedArgs.split(/\s+/);
    return tokens[Number.parseInt(rawIndex, 10) - 1] ?? '';
  });
  if (!hasPlaceholder && trimmedArgs) text += `\n\n${trimmedArgs}`;
  return { text, ...(argumentRange ? { argumentRange } : {}) };
}
