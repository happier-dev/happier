import { DATABASE_ACCOUNT_STORAGE_ACCESS_ID } from './storageAccess.js';
import { isDeepStrictEqual } from 'node:util';
import { createCanonicalJsonSigningInput, isRecord, PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { requirePluginCollectionBatchWrites, type PluginAccountCollectionForDefinition } from '@happier-dev/plugin-sdk/collections';
import type { StorageScopeService, StorageService } from '@happier-dev/plugin-sdk/storage';
import type { PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';
import { defineProtocolNumber, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import {
    DatabaseAgentAccessV1Schema, DatabaseEngineIdV1Schema, DatabaseManualTargetV1Schema,
    type DatabaseAgentAccessV1, type DatabaseEngineIdV1, type DatabaseManualTargetV1, type DatabaseTargetsListInputV1,
} from '@happier-dev/plugin-sdk/database';
import { databaseConnectionId, requireDatabaseConnectionCollection, type databaseConnections } from './databaseConnections.js';

export type DatabaseManualIdentity = Required<Pick<PluginInvocationContext, 'requesterAccount' | 'chosenMachine'>>;
export type DatabaseManualScope = Extract<DatabaseTargetsListInputV1['scope'], { kind: 'worktree' }>;

type ManualRecord = Readonly<{
    target: DatabaseManualTargetV1; label: string; engine: DatabaseEngineIdV1; agentAccess: DatabaseAgentAccessV1;
}>;
const manualTargetsPrefix = 'manual-targets/v1/';

function parseRecord(value: unknown): ManualRecord | undefined {
    if (!isRecord(value) || typeof value.label !== 'string') return;
    const target = DatabaseManualTargetV1Schema.safeParse(value.target);
    const engine = DatabaseEngineIdV1Schema.safeParse(value.engine);
    const agentAccess = DatabaseAgentAccessV1Schema.safeParse(value.agentAccess);
    if (target.success && engine.success && agentAccess.success) {
        return { target: target.data, label: value.label, engine: engine.data, agentAccess: agentAccess.data };
    }
}

function targetScope(target: DatabaseManualTargetV1): DatabaseManualScope {
    return { kind: 'worktree', accountId: target.accountId, installationId: target.installationId, projectKey: target.projectKey, workspace: target.workspace };
}

function scopePrefix(scope: DatabaseManualScope): string {
    return `${manualTargetsPrefix}${encodeURIComponent(createCanonicalJsonSigningInput(scope))}/`;
}

function targetKey(target: DatabaseManualTargetV1): string {
    return `${scopePrefix(targetScope(target))}${encodeURIComponent(target.savedSecretId)}`;
}

export async function migrateManualDatabaseTargets(options: Readonly<{
    storage: Pick<StorageScopeService, 'list' | 'get' | 'delete'> & Partial<Pick<StorageService['daemon'], 'getMany'>>;
    collection: Pick<PluginAccountCollectionForDefinition<typeof databaseConnections>, 'get' | 'put'>
        & Partial<Pick<PluginAccountCollectionForDefinition<typeof databaseConnections>, 'batch'>>;
    identity: DatabaseManualIdentity;
    signal?: AbortSignal;
}>): Promise<Readonly<{ migrated: number }>> {
    const { collection, identity, signal, storage } = options;
    const ownerAccountId = identity.requesterAccount.accountId;
    let cursor: string | undefined;
    let migrated = 0;
    do {
        const page = await storage.list({ prefix: manualTargetsPrefix, cursor, signal });
        const pageValues = page.items.length > 0
            ? storage.getMany
                ? await storage.getMany(page.items.map(({ key }) => key), { signal })
                : await Promise.all(page.items.map(({ key }) => storage.get(key, { signal })))
            : undefined;
        const eligible: Array<Readonly<{
            key: string;
            connectionId: string;
            value: Readonly<{
                connectionId: string;
                ownerAccountId: string;
                label: string;
                engine: DatabaseEngineIdV1;
                agentAccess: DatabaseAgentAccessV1;
                savedSecretRef: string;
                placement: 'machine';
                projectKey: string;
                originScope: DatabaseManualScope;
            }>;
        }>> = [];
        for (let index = 0; index < page.items.length; index += 1) {
            const { key } = page.items[index]!;
            const raw = pageValues?.[index] ?? null;
            if (raw === null) continue;
            const record = parseRecord(raw);
            if (!record || targetKey(record.target) !== key) {
                throw new PluginError({ code: 'database_manual_target_migration_record_invalid' });
            }
            const { target } = record;
            const machine = target.workspace.kind === 'managed' ? target.workspace.controller : target.workspace;
            if (target.accountId !== ownerAccountId || target.installationId !== identity.chosenMachine.installationId
                || machine.machineId !== identity.chosenMachine.machineId) continue;
            // The original durable key identifies the association across a retry of the move.
            const scope = targetScope(target);
            const connectionId = databaseConnectionId(scope, target.savedSecretId);
            eligible.push({
                key,
                connectionId,
                value: {
                    connectionId, ownerAccountId, label: record.label, engine: record.engine,
                    agentAccess: record.agentAccess, savedSecretRef: target.savedSecretId, placement: 'machine' as const,
                    projectKey: target.projectKey, originScope: scope,
                },
            });
        }
        if (eligible.length > 0) {
            const collectionBatch = eligible.length > 1 ? collection.batch : undefined;
            if (typeof collectionBatch === 'function') {
                const batch = async (rows: typeof eligible) => await collectionBatch.call(
                    collection,
                    rows.map(({ value }) => ({ kind: 'put' as const, value, expectedRevision: 'absent' as const })),
                    { signal },
                );
                const writes = (rows: typeof eligible) => rows.map(({ connectionId }) => ({ rowId: connectionId, deleted: false }));
                const result = await batch(eligible);
                if (result.status === 'conflict') {
                    // A previous move may have committed the destination before removing its source.
                    const sourcesById = new Map(eligible.map(({ connectionId, value }) => [connectionId, value]));
                    const confirmed = await Promise.all(result.conflicts.map(async ({ rowId }) => {
                        const retained = await collection.get(rowId, { signal });
                        return isDeepStrictEqual(retained?.value, sourcesById.get(rowId)) && retained !== null;
                    }));
                    if (confirmed.includes(false)) requirePluginCollectionBatchWrites(result, writes(eligible));
                    const existing = new Set(result.conflicts.map(({ rowId }) => rowId));
                    const missing = eligible.filter(({ connectionId }) => !existing.has(connectionId));
                    if (missing.length > 0) requirePluginCollectionBatchWrites(await batch(missing), writes(missing));
                } else {
                    requirePluginCollectionBatchWrites(result, writes(eligible));
                }
                const deleteOutcomes = await Promise.allSettled(
                    eligible.map(({ key }) => storage.delete(key, { signal })),
                );
                for (const outcome of deleteOutcomes) {
                    if (outcome.status === 'rejected') throw outcome.reason;
                }
            } else {
                const outcomes = await Promise.allSettled(eligible.map(async ({ key, connectionId, value }) => {
                    try {
                        await collection.put(value, { expectedRevision: 'absent', signal });
                    } catch (error) {
                        if (!isPluginError(error) || error.code !== 'plugin_collection_conflict') throw error;
                        const retained = await collection.get(connectionId, { signal });
                        if (!isDeepStrictEqual(retained?.value, value)) throw error;
                    }
                    await storage.delete(key, { signal });
                }));
                for (const outcome of outcomes) {
                    if (outcome.status === 'rejected') throw outcome.reason;
                }
            }
            migrated += eligible.length;
        }
        cursor = page.nextCursor;
    } while (cursor);
    return { migrated };
}

export const migrateManualDatabaseTargetsAction = {
    changesAccount: true,
    hostAccess: [DATABASE_ACCOUNT_STORAGE_ACCESS_ID],
    title: { key: 'plugins.database.actions.connections.migrate', fallback: 'Migrate saved database connections' }, dangerLevel: 'writesRemote',
    confirmation: { title: 'Migrate saved database connections?', body: 'Move your saved associations on this Machine into your Account.' },
    execution: { target: 'daemon' }, scopes: ['global'], surfaces: ['ui', 'cli', 'plugin', 'agent', 'mcp'],
    inputSchema: defineProtocolObject({}, { policy: 'closed' }),
    resultSchema: defineProtocolObject({ migrated: defineProtocolNumber({ integer: true, minimum: 0 }) }, { policy: 'closed' }),
    async run(_input: JsonValue, context: PluginInvocationContext) {
        const { requesterAccount, chosenMachine, services, signal } = context;
        if (!requesterAccount || !chosenMachine) throw new PluginError({ code: 'database_target_unavailable' });
        return migrateManualDatabaseTargets({ storage: services.storage.daemon, collection: requireDatabaseConnectionCollection(context),
            identity: { requesterAccount, chosenMachine }, signal });
    },
} satisfies PluginActionDefinition;
