import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATABASE_CONNECTION_RESOURCE_ID_V1 } from '@happier-dev/database-protocol';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import type { PluginAccountCollectionDefinition } from '@happier-dev/plugin-sdk/collections';
import { DatabaseDescriptorV1Schema, DatabaseTargetsListResultV1Schema } from '@happier-dev/plugin-sdk/database';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWorkbenchAccountCollectionFixture, resolveWorkbenchAccountCollectionFixture } from './accountCollections.testkit.js';
import {
    DATABASE_CONNECTION_SAVE_FOR_TEAM_ACTION_LOCAL_ID_V1, DATABASE_CONNECTION_SHARED_SECRET_ID,
    DATABASE_CONNECTION_SHARED_SECRET_PURPOSE, DATABASE_CONNECTION_UNSHARE_ACTION_LOCAL_ID_V1,
} from './actionIdsDatabaseConnections.js';
import { databaseRequestDataActions } from './accountRequestData.js';
import { computerOwnerEngines } from './computerFiles.testkit.js';
import { createMemoryDaemonStorageFixture } from './daemonStorage.testkit.js';
import { databaseConnections } from './databaseConnections.js';
import { plugin } from './manifest.js';
import { savedDatabaseQueries } from './savedQueries.js';

const computer = { machineId: 'theirs', installationId: 'installation' };
const present = { agentCaller: false, authority: 'present_user' } as const;
const scope = { kind: 'machine', serverId: 'home', accountId: 'nora' } as const;
type Request = Readonly<{ actionId?: string; resourceId?: string; input: JsonValue; agentCaller?: boolean; authority?: 'present_user' | 'account_automation' }>;
type SharedRow = Readonly<{ ownerAccountId: string; rowId: string; value: unknown; access: 'view' | 'edit' }>;

/** Nora's encrypted Account in her App, and somebody else's computer that gets only what the App names for a request. */
function accounts() {
    const connections = createWorkbenchAccountCollectionFixture({ definition: databaseConnections, pluginId: plugin.manifest.id }).collection;
    const queries = createWorkbenchAccountCollectionFixture({ definition: savedDatabaseQueries, pluginId: plugin.manifest.id }).collection;
    const shared: SharedRow[] = [];
    const logins = new Map<string, string>();
    const readShared = async ({ ownerAccountId, rowId }: { ownerAccountId: string; rowId: string }) => {
        const row = shared.find(candidate => candidate.ownerAccountId === ownerAccountId && candidate.rowId === rowId);
        if (!row) throw new PluginError({ code: 'collection_unavailable' });
        return { ...row, revision: 1 } as never;
    };
    const sharing = { get: readShared, listGrants: async () => ({ grants: [] }) as never };
    const ofDefinition = <T extends PluginAccountCollectionDefinition>(declared: T, wrap: (collection: typeof connections | typeof queries) => object) => (
        declared.id === databaseConnections.id
            ? resolveWorkbenchAccountCollectionFixture(declared, databaseConnections, { ...connections, ...wrap(connections) })
            : resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, { ...queries, ...wrap(queries) }));
    const account: PluginAccountStorageScope = {
        get kv(): never { throw new Error('Connections and queries are Collection rows'); },
        collection: declared => ofDefinition(declared, collection => ({ sharing: { ...collection.sharing, ...sharing } })),
    };
    const name = (request: Request) => databaseRequestDataActions['request-data'].run(
        databaseRequestDataActions['request-data'].inputSchema.parse({ computer, ...present, ...request }),
        // The App's Account runtime: only the parts this Action can reach.
        { accountScope: { serverId: 'home', accountId: 'nora' }, invokedAtMs: 1, signal: new AbortController().signal,
            services: { storage: { account } } } as unknown as PluginAccountActionContext);
    /** That computer answers the request with what came along, and nothing else. */
    async function onComputer(actionId: string, input: JsonValue, caller: Pick<Request, 'agentCaller' | 'authority'> = present,
        named?: Awaited<ReturnType<typeof name>>) {
        named ??= await name({ actionId, input, ...caller });
        if ('result' in named) return named.result;
        const refuse = async (): Promise<never> => { throw new PluginError({ code: 'plugin_account_storage_unavailable' }); };
        const came = (collectionId: string, rowId: string, ownerAccountId?: string) => (
            named.rows?.some(row => row.collectionId === collectionId && row.rowId === rowId && row.ownerAccountId === ownerAccountId));
        const storage: PluginAccountStorageScope = { get kv(): never { throw new Error('Connections and queries are Collection rows'); },
            collection: declared => ofDefinition(declared, collection => ({
                query: refuse, batch: refuse,
                get: (rowId: string) => came(declared.id, rowId) ? collection.get(rowId) : refuse(),
                sharing: { ...collection.sharing, listGrants: refuse, setGrant: refuse, sharedWithMe: refuse,
                    get: (row: { ownerAccountId: string; rowId: string }) => came(declared.id, row.rowId, row.ownerAccountId) ? readShared(row) : refuse() },
            })) };
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { databaseEngines: computerOwnerEngines,
            logger: { debug() {}, info() {}, warn() {}, error() {}, diagnostic() {} },
            storage: { ...createMemoryDaemonStorageFixture().storage, account: storage },
            secrets: { readSavedSecret: async ref => named.secrets?.includes(ref) ? logins.get(ref)! : await refuse(),
                saveShared: refuse, status: refuse, get: refuse, set: refuse, delete: refuse } } });
        try {
            return await kit.invokeAction(actionId, input, { requesterAccount: { accountId: 'nora' }, chosenMachine: computer, ...present, ...caller });
        } finally {
            await kit.dispose();
        }
    }
    return { connections, queries, shared, logins, name, onComputer };
}

