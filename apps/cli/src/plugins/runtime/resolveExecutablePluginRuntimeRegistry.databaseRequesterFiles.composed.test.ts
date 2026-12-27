import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import axios from 'axios';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { DATABASE_ACCESS_READ_ACTION_ID_V1, DATABASE_DESCRIBE_ACTION_ID_V1, DATABASE_ROWS_READ_ACTION_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityIntentsListActionInputV1Schema } from '@happier-dev/protocol/plugins/availability';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { DATABASE_CONNECTION_COLLECTION_ID_V1 } from '@happier-dev/database-protocol/v1';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAgentLaunchFrame } from '@/daemon/agentIsolation/agentLaunchFrame';
import { prepareRequesterNativeOperation } from '@/daemon/agentIsolation/prepareNativeOperation';
import { deriveAgentIsolationMemberIdentity } from '@/daemon/agentIsolation/provisioning';
import { projectAdmittedExternalActionMachineContext } from '@/daemon/externalActions/execution';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import * as persistence from '@/persistence';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { withTempDir } from '@/testkit/fs/tempDir';
import { workspaceCheckoutNativeBoundary as boundary } from '@/workspaces/activation/workspaceCheckoutNative.testkit';
import { runWorkspaceEffectWorker } from '@/workspaces/activation/workspaceEffectWorker';
import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { createRequesterWorkspaceReaderResolver } from '@/workspaces/projectSetup/projectSetupReadiness';

// Only OS permissions, process launch and Home HTTP are replaced. The plugin registry, the database plugin, the
// placement decision and the framed member worker stay real.
vi.mock('fs/promises', async importOriginal => {
    const { workspaceCheckoutFilesystemBoundary } = await import('@/workspaces/activation/workspaceCheckoutNative.testkit');
    return workspaceCheckoutFilesystemBoundary(await importOriginal<typeof import('fs/promises')>());
});
vi.mock('node:child_process', async importOriginal => {
    const actual = await importOriginal<typeof import('node:child_process')>();
    const { spawnWorkspaceCheckoutNativeBoundary } = await import('@/workspaces/activation/workspaceCheckoutNative.testkit');
    return { ...actual, spawn: (command: string, args: readonly string[], options: import('node:child_process').SpawnOptions) =>
        args.at(-1) === 'agent-launch' && [command, ...args].includes('sudo')
            ? spawnWorkspaceCheckoutNativeBoundary(actual.spawn, options) : actual.spawn(command, args, options) };
});
vi.mock('@happier-dev/cli-common/process', async importOriginal => {
    const actual = await importOriginal<typeof import('@happier-dev/cli-common/process')>();
    return { ...actual, execFileWithDeadline: async (...input: Parameters<typeof actual.execFileWithDeadline>) => {
        if (!input[2]?.inputBytes || input[1]?.at(-1) !== 'agent-launch') return actual.execFileWithDeadline(...input);
        const { runWorkspaceCheckoutCwdBoundary } = await import('@/workspaces/activation/workspaceCheckoutNative.testkit');
        const cwd = await runWorkspaceCheckoutCwdBoundary(input[2].inputBytes, input[2].signal);
        if (cwd) return cwd;
        await readAgentLaunchFrame(Readable.from([input[2].inputBytes], { objectMode: false }), undefined, true);
        return { stdout: '', stderr: '' };
    } };
});
afterEach(() => { boundary.reset(); vi.restoreAllMocks(); });

const serverId = 'srv_database_requester';
const origin = 'https://database-requester.test';
const machineId = 'shared-computer';
const installationId = 'installation';
const ownerId = 'computer-owner';
const guestId = 'computer-guest';
const memberIdentity = { ...deriveAgentIsolationMemberIdentity({ homeServerIdentityId: serverId,
    requester: { serverId, accountId: guestId, machineId, installationId } }), agentUid: 2401, agentGid: 2401 };
// A person calls with their own device's sign-in, never the one the computer holds.
const token = (accountId: string, device = 'phone') => `e30.${Buffer.from(JSON.stringify({ sub: accountId, device })).toString('base64url')}.signature`;

const agentCaller = { kind: 'session', sessionId: 'database-agent-session', starterDepth: 0, turnDepth: 0 } as const;

