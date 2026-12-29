import { describe, expect, it, vi } from 'vitest';

import { readQaOverview, type QaHome } from './overview.js';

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
    checkout?: (path: string) => object;
    remaining?: boolean;
} = {}) {
    const executeAction = vi.fn(async (
        id: string, input: { cursor?: string; includeRepo?: boolean; sourceArtifactIds?: string[] },
        options?: { externalActionTarget?: { project?: { directory?: string } } },
    ) => {
        if (id === 'workflow.definition.list') {
            if (input.includeRepo) return overrides.checkout?.(options?.externalActionTarget?.project?.directory ?? '');
            return overrides.definitionPages?.(input.cursor) ?? { definitions: [] };
        }
        if (id !== 'workflow.run.summaries' || !input.sourceArtifactIds) throw new Error(id);
        const [first, ...rest] = input.sourceArtifactIds;
        const remainingSourceArtifactIds = overrides.remaining && rest.length > 0 ? rest : [];
        const ids = remainingSourceArtifactIds.length > 0 ? [first] : input.sourceArtifactIds;
        return {
            summaries: ids.map(sourceArtifactId => ({
                sourceArtifactId,
                lastRun: latest,
                recent: [latest],
                needsYouCount: 2,
                needsYouRunId: 'run-needs-you',
            })),
            remainingSourceArtifactIds,
        };
    });
    // This fake implements only the two Action transport operations this plugin calls.
    const hostApi = { executeAction } as unknown as QaHome['hostApi'];
    return { executeAction, home: { key: 'main', hostApi, checkouts: [] } satisfies QaHome };
}

describe('QA overview', () => {
    it('does not read from an inactive or cancelled mount', async () => {
        const { home, executeAction } = fixture();
        expect(await readQaOverview([home], { active: false })).toEqual([]);
        expect(await readQaOverview([home], { active: true, signal: AbortSignal.abort() })).toEqual([]);
        expect(executeAction).not.toHaveBeenCalled();
    });

    it.each([2, 20])('lists %i definitions with one library call and one Run batch', async (size) => {
        const definitions = Array.from({ length: size }, (_, i) => saved(`qa-${i}`, i === 0 ? 'suite' : 'test'));
        const { home, executeAction } = fixture({
            definitionPages: () => ({ definitions: [...definitions, saved('ordinary')] }),
        });
        expect(await readQaOverview([home], { active: true })).toMatchObject([{
            key: 'main',
            account: {
                definitions: definitions.map(({ definitionId, purpose }) => ({ definitionId, purpose, lastRun: latest })),
                needsYou: definitions.map(({ definitionId }) => ({ definitionId, runId: 'run-needs-you', count: 2 })),
            },
        }]);
        expect(executeAction.mock.calls.map(([id, input]) => [id, input])).toEqual([
            ['workflow.definition.list', {}],
            ['workflow.run.summaries', { sourceArtifactIds: definitions.map(v => v.definitionId), recent: 1 }],
        ]);
    });

    it('follows library and Run continuation without individual definition reads', async () => {
        const { home, executeAction } = fixture({
            definitionPages: cursor => cursor
                ? { definitions: [saved('second', 'suite')] }
                : { definitions: [saved('first', 'test')], nextCursor: 'next' },
            remaining: true,
        });
        expect(await readQaOverview([home], { active: true })).toMatchObject([{
            account: { definitions: [{ definitionId: 'first', lastRun: latest }, { definitionId: 'second', lastRun: latest }] },
        }]);
        expect(executeAction.mock.calls.map(([, input]) => input)).toEqual([
            {}, { cursor: 'next' },
            { sourceArtifactIds: ['first', 'second'], recent: 1 }, { sourceArtifactIds: ['second'], recent: 1 },
        ]);
    });

    it('preserves independent Accounts and checkouts when one checkout is offline', async () => {
        const offline = new Error('target_unavailable');
        const { home, executeAction } = fixture({
            definitionPages: () => ({ definitions: [saved('first', 'test')] }),
            checkout: path => {
                if (path === '/offline') throw offline;
                return { definitions: [], repoWorkflows: [
                    { workflow: 'repo:.happier/workflows/e2e.yaml', path: '.happier/workflows/e2e.yaml', status: 'available', purpose: 'suite' },
                ] };
            },
        });
        const other = fixture({ definitionPages: () => ({ definitions: [saved('other', 'test')] }) });
        const checkouts = ['/offline', '/healthy'].map(rootPath => ({
            key: rootPath,
            target: { kind: 'machine' as const, machineId: 'machine', project: { machineId: 'machine', directory: rootPath } },
        }));
        expect(await readQaOverview([{ ...home, checkouts }, { ...other.home, key: 'other' }], { active: true })).toMatchObject([
            {
                key: 'main',
                account: { definitions: [{ definitionId: 'first' }] },
                checkouts: [
                    { key: '/offline', error: offline },
                    { key: '/healthy', definitions: [{ purpose: 'suite', path: '.happier/workflows/e2e.yaml' }] },
                ],
            },
            { key: 'other', account: { definitions: [{ definitionId: 'other' }] }, checkouts: [] },
        ]);
        expect(executeAction.mock.calls.filter(([, input]) => input.includeRepo)).toHaveLength(2);
    });
});
