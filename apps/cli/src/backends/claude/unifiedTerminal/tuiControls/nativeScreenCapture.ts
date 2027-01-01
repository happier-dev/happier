import { normalizeCapturedScreen } from '@/integrations/terminalHost/controlCapture';

/** Claude can show an upward scroll indicator immediately before native dialog key hints. */
export function isClaudeNativeDialogScrollIndicator(line: string | undefined): boolean {
    return /^\s*↑ \d+ more lines?\s*$/u.test(line ?? '');
}

/** Claude 309 can draw its session-title rule below the active native dialog footer. */
export function readClaudeNativeDialogScreenLines(text: string): string[] {
    const lines = normalizeCapturedScreen(text).split('\n');
    if (/^\s*[─━]{2,}\s+\S.*\s+[─━]+\s*$/u.test(lines.at(-1) ?? '')) lines.pop();
    return lines;
}

export function matchesClaudeRenderedLines(lines: readonly string[], expected: string, allowDescription = false): boolean {
  let text = '';
  for (let index = 0; index < lines.length; index += 1) {
    const next = lines[index]!;
    // Reconstruct only the known provider text: a soft break can occur at a space
    // or inside an unspaced word. Descriptions begin after the complete option label.
    text += expected.startsWith(text + next) ? next : ` ${next}`;
    if (text === expected) return allowDescription || index === lines.length - 1;
    if (!expected.startsWith(text)) return false;
  }
  return false;
}
