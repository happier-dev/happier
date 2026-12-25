import type { ActionExecutorContext, ActionOperationDomainRefV1 } from '@happier-dev/protocol';
import type { ProjectManagedServiceHandle } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import type { MachineDeploymentDomainReferenceV1 } from '@happier-dev/protocol/machines/machineDeploymentDomainReferenceV1';

/** The admitted native owner publishes intent; observations retain their own truth. */
export function createOwnServerExpectedDownPublisher(input: Readonly<{
    serverId: string; environmentId: string; targetLinkId: string; deploymentId: string;
    machineId: string; installationId: string; environmentInstanceId: string;
    operation: 'deploy' | 'backup'; context: ActionExecutorContext;
    readDomains(services: readonly string[]): Promise<readonly MachineDeploymentDomainReferenceV1[] | null>;
}>): (services: readonly string[]) => Promise<void> {
    return async services => {
        const owner = input.context.operationOwnerUpdate;
        if (!owner) return;
        const domainRef = { kind: 'deployment' as const, serverId: input.serverId,
            environmentId: input.environmentId, deploymentId: input.deploymentId };
        if (!services.length) { owner.update({ domainRef }); return; }
        // Unreadable Domain custody supplies no Domain explanation. It does not
        // block native work or turn an unrelated Domain into expected downtime.
        const domains = await input.readDomains(services).catch(() => null) ?? [];
        owner.update({ domainRef: { ...domainRef, expectedDown: {
            operation: input.operation, targetLinkId: input.targetLinkId,
            machineId: input.machineId, installationId: input.installationId,
            serviceIds: services.map(service => `${input.environmentInstanceId}/${service}`), domains,
        } } satisfies ActionOperationDomainRefV1 });
    };
}

type StoppableService = Readonly<{ kind: string; machineId?: string; homeServerIdentityId?: string | null; environmentId?: string;
    composeService?: string }> & Pick<ProjectManagedServiceHandle, 'expectNativeStop' | 'inspectCurrentOccurrence'>;

/** Marks the services an admitted deploy, backup or restore stops on their own observers, so its short pause is no outage and
 * raises no alert. A mark ends after a fresh reading: a service that didn't come back is an outage again. */
export function createOwnServerExpectedStops(input: Readonly<{
    homeServerIdentityId: string; machineId: string; environmentId: string;
    owner: Readonly<{ listProjectServices(): readonly StoppableService[] }>;
}>): (services: readonly string[]) => Promise<void> {
    const marked = new Map<string, () => Promise<void>>();
    return async services => {
        for (const service of services) {
            if (marked.has(service)) continue;
            const ends = input.owner.listProjectServices().flatMap(handle => {
                if (handle.kind !== 'environment' || handle.machineId !== input.machineId || handle.composeService !== service
                    || handle.homeServerIdentityId !== input.homeServerIdentityId || handle.environmentId !== input.environmentId) return [];
                const end = handle.expectNativeStop?.();
                return end ? [async () => { await handle.inspectCurrentOccurrence({ refresh: true }).catch(() => undefined); end(); }] : [];
            });
            marked.set(service, async () => { await Promise.all(ends.map(end => end())); });
        }
        for (const [service, end] of marked) {
            if (services.includes(service)) continue;
            marked.delete(service);
            await end();
        }
    };
}
