import * as React from 'react';
import { reviewTryItRoundExpectationIdV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { workflowRepositoryFileNameV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { useRepositoryWorkflowCatalog } from '@/components/workflows/library/useRepositoryWorkflowCatalog';
import { useWorkflowDefinitionLibrary } from '@/components/workflows/library/workflowLibraryReads';
import { isMachineReachable } from '@/sync/domains/machines/reachability/machineReachability';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import { workflowProjectTargetFromCheckout } from '@/sync/domains/workflows/workflowProjectTarget';
import { listRepositoryWorkflows, type RepositoryWorkflowRow } from '@/sync/domains/workflows/workflowRepositoryActions';
import { createRepositoryWorkflowEditorRoute } from '@/sync/domains/workflows/workflowRepositoryEditorSeed';
import { createWorkflowDefinitionRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { readProjectAccountWorkspaceRefs, useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { resolveWorkspaceRefById, sameWorkspaceProject } from '@/sync/domains/workspaces/workspaceRefs';

import type { TryItExpectation } from '../tryIt/tryItReport';

export type SavedReviewTest =
    | Readonly<{ where: 'repository'; openRoute: ReturnType<typeof createRepositoryWorkflowEditorRoute>; title: string }>
    | Readonly<{ where: 'happier'; openRoute: ReturnType<typeof createWorkflowDefinitionRoute>; title: string }>;

export type SavedTestsByExpectation = ReadonlyMap<string, SavedReviewTest>;
export type OnReviewTestSaved = (expectationKey: string, test: SavedReviewTest) => void;

function otherCheckouts(refs: readonly WorkspaceRefV1[], project: WorkflowProjectTargetV1, serverId: string): WorkflowProjectTargetV1[] {
    if (!project.workspaceRefId) return [];
    const own = resolveWorkspaceRefById(refs, project.workspaceRefId, serverId);
    if (own.kind !== 'resolved') return [];
    const local: WorkflowProjectTargetV1[] = [];
    const remote: WorkflowProjectTargetV1[] = [];
    for (const ref of refs) {
        if (ref.id === own.ref.id || !sameWorkspaceProject(own.ref, ref)) continue;
        const checkout = workflowProjectTargetFromCheckout(ref);
        if (checkout.kind !== 'machine') continue;
        (checkout.target.machineId === project.machineId ? local : remote).push(checkout.target);
    }
    return [...local, ...remote];
}

function addRepositoryTests(
    tests: Map<string, SavedReviewTest>, rows: readonly RepositoryWorkflowRow[], project: WorkflowProjectTargetV1,
    reviewId: string, keysById: ReadonlyMap<string, string>, lifetime: ServerAccountScopeLifetime,
): void {
    for (const row of rows) {
        if (row.status !== 'available' || row.savedFrom?.reviewId !== reviewId) continue;
        const key = keysById.get(row.savedFrom.expectationId);
        if (key === undefined || tests.has(key)) continue;
        tests.set(key, {
            where: 'repository', title: row.title ?? workflowRepositoryFileNameV1(row.path),
            openRoute: createRepositoryWorkflowEditorRoute({ project, workflow: row.workflow }, lifetime),
        });
    }
}

/** Find known tests after the report is drawn. Only its own checkout refreshes on return. */
export function useReviewSavedTests({ reviewId, roundOrdinal, roundStartedAt, project, accountLifetime, expectations, written, enabled }: Readonly<{
    reviewId: string;
    roundOrdinal: number;
    roundStartedAt: number;
    project: WorkflowProjectTargetV1 | null;
    accountLifetime: ServerAccountScopeLifetime;
    expectations: readonly Pick<TryItExpectation, 'key' | 'scenarioId' | 'targetId' | 'row' | 'title'>[];
    written: SavedTestsByExpectation | undefined;
    enabled: boolean;
}>): SavedTestsByExpectation {
    const repository = useRepositoryWorkflowCatalog(project, accountLifetime, enabled);
    const home = useWorkflowDefinitionLibrary({ accountLifetime, enabled, savedSince: roundStartedAt });
    const keysById = React.useMemo(() => new Map(expectations.map(expectation =>
        [reviewTryItRoundExpectationIdV1(roundOrdinal, expectation), expectation.key])), [expectations, roundOrdinal]);

    const opening = React.useMemo(() => ({ project, accountLifetime, reviewId, roundOrdinal }), [project, accountLifetime, reviewId, roundOrdinal]);
    const [found, setFound] = React.useState<{ opening: typeof opening; tests: SavedTestsByExpectation }>();
    const scan = React.useRef<{
        opening: typeof opening;
        controller: AbortController;
        remaining?: Iterator<WorkflowProjectTargetV1>;
        reading: boolean;
    }>(null);

    React.useEffect(() => {
        const controller = new AbortController();
        const retirement = accountLifetime.onRetire(() => controller.abort());
        scan.current = { opening, controller, reading: false };
        return () => { controller.abort(); retirement.dispose(); };
    }, [accountLifetime, opening]);

    const tests = React.useMemo(() => {
        const known = new Map<string, SavedReviewTest>();
        if (!enabled || !accountLifetime.isCurrent()) return known;
        if (project && !repository.failure) addRepositoryTests(known, repository.rows, project, reviewId, keysById, accountLifetime);
        if (written) for (const [key, test] of written) known.set(key, known.get(key) ?? test);
        if (!home.failure) {
            for (const row of home.definitions) {
                if (row.contentStatus !== 'available' || row.savedFrom?.reviewId !== reviewId) continue;
                const key = keysById.get(row.savedFrom.expectationId);
                if (key === undefined || known.has(key)) continue;
                known.set(key, {
                    where: 'happier', title: row.metadata.title,
                    openRoute: createWorkflowDefinitionRoute(row.definitionId, accountLifetime.scope.serverId),
                });
            }
        }
        if (found?.opening === opening) {
            for (const [key, test] of found.tests) if (!known.has(key)) known.set(key, test);
        }
        return known;
    }, [accountLifetime, enabled, found, home.definitions, home.failure, keysById, opening, project, repository.failure, repository.rows, reviewId, written]);

    const missing = expectations.some(({ key }) => !tests.has(key));
    const canSearch = enabled && project !== null && !repository.loading;
    const refs = useProjectAccountRows(rows => rows && areServerAccountScopesEqual(rows.scope, accountLifetime.scope)
        ? readProjectAccountWorkspaceRefs({ projectAccountRows: rows }) : undefined, canSearch && missing);

    React.useEffect(() => {
        const current = scan.current;
        if (!canSearch || !project || !current || current.opening !== opening || current.controller.signal.aborted || current.reading) return;
        if (!missing) {
            current.remaining = [][Symbol.iterator]();
            return;
        }
        if (!current.remaining && refs) current.remaining = otherCheckouts(refs, project, accountLifetime.scope.serverId).values();
        if (!current.remaining) return;

        const state = readRegisteredStorageState();
        if (!state || !accountLifetime.isCurrent()) return;
        for (let candidate = current.remaining.next(); !candidate.done; candidate = current.remaining.next()) {
            const target = candidate.value;
            const machine = resolveServerScopedMachine(state, accountLifetime.scope.serverId, target.machineId);
            if (!machine || !isMachineReachable(accountLifetime.scope, machine)) continue;

            current.reading = true;
            const { signal } = current.controller;
            void listRepositoryWorkflows({ project: target, accountLifetime, signal }).then(result => result.rows, () => []).then(rows => {
                if (signal.aborted) return;
                current.reading = false;
                setFound(previous => {
                    const next = new Map(previous?.opening === opening ? previous.tests : undefined);
                    addRepositoryTests(next, rows, target, reviewId, keysById, accountLifetime);
                    return { opening, tests: next };
                });
            });
            return;
        }
    }, [accountLifetime, canSearch, found, keysById, missing, opening, project, refs, reviewId]);

    return tests;
}
