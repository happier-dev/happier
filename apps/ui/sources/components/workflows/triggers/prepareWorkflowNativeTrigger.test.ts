import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEPLOYMENT_RECEIPT_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { EMPTY_WORKFLOW_TRIGGER_DRAFT } from './workflowTriggerDraft';

const loadDaemonMergedProjectionInputsMock = vi.hoisted(() => vi.fn());
const configurePluginEventAutomationSetupMock = vi.hoisted(() => vi.fn());
const resolveFreshMachineAdministrationExecutionTargetMock = vi.hoisted(() => vi.fn());

vi.mock('@/agents/backendCatalog/loadDaemonMergedProjectionInputs', () => ({
    loadDaemonMergedProjectionInputs: (...args: unknown[]) => loadDaemonMergedProjectionInputsMock(...args),
}));

vi.mock('@/components/automations/editor/pluginEventAutomationSetup', () => ({
    configurePluginEventAutomationSetup: (...args: unknown[]) => configurePluginEventAutomationSetupMock(...args),
}));

vi.mock('@/sync/domains/machines/administration/executionTarget', () => ({
    resolveFreshMachineAdministrationExecutionTarget: (...args: unknown[]) => resolveFreshMachineAdministrationExecutionTargetMock(...args),
}));

import { enrollWorkflowNativeTriggers } from './prepareWorkflowNativeTrigger';

function createDeferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function createLifetime(): ServerAccountScopeLifetime {
    return {
        scope: { serverId: 'server-1', accountId: 'account-1' },
        isCurrent: () => true,
        onRetire: () => ({ dispose: () => {} }),
    } as unknown as ServerAccountScopeLifetime;
}

function createEligibleProjection(machineId: string, source: Readonly<{ strangersCanWrite?: true }> = {}) {
    return {
        automationEligibleEvents: [
            {
                event: {
                    identity: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed,
                    automation: { subjectKind: 'environment', source: { supportedObservationTransports: ['checkpointedPull'], ...source } },
                    payloadSchema: { type: 'object', properties: {} },
                },
                observationBinding: {
                    executionOrigin: {
                        serverIdentityId: 'server-1',
                        sourceRef: {
                            pluginId: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed.pluginId,
                            machineId,
                        },
                    },
                },
                setupSurface: null,
            },
        ],
    };
}

function createDeploymentPendingRow(clientId: string, environmentId: string) {
    return {
        clientId,
        enabled: true,
        eventSeed: {
            eventRef: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed,
            monitoringMachineId: `machine-${environmentId}`,
        },
        deploymentEvent: {
            environment: {
                serverId: 'server-1',
                environmentId,
            },
            filter: null,
        },
    } as never;
}

describe('enrollWorkflowNativeTriggers', () => {
    beforeEach(() => {
        loadDaemonMergedProjectionInputsMock.mockReset();
        configurePluginEventAutomationSetupMock.mockReset();
        resolveFreshMachineAdministrationExecutionTargetMock.mockReset();
        resolveFreshMachineAdministrationExecutionTargetMock.mockReturnValue({ machineId: 'machine-1' });
    });

    it('enrolls multiple pending triggers concurrently while preserving draft row order', async () => {
        const firstLoad = createDeferred<ReturnType<typeof createEligibleProjection>>();
        const secondLoad = createDeferred<ReturnType<typeof createEligibleProjection>>();
        const startedMachines: string[] = [];

        loadDaemonMergedProjectionInputsMock.mockImplementation((input: { machineId: string }) => {
            startedMachines.push(input.machineId);
            if (input.machineId === 'machine-env-1') return firstLoad.promise;
            if (input.machineId === 'machine-env-2') return secondLoad.promise;
            throw new Error(`unexpected machineId: ${input.machineId}`);
        });

        configurePluginEventAutomationSetupMock.mockImplementation(async (input: { initialSetupSeed: { monitoringMachineId: string } }) => ({
            kind: 'configured',
            trigger: {
                kind: 'event',
                eventRef: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed,
                monitoringMachineId: input.initialSetupSeed.monitoringMachineId,
                observationTransport: 'checkpointedPull',
                enabled: true,
            },
        }));

        const promise = enrollWorkflowNativeTriggers(
            EMPTY_WORKFLOW_TRIGGER_DRAFT,
            [
                createDeploymentPendingRow('client-1', 'env-1'),
                createDeploymentPendingRow('client-2', 'env-2'),
            ],
            'machine-fallback',
            createLifetime(),
        );

        await vi.waitFor(() => {
            expect(startedMachines).toEqual(['machine-env-1', 'machine-env-2']);
        }, { timeout: 250 });

        // Resolve second before first to verify draft adds still preserve input row order.
        secondLoad.resolve(createEligibleProjection('machine-env-2'));
        firstLoad.resolve(createEligibleProjection('machine-env-1'));

        const result = await promise;
        expect(result).not.toBeNull();
        expect(result?.adds.map(add => add.clientId)).toEqual(['client-1', 'client-2']);
    });

    it('returns null when any pending trigger cannot be configured and propagates errors', async () => {
        loadDaemonMergedProjectionInputsMock.mockImplementation(async (input: { machineId: string }) => createEligibleProjection(input.machineId));
        configurePluginEventAutomationSetupMock
            .mockResolvedValueOnce({ kind: 'cancelled' })
            .mockResolvedValueOnce({
                kind: 'configured',
                trigger: { kind: 'event', enabled: true },
            });

        const result = await enrollWorkflowNativeTriggers(
            EMPTY_WORKFLOW_TRIGGER_DRAFT,
            [
                createDeploymentPendingRow('client-1', 'env-1'),
                createDeploymentPendingRow('client-2', 'env-2'),
            ],
            'machine-fallback',
            createLifetime(),
        );
        expect(result).toBeNull();

        loadDaemonMergedProjectionInputsMock.mockRejectedValueOnce(new Error('projection_unavailable'));
        await expect(enrollWorkflowNativeTriggers(
            EMPTY_WORKFLOW_TRIGGER_DRAFT,
            [
                createDeploymentPendingRow('client-1', 'env-1'),
                createDeploymentPendingRow('client-2', 'env-2'),
            ],
            'machine-fallback',
            createLifetime(),
        )).rejects.toThrow('projection_unavailable');
    });

    it('leaves a trigger strangers can write to for the person to finish', async () => {
        loadDaemonMergedProjectionInputsMock.mockImplementation(async (input: { machineId: string }) =>
            createEligibleProjection(input.machineId, { strangersCanWrite: true }));
        configurePluginEventAutomationSetupMock.mockResolvedValue({ kind: 'configured', trigger: { kind: 'event', enabled: true } });

        const result = await enrollWorkflowNativeTriggers(
            EMPTY_WORKFLOW_TRIGGER_DRAFT,
            [createDeploymentPendingRow('client-1', 'env-1')],
            'machine-fallback',
            createLifetime(),
        );

        expect(result).toBeNull();
        expect(configurePluginEventAutomationSetupMock).not.toHaveBeenCalled();
    });
});
