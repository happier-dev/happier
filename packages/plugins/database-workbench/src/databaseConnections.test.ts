import { createWorkbenchAccountCollectionFixture, resolveWorkbenchAccountCollectionFixture } from './accountCollections.testkit.js';
import { describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { TLSSocket } from 'node:tls';
import { promisify } from 'node:util';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1, DATABASE_TARGETS_CONNECT_ACTION_ID_V1, DATABASE_TARGETS_FORGET_ACTION_ID_V1, databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { DatabaseDescriptorV1Schema } from '@happier-dev/plugin-sdk/database';
import type { DatabaseEnginesServiceV1, PluginServices } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/plugin-sdk/protocol';
import {
    DATABASE_CONNECTION_PERSONAL_SECRET_ACTION_LOCAL_ID_V1, DATABASE_CONNECTION_SAVE_FOR_TEAM_ACTION_LOCAL_ID_V1,
    DATABASE_CONNECTION_SHARE_READ_ONLY_ACTION_LOCAL_ID_V1, DATABASE_CONNECTION_SHARED_SECRET_ID, DATABASE_CONNECTION_SHARED_SECRET_PURPOSE,
} from './actionIdsDatabaseConnections.js';
import { databaseConnections, listDatabaseConnectionDescriptors, listDatabaseConnectionPage, resolveConnection } from './databaseConnections.js';
import { createMemoryDaemonStorageFixture } from './daemonStorage.testkit.js';
import { plugin } from './manifest.js';
import { computerOwnerEngines } from './computerFiles.testkit.js';

describe('the database connection catalog', () => {
    it('loads one owner and project page in a single indexed query without row reads', async () => {
        const { collection } = createWorkbenchAccountCollectionFixture({
            definition: databaseConnections,
            pluginId: 'happier.database',
        });
        const base = {
            label: 'Database',
            engine: 'sqlite',
            placement: 'machine',
            agentAccess: 'read',
            savedSecretRef: 'secret-ref',
        } as const;
        const projectConnections = ['a', 'b', 'c'];
        for (const connectionId of projectConnections) {
            await collection.put({ ...base, ownerAccountId: 'owner', connectionId, projectKey: 'project' }, { expectedRevision: 'absent' });
        }
        await collection.put({ ...base, ownerAccountId: 'owner', connectionId: 'other-project', projectKey: 'elsewhere' }, { expectedRevision: 'absent' });
        await collection.put({ ...base, ownerAccountId: 'other', connectionId: 'other-owner', projectKey: 'project' }, { expectedRevision: 'absent' });
        await collection.put({ ...base, ownerAccountId: 'owner', connectionId: 'account-wide' }, { expectedRevision: 'absent' });
        const boundary = { ...collection, query: vi.fn(collection.query), get: vi.fn(collection.get) };
        const signal = new AbortController().signal;

        const page = await listDatabaseConnectionPage(boundary, {
            audience: { kind: 'account', ownerAccountId: 'owner' },
            projectKey: 'project',
        }, signal);

        expect(page.rows.map(row => row.value.connectionId)).toEqual(projectConnections);
        expect(boundary.query).toHaveBeenCalledTimes(1);
        expect(boundary.get).not.toHaveBeenCalled();
    });
});

it('projects the connection name and engine with its existing value-free login reference', async () => {
    const { collection } = createWorkbenchAccountCollectionFixture({ definition: databaseConnections, pluginId: plugin.manifest.id });
    const ref = { ownerAccountId: 'owner', connectionId: 'reports-db' };
    const savedSecretRef = formatSharedSavedSecretRefV1('reports-login');
    await collection.put({ ...ref, label: 'Reports', engine: 'postgresql', savedSecretRef,
        placement: 'machine', agentAccess: 'read' }, { expectedRevision: 'absent' });
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { databaseEngines: computerOwnerEngines,
        storage: { ...createMemoryDaemonStorageFixture().storage, account: {
            get kv(): never { throw new Error('Connection references come from the Connection collection'); },
            collection: declared => resolveWorkbenchAccountCollectionFixture(declared, databaseConnections, { ...collection, sharing: {
                ...collection.sharing, listGrants: async () => ({ ownerAccountId: ref.ownerAccountId, access: 'owner', grants: [
                    { principal: { kind: 'team', teamId: 'analytics' }, accessLevel: 'view', createdAt: 1, updatedAt: 1 },
                ] }) as never,
            } }),
        } },
    } });
    try {
        await expect(kit.invokeAction(DATABASE_CONNECTION_PERSONAL_SECRET_ACTION_LOCAL_ID_V1, ref, {
            requesterAccount: { accountId: ref.ownerAccountId },
        })).resolves.toEqual({ label: 'Reports', engine: 'postgresql', sharedSecretRef: savedSecretRef, teamIds: ['analytics'] });
    } finally {
        await kit.dispose();
    }
});