let directory: string;
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'dbw-request-data-')); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

describe('an encrypted person on somebody else’s computer', () => {
    it('connects a database, reads it, lets Agents write, runs a saved query and forgets it', async () => {
        const { connections, logins, onComputer } = accounts();
        const file = join(directory, 'shop.db');
        const seeded = new DatabaseSync(file);
        seeded.exec("CREATE TABLE orders(id INTEGER PRIMARY KEY, item TEXT); INSERT INTO orders VALUES (1, 'tea')");
        seeded.close();
        logins.set('shop-login', `sqlite:${file}`);

        const connected = DatabaseDescriptorV1Schema.parse(await onComputer('targets/connect', { scope, savedSecretRef: 'shop-login', label: 'Shop' }));
        const { target } = connected;
        if (target.kind !== 'connection') throw new Error('Expected a saved connection');
        expect(connected).toMatchObject({ label: 'Shop', placement: computer });
        expect((await connections.get(target.connectionId))?.value.label).toBe('Shop');

        // The catalogue is the App's own answer; this person's Environments can't be listed from there.
        const listed = DatabaseTargetsListResultV1Schema.parse(await onComputer('targets/list', { scope: { kind: 'catalog' } }));
        expect(listed.targets.map(({ label }) => label)).toEqual(['Shop']);
        expect(listed.completeness).toEqual({ complete: false, reason: 'transport_unproven' });

        expect(await onComputer('describe', { operation: 'describe', target })).toMatchObject({ ok: true, descriptor: { label: 'Shop' } });
        expect(await onComputer('access/set', { target, agentAccess: 'readWriteAsk' })).toEqual({ ok: true, agentAccess: 'readWriteAsk' });
        expect(await onComputer('access/read', { target })).toMatchObject({ agentAccess: 'readWriteAsk' });

        const connectionRef = { ownerAccountId: 'nora', connectionId: target.connectionId };
        const saved = await onComputer('queries/save', { label: 'Items', connectionRef, sql: 'select item from orders', parameters: [] }) as Record<string, JsonValue>;
        const savedQuery = { ownerAccountId: 'nora', rowId: saved.rowId!, revision: saved.revision! };
        expect(await onComputer('queries/verify', savedQuery)).toMatchObject({ status: 'verified' });
        // The query names its connection only inside its own row.
        const ran = await onComputer('statement/run', { operation: 'statement.run', mode: 'read', savedQuery, parameters: [] });
        expect(ran).toMatchObject({ ok: true, provenance: { status: 'verified' } });
        expect(JSON.stringify(ran)).toContain('"tea"');

        expect(await onComputer('targets/forget', { target })).toEqual({ ok: true });
        expect(await connections.get(target.connectionId)).toBeNull();
    }, 60_000);

    it('honors approved owner administration while Agent SQL access is None', async () => {
        const { connections, shared, logins, name, onComputer } = accounts();
        const file = join(directory, 'admin.db');
        const seeded = new DatabaseSync(file);
        seeded.exec('CREATE TABLE orders(id INTEGER PRIMARY KEY)');
        seeded.close();
        logins.set('admin-login', `sqlite:${file}`);
        const { target } = DatabaseDescriptorV1Schema.parse(await onComputer('targets/connect', {
            scope, savedSecretRef: 'admin-login', label: 'Shop',
        }));
        if (target.kind !== 'connection') throw new Error('Expected a saved connection');
        await onComputer('access/set', { target, agentAccess: 'none' });
        const record = (await connections.get(target.connectionId))!.value;
        const hers = { kind: 'connection', ownerAccountId: 'olivia', connectionId: 'hers' };
        shared.push({ ownerAccountId: 'olivia', rowId: 'hers', access: 'view',
            value: { ...record, connectionId: 'hers', ownerAccountId: 'olivia', teamReadSecretRef: 'her-read-login' } });
        const approval = { agentCaller: true, authority: 'account_automation' } as const;
        const query = { operation: 'statement.run', target, mode: 'read', statement: { sql: 'select 1', parameters: [] } };
        expect(record.agentAccess).toBe('none');
        await expect(onComputer('statement/run', query, approval)).rejects.toMatchObject({ code: 'database_agent_access_none' });
        await expect(onComputer('access/set', { target, agentAccess: 'read' }, approval)).resolves.toEqual({ ok: true, agentAccess: 'read' });
        await expect(onComputer('statement/run', query, approval)).resolves.toMatchObject({ ok: true });
        await expect(onComputer('access/set', { target, agentAccess: 'none' }, approval)).resolves.toEqual({ ok: true, agentAccess: 'none' });
        await expect(onComputer('access/set', { target: hers, agentAccess: 'read' }, approval)).rejects.toMatchObject({ code: 'database_target_unavailable' });
        await expect(onComputer('targets/forget', { target: hers }, approval)).rejects.toMatchObject({ code: 'database_target_unavailable' });
        await expect(onComputer('targets/forget', { target }, approval)).resolves.toEqual({ ok: true });
        expect(await connections.get(target.connectionId)).toBeNull();

        await connections.put({ ...record, teamReadSecretRef: 'team-login' }, { expectedRevision: 'absent' });
        const row = { collectionId: databaseConnections.id, rowId: target.connectionId };
        await expect(name({ actionId: 'access/set', input: { target, agentAccess: 'read' }, ...approval })).resolves.toEqual({ rows: [row] });
        await expect(name({ actionId: 'targets/forget', input: { target }, ...approval })).resolves.toEqual({
            rows: [row], secrets: ['admin-login', 'team-login'],
        });
    });

    it('names a login only for a request that opens the database, and never for a refused Agent', async () => {
        const { connections, shared, name } = accounts();
        const record = { engine: 'postgresql', label: 'Shop', placement: 'machine', agentAccess: 'none', originMachine: computer, originScope: scope } as const;
        await connections.put({ ...record, connectionId: 'own', ownerAccountId: 'nora', savedSecretRef: 'own-login', teamReadSecretRef: 'team-login' }, { expectedRevision: 'absent' });
        shared.push({ ownerAccountId: 'olivia', rowId: 'hers', access: 'view',
            value: { ...record, connectionId: 'hers', ownerAccountId: 'olivia', savedSecretRef: 'olivia-login', teamReadSecretRef: 'read-only-login' } });
        const own = { kind: 'connection', ownerAccountId: 'nora', connectionId: 'own' };
        const hers = { kind: 'connection', ownerAccountId: 'olivia', connectionId: 'hers' };
        const ownRow = { collectionId: databaseConnections.id, rowId: 'own' };
        const herRow = { collectionId: databaseConnections.id, rowId: 'hers', ownerAccountId: 'olivia' };
        const describeInput = (target: JsonValue) => ({ operation: 'describe', target });

        await expect(name({ resourceId: DATABASE_CONNECTION_RESOURCE_ID_V1, input: describeInput(own) })).resolves.toEqual({ rows: [ownRow], secrets: ['own-login'] });
        await expect(name({ resourceId: DATABASE_CONNECTION_RESOURCE_ID_V1, input: describeInput(hers) })).resolves.toEqual({ rows: [herRow], secrets: ['read-only-login'] });
        // An open page already holds its connection on that computer.
        await expect(name({ actionId: 'describe', input: { ...describeInput(own), subscriptionId: 'open-page' } })).resolves.toEqual({});
        await expect(name({ actionId: 'describe', input: { ...describeInput(hers), subscriptionId: 'open-page' } })).resolves.toEqual({ rows: [herRow] });
        await expect(name({ actionId: 'access/read', input: { target: own } })).resolves.toEqual({ rows: [ownRow] });
        await expect(name({ actionId: 'targets/forget', input: { target: own } })).resolves.toEqual({ rows: [ownRow], secrets: ['own-login', 'team-login'] });
        // Only turning off a Team's own login opens the database.
        await connections.put({ ...record, connectionId: 'unshared', ownerAccountId: 'nora', savedSecretRef: 'own-login' }, { expectedRevision: 'absent' });
        await expect(name({ actionId: 'targets/forget', input: { target: { ...own, connectionId: 'unshared' } } }))
            .resolves.toEqual({ rows: [{ ...ownRow, rowId: 'unshared' }] });
        // This connection runs on another computer, so the asked one refuses it and never gets the login.
        await connections.put({ ...record, connectionId: 'laptop', ownerAccountId: 'nora', savedSecretRef: 'own-login',
            originMachine: { machineId: 'laptop', installationId: 'installation' } }, { expectedRevision: 'absent' });
        await expect(name({ actionId: 'describe', input: describeInput({ ...own, connectionId: 'laptop' }) }))
            .resolves.toEqual({ rows: [{ ...ownRow, rowId: 'laptop' }] });
        // A change the person's own rule refuses ends in their App.
        await connections.put({ ...record, agentAccess: 'read', connectionId: 'reads', ownerAccountId: 'nora', savedSecretRef: 'own-login' }, { expectedRevision: 'absent' });
        const change = (target: JsonValue) => ({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction',
            statements: [{ sql: 'delete from orders', parameters: [] }] });
        await expect(name({ actionId: 'statement/run', input: change({ ...own, connectionId: 'reads' }), agentCaller: true })).rejects.toBeInstanceOf(PluginError);
        await expect(name({ actionId: 'statement/run', input: change(hers) })).rejects.toBeInstanceOf(PluginError);
        await expect(name({ actionId: 'describe', input: describeInput(own), agentCaller: true })).rejects.toMatchObject({ code: 'database_agent_access_none' });
        await expect(name({ actionId: 'describe', input: describeInput({ ...own, connectionId: 'once:1' }) })).resolves.toEqual({});
        await expect(name({ actionId: 'describe', input: 'nonsense' })).resolves.toEqual({});
    });

    it('refuses an Agent’s change on the computer too, by the rule that came along with the yes', async () => {
        const { connections, shared, logins, onComputer } = accounts();
        const file = join(directory, 'rules.db');
        const seeded = new DatabaseSync(file);
        seeded.exec("CREATE TABLE orders(id INTEGER PRIMARY KEY, item TEXT); INSERT INTO orders VALUES (1, 'tea')");
        seeded.close();
        logins.set('login', `sqlite:${file}`);
        const { target } = DatabaseDescriptorV1Schema.parse(await onComputer('targets/connect', { scope, savedSecretRef: 'login', label: 'Shop' }));
        if (target.kind !== 'connection') throw new Error('Expected a saved connection');
        const saved = (await connections.get(target.connectionId))!;
        const change = (connection: JsonValue) => ({ operation: 'statement.run', target: connection, mode: 'write', executionMode: 'transaction',
            statements: [{ sql: 'delete from orders', parameters: [] }] });
        const agent = { agentCaller: true, authority: 'account_automation' } as const;
        const left = () => { const db = new DatabaseSync(file); try { return db.prepare('select count(*) as n from orders').get()?.n; } finally { db.close(); } };
        let { revision } = saved;
        const own = { rows: [{ collectionId: databaseConnections.id, rowId: target.connectionId }], secrets: ['login'] };
        // The App already keeps the login back for these. Here it comes along anyway, so this computer's own check answers.
        for (const [agentAccess, code] of [['none', 'database_agent_access_none'], ['read', 'database_agent_access_read_only']] as const) {
            ({ revision } = await connections.put({ ...saved.value, agentAccess }, { expectedRevision: revision }));
            await expect(onComputer('statement/run', change(target), agent, own)).rejects.toMatchObject({ code });
        }
        shared.push({ ownerAccountId: 'olivia', rowId: 'hers', access: 'view',
            value: { ...saved.value, connectionId: 'hers', ownerAccountId: 'olivia', savedSecretRef: 'login', agentAccess: 'readWriteNoApproval' } });
        await expect(onComputer('statement/run', change({ kind: 'connection', ownerAccountId: 'olivia', connectionId: 'hers' }), agent,
            { rows: [{ collectionId: databaseConnections.id, rowId: 'hers', ownerAccountId: 'olivia' }], secrets: ['login'] })).rejects.toMatchObject({ code: 'database_not_an_editor' });
        expect(left()).toBe(1);

        await connections.put({ ...saved.value, agentAccess: 'readWriteAsk' }, { expectedRevision: revision });
        const ran = await onComputer('statement/run', change(target), agent);
        expect(ran, JSON.stringify(ran)).toMatchObject({ ok: true });
        expect(left()).toBe(0);
    }, 60_000);

    it('requires Account storage on the computer to share a personal login or stop sharing without a Team login', async () => {
        const { connections, onComputer } = accounts();
        const target = { ownerAccountId: 'nora', connectionId: 'personal-login' };
        const saved = await connections.put({ ...target, engine: 'postgresql', label: 'Shop',
            placement: 'machine', agentAccess: 'none', originMachine: computer, originScope: scope,
            savedSecretRef: 'own-login' }, { expectedRevision: 'absent' });
        await expect(onComputer(DATABASE_CONNECTION_SAVE_FOR_TEAM_ACTION_LOCAL_ID_V1, {
            target, id: DATABASE_CONNECTION_SHARED_SECRET_ID, purpose: DATABASE_CONNECTION_SHARED_SECRET_PURPOSE,
            audience: { teamGrants: ['analytics'] },
        })).rejects.toMatchObject({ code: 'plugin_account_storage_unavailable' });
        await expect(onComputer(DATABASE_CONNECTION_UNSHARE_ACTION_LOCAL_ID_V1, { target }))
            .rejects.toMatchObject({ code: 'plugin_account_storage_unavailable' });
        expect(await connections.get(target.connectionId)).toEqual(saved);
    });

    it('is asked for exactly the declared work', () => {
        const { requestDataFor } = databaseRequestDataActions['request-data'].execution;
        const { actions, resources } = plugin.manifest.contributes;
        expect(actions?.map(({ id }) => id)).toEqual(expect.arrayContaining([...requestDataFor.actions]));
        expect(resources?.map(({ id }) => id)).toEqual(expect.arrayContaining([...requestDataFor.resources]));
    });
});
