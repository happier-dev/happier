import type { PluginActionResultById } from '@happier-dev/plugin-sdk/actions';

/** Answers of the host's own Actions, in the shapes they return, for two Projects and the person's Workflows. */
export const NOW = Date.parse('2026-12-29T10:00:00.000Z');

export function projectRow(projectKey: string, rootPath: string, overrides: object = {}) {
    return {
        serverId: 'home', rootPath, projectKey: { serverId: 'home', id: projectKey },
        project: { serverId: 'home', projectKey }, workspaceAddress: { serverId: 'home', workspaceId: `ref-${projectKey}`, machineId: 'machine', rootPath },
        machineId: 'machine', sourceId: `ref-${projectKey}`, hidden: false, pinned: false, listed: true, reachable: true, worktrees: null,
        ...overrides,
    };
}

export function savedRow(definitionId: string, title: string, purpose?: 'test' | 'suite') {
    return { definitionId, ...(purpose ? { purpose } : {}), contentStatus: 'available', metadata: { title } };
}

export function fileRow(name: string, purpose?: 'test' | 'suite', overrides: object = {}) {
    const path = `.happier/workflows/${name}.yaml`;
    return { workflow: `repo:${path}`, path, status: 'available', consent: 'trusted', ...(purpose ? { purpose } : {}), ...overrides };
}

type MembershipRow = PluginActionResultById['workflow.run.list']['runs'][number];
type AddressedSummary = Extract<PluginActionResultById['workflow.run.summaries'], { runSummaries: unknown }>['runSummaries'][number];

export function run(runId: string, state: MembershipRow['state'], minutesAgo: number, overrides: { attentionRequired?: boolean; failureUnseen?: boolean; finishedAt?: string | null; workflowCustodyState?: MembershipRow['workflowCustodyState'] } = {}) {
    const at = new Date(NOW - minutesAgo * 60_000).toISOString();
    return { runId, state, attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false,
        createdAt: at, startedAt: at, finishedAt: state === 'running' ? null : at, workflowCustodyState: state === 'running' ? 'pending' as const : 'settled' as const, ...overrides };
}

export function member(workflowRef: string, outcome: string, minutesAgo: number, index?: number) {
    return { workflowRef, blockId: `run-${workflowRef}`, outcome, at: new Date(NOW - minutesAgo * 60_000).toISOString(),
        ...(index === undefined ? {} : { row: [{ blockId: 'table', index }] }) };
}

type Run = ReturnType<typeof run>;
type Runs = Readonly<Record<string, Run | readonly Run[] | undefined>>;
type RepositoryWorkflow = Readonly<{ projectIdentity: string; branch: string | null; normalizedRef: string }>;

function runsOf(value: Runs[string]): Run[] {
    return [value ?? []].flat();
}

function membershipRow(row: Run, sourceArtifactId: string | null): MembershipRow {
    const { runId, state, attentionRequired, failureUnseen, invocationAttentionRequired, createdAt, finishedAt, workflowCustodyState } = row;
    return {
        id: runId, sourceArtifactId, ownerAccountId: 'alice', visibleTeamId: null, origin: { kind: 'direct' }, state,
        attentionRequired, failureUnseen, invocationAttentionRequired, attentionSeenFailureAt: null,
        revision: 1, machineId: 'machine', workflowCustodyState, originDeliveryAckRevision: null,
        availability: { pause: false, resumeBoundary: false, restoreWorkspace: false, cancel: false, inspectExecution: false, disabledReasons: [] },
        createdAt, updatedAt: finishedAt ?? createdAt, finishedAt,
    };
}

