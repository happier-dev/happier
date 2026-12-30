import * as React from 'react';
import type { ManagedMachineReadSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { useShallow } from 'zustand/react/shallow';

import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { isArtifactInventoryLoaded } from '@/sync/domains/artifacts/artifactInventory';
import { useMachinePresenceSummaries } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { EMPTY_STORAGE_SCOPE } from '@/sync/domains/state/storageSubscriptions';
import { useStorage } from '@/sync/domains/state/storage';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { homeDomainFailureCode } from '@/sync/api/home/homeDomainActions';
import { classifyHomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { describeComputerStart } from './useWorkflowRunComputerStart';
import { describeWorkflowRunState, type WorkflowRunStatePresentation } from './workflowLifecyclePresentation';
import { formatWorkflowProblemMessage } from './workflowProblemPresentation';
import { useWorkflowReferenceTitles } from './workflowReferenceOptions';

/** A Run started by hand that its computer, new or woken for it, starts first. It exists only from then on, so the computer speaks for it. */
export type WorkflowRunStartingComputer = Readonly<{
    runId: string;
    title: string;
    /** `asks`: the person's settings ask before the Run starts, which is no failure. */
    state: 'queued' | 'asks' | 'failed';
    /** Its state's mark, the same wherever the Run is listed. */
    mark: WorkflowRunStatePresentation;
    /** What happens to the computer, or why it or the Run did not start. */
    line: string;
    /** Where the person goes on, when the line alone does not say it. */
    detail?: string;
    /** The computer's page, which also retries, deletes and removes it; the Inbox while the settings ask. */
    route: string;
    /** Stops this Run while its computer is being made or waking. */
    cancel?: () => void;
    cancelling: boolean;
}>;

type StartingRun = NonNullable<NonNullable<ManagedMachineReadSnapshotV1['homeCreation']>['run']> & Readonly<{ errorCode?: string }>;

function readStartingRun(machine: ManagedMachineReadSnapshotV1): StartingRun | null {
    const creation = machine.homeCreation;
    if (!creation?.run || machine.archivedAt !== undefined) return null;
    const isGivenUp = machine.creationState !== 'active' || machine.desired === 'delete' || machine.cleanup !== undefined;
    if (creation.pending) return isGivenUp ? null : creation.run;
    // The Home gives up one that it could not make, or that its provider no longer has, like a deleted one. Whoever waits for the Run still has to hear why.
    if (!creation.errorCode || creation.errorCode === 'creation_canceled'
        || isGivenUp && machine.enrolledMachineId && creation.errorCode !== 'resource_absent') return null;
    return { ...creation.run, errorCode: creation.errorCode };
}

const INBOX_SCOPE = {
    profileScope: true, isDataReady: true, artifactsLoaded: true, artifactInboxLoaded: true,
    artifactInventoryKindsLoaded: true, artifactInboxOrder: true,
} as const;

/** The Runs this person's new computers on one Home still have to start, for every list of Runs and the Workflow itself. */
export function useWorkflowRunsStartingComputer(serverId: string | null | undefined, workflow?: string): readonly WorkflowRunStartingComputer[] {
    const homes = React.useMemo(() => serverId ? [serverId] : [], [serverId]);
    const { entries, machinesByServerId } = useManagedMachineInventory(homes);
    const scopeServerId = serverId ? resolveServerProfileScopeIdForIdentifier(serverId) || serverId : null;
    const accountId = scopeServerId === null ? undefined : entries[scopeServerId]?.accountId;
    const machines = serverId ? machinesByServerId[serverId] : undefined;
    const starting = React.useMemo(() => (machines ?? []).flatMap(machine => {
        const run = readStartingRun(machine);
        return run && (workflow === undefined || run.workflow === workflow) ? [{ machine, run }] : [];
    }), [machines, workflow]);
    const controllerIds = React.useMemo(() => starting.map(({ machine, run }) => run.errorCode ? '' : machine.controller?.machineId ?? ''), [starting]);
    const controllers = useMachinePresenceSummaries(serverId, controllerIds);
    const asking = React.useMemo(() => starting.filter(({ machine, run }) =>
        run.errorCode === 'approval_required' && machine.enrolledMachineId), [starting]);
    const openQuestions = useStorage(useShallow(state => {
        if (!asking.length || state.profileScope?.serverId !== serverId || !state.isDataReady
            || !isArtifactInventoryLoaded(state, 'inboxOpen')) return null;
        return asking.filter(({ machine, run }) => state.artifactInboxOrder.some(({ listedApproval }) => {
            if (!listedApproval || listedApproval.artifact.header?.machineId !== machine.enrolledMachineId) return false;
            const body = listedApproval.admitted?.parsed;
            if (!body) return true;
            if (body.family !== 'built_in') return false;
            const args = body.request.actionArgs;
            return args !== null && typeof args === 'object' && 'runId' in args && args.runId === run.runId;
        })).map(({ run }) => run.runId);
    }), asking.length ? INBOX_SCOPE : EMPTY_STORAGE_SCOPE);
    // A Run already visible as queued can report that it asks before the Inbox receives the question.
    const previous = React.useRef<{ serverId: typeof serverId; runs: ReadonlySet<string> }>(undefined);
    const awaitingQuestion = React.useMemo(() => {
        const prior = previous.current?.serverId === serverId ? previous.current?.runs : undefined;
        return new Set(starting.flatMap(({ run }) => {
            if (!run.errorCode || (run.errorCode === 'approval_required' && prior?.has(run.runId)
                && !openQuestions?.includes(run.runId))) return [run.runId];
            return [];
        }));
    }, [openQuestions, serverId, starting]);
    React.useLayoutEffect(() => { previous.current = { serverId, runs: awaitingQuestion }; }, [awaitingQuestion, serverId]);
    // The Run shows itself as soon as it exists, a moment before its computer reports that it is done.
    const keys = React.useMemo(() => scopeServerId && accountId
        ? starting.map(({ run }) => workflowRunStoreKey(run.runId, { serverId: scopeServerId, accountId }))
        : [], [accountId, scopeServerId, starting]);
    const known = useStorage(state => keys.filter(key => state.workflowRunsById[key]).join(' '), { workflowRunsById: keys });
    const unnamed = React.useMemo(() => [...new Set(starting.flatMap(({ run }) => run.title || !run.workflow ? [] : [run.workflow]))], [starting]);
    const readTitle = useWorkflowReferenceTitles(unnamed, unnamed.length > 0);
    const [cancelling, setCancelling] = React.useState<string | null>(null);
    const cancel = useEventCallback(async (machine: ManagedMachineReadSnapshotV1, runId: string) => {
        if (cancelling !== null || !serverId) return;
        setCancelling(machine.id);
        const report = (message: string) => publishPresentationNotice({ key: `workflow-run-computer-cancel:${machine.id}`, severity: 'error', message });
        try {
            const target = { homeId: machine.homeId, managedId: machine.id };
            const context = { surface: 'ui', authority: 'present_user', serverId } as const;
            const execute = createFrontDoorActionExecute();
            const outcome = classifyHomeActionOutcome(await execute.confirmed('machines.managed.cancel', {
                ...target, expectedIntentRevision: machine.intentRevision, runId,
            }, context));
            if (outcome.kind === 'failed') report(describeFailure(homeDomainFailureCode(outcome.failure)));
            if (outcome.kind === 'approval_pending') report(describeFailure('approval_required'));
        } catch (error) {
            report(formatWorkflowProblemMessage(error));
        } finally { setCancelling(null); }
    });
    return React.useMemo(() => {
        const shown = new Set(known.split(' '));
        return starting.flatMap(({ machine, run }, index): WorkflowRunStartingComputer[] => {
            if (shown.has(keys[index]!) || (run.errorCode === 'approval_required' && machine.enrolledMachineId
                && openQuestions && !openQuestions.includes(run.runId) && !awaitingQuestion.has(run.runId))) return [];
            return [{
                runId: run.runId, title: run.title ?? (run.workflow ? readTitle(run.workflow) : null) ?? t('workflows.run.untitled'),
                ...(run.errorCode === 'approval_required' ? { state: 'asks', mark: describeWorkflowRunState('waiting_for_review'),
                    line: t('workflows.destination.now.newComputerAsks'), detail: t('workflows.destination.now.newComputerAsksWhere') }
                    : run.errorCode ? { state: 'failed', mark: describeWorkflowRunState('failed'), line: describeFailure(run.errorCode, 'start') }
                    : { state: 'queued', mark: describeWorkflowRunState('claimed'),
                        line: describeComputerStart(machine, controllers[index]!) ?? describeWorkflowRunState('queued').label }),
                route: run.errorCode === 'approval_required' ? '/inbox?view=needs_you' : `/settings/machines/managed/${encodeURIComponent(machine.id)}?serverId=${encodeURIComponent(serverId!)}`,
                ...(run.errorCode ? {} : { cancel: () => fireAndForget(cancel(machine, run.runId), { tag: 'workflowRunComputer.cancel' }) }),
                cancelling: cancelling === machine.id,
            }];
        });
    }, [awaitingQuestion, cancel, cancelling, controllers, keys, known, openQuestions, readTitle, serverId, starting]);
}

function describeFailure(rawCode: string, scope?: 'start'): string {
    return formatWorkflowProblemMessage(new WorkflowActionError({ message: rawCode, rawCode }), scope);
}
