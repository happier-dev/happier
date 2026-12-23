import { getActionSpec, type PublicActionResultById } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionRefusalDiagnosticV1Schema, type ActionRefusalReasonV1 } from '@happier-dev/protocol/actions/actionRefusalDiagnostic';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import type { HostedDeploymentTargetOptionsInput } from '@/sync/api/deployments/deploymentActions';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import type { ActionFieldOption } from './ActionInputFields';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { buildSessionActionFieldOptionsResolver } from './sessionActionFieldOptions';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { actionInputOptionValueKey } from '@happier-dev/protocol/actions/actionInputHintsRuntime';

export type InputFieldOptionsState = Readonly<Pick<PublicActionResultById['action.options.resolve'], 'nextCursor' | 'emptyAction'> & {
    options: readonly ActionFieldOption[];
    status: 'loading' | 'ready' | 'failed';
    loadingMore?: boolean;
    errorCode?: string;
    diagnostic?: Readonly<{ reason: ActionRefusalReasonV1 }>;
    requestId?: string;
    /** With `missing_option_dependency`: the draft path the choices wait on, as the options owner names it. */
    requiredDraftPath?: string;
    machineRecipeDetails?: PublicActionResultById['action.options.resolve']['machineRecipeDetails'];
}>;
export function readInputOptionsDependencyPath(state: InputFieldOptionsState | undefined): string | undefined {
    return state?.status === 'failed' ? state.requiredDraftPath : undefined;
}

export const EMPTY_INPUT_OPTIONS: readonly ActionFieldOption[] = Object.freeze([]);
export const INPUT_OPTIONS_LOADING: InputFieldOptionsState = Object.freeze({ options: EMPTY_INPUT_OPTIONS, status: 'loading' });
export type InputOptionsRead = Readonly<{
    key: string;
    input: Record<string, unknown>;
    context: Omit<ActionExecutorContext, 'surface' | 'signal'>;
    initialCallerContext?: ActionExecutorContext;
    hostedDeploymentTarget?: HostedDeploymentTargetOptionsInput;
    readHostedDeploymentOptions?: typeof import('@/sync/api/deployments/deploymentActions').readHostedDeploymentTargetOptions;
    accountLifetime?: ServerAccountScopeLifetime | null;
    /** Supplied projection has no admitted producer; never route its read to an ambient relay. */
    unavailableReasonCode?: string;
    retention?: Readonly<{ owner: object; field: string; refreshKey?: string }>;
}>;
type ReadEntry = {
    state: InputFieldOptionsState;
    projection: { state: InputFieldOptionsState; refreshKey?: string };
    controller: AbortController;
    listeners: Set<() => void>;
    pending?: boolean;
    refreshKey?: string;
    retirement?: Readonly<{ dispose(): void }>;
};

// Card paint and its transcript height projection share the same demanded read.
// The last subscriber releases the active read and its pending request.
const reads = new Map<string, ReadEntry>();
// A mounted view owns demand; the canonical immutable widget owns its last
// admitted choices through responsive/offscreen gaps. Only the latest request
// per field is retained, and both owner and Account lifetime are weak keys.
const retained = new WeakMap<ServerAccountScopeLifetime, WeakMap<object, Map<string, Readonly<{
    key: string; projection: ReadEntry['projection'];
}>>>>();

function retainedProjection(read: InputOptionsRead): ReadEntry['projection'] | undefined {
    if (!read.retention || !read.accountLifetime?.isCurrent()) return undefined;
    const saved = retained.get(read.accountLifetime)?.get(read.retention.owner)?.get(read.retention.field);
    return saved?.key === read.key && saved.projection.refreshKey === read.retention.refreshKey
        && saved.projection.state.status === 'ready' ? saved.projection : undefined;
}

function retainEntry(read: InputOptionsRead, entry: ReadEntry): void {
    if (!read.retention || !read.accountLifetime?.isCurrent()) return;
    let owners = retained.get(read.accountLifetime);
    if (!owners) retained.set(read.accountLifetime, owners = new WeakMap());
    let fields = owners.get(read.retention.owner);
    if (!fields) owners.set(read.retention.owner, fields = new Map());
    if (entry.projection.refreshKey === read.retention.refreshKey) fields.set(read.retention.field, { key: read.key, projection: entry.projection });
}