it.each([
    { name: 'refuses the saved login', reply: true, code: 'database_connection_refused', nativeErrorCode: '28P01', guidance: 'check the connection’s login' },
    { name: 'cuts the connection during login', reply: false, code: 'database_target_unavailable', nativeErrorCode: undefined, guidance: 'Check that the database is running and reachable' },
])('explains what to check when PostgreSQL $name', async ({ reply, code, nativeErrorCode, guidance }) => {
    const { collection } = createWorkbenchAccountCollectionFixture({ definition: databaseConnections, pluginId: plugin.manifest.id });
    const target = { kind: 'connection', ownerAccountId: 'alice', connectionId: 'shop' } as const;
    const chosenMachine = { machineId: 'laptop', installationId: 'installation' };
    await collection.put({ connectionId: target.connectionId, ownerAccountId: target.ownerAccountId,
        savedSecretRef: 'shop-login', agentAccess: 'none', label: 'Shop', engine: 'postgresql', placement: 'machine',
        originMachine: chosenMachine, originScope: { kind: 'machine', serverId: 'home', accountId: target.ownerAccountId } },
    { expectedRevision: 'absent' });
    const accountStorage: PluginAccountStorageScope = {
        get kv(): never { throw new Error('Connections are stored in their Collection'); },
        collection: (declared) => resolveWorkbenchAccountCollectionFixture(declared, databaseConnections, collection),
    };
    const refusal = Buffer.from('SFATAL\0VFATAL\0C28P01\0Mlogin refused\0\0');
    const header = Buffer.alloc(5);
    header.write('E');
    header.writeUInt32BE(refusal.length + 4, 1);
    const server = createServer(socket => {
        socket.on('error', () => {});
        socket.once('data', () => {
            if (reply) socket.end(Buffer.concat([header, refusal]));
            else socket.end();
        });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
        await expect(resolveConnection(target, 'read', {
            requesterAccount: { accountId: target.ownerAccountId }, chosenMachine, agentCaller: false, authority: 'present_user',
            signal: new AbortController().signal, databaseEngines: computerOwnerEngines, accountStorage,
            secrets: { async readSavedSecret(ref) {
                if (ref !== 'shop-login') throw new Error('Unknown Saved Secret');
                return `postgresql://writer:old@127.0.0.1:${(server.address() as AddressInfo).port}/shop?sslmode=disable`;
            } },
        }))
            .rejects.toMatchObject({ code, message: expect.stringContaining(guidance),
                data: { failureCause: { phase: 'database.connection.open', ...(nativeErrorCode === undefined ? {} : { nativeErrorCode }) } } });
    } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
    }
});

