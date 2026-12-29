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

export function run(runId: string, state: string, minutesAgo: number, overrides: object = {}) {
    const at = new Date(NOW - minutesAgo * 60_000).toISOString();
    return { runId, state, attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false,
        createdAt: at, startedAt: at, finishedAt: at, ...overrides };
}

export function member(workflowRef: string, outcome: string, minutesAgo: number, index?: number) {
    return { workflowRef, blockId: `run-${workflowRef}`, outcome, at: new Date(NOW - minutesAgo * 60_000).toISOString(),
        ...(index === undefined ? {} : { row: [{ blockId: 'table', index }] }) };
}

type Runs = Readonly<Record<string, object | undefined>>;
export type QaHostFixture = Readonly<{
    projects?: readonly object[];
    saved?: readonly object[];
    /** Files per checkout folder; a thrown answer is a computer that is off. */
    files?: Readonly<Record<string, readonly object[] | Error>>;
    runs?: Runs;
    /** The Runs that need the person, by definition. */
    needsYou?: Readonly<Record<string, Readonly<{ runId: string; count: number }>>>;
    /** The verdicts of Runs, by Run. */
    results?: Readonly<Record<string, Readonly<{ purpose?: string; outcome?: string; memberResults?: readonly object[] }>>>;
}>;

/** Answers the reads of the page. Any other Action is the test's own. */
export function answerQaRead(fixture: QaHostFixture, action: unknown, input: unknown, directory?: string): unknown {
    const { repositoryOnly, sourceArtifactIds, runIds } = (input ?? {}) as Readonly<{ repositoryOnly?: boolean; sourceArtifactIds?: readonly string[]; runIds?: readonly string[] }>;
    if (action === 'projects.list') return { items: fixture.projects ?? [], truncated: false, coverage: 'complete' };
    if (action === 'workflow.definition.list' && repositoryOnly) {
        const files = fixture.files?.[directory ?? ''] ?? [];
        if (files instanceof Error) throw files;
        return { definitions: [], repoWorkflows: files };
    }
    if (action === 'workflow.definition.list') return { definitions: fixture.saved ?? [] };
    if (action === 'workflow.run.summaries' && runIds) return { runSummaries: runIds.map(runId => ({ runId, ...fixture.results?.[runId] })) };
    if (action === 'workflow.run.summaries') return {
        summaries: (sourceArtifactIds ?? []).map(sourceArtifactId => {
            const lastRun = fixture.runs?.[sourceArtifactId] ?? null;
            const needs = fixture.needsYou?.[sourceArtifactId];
            return { sourceArtifactId, lastRun, recent: lastRun ? [lastRun] : [], needsYouCount: needs?.count ?? 0, needsYouRunId: needs?.runId ?? null };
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
    needsYou: { signin: { runId: 'run-signin', count: 1 } },
} as const satisfies QaHostFixture;
