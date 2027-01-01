import * as React from 'react';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { resolveWorkflowRunVisibleTeamV1 } from '@happier-dev/protocol/workflows/workflowRunVisibilityV1';
import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { describeStartAccount } from '@/components/sessions/new/SessionStartFacts';
import { useSessionStartPreviews } from '@/components/sessions/new/useSessionStartPreviews';
import { useWorkflowPlace } from '@/components/workflows/editor/WorkflowProjectTargetControl';
import { readWorkflowLibraryRowFacts, readWorkflowLibraryStateWord, readWorkflowLineThree } from '@/components/workflows/library/workflowLibraryCells';
import { projectWorkflowLibraryRecords, type WorkflowLibraryRecordRow } from '@/components/workflows/library/workflowLibraryCollection';
import { groupAccountWorkflowTriggerSets, readDefinitionToggle } from '@/components/workflows/library/workflowDefinitionToggle';
import { useWorkflowDefinitionLibrary } from '@/components/workflows/library/workflowLibraryReads';
import { useWorkflowLibrarySummaries } from '@/components/workflows/library/useWorkflowLibrarySummaries';
import { useWorkflowReferenceDefinition } from '@/components/workflows/presentation/useWorkflowReferenceDefinition';
import { workflowAgentName } from '@/components/workflows/preview/workflowStepDetails';
import { projectAccountTriggerRows } from '@/components/workflows/triggers/accountTriggerRows';
import { readArtifactTeamIds } from '@/components/artifacts/owner/groupArtifactsByOwner';
import { presentScheduleHold, readTriggerScheduleHold } from '@/components/workflows/triggers/scheduleHoldPresentation';
import { useAccountWorkflowEditor } from '@/components/workflows/triggers/useAccountWorkflowEditor';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { useTeamBinding } from '@/hooks/teams/useTeamBinding';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readAuthoredWorkflowSteps } from '@/sync/domains/workflows/workflowAuthoredSteps';
import { useServerScopedMachineLabel } from '@/sync/domains/state/storage';
import { unlinkWorkflowDefinitionDiscussion } from '@/sync/domains/workflows/workflowDefinitionActions';
import { createWorkflowDefinitionRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { t } from '@/text';

const NEXT_RUN_ONLY = { steps: false, nextRun: true, lastRun: false };

/**
 * A saved method in one line, in the words the Workflows list and its triggers use: what starts it and when that is
 * next, why it can't start now, or that it is off.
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

/** The methods linked here. Their link is inside each one's private header, so the shared definition list finds them. */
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
    const rows = React.useMemo(() => library.definitions.flatMap(definition => {
        const metadata = definition.metadata;
        const source = metadata?.captureProvenance?.discussion;
        return metadata && source?.discussionId === discussion.discussionId
            && areServerProfileIdentifiersEquivalent(source.serverId, discussion.serverId) ? [{ definitionId: definition.definitionId, title: metadata.title, definition }] : [];
    }), [library.definitions, discussion.discussionId, discussion.serverId]);
    return {
        rows,
        status: library.status,
        failure: library.failure,
        loadingMore: hasMoreSavedDefinitions && !loadMoreFailed,
        loadMoreFailed: hasMoreSavedDefinitions && loadMoreFailed,
        retry: hasMoreSavedDefinitions && loadMoreFailed ? library.loadMore : library.retry,
    };
}

export type DiscussionSavedWorkflow = ReturnType<typeof useDiscussionSavedWorkflows>['rows'][number];

