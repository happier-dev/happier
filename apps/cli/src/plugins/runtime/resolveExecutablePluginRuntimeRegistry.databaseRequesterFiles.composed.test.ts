import { mkdir, unlink, writeFile } from 'node:fs/promises';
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
import { writeSessionMarker } from '@/daemon/sessionRegistry';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createPackedTestConnectedAccountsRuntime } from '@/plugins/daemon/packedTestConnectedAccounts';
import { createDaemonPluginRuntimeOwner } from '@/plugins/daemon/runtimeOwner';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import type { ResolveRequesterSessionFile } from '@/rpc/handlers/fileSystem/readFileExecution';
import { projectAdmittedExternalActionMachineContext } from '@/daemon/externalActions/execution';
import { readRequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import * as persistence from '@/persistence';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { resolveLocalSessionSqliteFile } from '@/rpc/handlers/fileSystem/readFileExecution';
import { prepareNativeFilesystemEffect } from '@/rpc/handlers/fileSystem/prepareNativeFilesystemEffect';
import { runFilesystemEffectInternal } from '@/rpc/handlers/fileSystem/filesystemEffectInternal';
import { readOwnSessionMachineWorkspace } from '@/session/machineControlLocality';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createAccountEncryptionCurrentnessFixture, createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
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

const fileSessionId = 'plain-folder-session';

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
    separateUsers: boolean | 'unread'; agent?: true; sharedConnectionGrant?: 'view' | 'edit';
    sessionAccess?: () => boolean; requestApproval?: () => void; recordedMachineId?: string | null; replacedMachine?: boolean;
    daemonHomeForEncryptedGuest?: string }>) {
    const agentCaller = { kind: 'session', sessionId: input.sessionAccess ? fileSessionId : 'database-agent-session',
        starterDepth: 0, turnDepth: 0 } as const;
    const routeAgentApproval = input.sharedConnectionGrant !== undefined || input.requestApproval !== undefined;
    const accountId = input.requester === 'owner' ? ownerId : guestId;
    const custodianAccountId = input.sharedConnectionGrant ? accountId : ownerId;
    const accountEncryptionMode = input.daemonHomeForEncryptedGuest ? 'e2ee' : 'plain';
    const workspace = { serverId, machineId, workspaceId: `${accountId}-ref`, rootPath: input.rootPath };
    const rows = [createPlainProjectAccountRefRow({ id: workspace.workspaceId, serverId, machineId, rootPath: input.rootPath,
        createdAtMs: 1, projectKey: 'project' })];
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        if (String(url).includes('/encryption/currentness')) {
            return { status: 200, data: createAccountEncryptionCurrentnessFixture({
                mode: config?.headers?.Authorization === `Bearer ${token(accountId)}` ? accountEncryptionMode : 'plain',
            }) };
        }
        if (new URL(url).pathname === '/v1/machines') {
            return { status: 200, data: [{ id: machineId }, { id: 'other-machine',
                ...(input.replacedMachine ? { replacedByMachineId: machineId } : {}) }] };
        }
        if (new URL(url).pathname === `/v1/access-keys/${fileSessionId}/${machineId}`) {
            expect(config?.headers?.Authorization).toBe(`Bearer ${token(accountId)}`);
            return { status: 200, data: { accessKey: { id: 'guest-session-machine-binding' } } };
        }
        if (new URL(url).pathname === `/v2/sessions/${fileSessionId}`) {
            expect(config?.headers?.Authorization).toBe(`Bearer ${token(accountId)}`);
            return input.sessionAccess?.()
                ? { status: 200, data: { session: { ...createSessionNotificationContextFixture(fileSessionId), encryptionMode: accountEncryptionMode,
                    metadata: accountEncryptionMode === 'e2ee' ? 'encrypted-session-metadata'
                        : JSON.stringify({ machineId: input.recordedMachineId === null ? undefined : input.recordedMachineId ?? machineId,
                            host: 'devbox', homeDir: '/home/dev', path: input.rootPath }) } } }
                : { status: 404, data: { error: 'Session not found' } };
        }
        return { status: 200, data: {
            mode: config?.headers?.Authorization === `Bearer ${token(accountId)}` ? accountEncryptionMode : 'plain',
            updatedAt: 1,
        } };
    });
    const emptyIntent = { availabilityCursor: 1, hostingCapability: { enabled: false }, intent: null,
        release: null, uiArtifacts: [], packageAssets: [] };
    const availability = PluginAvailabilityActionHttpPathsV1;
    vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
        if (input.daemonHomeForEncryptedGuest && String(url).endsWith(availability['account.plugins.availability.intents.list'])) {
            const { pluginIds = [] } = PluginAvailabilityIntentsListActionInputV1Schema.parse(typeof body === 'string' ? JSON.parse(body) : body);
            return { status: 200, data: { availabilityCursor: 1, pluginIds, failedPluginIds: [],
                intentReads: pluginIds.map(pluginId => ({ pluginId, response: emptyIntent })) } };
        }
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
                    label: 'Teammate database', engine: 'postgresql', placement: 'machine',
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
    const effectAdmission = createFilesystemEffectAdmission({ readAgentIsolation: agentIsolation.read, resolveHomeServerIdentityId: async () => serverId,
        resolveHostIdentity: async () => ({ custodianAccountId, machineId, installationId }) });
    const prepareNativeOperation: import('@/api/apiMachine').ApiMachineClient['prepareNativeOperation'] =
        operation => prepareRequesterNativeOperation(operation, {
            homeServerIdentityId: serverId, machineId, installationId,
            machine: { read: agentIsolation.read, managedHappierBinaryPath: '/opt/happier/cli/current/happier',
                readMember: async () => ({ identity: memberIdentity, daemonObservation: { daemonIdentity: 'nonRoot',
                    daemonUid: 2400, daemonUsername: 'daemon', daemonPrimaryGroup: 'daemon' } }) },
        });
    const resolveRequesterWorkspaceReader = createRequesterWorkspaceReaderResolver({
        admission: effectAdmission,
        readAgentIsolation: () => agentIsolation, readServer: () => ({ serverId, serverHttpBaseUrl: origin }),
        nativeOperationRuntime: { prepareNativeOperation },
    });
    boundary.mounts = [{ path: memberIdentity.workspaceRoot, backing: join(input.directory, 'member'), uid: 2401, gid: 2400, mode: 0o40710 }];
    boundary.launch = async (frames, output, signal) => {
        const launch = await readAgentLaunchFrame(frames);
        if (launch.args.includes('filesystem-effect')) return runFilesystemEffectInternal(frames, output, signal);
        await runWorkspaceEffectWorker([], { input: frames, output, signal,
            currentDirectory: () => memberIdentity.workspaceRoot });
    };
    const credentials = { token: token(custodianAccountId, 'computer'), encryption: null };
    if (input.sharedConnectionGrant) vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    const resolveRequesterSessionFile: ResolveRequesterSessionFile = request => {
        const target = request.read.input.target;
        const placement = { serverId, machineId, accountId: request.requesterAccountId, installationId };
        const configuration = { workingDirectory: input.rootPath, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY,
            requesterAccountId: request.requesterAccountId, machineId };
        return resolveLocalSessionSqliteFile(request, {
            effectAdmission, placement, ...configuration, getAdditionalAllowedReadDirs: () => [],
            openNative: native => prepareNativeFilesystemEffect({ prepareNativeOperation, configuration,
                identity: native.identity, releaseRequester: native.requester.dispose,
                signal: request.signal, operationKey: '' }),
            readWorkspace: () => {
                if (target.kind !== 'session_file') return Promise.resolve(null);
                const requester = input.daemonHomeForEncryptedGuest
                    ? readRequesterAccountActionTransportContext(request.context.externalActionExecutionAuthorization)
                    : { credentials: { token: token(request.requesterAccountId), encryption: null }, serverHttpBaseUrl: origin };
                if (!requester) return Promise.resolve(null);
                return readOwnSessionMachineWorkspace({
                    credentials: requester.credentials, serverHttpBaseUrl: requester.serverHttpBaseUrl,
                    sessionId: target.sessionId, machineId, currentMachineHomeDir: '/home/dev', currentMachineHost: 'devbox',
                    signal: request.signal, useRetainedFolder: true,
                });
            },
        });
    };
    const registry = await runWithServerHttpBaseUrl(origin, async () => {
        if (input.daemonHomeForEncryptedGuest) {
            const happyHomeDir = input.daemonHomeForEncryptedGuest;
            const reloadController = createPluginReloadController({ happyHomeDir });
            const runtimeOwner = createDaemonPluginRuntimeOwner({
                happyHomeDir, reloadController, staleCandidateCleanup: 'disabled',
                connectedAccounts: createPackedTestConnectedAccountsRuntime({ happyHomeDir, pluginId: 'happier.database' }).owner,
                resolveCurrentMachineId: () => machineId,
                externalActionHomeBinding: { serverId, serverIdentityId: serverId },
                readDaemonRequesterWorkAttribution: () => ({ serverId, accountId: ownerId, machineId, installationId }),
                accountStorageDependencies: {
                    readCredentials: async () => credentials, isCurrentAccount: () => true,
                    resolveAccountScopeKey: () => resolveAccountSettingsScopeKey(credentials), resolveBaseUrl: () => origin,
                    resolveAccountEncryptionCurrentness: async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }),
                },
                resolveRequesterSessionFile,
            });
            onTestFinished(async () => {
                await runtimeOwner.changeService.shutdown();
                await reloadController.shutdown();
            });
            await runtimeOwner.initialize();
            const published = reloadController.getState().activeRegistry;
            if (!published) throw new Error('Daemon did not publish its plugin registry');
            return published;
        }
        const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
            pluginIds: ['happier.database'], resolveCurrentMachineId: () => machineId,
            resolveRequesterWorkspaceReader, resolveRequesterSessionFile,
            ...(input.sharedConnectionGrant ? {
                externalActionHomeBinding: { serverId, serverIdentityId: serverId },
                readDaemonRequesterWorkAttribution: () => ({ serverId, accountId: custodianAccountId, machineId, installationId }),
                accountStorageDependencies: {
                    readCredentials: async () => credentials, isCurrentAccount: () => true,
                    resolveAccountScopeKey: () => resolveAccountSettingsScopeKey(credentials), resolveBaseUrl: () => origin,
                    resolveAccountEncryptionCurrentness: async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }),
                },
            } : { scopedActionRuntime: { credentials, actionsSettingsProvider: createActionSettingsProvider() } }),
        } });
        onTestFinished(() => runtime.dispose());
        return runtime.registry;
    });
    const activation = registry.targetActivationFacts?.find(fact => fact.pluginId === 'happier.database');
    expect(activation?.status, JSON.stringify(activation?.diagnostics)).toBe('active');
    const scope = { kind: 'worktree', accountId, installationId, projectKey: 'project', workspace };
    const invoke = async (qualifiedId: string, body: JsonValue) => {
        const { pluginId, localId } = parseQualifiedPluginActionId(qualifiedId)!;
        const target = { kind: 'machine', machineId } as const;
        const ingress = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-ingress-fixture', binding: {
                accountId, custodianAccountId, authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode,
                serverIdentityId: serverId, machineId, installationId, actionId: 'action.invoke', requestId: 'database-request',
                admittedMachineRole: accountId === custodianAccountId ? 'manage' : 'use', target, requestEnvelopeDigest: 'a'.repeat(43),
                ...(input.agent ? { sessionActionSource: { machineId, installationId }, sessionActionOrigin: { v: 1, caller: agentCaller,
                    sourceTurnId: 'database-turn', callerPermissionMode: null, requestId: 'database-request' } } : {}) } });
        // Machine ingress attaches the signed HTTP custody; the rows owner reads the requester's Home through it.
        Object.defineProperty(ingress, 'requesterHttpProjection', { enumerable: false, value: {
            accountId, serverId, serverIdentityId: serverId, serverHttpBaseUrl: origin, accountEncryptionMode,
            isCurrent: async () => true, createRequestHeaders: async () => ({ Authorization: `Bearer ${token(accountId)}` }),
        } });
        const authorization = await projectRequesterAccountActionAuthorization({ serverIdentityId: serverId, authorization: ingress,
            ...(input.daemonHomeForEncryptedGuest ? { accountMaterialWithheld: true as const } : {}),
            bootstrap: { credentials: { token: token(accountId), encryption: null }, attribution: { serverId, accountId, machineId, installationId },
                serverHttpBaseUrl: origin, isCurrent: async () => true, ...(input.agent ? { getBoundSessionId: () => agentCaller.sessionId } : {}) } });
        if (!authorization) throw new Error('Requester custody did not project');
        return runWithServerHttpBaseUrl(origin, () => registry.targetActionInvocations.invoke({ pluginId, localId, input: body, surface: 'plugin',
            ...(routeAgentApproval ? { invocationSurface: 'agent' as const,
                requestCurrentIntent: async () => {
                    input.requestApproval?.();
                    return { status: 'deferred' as const, artifactId: 'person-review' };
                } } : {}),
            approvalContext: projectAdmittedExternalActionMachineContext({ ...(input.agent
                ? { surface: 'agent', authority: 'account_automation', actionCaller: agentCaller } as const
                : { surface: 'ui', authority: 'present_user' } as const), runtimeAccountId: custodianAccountId, actionRequestId: 'database-request',
            externalActionTarget: target, externalActionExecutionAuthorization: authorization,
            ...(routeAgentApproval || input.daemonHomeForEncryptedGuest ? { serverIdentityId: serverId } : {}),
            verifyMachineAdmissionCurrent: async () => true }, machineId, accountEncryptionMode) }));
    };
    const target = (source: JsonValue) => ({ ...scope, source });
    const readRows = (source: JsonValue, schema: string) => invoke(DATABASE_ROWS_READ_ACTION_ID_V1, { operation: 'rows.read',
        target: target(source), relation: { schema, name: 'orders' }, columns: ['label'], order: [], page: { rows: 10 } });
    const dotenv = { kind: 'env_file', path: '.env', variable: 'DATABASE_URL' };
    const file = { kind: 'sqlite_file', path: 'app.sqlite' };
    const sessionFile = { kind: 'session_file', sessionId: fileSessionId, path: join(input.rootPath, 'selected.sqlite') };
    return {
        describeSessionFile: () => invoke(DATABASE_DESCRIBE_ACTION_ID_V1, { operation: 'describe', target: sessionFile }),
        list: () => invoke(DATABASE_TARGETS_LIST_ACTION_ID_V1, { scope }),
        describe: () => invoke(DATABASE_DESCRIBE_ACTION_ID_V1, { operation: 'describe', target: target(dotenv) }),
        dotenvRows: () => readRows(dotenv, 'public'),
        describeFile: () => invoke(DATABASE_DESCRIBE_ACTION_ID_V1, { operation: 'describe', target: target(file) }),
        fileRows: () => readRows(file, 'main'),
        sessionRows: () => invoke(DATABASE_ROWS_READ_ACTION_ID_V1, { operation: 'rows.read',
            target: sessionFile,
            relation: { schema: 'main', name: 'orders' }, columns: ['label'], order: [], page: { rows: 10 } }),
        writeSessionFile: () => invoke(DATABASE_STATEMENT_RUN_ACTION_ID_V1, {
            operation: 'statement.run', target: sessionFile, mode: 'write', executionMode: 'transaction',
            statements: [{ sql: 'UPDATE orders SET label = label', parameters: [] }],
        }),
        readSharedAccess: () => invoke(DATABASE_ACCESS_READ_ACTION_ID_V1, { target: sharedConnection }),
        writeShared: () => invoke(DATABASE_STATEMENT_RUN_ACTION_ID_V1, {
            operation: 'statement.run', target: sharedConnection, mode: 'write', executionMode: 'transaction',
            statements: [{ sql: 'UPDATE orders SET label = label', parameters: [] }],
        }),
    };
}
const text = (value: unknown) => JSON.stringify(value);