/** A database address that only counts who connects; nothing behind it answers. */
async function listenForConnections() {
    let connections = 0;
    const server = createServer(socket => { connections++; socket.destroy(); });
    await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
    onTestFinished(() => new Promise<void>(resolve => { server.close(() => resolve()); }));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a port');
    return { port: address.port, connections: () => connections };
}

async function writeCheckout(root: string, databaseName: string, port: number) {
    await mkdir(root, { recursive: true });
    await writeFile(join(root, '.env'), `DATABASE_URL=postgres://app:secret@127.0.0.1:${port}/${databaseName}\n`);
    const database = openSqliteDatabaseSync(join(root, 'app.sqlite'));
    database.exec(`CREATE TABLE orders(label TEXT); INSERT INTO orders VALUES ('${databaseName}-row');`);
    database.close();
}

const sharedConnection = { kind: 'connection', ownerAccountId: ownerId, connectionId: 'teammate-database' } as const;

async function openHarness(input: Readonly<{ directory: string; requester: 'owner' | 'guest'; rootPath: string;
    separateUsers: boolean | 'unread'; agent?: true; sharedConnectionGrant?: 'view' | 'edit' }>) {
    const accountId = input.requester === 'owner' ? ownerId : guestId;
    const custodianAccountId = input.sharedConnectionGrant ? accountId : ownerId;
    const workspace = { serverId, machineId, workspaceId: `${accountId}-ref`, rootPath: input.rootPath };
    const rows = [createPlainProjectAccountRefRow({ id: workspace.workspaceId, serverId, machineId, rootPath: input.rootPath,
        createdAtMs: 1, projectKey: 'project' })];
    vi.spyOn(axios, 'get').mockImplementation(async url => String(url).includes('/encryption/currentness')
        ? { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) }
        : { status: 200, data: { mode: 'plain', updatedAt: 1 } });
    const emptyIntent = { availabilityCursor: 1, hostingCapability: { enabled: false }, intent: null,
        release: null, uiArtifacts: [], packageAssets: [] };
    const availability = PluginAvailabilityActionHttpPathsV1;
    vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
        if (input.sharedConnectionGrant && String(url).endsWith(availability['account.plugins.availability.intents.list'])) {
            const { pluginIds = [] } = PluginAvailabilityIntentsListActionInputV1Schema.parse(body);
            return { status: 200, data: { availabilityCursor: 1, pluginIds: [], failedPluginIds: [],
                intentReads: pluginIds.map(pluginId => ({ pluginId, response: emptyIntent })) } };
        }
        if (input.sharedConnectionGrant && String(url).endsWith(availability['account.plugins.availability.intent.read'])) {
            return { status: 200, data: emptyIntent };
        }
        if (input.sharedConnectionGrant && String(url).endsWith('/sharing/get')) {
            expect([`Bearer ${token(accountId)}`, `Bearer ${token(accountId, 'computer')}`]).toContain(config?.headers?.Authorization);
            const { ownerAccountId, connectionId } = sharedConnection;
            const projection = { ownerAccountId, connectionId, projectKey: null };
            return { status: 200, data: {
                ownerAccountId, pluginId: 'happier.database', collectionId: DATABASE_CONNECTION_COLLECTION_ID_V1,
                rowId: connectionId, access: input.sharedConnectionGrant, encryptionMode: 'plain', encryptedDataKey: null,
                row: { rowId: connectionId, revision: 1, projection, content: { t: 'plain', v: {
                    label: 'Teammate database', engine: 'postgres', placement: 'machine',
                    savedSecretRef: 'fixture-secret-ref', agentAccess: 'readWriteAsk',
                } } },
            } };
        }
        return String(url).endsWith('/project-trust/read')
            ? { status: 200, data: { status: 'absent' } } : projectAccountRowsReadHttpResponse(rows, String(url), body);
    });
    const snapshot = input.separateUsers === 'unread' ? undefined : input.separateUsers
        ? { enabled: true, memberProvisioning: 'linuxUsersV1' as const, status: { kind: 'effective' as const, platform: 'linux' as const }, workspaceRoots: [] }
        : { enabled: false, status: { kind: 'disabled' as const }, workspaceRoots: [] };
    const agentIsolation = { read: () => snapshot };
    const resolveRequesterWorkspaceReader = createRequesterWorkspaceReaderResolver({
        admission: createFilesystemEffectAdmission({ readAgentIsolation: agentIsolation.read, resolveHomeServerIdentityId: async () => serverId,
            resolveHostIdentity: async () => ({ custodianAccountId, machineId, installationId }) }),
        readAgentIsolation: () => agentIsolation, readServer: () => ({ serverId, serverHttpBaseUrl: origin }),
        nativeOperationRuntime: { prepareNativeOperation: operation => prepareRequesterNativeOperation(operation, {
            homeServerIdentityId: serverId, machineId, installationId,
            machine: { read: agentIsolation.read, managedHappierBinaryPath: '/opt/happier/cli/current/happier',
                readMember: async () => ({ identity: memberIdentity, daemonObservation: { daemonIdentity: 'nonRoot',
                    daemonUid: 2400, daemonUsername: 'daemon', daemonPrimaryGroup: 'daemon' } }) },
        }) },
    });
    boundary.mounts = [{ path: memberIdentity.workspaceRoot, backing: join(input.directory, 'member'), uid: 2401, gid: 2400, mode: 0o40710 }];
    boundary.launch = async (frames, output) => {
        await readAgentLaunchFrame(frames);
        await runWorkspaceEffectWorker([], { input: frames, output, signal: new AbortController().signal,
            currentDirectory: () => memberIdentity.workspaceRoot });
    };
    const credentials = { token: token(custodianAccountId, 'computer'), encryption: null };
    if (input.sharedConnectionGrant) vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    const runtime = await runWithServerHttpBaseUrl(origin, () => createAdmittedPluginRuntimeFixture({ runtimeOptions: {
        pluginIds: ['happier.database'], resolveCurrentMachineId: () => machineId, resolveRequesterWorkspaceReader,
        ...(input.sharedConnectionGrant ? {
            externalActionHomeBinding: { serverId, serverIdentityId: serverId },
            readDaemonRequesterWorkAttribution: () => ({ serverId, accountId: custodianAccountId, machineId, installationId }),
            accountStorageDependencies: {
                readCredentials: async () => credentials, isCurrentAccount: () => true,
                resolveAccountScopeKey: () => resolveAccountSettingsScopeKey(credentials), resolveBaseUrl: () => origin,
                resolveAccountEncryptionCurrentness: async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }),
            },
        } : { scopedActionRuntime: { credentials, actionsSettingsProvider: createActionSettingsProvider() } }),
    } }));
    onTestFinished(() => runtime.dispose());
    const scope = { kind: 'worktree', accountId, installationId, projectKey: 'project', workspace };
    const invoke = async (qualifiedId: string, body: JsonValue) => {
        const { pluginId, localId } = parseQualifiedPluginActionId(qualifiedId)!;
        const target = { kind: 'machine', machineId } as const;
        const ingress = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-ingress-fixture', binding: {
                accountId, custodianAccountId, authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
                serverIdentityId: serverId, machineId, installationId, actionId: 'action.invoke', requestId: 'database-request',
                admittedMachineRole: accountId === custodianAccountId ? 'manage' : 'use', target, requestEnvelopeDigest: 'a'.repeat(43),
                ...(input.agent ? { sessionActionSource: { machineId, installationId }, sessionActionOrigin: { v: 1, caller: agentCaller,
                    sourceTurnId: 'database-turn', callerPermissionMode: null, requestId: 'database-request' } } : {}) } });
        // Machine ingress attaches the signed HTTP custody; the rows owner reads the requester's Home through it.
        Object.defineProperty(ingress, 'requesterHttpProjection', { enumerable: false, value: {
            accountId, serverId, serverIdentityId: serverId, serverHttpBaseUrl: origin, accountEncryptionMode: 'plain',
            isCurrent: async () => true, createRequestHeaders: async () => ({ Authorization: `Bearer ${token(accountId)}` }),
        } });
        const authorization = await projectRequesterAccountActionAuthorization({ serverIdentityId: serverId, authorization: ingress,
            bootstrap: { credentials: { token: token(accountId), encryption: null }, attribution: { serverId, accountId, machineId, installationId },
                serverHttpBaseUrl: origin, isCurrent: async () => true, ...(input.agent ? { getBoundSessionId: () => agentCaller.sessionId } : {}) } });
        if (!authorization) throw new Error('Requester custody did not project');
        return runWithServerHttpBaseUrl(origin, () => runtime.registry.targetActionInvocations.invoke({ pluginId, localId, input: body, surface: 'plugin',
            ...(input.sharedConnectionGrant ? { invocationSurface: 'agent' as const,
                requestCurrentIntent: async () => ({ status: 'deferred' as const, artifactId: 'person-review' }) } : {}),
            approvalContext: projectAdmittedExternalActionMachineContext({ ...(input.agent
                ? { surface: 'agent', authority: 'account_automation', actionCaller: agentCaller } as const
                : { surface: 'ui', authority: 'present_user' } as const), runtimeAccountId: custodianAccountId, actionRequestId: 'database-request',
            externalActionTarget: target, externalActionExecutionAuthorization: authorization,
            ...(input.sharedConnectionGrant ? { serverIdentityId: serverId } : {}),
            verifyMachineAdmissionCurrent: async () => true }, machineId, 'plain') }));
    };
    const target = (source: JsonValue) => ({ ...scope, source });
    const readRows = (source: JsonValue, schema: string) => invoke(DATABASE_ROWS_READ_ACTION_ID_V1, { operation: 'rows.read',
        target: target(source), relation: { schema, name: 'orders' }, columns: ['label'], order: [], page: { rows: 10 } });
    const dotenv = { kind: 'env_file', path: '.env', variable: 'DATABASE_URL' };
    const file = { kind: 'sqlite_file', path: 'app.sqlite' };
    return {
        list: () => invoke(DATABASE_TARGETS_LIST_ACTION_ID_V1, { scope }),
        describe: () => invoke(DATABASE_DESCRIBE_ACTION_ID_V1, { operation: 'describe', target: target(dotenv) }),
        dotenvRows: () => readRows(dotenv, 'public'),
        describeFile: () => invoke(DATABASE_DESCRIBE_ACTION_ID_V1, { operation: 'describe', target: target(file) }),
        fileRows: () => readRows(file, 'main'),
        readSharedAccess: () => invoke(DATABASE_ACCESS_READ_ACTION_ID_V1, { target: sharedConnection }),
        writeShared: () => invoke(DATABASE_STATEMENT_RUN_ACTION_ID_V1, {
            operation: 'statement.run', target: sharedConnection, mode: 'write', executionMode: 'transaction',
            statements: [{ sql: 'UPDATE orders SET label = label', parameters: [] }],
        }),
    };
}
const text = (value: unknown) => JSON.stringify(value);

