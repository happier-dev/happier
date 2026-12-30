import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { HostAuthorizedPluginExecLaunch } from '@/plugins/runtime/invocation/services/exec';
import type { createNativeComposeGenerationProof } from './nativeComposeGeneration';
import type { NativeComposeActivatedProject, NativeComposeActivatedServiceFacts, NativeComposeProjectRender } from './nativeComposeLifecycle';

type Generation = Awaited<ReturnType<ReturnType<typeof createNativeComposeGenerationProof>['inspect']>>;
const unavailable = (): never => { throw new PluginError({ code: 'native_failed', message: 'Native Compose generation is unavailable',
    details: { reason: 'deployment_generation_unavailable' } }); };

/** The same native snapshot/launch custody constructs warm and cold handles.
 * This reference lifetime owns observers/files, never a stored activation fact. */
export function createNativeComposeActivatedProject(input: Readonly<{
    current: NativeComposeProjectRender; composeArgs: readonly string[];
    generation: Generation; launch: HostAuthorizedPluginExecLaunch; prefix: readonly string[];
    copiesUnavailable(service: string): NativeComposeActivatedServiceFacts['configuration']['copiesUnavailable'];
    durableData?: 'present' | 'absent';
    removalInventory(generation: Generation): ReturnType<NativeComposeActivatedProject['removalInventory']>;
    release(): Promise<void>;
    retire(request: Parameters<NativeComposeActivatedProject['retire']>[0], generation: Generation): Promise<void>;
    releaseObsoleteNetworks: NativeComposeActivatedProject['releaseObsoleteNetworks'];
}>): NativeComposeActivatedProject & Readonly<{ updateObservation(proof: Generation): void }> {
    const { current, launch, prefix } = input;
    let generation = input.generation;
    const configurations = new Map(current.review.services.map(service => [service.name, service]));
    let references = 1;
    let initialReleased = false;
    let released = false;
    const release = async () => {
        references -= 1;
        if (references || released) return;
        released = true;
        await input.release();
    };
    return {
        composeArgs: input.composeArgs, services: current.services,
        get health() { return generation.health; },
        updateObservation(proof) { generation = proof; },
        ...(generation.notStarted.length ? { notStarted: generation.notStarted } : {}),
        ...(input.durableData ? { durableData: input.durableData } : {}),
        removalInventory: () => input.removalInventory(generation),
        routingGeneration() {
            return { environmentInstanceId: current.environmentInstanceId, engineId: current.engineId,
                projectName: current.projectName, admissionProjectName: current.admissionProjectName, services: generation.routingServices() };
        },
        retire: request => input.retire(request, generation),
        releaseObsoleteNetworks: input.releaseObsoleteNetworks,
        nativeIdsForService(service) {
            const ids = generation.serviceNativeIds.get(service);
            if (released || !ids) return unavailable();
            return ids;
        },
        nativeFactsForService(service) {
            const configuration = configurations.get(service);
            const containerImages = generation.serviceContainerImages.get(service);
            if (released || !configuration || !containerImages) return unavailable();
            const copiesUnavailable = input.copiesUnavailable(service);
            return { configuration: copiesUnavailable ? { ...configuration, copiesUnavailable } : configuration, containerImages };
        },
        isCurrent: () => !released,
        authorizeServiceObserver() {
            if (released) return unavailable();
            references += 1;
            let observerReleased = false;
            return { ...launch, args: [...prefix, ...input.composeArgs], env: { ...launch.env, COMPOSE_DISABLE_ENV_FILE: '1' }, async release() {
                if (observerReleased) return;
                observerReleased = true;
                await release();
            } };
        },
        async dispose() { if (!initialReleased) { initialReleased = true; await release(); } },
    };
}
