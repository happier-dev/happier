/** The most a person sees of a running command's output; its result keeps everything. */
export const LIVE_TOOL_OUTPUT_MAX_CHARS = 8_000;

/** Marks text whose beginning was cut. */
export const TEXT_TAIL_ELLIPSIS = '…';

export function tailTextWithEllipsis(text: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (text.length <= maxChars) return text;
  return `${TEXT_TAIL_ELLIPSIS}${text.slice(-maxChars)}`;
}

/** The end of what a running command has printed so far. */
export function tailLiveToolOutput(text: string): string {
  return tailTextWithEllipsis(text, LIVE_TOOL_OUTPUT_MAX_CHARS);
}
