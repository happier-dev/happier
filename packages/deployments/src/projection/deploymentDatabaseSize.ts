import type { DeploymentEnvironmentContentV1, DeploymentEnvironmentHeaderV1 } from '@happier-dev/deployments/contracts/v1';
import { compareDatabaseStatsSizeV1 } from '@happier-dev/databases/stats-comparisons';
import {
    DatabaseOperationResultV1Schema,
    type DatabaseDescriptorV1,
    type DatabaseStatsOperationInputV1,
    type DatabaseTargetsListResultV1,
} from '@happier-dev/plugin-sdk/database';
import type { DeploymentDatabaseSizeV1 } from '@happier-dev/protocol/deployments/deploymentReadsV1';

/** Page measurements consume the shared operation owner's typed size observation. */
export async function readDeploymentDatabaseSizesV1(input: Readonly<{
    environment: DeploymentEnvironmentHeaderV1; content: DeploymentEnvironmentContentV1;
    entries?: readonly Readonly<{ service: string; engine: string }>[] | undefined;
    readTargets(): Promise<DatabaseTargetsListResultV1>;
    run(input: DatabaseStatsOperationInputV1, placement: DatabaseDescriptorV1['placement']): Promise<unknown>;
    previous?: readonly DeploymentDatabaseSizeV1[] | undefined; now?: () => number;
}>): Promise<readonly DeploymentDatabaseSizeV1[]> {
    const entries = input.entries ?? input.content.template?.data ?? [];
    const supported = (engine: string) => engine === 'postgres' || engine === 'postgresql' || engine === 'mysql';
    let listed: DatabaseTargetsListResultV1 | undefined;
    let targetsError: string | undefined;
    if (entries.some(data => supported(data.engine))) {
        try { listed = await input.readTargets(); } catch (error) {
            targetsError = error instanceof Error && 'code' in error && typeof error.code === 'string'
                ? error.code : 'database_placement_read_failed';
        }
    }
    const previous = new Map(input.previous?.map(row => [row.service, row]));
    return Promise.all(entries.map(async (data): Promise<DeploymentDatabaseSizeV1> => {
        const unavailable = (reason: string): DeploymentDatabaseSizeV1 => ({ service: data.service,
            size: { status: 'unavailable', reason }, growth: { status: 'unavailable', reason } });
        if (!supported(data.engine)) return unavailable('unsupported_engine');
        if (targetsError !== undefined || !listed) return unavailable(targetsError ?? 'database_placement_read_failed');
        const descriptor = listed.targets.find(({ target }) => target.kind === 'deployment_service'
            && target.environment.serverId === input.environment.serverId
            && target.environment.projectSourceId === input.environment.projectSourceId
            && target.environment.environmentId === input.environment.id
            && target.targetLinkId === input.environment.runtimeTargetLinkId && target.serviceId === data.service);
        const target = descriptor?.target;
        if (!descriptor || target?.kind !== 'deployment_service') return unavailable('active_deployment_required');
        let raw: unknown;
        try { raw = await input.run({ operation: 'stats.read', target,
            request: { kind: 'stats.read', group: 'size', selection: {} } }, descriptor.placement); }
        catch (error) {
            return unavailable(error instanceof Error && 'code' in error && typeof error.code === 'string'
                ? error.code : 'database_size_read_failed');
        }
        const parsed = DatabaseOperationResultV1Schema.safeParse(raw);
        if (!parsed.success) return unavailable('invalid_size_result');
        const query = parsed.data;
        if (!query.ok) return unavailable(query.code);
        if (query.operation !== 'stats.read' || query.observation.group !== 'size') return unavailable('invalid_size_result');
        const observation = query.observation;
        if (observation.status === 'unavailable') return unavailable(observation.reason);
        if (!observation.completeness.complete || observation.coverage.status !== 'complete') {
            return unavailable('incomplete_size_result');
        }
        const observedAtMs = input.now ? input.now() : observation.observedAtMs;
        const bytes = Number(observation.data.bytes);
        if (!Number.isSafeInteger(bytes) || bytes < 0 || observation.data.measurement === 'page_allocation') {
            return unavailable('invalid_size_result');
        }
        const prior = previous.get(data.service);
        const previousSize = prior?.deploymentId === target.deploymentId && prior.size.status === 'available' ? prior.size : undefined;
        const comparison = compareDatabaseStatsSizeV1(previousSize && {
            bytes: String(previousSize.bytes), observedAtMs: previousSize.observedAtMs, bindingKey: previousSize.measurement,
        }, { bytes: observation.data.bytes, observedAtMs, bindingKey: observation.data.measurement });
        return { service: data.service, deploymentId: target.deploymentId,
            size: { status: 'available', bytes, measurement: observation.data.measurement, observedAtMs },
            growth: comparison.status === 'available' ? { ...comparison, bytes: Number(comparison.bytes) } : comparison };
    }));
}
