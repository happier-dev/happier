import { MARKDOWN_OPTIONS_CLOSE, MARKDOWN_OPTIONS_OPEN } from '../markdownOptions';

export type IncompleteMarkdownBlockKind = 'options' | 'table';

function isTableSeparator(line: string): boolean {
    const separatorLine = line.trim();
    return /^[|\s\-:=]*$/.test(separatorLine) && separatorLine.includes('-');
}

export function readIncompleteMarkdownBlockKind(source: string): IncompleteMarkdownBlockKind | null {
    const firstBreak = source.indexOf('\n');
    const firstLine = firstBreak < 0 ? source : source.slice(0, firstBreak);

    const trimmedFirstLine = firstLine.trim();
    if (trimmedFirstLine.startsWith(MARKDOWN_OPTIONS_OPEN)) {
        const closed = firstBreak >= 0 && source.slice(firstBreak + 1).split('\n').some((line) => line.trim() === MARKDOWN_OPTIONS_CLOSE);
        return closed ? null : 'options';
    }

    if (firstBreak >= 0 && firstLine.includes('|') && source.indexOf('\n', firstBreak + 1) < 0
        && isTableSeparator(source.slice(firstBreak + 1))) {
        return 'table';
    }

    return null;
}
