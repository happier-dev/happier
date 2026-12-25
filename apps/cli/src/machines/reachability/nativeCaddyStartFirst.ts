import type { NativeComposeRouteSwitchResult, NativeComposeRoutingGeneration, NativeComposeStartFirstRoutes } from '@/daemon/local/services/launch/nativeComposeStartFirst';
import type { createNativeCaddyRoutes, NativeCaddyStartFirstLeg } from './nativeCaddyRoutes';
export type { NativeCaddyStartFirstLeg } from './nativeCaddyRoutes';

/** L5 supplies affected native placements/bindings; P30 retains generation and stop ownership. */
export function createNativeCaddyStartFirstRoutes(input: Readonly<{
    routes: ReturnType<typeof createNativeCaddyRoutes>;
    legs: readonly NativeCaddyStartFirstLeg[];
}>): NativeComposeStartFirstRoutes {
    const replicasFor = (leg: NativeCaddyStartFirstLeg, generation: NativeComposeRoutingGeneration): readonly [string, ...string[]] | undefined => {
        const replicas = generation.services.find(service => service.service === leg.route.domain.target.service)?.replicas;
        const [first, ...rest] = replicas?.map(replica => replica.name) ?? [];
        if (first === undefined) return;
        return [first, ...rest];
    };
    return { async switch({ candidate, incumbent, signal }) {
        const moved: Parameters<typeof input.routes.switchReplicas>[0][] = [];
        // The earlier addresses go back, also after a cancellation, but only while the incumbent runs.
        // Without one its containers were replaced: the new version is all they can point at.
        const refused = async (result: Exclude<NativeComposeRouteSwitchResult, { kind: 'switched' }>): Promise<NativeComposeRouteSwitchResult> => {
            if (result.kind === 'unknown' || !incumbent) return result;
            for (const { placement, route, expectedReplicaNames, candidateReplicaNames } of moved) {
                const back = await input.routes.switchReplicas({ placement, route,
                    expectedReplicaNames: candidateReplicaNames, candidateReplicaNames: expectedReplicaNames });
                if (back.kind !== 'active') return { ...result, kind: 'unknown' };
            }
            return result;
        };
        for (const leg of input.legs) {
            const previous = incumbent ? replicasFor(leg, incumbent) : leg.observedReplicaNames;
            const route = replicasFor(leg, candidate);
            if (!previous || !route) return refused({ kind: 'unavailable', reason: 'native_route_unavailable' });
            const request = { placement: leg.placement, route: leg.route, expectedReplicaNames: previous, candidateReplicaNames: route };
            const result = await input.routes.switchReplicas({ ...request, ...(signal ? { signal } : {}) });
            if (result.kind === 'active') { moved.push(request); continue; }
            return refused(result.kind === 'absent' ? { kind: 'unavailable', reason: 'native_route_unavailable' } : result);
        }
        return { kind: 'switched' };
    } };
}
