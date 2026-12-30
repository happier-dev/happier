import { deploymentPagePublisherFileUrl } from '@happier-dev/protocol/deployments/deploymentPageFileAddressesV1';
import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { DeploymentTelemetryServiceV1 } from '@happier-dev/plugin-sdk';
import { DeploymentTelemetryAssignmentsV1Schema } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { readNormalizedConnectionErrorCode } from '@/api/client/classifyServerEndpointError';
import axios from '@/api/client/credentialAxios';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { createDefaultPluginInstallationPublisherHeader, type CreatePluginInstallationPublisherHeader } from '@/plugins/installations/publisherProof';
import { createCollectorDomainBridges, type CollectorDomainNative, type InstalledCollectorCaddy } from './collectorDomainBridge';
import { openCollectorAssignmentOrigins, type ReadCollectorDomainArtifacts } from './openCollectorAssignmentOrigins';

export const DEPLOYED_TELEMETRY_PORT_ENV = 'HAPPIER_DEPLOYED_TELEMETRY_PORT';

/** The declared TCP listener belongs only to the deployed collector App. */
export function readDeployedTelemetryPort(environment: Readonly<Record<string, string | undefined>>): number | undefined {
    const declared = environment[DEPLOYED_TELEMETRY_PORT_ENV];
    if (declared === undefined) return undefined;
    const port = Number(declared);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`${DEPLOYED_TELEMETRY_PORT_ENV} must declare a TCP port between 1 and 65535`);
    }
    return port;
}

export interface DeploymentTelemetryHostOptions {
    serverBaseUrl: string;
    token: string;
    machineId: string;
    /** Existing Account change feed; null means reconnect reconciliation. */
    subscribeMachineChanges(listener: (machineId: string | null) => void): () => void;
    databaseBindings?: DeploymentTelemetryServiceV1['databaseBindings'];
    readDomainArtifacts?: ReadCollectorDomainArtifacts;
    onRefreshError(error: unknown): void;
    createPublisherHeader?: CreatePluginInstallationPublisherHeader;
    environment?: NodeJS.ProcessEnv;
    readInstalledCollectorCaddy?: (signal: AbortSignal) => Promise<InstalledCollectorCaddy | null>;
    restoreLocalDeploymentRelays?(): Promise<void>;
}