export type QaHostFixture = Readonly<{
    projects?: readonly object[];
    saved?: readonly object[];
    /** Files per checkout folder; a thrown answer is a computer that is off. */
    files?: Readonly<Record<string, readonly object[] | Error>>;
    /** The branch of each checkout folder; a missing one is a detached checkout. */
    branches?: Readonly<Record<string, string>>;
    /** What a Run records as the Project of a checkout folder; the folder itself without an entry. */
    projectKeys?: Readonly<Record<string, string>>;
    /** The newest Runs of saved definitions, newest first. */
    runs?: Runs;
    /** Repository Run histories by checkout Project identity and file, newest first. */
    fileRuns?: Readonly<Record<string, Runs>>;
    /** The Runs that need the person, by definition. */
    needsYou?: Readonly<Record<string, Readonly<{ runId: string; count: number }>>>;
    /** The verdicts of Runs, by Run. */
    results?: Readonly<Record<string, Readonly<{ purpose?: string; outcome?: string; at?: string; memberResults?: readonly object[] }>
        & Pick<AddressedSummary, 'failedStepInvocationId' | 'origin' | 'ownerAccountId' | 'workspaceRefId'>>>;
}>;

/** Answers the reads of the page. Any other Action is the test's own. */
export function answerQaRead(fixture: QaHostFixture, action: unknown, input: unknown, directory?: string): unknown {
    const { repositoryOnly, sourceArtifactIds, runIds, repositoryWorkflows, recent: recentCount, states, cursor, limit, order } = (input ?? {}) as Readonly<{
        repositoryOnly?: boolean; sourceArtifactIds?: readonly string[]; recent?: number; runIds?: readonly string[];
        repositoryWorkflows?: readonly RepositoryWorkflow[]; states?: readonly MembershipRow['state'][]; cursor?: string; limit?: number; order?: 'finished_at';
    }>;
    const runsForFile = ({ projectIdentity, branch, normalizedRef }: RepositoryWorkflow) =>
        runsOf((fixture.fileRuns?.[JSON.stringify([projectIdentity, branch])] ?? fixture.fileRuns?.[projectIdentity])?.[normalizedRef]);
    if (action === 'projects.list') return { items: fixture.projects ?? [], truncated: false, coverage: 'complete' };
    if (action === 'workflow.definition.list' && repositoryOnly) {
        const files = fixture.files?.[directory ?? ''] ?? [];
        if (files instanceof Error) throw files;
        const branch = fixture.branches?.[directory ?? ''];
        return { definitions: [], repoWorkflows: files, ...(branch ? { repoSource: { branch, checkout: { projectKey: fixture.projectKeys?.[directory!] ?? directory } } } : {}) };
    }
    if (action === 'workflow.definition.list') return { definitions: fixture.saved ?? [] };
    if (action === 'workflow.run.list') {
        const addressed = repositoryWorkflows
            ? repositoryWorkflows.flatMap((source, index) => runsForFile(source).map(run => ({ run, id: null, index })))
            : (sourceArtifactIds ?? []).flatMap(id => runsOf(fixture.runs?.[id]).map(run => ({ run, id, index: null })));
        const timeOf = (run: Run) => order === 'finished_at' ? run.finishedAt ?? '' : run.createdAt;
        const compareDescending = (left: string, right: string) => left > right ? -1 : left < right ? 1 : 0;
        const compare = (run: Run, time: string, id: string) =>
            compareDescending(timeOf(run), time) || compareDescending(run.runId, id);
        const [cursorOrder, time, id] = cursor === undefined ? [] : JSON.parse(cursor);
        if (cursor !== undefined && (cursorOrder !== (order ?? null) || typeof time !== 'string' || typeof id !== 'string')) {
            throw new Error('Invalid history cursor');
        }
        const sorted = addressed.filter(({ run }) => (states === undefined || states.includes(run.state))
            && (!repositoryWorkflows || !states?.includes('failed') || run.workflowCustodyState === 'settled')
            && (cursor === undefined || compare(run, time, id) > 0))
            .sort(({ run: left }, { run: right }) => compare(left, timeOf(right), right.runId));
        const pageSize = limit ?? 128; // Home's ordinary storage page when the Action omits a limit.
        const visible = sorted.slice(0, pageSize);
        return {
            projection: 'membership', metadataByRunId: {}, runs: visible.map(({ run, id }) => membershipRow(run, id)),
            ...(repositoryWorkflows ? { repositoryWorkflowIndexByRunId: Object.fromEntries(visible.map(({ run, index }) => [run.runId, index])) } : {}),
            ...(pageSize < sorted.length ? {
                nextCursor: JSON.stringify([order ?? null, timeOf(visible[pageSize - 1]!.run), visible[pageSize - 1]!.run.runId]),
            } : {}),
        };
    }
    if (action === 'workflow.run.summaries' && runIds) {
        const histories = [fixture.runs, ...Object.values(fixture.fileRuns ?? {})];
        const byId = new Map(histories.flatMap(runs => Object.values(runs ?? {}).flatMap(runsOf)).map(row => [row.runId, row]));
        return { runSummaries: runIds.map(runId => {
            const result = fixture.results?.[runId];
            const at = result?.outcome === undefined ? undefined : result.at ?? byId.get(runId)?.finishedAt ?? undefined;
            return { runId, ...result, ...(at ? { at } : {}) };
        }) };
    }
    if (action === 'workflow.run.summaries' && repositoryWorkflows) return { repositoryWorkflowSummaries: repositoryWorkflows.map(source => {
        const lastRun = runsForFile(source).find(({ state }) => state === 'succeeded' || state === 'failed' || state === 'cancelled');
        if (!lastRun) return { ...source, lastRun: null };
        const { workflowCustodyState: _workflowCustodyState, ...summary } = lastRun;
        return { ...source, lastRun: { ...summary, errorCode: null } };
    }) };
    if (action === 'workflow.run.summaries') return {
        summaries: (sourceArtifactIds ?? []).map(sourceArtifactId => {
            const recent = runsOf(fixture.runs?.[sourceArtifactId]);
            const lastRun = recent[0] ? { ...recent[0], canEdit: true } : null;
            const needs = fixture.needsYou?.[sourceArtifactId];
            return { sourceArtifactId, lastRun, recent: recentCount === undefined ? recent : recent.slice(0, recentCount), needsYouCount: needs?.count ?? 0, needsYouRunId: needs?.runId ?? null };
        }),
        remainingSourceArtifactIds: [],
    };
    return undefined;
}

