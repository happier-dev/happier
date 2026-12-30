export function markdownLineContentEnd(text: string, end: number): number {
    return text.charCodeAt(end - 1) === 13 /* CR */ ? end - 1 : end;
}

/** Read line content without changing the source used for UTF-16 offsets. */
export function readMarkdownLineContent(line: string): string {
    const end = markdownLineContentEnd(line, line.length);
    return end === line.length ? line : line.slice(0, end);
}