/** A PostgreSQL server whose self-generated certificate names only its private host, as on Railway's public proxy. */
async function startUnverifiablePostgresql(password: string) {
    const directory = await mkdtemp(join(tmpdir(), 'dbw-provider-endpoint-'));
    await promisify(execFile)('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(directory, 'server.key'),
        '-out', join(directory, 'server.crt'), '-days', '1', '-subj', '/CN=postgres.railway.internal']);
    const tls = { key: readFileSync(join(directory, 'server.key')), cert: readFileSync(join(directory, 'server.crt')) };
    const observed = { encryptedLogins: 0, plaintextLogins: 0 };
    const sockets = new Set<Socket>();
    const packet = (kind: string, value: Buffer) => {
        const header = Buffer.alloc(5);
        header.write(kind);
        header.writeUInt32BE(value.length + 4, 1);
        return Buffer.concat([header, value]);
    };
    const server = createServer(socket => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
        socket.on('error', () => {});
        socket.once('data', request => {
            if (!Buffer.isBuffer(request) || request.length !== 8 || request.readUInt32BE(4) !== 80877103) {
                observed.plaintextLogins++;
                return socket.destroy();
            }
            socket.write('S');
            const secure = new TLSSocket(socket, { isServer: true, ...tls });
            secure.on('error', () => socket.destroy());
            secure.once('data', () => {
                secure.write(packet('R', Buffer.from([0, 0, 0, 3])));
                secure.once('data', login => {
                    if (!Buffer.isBuffer(login) || login[0] !== 112 || login.subarray(5).toString() !== `${password}\0`) return socket.destroy();
                    observed.encryptedLogins++;
                    secure.write(Buffer.concat([packet('R', Buffer.alloc(4)),
                        packet('S', Buffer.from('server_version\x0018.7\x00')),
                        packet('S', Buffer.from('standard_conforming_strings\x00on\x00')), packet('Z', Buffer.from('I'))]));
                    secure.once('data', () => secure.end());
                });
            });
        });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return { port: (server.address() as AddressInfo).port, observed, async close() {
        for (const socket of sockets) socket.destroy();
        await new Promise<void>(resolve => server.close(() => resolve()));
        await rm(directory, { recursive: true, force: true });
    } };
}

it.skipIf(!existsSync('/usr/bin/openssl'))('saves and reopens a provider-derived connection with the provider-declared TLS trust (D44)', async () => {
    const password = 'provider-login-secret';
    const server = await startUnverifiablePostgresql(password);
    const { collection } = createWorkbenchAccountCollectionFixture({ definition: databaseConnections, pluginId: plugin.manifest.id });
    const target = { kind: 'managed_deployment',
        environment: { serverId: 'server', environmentId: 'environment', projectSourceId: 'project-source' },
        targetLinkId: 'railway-link', contribution: { pluginId: 'happier.deployment-railway', contributionId: 'postgres' },
        platformProjectId: 'railway-project', branchId: 'production', database: 'railway' } as const;
    // The provider declares its public endpoint encrypted but not verifiable; the person's saved login names the same address.
    const endpoint = { connectionString: `postgresql://127.0.0.1:${server.port}/railway`, trust: 'encrypted_unverified' } as const;
    const savedSecretRef = 'railway-login';
    const login = `postgresql://writer:${password}@127.0.0.1:${server.port}/railway`;
    const captureConnectionEndpoint = vi.fn(async (_selected: unknown) => endpoint);
    const unexpected = async (): Promise<never> => { throw new Error('A provider-derived connection only captures its declared endpoint'); };
    const secrets = { async readSavedSecret(ref: string) {
        if (ref !== savedSecretRef) throw new Error('Unknown Saved Secret');
        return login;
    }, saveShared: unexpected, status: unexpected, get: unexpected, set: unexpected, delete: unexpected };
    const accountStorage = {
        get kv(): never { throw new Error('Connections are stored in their Collection'); },
        collection: (declared: typeof databaseConnections) => resolveWorkbenchAccountCollectionFixture(declared, databaseConnections, collection),
    };
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { databaseEngines: computerOwnerEngines,
        storage: { ...createMemoryDaemonStorageFixture().storage, account: accountStorage as never }, secrets,
        deploymentDatabases: { captureConnectionEndpoint, listTargets: unexpected, resolve: unexpected, admit: unexpected,
            attachReadAccess: unexpected, createReadAccess: unexpected },
    } });
    const invocation = { requesterAccount: { accountId: 'alice' }, chosenMachine: { machineId: 'machine', installationId: 'installation' },
        agentCaller: false, authority: 'present_user' as const };
    const scope = { kind: 'worktree', accountId: 'alice', installationId: 'installation', projectKey: 'project',
        workspace: { serverId: 'server', machineId: 'machine', workspaceId: 'workspace', rootPath: '/project' } } as const;
    try {
        const result = await kit.invokeAction(databaseActionLocalIdV1(DATABASE_TARGETS_CONNECT_ACTION_ID_V1),
            { scope, savedSecretRef, label: 'Railway', target }, invocation).catch((error: unknown) => error);
        expect(result).toMatchObject({ engine: 'postgresql', endpointTrust: 'encrypted_unverified' });
        const connected = DatabaseDescriptorV1Schema.parse(result);
        expect(server.observed).toEqual({ encryptedLogins: 1, plaintextLogins: 0 });
        if (connected.target.kind !== 'connection') throw new Error('Expected a Saved Connection');
        const row = await collection.get(connected.target.connectionId);
        expect(row?.value.providerEndpoint).toEqual(endpoint);
        expect(JSON.stringify(row)).not.toContain(password);

        // A hard reopen reads the stored declaration, not the URL: the same unverifiable server is reached over TLS again.
        const reopened = await resolveConnection(connected.target, 'read', { ...invocation, accountStorage: accountStorage as never,
            secrets, signal: new AbortController().signal });
        try {
            expect(reopened.descriptor).toMatchObject({ endpointTrust: 'encrypted_unverified', engineVersion: '18.7' });
            expect(server.observed).toEqual({ encryptedLogins: 2, plaintextLogins: 0 });
        } finally { await reopened.connection.close(); }
        expect(captureConnectionEndpoint.mock.calls).toEqual([[target]]);
    } finally {
        await kit.dispose();
        await server.close();
    }
}, 120_000);

