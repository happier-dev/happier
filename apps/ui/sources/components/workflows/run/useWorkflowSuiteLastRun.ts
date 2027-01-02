import type { WorkflowSuiteMemberResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { listWorkflowSuiteTestsV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import {
    listAllWorkflowRuns,
    listWorkflowRuns,
    readWorkflowAddressedSummaries,
    readWorkflowRunListViewportPageLimit,
    type RepositoryWorkflowRunSource,
} from '@/sync/domains/workflows/workflowRunListActions';
import { useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { resolveWorkspaceRefProjectKeyById } from '@/sync/domains/workspaces/workspaceRefs';

import { isRepositoryWorkflowRun, type RepositoryWorkflowCheckout } from './repositoryWorkflowRuns';
import type { WorkflowSuiteLastRun } from './workflowTestChoice';

type SuiteSource = string | RepositoryWorkflowCheckout;

function hasVerdict(member: WorkflowSuiteMemberResultV1): boolean {
    return member.outcome !== 'skipped' && member.outcome !== 'not_run';
}

async function readSuiteVerdicts(source: SuiteSource, definition: WorkflowDefinitionV1,
    projectIdentity: RepositoryWorkflowRunSource['projectIdentity'] | null,
    signal: AbortSignal, accountLifetime: ServerAccountScopeLifetime | undefined): Promise<WorkflowSuiteLastRun> {
    const verdicts = new Map<string, { runId: string; finishedAt: number; member: WorkflowSuiteMemberResultV1 }>();
    const currentTests = new Map(listWorkflowSuiteTestsV1(definition).map(test => [test.id, test.workflowRef]));
    const repoFile = typeof source !== 'string' && projectIdentity !== null && source.branch
        ? { projectIdentity, branch: source.branch, normalizedRef: source.workflow } : null;
    const details = createWorkflowRunDetailActions({ accountLifetime });
    const detailsByRun = new Map<string, ReturnType<typeof readRun>>();
    function readRun(runId: string) {
        return details.getRun(runId, signal, { includeUsage: false }).catch(() => {
            signal.throwIfAborted();
            return undefined;
        });
    }
    function getRun(runId: string) {
        let read = detailsByRun.get(runId);
        if (!read) {
            read = readRun(runId);
            detailsByRun.set(runId, read);
        }
        return read;
    }

    if (typeof source !== 'string' && repoFile === null) return { results: [], failedRowDefinitions: new Map() };
    const options = { signal, accountLifetime };
    const limit = readWorkflowRunListViewportPageLimit();
    let cursor: string | undefined;
    do {
        const page = await listWorkflowRuns({
            projection: 'membership',
            filter: { states: ['succeeded', 'failed'], order: 'finished_at', ...(typeof source === 'string' ? { sourceArtifactId: source } : {}) },
            ...(repoFile === null ? {} : { repositoryWorkflows: [repoFile] }),
            cursor, limit, ...options,
        });
        let runIds = page.runs.map(run => run.id);
        if (typeof source !== 'string') {
            const candidates = runIds.filter(id => page.repositoryWorkflowIndexByRunId?.[id] === 0);
            const matching = candidates.length === 0 ? [] : (await listAllWorkflowRuns({ filter: { runIds: candidates }, ...options }))
                .runs.filter(run => isRepositoryWorkflowRun(source, run));
            const matchingIds = new Set(matching.map(run => run.id));
            runIds = candidates.filter(id => matchingIds.has(id));
        }
        const completeRuns = new Map<string, readonly WorkflowSuiteMemberResultV1[]>();
        if (runIds.length > 0) {
            for (const { runId, at, memberResults } of await readWorkflowAddressedSummaries({ runIds, ...options })) {
                if (!at) continue;
                const finishedAt = Date.parse(at);
                const members = (memberResults ?? []).filter(member => currentTests.get(member.blockId) === member.workflowRef);
                const withVerdicts = members.filter(hasVerdict);
                for (const member of withVerdicts) {
                    const key = JSON.stringify([member.blockId, member.workflowRef, member.row ?? []]);
                    const known = verdicts.get(key);
                    if (!known || finishedAt > known.finishedAt) verdicts.set(key, { runId, finishedAt, member });
                }
                if (page.nextCursor !== undefined && withVerdicts.length === members.length
                    && new Set(withVerdicts.map(member => member.blockId)).size === currentTests.size) completeRuns.set(runId, memberResults ?? []);
            }
        }
        cursor = page.nextCursor;
        for (const [runId, members] of completeRuns) {
            const run = await getRun(runId);
            if (run && !('testSelection' in run.acceptedContext && run.acceptedContext.testSelection)) {
                const historicalTests = new Map(listWorkflowSuiteTestsV1(run.definition).map(test => [test.id, test.workflowRef]));
                if (members.some(member => historicalTests.get(member.blockId) === member.workflowRef && !hasVerdict(member))) continue;
                // What comes after this page finished before this full Run.
                cursor = undefined;
                break;
            }
        }
    } while (cursor !== undefined);

    const latest = [...verdicts.values()];
    const rowRuns = new Set(latest.filter(({ member }) => member.row?.length
        && (member.outcome === 'failed' || member.outcome === 'not_set_up')).map(({ runId }) => runId));
    const historicalDefinitions = new Map(await Promise.all([...rowRuns].map(async runId =>
        [runId, (await getRun(runId))?.definition] as const)));
    return {
        results: latest.map(({ member }) => member),
        failedRowDefinitions: new Map(latest.flatMap(({ runId, member }) => {
            const previous = historicalDefinitions.get(runId);
            return previous ? [[member, previous] as const] : [];
        })),
    };
}

/** The latest actual verdict for each suite member and row, read while its start is being chosen. */
export function useWorkflowSuiteLastRun(params: Readonly<{
    definition: WorkflowDefinitionV1 | undefined;
    sourceArtifactId: string | null;
    repositoryCheckout: RepositoryWorkflowCheckout | null;
    accountLifetime: ServerAccountScopeLifetime | null | undefined;
    enabled: boolean;
}>): WorkflowSuiteLastRun | null {
    const { accountLifetime, definition } = params;
    const source = params.enabled && definition?.purpose === 'suite' ? params.sourceArtifactId ?? params.repositoryCheckout : null;
    const checkout = typeof source === 'string' ? null : source;
    const projectIdentity = useProjectAccountRows(rows => checkout && rows
        ? resolveWorkspaceRefProjectKeyById(rows.workspaceRefs, checkout.workspaceId) : null, checkout !== null);
    const [held, setHeld] = React.useState<Readonly<{
        source: SuiteSource;
        definition: WorkflowDefinitionV1;
        projectIdentity: typeof projectIdentity;
        accountLifetime: typeof accountLifetime;
        lastRun: WorkflowSuiteLastRun;
    }> | null>(null);
    React.useEffect(() => {
        if (source === null || definition === undefined || accountLifetime === null) return;
        const controller = new AbortController();
        const { signal } = controller;
        void readSuiteVerdicts(source, definition, projectIdentity, signal, accountLifetime).then(lastRun => {
            if (!signal.aborted) setHeld({ source, definition, projectIdentity, accountLifetime, lastRun });
        }).catch(() => {
            // The other choices can still be used. Reopening the start reads again.
        });
        return () => controller.abort();
    }, [accountLifetime, definition, projectIdentity, source]);
    return held !== null && held.source === source && held.definition === definition
        && held.projectIdentity === projectIdentity && held.accountLifetime === accountLifetime ? held.lastRun : null;
}