/** Everything one linked method says here, each part read at its own address. */
export function useDiscussionSavedWorkflow({ definitionId, definition }: DiscussionSavedWorkflow, accountLifetime: ServerAccountScopeLifetime, retryListing: () => void) {
    const { scope } = accountLifetime;
    const { serverId } = scope;
    const triggers = useWorkflowTriggerSets(React.useMemo(() => ({ workflow: definitionId }), [definitionId]), accountLifetime);
    const editor = useAccountWorkflowEditor({ read: triggers, accountLifetime, titlesEnabled: false });
    const own = React.useMemo(() => groupAccountWorkflowTriggerSets(triggers.sets).get(definitionId) ?? [], [definitionId, triggers.sets]);
    const record = React.useMemo(() => projectWorkflowLibraryRecords({
        definitions: { library: [definition], sharedWithYou: [] }, accountTriggers: own, summaries: null, automationSummaries: null,
    }).find(row => row.key === definitionId)!, [definition, definitionId, own]);
    const toggle = readDefinitionToggle(own);

    const results = useWorkflowLibrarySummaries([definitionId], { accountLifetime });
    const summary = results.summaries?.get(definitionId);
    const lastRun = summary?.lastRun ?? null;
    const lastSuccessfulRunId = summary?.lastSuccessfulRunId ?? null;

    // Where it works is its trigger's choice; a method nothing starts gets its computer when a person starts it.
    const set = own.find(candidate => candidate.enabled) ?? own[0];
    const project = set?.project ?? null;
    const placedMachineId = project && 'machineId' in project ? project.machineId : null;
    const machineName = useServerScopedMachineLabel(serverId, placedMachineId);
    const place = useWorkflowPlace({ target: project, machineName });

    const content = useWorkflowReferenceDefinition(definitionId, true, accountLifetime);
    const starts = React.useMemo((): Parameters<typeof useSessionStartPreviews>[1] => {
        if (!content.definition || !placedMachineId) return [];
        const rows = new Map<string, Parameters<typeof useSessionStartPreviews>[1][number]>();
        for (const { selection } of readAuthoredWorkflowSteps(content.definition)) {
            const { agentTarget, modelSelection, connectedServices, teamCredentialBindings } = selection;
            if (!agentTarget) continue;
            const input = { modelSelection: modelSelection ?? undefined, connectedServices, teamCredentialBindings };
            const id = `${buildBackendTargetKeyV2(agentTarget)}:${JSON.stringify(input)}`;
            rows.set(id, { id, target: agentTarget, agentName: workflowAgentName(agentTarget.identity),
                computer: { id: placedMachineId, name: machineName }, input });
        }
        return [...rows.values()];
    }, [content.definition, machineName, placedMachineId]);
    const previews = useSessionStartPreviews(scope, starts);
    const payers = [...new Set([...previews.values()].flatMap(({ preview: { account } }) => {
        if (!account || account.kind === 'unavailable') return [];
        const { label, value } = describeStartAccount(account);
        return [`${label}: ${value}`];
    }))];

    const toSession = set?.destinations?.usesOriginSession === true || (set?.destinations?.targetSessionIds?.length ?? 0) > 0;
    const shared = resolveWorkflowRunVisibleTeamV1([...new Set(readArtifactTeamIds(definition))]);
    const visibleTeamId = set ? set.context?.visibleTeamId : triggers.status === 'ready' && shared.ok ? shared.visibleTeamId : undefined;
    const binding = useTeamBinding(serverId, visibleTeamId ?? '');
    const teamProjection = binding.kind === 'bound' ? binding : binding.kind === 'resolving' ? binding.retained : undefined;
    const team = teamProjection?.scope.accountId === scope.accountId ? teamProjection.snapshot?.data?.name : undefined;
    const audience = visibleTeamId === null ? toSession ? null : t('repeatResult.onlyYou')
        : team ? t('workflows.start.visibility.visibleTo', { team }) : null;

    return {
        nextRunAt: definition.nextRunAt ?? null,
        describe: (nowMs: number) => describeDiscussionSavedWorkflow({ record, sets: own, off: toggle?.off }, nowMs),
        href: createWorkflowDefinitionRoute(definitionId, serverId),
        toggle: toggle && {
            off: toggle.off,
            labelKey: toggle.labelKey,
            busy: toggle.targets.some(target => editor.pending.has(target.automationId)),
            run: async () => { await Promise.all(toggle.targets.map(target => editor.toggle(target, toggle.off))); },
        },
        unlink: hasResourceAccessLevelV1(definition.access ?? null, 'edit')
            ? () => unlinkWorkflowDefinitionDiscussion({ definitionId, accountLifetime })
            : null,
        facts: joinHappierFacts(place.machineName ? t('repeatResult.worksOn', { computer: place.machineName }) : null, ...payers, audience),
        lastRun,
        /** Only where the last one isn't it. */
        lastGoodRunId: lastSuccessfulRunId === lastRun?.runId ? null : lastSuccessfulRunId,
        failures: [
            // The list's own line about what starts it can fail apart from the triggers themselves.
            ...(triggers.status === 'failed' || definition.triggerSummaryErrorCode !== undefined ? [{ part: 'triggers', reason: t('workflows.triggers.section.loadFailed'),
                retry: () => { if (triggers.status === 'failed') triggers.retry(); if (definition.triggerSummaryErrorCode !== undefined) retryListing(); } }] : []),
            ...(content.status === 'failed' ? [{ part: 'setup', reason: t('workflows.editor.loadFailedTitle'), retry: content.retry }] : []),
            ...(results.failed || results.failuresById.has(definitionId)
                ? [{ part: 'runs', reason: t('workflows.destination.history.loadFailedTitle'), retry: results.retry }] : []),
        ],
    };
}
