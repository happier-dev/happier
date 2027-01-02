import * as React from 'react';
import { useListSelectionBarPresence } from '@happier-dev/plugin-ui/advanced';
import { useListMultiSelectionStoreSnapshot, type ListMultiSelectionStore } from '@happier-dev/plugin-ui/components';
import { buildTaskAddressKeyV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { createArtifactActionsClient, createMountedArtifactActionExecute } from '@/components/artifacts/artifactActionsClient';
import { presentArtifactActionFailure } from '@/components/artifacts/artifactActionFailure';
import { describePieceRefusal, describeReturnAcceptance } from '@/components/sessions/work/editOwnTask';
import { describePieceVerb, type WorkPieceOutcome } from '@/components/sessions/work/useWorkPieceVerbs';
import { WorkPieceOutcomeTray } from '@/components/sessions/work/WorkPieceOutcomeTray';
import { Icon } from '@/components/ui/icons/Icon';
import { SelectionActionBar } from '@/components/ui/selection/SelectionActionBar';
import { SelectionActionBarPinnedFrame, useSelectionActionBarPinnedBottom } from '@/components/ui/selection/SelectionActionBarPinnedFrame';
import { SELECTION_BAR_LIST_TYPES } from '@/components/ui/selection/selectionBarListTypes';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import type { AcceptTarget, ReturnedTasks } from './returnedTasks';

type Chosen = Readonly<{ key: string; title: string; target: AcceptTarget }>;
/** What came of one Accept, and exactly what it was for: trying again never accepts a newer version. */
export type ResultAcceptOutcome = Readonly<{ outcome: WorkPieceOutcome; chosen: readonly Chosen[] }>;

type ResultSelectionProps = Readonly<{
    store: ListMultiSelectionStore;
    serverId: string | null;
    targets: ReadonlyMap<string, AcceptTarget>;
    titleOf: (key: string) => string;
    tasks: ReturnedTasks;
    accepted: ResultAcceptOutcome | null;
    onAccepted: (outcome: ResultAcceptOutcome | null) => void;
}>;

/** One bar for the chosen results. What came of their Accept stands here once nothing is chosen any more. */
export function ResultSelection(props: ResultSelectionProps) {
    const { store, targets, tasks, accepted, onAccepted } = props;
    const selection = useListMultiSelectionStoreSnapshot(store);
    // This bar is the Collection's way out of the selection, so the Collection draws none of its own.
    useListSelectionBarPresence(store);
    useWholeReturnsSelected(store, targets);
    const mounted = useMountedActionExecution(props.serverId);
    const [busy, setBusy] = React.useState(false);
    const bottom = useSelectionActionBarPinnedBottom(false);

    const acceptTasks = async (chosen: readonly Chosen[], problems: Map<string, string>) => {
        const versions = new Map(tasks.tasks.map(({ address, version }) => [buildTaskAddressKeyV1(address), version]));
        const byTask = new Map(chosen.flatMap(({ target }) => target.kind === 'task' ? [[target.taskKey, target] as const] : []));
        if (byTask.size === 0 || !mounted.binding?.isCurrent()) return;
        // The Task may have changed since in other ways; the return that was chosen stays the one that is accepted.
        const wanted = [...byTask.values()];
        const answers = await mounted.acceptSelectedTaskReturns(mounted.binding, wanted.map(({ taskKey, item }) =>
            ({ ...item, expectedVersion: versions.get(taskKey) ?? item.expectedVersion })));
        answers.forEach(({ result }, index) => {
            const why = describeReturnAcceptance(result);
            for (const key of wanted[index]!.rowKeys) if (why === null) problems.delete(key); else problems.set(key, why);
        });
    };
    const acceptDocuments = async (chosen: readonly Chosen[], problems: Map<string, string>) => {
        if (!mounted.binding) return;
        const client = createArtifactActionsClient(mounted.binding.scope, createMountedArtifactActionExecute(mounted.execute));
        for (const { key, target } of chosen) {
            if (target.kind !== 'document') continue;
            try {
                const answer = await client.acceptRevision({ artifactId: target.artifactId, bodyVersion: target.bodyVersion });
                if (!('ok' in answer)) continue;
                if (answer.ok) problems.delete(key);
                else problems.set(key, presentArtifactActionFailure(answer.failure, t('common.requestFailed')).reason);
            } catch { /* Keeps its general reason: one that fails never ends the others. */ }
        }
    };
    const accept = async (chosen: readonly Chosen[], before?: ResultAcceptOutcome) => {
        if (busy || chosen.length === 0) return;
        setBusy(true);
        try {
            const unasked = mounted.binding?.isCurrent() ? t('errors.operationFailed') : describePieceRefusal('action_account_scope_changed');
            const problems = new Map(chosen.map(({ key }) => [key, unasked]));
            await acceptTasks(chosen, problems);
            await acceptDocuments(chosen, problems);
            const again = new Set(chosen.map(({ key }) => key));
            const rows = [...chosen.map(({ key, title }): WorkPieceOutcome['rows'][number] => {
                const why = problems.get(key);
                return why === undefined ? { key, title, status: 'ok', word: t('stepIn.pieces.accepted') }
                    : { key, title, status: 'failed', word: t('stepIn.pieces.notAccepted'), why };
            }), ...(before?.outcome.rows.filter(({ key }) => !again.has(key)) ?? [])];
            onAccepted({ outcome: { verb: 'accept', rows: [...rows.filter(row => row.status === 'failed'), ...rows.filter(row => row.status !== 'failed')] },
                chosen: before?.chosen ?? chosen });
            store.exit();
            tasks.refresh?.();
        } finally { setBusy(false); }
    };

    const failed = new Set(accepted?.outcome.rows.filter(({ status }) => status === 'failed').map(({ key }) => key));
    return <>
        <SelectionActionBar listType={SELECTION_BAR_LIST_TYPES.results} testID="results:selection" visible={selection.count > 0}
            label={t('sessionsList.selectionSelectedCount', { count: selection.count })} count={selection.count}
            actions={[{
                id: 'accept', label: describePieceVerb('accept'), testID: 'results:selection:accept', emphasis: 'primary', busy, disabled: busy,
                renderIcon: (color: string, size: number) => <Icon name="check-circle" size={size} color={color} />,
                onPress: () => fireAndForget(accept([...selection.selectedKeys].flatMap(key => {
                    const target = targets.get(key);
                    return target ? [{ key, title: props.titleOf(key), target }] : [];
                })), { tag: 'ResultSelection.accept' }),
            }]}
            dismiss={{ label: t('common.cancel'), testID: 'results:selection:dismiss', disabled: busy, onPress: () => store.exit() }} />
        {accepted && selection.count === 0 ? <SelectionActionBarPinnedFrame bottom={bottom} testID="results:accepted">
            <WorkPieceOutcomeTray outcome={accepted.outcome} busy={busy} onUndo={() => {}} onClose={() => onAccepted(null)}
                onRetry={() => fireAndForget(accept(accepted.chosen.filter(({ key }) => failed.has(key)), accepted), { tag: 'ResultSelection.retry' })} />
        </SelectionActionBarPinnedFrame> : null}
    </>;
}

/** A Task is accepted whole: choosing one of its results chooses them all, and taking one out takes out them all. */
function useWholeReturnsSelected(store: ListMultiSelectionStore, targets: ReadonlyMap<string, AcceptTarget>) {
    React.useEffect(() => {
        let before = store.getSnapshot().selectedKeys;
        return store.subscribe(() => {
            const now = store.getSnapshot().selectedKeys;
            if (now === before) return;
            const next = new Set(now);
            for (const target of new Set(targets.values())) {
                if (target.kind !== 'task') continue;
                if (target.rowKeys.some(key => now.has(key) && !before.has(key))) for (const key of target.rowKeys) next.add(key);
                else if (target.rowKeys.some(key => before.has(key) && !now.has(key))) for (const key of target.rowKeys) next.delete(key);
            }
            before = next;
            if (next.size !== now.size) store.setSelectedKeys([...next]);
        });
    }, [store, targets]);
}