it('opens an encrypted guest’s Session SQLite from the Workbench on the owner’s daemon without the guest key', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'database-encrypted-guest-' }, async ({ homeDir }) => {
        const directory = join(homeDir, 'session-folder');
        await mkdir(directory);
        const writer = openSqliteDatabaseSync(join(directory, 'selected.sqlite'));
        try {
            writer.exec("CREATE TABLE orders(label TEXT); INSERT INTO orders VALUES ('guest-session-row');");
            await writeSessionMarker({ trackingKey: legacyPidSessionTrackingKey(process.pid), pid: process.pid,
                processStartTimeMs: 1, happySessionId: fileSessionId, respawn: { version: 1, directory },
                requesterWorkAttributionV1: { serverId, accountId: guestId, machineId, installationId },
            });
            const guest = await openHarness({ directory, rootPath: directory, requester: 'guest', separateUsers: false,
                sessionAccess: () => true, daemonHomeForEncryptedGuest: homeDir });
            const described = await guest.describeSessionFile();
            expect(described, text(described)).toMatchObject({ status: 'executed',
                value: { ok: true, descriptor: { label: 'selected.sqlite', access: { canRead: true, canWrite: false } } },
            });
            const rows = await guest.sessionRows();
            expect(rows, text(rows)).toMatchObject({ status: 'executed' });
            expect(text(rows)).toContain('guest-session-row');
        } finally { writer.close(); }
    });
});

