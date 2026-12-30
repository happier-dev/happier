/** The line a step's kept report has for a file that came back: its name and version, then the id later steps read it by. */
const RETURNED_LINE = /^(.+) \(Artifact ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\)$/u;

/** Whether these words name a file that came back. */
export function namesReturnedFile(words: string): boolean {
    return words.split('\n').some(line => RETURNED_LINE.test(line));
}

/**
 * The words of a stored answer as a person reads them: a file that came back keeps its name, without the id. A file the
 * page itself `shows` as a result (or `all` of them, in a short line above them) is left out, so that it isn't named
 * twice. The stored answer stays as it is.
 */
export function readReturnedLines(words: string, shows?: ReadonlySet<string> | 'all'): string {
    if (!namesReturnedFile(words)) return words;
    return words.split('\n').flatMap(line => {
        const returned = RETURNED_LINE.exec(line);
        return returned === null ? [line] : shows === 'all' || shows?.has(returned[2]!) ? [] : [returned[1]!];
    }).join('\n');
}
