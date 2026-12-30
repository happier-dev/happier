import type { ScmLogEntry, ScmLogListResponse } from '@happier-dev/protocol/scm';

/** An older daemon may ignore `range: incoming`; never show its current-branch page as commits to pull. */
export function selectScmIncomingLogEntries(response: ScmLogListResponse): readonly ScmLogEntry[] | null {
    return response.success && response.rangeApplied === true ? response.entries ?? [] : null;
}

export type GitTimelineCommit = Pick<ScmLogEntry, 'sha' | 'shortSha' | 'authorName' | 'timestamp' | 'subject'> & {
    relation: 'local' | 'shared' | 'incoming' | 'unknown';
};
export type GitTimelineGroup = Readonly<{
    label: 'earlier-today' | 'yesterday' | 'older';
    commits: readonly GitTimelineCommit[];
}>;
export type GitTimeline = Readonly<{
    now: { changedCount: number };
    origin: { kind: 'before'; name: string; sha: string } | { kind: 'beyond-loaded'; name: string } | null;
    groups: readonly GitTimelineGroup[];
    incomingAvailable: boolean;
}>;

export function projectGitTimeline(input: Readonly<{
    now: number;
    changedCount: number;
    behind: number;
    upstream: string | null;
    upstreamOid?: string | null;
    current: readonly ScmLogEntry[];
    incoming: readonly ScmLogEntry[] | null;
}>): GitTimeline {
    const { upstream, upstreamOid } = input;
    const current: GitTimelineCommit[] = input.current.map((entry) => ({
        sha: entry.sha, shortSha: entry.shortSha, subject: entry.subject,
        authorName: entry.authorName, timestamp: entry.timestamp,
        relation: entry.upstreamMembership && entry.upstreamMembership.tipOid === upstreamOid
            ? (entry.upstreamMembership.contains ? 'shared' : 'local')
            : 'unknown',
    }));
    const currentShas = new Set(current.map((entry) => entry.sha));
    const incoming: GitTimelineCommit[] = (input.incoming ?? [])
        .filter((entry) => !currentShas.has(entry.sha))
        .map((entry) => ({
            sha: entry.sha, shortSha: entry.shortSha, subject: entry.subject,
            authorName: entry.authorName, timestamp: entry.timestamp,
            relation: 'incoming',
        }));

    let origin: GitTimeline['origin'] = null;
    if (upstream && upstreamOid) {
        if (currentShas.has(upstreamOid) || incoming.some(({ sha }) => sha === upstreamOid)) {
            origin = { kind: 'before', sha: upstreamOid, name: upstream };
        } else if (input.behind === 0) {
            origin = { kind: 'beyond-loaded', name: upstream };
        }
    }

    const now = new Date(input.now);
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const yesterdayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
    const groups: Array<{ label: GitTimelineGroup['label']; commits: GitTimelineCommit[] }> = [];
    for (const commit of [...incoming, ...current]) {
        const label = commit.timestamp >= todayStart ? 'earlier-today'
            : commit.timestamp >= yesterdayStart ? 'yesterday' : 'older';
        const last = groups[groups.length - 1];
        if (last?.label === label) last.commits.push(commit);
        else groups.push({ label, commits: [commit] });
    }
    return {
        now: { changedCount: input.changedCount },
        origin,
        groups,
        incomingAvailable: input.behind === 0 || input.incoming !== null,
    };
}
