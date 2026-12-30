import { readActionFailureCauseV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import { createHealthCheckSourceInstanceIdV1 } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import { preferWorkflowTriggerHealthSourceV1, WorkflowTriggerListResultV1Schema,
    type WorkflowTriggerListRequestV1, type WorkflowTriggerHealthSourceV1, type WorkflowTriggerHomeHealthCheckV1,
} from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

export type SavedHealthCheckSourceRead =
    | Readonly<{ kind: 'available' } & WorkflowTriggerHealthSourceV1>
    | Readonly<{ kind: 'unconfigured' }>
    | Readonly<{ kind: 'unavailable'; code: string; failureCause?: ActionFailureCauseV1 }>;

type SavedHealthCheckSourcesRead = SavedHealthCheckSourceRead & Readonly<{
    homeChecks?: readonly WorkflowTriggerHomeHealthCheckV1[];
}>;

/** The saved source owner alone decides whether off-app alerts are paused. */
export function projectSavedHealthAlertSelection(source: WorkflowTriggerHealthSourceV1):
    Readonly<{ kind: 'active'; alerts: WorkflowTriggerHealthSourceV1['source']['alerts'] } | { kind: 'paused' }> {
    return source.enabled ? { kind: 'active', alerts: source.source.alerts } : { kind: 'paused' };
}

/** One public source read supplies both Health and Alerts; the retained Event owner decides its facts. */
export async function readSavedHealthCheckSourcesForHost(input: Readonly<{
    sourceInstanceIds: readonly string[]; environmentId?: string; signal?: AbortSignal;
}>, host: Readonly<{
    list(request: WorkflowTriggerListRequestV1, signal?: AbortSignal): Promise<unknown>;
}>): Promise<ReadonlyMap<string, SavedHealthCheckSourcesRead>> {
    input.signal?.throwIfAborted();
    const selected = [...new Set(input.sourceInstanceIds)];
    if (selected.length === 0) return new Map();
    try {
        const healthSource = input.environmentId === undefined ? { sourceInstanceIds: selected } : { environmentId: input.environmentId };
        const raw = await host.list({ healthSource }, input.signal);
        input.signal?.throwIfAborted();
        const result = WorkflowTriggerListResultV1Schema.parse(raw);
        const sources = new Map<string, WorkflowTriggerHealthSourceV1>();
        for (const source of result.healthSources ?? []) {
            sources.set(source.sourceInstanceId, preferWorkflowTriggerHealthSourceV1(sources.get(source.sourceInstanceId), source));
        }
        const homeChecksBySource = new Map<string, WorkflowTriggerHomeHealthCheckV1[]>();
        for (const check of result.homeHealthChecks ?? []) {
            const id = createHealthCheckSourceInstanceIdV1(check.source.subject);
            const checks = homeChecksBySource.get(id);
            if (checks) checks.push(check);
            else homeChecksBySource.set(id, [check]);
        }
        return new Map<string, SavedHealthCheckSourcesRead>(selected.map(id => {
            const source = sources.get(id);
            const homeChecks = homeChecksBySource.get(id);
            const machineSource = source ? { kind: 'available' as const, ...source } : { kind: 'unconfigured' as const };
            return [id, homeChecks ? { ...machineSource, homeChecks } : machineSource];
        }));
    } catch (error) {
        input.signal?.throwIfAborted();
        const code = error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
            ? error.code : 'health_check_source_unavailable';
        const failureCause = error !== null && typeof error === 'object' && 'failureCause' in error && error.failureCause
            ? readActionFailureCauseV1(error.failureCause) : undefined;
        const unavailable = { kind: 'unavailable', code, ...(failureCause ? { failureCause } : {}) } as const;
        return new Map<string, SavedHealthCheckSourceRead>(selected.map(id => [id, unavailable]));
    }
}

export async function readSavedHealthCheckSourceForHost(input: Readonly<{
    sourceInstanceId: string; environmentId?: string; signal?: AbortSignal;
}>, host: Parameters<typeof readSavedHealthCheckSourcesForHost>[1]): Promise<SavedHealthCheckSourceRead> {
    const { homeChecks: _homeChecks, ...source } = (await readSavedHealthCheckSourcesForHost({ sourceInstanceIds: [input.sourceInstanceId],
        environmentId: input.environmentId, signal: input.signal }, host)).get(input.sourceInstanceId)!;
    return source;
}