it('connects a database on the chosen Machine without a checkout, named after itself', async () => {
    const { collection } = createWorkbenchAccountCollectionFixture({ definition: databaseConnections, pluginId: plugin.manifest.id });
    const directory = await mkdtemp(join(tmpdir(), 'dbw-machine-connect-'));
    const file = join(directory, 'shop.db');
    const unexpected = async (): Promise<never> => { throw new Error('Connecting only reads the Saved Secret'); };
    const readSavedSecret = vi.fn(async () => `sqlite:${file}`);
    const secrets = { readSavedSecret, saveShared: unexpected, status: unexpected,
        get: unexpected, set: unexpected, delete: unexpected };
    const accountStorage = {
        get kv(): never { throw new Error('Connections are stored in their Collection'); },
        collection: (declared: typeof databaseConnections) => resolveWorkbenchAccountCollectionFixture(declared, databaseConnections, collection),
    } as never;
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { databaseEngines: computerOwnerEngines,
        storage: { ...createMemoryDaemonStorageFixture().storage, account: accountStorage }, secrets } });
    const invocation = { requesterAccount: { accountId: 'alice' }, chosenMachine: { serverIdentityId: 'home', machineId: 'laptop', installationId: 'installation' },
        agentCaller: false, authority: 'present_user' as const };
    try {
        new DatabaseSync(file).close();
        const scope = { kind: 'machine', serverId: 'my-local-profile', accountId: 'alice' } as const;
        const connect = (accountId: string) => kit.invokeAction(databaseActionLocalIdV1(DATABASE_TARGETS_CONNECT_ACTION_ID_V1),
            { scope: { ...scope, accountId }, savedSecretRef: 'shop-login' }, invocation);
        const connected = DatabaseDescriptorV1Schema.parse(await connect('alice'));
        expect(connected).toMatchObject({ label: 'sqlite', engine: 'sqlite',
            placement: { serverId: 'home', accountId: 'alice', machineId: 'laptop', installationId: 'installation' } });
        if (connected.target.kind !== 'connection') throw new Error('Expected a saved connection');
        expect((await collection.get(connected.target.connectionId))?.value.originScope).toEqual({ ...scope, serverId: 'home' });
        // Reopening reads the stored connection, on that Machine only.
        const reopen = (machineId: string, databaseEngines: DatabaseEnginesServiceV1 | undefined = computerOwnerEngines) => resolveConnection(connected.target, 'read', {
            ...invocation, chosenMachine: { machineId, installationId: 'installation' }, databaseEngines,
            accountStorage, secrets, signal: new AbortController().signal });
        const reopened = await reopen('laptop');
        await reopened.connection.close();
        expect(reopened.descriptor.placement.machineId).toBe('laptop');
        await expect(reopen('laptop', { ...computerOwnerEngines, mayUseComputerFiles: async () => false }))
            .rejects.toMatchObject({ code: 'database_shared_computer_refused' });
        const run = (machineId: string, installationId: string, agentCaller: boolean) => kit.invokeAction(
            databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1), {
                operation: 'statement.run', target: connected.target, mode: 'read', statement: { sql: 'SELECT 1', parameters: [] },
            }, { ...invocation, agentCaller, ...(agentCaller ? { sessionId: 'database-session' } : {}),
                chosenMachine: { machineId, installationId } });
        await expect(run('laptop', 'installation', false)).resolves.toMatchObject({ ok: true });
        readSavedSecret.mockClear();
        await expect(run('desktop', 'desktop-installation', false)).rejects.toMatchObject({
            code: 'database_connection_wrong_machine',
            data: { effectAttempted: false },
        });
        await expect(run('laptop', 'old-installation', false)).rejects.toMatchObject({
            code: 'database_connection_wrong_installation',
            data: { effectAttempted: false },
        });
        await expect(run('desktop', 'desktop-installation', true)).rejects.toMatchObject({
            code: 'database_connection_wrong_machine',
            message: 'This database is saved on another computer. The Session must run there.',
            details: { machineId: 'laptop' },
        });
        expect(readSavedSecret).not.toHaveBeenCalled();
        await expect(connect('bob')).rejects.toMatchObject({ code: 'database_target_unavailable' });
    } finally {
        await kit.dispose();
        await rm(directory, { recursive: true, force: true });
    }
});

