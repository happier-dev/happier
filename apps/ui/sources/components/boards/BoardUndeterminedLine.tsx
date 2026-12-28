import * as React from 'react';

import { SurfaceFreshnessLine, type SurfaceFreshnessAction } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { t } from '@/text';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';

import { describeBoardUndetermined } from './model/boardCards';
import type { BoardFilterRunRead, BoardUndeterminedMembership } from './model/boardMembership';

/** What a Board could not check, said once under its header alongside available results. */
export const BoardUndeterminedLine = React.memo(function BoardUndeterminedLine(props: Readonly<{
    undetermined: BoardUndeterminedMembership;
    taskItemsComplete?: boolean;
    onRetryTasks?: () => void;
    runRead?: BoardFilterRunRead;
}>) {
    const said = describeBoardUndetermined(props.undetermined);
    const tasksIncomplete = props.taskItemsComplete === false;
    const retryTasks = tasksIncomplete ? props.onRetryTasks : undefined;
    const retryRunRead = props.runRead?.failure?.repair === 'retry' ? props.runRead.retry : undefined;
    const retryRuns = React.useCallback(() => { void retryRunRead?.(); }, [retryRunRead]);
    const runRetryLabel = props.runRead?.failure?.repairLabel ?? t('common.retry');
    useCurrentUiContextLocalCommands([
        ...(retryTasks ? [{ key: 'board.tasks.retry', title: t('common.retry'), invoke: retryTasks }] : []),
        ...(retryRunRead ? [{ key: 'board.runs.retry', title: runRetryLabel, invoke: retryRuns }] : []),
    ]);
    if (!said && !tasksIncomplete && !props.runRead) return null;
    const actions: SurfaceFreshnessAction[] = [];
    if (retryTasks) actions.push({ label: t('common.retry'), onPress: retryTasks, testID: 'board-undetermined-action' });
    if (retryRunRead) actions.push({ label: runRetryLabel, onPress: retryRuns, testID: 'board-undetermined-run-action' });
    const reason = [said ? `${said.headline} · ${said.reason}` : null,
        tasksIncomplete ? t('boards.undetermined.taskSources') : null,
        props.runRead ? props.runRead.failure?.message ?? t(props.runRead.status === 'failed'
            ? 'workflows.readState.storageTitle' : 'boards.empty.pendingTitle') : null,
    ].filter(Boolean).join(' · ');
    return <SurfaceFreshnessLine testID="board-undetermined" glyph="info" reason={reason} emphasis={said?.headline}
        actions={actions} />;
});