it.each(['owner', 'guest'] as const)('reads the plain Session WAL as the %s, then refuses the next read after Files access ends', async requester => {
    await withTempDir('database-session-', async directory => {
        const path = join(directory, 'selected.sqlite');
        const writer = openSqliteDatabaseSync(path);
        try {
            writer.exec(`PRAGMA journal_mode=WAL;
                PRAGMA wal_autocheckpoint=0;
                CREATE TABLE orders(label TEXT);
                INSERT INTO orders VALUES ('checkpointed-row');
                PRAGMA wal_checkpoint(TRUNCATE);
                INSERT INTO orders VALUES ('committed-in-wal-row');`);
            let allowed = true;
            const person = await openHarness({ directory, rootPath: directory, requester, separateUsers: false,
                sessionAccess: () => allowed });
            const answer = await person.sessionRows();
            expect(answer, text(answer)).toMatchObject({ status: 'executed' });
            expect(text(answer)).toContain('checkpointed-row');
            expect(text(answer)).toContain('committed-in-wal-row');

            allowed = false;
            const revoked = await person.sessionRows();
            expect(revoked, text(revoked)).toMatchObject({ status: 'failed', code: 'workspace_target_unavailable' });
        } finally { writer.close(); }
    });
});

it('refuses an Agent SQL write to its Session file before asking for approval', async () => {
    await withTempDir('database-session-agent-', async directory => {
        const writer = openSqliteDatabaseSync(join(directory, 'selected.sqlite'));
        writer.exec('CREATE TABLE orders(label TEXT);');
        writer.close();
        const requestApproval = vi.fn();
        const agent = await openHarness({ directory, rootPath: directory, requester: 'owner', separateUsers: false,
            agent: true, sessionAccess: () => true, requestApproval });
        const result = await agent.writeSessionFile();
        expect(result, text(result)).toMatchObject({
            status: 'failed', code: 'database_agent_access_none', actionHandlerInvocation: 'notStarted',
        });
        expect(requestApproval).not.toHaveBeenCalled();
    });
});

