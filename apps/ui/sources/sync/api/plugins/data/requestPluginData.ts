import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';
import { RequestPluginDataNamesV1Schema, type RequestPluginChangesV1, type RequestPluginDataV1 } from '@happier-dev/protocol/plugins/data/requestPluginDataV1';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';
import type { RequestPluginWorkV1 } from '@happier-dev/protocol/plugins/data/requestPluginWorkV1';
import type { ProjectRequestRowsV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readCurrentAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { readPluginUiAccountExecutableOrigin } from '@/sync/domains/plugins/ui/projectionOrigins';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

/** What one request sent, and what that computer changed of it. */
export type RequestPluginDataExchange = { sent: readonly RequestPluginDataV1[]; changes: readonly RequestPluginChangesV1[] };
type NamingAction = Readonly<{ action: PluginContributionIdentityV1; input: JsonValue }>;
type Person = Readonly<{ accountLifetime: ServerAccountScopeLifetime }>;

/** The plugins' own App-side Actions that name what this work reads in the person's Account (`requestDataFor`). */
function listNamingActions(scope: ServerAccountScope, work: RequestPluginWorkV1, rows?: ProjectRequestRowsV1, machineId?: string): NamingAction[] {
    const declared = Object.values(readCurrentAppShellPluginUiProjection({ scope, declarationsOnly: true })?.actionsById ?? {});
    return declared.flatMap((action): NamingAction[] => {
        // Only the App's own copy decides what leaves the Account. A copy that just that computer has would run there and name it itself.
        const names = action.execution.target === 'account' && readPluginUiAccountExecutableOrigin(action) ? action.execution.requestDataFor : undefined;
        if (!names) return [];
        const identity = { pluginId: action.pluginId, localId: action.id };
        if (work.kind === 'serviceLaunchEnvironments') {
            const projects = rows?.workspaceRefs.map(projectWorkspaceRefV1)
                .map(({ serverId, projectKey }) => ({ serverId, machineId: machineId ?? null, projectId: projectKey })) ?? [];
            return (names.serviceLaunchEnvironments ?? []).map(serviceLaunchEnvironmentId => ({ action: identity,
                input: { serviceLaunchEnvironmentId, input: { projects } } }));
        }
        const { contribution, input, kind } = work;
        if (contribution.pluginId !== action.pluginId || !names[kind]?.includes(contribution.localId)) return [];
        return [{ action: identity, input: { [kind === 'actions' ? 'actionId' : 'resourceId']: contribution.localId, input } }];
    });
}

/** Whether a request for this work has to carry data that only this device can open. */
export function readsRequestPluginData(scope: ServerAccountScope, work: RequestPluginWorkV1 | null): boolean {
    return work !== null && listNamingActions(scope, work).length > 0;
}

async function openAccountKv({ accountLifetime }: Person, pluginId: string, signal?: AbortSignal) {
    const { createPluginUiAccountStorageScope } = await import('./pluginUiDataClient');
    return createPluginUiAccountStorageScope({ pluginId, accountLifetime,
        readAvailability: () => readPluginAccountAvailability(accountLifetime.scope), ...(signal ? { signal } : {}) }).kv;
}

/** For a computer without the person's encryption key: what its plugin work needs of their saved data, for this one request. */
export async function readRequestPluginData(person: Person, work: RequestPluginWorkV1 | null,
    request: Readonly<{ machineId: string; projectRows?: ProjectRequestRowsV1; signal?: AbortSignal }>): Promise<RequestPluginDataV1[] | ActionExecuteFailure> {
    const naming = work ? listNamingActions(person.accountLifetime.scope, work, request.projectRows, request.machineId) : [];
    if (!naming.length) return [];
    const [{ executeCapturedScopeContributedAction }, { createDefaultActionExecutor }] = await Promise.all([
        import('@/components/appShell/currentUiContext/contributedActionInvocation'), import('@/sync/ops/actions/defaultActionExecutor')]);
    const context = { surface: 'plugin' as const, authority: 'account_automation' as const, actionCaller: { kind: 'host' as const },
        serverId: person.accountLifetime.scope.serverId, runtimeAccountId: person.accountLifetime.scope.accountId };
    const host = createDefaultActionExecutor();
    const keysByPlugin = new Map<string, Set<string>>();
    for (const { action, input } of naming) {
        const named = await executeCapturedScopeContributedAction({ action, input, context, ...(request.signal ? { signal: request.signal } : {}) },
            { execute: Object.assign(host.execute, { prepare: host.prepare }), context }, person.accountLifetime);
        if (!named.ok) return named;
        const keys = keysByPlugin.get(action.pluginId) ?? new Set();
        for (const key of RequestPluginDataNamesV1Schema.parse(named.result).kv) keys.add(key);
        keysByPlugin.set(action.pluginId, keys);
    }
    try {
        return await Promise.all([...keysByPlugin].map(async ([pluginId, keys]) => {
            const kv = await openAccountKv(person, pluginId, request.signal);
            return { pluginId, kv: await Promise.all([...keys].map(async key => ({ key, entry: await kv.get(key) }))) };
        }));
    } catch (error) {
        if (request.signal?.aborted || !person.accountLifetime.isCurrent()) throw error;
        const errorCode = readActionErrorCodeV1(error) ?? 'plugin_account_storage_unavailable';
        return { ok: false, errorCode, error: errorCode, effectAttempted: false };
    }
}

const NOT_SAVED = 'This is done on that computer, but the change could not be saved to your Account.';

/** Saves what the plugin changed there of the data it was sent, unless the person changed it meanwhile. */
export async function saveRequestPluginChanges(person: Person, { sent, changes }: RequestPluginDataExchange, result: ActionExecuteResult): Promise<ActionExecuteResult> {
    try {
        for (const { pluginId, kv: changed } of changes) {
            const asked = sent.find(data => data.pluginId === pluginId);
            // That computer can change only what this request carried.
            const own = changed.flatMap(change => {
                const before = asked?.kv.find(({ key }) => key === change.key);
                return before ? [{ ...change, version: before.entry?.version ?? null }] : [];
            });
            if (!own.length) continue;
            // A started save finishes even when the screen stops waiting: the work on that computer is done.
            await (await openAccountKv(person, pluginId)).transaction(async tx => {
                for (const { key, entry, version, sentVersion } of own) {
                    // A repeated request was sealed before this read: what the person saved since then stays.
                    if (sentVersion !== version) throw Object.assign(new Error('Changed meanwhile'), { code: 'plugin_account_kv_conflict' });
                    if (!('deleted' in entry)) await tx.set(key, entry.value, { expectedVersion: version ?? 'absent' });
                    else if (version !== null) await tx.delete(key, { expectedVersion: version });
                }
            });
        }
        return result;
    } catch (error) {
        // The work's own failure says more than a save that failed after it.
        if (!result.ok) return result;
        const errorCode = readActionErrorCodeV1(error) ?? 'plugin_account_storage_unavailable';
        return { ok: false, errorCode, effectAttempted: true, error: errorCode === 'plugin_account_kv_conflict'
            ? 'This is done on that computer, but your saved choice was changed meanwhile and stays as it is.' : NOT_SAVED };
    }
}
