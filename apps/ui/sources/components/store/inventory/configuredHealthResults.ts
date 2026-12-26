import { healthResultProjectionIdentity, readHealthResultProjectionsForSources,
    type HealthResultProjection, type HealthResultProjectionPage } from '@happier-dev/plugins-machine-services/health-results';
import type { AutomationSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import type { AccountKvService } from '@happier-dev/plugin-sdk/storage';
import type { HealthCheckResultV1 } from '@happier-dev/plugin-sdk';
import { runSavedHealthCheck, type SavedHealthCheckRunInput } from '@happier-dev/plugins-machine-services/health-results';
import { createFrontDoorUiActionExecutor, type UiActionOperation } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { HomeCheckState } from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import { retainDeep } from '@/sync/domains/state/structuralSharing';

type RetainedHealthCheck = HealthResultProjection['checks'][number];
type HealthSample = RetainedHealthCheck['result'];
type DisplayHealthSample = Omit<HealthSample, 'evidence'> & Pick<Partial<HealthSample>, 'evidence'>;
type ConfiguredHealthCheck = Omit<RetainedHealthCheck, 'result' | 'recentResults'> & Readonly<{
    result: DisplayHealthSample;
    recentResults?: readonly DisplayHealthSample[];
}>;

export type ConfiguredHealthResultsState = Readonly<{ kind: 'loading' }> | Readonly<{ kind: 'neverObserved' }>
    | Readonly<{ kind: 'notLoaded' }> | Readonly<{ kind: 'unavailable'; code: string }>
    | Readonly<{ kind: 'available'; checks: readonly ConfiguredHealthCheck[]; source?: HealthResultProjectionPage['items'][number]['source'] }>;
export const CONFIGURED_HEALTH_LOADING: ConfiguredHealthResultsState = Object.freeze({ kind: 'loading' });
const NEVER_OBSERVED: ConfiguredHealthResultsState = Object.freeze({ kind: 'neverObserved' });
const NOT_LOADED: ConfiguredHealthResultsState = Object.freeze({ kind: 'notLoaded' });
type ConfiguredHealthResult = Readonly<{ revision: number; selector: string; state: ConfiguredHealthResultsState }>;
export type ConfiguredHealthResultsSnapshot = ReadonlyMap<string, ConfiguredHealthResult>;
export type ConfiguredHealthResultsPage = Readonly<{ results: ConfiguredHealthResultsSnapshot; pending?: true; refreshError?: Readonly<{ code: string }> }>;
export type ConfiguredHealthResultsRead = ConfiguredHealthResultsPage | Readonly<{ kind: 'unavailable'; code: string }>;
export const configuredHealthResultKey = (automationId: string, triggerId: string) => JSON.stringify([automationId, triggerId]);

/** The retained source owns Check identity; the reader's captured Account scope owns its Home. */
export function configuredHealthCheckAutomationSubject(state: ConfiguredHealthResultsState, checkId: string,
    serverId: string): Extract<AutomationSubjectV1, { kind: 'healthCheck' }> | null {
    if (state.kind !== 'available' || !state.source || !state.checks.some(check => check.checkId === checkId)) return null;
    return { kind: 'healthCheck', serverId, sourceInstanceId: state.source.sourceInstanceId, checkId };
}

/** The existing public Action front door owns policy, approval and Machine targeting. */
export async function checkNowConfiguredHealthCheck(input: SavedHealthCheckRunInput & Readonly<{
    serverId: string; expectedAccountId?: string; observerMachineId: string | null;
}>, execute = createFrontDoorUiActionExecutor(undefined, { serverId: input.serverId, expectedAccountId: input.expectedAccountId }),
    operation?: UiActionOperation): Promise<HealthCheckResultV1> {
    const externalActionTarget = input.observerMachineId === null
        ? operation?.externalActionTarget : { kind: 'machine' as const, machineId: input.observerMachineId };
    return runSavedHealthCheck(input, (action, value, options) => execute('action.invoke', { action, input: value },
        { ...operation, externalActionTarget, signal: options.signal }));
}

/** observedAt is the actual probe time retained with the current sample history. */
export function configuredHealthResultsForTrigger(page: ConfiguredHealthResultsPage, automationId: string,
    trigger: Readonly<{ id: string; revision: number; sourceSelectorId: string }>): ConfiguredHealthResultsState {
    const result = page.results.get(configuredHealthResultKey(automationId, trigger.id));
    return result?.revision === trigger.revision && result.selector === trigger.sourceSelectorId ? result.state
        : page.pending ? NOT_LOADED : NEVER_OBSERVED;
}

/** The Home keeps the last result of a check it runs by itself, and no history. */
export function homeCheckResults(result: HomeCheckState['result'],
    checkId: string): ConfiguredHealthResultsState {
    return result ? { kind: 'available', checks: [{ checkId, result }] } : NEVER_OBSERVED;
}

/** One Account snapshot opens only the admitted saved sources. No row performs a read. */
export async function readConfiguredHealthResults(kv: Pick<AccountKvService, 'transaction'>, signal: AbortSignal,
    previous: ConfiguredHealthResultsPage, sourceIds: readonly string[]): Promise<ConfiguredHealthResultsPage> {
    const selected: Awaited<ReturnType<typeof readHealthResultProjectionsForSources>> = sourceIds.length === 0 ? new Map()
        : await readHealthResultProjectionsForSources(kv, [...new Set(sourceIds)], signal);
    signal.throwIfAborted();
    return projectConfiguredHealthResults(selected.values(), previous);
}

function projectConfiguredHealthResults(selected: Iterable<HealthResultProjectionPage['items'][number]>,
    previous: ConfiguredHealthResultsPage): ConfiguredHealthResultsPage {
    const next = new Map<string, ConfiguredHealthResult>();
    for (const { projection, source } of selected) {
        for (const member of projection.members) {
            const key = configuredHealthResultKey(member.automationId, member.triggerId);
            const prior = previous.results.get(key);
            const retainedSource = retainDeep(prior?.state.kind === 'available' ? prior.state.source : undefined, source);
            const equal = prior?.state.kind === 'available' && prior.revision === member.triggerRevision
                && prior.selector === member.sourceSelectorId && prior.state.source === retainedSource
                && healthResultProjectionIdentity({ ...projection, checks: prior.state.checks }) === healthResultProjectionIdentity(projection);
            next.set(key, equal ? prior : { revision: member.triggerRevision, selector: member.sourceSelectorId,
                state: { kind: 'available', checks: projection.checks, ...(retainedSource ? { source: retainedSource } : {}) } });
        }
    }
    const results = next.size === previous.results.size && [...next].every(([key, value]) => previous.results.get(key) === value) ? previous.results : next;
    return results === previous.results && !previous.pending && !previous.refreshError ? previous : { results };
}

/** One snapshot opens the saved sources demanded by this collection, never the Account inventory. */
export function observeConfiguredHealthResults(input: Readonly<{ kv: Pick<AccountKvService, 'transaction'>; signal: AbortSignal;
    sourceIds: readonly string[]; initial?: ConfiguredHealthResultsPage;
    subscribe(sourceId: string, listener: () => void): () => void; publish(snapshot: ConfiguredHealthResultsRead): void }>) {
    let previous: ConfiguredHealthResultsPage = input.initial ?? { results: new Map() };
    let published: ConfiguredHealthResultsRead | undefined;
    const sources = new Map<string, { dispose(): void; results?: ConfiguredHealthResultsSnapshot; error?: string }>();
    const pending = new Set<string>();
    let running = false;
    let initialized = false;
    let disposed = false;
    const publish = (next: ConfiguredHealthResultsRead) => {
        if (input.signal.aborted || disposed || published === next) return;
        published = next;
        input.publish(next);
    };
    const publishPage = () => {
        const next = new Map<string, ConfiguredHealthResult>();
        let unresolved = false;
        let error: string | undefined;
        for (const source of sources.values()) {
            error ??= source.error;
            if (!source.results) unresolved = true;
            else for (const [key, value] of source.results) next.set(key, value);
        }
        const results = next.size === previous.results.size && [...next].every(([key, value]) => previous.results.get(key) === value)
            ? previous.results : next;
        previous = results === previous.results && unresolved === (previous.pending === true) && !previous.refreshError ? previous
            : { results, ...(unresolved ? { pending: true as const } : {}) };
        const prior = published && !('kind' in published) ? published : undefined;
        if (!error) publish(previous);
        else if (prior?.results === results && prior.pending === previous.pending && prior.refreshError?.code === error) publish(prior);
        else publish({ ...previous, refreshError: { code: error } });
    };
    const refresh = async (ids: Iterable<string>) => {
        for (const id of ids) if (sources.has(id)) pending.add(id);
        if (running) return;
        running = true;
        try {
            while (pending.size && !input.signal.aborted && !disposed) {
                const batch = new Map([...pending].map(id => [id, sources.get(id)!]));
                pending.clear();
                try {
                    const selected = await readHealthResultProjectionsForSources(input.kv, [...batch.keys()], input.signal);
                    if (input.signal.aborted || disposed) return;
                    for (const [id, source] of batch) {
                        if (sources.get(id) !== source) continue;
                        const projection = selected.get(id);
                        source.results = projectConfiguredHealthResults(projection ? [projection] : [], previous).results;
                        source.error = undefined;
                    }
                    initialized = true;
                    publishPage();
                } catch (error) {
                    if (!input.signal.aborted && !disposed) {
                        const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'health_result_read_failed';
                        let affected = false;
                        for (const [id, source] of batch) if (sources.get(id) === source) { source.error = code; affected = true; }
                        if (!affected) continue;
                        if (initialized) publishPage();
                        else if (!published || ('kind' in published ? published.code !== code : published.refreshError?.code !== code))
                            publish(input.initial ? { ...previous, refreshError: { code } } : { kind: 'unavailable', code });
                    }
                }
            }
        } finally { running = false; }
    };
    const setSourceIds = (ids: readonly string[]) => {
        if (disposed || input.signal.aborted) return;
        const selected = new Set(ids);
        let removed = false;
        for (const [id, source] of sources) if (!selected.has(id)) {
            source.dispose(); sources.delete(id); pending.delete(id); removed = true;
        }
        const added: string[] = [];
        for (const id of selected) if (!sources.has(id)) {
            const source = { dispose: () => {} };
            sources.set(id, source);
            source.dispose = input.subscribe(id, () => { void refresh([id]); });
            added.push(id);
        }
        if (initialized && (removed || added.length)) publishPage();
        if (added.length) void refresh(added);
        else if (!sources.size) { initialized = true; publishPage(); }
    };
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        for (const source of sources.values()) source.dispose();
        sources.clear(); pending.clear();
        input.signal.removeEventListener('abort', dispose);
    };
    input.signal.addEventListener('abort', dispose, { once: true });
    setSourceIds(input.sourceIds);
    return { dispose, setSourceIds, retry() { void refresh(sources.keys()); } };
}
