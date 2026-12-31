import { HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import type { WorkflowTriggerAddRequestV1, WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import {
    buildTriggerDefinition,
    buildTriggerTarget,
    readWorkflowTriggerSetForm,
    type TriggerThenValue,
    type TriggerWhenValue,
} from '../triggers/sessionTriggerForm';

export type EventWhen = Extract<TriggerWhenValue, { kind: 'pluginEvent' }>;
type Notice = Extract<TriggerThenValue, { kind: 'notifyMe' }>;

/** Author one Account trigger from the Event setup result and the person's notice choice. */
export function buildEventCheckWrite(input: Readonly<{
    when: EventWhen;
    then: Notice;
    project: WorkflowProjectTargetV1;
    enabled: boolean;
}>) {
    if (input.when.observationOnly) return null;
    const trigger = buildTriggerDefinition({ when: input.when, enabled: input.enabled, sessionId: null });
    const target = buildTriggerTarget(input.then, 'account');
    if (trigger?.kind !== 'pluginEvent' || !('sourceInstanceId' in trigger) || target?.kind !== 'inline') return null;
    return { trigger, target, project: input.project } satisfies WorkflowTriggerAddRequestV1;
}

/** Change a saved one. Its source stays as saved unless the person set it up again. */
export function buildEventCheckPatch({ when, then, project, enabled }: Omit<Parameters<typeof buildEventCheckWrite>[0], 'project'> & Readonly<{ project?: WorkflowProjectTargetV1 }>) {
    const target = buildTriggerTarget(then, 'account');
    if (target?.kind !== 'inline') return null;
    const change = { target, enabled, ...(project ? { project } : {}) };
    if (when.value === null) return change;
    const { enabled: _enabled, ...trigger } = when.value;
    return { ...change, trigger };
}

/** Computers, health checks and backups are checked in places of their own; every other event can be followed from Monitoring. */
export const isFollowedEvent = (eventRef: Readonly<{ pluginId: string }>) => eventRef.pluginId !== HEALTH_CHECK_EVENT_REFS_V1.status.pluginId;

/** Reopen the existing trigger. Its saved observation and address belong to History and source setup. */
export function readEventCheck(set: WorkflowTriggerSetV1) {
    if (set.scopeSessionId != null || set.triggers.length !== 1) return null;
    const trigger = set.triggers[0];
    if (trigger?.kind !== 'pluginEvent') return null;
    const form = readWorkflowTriggerSetForm(set, trigger.id);
    if (form?.kind !== 'execution' || form.when.kind !== 'pluginEvent' || form.then.kind !== 'notifyMe') return null;
    return { automationId: set.automationId, project: set.project, trigger,
        when: form.when, then: form.then, enabled: form.enabled };
}
