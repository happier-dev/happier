import { ScmCommitOidSchema } from '@happier-dev/protocol/scm/commitPublication';

import { runGitCheckpointCommand } from './gitCheckpointCommands';

export type GitHeadReflogStart = Readonly<{
    cwd: string;
    newestEntry: string | null;
}>;

type GitHeadReflogEnd = Readonly<{
    start: GitHeadReflogStart;
    entries: readonly string[];
}>;

const REFLOG_PAGE_SIZE = 16;

/** Ask Git for the current checkout's HEAD log, regardless of its ref backend. */
async function readGitHeadReflogPage(cwd: string, count: number, skip: number): Promise<readonly string[] | undefined> {
    try {
        const result = await runGitCheckpointCommand({
            cwd,
            args: [
                'log', '-g', '--ignore-missing', '--no-color', '--no-notes', '--no-show-signature',
                // Raw date selectors stay fixed as entries are prepended. They are never used as a clock filter.
                '-z', '--date=raw', '--format=%H%x00%gD%x00%gs', `--max-count=${count}`, `--skip=${skip}`, 'HEAD', '--',
            ],
            env: { GIT_NO_LAZY_FETCH: '1' },
        });
        if (!result.success) return undefined;
        const fields = result.stdout.split('\0');
        if (fields.pop() !== '' || fields.length % 3 !== 0 || fields.length > count * 3) return undefined;
        const entries: string[] = [];
        for (let index = 0; index < fields.length; index += 3) {
            entries.push(fields.slice(index, index + 3).join('\0'));
        }
        return entries;
    } catch {
        return undefined;
    }
}

async function readGitHeadReflogBoundary(cwd: string, count: number) {
    try {
        // Git's reflog walk falls back to the symbolic branch if the checkout's HEAD log is missing.
        const [reflog, entries] = await Promise.all([
            runGitCheckpointCommand({ cwd, args: ['reflog', 'exists', 'HEAD'], env: { LC_ALL: 'C' } }),
            readGitHeadReflogPage(cwd, count, 0),
        ]);
        return { reflog, entries };
    } catch {
        return undefined;
    }
}

export async function snapshotGitHeadReflog(cwd: string | undefined): Promise<GitHeadReflogStart | undefined> {
    if (!cwd) return undefined;
    const boundary = await readGitHeadReflogBoundary(cwd, 1);
    if (!boundary) return undefined;
    const { reflog, entries } = boundary;
    if (reflog.success) return entries?.[0] ? { cwd, newestEntry: entries[0] } : undefined;
    // Git positively identified a directory outside a repository.
    if (reflog.exitCode === 128 && reflog.stderr.startsWith('fatal: not a git repository (or any of the parent directories):')) {
        return { cwd, newestEntry: null };
    }
    // A missing log in an existing checkout is an empty boundary only when HEAD is also unborn.
    if (reflog.exitCode !== 1 || entries?.length !== 0) return undefined;
    try {
        const head = await runGitCheckpointCommand({ cwd, args: ['rev-parse', '--verify', '--quiet', 'HEAD'] });
        return head.exitCode === 1 && !head.stderr ? { cwd, newestEntry: null } : undefined;
    } catch {
        return undefined;
    }
}

export async function snapshotGitHeadReflogEnd(start: GitHeadReflogStart | undefined): Promise<GitHeadReflogEnd | undefined> {
    if (!start) return undefined;
    const boundary = await readGitHeadReflogBoundary(start.cwd, REFLOG_PAGE_SIZE);
    return boundary?.reflog.success && boundary.entries ? { start, entries: boundary.entries } : undefined;
}

function commitFromEntry(entry: string): string | undefined {
    const [sha, , message] = entry.split('\0');
    const commit = /^commit(?: \((?:initial|amend|merge)\))?: /.test(message);
    const mergeCommit = message.startsWith('merge ') && !message.endsWith(': Fast-forward');
    if (!commit && !mergeCommit) return undefined;
    const parsed = ScmCommitOidSchema.safeParse(sha);
    return parsed.success ? parsed.data : undefined;
}

/** Select the last commit/amend/merge entry before turn end and after the opening boundary. */
export async function readGitTurnCommit(end: GitHeadReflogEnd | undefined): Promise<string | undefined> {
    if (!end) return undefined;
    const { cwd, newestEntry } = end.start;
    let entries = end.entries;
    let offset = 0;
    let latestCommit: string | undefined;
    while (true) {
        const boundary = newestEntry === null ? -1 : entries.indexOf(newestEntry);
        for (const entry of (boundary === -1 ? entries : entries.slice(0, boundary))) {
            latestCommit ??= commitFromEntry(entry);
        }
        if (boundary !== -1) {
            if (!latestCommit || newestEntry === null || entries.lastIndexOf(newestEntry) !== boundary) return undefined;
            if (boundary === entries.length - 1 && entries.length === REFLOG_PAGE_SIZE) {
                // A repeated opening record can straddle pages. Recheck the overlap before deciding.
                const next = await readGitHeadReflogPage(cwd, 2, offset + boundary);
                if (next?.[0] !== newestEntry || next[1] === newestEntry) return undefined;
            }
            return latestCommit;
        }
        if (newestEntry === null && latestCommit) return latestCommit;
        if (entries.length < REFLOG_PAGE_SIZE) return undefined;
        const last = entries.at(-1);
        offset += entries.length - 1;
        const next = await readGitHeadReflogPage(cwd, REFLOG_PAGE_SIZE, offset);
        // If records shifted between pages, the captured turn boundary can no longer be compared safely.
        if (!next || next.length <= 1 || next[0] !== last) return undefined;
        entries = next;
    }
}
