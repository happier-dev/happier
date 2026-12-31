import * as React from 'react';
import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import type { WorkflowTriggerListRequestV1, WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { readWorkflowLibraryRowFacts, readWorkflowLibraryStateWord, readWorkflowLineThree } from '@/components/workflows/library/workflowLibraryCells';
import { projectWorkflowLibraryRecords, type WorkflowLibraryRecordRow } from '@/components/workflows/library/workflowLibraryCollection';
import { groupAccountWorkflowTriggerSets, readDefinitionToggle } from '@/components/workflows/library/workflowDefinitionToggle';
import { useWorkflowDefinitionLibrary } from '@/components/workflows/library/workflowLibraryReads';
import { projectAccountTriggerRows } from '@/components/workflows/triggers/accountTriggerRows';
import { presentScheduleHold, readTriggerScheduleHold } from '@/components/workflows/triggers/scheduleHoldPresentation';
import { useAccountWorkflowEditor } from '@/components/workflows/triggers/useAccountWorkflowEditor';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { unlinkWorkflowDefinitionDiscussion } from '@/sync/domains/workflows/workflowDefinitionActions';
import { createWorkflowDefinitionRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { t } from '@/text';

const ACCOUNT_TRIGGERS: WorkflowTriggerListRequestV1 = { scope: 'account_all' };

const NEXT_RUN_ONLY = { steps: false, nextRun: true, lastRun: false };

/**
 * A saved method in one line, in the words the Workflows list and its triggers use: what starts it and when that is
 * next, why it can't start now, or that it is off. Who runs, pays for and sees it, and its last result, are on its page.
 */
export function describeDiscussionSavedWorkflow({ record, sets, off }: Readonly<{
    record: WorkflowLibraryRecordRow;
    /** The viewer's own triggers of it. */
    sets: readonly WorkflowTriggerSetV1[];
    /** What its switch says; the list may still have to read that again. */
    off: boolean | undefined;
}>, nowMs: number): string {
    const listedOff = record.state === 'off';
    if (off ?? listedOff) return joinHappierFacts(t('workflows.destination.off'), listedOff ? record.triggerSummary : null);
    const blocked = projectAccountTriggerRows({ sets, resolveWorkflowTitle: () => null }).find(row => !row.off && row.sourceWarning)?.sourceWarning
        ?? sets.flatMap(set => set.enabled ? set.triggers.map(trigger => trigger.enabled && trigger.kind === 'schedule'
            ? presentScheduleHold(readTriggerScheduleHold(set, trigger.id), trigger.nextRunAt, nowMs)?.short : null) : []).find(Boolean);
    if (blocked) return joinHappierFacts(blocked, record.triggerSummary);
    return joinHappierFacts(listedOff ? null : readWorkflowLibraryStateWord(record.state), record.triggerSummary,
        listedOff ? null : readWorkflowLineThree(record, readWorkflowLibraryRowFacts(record), NEXT_RUN_ONLY, nowMs).start);
}

export function useDiscussionSavedWorkflows({ discussion, accountLifetime, open }: Readonly<{
    discussion: Readonly<{ serverId: string; discussionId: string }>;
    accountLifetime: ServerAccountScopeLifetime | null;
    open: boolean;
}>) {
    const enabled = open && accountLifetime?.isCurrent() === true
        && areServerProfileIdentifiersEquivalent(discussion.serverId, accountLifetime.scope.serverId);
    const library = useWorkflowDefinitionLibrary({ enabled, accountLifetime });
    const { hasMoreSavedDefinitions, loadMore, loadingMore, loadMoreFailed } = library;
    React.useEffect(() => {
        if (hasMoreSavedDefinitions && !loadingMore && !loadMoreFailed) loadMore();
    }, [hasMoreSavedDefinitions, loadMore, loadingMore, loadMoreFailed]);
    const definitions = React.useMemo(() => library.definitions.flatMap(definition => {
        const metadata = definition.metadata;
        const source = metadata?.captureProvenance?.discussion;
        return metadata && source?.discussionId === discussion.discussionId
            && areServerProfileIdentifiersEquivalent(source.serverId, discussion.serverId) ? [{ definition, title: metadata.title }] : [];
    }), [library.definitions, discussion.discussionId, discussion.serverId]);
    const read = useWorkflowTriggerSets(definitions.length > 0 ? ACCOUNT_TRIGGERS : null, accountLifetime);
    const editor = useAccountWorkflowEditor({ read, accountLifetime, titlesEnabled: false });
    const sets = React.useMemo(() => groupAccountWorkflowTriggerSets(read.sets), [read.sets]);
    const records = React.useMemo(() => new Map(projectWorkflowLibraryRecords({
        definitions: { library: definitions.map(({ definition }) => definition), sharedWithYou: [] },
        accountTriggers: definitions.flatMap(({ definition }) => sets.get(definition.definitionId) ?? []),
        summaries: null, automationSummaries: null,
    }).map(record => [record.key, record])), [definitions, sets]);
    const rows = definitions.map(({ definition, title }) => {
        const { definitionId } = definition;
        const own = sets.get(definitionId) ?? [];
        const toggle = readDefinitionToggle(own);
        const record = records.get(definitionId)!;
        return {
            definitionId,
            title,
            nextRunAt: definition.nextRunAt ?? null,
            describe: (nowMs: number) => describeDiscussionSavedWorkflow({ record, sets: own, off: toggle?.off }, nowMs),
            href: createWorkflowDefinitionRoute(definitionId, accountLifetime?.scope.serverId),
            toggle: toggle && {
                off: toggle.off,
                labelKey: toggle.labelKey,
                busy: toggle.targets.some(target => editor.pending.has(target.automationId)),
                run: async () => { await Promise.all(toggle.targets.map(target => editor.toggle(target, toggle.off))); },
            },
            unlink: accountLifetime && hasResourceAccessLevelV1(definition.access ?? null, 'edit')
                ? () => unlinkWorkflowDefinitionDiscussion({ definitionId, accountLifetime })
                : null,
        };
    });
    return {
        rows,
        status: library.status,
        failure: library.failure,
        loadingMore: hasMoreSavedDefinitions && !loadMoreFailed,
        loadMoreFailed: hasMoreSavedDefinitions && loadMoreFailed,
        retry: hasMoreSavedDefinitions && loadMoreFailed ? library.loadMore : library.retry,
    };
}
