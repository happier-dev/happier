/** Everything that goes into the project with one press: pages as text, pictures as bytes, `null` for a file that goes away. */
export type AppMapFile = Readonly<{
    path: string;
    content: string | Uint8Array | null;
    /** The text the page had when it was read; the writer refuses the page if it has another one by now. */
    previousText?: string;
}>;
export type AppMapWriteWay = 'pull_request' | 'commit';
export type AppMapWriteResult =
    | Readonly<{ kind: 'committed'; branch: string }>
    | Readonly<{ kind: 'pull_request'; number: number | null; url: string }>
    /** Nothing was written. `message` is the owner's reason; `readOnly`: the computer doesn't let these files be written; `changed`: the project has something else by now. */
    | Readonly<{ kind: 'refused'; message: string; readOnly?: true; changed?: true }>
    | Readonly<{ kind: 'not_run' }>
    | Readonly<{ kind: 'unknown'; message: string }>
    /** The owner's acknowledged effects before it stopped. */
    | Readonly<{ kind: 'partly'; message: string; paths: readonly string[]; branch: string; leftover: string | null }>;

/** Where a map goes, and the one function that writes it. The caller resolves both; without it nothing offers to write. */
export type AppMapWriter = Readonly<{
    repository: string;
    ways: readonly AppMapWriteWay[];
    visibility: 'private' | 'public' | 'unknown';
    branch: string;
    openUrl: (url: string) => void;
    write: (input: Readonly<{ way: AppMapWriteWay; title: string; files: readonly AppMapFile[] }>, signal: AbortSignal) => Promise<AppMapWriteResult>;
}>;
