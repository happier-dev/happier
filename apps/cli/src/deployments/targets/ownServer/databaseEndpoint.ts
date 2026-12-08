import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { withActionFailureCauseDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import type { ProjectNativeDockerPort, ProjectNativeRuntimeFacts } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { readOwnServerLoopbackPublishedPort } from './dockerEndpoint';

/** The selected Docker transport owns locality; observed native facts own ports. */
export async function readOwnServerDatabaseEndpointForHost(input: Readonly<{
    docker: ProjectNativeDockerPort; ports: NonNullable<ProjectNativeRuntimeFacts['configuration']>['ports'];
    containerPort: number; signal: AbortSignal;
}>): Promise<Readonly<{ host: string; port: number }>> {
    const endpoint = await readOwnServerLoopbackPublishedPort(input);
    if (endpoint.kind === 'ready') return { host: endpoint.host, port: endpoint.port };
    const failure = new PluginError({ code: 'database_transport_unavailable' });
    if ('parseError' in endpoint) throw withActionFailureCauseDiagnostic(failure, endpoint.parseError, 'deployment.database.endpoint_parse');
    throw failure;
}
