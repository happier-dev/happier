import type { DeploymentEnvironmentRefV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentRefV1';
import { isEnvironmentDeploymentSucceededTriggerV1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { t } from '@/text';

/** The kind this trigger is shared as: an Environment page's own after-deployment check follows its schedules' rule. */
export function environmentTriggerKind(trigger: Readonly<{ kind: string }>,
    environment: DeploymentEnvironmentRefV1 | null | undefined, shareDeployTrigger: boolean | undefined): string {
    return shareDeployTrigger === true && (environment ? isEnvironmentDeploymentSucceededTriggerV1(trigger, environment)
        : trigger.kind === 'pluginEvent') ? 'schedule' : trigger.kind;
}

/** An undefined reference is an ordinary trigger surface. Null is an Environment without manage access. */
export function readEnvironmentScheduleAuthoring(
    environment: DeploymentEnvironmentRefV1 | null | undefined,
    triggerKind = 'schedule',
    existing?: WorkflowTriggerSetV1 | null,
    addsOtherTriggers = false,
): Readonly<{ deploymentEnvironment?: DeploymentEnvironmentRefV1; notice?: string; blocked?: true }> {
    if (triggerKind !== 'schedule') return {};
    const linked = existing?.deploymentEnvironment;
    if (linked) {
        if (linked.previewRole || environment && (linked.environmentId !== environment.environmentId
            || linked.serverId !== environment.serverId || linked.projectSourceId !== environment.projectSourceId)) {
            return { deploymentEnvironment: environment ?? undefined, blocked: true,
                notice: t('workflows.triggers.editor.scheduleSharing.another_environment') };
        }
        if (!environment) return { blocked: true, notice: t('workflows.triggers.editor.scheduleSharing.already_shared') };
        return { deploymentEnvironment: environment };
    }
    if (environment === undefined) return {};
    if (environment === null) return { notice: t('workflows.triggers.editor.privateEnvironmentSchedule') };
    if (existing && !existing.project) {
        return { deploymentEnvironment: environment, blocked: true,
            notice: t('workflows.triggers.editor.scheduleSharing.incompatible_placement') };
    }
    if (existing || addsOtherTriggers) {
        return { notice: t(existing && existing.triggers.length === 0
            ? 'workflows.triggers.editor.personalEmptyWorkflowSchedule' : 'workflows.triggers.editor.privateExistingWorkflowSchedule') };
    }
    return { deploymentEnvironment: environment };
}

export function selectEnvironmentScheduleAuthoring(
    environment: DeploymentEnvironmentRefV1 | undefined,
    canManage: boolean | undefined,
): DeploymentEnvironmentRefV1 | null | undefined {
    return environment === undefined ? undefined : canManage === true ? environment : null;
}