it.each([
    ['view', { status: 'failed', code: 'database_not_an_editor', actionHandlerInvocation: 'notStarted' }],
    ['edit', { status: 'deferred', artifactId: 'person-review' }],
] as const)('uses the owner’s policy when an Agent writes to a database shared for %s on the teammate’s computer', async (grant, expected) => {
    await withTempDir('database-teammate-', async directory => {
        const teammate = await openHarness({ directory, requester: 'guest', rootPath: directory,
            separateUsers: false, agent: true, sharedConnectionGrant: grant });
        const access = await teammate.readSharedAccess();
        const posts = vi.mocked(axios.post).mock.calls.map(([url]) => new URL(url).pathname);
        expect(access, text({ access, posts })).toMatchObject({ status: 'executed',
            value: { setBy: 'connectionOwner', agentAccess: 'readWriteAsk', access: { canWrite: grant === 'edit' } } });
        const result = await teammate.writeShared();
        expect(result, text(result)).toMatchObject(expected);
    });
});

it.skipIf(process.platform !== 'linux')('gives a separated guest nothing from the owner’s folder that their own row names', async () => {
    await withTempDir('database-foreign-', async directory => {
        const ownerDatabase = await listenForConnections();
        const root = join(directory, 'owner-shop');
        await writeCheckout(root, 'owner_shop', ownerDatabase.port);
        const guest = await openHarness({ directory, requester: 'guest', rootPath: root, separateUsers: true });

        const listed = await guest.list();
        expect(listed, text(listed)).toMatchObject({ status: 'executed', value: { targets: [] } });
        const answers = [listed];
        const refusedFile = { status: 'failed', code: 'database_shared_computer_refused' };
        for (const [read, refusal] of [[guest.describe, { status: 'failed' }], [guest.dotenvRows, { status: 'failed' }],
            [guest.describeFile, refusedFile], [guest.fileRows, refusedFile]] as const) {
            const answer = await read();
            expect(answer, text(answer)).toMatchObject(refusal);
            answers.push(answer);
        }
        expect(text(answers)).not.toMatch(/owner_shop|\.env|DATABASE_URL/u);
        expect(text(answers)).not.toContain(String(ownerDatabase.port));
        expect(ownerDatabase.connections()).toBe(0);
        expect(boundary.childFailure).toBeUndefined();
    });
}, 120_000);

