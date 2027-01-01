export const MARKDOWN_OPTIONS_OPEN = '<options>';
export const MARKDOWN_OPTIONS_CLOSE = '</options>';
export const MARKDOWN_OPTION_OPEN = '<option>';
const MARKDOWN_OPTION_CLOSE = '</option>';

/** Only a complete, dedicated option line is an interactive choice. */
export function readMarkdownOption(line: string): string | null {
    const trimmed = line.trim();
    if (
        trimmed.length >= MARKDOWN_OPTION_OPEN.length + MARKDOWN_OPTION_CLOSE.length
        && trimmed.charCodeAt(0) === 60
        && trimmed.startsWith(MARKDOWN_OPTION_OPEN)
        && trimmed.endsWith(MARKDOWN_OPTION_CLOSE)
        && !trimmed.includes('\n')
    ) {
        return trimmed.slice(MARKDOWN_OPTION_OPEN.length, -MARKDOWN_OPTION_CLOSE.length);
    }
    return null;
}