export const LEDGER_AND_STORE = {
    projects: [projectRow('ledger', '/work/ledger'), projectRow('storefront', '/work/storefront')],
    saved: [
        savedRow('signin', 'Sign in with an expired link', 'test'),
        savedRow('invoice', 'Send an invoice to two people', 'test'),
        savedRow('refund', 'Refund part of a payment', 'test'),
        savedRow('phone', 'Approve a split on the phone', 'test'),
        savedRow('import', 'Import last year’s invoices', 'test'),
        savedRow('nightly', 'Every night', 'suite'),
        savedRow('checkout', 'Checkout', 'suite'),
        savedRow('notes', 'Write release notes'),
    ],
    files: {
        '/work/ledger': [
            fileRow('rename-a-saved-filter', 'test'), fileRow('export-as-csv', 'test'), fileRow('before-a-release', 'suite'),
            fileRow('undo-a-payment', 'test', { consent: 'changed_since_approved' }), fileRow('deploy'),
        ],
        '/work/storefront': [fileRow('add-to-cart', 'test'), fileRow('pay-with-a-saved-card', 'test', { consent: 'review_required' })],
    },
    runs: {
        signin: run('run-signin', 'failed', 12, { attentionRequired: true, failureUnseen: true }),
        invoice: run('run-invoice', 'succeeded', 180),
        nightly: run('run-nightly', 'failed', 600),
        checkout: run('run-checkout', 'running', 3, { finishedAt: null }),
    },
    results: {
        'run-signin': { outcome: 'failed' }, 'run-invoice': { outcome: 'passed' },
        'run-nightly': { purpose: 'suite', outcome: 'failed', memberResults: [
            member('signin', 'failed', 610), member('invoice', 'passed', 608), member('refund', 'passed', 606, 0), member('refund', 'flaky', 604, 1),
            member('phone', 'not_set_up', 602), member('import', 'not_run', 600),
        ] },
    },
    needsYou: { signin: { runId: 'run-earlier', count: 1 } },
} as const satisfies QaHostFixture;
