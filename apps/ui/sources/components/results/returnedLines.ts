/**
 * The line a step's kept report has for a file that came back: its name and version, then the id later steps read it by,
 * and what couldn't be done with it, if anything.
 */
const RETURNED_LINE = /^(.+) \(Artifact ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\)(: .+)?$/u;

/** Whether these words name a file that came back. */
export function namesReturnedFile(words: string): boolean {
    return words.split('\n').some(line => RETURNED_LINE.test(line));
}

export type ReturnedTextFile = Readonly<{ artifactId: string; title: string; bodyVersion: number | undefined }>;

/** The files a stored answer names, in its order. */
export function readReturnedFiles(words: string): readonly ReturnedTextFile[] {
    return words.split('\n').flatMap(line => {
        const returned = RETURNED_LINE.exec(line);
        if (returned === null) return [];
        const versioned = /^(.+), version (\d+)$/u.exec(returned[1]!);
        return [{ artifactId: returned[2]!, title: versioned?.[1] ?? returned[1]!, bodyVersion: versioned ? Number(versioned[2]) : undefined }];
    });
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
        if (returned === null) return [line];
        const [, name, id, problem] = returned;
        return problem ? [name! + problem] : shows === 'all' || shows?.has(id!) ? [] : [name!];
    }).join('\n');
}