/** One runtime endpoint publication, owned by the existing background invocation. */
export function createDeploymentTelemetryHost(options: DeploymentTelemetryHostOptions): Readonly<{
    bind(signal: AbortSignal): DeploymentTelemetryServiceV1;
    readEndpoint(): string | null;
    resolveEndpoint(signal: AbortSignal): Promise<string | null>;
    acquireDomainEndpoint(input: CollectorDomainNative & Readonly<{ networkId: string }>): ReturnType<ReturnType<typeof createCollectorDomainBridges>['acquire']>;
    restoreDomainEndpoints(): Promise<void>;
    closeDomainEndpoints(): Promise<void>;
}> {
    let readEndpoint: (() => string | null) | null = null;
    let startupFailure: Parameters<NonNullable<DeploymentTelemetryServiceV1['reportReceiverStartupFailure']>>[0] = null;
    let collector: { signal: AbortSignal; refresh(): Promise<void>; launchRead?: Promise<void> } | undefined;
    const domains = createCollectorDomainBridges({ machineId: options.machineId, readEndpoint: () => readEndpoint?.() ?? null,
        readInstalledCaddy: options.readInstalledCollectorCaddy });
    const path = `/v1/deployments/machines/${encodeURIComponent(options.machineId)}/telemetry-assignments`;
    return {
        readEndpoint: () => readEndpoint?.() ?? null,
        async resolveEndpoint(signal) {
            signal.throwIfAborted();
            const endpoint = readEndpoint?.();
            const active = collector;
            if (endpoint) return endpoint;
            if (active) {
                // Launch can arrive before the Machine change for the saved assignment.
                // Reconcile on the active runner's queue and use its published endpoint.
                const refresh = active.launchRead ??= active.refresh().finally(() => { delete active.launchRead; });
                try {
                    await raceWithAbort(refresh, AbortSignal.any([signal, active.signal]));
                } catch (error) {
                    signal.throwIfAborted();
                    if (!active.signal.aborted) throw error;
                }
            }
            if (startupFailure) throw new PluginError({ code: startupFailure });
            return readEndpoint?.() ?? null;
        },
        acquireDomainEndpoint: domains.acquire,
        restoreDomainEndpoints: domains.restore,
        closeDomainEndpoints: domains.close,
        bind(signal) {
            function retain(dispose: () => void): () => void {
                if (signal.aborted) { dispose(); return () => {}; }
                let active = true;
                const release = () => {
                    if (!active) return;
                    active = false;
                    signal.removeEventListener('abort', release);
                    dispose();
                };
                signal.addEventListener('abort', release, { once: true });
                return release;
            }
            return {
                get deployedAppPort() {
                    return readDeployedTelemetryPort(options.environment ?? process.env);
                },
                async readAssignments(request = {}) {
                    const assignmentSignal = request.signal ? AbortSignal.any([signal, request.signal]) : signal;
                    const body = {};
                    const read = async () => {
                        assignmentSignal.throwIfAborted();
                        const publisherHeader = await (options.createPublisherHeader ?? createDefaultPluginInstallationPublisherHeader)({ method: 'POST', path, body });
                        if (!publisherHeader) throw new Error('telemetry_assignment_publisher_proof_unavailable');
                        const response = await axios.post(`${options.serverBaseUrl}${path}`, body, {
                            headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
                                Authorization: `Bearer ${options.token}`,
                                [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: publisherHeader },
                            signal: assignmentSignal,
                        });
                        return DeploymentTelemetryAssignmentsV1Schema.parse(response.data).assignments;
                    };
                    let assignments;
                    try {
                        assignments = await read();
                    } catch (error) {
                        if (readNormalizedConnectionErrorCode(error) !== 'ECONNRESET') throw error;
                        // The assignment snapshot is read-only. A lost response may have spent its proof.
                        assignments = await read();
                    }
                    return openCollectorAssignmentOrigins(assignments, assignmentSignal, options.readDomainArtifacts);
                },
                readPublicPageFile({ environmentId, filename }, requestSignal) {
                    const address = deploymentPagePublisherFileUrl({ homeUrl: options.serverBaseUrl, environmentId }, filename);
                    return fetch(address, { redirect: 'error', signal: AbortSignal.any([signal, requestSignal]) });
                },
                subscribeAssignmentsChanged(refresh) {
                    signal.throwIfAborted();
                    const active = { signal, refresh };
                    const unsubscribe = options.subscribeMachineChanges(machineId => {
                        if (machineId === null || machineId === options.machineId) {
                            void refresh().catch(options.onRefreshError);
                        }
                    });
                    collector = active;
                    return retain(() => {
                        if (collector === active) collector = undefined;
                        unsubscribe();
                    });
                },
                ...(options.databaseBindings && { databaseBindings: {
                    read: (environmentId, requestSignal) => options.databaseBindings!.read(environmentId, AbortSignal.any([signal, requestSignal])),
                    subscribeChanged: listener => retain(options.databaseBindings!.subscribeChanged(listener)),
                } }),
                reportReceiverStartupFailure(code) {
                    if (!signal.aborted) startupFailure = code;
                },
                exposeEndpoint(read) {
                    signal.throwIfAborted();
                    const receiver = new AbortController();
                    readEndpoint = read;
                    domains.publish(AbortSignal.any([signal, receiver.signal]));
                    const reportRestoreFailure = (error: unknown) => {
                        if (!receiver.signal.aborted && !signal.aborted) options.onRefreshError(error);
                    };
                    // The deployed App's TCP listener is reached through its platform route.
                    // Only the loopback Machine receiver has local container routes to restore.
                    if (readDeployedTelemetryPort(options.environment ?? process.env) === undefined) {
                        void domains.restore().catch(reportRestoreFailure);
                        void options.restoreLocalDeploymentRelays?.().catch(reportRestoreFailure);
                    }
                    return retain(() => {
                        receiver.abort();
                        if (readEndpoint === read) readEndpoint = null;
                        void domains.close().catch(options.onRefreshError);
                    });
                },
            };
        },
    };
}
