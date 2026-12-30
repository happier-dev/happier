import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ENVIRONMENT_SAVED_HEALTH_READ_ACTION_REF_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { savedEnvironmentHealthResultsSchema } from '@happier-dev/plugins-machine-services/health-results';

import type { WorkflowTriggerHealthSourceV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { listEnvironmentSavedHealthWatchers, type AutomationRequestContext } from '@/sync/api/automations/apiAutomations';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { captureActionAccountTransport } from '@/sync/ops/actions/actionAccountContext';
import { createFrontDoorUiActionExecutor } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { HappyError } from '@/utils/errors/errors';

type Environment = Readonly<{ serverId: string; environmentId?: string }>;
type Execute = ReturnType<typeof createFrontDoorUiActionExecutor>;
type Item = ReturnType<typeof savedEnvironmentHealthResultsSchema.parse>['items'][number];
type Watcher = Readonly<{ environmentId: string; machineId: string; installationId: string; authorAccountId: string }>;
type WatcherTrigger = Watcher & Readonly<{ triggerId: string }>;
export type SharedSavedHealthItem = Item & Omit<Watcher, 'installationId'>;
export type SavedHealthReadFailure = Readonly<{ code: string; retryable: boolean }> & Pick<HappyError,
    'requestId' | 'failureCause' | 'effectAttempted'>;

export function savedHealthReadFailure(error: unknown): SavedHealthReadFailure {
    return error instanceof HappyError ? {
        code: error.code ?? 'deployment_read_failed', retryable: error.canTryAgain,
        ...(error.requestId === undefined ? {} : { requestId: error.requestId }),
        ...(error.failureCause === undefined ? {} : { failureCause: error.failureCause }),
        ...(error.effectAttempted === undefined ? {} : { effectAttempted: error.effectAttempted }),
    } : { code: 'deployment_read_failed', retryable: true };
}

export async function readEnvironmentSavedHealth(input: Readonly<{
    environment: Environment; credentials: AuthCredentials; context: AutomationRequestContext;
    execute: Execute; signal?: AbortSignal; watchers?: readonly WatcherTrigger[];
    onDiscovered?(triggerCount: number): void;
}>) {
    const { environment, credentials, context, execute, signal } = input;
    const groups = new Map<string, Watcher & { triggerIds: string[] }>();
    function add({ environmentId, machineId, installationId, authorAccountId, triggerId }: WatcherTrigger) {
        if (environment.environmentId !== undefined && environment.environmentId !== environmentId) {
            throw new HappyError('invalid_response', true, { code: 'invalid_response' });
        }
        const key = JSON.stringify([environmentId, machineId, installationId, authorAccountId]);
        const group = groups.get(key);
        if (group) group.triggerIds.push(triggerId);
        else groups.set(key, { environmentId, machineId, installationId, authorAccountId, triggerIds: [triggerId] });
    }
    if (input.watchers !== undefined) input.watchers.forEach(add);
    else {
        let cursor: string | null = null;
        do {
            const page = await listEnvironmentSavedHealthWatchers(credentials, {
                savedHealthWatchers: environment, ...(cursor === null ? {} : { cursor }),
            }, context, signal);
            page.savedHealthWatchers.forEach(add);
            cursor = page.nextCursor;
        } while (cursor !== null);
    }
    input.onDiscovered?.([...groups.values()].reduce((count, group) => count + group.triggerIds.length, 0));
    const outcomes = await Promise.all([...groups.values()].map(async ({ environmentId, machineId, installationId, authorAccountId, triggerIds }) => {
        try {
            const result = await execute(ACTION_INVOKE_ACTION_ID_V1, {
                action: ENVIRONMENT_SAVED_HEALTH_READ_ACTION_REF_V1, input: { serverId: environment.serverId, environmentId, triggerIds },
            }, { externalActionTarget: { kind: 'machine', machineId }, signal });
            const parsed = savedEnvironmentHealthResultsSchema.safeParse(result);
            const requested = new Set(triggerIds);
            if (!parsed.success || parsed.data.items.some(item => !requested.has(item.triggerId))) {
                throw new HappyError('invalid_response', true, { code: 'invalid_response' });
            }
            return { items: parsed.data.items.map((item): SharedSavedHealthItem => ({ ...item, environmentId, machineId, authorAccountId })) } as const;
        } catch (error) {
            signal?.throwIfAborted();
            return { unavailable: { environmentId, machineId, installationId, authorAccountId, triggerIds, ...savedHealthReadFailure(error) } } as const;
        }
    }));
    const items: SharedSavedHealthItem[] = [];
    const unavailable: (SavedHealthReadFailure & Watcher & Readonly<{ triggerIds: readonly string[] }>)[] = [];
    for (const outcome of outcomes) {
        if ('items' in outcome && outcome.items) items.push(...outcome.items);
        else if (outcome.unavailable) unavailable.push(outcome.unavailable);
    }
    return { items, unavailable };
}

export function readOwnEnvironmentSavedHealth(lifetime: ServerAccountScopeLifetime, environmentId: string,
    sources: readonly WorkflowTriggerHealthSourceV1[], signal: AbortSignal) {
    const watchers = sources.flatMap(({ enabled, observer, triggerId }) => enabled && observer ? [{
        environmentId, triggerId, machineId: observer.machineId, installationId: observer.machineInstallationId,
        authorAccountId: lifetime.scope.accountId,
    }] : []);
    if (watchers.length === 0) return Promise.resolve({ items: [], unavailable: [] });
    return readAddressedEnvironmentSavedHealth(lifetime, environmentId, signal, { watchers });
}

export function readSharedEnvironmentSavedHealth(
    lifetime: ServerAccountScopeLifetime, environmentId: string | null, signal: AbortSignal, onDiscovered?: (count: number) => void,
) {
    return readAddressedEnvironmentSavedHealth(lifetime, environmentId, signal, { onDiscovered });
}

async function readAddressedEnvironmentSavedHealth(lifetime: ServerAccountScopeLifetime, environmentId: string | null, signal: AbortSignal,
    options: Pick<Parameters<typeof readEnvironmentSavedHealth>[0], 'watchers' | 'onDiscovered'>) {
    const account = await captureActionAccountTransport(lifetime.scope, signal);
    try {
        if (!account.serverIdentityId) throw new HappyError('server_identity_unavailable', true, { code: 'server_identity_unavailable' });
        const environment = { serverId: account.serverIdentityId, ...(environmentId === null ? {} : { environmentId }) };
        return await readEnvironmentSavedHealth({ environment, credentials: account.credentials,
            context: { serverId: lifetime.scope.serverId, request: account.request, accountLifetime: account.accountLifetime },
            execute: createFrontDoorUiActionExecutor(undefined, { serverId: lifetime.scope.serverId,
                expectedAccountId: lifetime.scope.accountId }), signal, ...options });
    } finally { account.dispose(); }
}