describe('a connection that is already shared with a Team', () => {
    const ownerLogin = formatSharedSavedSecretRefV1('owner-login');
    const teamLogin = formatSharedSavedSecretRefV1('team-login');
    /** Home owns grants and shared Saved Secrets; both are recorded here. No database is contacted unless a test connects again. */
    async function sharedConnection(directory: string, teamReadSecretRef?: string) {
        const { collection } = createWorkbenchAccountCollectionFixture({ definition: databaseConnections, pluginId: plugin.manifest.id });
        const file = join(directory, 'shop.db');
        new DatabaseSync(file).close();
        const teams = ['shop'];
        const boundary = { ...collection, sharing: { ...collection.sharing,
            async listGrants() { return { grants: teams.map(teamId => ({ principal: { kind: 'team' as const, teamId } })) } as never; },
            async setGrant(_rowId: string, grant: { principal: { kind: string; teamId?: string } }) {
                teams.push(grant.principal.teamId!);
                return { changed: true };
            } } };
        const accountStorage = {
            get kv(): never { throw new Error('Connections are stored in their Collection'); },
            collection: (declared: typeof databaseConnections) => resolveWorkbenchAccountCollectionFixture(declared, databaseConnections, boundary),
        } as never;
        const saved = new Map([[ownerLogin, { value: `sqlite:${file}`, teams: [] as readonly string[] }],
            [teamLogin, { value: 'postgresql://team_reader:synthetic@example.invalid/shop', teams: ['shop'] }]]);
        const unexpected = async (): Promise<never> => { throw new Error('Unexpected Saved Secret operation'); };
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { databaseEngines: computerOwnerEngines,
            storage: { ...createMemoryDaemonStorageFixture().storage, account: accountStorage },
            secrets: {
                readSavedSecret: async ref => saved.get(ref)!.value,
                async saveShared(_id, { bytes, audience }) {
                    const ref = formatSharedSavedSecretRefV1(`saved-${saved.size}`);
                    saved.set(ref, { value: new TextDecoder().decode(bytes), teams: audience.teamGrants ?? [] });
                    return { ref, resourceRevision: 1 };
                },
                status: unexpected, get: unexpected, set: unexpected, delete: unexpected,
            } } });
        const invocation = { requesterAccount: { accountId: 'olivia' }, chosenMachine: { machineId: 'laptop', installationId: 'installation', serverIdentityId: 'home' },
            agentCaller: false, authority: 'present_user' as const };
        const connect = () => kit.invokeAction(databaseActionLocalIdV1(DATABASE_TARGETS_CONNECT_ACTION_ID_V1),
            { scope: { kind: 'machine', serverId: 'home', accountId: 'olivia' }, savedSecretRef: ownerLogin }, invocation);
        const { target } = DatabaseDescriptorV1Schema.parse(await connect());
        if (target.kind !== 'connection') throw new Error('Expected a saved connection');
        const { connectionId } = target;
        const row = (await collection.get(connectionId))!;
        if (teamReadSecretRef) await collection.put({ ...row.value, teamReadSecretRef }, { expectedRevision: row.revision });
        const share = (action: string, teamGrants: readonly string[]) => kit.invokeAction(action, {
            target: { ownerAccountId: 'olivia', connectionId }, id: DATABASE_CONNECTION_SHARED_SECRET_ID,
            purpose: DATABASE_CONNECTION_SHARED_SECRET_PURPOSE, audience: { teamGrants: [...teamGrants] },
        }, invocation);
        const forget = () => kit.invokeAction(databaseActionLocalIdV1(DATABASE_TARGETS_FORGET_ACTION_ID_V1),
            { target: { kind: 'connection', ownerAccountId: 'olivia', connectionId } }, invocation);
        return { kit, saved, teams, connect, forget, share, read: async () => (await collection.get(connectionId))!.value };
    }

    it('connects a removed database again with the same login', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'dbw-removed-again-'));
        const world = await sharedConnection(directory);
        try {
            const before = await world.read();
            await world.forget();
            await world.connect();
            expect(await world.read()).toEqual(before);
        } finally {
            await world.kit.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('keeps the login the Team reads with when its owner connects the same database again', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'dbw-shared-again-'));
        const world = await sharedConnection(directory, teamLogin);
        try {
            await world.connect();
            expect((await world.read()).teamReadSecretRef).toBe(teamLogin);
        } finally {
            await world.kit.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('keeps the owner’s shared login while a Team reads with it, and takes the chosen one again afterwards', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'dbw-shared-own-'));
        const world = await sharedConnection(directory);
        try {
            await world.share(DATABASE_CONNECTION_SAVE_FOR_TEAM_ACTION_LOCAL_ID_V1, ['shop']);
            const { savedSecretRef } = await world.read();
            expect(savedSecretRef).not.toBe(ownerLogin);
            await world.connect();
            expect((await world.read()).savedSecretRef).toBe(savedSecretRef);
            world.teams.length = 0;
            await world.connect();
            expect((await world.read()).savedSecretRef).toBe(ownerLogin);
        } finally {
            await world.kit.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('gives a login that Stop sharing could not turn off to no other Team', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'dbw-left-login-'));
        const world = await sharedConnection(directory, teamLogin);
        try {
            world.teams.length = 0;
            const before = await world.read();
            await expect(world.share(DATABASE_CONNECTION_SHARE_READ_ONLY_ACTION_LOCAL_ID_V1, ['support']))
                .rejects.toMatchObject({ code: 'database_connection_already_shared' });
            expect(await world.read()).toEqual(before);
            expect(world.teams).toEqual([]);
        } finally {
            await world.kit.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it.each([
        ['the read-only login', DATABASE_CONNECTION_SHARE_READ_ONLY_ACTION_LOCAL_ID_V1, teamLogin],
        ['the owner’s login', DATABASE_CONNECTION_SAVE_FOR_TEAM_ACTION_LOCAL_ID_V1, undefined],
    ])('gives %s to a second Team and leaves the first Team reading', async (_name, action, teamReadSecretRef) => {
        const directory = await mkdtemp(join(tmpdir(), 'dbw-second-team-'));
        const world = await sharedConnection(directory, teamReadSecretRef);
        try {
            const before = await world.read();
            // A share that leaves out a Team would take the login away from people who still see the connection.
            await expect(world.share(action, ['support'])).rejects.toMatchObject({
                code: 'database_connection_already_shared', details: { teamIds: ['shop'] } });
            expect(await world.read()).toEqual(before);

            await expect(world.share(action, ['shop', 'support'])).resolves.toEqual({ ok: true });
            const after = await world.read();
            const ref = after.teamReadSecretRef ?? after.savedSecretRef;
            expect(world.saved.get(ref)).toEqual({ value: world.saved.get(teamReadSecretRef ?? ownerLogin)!.value, teams: ['shop', 'support'] });
            expect(world.teams).toEqual(['shop', 'support']);
        } finally {
            await world.kit.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });
});