it.skipIf(process.platform !== 'linux')('reads a separated guest’s own dotenv database as the guest and refuses database files', async () => {
    await withTempDir('database-own-', async directory => {
        const guestDatabase = await listenForConnections();
        const root = join(memberIdentity.workspaceRoot, 'blog');
        await writeCheckout(join(directory, 'member', 'blog'), 'guest_blog', guestDatabase.port);
        // The daemon's own user can't read this folder, so an answer proves who read it.
        boundary.privateRoots = [root];
        const guest = await openHarness({ directory, requester: 'guest', rootPath: root, separateUsers: true });

        const listed = await guest.list();
        expect(listed, text(listed)).toMatchObject({ status: 'executed', value: { dotenvFilesRead: ['.env'], targets: [{ label: 'guest_blog' }] } });
        const rowsAnswer = await guest.dotenvRows();
        expect(guestDatabase.connections(), text(rowsAnswer)).toBeGreaterThan(0);
        const answer = await guest.fileRows();
        expect(answer, text(answer)).toMatchObject({ status: 'failed', code: 'database_shared_computer_refused',
            message: expect.stringContaining('SQLite files can’t be opened on a shared computer') });
        expect(text(answer)).not.toContain('guest_blog-row');
        expect(boundary.childFailure).toBeUndefined();
    });
}, 120_000);

