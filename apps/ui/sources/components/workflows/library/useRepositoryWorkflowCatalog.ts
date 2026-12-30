import * as React from 'react';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { WORKFLOW_REPOSITORY_DIRECTORY_V1, WorkflowRepositoryPathV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { listRepositoryWorkflows, type RepositoryWorkflowRow } from '@/sync/domains/workflows/workflowRepositoryActions';
import { subscribeAcknowledgedWorkspaceWrites } from '@/sync/domains/workspaces/files/workspaceFileAcknowledgements';
import { subscribeWorkspaceRepositoryDirectoryRevision } from '@/sync/domains/workspaces/files/workspaceRepositoryDirectoryRevision';
import { tryBuildWorkspaceCacheKey } from '@/sync/domains/workspaces/workspaceScope';
import { normalizeRelativeLocalPath } from '@/utils/path/resolvePathRelativeToRoot';

import { repositoryWorkflowTitle } from '../presentation/repositoryWorkflowPresentation';

export type RepositoryWorkflowCatalogRow = RepositoryWorkflowRow & Readonly<{
    displayTitle: string;
    duplicateTitleFile?: string;
}>;

const EMPTY: readonly RepositoryWorkflowCatalogRow[] = [];

function presentRows(rows: readonly RepositoryWorkflowRow[]): readonly RepositoryWorkflowCatalogRow[] {
    const titleCounts = new Map<string, number>();
    for (const row of rows) {
        if (row.status === 'available' && row.title !== undefined) {
            titleCounts.set(row.title, (titleCounts.get(row.title) ?? 0) + 1);
        }
    }
    return rows.map(row => {
        const title = row.status === 'available' ? row.title : undefined;
        const fileName = repositoryWorkflowTitle(row.path);
        return { ...row, displayTitle: title ?? fileName,
            ...(title !== undefined && (titleCounts.get(title) ?? 0) > 1 ? { duplicateTitleFile: fileName } : {}) };
    });
}

function reconcileRows(previous: readonly RepositoryWorkflowCatalogRow[], next: readonly RepositoryWorkflowCatalogRow[]) {
    const previousByKey = new Map(previous.map(row => [row.workflow, row]));
    const rows = next.map(row => {
        const prior = previousByKey.get(row.workflow);
        return prior && sameStrictJsonValue(prior, row) ? prior : row;
    });
    return rows.length === previous.length && rows.every((row, i) => row === previous[i]) ? previous : rows;
}

export function useRepositoryWorkflowCatalog(project: WorkflowProjectTargetV1 | null | undefined,
    lifetime: ServerAccountScopeLifetime | null | undefined, enabled: boolean) {
    const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
    const [state, setState] = React.useState<{
        project: WorkflowProjectTargetV1; lifetime: ServerAccountScopeLifetime; attempt: number;
        result?: Readonly<{ rows: readonly RepositoryWorkflowCatalogRow[]; truncated: boolean }>; failure?: unknown;
    }>();
    const machineId = project?.machineId;
    const rootPath = project?.directory;
    React.useEffect(() => {
        if (!enabled || !machineId || !rootPath || !lifetime?.isCurrent()) return;
        const scope = { ...lifetime.scope, machineId, rootPath };
        const unsubscribeDirectories = subscribeWorkspaceRepositoryDirectoryRevision(tryBuildWorkspaceCacheKey(scope), ({ directoryPath }) => {
            const directory = directoryPath ? normalizeRelativeLocalPath(directoryPath).replace(/\/+$/, '') : '';
            if (lifetime.isCurrent() && (!directory || directory === WORKFLOW_REPOSITORY_DIRECTORY_V1
                || WORKFLOW_REPOSITORY_DIRECTORY_V1.startsWith(`${directory}/`))) retry();
        });
        const unsubscribeWrites = subscribeAcknowledgedWorkspaceWrites(scope, (paths) => {
            if (lifetime.isCurrent() && paths.some(path => WorkflowRepositoryPathV1Schema.safeParse(path).success)) retry();
        });
        const unsubscribe = () => { unsubscribeDirectories(); unsubscribeWrites(); };
        const retirement = lifetime.onRetire(unsubscribe);
        return () => { unsubscribe(); retirement.dispose(); };
    }, [enabled, lifetime, machineId, rootPath]);
    React.useEffect(() => {
        if (!enabled || !project || !lifetime?.isCurrent()) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        void listRepositoryWorkflows({ project, accountLifetime: lifetime, signal: controller.signal }).then(result => {
            if (controller.signal.aborted) return;
            const rows = presentRows(result.rows);
            setState(previous => ({ project, lifetime, attempt, result: {
                ...result, rows: reconcileRows(previous?.project === project && previous?.lifetime === lifetime
                    ? previous.result?.rows ?? EMPTY : EMPTY, rows),
            } }));
        }, failure => {
            if (!controller.signal.aborted) setState(previous => ({ project, lifetime, attempt, failure,
                ...(previous?.project === project && previous?.lifetime === lifetime && previous.result ? { result: previous.result } : {}) }));
        });
        return () => { controller.abort(); retirement.dispose(); };
    }, [attempt, enabled, lifetime, project]);
    const current = state?.project === project && state?.lifetime === lifetime && lifetime?.isCurrent() ? state : undefined;
    return { rows: current?.result?.rows ?? EMPTY, truncated: current?.result?.truncated ?? false,
        failure: current?.attempt === attempt ? current.failure : undefined,
        loading: Boolean(enabled && project && lifetime?.isCurrent() && current?.attempt !== attempt), retry };
}
