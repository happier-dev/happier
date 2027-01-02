import * as React from 'react';
import { readReturnedSessionIdV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import type { BoardItemRefV1 } from '@happier-dev/protocol/boards/workBoardV1';
import type { PluginWorkItemV1 } from '@happier-dev/protocol/plugins/contributions/workItems';
import { buildTaskAddressKeyV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';

import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import type { SelectedTaskReturn } from '@/components/approvals/useMountedActionExecution';
import { readArtifactOperationCapabilities } from '@/components/artifacts/useArtifactOperations';
import { useBoardTaskItems } from '@/components/boards/model/useBoardTaskItems';

import type { ReturnedResultRow } from './useReturnedResults';

type Task = NonNullable<PluginWorkItemV1['task']>;

/** The Tasks whose latest return holds one of the listed results. */
export type ReturnedTasks = Readonly<{
    tasks: readonly Task[];
    /** False until every Task of these results was read: one without a known Task may still belong to one. */
    known: boolean;
    refresh?: () => void;
}>;

const NO_REFS: readonly BoardItemRefV1[] = Object.freeze([]);
export const NO_RETURNED_TASKS: ReturnedTasks = Object.freeze({ tasks: [], known: false });

/** Reads the Tasks of the conversations that made these results or asked for them. */
export function useReturnedTasks({ serverId, rows, enabled }: Readonly<{
    serverId: string; rows: readonly ReturnedResultRow[]; enabled: boolean;
}>): ReturnedTasks {
    const sessionKey = [...new Set(rows.flatMap(({ returned }) => [readReturnedSessionIdV1(returned), returned.forSessionId].filter(id => id !== undefined)))].sort().join('\n');
    const sessions = React.useMemo((): readonly BoardItemRefV1[] => sessionKey.split('\n').filter(Boolean)
        .map(id => ({ kind: 'session', qualifiedId: { serverId, id } })), [serverId, sessionKey]);
    const { items, complete, settled, nativeTasksRead, refresh } = useBoardTaskItems(serverId, NO_REFS, sessions, enabled && sessions.length > 0, true);
    // Without the installed plugins nobody can say yet whether one of them keeps Tasks.
    const sourcesKnown = useAppShellPluginUiProjection(view => view.pluginUiProjection !== null && !view.accountCensusPending, enabled);
    const known = enabled && sourcesKnown && complete && settled && nativeTasksRead !== 'failed';
    return React.useMemo(() => ({
        tasks: [...items.values()].flatMap(item => item?.task?.returned ? [item.task] : []), known, ...(refresh ? { refresh } : {}),
    }), [items, known, refresh]);
}

/** What one Accept is for. A Task takes its whole return, so all of its results are accepted together. */
export type AcceptTarget =
    | Readonly<{ kind: 'task'; taskKey: string; item: SelectedTaskReturn; rowKeys: readonly string[] }>
    | Readonly<{ kind: 'document'; artifactId: string; bodyVersion: number }>;

const isEdition = (row: ReturnedResultRow) => ({ artifactId, bodyVersion }: Readonly<{ artifactId: string; bodyVersion: number }>) =>
    artifactId === row.key && bodyVersion === row.returnedVersion;

/** The results a person can accept from the list, each in exactly the version that came back. */
export function readAcceptTargets(rows: readonly ReturnedResultRow[], { tasks, known }: ReturnedTasks): ReadonlyMap<string, AcceptTarget> {
    const byKey = new Map(rows.map(row => [row.key, row]));
    const inTasks = new Set(tasks.flatMap(({ returned }) => returned!.results.map(({ artifactId }) => artifactId)));
    const targets = new Map<string, AcceptTarget>();
    for (const row of rows) {
        // A result of a Task is accepted with its Task, never beside it.
        if (!known || inTasks.has(row.key) || row.latestVersion !== row.returnedVersion) continue;
        const accepted = row.artifact.isDecrypted ? row.artifact.acceptedVersions : undefined;
        if (accepted === undefined || accepted.some(({ bodyVersion }) => bodyVersion === row.returnedVersion)
            || !readArtifactOperationCapabilities(row.artifact).canEdit) continue;
        targets.set(row.key, { kind: 'document', artifactId: row.key, bodyVersion: row.returnedVersion });
    }
    for (const { address, version, returnToAccept, returned } of tasks) {
        if (version === undefined || returnToAccept === undefined) continue;
        const rowKeys = returned!.results.map(({ artifactId }) => artifactId);
        // Accepting a Task also accepts what isn't listed here; such a Task is accepted where all of it can be seen.
        if (!returned!.results.every(edition => { const row = byKey.get(edition.artifactId); return row !== undefined && isEdition(row)(edition); })) continue;
        const target: AcceptTarget = { kind: 'task', taskKey: buildTaskAddressKeyV1(address), item: { ...address, expectedVersion: version, returnVersion: returnToAccept }, rowKeys };
        for (const key of rowKeys) targets.set(key, target);
    }
    return targets;
}

/** Who accepted the return this exact result came back in. */
export function readTaskAcceptance(row: ReturnedResultRow, { tasks }: ReturnedTasks) {
    return tasks.find(({ returned }) => returned!.acceptedBy && returned!.results.some(isEdition(row)))?.returned?.acceptedBy;
}
