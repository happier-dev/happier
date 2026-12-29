import { describe, expect, it, vi } from 'vitest';

import { EMPTY_QA_OVERVIEW, readQaOverview, type QaHostApi, type QaOverview } from './overview.js';
import { projectRow } from './qaFixtures.testSupport.js';

const timestamp = '2026-12-29T10:00:00.000Z';
const latest = {
    runId: 'run-latest',
    state: 'failed',
    attentionRequired: true,
    failureUnseen: true,
    invocationAttentionRequired: false,
    createdAt: timestamp,
    startedAt: timestamp,
    finishedAt: timestamp,
};

function saved(definitionId: string, purpose?: 'test' | 'suite') {
    return { definitionId, purpose, contentStatus: 'available', metadata: { title: definitionId } };
}

function fixture(overrides: {
    definitionPages?: (cursor?: string) => object;
    projects?: readonly object[];
    checkout?: (path: string) => object | Promise<object>;
    remaining?: boolean;
} = {}) {
    const executeAction = vi.fn(async (
        id: string, input: { cursor?: string; repositoryOnly?: boolean; sourceArtifactIds?: string[]; runIds?: string[] },
        options?: { externalActionTarget?: { project?: { directory?: string } } },
    ) => {
        if (id === 'projects.list') return { items: overrides.projects ?? [], truncated: false, coverage: 'complete' };
        if (id === 'workflow.definition.list') {
            if (input.repositoryOnly) return overrides.checkout?.(options?.externalActionTarget?.project?.directory ?? '') ?? { definitions: [] };
            return overrides.definitionPages?.(input.cursor) ?? { definitions: [] };
        }
        if (id === 'workflow.run.summaries' && input.runIds) return { runSummaries: input.runIds.map(runId => ({ runId, outcome: 'failed' })) };
        if (id !== 'workflow.run.summaries' || !input.sourceArtifactIds) throw new Error(id);
        const [first, ...rest] = input.sourceArtifactIds;
        const remainingSourceArtifactIds = overrides.remaining && rest.length > 0 ? rest : [];
        const ids = remainingSourceArtifactIds.length > 0 ? [first] : input.sourceArtifactIds;
        return {
            summaries: ids.map(sourceArtifactId => ({
                sourceArtifactId, lastRun: latest, recent: [latest], needsYouCount: 2, needsYouRunId: 'run-needs-you',
            })),
            remainingSourceArtifactIds,
        };
    });
    // This fake implements only the Action transport operations this plugin calls.
    const hostApi = { executeAction } as unknown as QaHostApi;
    const read = async (options: { active?: boolean; signal?: AbortSignal; previous?: QaOverview } = {}, states: QaOverview[] = []) => {
        await readQaOverview({ hostApi, serverId: 'home', active: true, signal: new AbortController().signal, ...options,
            onChange: state => states.push(state) });
        return { states, last: states.at(-1) ?? EMPTY_QA_OVERVIEW };
    };
    return { executeAction, read };
}

describe('QA overview', () => {
    it('does not read from an inactive or cancelled mount', async () => {
        const { read, executeAction } = fixture();
        await read({ active: false });
        await read({ signal: AbortSignal.abort() });
        expect(executeAction).not.toHaveBeenCalled();
    });

    it.each([2, 20])('lists %i definitions with one library call and two Run batches', async (size) => {
        const definitions = Array.from({ length: size }, (_, i) => saved(`qa-${i}`, i === 0 ? 'suite' : 'test'));
        const { read, executeAction } = fixture({ definitionPages: () => ({ definitions: [...definitions, saved('ordinary')] }) });
        expect((await read()).last.library?.value).toMatchObject({
            definitions: definitions.map(({ definitionId, purpose }) => ({ definitionId, purpose, lastRun: latest })),
            needsYou: definitions.map(({ definitionId }) => ({ definitionId, runId: 'run-needs-you', count: 2 })),
        });
        expect(executeAction.mock.calls.map(([id, input]) => [id, input]).filter(([id]) => id !== 'projects.list')).toEqual([
            ['workflow.definition.list', {}],
            ['workflow.run.summaries', { sourceArtifactIds: definitions.map(v => v.definitionId), recent: 1 }],
            ['workflow.run.summaries', { runIds: ['run-latest'] }],
        ]);
    });

    it('follows library and Run continuation without individual definition reads', async () => {
        const { read, executeAction } = fixture({
            definitionPages: cursor => cursor
                ? { definitions: [saved('second', 'suite')] }
                : { definitions: [saved('first', 'test')], nextCursor: 'next' },
            remaining: true,
        });
        expect((await read()).last.library?.value?.definitions).toMatchObject([
            { definitionId: 'first', lastRun: latest }, { definitionId: 'second', lastRun: latest },
        ]);
        expect(executeAction.mock.calls.filter(([id]) => id !== 'projects.list').map(([, input]) => input)).toEqual([
            {}, { cursor: 'next' },
            { sourceArtifactIds: ['first', 'second'], recent: 1 }, { sourceArtifactIds: ['second'], recent: 1 },
            { runIds: ['run-latest'] },
        ]);
    });

    it('reads one checkout of each listed Project, on a computer that answers', async () => {
        const { read, executeAction } = fixture({ projects: [
            projectRow('ledger', '/work/asleep/ledger', { reachable: false, machineId: 'laptop', sourceId: 'source-ledger' }),
            projectRow('ledger', '/work/ledger', { sourceId: undefined }),
            projectRow('hidden', '/work/hidden', { hidden: true }),
            projectRow('brought-by-a-session', '/tmp/x', { listed: false }),
        ] });
        expect((await read()).last.projects?.value).toMatchObject([{ key: 'ledger', label: 'ledger' }]);
        expect(executeAction.mock.calls.filter(([, input]) => input.repositoryOnly).map(([, , options]) => options?.externalActionTarget)).toEqual([
            { kind: 'machine', machineId: 'machine', project: { machineId: 'machine', directory: '/work/ledger', workspaceRefId: 'ref-ledger' } },
        ]);
    });

    it('shows what answered while one Project is slow, and keeps the rest when another fails', async () => {
        const offline = new Error('target_unavailable');
        let release = (_page: object) => {};
        const slow = new Promise<object>(resolve => { release = resolve; });
        const page = (name: string) => ({ definitions: [], repoWorkflows: [
            { workflow: `repo:.happier/workflows/${name}.yaml`, path: `.happier/workflows/${name}.yaml`, status: 'available', consent: 'trusted', purpose: 'test' },
        ] });
        const { read } = fixture({
            projects: ['offline', 'healthy', 'slow'].map(name => projectRow(name, `/work/${name}`)),
            definitionPages: () => ({ definitions: [saved('first', 'test')] }),
            checkout: path => {
                if (path === '/work/offline') throw offline;
                return path === '/work/slow' ? slow : page('e2e');
            },
        });
        const states: QaOverview[] = [];
        const reading = read({}, states);
        await vi.waitFor(() => {
            expect(states.at(-1)?.library?.value).toBeDefined();
            expect([...states.at(-1)?.tests.keys() ?? []].sort()).toEqual(['healthy', 'offline']);
        });
        release(page('late'));
        const { last } = await reading;
        expect(last.tests.get('offline')).toEqual({ error: offline });
        expect(last.tests.get('healthy')?.value?.definitions).toMatchObject([{ path: '.happier/workflows/e2e.yaml' }]);
        expect(last.tests.get('slow')?.value?.definitions).toMatchObject([{ path: '.happier/workflows/late.yaml' }]);
        expect(last.library?.value?.definitions).toMatchObject([{ definitionId: 'first' }]);
    });
});
