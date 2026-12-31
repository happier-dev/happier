import * as React from 'react';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { useDestinationVisibility } from '@/components/appShell/workspace/DestinationInstanceHost';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { ExperimentRun } from '@/sync/domains/workflows/experimentRun';
import { readAdmittedExperimentUpdates, readExperimentEditor, readExperimentUpdates, writeExperimentUpdates, type ExperimentEditor, type ExperimentUpdates } from '@/sync/domains/workflows/experimentUpdates';
import { workflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { publishOpenedWorkflowRunDetail } from '@/sync/engine/workflows/refreshWorkflowRun';
import { useWorkflowRun } from '@/sync/store/hooks';
import { t } from '@/text';
import { useHostActivelyViewedEffect } from '@/utils/runtime/useHostActivelyViewed';

export type ExperimentChangeResult = Readonly<{ kind: 'accepted' } | { kind: 'not_the_starter' } | { kind: 'refused'; message: string }>;

export type ExperimentUpdating = Readonly<{
    /** Null until the Run was asked what it takes. */
    editor: ExperimentEditor['kind'] | null;
    updates: ExperimentUpdates;
    /** Counts from the next try on. `edit` gives null where what it asks for already stands. The same words keep the same request. */
    change: (requestId: string, edit: (updates: ExperimentUpdates) => ExperimentUpdates | null) => Promise<ExperimentChangeResult>;
}>;

/**
 * What a person can still change of a running experiment: the one reader and writer of the Run's accepted revision, which
 * every device reads. Null for a Run that takes nothing new.
 */
export function useExperimentUpdates(input: Readonly<{
    runId: string;
    /** The Run's own revision: it moves when anybody's change was accepted. */
    revision: number;
    definition: WorkflowDefinitionV1 | null;
    experiment: ExperimentRun | null;
    /** There is a next try to change. */
    goesOn: boolean;
    accountLifetime: ServerAccountScopeLifetime;
}>): ExperimentUpdating | null {
    const { runId, revision, definition, experiment, accountLifetime } = input;
    const takes = React.useMemo(() => readExperimentUpdates(definition) !== null, [definition]);
    const offered = takes && input.goesOn;
    const visible = useDestinationVisibility();
    // The Run's opened detail is the one place that holds this, for this page and for the editor of its steps.
    const detail = useWorkflowRun(runId, { scope: accountLifetime.scope })?.detail;
    const editor = React.useMemo(() => detail?.editor === undefined ? null : readExperimentEditor(detail.editor), [detail?.editor]);
    const read = React.useCallback(async (signal?: AbortSignal) => {
        const opened = await workflowRunDetailActions.getRun(runId, signal, { includeEditableSteps: true }, { workflowRunUsageMode: 'summary_only' });
        if (signal?.aborted !== true && accountLifetime.isCurrent()) publishOpenedWorkflowRunDetail(opened, accountLifetime.scope);
        return opened;
    }, [accountLifetime, runId]);

    const unread = offered && (editor === null || detail === undefined || detail.run.revision < revision);
    useHostActivelyViewedEffect((viewed) => {
        if (!unread || !visible || !viewed || !accountLifetime.isCurrent()) return;
        const controller = new AbortController();
        // What it was told before stays; a change asks again and says why it can't be.
        void read(controller.signal).catch(() => undefined);
        return () => controller.abort();
    }, [accountLifetime, read, revision, unread, visible]);

    const change = React.useCallback<ExperimentUpdating['change']>(async (requestId, edit) => {
        try {
            const opened = await read();
            const now = readExperimentEditor(opened.editor);
            if (now.kind === 'not_the_starter') return now;
            if (now.kind === 'waiting') return { kind: 'refused', message: t('experiments.changes.waiting') };
            const updates = edit(now.updates);
            if (updates === null) return { kind: 'accepted' };
            const definition = writeExperimentUpdates(now.definition, updates);
            const result = await workflowRunDetailActions.updateRunSteps({ runId, requestId, expectedRevision: now.revision, definition });
            if (result.kind === 'accepted') {
                if (accountLifetime.isCurrent() && opened.editor?.kind === 'available') publishOpenedWorkflowRunDetail({ ...opened, editor: { ...opened.editor, revision: result.revision, definition } }, accountLifetime.scope);
                return { kind: 'accepted' };
            }
            if (result.kind === 'run_access_denied') return { kind: 'not_the_starter' };
            // What stands now is shown beside the refusal.
            await read().catch(() => undefined);
            return { kind: 'refused', message: result.kind === 'stale_revision' ? t('experiments.changes.meanwhile')
                : result.kind === 'coordinator_unavailable' ? t('workflows.run.stepsEdit.computerAway') : t('experiments.changes.notTaken') };
        } catch (error) {
            return { kind: 'refused', message: resolveWorkflowProblemPresentation(error, 'run').message };
        }
    }, [accountLifetime, read, runId]);

    const admitted = React.useMemo(() => readAdmittedExperimentUpdates(experiment), [experiment]);
    // Where the Run can't say what it was asked, the latest try still knows what it was told.
    const accepted = editor?.kind === 'open' ? editor.updates : null;
    return React.useMemo(() => offered ? {
        editor: editor?.kind ?? null, change,
        updates: { ...admitted, ...accepted, ...(accepted ? { said: accepted.said ?? [], dontTryAgain: accepted.dontTryAgain ?? [] } : {}) },
    } : null, [accepted, admitted, change, editor?.kind, offered]);
}