it('refuses the plain Session SQLite for a guest without Files access', async () => {
    await withTempDir('database-session-refused-', async directory => {
        const guest = await openHarness({ directory, rootPath: directory, requester: 'guest', separateUsers: false,
            sessionAccess: () => false });
        const answer = await guest.sessionRows();
        expect(answer, text(answer)).toMatchObject({ status: 'failed', code: 'workspace_target_unavailable' });
    });
});

it.each([
    { recordedMachineId: 'other-machine', replacedMachine: false, expected: { status: 'failed', code: 'workspace_target_unavailable' } },
    { recordedMachineId: 'other-machine', replacedMachine: true, expected: { status: 'executed' } },
    { recordedMachineId: null, replacedMachine: false, expected: { status: 'executed' } },
] as const)('uses the Files Machine binding for plain Session SQLite ($recordedMachineId, replacement $replacedMachine)', async test => {
    await withTempDir('database-session-machine-', async directory => {
        const writer = openSqliteDatabaseSync(join(directory, 'selected.sqlite'));
        writer.exec('CREATE TABLE orders(label TEXT);');
        writer.close();
        const owner = await openHarness({ directory, rootPath: directory, requester: 'owner', separateUsers: false,
            sessionAccess: () => true, recordedMachineId: test.recordedMachineId, replacedMachine: test.replacedMachine });
        const answer = await owner.sessionRows();
        expect(answer, text(answer)).toMatchObject(test.expected);
    });
});

