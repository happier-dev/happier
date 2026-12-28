import { describe, expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { selectDeploymentEdgeDomainControllerV1 } from '@happier-dev/deployments';
import { createHostReviewedChildPortV1, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { HEALTH_CHECK_EVENT_REFS_V1, HEALTH_CHECK_SETUP_ACTION_REF_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { createHealthCheckSourceInstanceIdV1 } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { prepareNativeDomainHealthEnrollment } from './domainHealthEnrollment';
import { createSavedHealthChecksHost } from './savedHealthChecks';
import { prepareOwnServerDomainReviewedChildren } from '../targets/ownServer/ownServerDomainActions';

const baseContext: ActionExecutorContext = {
    surface: 'api',
    authority: 'present_user',
    serverId: 'server-1',
    serverIdentityId: 'server-1',
    runtimeAccountId: 'account-1',
    actionCaller: { kind: 'host' },
};

function nativeEdgeDetail(overrides?: Readonly<{ controllerMachineId?: string | null; edgeMachineId?: string }>) {
    const base = createDeploymentEnvironmentDetailV1();
    const edgeMachineId = overrides?.edgeMachineId ?? 'edge-machine';
    const controllerMachineId = overrides && 'controllerMachineId' in overrides ? overrides.controllerMachineId : 'controller-machine';
    const targetLinkId = base.targetLinks[0]?.targetLink.id ?? 'target-link-1';
    return {
        ...base,
        environment: {
            ...base.environment,
            controllerMachineId: controllerMachineId ?? null,
            runtimeTargetLinkId: targetLinkId,
            ingress: { kind: 'edgeCaddy' as const, edgeMachineId },
        },
        content: {
            ...base.content,
            ingress: { kind: 'edgeCaddy' as const, edgeMachineId },
        },
    };
}

const defaultTargetLinkId = createDeploymentEnvironmentDetailV1().targetLinks[0]?.targetLink.id ?? 'target-link-1';
const nativeDomain = {
    domainId: 'domain-1',
    targetLinkId: defaultTargetLinkId,
    content: { hostname: 'app.example.test', target: { kind: 'native' as const, service: 'web', containerPort: 8080 } },
};

describe('native Domain Add automatic health-check enrollment', () => {
    it('selects an outside controller only for attached native edge routes on a distinct machine', () => {
        const assigned = nativeEdgeDetail();
        expect(selectDeploymentEdgeDomainControllerV1(assigned.environment, nativeDomain, nativeDomain.content))
            .toEqual({ kind: 'assigned', machineId: 'controller-machine' });

        const sameMachine = nativeEdgeDetail({ controllerMachineId: 'edge-machine', edgeMachineId: 'edge-machine' });
        expect(selectDeploymentEdgeDomainControllerV1(sameMachine.environment, nativeDomain, nativeDomain.content))
            .toEqual({ kind: 'chooseController' });

        const noController = nativeEdgeDetail({ controllerMachineId: null });
        expect(selectDeploymentEdgeDomainControllerV1(noController.environment, nativeDomain, nativeDomain.content))
            .toEqual({ kind: 'chooseController' });

        expect(selectDeploymentEdgeDomainControllerV1(assigned.environment, nativeDomain, {
            ...nativeDomain.content,
            target: { kind: 'provider' },
        })).toEqual({ kind: 'notApplicable' });
    });

    it.each(['controller-machine', 'watcher-machine', 'offline-watcher', 'forbidden-watcher'])('enrolls a native edge Domain through savedHealthChecks deploymentDomainHealthSetup admission and replays idempotently on %s', async watcherMachineId => {
        const original = nativeEdgeDetail();
        const detail = watcherMachineId === 'controller-machine' ? original : { ...original,
            content: { ...original.content!, healthObserverMachineId: watcherMachineId } };
        const refusalCode = {
            'offline-watcher': 'machine_unavailable', 'forbidden-watcher': 'action_forbidden',
        }[watcherMachineId as string];
        const resolveWatcher = vi.fn(async (machineId?: string) => {
            if (refusalCode && machineId === watcherMachineId) throw createActionExecuteFailureError({ ok: false, errorCode: refusalCode, error: refusalCode });
            return { pluginId: 'happier.machine.services', machineId: machineId ?? 'controller-machine', materializationId: 'mat-1' };
        });
        const sourceInstanceId = createHealthCheckSourceInstanceIdV1({ kind: 'environment', environmentId: detail.environment.id });
        const executeAction = vi.fn(async () => {
            throw new Error('deploymentDomainHealthSetup should not re-read the Environment');
        });
        const savedHost = createSavedHealthChecksHost({
            serverId: detail.environment.serverId,
            homeServerIdentityId: detail.environment.serverId,
            resolveAdoptedDefinitionSet: () => null,
            readObserver: () => ({ machineId: 'controller-machine', installationId: 'install-1' }),
        });
        const makeSeed = (approvalContext: ActionExecutorContext) => ({
            plugin: { id: 'happier.machine.services' },
            occurrenceId: 'occ-1',
            isOccurrenceCurrent: () => true,
            signal: new AbortController().signal,
            resolveCurrentPluginMaterializationRef: () => ({
                pluginId: 'happier.machine.services',
                machineId: 'controller-machine',
                materializationId: 'mat-1',
            }),
            approvalContext,
        }) as unknown as Parameters<typeof savedHost.bind>[0];
        const savedServices = {
            actions: { execute: executeAction },
        } as unknown as Parameters<typeof savedHost.bind>[1];

        const plan = prepareNativeDomainHealthEnrollment({
            environment: detail,
            domain: nativeDomain,
            machineId: 'controller-machine',
            readAlerts: async () => ({ channels: [], phases: ['open', 'recovered'] }),
            resolveWatcher,
        }, baseContext);
        expect(plan).not.toBeNull();
        expect(plan!.children.map(child => child.role)).toEqual([
            'domain-health.source',
            'domain-health.setup',
            'domain-health.definition',
            'domain-health.save',
            'domain-health.save',
        ]);

        const addedTriggers: unknown[] = [];
        let savedSource: unknown = null;
        const parentInput = {
            serverId: detail.environment.serverId,
            environmentId: detail.environment.id,
            expectedRevision: detail.environment.revision,
            domainId: nativeDomain.domainId,
            targetLinkId: nativeDomain.targetLinkId,
            expectedTargetLinkRevision: 1,
            requestKey: 'req-1',
            content: nativeDomain.content,
        };
        const hostReviewedChild = createHostReviewedChildPortV1({
            actionId: 'deployments.domains.add',
            input: parentInput,
            context: baseContext,
            plan: plan!,
            reviewAdmitted: true,
            execute: async (childInput, childContext, childActionId) => {
                if (childActionId === 'workflow.trigger.list') {
                    return {
                        ok: true,
                        result: savedSource ? {
                            sets: [],
                            healthSources: [{
                                sourceInstanceId,
                                automationId: 'auto-1',
                                triggerId: 'trig-1',
                                enabled: true,
                                observer: { machineId: watcherMachineId, machineInstallationId: 'install-1',
                                    pluginId: 'happier.machine.services', materializationId: 'mat-1' },
                                revision: 'auto-1:trig-1:1',
                                templateVersion: 1,
                                source: savedSource,
                            }],
                        } : { sets: [], healthSources: [] },
                    };
                }
                if (childActionId === 'action.invoke') {
                    const invoke = childInput as { action: typeof HEALTH_CHECK_SETUP_ACTION_REF_V1; input: { subject: unknown; checks: unknown[]; alerts: unknown } };
                    expect(invoke.action).toEqual(HEALTH_CHECK_SETUP_ACTION_REF_V1);
                    const service = savedHost.bind(makeSeed(childContext), savedServices);
                    expect(service).not.toBeNull();
                    const configured = await service!.setup({
                        sourceInstanceId,
                        sourceConfig: invoke.input as never,
                    });
                    return {
                        ok: true,
                        result: {
                            v: 1,
                            sourceInstanceId,
                            sourceContractVersion: 1,
                            sourceConfig: configured,
                            displayLabel: 'Environment health',
                        },
                    };
                }
                if (childActionId === WORKFLOW_TRIGGER_ADD_ACTION_ID) {
                    const addInput = childInput as { trigger: { sourceConfig: unknown } };
                    addedTriggers.push(addInput);
                    savedSource = addInput.trigger.sourceConfig;
                    return { ok: true, result: { automationId: 'auto-1', triggerId: 'trig-1' } };
                }
                return { ok: false, errorCode: 'action_unsupported', error: 'unexpected child action' };
            },
        });

        const prepared = await plan!.prepareExecutionContext!({ ...baseContext, hostReviewedChild });
        const savedDomain = {
            v: 1 as const,
            id: nativeDomain.domainId,
            environmentId: detail.environment.id,
            targetLinkId: nativeDomain.targetLinkId,
            state: 'active' as const,
            revision: 1,
            contentArtifactId: 'artifact-1',
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
            createdByAccountId: 'account-1',
            createdAtMs: 1,
            updatedAtMs: 1,
        };

        const first = await prepared.deploymentDomainHealthEnrollment!(savedDomain, prepared);
        if (refusalCode) {
            expect(first).toMatchObject({ status: 'unavailable', errorCode: refusalCode });
            expect(addedTriggers).toEqual([]);
            return;
        }
        expect(first).toEqual({ status: 'enrolled' });
        expect(addedTriggers[0]).toMatchObject({
            trigger: { observationTransport: { watcherMaterializationRef: { machineId: watcherMachineId } } },
        });
        expect(addedTriggers).toHaveLength(1);
        expect(executeAction).not.toHaveBeenCalled();

        // Idempotent replay sees the already-enrolled check and does not add a second trigger.
        const second = await prepared.deploymentDomainHealthEnrollment!(savedDomain, prepared);
        expect(second).toEqual({ status: 'enrolled' });
        expect(addedTriggers).toHaveLength(1);

        // Verify savedHealthChecks refuses mismatched deploymentDomainHealthSetup admission.
        const mismatchedService = savedHost.bind(makeSeed({
            ...baseContext,
            invocationServices: {
                deploymentDomainHealthSetup: {
                    environmentId: detail.environment.id,
                    domainId: 'different-domain',
                    targetLinkId: nativeDomain.targetLinkId,
                },
            },
        }), savedServices);
        await expect(mismatchedService!.setup({
            sourceInstanceId,
            heartbeatContributionId: 'heartbeat',
            sourceConfig: {
                v: 1,
                subject: { kind: 'environment', environmentId: detail.environment.id },
                alerts: { channels: [], phases: ['open', 'recovered'] },
                checks: [{
                    checkId: nativeDomain.domainId,
                    kind: { pluginId: 'happier.machine.services', localId: 'http' },
                    binding: { kind: 'environmentHealth', domainId: nativeDomain.domainId, targetLinkId: nativeDomain.targetLinkId },
                    config: {},
                    periodMs: 60_000,
                    consecutiveFailuresBeforeAlerting: 1,
                }],
            },
        })).rejects.toMatchObject({ code: 'health_check_subject_mismatch' });
    });

    it('returns choose_controller when the controller runs on the edge machine', async () => {
        const detail = nativeEdgeDetail({ controllerMachineId: 'edge-machine', edgeMachineId: 'edge-machine' });
        const plan = prepareNativeDomainHealthEnrollment({
            environment: detail,
            domain: nativeDomain,
            machineId: 'edge-machine',
            readAlerts: async () => ({ channels: [], phases: ['open', 'recovered'] }),
            resolveWatcher: async () => null,
        }, baseContext);
        expect(plan).not.toBeNull();
        expect(plan!.children).toEqual([]);
        const prepared = await plan!.prepareExecutionContext!(baseContext);
        const result = await prepared.deploymentDomainHealthEnrollment!({
            v: 1,
            id: nativeDomain.domainId,
            environmentId: detail.environment.id,
            targetLinkId: nativeDomain.targetLinkId,
            state: 'active',
            revision: 1,
            contentArtifactId: 'artifact-1',
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
            createdByAccountId: 'account-1',
            createdAtMs: 1,
            updatedAtMs: 1,
        }, prepared);
        expect(result).toEqual({ status: 'choose_controller' });
    });

    it('wires prepareHealthEnrollment through prepareOwnServerDomainReviewedChildren for native edge Domain Add', async () => {
        const detail = nativeEdgeDetail();
        const plan = await prepareOwnServerDomainReviewedChildren({
            actionId: 'deployments.domains.add',
            input: {
                serverId: detail.environment.serverId,
                environmentId: detail.environment.id,
                expectedRevision: detail.environment.revision,
                domainId: nativeDomain.domainId,
                targetLinkId: nativeDomain.targetLinkId,
                expectedTargetLinkRevision: 1,
                requestKey: 'req-reviewed-children',
                content: nativeDomain.content,
            },
            context: baseContext,
        }, {
            storage: async () => ({
                ok: true,
                environment: detail.environment,
                targetLinks: detail.targetLinks.map(item => item.targetLink),
            }),
            open: async () => null,
            dispatch: async () => ({ ok: true }),
            readEnvironment: async () => detail,
            readReceipt: async () => {
                throw new Error('unexpected readReceipt');
            },
            readInstallation: async () => 'install-1',
            prepareHealthEnrollment(domain, environment, context) {
                return prepareNativeDomainHealthEnrollment({
                    domain,
                    environment,
                    machineId: 'controller-machine',
                    readAlerts: async () => ({ channels: [], phases: ['open', 'recovered'] }),
                    resolveWatcher: async () => ({
                        pluginId: 'happier.machine.services',
                        machineId: 'controller-machine',
                        materializationId: 'mat-1',
                    }),
                }, context);
            },
        });
        expect(plan, JSON.stringify(plan)).not.toBeNull();
        expect('children' in plan!, JSON.stringify(plan)).toBe(true);
        if (!plan || !('children' in plan)) throw new Error('Expected reviewed children plan');
        expect(plan.children.map(child => child.role)).toEqual([
            'domain-health.source',
            'domain-health.setup',
            'domain-health.definition',
            'domain-health.save',
            'domain-health.save',
        ]);
        expect(plan.prepareExecutionContext).toBeTypeOf('function');
        const prepared = await plan.prepareExecutionContext!(baseContext);
        expect(prepared.deploymentDomainHealthEnrollment).toBeTypeOf('function');
    });
});
