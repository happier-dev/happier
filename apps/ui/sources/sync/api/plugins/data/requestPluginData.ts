import { RequestPluginCollectionQueryV1Schema } from '@happier-dev/protocol/plugins/data/requestPluginDataV1';
import { MACHINE_RPC_MAX_RESPONSE_UTF8_BYTES } from '@happier-dev/protocol/actions/externalActionLimits';
import { PLUGIN_COLLECTION_QUERY_DEFAULT_ROWS_V1 } from '@happier-dev/protocol/plugins/data/collectionLimitsV1';
import { SOCKET_RPC_EVENTS, SOCKET_RPC_REQUEST_ID_MAX_LENGTH } from '@happier-dev/protocol/rpc/socket';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SharedSavedSecretReferenceSelectionV1Schema } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { carryActionFailureDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import { isDatabaseActionIdV1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { DatabaseTargetV1Schema } from '@happier-dev/protocol/databases/databaseTargetIdentityV1';
import { DatabaseAgentLevelV1Schema } from '@happier-dev/protocol/deployments/deploymentEnvironmentDeployerV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { isAgentCaller, normalizeActionCallerContext } from '@happier-dev/protocol/actions/executor/callerContext';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { PluginActionSurfaceV2Schema } from '@happier-dev/protocol/plugins/actions/v2';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';
import { RequestPluginDataNamesV1Schema, type RequestPluginDataNamesV1, type RequestPluginChangesV1, type RequestPluginDataV1 } from '@happier-dev/protocol/plugins/data/requestPluginDataV1';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';
import type { RequestPluginWorkV1 } from '@happier-dev/protocol/plugins/data/requestPluginWorkV1';
import type { ProjectRequestRowsV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { hasResourceAccessLevelV1, ResourceCallerAccessV1Schema } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { readPluginUiAccountExecutableOrigin } from '@/sync/domains/plugins/ui/projectionOrigins';
import { ensureAddressedPluginAccountAvailability, readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { resolvePluginUiClientExecutablePlatform, type PluginUiActionProjection } from '@/sync/domains/plugins/ui/projection';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { isMachineServicesHttpRequest } from './requestPluginDataActionIds';

/** What one request sent, and what that computer changed of it. */
export type RequestPluginDataExchange = { sent: readonly RequestPluginDataV1[]; changes: readonly RequestPluginChangesV1[] };
type NamingAction = Readonly<{ action: PluginContributionIdentityV1; declaration: PluginUiActionProjection; input: Readonly<Record<string, JsonValue>> }>;
type Person = Readonly<{ accountLifetime: ServerAccountScopeLifetime }>;
type AnswerCollectionQuery = (operation: unknown, signal?: AbortSignal) => Promise<unknown>;

const continuationEncoder = new TextEncoder();
// Reserve the entire root-namespace EVENT wrapper and the Action cipher's
// authenticated outer value on top of the machine reply budget.
const collectionReplyBudget = MACHINE_RPC_MAX_RESPONSE_UTF8_BYTES - continuationEncoder.encode(
    `42${JSON.stringify([SOCKET_RPC_EVENTS.CONTINUATION, {
        requestId: '\u0000'.repeat(SOCKET_RPC_REQUEST_ID_MAX_LENGTH), callId: '0'.repeat(32),
        params: { ok: true, result: '' }, reply: true,
    }])}${JSON.stringify({ direction: 'continuation', payload: null })}`,
).byteLength;
const collectionUnavailable = () => Object.assign(new Error('Collection query is unavailable'),
    { code: 'requester_account_material_unavailable' });

async function readCollectionPage<T>(initialLimit: number, read: (limit: number) => Promise<T>): Promise<T> {
    let limit = initialLimit;
    for (;;) {
        const page = await read(limit);
        if (continuationEncoder.encode(JSON.stringify(page)).byteLength <= collectionReplyBudget) return page;
        if (limit === 1) throw collectionUnavailable();
        limit = Math.floor(limit / 2);
    }
}
type Names = Exclude<RequestPluginDataNamesV1, { result: unknown }>;
type SentRow = NonNullable<RequestPluginDataV1['rows']>[number];
type SavedSecretValues = ReadonlyMap<string, Readonly<{ value: string; sendable: boolean }>>;

/** Read the explicit Saved Secret selections from the built-in HTTP Action's header slots. */
export function readHttpRequestHeaderRevisions(work: RequestPluginWorkV1 | null): ReadonlyMap<string, number | null> | null {
    if (work?.kind !== 'actions' || !isMachineServicesHttpRequest(work.contribution)) return null;
    const { headers } = readRecord(work.input);
    if (!Array.isArray(headers) || !headers.length) return null;
    const revisions = new Map<string, number | null>();
    for (const header of headers) {
        const { name, secret } = readRecord(header);
        const selection = SharedSavedSecretReferenceSelectionV1Schema.safeParse(secret);
        if (typeof name !== 'string' || name.length === 0 || !selection.success) return null;
        const { ref, resourceRevision } = selection.data;
        const previous = revisions.get(ref);
        revisions.set(ref, previous === undefined || previous === resourceRevision ? resourceRevision : null);
    }
    return revisions;
}

function projectSentSecret(ref: string, values: SavedSecretValues): NonNullable<RequestPluginDataV1['secrets']>[number] {
    const secret = values.get(ref);
    return secret?.sendable ? { ref, value: secret.value } : { ref, refused: secret ? 'belongs_to_somebody_else' : 'unavailable' };
}

/** What this Account has of a plugin. Nobody may have opened it yet: the App starts with a short declaration of each packaged plugin. */
async function readAccountPlugin(accountLifetime: ServerAccountScopeLifetime, pluginId: string) {
    const read = () => readPluginAccountAvailability(accountLifetime.scope).ensureCurrentAccountExecution(pluginId);
    const plugin = await read();
    if (plugin.kind === 'available') return plugin;
    // A Home beside the one on screen has its own Availability. It is read on first use, and again after the page that showed the plugin has closed.
    await ensureAddressedPluginAccountAvailability(accountLifetime, pluginId);
    return read();
}

/** The Account has no such plugin to run. Any other reason says only that this App couldn't read what the Account has. */
const PLUGIN_NOT_IN_ACCOUNT: readonly string[] = ['plugin_disabled', 'plugin_release_unavailable', 'plugin_account_execution_unavailable'];

/** The plugins' own App-side Actions that name what this work reads in the person's Account (`requestDataFor`). */
async function listNamingActions(accountLifetime: ServerAccountScopeLifetime, work: RequestPluginWorkV1, rows?: ProjectRequestRowsV1, machineId?: string): Promise<NamingAction[]> {
    if (work.kind !== 'serviceLaunchEnvironments') {
        const plugin = await readAccountPlugin(accountLifetime, work.contribution.pluginId);
        if (plugin.kind === 'unavailable' && ('withdrawn' in plugin || !PLUGIN_NOT_IN_ACCOUNT.includes(plugin.code))) throw Object.assign(new Error(plugin.code), { code: plugin.code });
    }
    const declared = Object.values(readPluginAccountAvailability(accountLifetime.scope).readAccountUiProjection()?.actionsById ?? {});
    return declared.flatMap((action): NamingAction[] => {
        // Only the App's own copy decides what leaves the Account. A copy that just that computer has would run there and name it itself.
        const names = action.execution.target === 'account' && readPluginUiAccountExecutableOrigin(action) ? action.execution.requestDataFor : undefined;
        if (!names) return [];
        const identity = { pluginId: action.pluginId, localId: action.id };
        if (work.kind === 'serviceLaunchEnvironments') {
            const projects = rows?.workspaceRefs.map(projectWorkspaceRefV1)
                .map(({ serverId, projectKey }) => ({ serverId, machineId: machineId ?? null, projectId: projectKey })) ?? [];
            return (names.serviceLaunchEnvironments ?? []).map(serviceLaunchEnvironmentId => ({ action: identity, declaration: action,
                input: { serviceLaunchEnvironmentId, input: { projects } } }));
        }
        const { contribution, input, kind } = work;
        if (contribution.pluginId !== action.pluginId || !names[kind]?.includes(contribution.localId)) return [];
        return [{ action: identity, declaration: action, input: { [kind === 'actions' ? 'actionId' : 'resourceId']: contribution.localId, input } }];
    });
}

/** Whether a request for this work has to carry data that only this device can open. */
export async function readsRequestPluginData(accountLifetime: ServerAccountScopeLifetime, work: RequestPluginWorkV1 | null): Promise<boolean> {
    return work !== null && (await listNamingActions(accountLifetime, work).catch(() => [])).length > 0;
}

/** Prepare the requester’s own collections before forwarding work that will access them directly. */
export async function prepareRequestPluginCollectionWriters({ accountLifetime }: Person, work: RequestPluginWorkV1, signal?: AbortSignal): Promise<void> {
    // Without the declaration the receiving computer still runs the request.
    const naming = await listNamingActions(accountLifetime, work).catch(() => []);
    const pluginIds = new Set(naming.map(({ action }) => action.pluginId));
    if (!pluginIds.size) return;
    const { ensureActivePluginAccountCollectionContract } = await import('../availability/ensureActivePluginAccountCollectionContract');
    const readAvailability = () => readPluginAccountAvailability(accountLifetime.scope);
    await Promise.all([...pluginIds].map(async pluginId => {
        try {
            const selected = await readAvailability().ensureCurrentAccountExecution(pluginId);
            const collection = selected.kind === 'available' ? selected.manifest.contributes.accountCollections[0] : undefined;
            if (collection) await ensureActivePluginAccountCollectionContract({
                pluginId, collectionId: collection.id, accountLifetime, readAvailability, signal,
            });
        } catch {
            // The receiving computer still runs the request and reports Home's result.
        }
    }));
}

async function openAccountData({ accountLifetime }: Person, pluginId: string, signal?: AbortSignal) {
    const { createPluginUiRequestDataClient } = await import('./pluginUiDataClient');
    return createPluginUiRequestDataClient({ pluginId, accountLifetime,
        readAvailability: () => readPluginAccountAvailability(accountLifetime.scope), ...(signal ? { signal } : {}) });
}

async function readAskedAction({ accountLifetime }: Person, work: RequestPluginWorkV1) {
    if (work.kind !== 'actions') return undefined;
    const plugin = await readAccountPlugin(accountLifetime, work.contribution.pluginId);
    return plugin.kind === 'available' ? plugin.manifest.contributes.actions.find(({ id }) => id === work.contribution.localId) : undefined;
}

/** Read the connection's saved Agent policy with the requester's Account before the Machine asks for its data. */
async function admitDatabaseConnection(person: Person, { contribution, input }: Extract<RequestPluginWorkV1, { contribution: unknown }>, context: ActionExecutorContext) {
    const actionId = formatQualifiedPluginActionId(contribution);
    const target = DatabaseTargetV1Schema.safeParse(readRecord(input).target).data;
    if (!isDatabaseActionIdV1(actionId) || target?.kind !== 'connection') return undefined;
    const shared = target.ownerAccountId !== person.accountLifetime.scope.accountId;
    const [{ withMachineLocalDatabaseAgentLevelV1 }, { summarizeDatabaseAccessV1 }, { DATABASE_CONNECTION_COLLECTION_ID_V1 }] = await Promise.all([
        import('@happier-dev/protocol/deployments/deploymentApprovalScopeV1'), import('@happier-dev/databases/access'), import('@happier-dev/database-protocol/v1')]);
    const unread = async () => ({ ok: false as const, errorCode: 'database_target_unavailable', error: 'database_target_unavailable' });
    const admission = await withMachineLocalDatabaseAgentLevelV1(unread, async () => {
        try {
            const { rows } = await openAccountData(person, contribution.pluginId, context.signal);
            const collection = await rows(DATABASE_CONNECTION_COLLECTION_ID_V1, context.signal);
            const row = await collection.get(target.connectionId, shared ? target.ownerAccountId : undefined);
            if (!row || row.value.ownerAccountId !== target.ownerAccountId) return await unread();
            const agentAccess = DatabaseAgentLevelV1Schema.parse(row.value.agentAccess);
            const mayWrite = !('access' in row) || hasResourceAccessLevelV1(ResourceCallerAccessV1Schema.safeParse(row.access).data ?? null, 'edit');
            return { agentAccess, access: summarizeDatabaseAccessV1({ person: { mayWrite, editingOff: false }, agentAccess, requester: 'agent' }) };
        } catch {
            return await unread();
        }
    })({ actionId, input, context, phase: 'prepare' });
    // The executing Machine applies the approval preferences for a permitted shared connection.
    return shared && !('ok' in admission) ? undefined : admission;
}

/** What the App reads or answers for this caller follows the Action's own rules and the person's Off and Ask, as on the computer. */
export async function readChoiceForCaller(person: Person, work: RequestPluginWorkV1, callerContext: ActionExecutorContext) {
    if (work.kind !== 'actions') return 'allowed';
    const caller = normalizeActionCallerContext(callerContext);
    if (!caller) return 'ask';
    const { contribution, input } = work;
    const surface = PluginActionSurfaceV2Schema.safeParse(caller.surface);
    const action = await readAskedAction(person, work);
    if (!action || !surface.success) return 'ask';
    const { readPluginActionCallerRefusal } = await import('@happier-dev/protocol/plugins/actions/invocation');
    // That computer refuses this caller in its own words.
    if (readPluginActionCallerRefusal(action, { surface: surface.data, invocationAuthority: caller.authority })) return 'ask';
    // The person's own press, or their answer to the question for exactly this request.
    if (surface.data === 'ui' || caller.presentUserConfirmation) return 'allowed';
    const { readPersonsChoiceForCaller } = await import('@/components/plugins/surfaces/pluginSurfaceActionDispatch');
    const context = { ...caller, surface: surface.data };
    const choice = await readPersonsChoiceForCaller(contribution, action, input, context,
        action.approvalScope === 'environment' ? await admitDatabaseConnection(person, work, context) : undefined);
    // Without a readable connection policy, the person's question stays.
    return typeof choice !== 'string' && choice.errorCode === 'database_target_unavailable' ? 'ask' : choice;
}

/** The App's part answered for the computer: the person gets it only if it is what that Action promises. */
async function finishHere(person: Person, work: RequestPluginWorkV1, result: JsonValue): Promise<ActionExecuteResult> {
    const { createPluginActionInvocation } = await import('@happier-dev/protocol/plugins/actions/invocation');
    const declaration = await readAskedAction(person, work);
    const checked = declaration && work.kind === 'actions' ? createPluginActionInvocation({ ...work.contribution, declaration, resultSchema: declaration.resultSchema,
        occurrenceSignal: new AbortController().signal, isCurrent: () => true }).projectResult(result) : null;
    if (checked?.status === 'executed') return { ok: true, result: checked.value };
    const errorCode = checked?.code ?? 'plugin_action_result_schema_invalid';
    return { ok: false, errorCode, error: checked?.message ?? errorCode };
}

/** For a computer without the person's encryption key: what its plugin work needs of their saved data, for this one request. */
export async function readRequestPluginData(person: Person, work: RequestPluginWorkV1 | null,
    request: Readonly<{ computer: Readonly<{ machineId: string; installationId: string; serverIdentityId?: string }>; caller: ActionExecutorContext; approvedAsk?: boolean; approvedByPerson?: boolean; projectRows?: ProjectRequestRowsV1; signal?: AbortSignal;
        /** `sendable`: `maySendSavedSecretToComputerV1`. */
        confirmedHttpRequestHeaders?: ReadonlyMap<string, number | null>;
        admitCollectionQuery?(answer: AnswerCollectionQuery): void;
        nativeAccountData?: boolean;
        readSavedSecrets(refs: readonly string[], revisions?: ReadonlyMap<string, number>): Promise<SavedSecretValues>;
    }>): Promise<RequestPluginDataV1[] | ActionExecuteResult> {
    if (work?.kind === 'actions' && request.confirmedHttpRequestHeaders) {
        const selected = request.confirmedHttpRequestHeaders;
        const revisions = new Map([...selected].flatMap(([ref, revision]) => revision === null ? [] : [[ref, revision] as const]));
        const values = await request.readSavedSecrets([...revisions.keys()], revisions);
        return [{ pluginId: work.contribution.pluginId, kv: [], secrets: [...selected.keys()].map(ref => projectSentSecret(ref, values)) }];
    }
    const notLoaded = (cause?: unknown) => carryActionFailureDiagnostic({ ok: false as const, errorCode: 'plugin_surface_client_action_unavailable',
        error: 'plugin_surface_client_action_unavailable', effectAttempted: false as const }, cause);
    let naming: NamingAction[] = [];
    if (work) try {
        naming = await listNamingActions(person.accountLifetime, work, request.projectRows, request.computer.machineId);
    } catch (error) {
        // Their yes must not arrive without what it was given for. Before a yes that computer asks, and it reads a plain Account itself.
        if (request.approvedAsk && !request.nativeAccountData) return notLoaded(error);
    }
    if (!work || !naming.length) return [];
    // Their yes to an Ask is the choice. The computer still decides by its own rules whether the Action may run.
    const choice = request.approvedAsk ? 'allowed' : await readChoiceForCaller(person, work, request.caller);
    if (choice === 'off') return { ok: false, errorCode: 'action_disabled', error: 'action_disabled', effectAttempted: false };
    // That computer asks or refuses, without their data.
    if (choice === 'ask') return [];
    if (typeof choice !== 'string') return choice;
    const [{ executeCapturedScopeContributedAction }, { ensureAccountActionExecutable }, { createDefaultActionExecutor }, { createHostReviewedChildPortV1 }] = await Promise.all([
        import('@/components/appShell/currentUiContext/contributedActionInvocation'), import('@/components/plugins/reactNative/addressedAccountExecutables'),
        import('@/sync/ops/actions/defaultActionExecutor'),
        import('@happier-dev/protocol/actions/executor/deploymentRoleChild')]);
    const app = { surface: 'plugin' as const, authority: 'account_automation' as const, actionCaller: { kind: 'host' as const },
        serverId: person.accountLifetime.scope.serverId, runtimeAccountId: person.accountLifetime.scope.accountId };
    // Their own yes to this work covers the steps it takes here. An answer from the settings covers none: where a step asks, this work's question stays.
    const context = { ...app, ...(request.approvedByPerson && work.kind === 'actions' ? { hostReviewedChild: createHostReviewedChildPortV1({
        actionId: ACTION_INVOKE_ACTION_ID_V1, input: { action: work.contribution, input: work.input }, context: app, reviewAdmitted: true }) } : {}) };
    const host = createDefaultActionExecutor(request.approvedAsk && !request.approvedByPerson ? { answersBySettings: true } : undefined);
    // The naming Action itself always runs for the App, so it is told who asked.
    const asked = { computer: request.computer, agentCaller: isAgentCaller(request.caller), ...(request.caller.authority ? { authority: request.caller.authority } : {}) };
    const namesByPlugin = new Map<string, Names[]>();
    for (const { action, declaration, input } of naming) {
        // A plugin first needed here is declared before its code is registered. Only a registered naming Action runs for the host.
        // While a computer's copy is on screen under the same name, this one can't run, and the other one must not name anything.
        const ready = await ensureAccountActionExecutable({ identity: action, action: declaration, accountLifetime: person.accountLifetime,
            platform: resolvePluginUiClientExecutablePlatform(), signal: request.signal, isCurrent: () => person.accountLifetime.isCurrent() });
        if (!ready) {
            if (request.nativeAccountData) continue;
            return notLoaded();
        }
        const named = await executeCapturedScopeContributedAction({ action, input: { ...input, ...asked }, context, ...(request.signal ? { signal: request.signal } : {}) },
            { execute: Object.assign(host.execute, { prepare: host.prepare }), context }, person.accountLifetime);
        if (!named.ok) {
            // A declaration can be visible without an App executable. Plain requests
            // already have their own storage at the computer and can proceed there.
            if (request.nativeAccountData && named.errorCode === 'plugin_surface_client_action_unavailable') continue;
            return named;
        }
        const names = RequestPluginDataNamesV1Schema.parse(named.result);
        if ('result' in names) {
            const finished = await finishHere(person, work, names.result);
            // The Agent waits for the Ask there, so that computer gets the result and settles it.
            return finished.ok && request.approvedAsk ? [{ pluginId: action.pluginId, kv: [], result: names.result }] : finished;
        }
        namesByPlugin.set(action.pluginId, [...namesByPlugin.get(action.pluginId) ?? [], names]);
    }
    try {
        const queryCollections = new Map([...namesByPlugin].flatMap(([pluginId, names]) => {
            const collections = [...new Set(names.flatMap(name => name.queries ?? []))];
            return collections.length ? [[pluginId, collections] as const] : [];
        }));
        if (queryCollections.size) {
            request.admitCollectionQuery?.(async (raw, signal) => {
                const admitted = RequestPluginCollectionQueryV1Schema.safeParse(raw);
                if (!admitted.success) throw collectionUnavailable();
                const operation = admitted.data;
                if (!queryCollections.get(operation.pluginId)?.includes(operation.collectionId)) {
                    throw collectionUnavailable();
                }
                const account = await openAccountData(person, operation.pluginId, signal);
                const collection = await account.collectionById(operation.collectionId, signal);
                if (operation.kind === 'query') {
                    const { query } = operation;
                    return await readCollectionPage(query.limit, limit => collection.query({ ...query, limit }, { signal }));
                }
                const { query: { query, ...selection } } = operation;
                return await readCollectionPage(query?.limit ?? selection.limit ?? PLUGIN_COLLECTION_QUERY_DEFAULT_ROWS_V1,
                    limit => collection.sharing.sharedWithMe(
                        query ? { ...selection, query: { ...query, limit } } : { ...selection, limit },
                        { signal },
                    ));
            });
        }
        if (request.nativeAccountData) return [...queryCollections].map(([pluginId, queries]) => ({ pluginId, kv: [], queries }));
        return await Promise.all([...namesByPlugin].map(async ([pluginId, names]) => {
            const { kv, rows } = await openAccountData(person, pluginId, request.signal);
            const keys = new Set(names.flatMap(named => named.kv ?? []));
            const addresses = new Map(names.flatMap(named => named.rows ?? [])
                .map(address => [JSON.stringify([address.collectionId, address.rowId, address.ownerAccountId]), address]));
            const refs = [...new Set(names.flatMap(named => named.secrets ?? []))];
            const [entries, sentRows, secrets] = await Promise.all([
                Promise.all([...keys].map(async key => ({ key, entry: await kv.get(key) }))),
                Promise.all([...addresses.values()].map(async address => {
                    const row: SentRow['entry'] = await (await rows(address.collectionId, request.signal)).get(address.rowId, address.ownerAccountId);
                    return { ...address, entry: row && { revision: row.revision, value: row.value, ...('access' in row ? { access: row.access } : {}) } };
                })),
                refs.length ? request.readSavedSecrets(refs) : null,
            ]);
            const queries = queryCollections.get(pluginId);
            return { pluginId, kv: entries, ...(queries ? { queries } : {}), ...(sentRows.length ? { rows: sentRows } : {}), ...(secrets ? { secrets: refs.map(ref => projectSentSecret(ref, secrets)) } : {}) };
        }));
    } catch (error) {
        if (request.signal?.aborted || !person.accountLifetime.isCurrent()) throw error;
        // A service launch can proceed without optional integration data. Its contribution reports the missing choice.
        if (work.kind === 'serviceLaunchEnvironments') return [];
        const errorCode = readActionErrorCodeV1(error) ?? 'plugin_account_storage_unavailable';
        return { ok: false, errorCode, error: errorCode, effectAttempted: false };
    }
}

const changedMeanwhile = () => Object.assign(new Error('Changed meanwhile'), { code: 'plugin_account_kv_conflict' });
const NOT_SAVED = 'This is done on that computer, but the change could not be saved to your Account.';

/** Saves what the plugin changed there of the data it was sent, unless the person changed it meanwhile. */
export async function saveRequestPluginChanges(person: Person, { sent, changes }: RequestPluginDataExchange, result: ActionExecuteResult): Promise<ActionExecuteResult> {
    try {
        for (const { pluginId, kv: changed, rows: changedRows = [] } of changes) {
            const asked = sent.find(data => data.pluginId === pluginId);
            // That computer can change only what this request carried.
            const own = changed.flatMap(change => {
                const before = asked?.kv.find(({ key }) => key === change.key);
                return before ? [{ ...change, version: before.entry?.version ?? null }] : [];
            });
            const ownRows = changedRows.flatMap(change => {
                const before = asked?.rows?.find(row => row.ownerAccountId === undefined && row.collectionId === change.collectionId && row.rowId === change.rowId);
                return before ? [{ ...change, revision: before.entry?.revision ?? null }] : [];
            });
            // A started save finishes even when the screen stops waiting: the work on that computer is done.
            const { kv, rows } = await openAccountData(person, pluginId);
            for (const { collectionId, rowId, value, revision, sentRevision } of ownRows) {
                if (sentRevision !== revision) throw changedMeanwhile();
                const collection = await rows(collectionId);
                if (value) await collection.put(rowId, value, { expectedRevision: revision ?? 'absent' });
                else if (revision !== null) {
                    const removed = await collection.delete(rowId, { expectedRevision: revision });
                    // A request never carries a deletion mark, so with one a later request couldn't add this row again.
                    await collection.forget(rowId, { expectedRevision: removed.revision });
                }
            }
            if (own.length) await kv.transaction(async tx => {
                for (const { key, entry, version, sentVersion } of own) {
                    // A repeated request was sealed before this read: what the person saved since then stays.
                    if (sentVersion !== version) throw changedMeanwhile();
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
        return { ok: false, errorCode, effectAttempted: true, error: errorCode === 'plugin_account_kv_conflict' || errorCode === 'plugin_collection_conflict'
            ? 'This is done on that computer, but what you had saved was changed meanwhile and stays as it is.' : NOT_SAVED };
    }
}