it.skipIf(process.platform !== 'linux')('reads plain Session SQLite in the separated guest Files process', async () => {
    await withTempDir('database-session-member-', async directory => {
        const root = join(directory, 'member');
        await mkdir(root);
        boundary.privateRoot = root;
        const writer = openSqliteDatabaseSync(join(root, 'selected.sqlite'));
        try {
            writer.exec(`PRAGMA journal_mode=WAL;
                PRAGMA wal_autocheckpoint=0;
                CREATE TABLE orders(label TEXT);
                INSERT INTO orders VALUES ('member-checkpointed-row');
                PRAGMA wal_checkpoint(TRUNCATE);
                INSERT INTO orders VALUES ('member-wal-row');`);
            const guest = await openHarness({ directory, rootPath: root, requester: 'guest', separateUsers: true,
                sessionAccess: () => true });
            const answer = await guest.sessionRows();
            expect(answer, text(answer)).toMatchObject({ status: 'executed' });
            expect(text(answer)).toContain('member-checkpointed-row');
            expect(text(answer)).toContain('member-wal-row');
            expect(boundary.phases).toContain('native_worker_ended');
        } finally { writer.close(); }
    });
});

it('carries the Files owner’s missing-file result when a plain Session file disappears', async () => {
    await withTempDir('database-session-deleted-', async directory => {
        const path = join(directory, 'selected.sqlite');
        openSqliteDatabaseSync(path).close();
        const owner = await openHarness({ directory, rootPath: directory, requester: 'owner', separateUsers: false,
            sessionAccess: () => true });
        await unlink(path);
        const answer = await owner.sessionRows();
        expect(answer, text(answer)).toMatchObject({
            status: 'failed', code: 'ENOENT', message: expect.stringContaining('no such file or directory'),
            data: { code: 'ENOENT', message: expect.stringContaining(path) },
        });
    });
});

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
