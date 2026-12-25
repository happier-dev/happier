import * as React from 'react';
import type { ManagedMachineReadSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';

import { readManagedLaunchName } from '@/components/approvals/approvalReferenceReading';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { isManagedMachineAsleep } from '@/components/settings/machines/managed/managedMachineCreation';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useStorage } from '@/sync/domains/state/storage';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { homeDomainFailureCode } from '@/sync/api/home/homeDomainActions';
import { classifyHomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { describeComputerStart } from './useWorkflowRunComputerStart';
import { describeWorkflowRunState } from './workflowLifecyclePresentation';
import { formatWorkflowProblemMessage } from './workflowProblemPresentation';
import { useWorkflowReferenceTitles } from './workflowReferenceOptions';

/** A Run started by hand that its computer, new or woken for it, starts first. It exists only from then on, so the computer speaks for it. */
export type WorkflowRunStartingComputer = Readonly<{
    runId: string;
    title: string;
    state: 'queued' | 'failed';
    /** What happens to the computer, or why it or the Run did not start. */
    line: string;
    /** The computer's page, which also retries, deletes and removes it. */
    route: string;
    /** Ends the start: a computer still being made is given up, one that is there is turned off again and stays. */
    cancel?: () => void;
    cancelling: boolean;
}>;

function readStartingRun(machine: ManagedMachineReadSnapshotV1) {
    const creation = machine.homeCreation;
    if (!creation?.run || machine.archivedAt !== undefined) return null;
    const isGivenUp = machine.creationState !== 'active' || machine.desired === 'delete' || machine.cleanup !== undefined;
    if (creation.pending) return isGivenUp ? null : { ...creation.run, errorCode: undefined };
    // The Home gives up one that it could not make, or that its provider no longer has, like a deleted one. Whoever waits for the Run still has to hear why.
    if (!creation.errorCode || creation.errorCode === 'creation_canceled'
        || isGivenUp && machine.enrolledMachineId && creation.errorCode !== 'resource_absent') return null;
    return { ...creation.run, errorCode: creation.errorCode };
}

/** The Runs this person's new computers on one Home still have to start, for every list of Runs and the Workflow itself. */
export function useWorkflowRunsStartingComputer(serverId: string | null | undefined, workflow?: string): readonly WorkflowRunStartingComputer[] {
    const homes = React.useMemo(() => serverId ? [serverId] : [], [serverId]);
    const { machinesByServerId } = useManagedMachineInventory(homes);
    const machines = serverId ? machinesByServerId[serverId] : undefined;
    const starting = React.useMemo(() => (machines ?? []).flatMap(machine => {
        const run = readStartingRun(machine);
        return run && (workflow === undefined || run.workflow === workflow) ? [{ machine, run }] : [];
    }), [machines, workflow]);
    // The Run shows itself as soon as it exists, a moment before its computer reports that it is done.
    const keys = React.useMemo(() => starting.map(({ run }) => workflowRunStoreKey(run.runId)), [starting]);
    const known = useStorage(state => keys.filter(key => state.workflowRunsById[key]).join(' '), { workflowRunsById: keys });
    const unnamed = React.useMemo(() => [...new Set(starting.flatMap(({ run }) => run.title || !run.workflow ? [] : [run.workflow]))], [starting]);
    const readTitle = useWorkflowReferenceTitles(unnamed, unnamed.length > 0);
    const [cancelling, setCancelling] = React.useState<string | null>(null);
    const cancel = useEventCallback(async (machine: ManagedMachineReadSnapshotV1) => {
        if (cancelling !== null || !serverId) return;
        setCancelling(machine.id);
        try {
            const target = { homeId: machine.homeId, managedId: machine.id };
            const context = { surface: 'ui', authority: 'present_user', serverId } as const;
            const execute = createFrontDoorActionExecute();
            const outcome = classifyHomeActionOutcome(machine.enrolledMachineId
                ? await execute.confirmed('machines.managed.power.set', { ...target, intent: 'stop', when: 'now', expectedRevision: machine.intentRevision }, context)
                : await execute.confirmed('machines.managed.cancel', { ...target, expectedIntentRevision: machine.intentRevision }, context));
            if (outcome.kind === 'failed') publishPresentationNotice({ key: `workflow-run-computer-cancel:${machine.id}`, severity: 'error',
                message: describeFailure(homeDomainFailureCode(outcome.failure)) });
        } finally { setCancelling(null); }
    });
    return React.useMemo(() => {
        const shown = new Set(known.split(' '));
        return starting.flatMap(({ machine, run }, index): WorkflowRunStartingComputer[] => shown.has(keys[index]!) ? [] : [{
            runId: run.runId, title: run.title ?? (run.workflow ? readTitle(run.workflow) : null) ?? t('workflows.run.untitled'),
            ...(run.errorCode ? { state: 'failed', line: describeFailure(run.errorCode, 'start') }
                : { state: 'queued', line: (isManagedMachineAsleep(machine) ? t('managedWake.starting', { machine: readManagedLaunchName(machine) ?? t('common.machine') }) : null)
                    ?? describeComputerStart(machine) ?? describeWorkflowRunState('queued').label }),
            route: `/settings/machines/managed/${encodeURIComponent(machine.id)}?serverId=${encodeURIComponent(serverId!)}`,
            ...(run.errorCode ? {} : { cancel: () => fireAndForget(cancel(machine), { tag: 'workflowRunComputer.cancel' }) }),
            cancelling: cancelling === machine.id,
        }]);
    }, [cancel, cancelling, keys, known, readTitle, serverId, starting]);
}

function describeFailure(rawCode: string, scope?: 'start'): string {
    // Nobody tells the computer the answer, so this stays true after a no as well.
    if (rawCode === 'approval_required') return t('workflows.destination.now.newComputerAsks');
    return formatWorkflowProblemMessage(new WorkflowActionError({ message: rawCode, rawCode }), scope);
}
