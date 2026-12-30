import type { DeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/contracts/v1';
import { selectDeploymentEdgeDomainControllerV1 } from '@happier-dev/deployments';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { createActionExecuteFailureError, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { HostReviewedChildrenPreparationV1 } from '@happier-dev/protocol/actions/executor/types';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { PluginEventAutomationSetupResultV1Schema } from '@happier-dev/protocol/automations/event-setup-result';
import type { DeploymentDomainHealthCoverageV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentDomainContentV1 } from '@happier-dev/protocol/deployments/deploymentDomainContentV1';
import { HealthCheckSourceConfigV1Schema, HEALTH_CHECK_EVENT_SOURCE_SELECTION_V1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { createHealthCheckSourceInstanceIdV1 } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, HEALTH_CHECK_EVENT_REFS_V1, HEALTH_CHECK_SETUP_ACTION_REF_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { AUTOMATION_EVENT_WATCHER_NOT_CURRENT } from '@happier-dev/protocol/workflows/workflowOperationErrorCodeV1';
import type { PluginMachineMaterializationRefV1 } from '@happier-dev/protocol/plugins/availability/materializationRefV1';
import { WorkflowTriggerListResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { readSavedHealthCheckSourceForHost } from './readSavedHealthCheckSource';

const SETUP_ROLE = 'domain-health.setup';
const SOURCE_ROLE = 'domain-health.source';
const DEFINITION_ROLE = 'domain-health.definition';
const WRITE_ROLE = 'domain-health.save';
type Plan = Pick<HostReviewedChildrenPreparationV1, 'children' | 'prepareExecutionContext'>;
type SourceConfig = import('@happier-dev/protocol/deployments/healthCheckSourceV1').HealthCheckSourceConfigV1;
type Alerts = NonNullable<SourceConfig['alerts']>;
type Domain = Readonly<{ domainId: string; targetLinkId: string; content: DeploymentDomainContentV1 }>;
const unavailable = (errorCode: string): DeploymentDomainHealthCoverageV1 => ({ status: 'unavailable', errorCode });
function fromRefusal(refusal: Pick<ActionExecuteFailure, 'errorCode' | 'failureCause'>): DeploymentDomainHealthCoverageV1 {
    const { errorCode, failureCause } = refusal;
    return { status: 'unavailable', errorCode, ...(failureCause ? { failureCause } : {}) };
}

/** Prepare and complete one native edge route using its existing saved Environment check source. */
export function prepareNativeDomainHealthEnrollment(input: Readonly<{
    environment: DeploymentEnvironmentDetailV1; domain: Domain; machineId: string;
    readAlerts(context: ActionExecutorContext): Promise<Alerts>;
    resolveWatcher(machineId: string, context: ActionExecutorContext): Promise<PluginMachineMaterializationRefV1 | null>;
}>, context: ActionExecutorContext): Plan | null {
    const { environment: { environment }, domain } = input;
    const controller = selectDeploymentEdgeDomainControllerV1(environment, domain, domain.content);
    if (controller.kind === 'notApplicable') return null;
    const previousApproval = context.approvedActionReplay;
    // Older accepted Domain requests replay without acquiring newly introduced effects.
    if (previousApproval && !previousApproval.hostReviewedChildren?.children.some(child => child.role === SETUP_ROLE)) return null;
    const assigned = controller.kind === 'assigned' && controller.machineId === input.machineId;
    const subject = { kind: 'environment', environmentId: environment.id } as const;
    const sourceInstanceId = createHealthCheckSourceInstanceIdV1(subject);
    const sourceRequest = { healthSource: { environmentId: environment.id } };
    const check = { checkId: domain.domainId,
        kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' },
        binding: { kind: 'environmentHealth' as const, domainId: domain.domainId, targetLinkId: domain.targetLinkId },
        config: {}, periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1 };
    const enrolled: DeploymentDomainHealthCoverageV1 = { status: 'enrolled' };

    const complete: NonNullable<ActionExecutorContext['deploymentDomainHealthEnrollment']> = async (saved, admitted) => {
        if (!assigned) return { status: 'choose_controller' };
        const port = admitted.hostReviewedChild;
        if (!port) return unavailable('action_forbidden');
        try {
            const retained = await readSavedHealthCheckSourceForHost({ sourceInstanceId, environmentId: environment.id, signal: admitted.signal }, {
                async list(request) {
                    const read = await port.invoke({ action: 'workflow.trigger.list', role: SOURCE_ROLE, input: normalizeStrictJsonValue(request) });
                    if (!read.ok) throw createActionExecuteFailureError(read);
                    return read.result;
                },
            });
            if (retained.kind === 'unavailable') return fromRefusal({ errorCode: retained.code, failureCause: retained.failureCause });
            if (retained.kind === 'available' && retained.source.checks.some(({ binding, kind }) =>
                binding.kind === 'environmentHealth' && binding.domainId === domain.domainId && binding.targetLinkId === domain.targetLinkId
                && kind.pluginId === check.kind.pluginId && kind.localId === check.kind.localId)) return enrolled;
            const alerts = retained.kind === 'available'
                ? retained.source.alerts ?? { channels: [], phases: ['open', 'recovered'] }
                : await input.readAlerts(admitted);
            const setup = await port.invoke({ action: HEALTH_CHECK_SETUP_ACTION_REF_V1, role: SETUP_ROLE,
                input: normalizeStrictJsonValue({ v: 1, subject, checks: [check], alerts }),
                invocationServices: { deploymentDomainHealthSetup: { environmentId: saved.environmentId,
                    domainId: saved.id, targetLinkId: saved.targetLinkId } } });
            if (!setup.ok) return fromRefusal(setup);
            const setupResult = PluginEventAutomationSetupResultV1Schema.parse(setup.result);
            const config = HealthCheckSourceConfigV1Schema.parse(setupResult.sourceConfig);
            if (setupResult.sourceInstanceId !== sourceInstanceId
                || setupResult.sourceContractVersion !== HEALTH_CHECK_EVENT_SOURCE_SELECTION_V1.sourceContractVersion) {
                return unavailable('invalid_action_output');
            }
            const trigger = { kind: 'pluginEvent', eventRef: HEALTH_CHECK_EVENT_REFS_V1.status,
                sourceInstanceId, sourceContractVersion: setupResult.sourceContractVersion, sourceConfig: config,
                displayLabel: setupResult.displayLabel, filter: null, maximumObservationAgeMs: null };
            if (retained.kind === 'unconfigured') {
                const observerMachineId = input.environment.content?.healthObserverMachineId ?? input.machineId;
                const watcher = await input.resolveWatcher(observerMachineId, admitted);
                if (watcher?.machineId !== observerMachineId) return unavailable('machine_unavailable');
                const write = await port.invoke({ action: WORKFLOW_TRIGGER_ADD_ACTION_ID, role: WRITE_ROLE,
                    input: normalizeStrictJsonValue({ name: setupResult.displayLabel,
                        observationOnly: { kind: 'observationOnly', deploymentEnvironment: {
                            serverId: environment.serverId, projectSourceId: environment.projectSourceId, environmentId: environment.id,
                        } }, trigger: { ...trigger, enabled: true,
                            observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: watcher } } }) });
                return write.ok ? enrolled : fromRefusal(write);
            }
            const definition = await port.invoke({ action: 'workflow.trigger.list', role: DEFINITION_ROLE,
                input: { automationId: retained.automationId, triggerId: retained.triggerId } });
            if (!definition.ok) return fromRefusal(definition);
            const exact = WorkflowTriggerListResultV1Schema.parse(definition.result);
            const current = exact.sets.find(set => set.automationId === retained.automationId);
            const event = current?.triggers.find(row => row.id === retained.triggerId);
            if (retained.templateVersion === undefined || current?.revision !== retained.templateVersion
                || event?.kind !== 'pluginEvent' || !exact.triggerDefinition || exact.triggerDefinition.triggerId !== retained.triggerId) {
                return unavailable('currentness_conflict');
            }
            const { v: _version, webhookRoutingSourceInstanceId: _routing, ...previous } = exact.triggerDefinition.definition;
            if (!retained.observer) return unavailable(AUTOMATION_EVENT_WATCHER_NOT_CURRENT);
            const { machineId, pluginId, materializationId } = retained.observer;
            const observationTransport = { kind: 'checkpointedPull',
                watcherMaterializationRef: { machineId, pluginId, materializationId } };
            const write = await port.invoke({ action: WORKFLOW_TRIGGER_UPDATE_ACTION_ID, role: WRITE_ROLE,
                input: normalizeStrictJsonValue({ automationId: retained.automationId, triggerId: retained.triggerId,
                    expectedRevision: retained.templateVersion, patch: { trigger: { ...trigger, ...previous, eventRef: event.eventRef, observationTransport,
                        sourceConfig: { ...retained.source, checks: [...retained.source.checks, ...config.checks] },
                    } } }) });
            return write.ok ? enrolled : fromRefusal(write);
        } catch (error) {
            return fromRefusal(normalizeActionExecutorThrownError(error, 'deployment.domain.health_enrollment'));
        }
    };
    return {
        children: assigned ? [
            { action: 'workflow.trigger.list', role: SOURCE_ROLE, input: sourceRequest },
            { action: HEALTH_CHECK_SETUP_ACTION_REF_V1, role: SETUP_ROLE, scopeInput: { subject, checks: [check] } },
            { action: 'workflow.trigger.list', role: DEFINITION_ROLE },
            { action: WORKFLOW_TRIGGER_ADD_ACTION_ID, role: WRITE_ROLE },
            { action: WORKFLOW_TRIGGER_UPDATE_ACTION_ID, role: WRITE_ROLE },
        ] : [],
        prepareExecutionContext: async admitted => ({ ...admitted, deploymentDomainHealthEnrollment: complete }),
    };
}
