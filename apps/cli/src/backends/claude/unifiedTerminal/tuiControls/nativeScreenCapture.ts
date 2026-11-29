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
