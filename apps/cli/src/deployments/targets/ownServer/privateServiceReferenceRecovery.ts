import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentReferenceAddressV1 } from '@happier-dev/protocol/deployments/deploymentReadsV1';
import type { NativeDockerEngineFacts } from '@happier-dev/cli-common/machineSetup';
import type { ProjectNativeDockerPort } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { acquirePrivateServiceContainerBridge, readPrivateServiceContainerRelayHost } from './privateServiceContainerBridge';
import { acquirePrivateServiceReferenceForwardForHost, resolvePrivateServiceExportAdmissionForHost,
    type PrivateServiceExportAdmissionForHost, type PrivateServiceReferenceHostInput, type PrivateServiceReferenceResolutionMemo } from './privateServiceReference';
import { privateServiceForwardAcquisitionError } from '../../deploymentFailure';
import { projectDeploymentFailure } from '../../deploymentFailure';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

type ForwardAdmission = Extract<PrivateServiceExportAdmissionForHost, { kind: 'iroh' | 'local' }>;

/** Reconstruct the listeners already embedded in surviving consumer environments.
 * The observation owner's existing release closes these resources. */
export async function restorePrivateServiceReferencesForHost(input: Omit<PrivateServiceReferenceHostInput,
    'source' | 'environment' | 'actionId' | 'readEnvironment'> & Readonly<{
    environmentId: string;
    referenceAddresses: readonly DeploymentReferenceAddressV1[];
    readEnvironment: NonNullable<PrivateServiceReferenceHostInput['readEnvironment']>;
    docker?: ProjectNativeDockerPort;
    engine?: NativeDockerEngineFacts;
    onFailure?(failure: ActionExecuteFailure | null): void;
}>): Promise<Readonly<{ close(): Promise<void>;
    /** Whether this exact source is carried again, for the check of the running release's addresses. */
    hasApplied(admission: ForwardAdmission): boolean }>> {
    const resources: Readonly<{ close(): Promise<void> }>[] = [];
    let closing: Promise<void> | undefined;
    const close = () => closing ??= (async () => {
        const failures: unknown[] = [];
        for (const resource of [...resources].reverse()) {
            try { await resource.close(); } catch (error) { failures.push(error); }
        }
        if (failures.length) throw new AggregateError(failures, 'Private reference cleanup failed', { cause: failures[0] });
    })();
    const carried = new Map<string, () => boolean>();
    const admissionKey = ({ machineId, serviceExport }: ForwardAdmission) => JSON.stringify([machineId, serviceExport]);
    const hasApplied = (admission: ForwardAdmission) =>
        !closing && carried.get(admissionKey(admission))?.() === true;
    // Docker retains direct source-network membership itself. In particular,
    // split host/port facts are not listener URLs and need no reconstruction.
    const addresses = input.referenceAddresses.filter(address => address.machineId === input.host.machineId
        && address.installationId === input.installationId && address.phase === 'runtime'
        && address.route?.kind === 'iroh');
    if (!addresses.length) return { close, hasApplied };
    const unavailable = (): never => { throw createActionExecuteFailureError({ ok: false, errorCode: 'reference_unavailable', error: 'Retained private service reference is unavailable; retry or redeploy' }); };
    try {
        const restored = new Map<string, ActionExecuteFailure | undefined>();
        const unique: Array<{ key: string; source: PrivateServiceReferenceHostInput['source'];
            listener: URL | null; networkId?: string }> = [];
        for (const address of addresses) {
            const route = address.route;
            if (route?.kind !== 'iroh') continue;
            const source = address.source;
            const listenerUrl = route.listenerUrl ?? (source.component ? undefined : address.address);
            const listener = listenerUrl === undefined ? null : URL.parse(listenerUrl);
            const networkId = route.containerNetworkId;
            const endpoint = listener ? `${listener.protocol}//${listener.host}` : null;
            const key = JSON.stringify([source.environmentId, source.export, endpoint, networkId]);
            if (restored.has(key)) continue;
            restored.set(key, undefined);
            unique.push({ key, source, listener, networkId });
        }
        const environments = new Map<string, ReturnType<typeof input.readEnvironment>>();
        const readEnvironment: typeof input.readEnvironment = request => {
            const cached = environments.get(request.environmentId);
            if (cached) return cached;
            const pending = input.readEnvironment(request);
            environments.set(request.environmentId, pending);
            return pending;
        };
        const environment = await readEnvironment({ environmentId: input.environmentId, context: input.context });
        const memo: PrivateServiceReferenceResolutionMemo = { machines: new WeakMap(), remoteServiceRows: new WeakMap() };
        const settled = await Promise.allSettled(unique.map(async ({ key, source, listener, networkId }) => {
            const admission = await resolvePrivateServiceExportAdmissionForHost({ ...input, readEnvironment, environment,
                source, retainedRoute: 'iroh', actionId: 'machines.services.list', memo });
            if (admission.kind !== 'iroh' || !input.host.acquireServiceExportForward || !listener) return unavailable();
            const port = Number(listener.port);
            if (!port || listener.protocol !== `${admission.scheme}:`) return unavailable();
            const relayHost = networkId ? readPrivateServiceContainerRelayHost({ host: listener.hostname, port }) : null;
            if (networkId && !relayHost) return unavailable();
            if (!networkId && listener.hostname !== '127.0.0.1') return unavailable();
            const forward = await acquirePrivateServiceReferenceForwardForHost(admission, remote => input.host.acquireServiceExportForward!({ targetMachineId: remote.machineId,
                serviceExport: remote.serviceExport, context: input.context, signal: input.signal,
                onFailure(error) {
                    const failure = privateServiceForwardAcquisitionError(error);
                    restored.set(key, projectDeploymentFailure(failure.code, failure));
                    input.onFailure?.([...restored.values()].find(Boolean) ?? null);
                },
                onRecovered() {
                    restored.set(key, undefined);
                    input.onFailure?.([...restored.values()].find(Boolean) ?? null);
                },
                ...(!networkId ? { preferredListenPort: port } : {}) })).catch(error => { throw privateServiceForwardAcquisitionError(error); });
            resources.push(forward);
            carried.set(admissionKey(admission), () => restored.get(key) === undefined);
            if (networkId && relayHost) {
                if (!input.docker || !input.engine) return unavailable();
                const bridge = await acquirePrivateServiceContainerBridge({ docker: input.docker, engine: input.engine,
                    networkId, forward, route: { restoredHost: relayHost }, signal: input.signal });
                resources.push(bridge);
            }
        }));
        const rejected = settled.find((entry): entry is PromiseRejectedResult => entry.status === 'rejected');
        if (rejected) throw rejected.reason;
        return { close, hasApplied };
    } catch (error) { await close(); throw error; }
}