function reuseReadItems<T>(previous: readonly T[] | undefined, next: readonly T[], key: (item: T) => string): readonly T[] {
    if (!previous) return next;
    const byKey = new Map(previous.map(item => [key(item), item]));
    const items = next.map((item, index) => {
        const itemKey = key(item);
        const positioned = previous[index];
        const prior = positioned !== undefined && key(positioned) === itemKey ? positioned : byKey.get(itemKey);
        return prior !== undefined && pluginJsonValuesEqual(prior, item) ? prior : item;
    });
    return items.length === previous.length && items.every((item, index) => item === previous[index]) ? previous : items;
}

function load(read: InputOptionsRead, entry: ReadEntry, callerContext?: ActionExecutorContext, cursor?: string): void {
    const controller = entry.controller;
    if (read.unavailableReasonCode) {
        entry.state = { status: 'failed', options: EMPTY_INPUT_OPTIONS, errorCode: read.unavailableReasonCode };
        entry.projection.state = entry.state;
        entry.listeners.forEach(listener => listener());
        return;
    }
    const { hostedDeploymentTarget, accountLifetime } = read;
    entry.pending = true;
    const resultPromise: Promise<PublicActionResultById['action.options.resolve']> = hostedDeploymentTarget && accountLifetime
        ? (async () => {
            const readOptions = read.readHostedDeploymentOptions
                ?? (await import('@/sync/api/deployments/deploymentActions')).readHostedDeploymentTargetOptions;
            const page = await readOptions(cursor === undefined ? hostedDeploymentTarget : { ...hostedDeploymentTarget, cursor },
                { accountLifetime, signal: controller.signal });
            return { ...page, fieldPath: hostedDeploymentTarget.fieldPath, optionsSourceId: null, actionId: null };
        })()
        : callWorkflowAction({
            actionId: 'action.options.resolve', input: cursor === undefined ? read.input : { ...read.input, cursor },
            context: { ...callerContext, ...read.context }, signal: controller.signal,
            ...(accountLifetime === undefined ? {} : { accountLifetime }),
            parseResult: (value) => getActionSpec('action.options.resolve').outputSchema!.parse(value) as PublicActionResultById['action.options.resolve'],
        });
    void resultPromise.then((result) => {
        if (controller.signal.aborted) return;
        entry.pending = false;
        const projected = result.optionsSourceId ? buildSessionActionFieldOptionsResolver({ [result.optionsSourceId]: result.options },
            { executionRunDetails: result.executionRunDetails })({ optionsSourceId: result.optionsSourceId }) : result.options;
        const key = (option: ActionFieldOption) => actionInputOptionValueKey(option.value);
        const choices = cursor === undefined ? projected : [
            ...new Map([...entry.state.options, ...projected].map(option => [key(option), option])).values(),
        ];
        const options = reuseReadItems(entry.state.options, choices, key);
        const machineRecipeDetails = result.machineRecipeDetails === undefined ? undefined
            : reuseReadItems(entry.state.machineRecipeDetails, result.machineRecipeDetails, recipe => recipe.id);
        const emptyAction = retainDeep(entry.state.emptyAction, result.emptyAction);
        const next = entry.state.status === 'ready' && entry.state.loadingMore !== true && entry.state.errorCode === undefined && options === entry.state.options
            && machineRecipeDetails === entry.state.machineRecipeDetails && result.nextCursor === entry.state.nextCursor
            && emptyAction === entry.state.emptyAction ? entry.state
            : { status: 'ready' as const, options, ...(machineRecipeDetails === undefined ? {} : { machineRecipeDetails }),
                ...(emptyAction === undefined ? {} : { emptyAction }),
                ...(result.nextCursor === undefined ? {} : { nextCursor: result.nextCursor }) };
        const changed = next !== entry.state;
        entry.state = next;
        entry.projection.state = next;
        retainEntry(read, entry);
        if (changed) entry.listeners.forEach((listener) => listener());
    }).catch((error: unknown) => {
        if (controller.signal.aborted) return;
        entry.pending = false;
        const errorCode = error instanceof WorkflowActionError ? error.rawCode ?? 'action_failed' : 'action_failed';
        const details = error instanceof WorkflowActionError ? error.rawDetails : undefined;
        const requestId = error instanceof WorkflowActionError ? error.requestId : undefined;
        const diagnostic = details !== null && typeof details === 'object' && 'diagnostic' in details
            ? ActionRefusalDiagnosticV1Schema.safeParse(details.diagnostic).data : undefined;
        const requiredDraftPath = errorCode === 'missing_option_dependency' && typeof details === 'object' && details !== null
            && typeof (details as { requiredDraftPath?: unknown }).requiredDraftPath === 'string'
            ? (details as { requiredDraftPath: string }).requiredDraftPath : undefined;
        entry.state = { status: cursor === undefined ? 'failed' : 'ready', options: entry.state.options, errorCode,
            ...(cursor === undefined ? {} : { nextCursor: cursor }),
            ...(requestId === undefined ? {} : { requestId }),
            ...(diagnostic === undefined ? {} : { diagnostic }),
            ...(requiredDraftPath === undefined ? {} : { requiredDraftPath }) };
        entry.projection.state = entry.state;
        entry.listeners.forEach((listener) => listener());
    });
}

