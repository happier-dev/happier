import * as React from 'react';
import { FileChangesScopeSchema, type FileChangesScope } from '@happier-dev/protocol/scm';

import type { SessionScmReviewComparison } from '@/components/sessions/panes/details/sessionDetailsTabBuilders';
import { listFilesComparisonScopeOptions } from '@/components/sessions/files/comparison/filesComparison';
import { useCapturedScmComparison } from '@/components/sessions/files/comparison/useCapturedScmComparison';
import { fileChangesComparisonOfScope, resolveFileChangesScope } from './fileChangesScope';

type CaptureParams = Parameters<typeof useCapturedScmComparison>[0];
export type FileChangesScopeView = Readonly<{ changesScope?: FileChangesScope }>;

/**
 * Links supply an initial scope. UI and file.view.set write the same per-tab choice.
 * An automatic fallback belongs to the mounted file and survives capture deactivation.
 */
export function useFileChangesScope(params: Readonly<{
    host: CaptureParams['host'];
    machine: CaptureParams['machine'];
    identity: CaptureParams['identity'];
    serverId?: CaptureParams['serverId'];
    active?: boolean;
    view?: FileChangesScopeView;
    onChangesScopeChange: (scope: FileChangesScope) => void;
    initialChanges?: SessionScmReviewComparison;
    readOnly?: boolean;
    latestTurnId?: string | null;
    knownComparison?: CaptureParams['knownComparison'];
    refreshLiveDiff?: () => void;
    filePath: string;
    accountId?: string | null;
    liveChanged: boolean;
}>) {
    const fileKey = JSON.stringify([params.serverId, params.accountId, params.host.sessionId,
        params.identity.machineId, params.identity.basePath, params.filePath]);
    const [fallbackFileKey, setFallbackFileKey] = React.useState<string | null>(null);
    const implicitWorkingTree = fallbackFileKey === fileKey;
    const selection = React.useMemo(() => resolveFileChangesScope({ storedScope: params.view?.changesScope, initialChanges: params.initialChanges,
        sessionId: params.host.sessionId, latestTurnId: params.latestTurnId, readOnly: params.readOnly, implicitWorkingTree }),
    [params.view?.changesScope, params.initialChanges, params.host.sessionId, params.latestTurnId, params.readOnly, implicitWorkingTree]);
    const { current, selector, turnId } = selection;
    const options = React.useMemo(() => listFilesComparisonScopeOptions({ showTurnViewToggle: true,
        showTurnAgentReportedViewToggle: false, showTurnCheckpointViewToggle: false, showSessionViewToggle: true },
    turnId, fileChangesComparisonOfScope(current)).filter(option =>
        option.sourceKind === 'workingTree' || option.sourceKind === 'session'
        || (option.sourceKind === 'turnCheckpoint' && (!option.comparison || (option.comparison.kind === 'turnCheckpoint' && !option.comparison.evidence)))),
    [turnId, current]);
    const captured = useCapturedScmComparison({ host: params.host, machine: params.machine, identity: params.identity,
        serverId: params.serverId, comparison: selector, active: params.active !== false && selection.capture,
        knownComparison: params.knownComparison, filePath: params.filePath });
    // The existing capture requests an index for this exact file. A complete, empty
    // result proves absence. Remember it before committing an empty Session view.
    if (selection.implicitSession && params.active !== false && params.liveChanged && !captured.loading && captured.error === null
        && captured.comparison?.inventory.state === 'complete' && captured.comparison.inventory.files.length === 0) {
        setFallbackFileKey(fileKey);
    } else if (fallbackFileKey !== null && !implicitWorkingTree) {
        setFallbackFileKey(null);
    }
    const setScope = React.useCallback((scope: FileChangesScope) => {
        params.onChangesScopeChange(FileChangesScopeSchema.parse(scope));
    }, [params.onChangesScopeChange]);
    const refresh = React.useCallback(() => {
        if (selection.capture) captured.retry();
        else params.refreshLiveDiff?.();
    }, [selection.capture, params.refreshLiveDiff, captured.retry]);
    const live = !selection.capture;
    return { options, current, setScope, selector, turnId, live, readOnly: selection.readOnly, comparison: live ? null : captured.comparison,
        failure: live ? null : captured.failure, loading: live ? false : captured.loading, error: live ? null : captured.error,
        refresh, refreshAfterAction: refresh };
}