it('opens a connection shared with a teammate on the teammate’s own Machine', async () => {
    const { collection } = createWorkbenchAccountCollectionFixture({ definition: databaseConnections, pluginId: plugin.manifest.id });
    const directory = await mkdtemp(join(tmpdir(), 'dbw-team-connection-'));
    const file = join(directory, 'shop.db');
    const target = { kind: 'connection' as const, ownerAccountId: 'olivia', connectionId: 'shop' };
    const ownerSecretRef = formatSharedSavedSecretRefV1('owner-login');
    const teamReadSecretRef = formatSharedSavedSecretRefV1('team-login');
    await collection.put({ connectionId: 'shop', ownerAccountId: 'olivia', savedSecretRef: ownerSecretRef, teamReadSecretRef,
        agentAccess: 'read', label: 'Shop', engine: 'sqlite', placement: 'machine',
        originMachine: { machineId: 'olivia-laptop', installationId: 'olivia-installation' },
        originScope: { kind: 'machine', serverId: 'home', accountId: 'olivia' } }, { expectedRevision: 'absent' });
    const shared = async () => ({ ...(await collection.get('shop'))!, ownerAccountId: 'olivia', access: 'view' as const });
    const teamCollection = { ...collection, sharing: { ...collection.sharing, get: shared,
        sharedWithMe: async () => ({ rows: [{ ...await shared(), sharedWithTeamScope: 'team' as const }], changeCursor: 1 }) } };
    const accountStorage = {
        get kv(): never { throw new Error('Connections are stored in their Collection'); },
        collection: (declared: typeof databaseConnections) => resolveWorkbenchAccountCollectionFixture(declared, databaseConnections, teamCollection),
    } as never;
    const signal = new AbortController().signal;
    const invocation = { requesterAccount: { accountId: 'theo' }, chosenMachine: { machineId: 'theo-desktop', installationId: 'theo-installation' },
        agentCaller: false, authority: 'present_user' as const, signal };
    try {
        new DatabaseSync(file).close();
        const listed = await listDatabaseConnectionDescriptors({ accountId: 'theo', teamId: 'shop-team' },
            { ...invocation, services: { storage: { account: accountStorage }, logger: { diagnostic: vi.fn() } } } as never);
        expect(listed.targets).toMatchObject([{ target, placement: { serverId: 'home', machineId: 'theo-desktop', installationId: 'theo-installation' } }]);
        const opened = await resolveConnection(target, 'read', { ...invocation, databaseEngines: computerOwnerEngines, accountStorage, secrets: {
            readSavedSecret: async ref => {
                if (ref !== teamReadSecretRef) throw new Error('A teammate reads through the Team login only');
                return `sqlite:${file}`;
            },
        } });
        await opened.connection.close();
        expect(opened.descriptor.placement.machineId).toBe('theo-desktop');
        // The driver would fill in a password this Machine keeps for its own databases. The address decides the driver,
        // and its owner can replace it after sharing.
        await expect(resolveConnection(target, 'read', { ...invocation, accountStorage, secrets: {
            readSavedSecret: async () => 'postgresql://app@127.0.0.1:1/shop',
        } })).rejects.toMatchObject({ code: 'database_shared_login_password_missing' });
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

describe('sharing a new read-only login', () => {
    it.each([true, false])('keeps the Home refusal when login removal succeeds=%s', async retire => {
        const { collection } = createWorkbenchAccountCollectionFixture({ definition: databaseConnections, pluginId: plugin.manifest.id });
        const target = { ownerAccountId: 'owner', connectionId: 'reports-db' };
        const savedSecretRef = formatSharedSavedSecretRefV1('reports-login');
        await collection.put({ ...target, label: 'Reports', engine: 'postgresql', savedSecretRef,
            placement: 'machine', agentAccess: 'read' }, { expectedRevision: 'absent' });
        const roles = new Set<string>();
        const retireReadRole = vi.fn(async (role: string, _signal: AbortSignal, options?: { remove: true }) => {
            if (!retire || !options?.remove || !roles.delete(role)) return { ok: false as const, code: 'database_team_login_not_disabled' };
            return { ok: true as const };
        });
        const saveShared = vi.fn(async () => { throw new PluginError({ code: 'forbidden', message: 'Shared resource creation did not settle' }); });
        const unused = async (): Promise<never> => { throw new Error('Unexpected secret operation'); };
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: {
            databaseEngines: {
                ...computerOwnerEngines,
                list: () => [{ id: 'database-test', engineId: 'postgresql', scheme: 'postgresql', capabilities: [] }],
                async open() {
                    return { engine: 'postgresql', async close() {},
                        async execute() { throw new Error('Expected role administration'); },
                        async prepareReadRole(role: string) { return { role, engine: 'postgresql', database: 'reports', statements: [] }; },
                        async setupReadRole({ role }: { role: string }) {
                            roles.add(role);
                            return { ok: true as const, password: 'synthetic-password' };
                        },
                        retireReadRole,
                    };
                },
            },
            storage: { ...createMemoryDaemonStorageFixture().storage, account: {
                get kv(): never { throw new Error('Connections live in the Connection collection'); },
                collection: declared => resolveWorkbenchAccountCollectionFixture(declared, databaseConnections, { ...collection, sharing: {
                    ...collection.sharing, listGrants: async () => ({ grants: [] }) as never,
                } }),
            } },
            secrets: { status: unused, get: unused, set: unused, delete: unused, readSavedSecret: async () => 'postgresql://owner:synthetic@localhost/reports', saveShared },
        } });
        try {
            const result = kit.invokeAction(DATABASE_CONNECTION_SHARE_READ_ONLY_ACTION_LOCAL_ID_V1, {
                target, id: DATABASE_CONNECTION_SHARED_SECRET_ID, purpose: DATABASE_CONNECTION_SHARED_SECRET_PURPOSE,
                audience: { teamGrants: ['analytics'] },
            }, { requesterAccount: { accountId: target.ownerAccountId }, authority: 'present_user', agentCaller: false });
            await expect(result).rejects.toMatchObject({
                code: 'forbidden',
                message: 'Shared resource creation did not settle',
                data: {
                    failureCause: { phase: 'database.share_login_save', errorCode: 'forbidden' },
                    ...(!retire ? { details: { teamLogin: { status: 'not_disabled', code: 'database_team_login_not_disabled' } } } : {}),
                },
            });
            expect(saveShared).toHaveBeenCalledTimes(1);
            expect(retireReadRole).toHaveBeenCalledTimes(1);
            expect(retireReadRole).toHaveBeenCalledWith(expect.any(String), expect.any(AbortSignal), { remove: true });
            expect(roles.size).toBe(retire ? 0 : 1);
        } finally {
            await kit.dispose();
        }
    });
});