it.each([
    { requester: 'owner', separateUsers: true }, { requester: 'owner', separateUsers: 'unread' }, { requester: 'guest', separateUsers: false },
    { requester: 'owner', separateUsers: true, agent: true }, { requester: 'owner', separateUsers: 'unread', agent: true },
] as const)('keeps reading databases and files for the $requester with separate users $separateUsers (Agent: $agent)', async caller => {
    await withTempDir('database-daemon-', async directory => {
        const database = await listenForConnections();
        const root = join(directory, 'shop');
        await writeCheckout(root, 'plain_shop', database.port);
        const person = await openHarness({ directory, rootPath: root, ...caller });

        const listed = await person.list();
        expect(listed, text(listed)).toMatchObject({ status: 'executed', value: { dotenvFilesRead: ['.env'], targets: [{ label: 'plain_shop' }] } });
        const rowsAnswer = await person.dotenvRows();
        expect(database.connections(), text(rowsAnswer)).toBeGreaterThan(0);
        const answer = await person.fileRows();
        expect(answer, text(answer)).toMatchObject({ status: 'executed' });
        expect(text(answer)).toContain('plain_shop-row');
        expect(boundary.phases).not.toContain('native_spawn');
    });
}, 120_000);

it.skipIf(process.platform !== 'linux')('refuses a separated guest’s Agent the database files its person can’t open', async () => {
    await withTempDir('database-agent-', async directory => {
        const root = join(memberIdentity.workspaceRoot, 'blog');
        await writeCheckout(join(directory, 'member', 'blog'), 'guest_blog', 1);
        const agent = await openHarness({ directory, requester: 'guest', rootPath: root, separateUsers: true, agent: true });
        const answer = await agent.fileRows();
        expect(answer, text(answer)).toMatchObject({ status: 'failed', code: 'database_shared_computer_refused' });
    });
}, 120_000);

it('refuses a guest while the computer has not read its separate-users setting', async () => {
    await withTempDir('database-unread-', async directory => {
        const root = join(directory, 'owner-shop');
        await writeCheckout(root, 'owner_shop', 1);
        const guest = await openHarness({ directory, requester: 'guest', rootPath: root, separateUsers: 'unread' });
        expect(text(await guest.list())).not.toContain('owner_shop');
        const answer = await guest.fileRows();
        expect(answer, text(answer)).toMatchObject({ status: 'failed' });
    });
}, 120_000);
