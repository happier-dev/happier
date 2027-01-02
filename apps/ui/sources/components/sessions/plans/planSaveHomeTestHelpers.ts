import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { TaskAccessGrantSetRequestV1Schema, TaskPlanBatchRequestV1Schema, TaskResourceMutateRequestV1Schema } from '@happier-dev/protocol/todos/taskResourceV1';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest/ingest';
import { PluginContributesV2Schema } from '@happier-dev/protocol/plugins/contributions/v2';
import type { PluginJsonValueV2 } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1, PluginUiArtifactsManifestEntryV2Schema } from '@happier-dev/protocol/plugins/ui';
import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { TRIAGE_TASKS_COPY_JOB_ACTION_REF_V1 } from '@happier-dev/triage-protocol/v1';
import { onTestFinished } from 'vitest';

import { renderHook } from '@/dev/testkit';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installRealActionExecutorModuleLoader, serveActionHomes, type ServedHomeRequest } from '@/dev/testkit/harness/actionHomesHttpHarness';
import type { KvItem } from '@/sync/api/account/apiKv';
import { publishCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { createPluginReactNativeBundleCache } from '@/components/plugins/reactNative/bundleCache';
import { getInstalledPluginUiClientExecutableComposition } from '@/components/plugins/reactNative/clientExecutableContributions';
import { createPluginUiProjectedActionResolver, EMPTY_PLUGIN_UI_PROJECTION, resolvePluginUiClientExecutablePlatform } from '@/sync/domains/plugins/ui/projection';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { clearPluginAccountAvailabilityProjection, ensureBundledPluginUiDeclarationsLoaded, readPluginAccountAvailability, replacePluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/projection';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { publishActivePluginCollectionChanges } from '@/sync/api/plugins/data/pluginCollectionChangeWatch';
import { planSyncActionsFromChanges } from '@/sync/runtime/orchestration/changesPlanner';

import { PLUGIN_MANIFEST as TRIAGE_MANIFEST } from '../../../../../../packages/plugins/triage/src/manifest';
import { usePlanTaskSave } from './usePlanTaskSave';

type Offer = Parameters<typeof usePlanTaskSave>[0];

function encodePlain(value: unknown): string {
    return Buffer.from(JSON.stringify(value)).toString('base64');
}

function readPlain(row: KvItem): { t: 'plain'; v: Record<string, unknown> } {
    return JSON.parse(Buffer.from(row.value!, 'base64').toString('utf8'));
}

/**
 * The App ships Triage and runs its Account Actions itself. As on a chat page, no plugin page is open.
 * Only the packaged code is replaced: `copyJob` answers the tracker copy.
 */
export async function installShippedTriage(copyJob: (input: PluginJsonValueV2, context: PluginAccountActionContext) => Promise<unknown>) {
    const admitted = ingestPluginManifestV2(TRIAGE_MANIFEST);
    if (!admitted.ok) throw new Error('Expected the Triage manifest');
    const { manifest } = admitted;
    const declared = manifest.contributes.actions.find(({ id }) => id === TRIAGE_TASKS_COPY_JOB_ACTION_REF_V1.localId);
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (declared?.execution.target !== 'account' || !accountLifetime) throw new Error('Expected the tracker copy on this Account');
    const { account } = declared.execution;
    const platform = resolvePluginUiClientExecutablePlatform();
    const bytes = new TextEncoder().encode('// authored fixture');
    const entry = `react-native/${account.artifactId}/entry.cjs.bundle`;
    const graph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: account.artifactId, tier: 'reactNative', entry,
        digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: entry, bytes }]),
        files: [{ relativePath: entry, digest: computePluginUiArtifactSha256DigestV1(bytes), byteSize: bytes.byteLength }],
        builtWith: { bundler: 'esbuild', version: '0.27.2' }, executable: { exports: [account.exportName] }, hostUiApiRange: '^1.0.0' });
    onTestFinished(installBundledPluginUiDeclarationsForTests([{
        pluginId: manifest.id, pluginVersion: manifest.version, packageName: '@happier-dev/plugins-triage',
        displayName: 'Triage', normalizedManifest: manifest, artifactGraphs: [graph], entriesById: {},
    }]));
    await ensureBundledPluginUiDeclarationsLoaded();
    replacePluginAccountAvailabilityProjection({ scope: accountLifetime.scope,
        snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    onTestFinished(clearPluginAccountAvailabilityProjection);
    const readProjection = () => readPluginAccountAvailability(accountLifetime.scope).readAccountUiProjection() ?? EMPTY_PLUGIN_UI_PROJECTION;
    const action = createPluginUiProjectedActionResolver(readProjection().actionsById)(TRIAGE_TASKS_COPY_JOB_ACTION_REF_V1);
    if (!action?.occurrenceId) throw new Error('Expected the App to offer the tracker copy');
    const composition = getInstalledPluginUiClientExecutableComposition();
    const identity = { pluginId: manifest.id, contributionId: declared.id, artifactId: account.artifactId, artifactDigest: graph.digest, platform };
    const cache = createPluginReactNativeBundleCache();
    cache.putInstalledArtifact({ identity, format: 'plainJs', bytes });
    const activate = (api: PluginAccountApi) => api.actions.register(declared.id, copyJob as Parameters<PluginAccountApi['actions']['register']>[1]);
    const [registered] = await composition.reconcile([{
        pluginId: manifest.id, pluginVersion: manifest.version, contributes: PluginContributesV2Schema.parse({ actions: [declared] }),
        target: { realm: 'account', ...account, platform }, occurrenceId: action.occurrenceId, executionOrigin: null, hostUiApiRange: '^1.0.0',
        accountLifetime, cache, identity, moduleReference: { exportName: account.exportName },
        backend: { backendId: 'commonJs', available: true, loadInstalledBundle: async () => activate },
        authority: { kind: 'account', ...accountLifetime.scope, custodyId: action.occurrenceId }, isCurrent: accountLifetime.isCurrent,
    }]);
    if (!registered?.result.ok) throw new Error(`Expected the tracker copy to register: ${JSON.stringify(registered)}`);
    onTestFinished(() => composition.unload());
    onTestFinished(publishCommittedAppShellPluginUiProjection(readProjection));
}

/** A Home that keeps Tasks as the real one does, with the App's real Task Actions in front of it. */
export async function mountPlanSaveHome({ versioned = false, rejectChatWrite = false, readSession, readMessages, route,
    serverUrl = 'https://plan-save.test', serverIdentityId = 'srv_plan_save' }: {
    serverUrl?: string; serverIdentityId?: string;
    route?: (request: ServedHomeRequest) => Promise<Response | undefined>;
    versioned?: boolean; rejectChatWrite?: boolean; readSession?: () => Promise<Response>; readMessages?: () => Promise<Response>;
} = {}) {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const rows = new Map<string, KvItem>();
    const kv = createAccountKvHttpFixture({ rows });
    const chatWrites: unknown[] = [];
    const chatLookups: string[] = [];
    const chatRows = new Map<string, unknown>();
    let nextWrite: ((response: Response) => Response | Promise<Response>) | undefined;
    let nextLookup: ((response: Response) => Promise<Response>) | undefined;
    let lookups = 0;
    let writes = 0;
    let titleReads = 0;
    const batches: ReturnType<typeof TaskPlanBatchRequestV1Schema.parse>[] = [];
    const grants = new Map<string, Set<string>>();
    const asks: string[] = [];
    let refuseGrant = false;
    let loseAskReply = false;
    let loseTakeReply = false;
    let unreadableTakeId: string | undefined;
    let viewOnly = false;
    let discussionTaskId: string | undefined;
    let unavailableTaskId: string | undefined;
    const taskResource = (row: KvItem) => ({ ownerAccountId: 'owner', taskId: row.key.slice('todo.'.length), access: viewOnly ? 'view' : 'owner',
        encryptionMode: 'plain', encryptedDataKey: null, version: row.version, content: readPlain(row) });
    const routeWrite = async (response: Response | null) => {
        if (!response) throw new Error('KV write fixture did not respond');
        writes++;
        const deliver = nextWrite;
        nextWrite = undefined;
        return deliver ? await deliver(response) : response;
    };
    const served = await serveActionHomes({
        homes: [{ key: 'home', serverUrl, accountId: 'owner', ...(route ? { serverIdentityId } : {}), currentAccount: true }],
        async route(request) {
            const other = await route?.(request);
            if (other) return other;
            const { url, method, path, body } = request;
            if (url.pathname === '/v2/sessions/lead') {
                return readSession ? readSession() : Response.json(createPlainSessionByIdResponseFixture(createSessionFixture({ id: 'lead' })));
            }
            if (method === 'GET' && url.pathname === '/v1/sessions/lead/messages' && readMessages) return readMessages();
            const transcriptPath = '/v2/sessions/lead/messages';
            if (method === 'GET' && url.pathname.startsWith(`${transcriptPath}/by-local-id/`)) {
                const localId = decodeURIComponent(url.pathname.slice(`${transcriptPath}/by-local-id/`.length));
                chatLookups.push(localId);
                const message = chatRows.get(localId);
                return message ? Response.json({ message }) : Response.json({}, { status: 404 });
            }
            if (method === 'POST' && path === transcriptPath) {
                chatWrites.push(body);
                if (rejectChatWrite) return Response.json({ error: 'unavailable' }, { status: 503 });
                if (!body || typeof body !== 'object' || !('localId' in body) || typeof body.localId !== 'string') {
                    return Response.json({ error: 'missing_local_id' }, { status: 400 });
                }
                const localId = body.localId;
                const didWrite = !chatRows.has(localId);
                if (didWrite) chatRows.set(localId, { ...body, id: localId, seq: chatRows.size + 1, createdAt: 1 });
                return Response.json({ didWrite, message: { id: localId, localId, seq: 1, createdAt: 1 } });
            }
            if (path === '/v1/tasks/batch') {
                const batch = TaskPlanBatchRequestV1Schema.parse(body);
                batches.push(batch);
                const discussing = batch.removals.find(({ taskId }) => taskId === discussionTaskId);
                if (discussing) return Response.json({ error: 'task_has_discussion', key: `todo.${discussing.taskId}` }, { status: 409 });

                // Reuse the fixture's HTTP CAS for the sealed rows returned by the real Action.
                const mutations = [
                    ...batch.writes.map(({ taskId, expectedVersion, content }) => ({
                        key: `todo.${taskId}`, version: expectedVersion, value: encodePlain(content),
                    })),
                    ...batch.removals.map(({ taskId, expectedVersion }) => ({
                        key: `todo.${taskId}`, version: expectedVersion, value: null,
                    })),
                    { key: 'todo.index', version: batch.index.expectedVersion, value: batch.index.value },
                ];
                return routeWrite(await kv.handleFetch(new URL('/v1/kv', url), {
                    method: 'POST', body: JSON.stringify({ mutations }),
                }));
            }
            const exact = versioned && /^\/v1\/tasks\/owner\/([^/]+)$/.exec(path);
            const exactRow = exact && rows.get(`todo.${decodeURIComponent(exact[1]!)}`);
            const grantPath = versioned && /^\/v1\/tasks\/owner\/([^/]+)\/grants$/.exec(path);
            if (method === 'PUT' && grantPath) {
                if (viewOnly || refuseGrant) return Response.json({ error: 'task_access_forbidden' }, { status: 403 });
                const { principal, accessLevel } = TaskAccessGrantSetRequestV1Schema.parse(body);
                if (principal.kind !== 'account' || accessLevel !== 'edit') throw new Error('Expected a direct edit grant');
                const taskId = decodeURIComponent(grantPath[1]!);
                const recipients = grants.get(taskId) ?? new Set<string>();
                const changed = !recipients.has(principal.accountId);
                recipients.add(principal.accountId);
                grants.set(taskId, recipients);
                return Response.json({ changed });
            }
            if (exactRow && method === 'PUT') {
                const { ask, content, expectedVersion } = TaskResourceMutateRequestV1Schema.parse(body);
                if (viewOnly) return Response.json({ error: 'task_access_forbidden' }, { status: 403 });
                if (expectedVersion !== exactRow.version) return Response.json({ error: 'task_version_conflict' }, { status: 409 });
                const taskId = exactRow.key.slice(5);
                if (ask?.kind === 'asked' && !grants.get(taskId)?.has(ask.accountId)) {
                    return Response.json({ error: 'task_share_required' }, { status: 409 });
                }
                const row = { ...exactRow, version: exactRow.version + 1, value: encodePlain(content) };
                rows.set(row.key, row);
                if (loseTakeReply && content.t === 'plain' && readRecord(content.v).state === 'started') {
                    loseTakeReply = false;
                    unreadableTakeId = taskId;
                    throw new TypeError('Connection lost after the take committed');
                }
                if (ask?.kind === 'asked') {
                    asks.push(taskId);
                    if (loseAskReply) {
                        loseAskReply = false;
                        throw new TypeError('Connection lost after the Ask committed');
                    }
                }
                return Response.json(taskResource(row));
            }
            if (exactRow) {
                if (exactRow.key === `todo.${unreadableTakeId}`) throw new TypeError('Connection still unavailable for this Task');
                return Response.json(taskResource(exactRow));
            }
            if (path === '/v1/tasks') {
                if (versioned) {
                    const selection = url.searchParams.get('selection');
                    if (selection === null) titleReads++;
                    else lookups++;
                    const ids = selection === null ? null : new Set(
                        (JSON.parse(selection).tasks as { taskId: string }[]).map(({ taskId }) => taskId),
                    );
                    const tasks = [...rows.values()].flatMap(row => {
                        if (!row.key.startsWith('todo.') || row.key === 'todo.index') return [];
                        const taskId = row.key.slice('todo.'.length);
                        return (ids ? ids.has(taskId) : taskId !== unavailableTaskId) ? [taskResource(row)] : [];
                    });
                    const response = Response.json({ tasks, ...(ids && { selectionApplied: true }) });
                    const deliver = selection === null ? undefined : nextLookup;
                    if (deliver) nextLookup = undefined;
                    return deliver ? deliver(response) : response;
                }
                if (url.searchParams.size > 0) lookups++;
                if (url.searchParams.has('selection') && unavailableTaskId) {
                    return Response.json({ selectionApplied: true, tasks: [], unavailableTasks: [{
                        ownerAccountId: 'owner', taskId: unavailableTaskId,
                        error: 'task_content_unavailable', reason: 'task_content_invalid',
                    }] });
                }
                // A Home without selected Task reads uses the existing KV transport.
                return Response.json({ tasks: [] });
            }
            const response = await kv.handleFetch(url, { method, body: body === undefined ? undefined : JSON.stringify(body) });
            if (response && method === 'POST' && path === '/v1/kv') {
                return routeWrite(response);
            }
            return response ?? (route ? createEmptyAccountBootstrapHttpResponse(url.pathname + url.search,
                { method, body: body === undefined ? undefined : JSON.stringify(body) }) : undefined) ?? undefined;
        },
    });
    onTestFinished(served.dispose);
    const offer: Offer = {
        serverId: served.homes.home!.id, sessionId: 'lead', source: { kind: 'plan_run', id: 'run' },
        title: 'Move the project', visible: true,
        tasks: [{ id: 'build', title: 'Build' }, { id: 'review', title: 'Review', blockedBy: ['build'] }],
    };
    return {
        offer,
        switchAccount: (accountId: string) => served.switchAccount('home', accountId),
        taskStore: {
            read: async (key: string) => {
                const row = rows.get(key);
                return row ? { key, version: row.version, value: readPlain(row).v } : { key, value: null, version: -1 };
            },
            list: async () => [...rows.values()].map(row => ({ key: row.key, version: row.version, value: readPlain(row).v })),
            mutate: async (mutations: readonly { key: string; version: number; value: unknown }[]) => {
                const response = await served.fetch(new URL('/v1/kv', serverUrl), {
                    method: 'POST', body: JSON.stringify({ mutations: mutations.map(({ key, version, value }) =>
                        ({ key, version, value: value === null ? null : encodePlain({ t: 'plain', v: value }) })) }),
                });
                return response.json();
            },
        },
        mount: (initialProps = offer) => renderHook(usePlanTaskSave, { initialProps }),
        get lookups() { return lookups; },
        get writes() { return writes; },
        get titleReads() { return titleReads; },
        batches, chatWrites, chatRows, chatLookups, asks, grants,
        refuseGrant: (value: boolean) => { refuseGrant = value; },
        loseNextAskReply: () => { loseAskReply = true; },
        loseNextTakeReply: () => { loseTakeReply = true; },
        restoreTakeRead: () => { unreadableTakeId = undefined; },
        reclaim: (taskId: string) => {
            const row = rows.get(`todo.${taskId}`)!;
            const envelope = readPlain(row);
            delete envelope.v.ask;
            delete envelope.v.owner;
            rows.set(row.key, { ...row, version: row.version + 1, value: encodePlain(envelope) });
        },
        setViewOnly: () => { viewOnly = true; },
        task: (taskId: string) => readPlain(rows.get(`todo.${taskId}`)!).v,
        discuss: (id: string) => { discussionTaskId = id; },
        /** Somebody starts it somewhere else. */
        begin: (id: string, sessionId?: string) => {
            const row = rows.get(`todo.${id}`)!;
            const envelope = readPlain(row);
            const claim = sessionId === undefined ? {} : { claimedAt: 2, attemptBinding: { sessionId } };
            rows.set(row.key, { ...row, version: row.version + 1, value: encodePlain({ ...envelope,
                v: { ...envelope.v, state: 'started', ...claim },
            }) });
        },
        finish: (id: string) => {
            const row = rows.get(`todo.${id}`)!;
            const envelope = readPlain(row);
            rows.set(row.key, { ...row, version: row.version + 1, value: encodePlain({ ...envelope,
                v: { ...envelope.v, state: 'completed', done: true },
            }) });
        },
        editTitle: (id: string, title: string) => {
            const row = rows.get(`todo.${id}`)!;
            const envelope = readPlain(row);
            rows.set(row.key, { ...row, version: row.version + 1, value: encodePlain({ ...envelope, v: { ...envelope.v, title } }) });
        },
        clearVersionBaseline: () => {
            const row = rows.get('todo.index')!;
            const envelope = readPlain(row);
            delete envelope.v.savedPlans;
            rows.set(row.key, { ...row, value: encodePlain(envelope) });
        },
        unfinishedTitlesInOrder: () => {
            const index = rows.get('todo.index');
            const order = index && readPlain(index).v.undoneOrder;
            return Array.isArray(order) ? order.map(id => readPlain(rows.get(`todo.${id}`)!).v.title) : undefined;
        },
        taskIds: () => [...rows.keys()].filter(key => key.startsWith('todo.') && key !== 'todo.index').map(key => key.slice(5)).sort(),
        deleteTask: (id: string) => rows.delete(`todo.${id}`),
        hideTaskContent: (taskId: string) => { unavailableTaskId = taskId; },
        onNextWrite: (deliver: NonNullable<typeof nextWrite>) => { nextWrite = deliver; },
        onNextLookup: (deliver: NonNullable<typeof nextLookup>) => { nextLookup = deliver; },
        pushTaskChange: (cursor: number, taskId = 'elsewhere') => {
            const changes = [{ kind: 'kv' as const, cursor, entityId: 'self', changedAt: cursor,
                hint: { keys: [`todo.${taskId}`, 'todo.index'] } }];
            publishActivePluginCollectionChanges(changes, planSyncActionsFromChanges(changes).kv,
                { serverId: served.homes.home!.id, accountId: 'owner' });
        },
    };
}
