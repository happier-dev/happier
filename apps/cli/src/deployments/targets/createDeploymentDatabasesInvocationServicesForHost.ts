import type { CreatePluginInvocationServices } from '@/plugins/runtime/invocation/services/types';
import type { DeploymentDatabasesServiceV1 } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { readContributedActionInvocationSurface } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { settleDeploymentCleanup } from '@/deployments/settleDeploymentCleanup';
import type { DeploymentDatabasesHostInput, WithManagedDataEndpointForHost } from './createDeploymentDatabasesServiceForHost';

function deferDeploymentDatabasesService(input: DeploymentDatabasesHostInput): DeploymentDatabasesServiceV1 {
    let service: Required<DeploymentDatabasesServiceV1> | undefined;
    const load = async () => {
        const { createDeploymentDatabasesServiceForHost } = await import('./createDeploymentDatabasesServiceForHost');
        return service ??= createDeploymentDatabasesServiceForHost(input);
    };
    return Object.freeze<Required<DeploymentDatabasesServiceV1>>({
        captureConnectionEndpoint: async target => (await load()).captureConnectionEndpoint(target),
        attachReadAccess: async request => (await load()).attachReadAccess(request),
        createReadAccess: async request => (await load()).createReadAccess(request),
        admitTelemetryRead: async (request, requiredCapability) => (await load()).admitTelemetryRead(request, requiredCapability),
        admitTelemetryClear: async request => (await load()).admitTelemetryClear(request),
        publishDeploymentComparison: async request => (await load()).publishDeploymentComparison(request),
        listTargets: async request => (await load()).listTargets(request),
        resolve: async (request, access) => (await load()).resolve(request, access),
        admit: async (request, access) => (await load()).admit(request, access),
    });
}

/** Action and Resource invocations share the same captured deployment attachment. */
export function createDeploymentDatabasesInvocationServicesForHost(
    input: Omit<DeploymentDatabasesHostInput, 'seed'>,
): CreatePluginInvocationServices & Readonly<{ withManagedDataEndpoint: WithManagedDataEndpointForHost }> {
    const createServices: CreatePluginInvocationServices = (seed, ...args) => input.createServices({ ...seed,
        ...(seed.approvalContext ? { deploymentDatabases: deferDeploymentDatabasesService({ ...input, seed }) } : {}),
    }, ...args);
    const withManagedDataEndpoint: WithManagedDataEndpointForHost = async (request, use) => {
        const { createDeploymentDatabasesServiceForHost } = await import('./createDeploymentDatabasesServiceForHost');
        const { context, signal } = request;
        const correlationId = context.operationAcceptance?.operationId ?? context.actionRequestId;
        if (!correlationId) throw new PluginError({ code: 'operation_unavailable' });
        const retained: Array<Readonly<{ dispose(): Promise<void> }>> = [];
        try {
            return await createDeploymentDatabasesServiceForHost({ ...input, seed: { approvalContext: context, signal,
                correlationId, surface: readContributedActionInvocationSurface(context.surface) ?? 'cli',
                isOccurrenceCurrent: () => !signal.aborted, retainCleanup: cleanup => retained.push(cleanup),
            } }).withManagedDataEndpoint(request, use);
        } finally {
            for (const cleanup of retained.reverse()) {
                await settleDeploymentCleanup('managed_database_endpoint_custody', () => cleanup.dispose(), 'deployment.backup.cleanup');
            }
        }
    };
    return Object.assign(createServices, { withManagedDataEndpoint });
}