export function readInputFieldOptionsState(read: InputOptionsRead): InputFieldOptionsState {
    if (read.accountLifetime && !read.accountLifetime.isCurrent()) return INPUT_OPTIONS_LOADING;
    const entry = reads.get(read.key);
    const state = entry?.controller.signal.aborted ? INPUT_OPTIONS_LOADING
        : entry?.state ?? retainedProjection(read)?.state ?? INPUT_OPTIONS_LOADING;
    if (entry && entry.refreshKey === read.retention?.refreshKey) retainEntry(read, entry);
    return state;
}

export function subscribeInputFieldOptions(read: InputOptionsRead, listener: () => void, refreshKey?: string): () => void {
    let entry = reads.get(read.key);
    // Explicit Account retirement cancels synchronously, even during a handoff.
    if (entry?.controller.signal.aborted) {
        entry.retirement?.dispose();
        reads.delete(read.key);
        entry = undefined;
    }
    if (!entry) {
        const projection = retainedProjection(read) ?? { state: INPUT_OPTIONS_LOADING, refreshKey };
        entry = { state: projection.state, projection, controller: new AbortController(), listeners: new Set(), refreshKey };
        reads.set(read.key, entry);
        // Adopt the same projection so a refusal retires every previous reader's
        // snapshot even if all subscribers leave before React paints the error.
        retainEntry(read, entry);
        const boundEntry = entry;
        entry.retirement = read.accountLifetime?.onRetire(() => {
            boundEntry.controller.abort();
            boundEntry.state = { status: 'failed', options: EMPTY_INPUT_OPTIONS, errorCode: 'action_account_scope_changed' };
            boundEntry.projection.state = boundEntry.state;
            boundEntry.listeners.forEach(listener => listener());
        });
        load(read, entry, read.initialCallerContext);
    }
    entry.listeners.add(listener);
    const subscribedEntry = entry;
    return () => {
        subscribedEntry.listeners.delete(listener);
        if (subscribedEntry.listeners.size === 0) {
            // Responsive recomposition replaces subscribers in the same commit.
            // Release active demand after that handoff.
            queueMicrotask(() => {
                if (subscribedEntry.listeners.size !== 0 || reads.get(read.key) !== subscribedEntry) return;
                subscribedEntry.controller.abort();
                subscribedEntry.retirement?.dispose();
                reads.delete(read.key);
            });
        }
    };
}

export function retryInputFieldOptions(read: InputOptionsRead, callerContext?: ActionExecutorContext): void {
    const entry = reads.get(read.key);
    if (!entry) return;
    entry.controller.abort();
    entry.controller = new AbortController();
    if (entry.projection.refreshKey !== entry.refreshKey) {
        entry.projection.state = INPUT_OPTIONS_LOADING;
        entry.projection = { state: INPUT_OPTIONS_LOADING, refreshKey: entry.refreshKey };
    }
    const next = entry.state.status === 'ready' ? (entry.state.loadingMore ? { ...entry.state, loadingMore: false } : entry.state)
        : { status: entry.state.options.length ? 'ready' as const : 'loading' as const, options: entry.state.options };
    const changed = next !== entry.state;
    entry.state = next;
    entry.projection.state = next;
    retainEntry(read, entry);
    if (changed) entry.listeners.forEach((listener) => listener());
    load(read, entry, callerContext);
}

export function loadMoreInputFieldOptions(read: InputOptionsRead, callerContext?: ActionExecutorContext): void {
    const entry = reads.get(read.key);
    if (!entry || entry.pending || entry.controller.signal.aborted || entry.state.status !== 'ready' || entry.state.nextCursor === undefined) return;
    entry.state = { ...entry.state, loadingMore: true };
    load(read, entry, callerContext ?? read.initialCallerContext, entry.state.nextCursor);
    entry.listeners.forEach(listener => listener());
}

export function refreshInputFieldOptions(read: InputOptionsRead, refreshKey: string | undefined): void {
    const entry = reads.get(read.key);
    if (!entry || entry.refreshKey === refreshKey) return;
    entry.refreshKey = refreshKey;
    retryInputFieldOptions(read);
}
