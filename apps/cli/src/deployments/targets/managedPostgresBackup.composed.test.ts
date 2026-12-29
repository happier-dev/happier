import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import nacl from 'tweetnacl';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { TLSSocket } from 'node:tls';
import { promisify } from 'node:util';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1, readOwnedNoticeArtifactV1, projectAccountNoticeInboxItemV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import * as identityStore from '@/daemon/identity/store';
import { encodeBase64 } from '@happier-dev/protocol';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { sealMachineSecretGrant } from '@/deployments/secrets/machineSecretGrant';
import { machineSecretGrantTestIssuer, machineSecretGrantTestKeys, readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { authorizePluginExecLaunchForHost } from '@/plugins/runtime/invocation/services/exec';
import { existsSync, readFileSync } from 'node:fs';
import {
    buildManagedPostgresContainerEnv,
    buildManagedPostgresDockerClientArgs,
    createManagedPostgresBackupPortForHost,
    restoreManagedPostgresArchive,
    executeManagedPostgresBackupForHost,
    executeManagedPostgresRestoreForHost,
    MANAGED_POSTGRES_CUSTOM_CA_CONTAINER_PATH,
    prepareManagedPostgresLibpqEnv,
    resolveManagedPostgresClientImage,
} from './managedPostgresBackup';
import { createOwnServerNativeRuntime } from './ownServer/nativeRuntime';
import { createDeploymentBackupActionForHost } from '../actions/backups';
import { createDeploymentRestoreActionForHost } from '../actions/restore';
import { createOwnServerDeploymentExecutor } from './ownServer/ownServerDeploymentExecutor';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DeploymentBackupRunResultV1Schema } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions';
import type { DeploymentBackupConfigurationV1 } from '@happier-dev/deployments/contracts/v1';
import type { ResticRequestV1 } from '@happier-dev/deployments';

afterEach(() => vi.restoreAllMocks());

const REPO_ID = 'a'.repeat(64);
const SNAPSHOT_ID = 'b'.repeat(64);
const TREE_ID = 'c'.repeat(64);
const SECRET_PASS = 'super-secret-pg-pass-99';
const PASS_LINE = `ep-cool-123.neon.tech:5432:neondb:neon_user:${SECRET_PASS}\n`;
const SECRET_URL = `postgresql://neon_user:${SECRET_PASS}@ep-cool-123.neon.tech:5432/neondb?sslmode=require`;

function createManagedRestoreNoticeHome(accountId: string, environmentId: string) {
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, sid: 'managed-restore-fixture' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null };
    const serverHttpBaseUrl = 'http://managed-restore-notice-home.test';
    const rows = new Map<string, { id: string } & Record<string, unknown>>();
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
        const path = new URL(url).pathname;
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (path === '/v1/account/encryption/currentness') {
            return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
        }
        if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(url, [...rows.values()]) };
        const row = rows.get(path.split('/')[3]!);
        return { status: row ? 200 : 404, data: row ?? {} };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url: string, body: unknown) => {
        const path = new URL(url).pathname;
        if (path === '/v3/automations/query') return { status: 200, data: { automations: [], nextCursor: null } };
        if (path === '/v1/artifacts/read') return artifactReadResponse(body, id => rows.get(id) ?? null);
        expect(path).toMatch(/^\/v1\/artifacts(?:\/|$)/);
        const mutation = readCarrierMutation(body);
        const id = typeof mutation.id === 'string' ? mutation.id : path.split('/').at(-1)!;
        const version = Number(rows.get(id)?.bodyVersion ?? 0) + 1;
        rows.set(id, { ...rows.get(id), ...mutation, id, ownerAccountId: accountId, access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', headerVersion: version, bodyVersion: version,
            seq: version, createdAt: 1, updatedAt: version });
        return { status: 200, data: { id, success: true, headerVersion: version, bodyVersion: version } };
    });
    const store = createCredentialedAccountArtifactStore(credentials);
    const listRestoreNotices = () => runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
        const headers = await store.list({ kinds: [ACCOUNT_NOTICE_ARTIFACT_KIND_V1] });
        return (await Promise.all(headers.items.map(async ({ artifactId }) => {
            const artifact = await store.read(artifactId, { includeSharedAudience: false });
            const notice = artifact && readOwnedNoticeArtifactV1(artifact, accountId);
            return artifact && notice?.kind === ACCOUNT_NOTICE_ARTIFACT_KIND_V1 && notice.source.kind === 'host'
                && notice.source.topic === 'service_health' && notice.source.subject.kind === 'backup'
                && notice.source.subject.environmentId === environmentId && notice.source.subject.check === 'restore'
                ? [{ artifact, notice }] : [];
        }))).flat();
    });
    return { credentials, serverHttpBaseUrl, listRestoreNotices };
}

function backupConfig(environmentId: string, targetLinkId: string): DeploymentBackupConfigurationV1 {
    return {
        configRevision: 1,
        destinationRef: { pluginId: 'happier.backup.destinations', localId: 's3' },
        occurrenceId: 'occ-1',
        config: { bucket: 'test-backups' },
        credentialBindings: [],
        sources: [{ kind: 'dump', sourceId: `dump:${targetLinkId}`, service: targetLinkId, consistency: 'logical', managedTargetLinkId: targetLinkId }],
        ownership: { environmentId, prefix: `env/${environmentId}` },
        retention: { kind: 'keep', daily: 7 },
    };
}

function createManagedEnvironment(input: Readonly<{
    serverId: string;
    machineId: string;
    targetLinkId: string;
    engine: string;
    pluginId?: string;
    controllerMachineId?: string;
}>) {
    const pluginId = input.pluginId ?? 'happier.deployment.neon';
    const targetLink = createDeploymentTargetLinkHeaderV1({
        id: input.targetLinkId,
        role: 'data',
        targetKind: 'neon',
        machines: [],
        members: [],
        source: { kind: 'plugin', contribution: { pluginId, localId: 'database' } },
    });
    const baseHeader = createDeploymentEnvironmentHeaderV1({
        serverId: input.serverId,
        controllerMachineId: input.controllerMachineId ?? input.machineId,
    });
    const { runtimeTargetLinkId: _runtime, ...header } = baseHeader;
    const detail = createDeploymentEnvironmentDetailV1({
        environment: header,
        targetLinks: [{
            targetLink,
            content: {
                data: { engine: input.engine, version: '17' },
                credentialPrincipal: {
                    kind: 'account',
                    accountId: 'owner',
                    purpose: { consumer: { pluginId, localId: 'database' }, purpose: 'deploy-manage' },
                    target: { kind: 'account', account: { service: { pluginId, localId: 'database' }, accountId: 'tok' } },
                },
                providerIdentity: { providerAccountId: 'org-1', providerResourceId: 'proj-1', providerEnvironment: 'main' },
                providerEnvironment: { kind: 'native', selection: { branchId: 'main' } },
            },
        }],
    });
    return {
        ...detail,
        content: {
            ...detail.content,
            backup: backupConfig(detail.environment.id, input.targetLinkId),
        },
    };
}

describe('managed PostgreSQL portable backup & restore', () => {
    it('keeps the escaped libpq password on stdin and refuses newline-delimited connection fields', async () => {
        const password = 'pass:word\\escape';
        const connectionString = `postgresql://dbuser:${encodeURIComponent(password)}@db.example/%2A`;
        const prepared = await prepareManagedPostgresLibpqEnv({
            connectionString, tls: { trust: 'encrypted_unverified' },
        });
        try {
            expect(prepared.env).not.toHaveProperty('PGPASSWORD');
            expect(JSON.stringify(prepared.env)).not.toContain(password);
            expect(Buffer.from(prepared.pgPassLine).toString())
                .toBe('db.example:5432:\\*:dbuser:pass\\:word\\\\escape\n');
        } finally {
            await prepared.dispose();
        }
        await expect(prepareManagedPostgresLibpqEnv({
            connectionString: 'postgresql://dbuser:pass%0Aword@db.example/app',
            tls: { trust: 'encrypted_unverified' },
        })).rejects.toMatchObject({ code: 'database_connection_unavailable' });
    });

    it.each(['entire database', 'project scope', 'a newer destination'] as const)('backs up, verifies, and restores %s using stdin for the password', async scope => {
        await withTempDir('managed-pg-backup-', async root => {
            const identity = await identityStore.readOrCreateInstallationIdentity(join(root, 'identity.json'));
            vi.spyOn(identityStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
            vi.spyOn(identityStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(identity);

            const serverId = 'home';
            const machineId = 'machine-controller';
            const targetLinkId = 'managed-neon-pg';
            const environment = createManagedEnvironment({ serverId, machineId, targetLinkId, engine: 'postgres' });
            const postgresScope = scope === 'project scope' ? {
                includedSchemas: ['Public.Project', 'public'],
                includedExtensions: ['project_tool'],
                excludedSchemas: [{ name: 'extensions', projectObjectCount: 3 }],
            } : undefined;
            const archiveScope = postgresScope ? { postgresScope } : {};
            const dumpArgs = ['-Fc', '--no-owner', '--no-acl', ...(postgresScope
                ? ['--schema="Public.Project"', '--schema="public"', '--extension="project_tool"'] : [])];

            const dumpPayload = Buffer.from('PGDMP-managed-postgres-archive-bytes-v1');
            const dumpChecksum = createHash('sha256').update(dumpPayload).digest('hex');
            const safetySnapshotId = 'e'.repeat(64);
            const safetyTreeId = 'f'.repeat(64);
            // Every dump is one more snapshot, in the order the repository received them.
            const trees = new Map([[SNAPSHOT_ID, TREE_ID], [safetySnapshotId, safetyTreeId],
                ...['1', '2', '3'].map(digit => [digit.repeat(64), `${digit}f`.repeat(32)] as const)]);
            const latePayload = Buffer.concat([dumpPayload, Buffer.from('-row-written-after-prepare')]);
            let databasePayload = dumpPayload;
            let refuseSafetyDump = false;
            let failPgRestore = false;
            let accessNotRestored: readonly string[] = [];
            let databaseReachable = true;
            const storedDumps = new Map<string, Buffer>();
            const repositoryOf = new Map<string, string>();
            // The recorded repository takes no new backup any more, like a Vault that lapsed or is full.
            let recordedIsReadOnly = false;
            const pgCalls: Array<{ tool: 'pg_dump' | 'pg_restore'; argv: readonly string[]; env: Readonly<Record<string, string>>; passLine: string }> = [];

            const operations: Array<{ snapshot: ActionOperationSnapshotV1; input: Record<string, unknown> }> = [];
            const preparedById = new Map<string, ActionOperationSnapshotV1>();

            const { credentials, serverHttpBaseUrl, listRestoreNotices } = createManagedRestoreNoticeHome(environment.environment.createdByAccountId,
                environment.environment.id);
            const executor = createOwnServerDeploymentExecutor({
                credentials,
                serverId,
                serverHttpBaseUrl,
                machineId,
                readEnvironment: async () => environment,
                readReceipt: async () => { throw new Error('Managed PostgreSQL backup must not require an own-server receipt'); },
                writeTransition: async () => { throw new Error('Managed PostgreSQL backup must not write own-server receipt transitions'); },
                runtime: {
                    acquire: async () => { throw new Error('Managed PostgreSQL backup must not acquire own-server Compose runtime'); },
                },
                managedPostgresBackup: {
                    async resolveConnection({ targetLinkId: linkId, access, includeBackupScope }) {
                        expect(linkId).toBe(targetLinkId);
                        expect(access === 'read' || access === 'write').toBe(true);
                        return {
                            connectionString: SECRET_URL,
                            tls: { trust: 'verified' as const },
                            ...(includeBackupScope ? archiveScope : {}),
                        };
                    },
                    async withRepository({ configuration, vaultOperation, repository: recorded }, effect) {
                        const repository = recorded?.repository ?? `s3:https://s3.test/${String(configuration.config.bucket)}`;
                        if (recordedIsReadOnly && vaultOperation === 'backup' && repository.endsWith('/test-backups')) {
                            throw Object.assign(new Error('vault_quota_exceeded'), { code: 'vault_quota_exceeded' });
                        }
                        return effect({
                            access: {
                                repository,
                                passwordFilePath: '/run/happier/backup/password',
                                credentialFiles: [],
                                environmentVariableNames: [],
                            },
                            signal: new AbortController().signal,
                            async executeRestic(request: ResticRequestV1) {
                                const argv = request.argv;
                                if (argv.includes('cat') && argv.includes('config')) {
                                    return { kind: 'completed', exitCode: 0, stdout: JSON.stringify({ id: REPO_ID, version: 2 }), stdoutTruncated: false };
                                }
                                if (argv.includes('cat') && (argv.includes('tree') || argv.includes('blob'))) {
                                    const snapshotId = [...trees].find(([, tree]) => argv.includes(tree))?.[0] ?? SNAPSHOT_ID;
                                    return {
                                        kind: 'completed', exitCode: 0, stdoutTruncated: false,
                                        stdout: JSON.stringify({ nodes: [{ name: `${targetLinkId}.dump`, type: 'file', size: storedDumps.get(snapshotId)!.byteLength }] }),
                                    };
                                }
                                if (argv.includes('snapshots')) {
                                    return {
                                        kind: 'completed', exitCode: 0, stdoutTruncated: false,
                                        stdout: JSON.stringify([...storedDumps.keys()].filter(id => repositoryOf.get(id) === repository).filter((id, _index, ids) => !ids.some(each => argv.includes(each)) || argv.includes(id)).map(id => ({
                                            id, tree: trees.get(id), hostname: `happier-env-${environment.environment.id}`,
                                            time: '2026-12-12T20:00:00Z',
                                            paths: [`/${targetLinkId}.dump`],
                                            tags: ['happier', `env:${environment.environment.id}`, `src:dump:${targetLinkId}`, 'kind:dump'],
                                        }))),
                                    };
                                }
                                if (argv.includes('dump')) {
                                    const data = storedDumps.get(argv[argv.indexOf('dump') + 1]!)!;
                                    return {
                                        kind: 'completed', exitCode: 0, stdout: '', stdoutTruncated: false,
                                        stdoutBytes: data.byteLength, stdoutChecksumSha256: createHash('sha256').update(data).digest('hex'),
                                    };
                                }
                                throw new Error(`Unexpected restic command: ${argv.join(' ')}`);
                            },
                            async executePgDumpToRestic({ argv, env, pgPassLine, resticRequest }) {
                                pgCalls.push({ tool: 'pg_dump', argv, env, passLine: Buffer.from(pgPassLine).toString() });
                                expect(resticRequest.argv).toContain('backup');
                                expect(vaultOperation).toBe('backup');
                                if (refuseSafetyDump) return {
                                    kind: 'completed', exitCode: 0, stdout: '', stdoutTruncated: false,
                                    producer: { exitCode: 1, checksumSha256: dumpChecksum },
                                };
                                const snapshotId = [...trees.keys()].find(id => !storedDumps.has(id))!;
                                storedDumps.set(snapshotId, databasePayload);
                                repositoryOf.set(snapshotId, repository);
                                return {
                                    kind: 'completed', exitCode: 0, stdoutTruncated: false,
                                    stdout: JSON.stringify({
                                        message_type: 'summary',
                                        snapshot_id: snapshotId,
                                        total_bytes_processed: databasePayload.byteLength,
                                        total_files_processed: 1,
                                    }),
                                    producer: { exitCode: 0, checksumSha256: createHash('sha256').update(databasePayload).digest('hex') },
                                };
                            },
                            async executeResticToPgRestore({ argv, env, pgPassLine, resticRequest }) {
                                pgCalls.push({ tool: 'pg_restore', argv, env, passLine: Buffer.from(pgPassLine).toString() });
                                expect(resticRequest.argv).toContain('dump');
                                const data = storedDumps.get(resticRequest.argv[resticRequest.argv.indexOf('dump') + 1]!)!;
                                if (!databaseReachable) return restoreManagedPostgresArchive({ connectionString: 'postgresql://owner@127.0.0.1:1/neondb' },
                                    async () => { throw new Error('The import must not begin'); });
                                if (failPgRestore) return { kind: 'completed', exitCode: 1, stdout: '', stdoutTruncated: false, stderr: 'refused', stderrTruncated: false, accessNotRestored,
                                    producer: { exitCode: 0, checksumSha256: createHash('sha256').update(data).digest('hex'), bytes: data.byteLength } };
                                databasePayload = data;
                                return {
                                    kind: 'completed', exitCode: 0, stdout: '', stdoutTruncated: false, accessNotRestored,
                                    producer: { exitCode: 0, checksumSha256: createHash('sha256').update(data).digest('hex'), bytes: data.byteLength },
                                };
                            },
                        });
                    },
                },
            });

            const backupAction = createDeploymentBackupActionForHost({
                serverId, machineId, assertCurrent: async () => {},
                readBackupOperations: async () => operations as never,
                backup: executor.backup,
            });
            const restoreAction = createDeploymentRestoreActionForHost({
                serverId, machineId, assertCurrent: async () => {},
                readBackupOperations: async () => operations as never,
                readPreparation: async opId => preparedById.get(opId) ?? null,
                restore: executor.restore,
            });

            // 1. Run backup on managed PostgreSQL link (no deploymentId required)
            const backupInput = {
                serverId,
                environmentId: environment.environment.id,
                machineId,
                installationId: identity.installationId,
                targetLinkId,
                expectedRevision: environment.environment.revision,
                configRevision: 1,
            };
            const backupResult = await backupAction('deployments.backups.run', backupInput, {
                operationAcceptance: { actionId: 'deployments.backups.run', operationId: 'op-backup-1', accept() {} },
            });
            expect(backupResult).toMatchObject({
                kind: 'verified',
                operationId: 'op-backup-1',
                manifests: [expect.objectContaining({
                    environmentId: environment.environment.id,
                    sourceId: `dump:${targetLinkId}`,
                    kind: 'dump',
                    producerChecksumSha256: dumpChecksum,
                    schemaVersion: postgresScope ? 2 : 1,
                    ...archiveScope,
                })],
                restoreCaptures: [expect.objectContaining({
                    sourceFormat: 'postgresCustom',
                    target: { service: targetLinkId, adapter: 'postgres-v1', database: 'neondb' },
                    source: expect.objectContaining({ schemaVersion: postgresScope ? 2 : 1,
                        producerChecksumSha256: dumpChecksum, ...archiveScope }),
                })],
            });
            expect(DeploymentBackupRunResultV1Schema.safeParse(backupResult).success).toBe(!postgresScope);
            // Zero secret leakage in receipt
            expect(JSON.stringify(backupResult)).not.toContain(SECRET_PASS);
            expect(JSON.stringify(backupResult)).not.toContain(SECRET_URL);

            // Assert pg_dump argv has NO credentials and env carries libpq vars
            expect(pgCalls).toHaveLength(1);
            expect(pgCalls[0]!.tool).toBe('pg_dump');
            expect(pgCalls[0]!.argv).toEqual(dumpArgs);
            expect(pgCalls[0]!.argv.join(' ')).not.toContain(SECRET_PASS);
            expect(pgCalls[0]!.argv.join(' ')).not.toContain('neon_user');
            expect(pgCalls[0]!.argv.join(' ')).not.toContain('ep-cool-123.neon.tech');
            expect(pgCalls[0]!.passLine).toBe(PASS_LINE);
            expect(pgCalls[0]!.env).not.toHaveProperty('PGPASSWORD');
            expect(pgCalls[0]!.env).toMatchObject({
                PGHOST: 'ep-cool-123.neon.tech',
                PGPORT: '5432',
                PGUSER: 'neon_user',
                PGDATABASE: 'neondb',
                PGSSLMODE: 'verify-full',
            });

            // Record backup operation so restore can reference it
            operations.push({
                snapshot: {
                    operationId: 'op-backup-1',
                    actionId: 'deployments.backups.run',
                    state: 'succeeded',
                    createdAt: 1,
                    updatedAt: 2,
                    settledAt: 2,
                    result: backupResult,
                } as ActionOperationSnapshotV1,
                input: backupInput,
            });

            const verified = await backupAction('deployments.backups.verify', {
                ...backupInput, backupOperationId: 'op-backup-1', snapshotId: SNAPSHOT_ID, level: 'manifestReadBack',
            }, { operationAcceptance: { actionId: 'deployments.backups.verify', operationId: 'op-verify-1', accept() {} } });
            expect(verified).toMatchObject({ kind: 'verified', verified: true, snapshotId: SNAPSHOT_ID,
                ...(postgresScope ? { schemaVersion: 2 } : {}), ...archiveScope });
            const history = await backupAction('deployments.backups.history', backupInput, {});
            expect(history).toMatchObject({ ...(postgresScope ? { schemaVersion: 2 } : {}),
                history: { entries: [{ operationId: 'op-backup-1',
                ...(postgresScope ? { excludedPostgresSchemas: postgresScope.excludedSchemas } : {}),
            }] } });

            if (scope === 'a newer destination') {
                recordedIsReadOnly = true;
                environment.content.backup = { ...backupConfig(environment.environment.id, targetLinkId), config: { bucket: 'newer-backups' } };
            }

            // 2. Prepare restore on managed PostgreSQL link
            const prepareInput = {
                mode: 'prepare' as const,
                serverId,
                environmentId: environment.environment.id,
                machineId,
                installationId: identity.installationId,
                targetLinkId,
                expectedRevision: environment.environment.revision,
                source: { kind: 'repository' as const, snapshotId: SNAPSHOT_ID, backupOperationId: 'op-backup-1' },
            };
            const prepared = await restoreAction(prepareInput, {
                operationAcceptance: { actionId: 'deployments.backups.restore', operationId: 'op-prepare-1', accept() {} },
            });
            expect(prepared).toMatchObject({ kind: 'prepared', operationId: 'op-prepare-1' });
            expect(storedDumps.has(safetySnapshotId)).toBe(false);
            expect(await listRestoreNotices()).toEqual([]);
            expect(JSON.stringify(prepared)).not.toContain(SECRET_PASS);
            expect(JSON.stringify(prepared)).not.toContain(SECRET_URL);

            preparedById.set('op-prepare-1', {
                operationId: 'op-prepare-1',
                actionId: 'deployments.backups.restore',
                state: 'succeeded',
                createdAt: 3,
                updatedAt: 4,
                settledAt: 4,
                result: prepared,
            } as ActionOperationSnapshotV1);

            // 3. Confirm restore on managed PostgreSQL link
            const confirmInput = {
                ...prepareInput,
                mode: 'confirm' as const,
                prepareOperationId: 'op-prepare-1',
            };
            databasePayload = latePayload;
            refuseSafetyDump = true;
            const refused = await restoreAction(confirmInput, {
                operationAcceptance: { actionId: 'deployments.backups.restore', operationId: 'op-refused-confirm', accept() {} },
            });
            expect(refused).toMatchObject({ kind: 'notActivated', evidence: { code: 'backup_failed' } });
            expect(pgCalls.some(call => call.tool === 'pg_restore')).toBe(false);
            expect(databasePayload).toEqual(latePayload);

            await vi.waitFor(async () => expect((await listRestoreNotices()).length,
                'the admitted managed Confirm failure must reach C1').toBe(1));
            const [opened] = await listRestoreNotices();
            if (!opened) throw new Error('The admitted managed Confirm omitted the persisted Updates item');
            expect(opened.notice).toMatchObject({ healthPhase: 'open', resolved: false,
                page: { kind: 'host', page: 'environment', targetLinkId, environment: { environmentId: environment.environment.id } },
                source: { subject: { kind: 'backup', check: 'restore', environmentId: environment.environment.id } } });
            expect(opened.notice.recoveryChoices).toBeUndefined();
            expect(projectAccountNoticeInboxItemV1({ artifactId: opened.artifact.artifactId, serverId, createdAt: opened.artifact.createdAt,
                header: opened.notice, pageRoute: '/inbox?view=updates' })).toMatchObject({ view: 'updates', read: false });

            const rechecked = await restoreAction(prepareInput, {
                operationAcceptance: { actionId: 'deployments.backups.restore', operationId: 'op-prepare-2', accept() {} },
            });
            expect(rechecked).toMatchObject({ kind: 'prepared', operationId: 'op-prepare-2' });
            preparedById.set('op-prepare-2', {
                operationId: 'op-prepare-2', actionId: 'deployments.backups.restore', state: 'succeeded',
                createdAt: 5, updatedAt: 6, settledAt: 6, result: rechecked,
            } as ActionOperationSnapshotV1);
            expect(await listRestoreNotices()).toEqual([opened]);

            refuseSafetyDump = false;
            const confirmed = await restoreAction({ ...confirmInput, prepareOperationId: 'op-prepare-2' }, {
                operationAcceptance: { actionId: 'deployments.backups.restore', operationId: 'op-confirm-1', accept() {} },
            });
            expect(confirmed).toMatchObject({
                kind: 'restored', verified: true, nextAction: 'none',
                evidence: { destination: { adapter: 'managed-postgres-v1' },
                    source: expect.objectContaining({ producerChecksumSha256: dumpChecksum, ...archiveScope }),
                    safetyBackup: { manifests: [{ schemaVersion: postgresScope ? 2 : 1,
                        snapshot: { snapshotId: safetySnapshotId }, ...archiveScope }] } },
            });
            expect(confirmed).not.toMatchObject({ steps: expect.arrayContaining([{ id: 'health', status: 'completed' }]) });
            await vi.waitFor(async () => {
                const retained = await listRestoreNotices();
                expect(retained).toHaveLength(1);
                expect(retained[0]).toMatchObject({ artifact: { artifactId: opened.artifact.artifactId },
                    notice: { healthPhase: 'recovered' } });
            });
            expect(pgCalls.filter(call => call.tool === 'pg_dump').map(call => call.argv)).toEqual([dumpArgs, dumpArgs, dumpArgs]);
            expect(storedDumps.get(safetySnapshotId)).toEqual(latePayload);
            expect(databasePayload).toEqual(dumpPayload);
            expect(JSON.stringify(confirmed)).not.toContain(SECRET_PASS);
            expect(JSON.stringify(confirmed)).not.toContain(SECRET_URL);

            // Assert pg_restore argv has NO credentials and env carries libpq vars
            const restoreCall = pgCalls.find(call => call.tool === 'pg_restore');
            expect(restoreCall).toBeDefined();
            expect(restoreCall!.argv).toEqual([
                '--no-owner', '--no-acl', '--clean', '--if-exists', '--exit-on-error', '--single-transaction',
                '--dbname=postgresql:///',
            ]);
            expect(restoreCall!.argv.join(' ')).not.toContain(SECRET_PASS);
            expect(restoreCall!.argv.join(' ')).not.toContain('neon_user');
            expect(restoreCall!.argv.join(' ')).not.toContain('ep-cool-123.neon.tech');
            expect(restoreCall!.passLine).toBe(PASS_LINE);
            expect(restoreCall!.env).not.toHaveProperty('PGPASSWORD');
            expect(restoreCall!.env).toMatchObject({
                PGHOST: 'ep-cool-123.neon.tech',
                PGPORT: '5432',
                PGUSER: 'neon_user',
                PGDATABASE: 'neondb',
                PGSSLMODE: 'verify-full',
            });

            // 4. The copy each confirm took is the way back, also when the restore itself then failed.
            const settle = (operationId: string, input: Record<string, unknown>, result: unknown) => operations.push({ input,
                snapshot: { operationId, actionId: 'deployments.backups.restore', state: 'succeeded', createdAt: 7, updatedAt: 8,
                    settledAt: 8 + operations.length, result: JSON.parse(JSON.stringify(result)) } as ActionOperationSnapshotV1 });
            const offered = async () => {
                const inventory = await backupAction('deployments.backups.inventory', backupInput, {
                    operationAcceptance: { actionId: 'deployments.backups.inventory', operationId: 'op-inventory', accept() {} } });
                if (!('snapshots' in inventory)) throw new Error(`Inventory refused: ${JSON.stringify(inventory)}`);
                return Object.fromEntries(inventory.snapshots.map(entry => [entry.snapshot.snapshotId,
                    'backupOperationId' in entry.verification ? entry.verification.backupOperationId : entry.verification.kind]));
            };
            const restoreCopy = async (backupOperationId: string, run: string) => {
                const input = { ...prepareInput, source: { kind: 'repository' as const, snapshotId: safetySnapshotId, backupOperationId } };
                const again = await restoreAction(input, {
                    operationAcceptance: { actionId: 'deployments.backups.restore', operationId: `prepare-${run}`, accept() {} } });
                expect(again).toMatchObject({ kind: 'prepared', evidence: { native: { prepared: {
                    source: { snapshot: { snapshotId: safetySnapshotId } },
                    destination: { adapter: 'managed-postgres-v1', targetLinkId, database: 'neondb' } } } } });
                preparedById.set(`prepare-${run}`, { operationId: `prepare-${run}`, actionId: 'deployments.backups.restore',
                    state: 'succeeded', createdAt: 7, updatedAt: 8, settledAt: 8, result: again } as ActionOperationSnapshotV1);
                const confirm = { ...input, mode: 'confirm' as const, prepareOperationId: `prepare-${run}` };
                const result = await restoreAction(confirm, {
                    operationAcceptance: { actionId: 'deployments.backups.restore', operationId: `confirm-${run}`, accept() {} } });
                settle(`confirm-${run}`, confirm, result);
                return result;
            };
            settle('op-confirm-1', { ...confirmInput, prepareOperationId: 'op-prepare-2' }, confirmed);
            if (scope === 'a newer destination') {
                expect(repositoryOf.get(safetySnapshotId)).toBe('s3:https://s3.test/newer-backups');
                expect(await offered()).toEqual({ [safetySnapshotId]: 'op-confirm-1' });
                expect(await restoreCopy('op-confirm-1', 'back')).toMatchObject({ kind: 'restored' });
                expect(databasePayload).toEqual(latePayload);
                return;
            }
            expect(await offered()).toEqual({ [SNAPSHOT_ID]: 'op-backup-1', [safetySnapshotId]: 'op-confirm-1' });

            failPgRestore = true;
            accessNotRestored = ['GRANT SELECT ON TABLE public.orders TO shop_app: 42704'];
            // Whatever the outcome, where access differs is named beside it.
            expect(await restoreCopy('op-confirm-1', 'failed')).toMatchObject({ kind: 'recoveryRequired', nextAction: 'checkServiceHealth',
                evidence: { accessNotRestored, nativeFailure: { exitCode: 1, stderr: 'refused' } } });
            expect(databasePayload).toEqual(dumpPayload);
            expect(await offered()).toMatchObject({ ['1'.repeat(64)]: 'confirm-failed' });

            failPgRestore = false;
            // Applied, but some access could not be given back.
            expect(await restoreCopy('op-confirm-1', 'back')).toMatchObject({ kind: 'recoveryRequired', nextAction: 'inspectManagedDatabase',
                evidence: { code: 'restore_snapshot_incomplete', accessNotRestored } });
            expect(databasePayload).toEqual(latePayload);
            expect(await offered()).toMatchObject({ ['2'.repeat(64)]: 'confirm-back' });

            databaseReachable = false;
            const unread = await restoreCopy('op-confirm-1', 'unread');
            expect(unread).toMatchObject({ kind: 'notActivated', nextAction: 'none', evidence: { code: 'restore_failed' } });
            expect(JSON.stringify(unread)).not.toContain('127.0.0.1');
            expect(databasePayload).toEqual(latePayload);
        });
    });

    it('publishes the admitted native backup failure in the managed Environment Updates', async () => {
        await withTempDir('managed-pg-scrub-', async root => {
            const identity = await identityStore.readOrCreateInstallationIdentity(join(root, 'identity.json'));
            vi.spyOn(identityStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
            vi.spyOn(identityStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(identity);

            const serverId = 'home';
            const machineId = 'machine-controller';
            const targetLinkId = 'managed-neon-pg';
            const environment = createManagedEnvironment({ serverId, machineId, targetLinkId, engine: 'postgres' });

            const accountId = environment.environment.createdByAccountId;
            const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, sid: 'managed-backup-fixture' })).toString('base64url')}.signature`;
            const credentials = { token, encryption: null };
            const serverHttpBaseUrl = 'http://managed-notice-home.test';
            const rows = new Map<string, { id: string } & Record<string, unknown>>();
            vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
                const path = new URL(url).pathname;
                if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                if (path === '/v1/account/encryption/currentness') {
                    return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
                }
                if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(url, [...rows.values()]) };
                const row = rows.get(path.split('/')[3]!);
                return { status: row ? 200 : 404, data: row ?? {} };
            });
            vi.spyOn(axios, 'post').mockImplementation(async (url: string, input: unknown) => {
                const path = new URL(url).pathname;
                if (path === '/v3/automations/query') return { status: 200, data: { automations: [], nextCursor: null } };
                if (path === '/v1/artifacts/read') return artifactReadResponse(input, id => rows.get(id) ?? null);
                expect(path).toMatch(/^\/v1\/artifacts(?:\/|$)/);
                const mutation = readCarrierMutation(input);
                const id = typeof mutation.id === 'string' ? mutation.id : path.split('/').at(-1)!;
                const version = Number(rows.get(id)?.bodyVersion ?? 0) + 1;
                rows.set(id, { ...rows.get(id), ...mutation, id, ownerAccountId: accountId, access: 'owner',
                    publicAudience: 'none', encryptionMode: 'plain', headerVersion: version, bodyVersion: version,
                    seq: version, createdAt: 1, updatedAt: version });
                return { status: 200, data: { id, success: true, headerVersion: version, bodyVersion: version } };
            });

            let failDump = true;
            const dump = Buffer.from('managed-pg-dump\n');
            const dumpChecksum = createHash('sha256').update(dump).digest('hex');
            const executor = createOwnServerDeploymentExecutor({
                credentials,
                serverId, serverHttpBaseUrl, machineId,
                readEnvironment: async () => environment,
                readReceipt: async () => { throw new Error('unused'); },
                writeTransition: async () => { throw new Error('unused'); },
                runtime: { acquire: async () => { throw new Error('unused'); } },
                managedPostgresBackup: {
                    async resolveConnection() {
                        return { connectionString: SECRET_URL, tls: { trust: 'verified' as const } };
                    },
                    async withRepository(_input, effect) {
                        return effect({
                            access: { repository: 's3:https://s3.test/b', passwordFilePath: '/p', credentialFiles: [], environmentVariableNames: [] },
                            signal: new AbortController().signal,
                            async executeRestic({ argv }) {
                                if (argv.includes('config')) return { kind: 'completed', exitCode: 0,
                                    stdout: JSON.stringify({ id: REPO_ID, version: 2 }), stdoutTruncated: false };
                                if (argv.includes('snapshots')) return { kind: 'completed', exitCode: 0, stdoutTruncated: false,
                                    stdout: JSON.stringify([{ id: SNAPSHOT_ID, tree: TREE_ID, hostname: `happier-env-${environment.environment.id}`,
                                        time: '2026-12-12T20:00:00Z', paths: [`/${targetLinkId}.dump`],
                                        tags: ['happier', `env:${environment.environment.id}`, `src:dump:${targetLinkId}`, 'kind:dump'] }]) };
                                if (argv.includes('tree') || argv.includes('blob')) return { kind: 'completed', exitCode: 0, stdoutTruncated: false,
                                    stdout: JSON.stringify({ nodes: [{ name: `${targetLinkId}.dump`, type: 'file', size: dump.byteLength }] }) };
                                if (argv.includes('dump')) return { kind: 'completed', exitCode: 0, stdout: '', stdoutTruncated: false,
                                    stdoutBytes: dump.byteLength, stdoutChecksumSha256: dumpChecksum };
                                throw new Error('Unrecognized Restic command for the managed backup');
                            },
                            async executePgDumpToRestic() {
                                if (failDump) return {
                                    kind: 'completed', exitCode: 1, stdout: '', stdoutTruncated: false,
                                    stderr: 'pg_dump: error: connection failed', stderrTruncated: false,
                                    producer: { exitCode: 1, checksumSha256: dumpChecksum },
                                };
                                return { kind: 'completed', exitCode: 0, stdoutTruncated: false,
                                    stdout: JSON.stringify({ message_type: 'summary', snapshot_id: SNAPSHOT_ID,
                                        total_bytes_processed: dump.byteLength, total_files_processed: 1 }),
                                    producer: { exitCode: 0, checksumSha256: dumpChecksum } };
                            },
                            async executeResticToPgRestore() { throw new Error('unused'); },
                        });
                    },
                },
            });

            const backupAction = createDeploymentBackupActionForHost({
                serverId, machineId, assertCurrent: async () => {},
                backup: executor.backup,
            });
            const backupInput = { serverId, environmentId: environment.environment.id, machineId,
                installationId: identity.installationId, targetLinkId,
                expectedRevision: environment.environment.revision, configRevision: 1 };
            const runBackup = (operationId: string, input = backupInput) => backupAction('deployments.backups.run', input, {
                operationAcceptance: { actionId: 'deployments.backups.run', operationId, accept() {} },
            });
            const failed = await runBackup('op-fail-1');
            expect(failed).toMatchObject({ ok: false, errorCode: 'backup_failed' });

            await vi.waitFor(() => expect(rows.size, 'the admitted managed Run failure must reach C1').toBe(1));
            const artifactId = [...rows.keys()][0]!;
            const store = createCredentialedAccountArtifactStore(credentials);
            const readNotice = async () => {
                const artifact = await runWithServerHttpBaseUrl(serverHttpBaseUrl,
                    () => store.read(artifactId, { includeSharedAudience: false }));
                return artifact && readOwnedNoticeArtifactV1(artifact, accountId);
            };
            const header = await readNotice();
            expect(header).toMatchObject({ type: 'update', healthPhase: 'open', resolved: false,
                source: { subject: { kind: 'backup', environmentId: environment.environment.id, check: 'run' } } });
            if (header?.kind !== ACCOUNT_NOTICE_ARTIFACT_KIND_V1) throw new Error('Expected the managed Environment notice');
            expect(header).toMatchObject({ recoveryChoices: [{ actionId: 'deployments.backups.run', input: backupInput }] });
            expect(projectAccountNoticeInboxItemV1({ artifactId, serverId, createdAt: 1, header, pageRoute: '/environment' }))
                .toMatchObject({ view: 'updates', read: false, focus: { id: artifactId } });
            const retained = rows.get(artifactId);
            expect(await runBackup('op-stale', { ...backupInput, configRevision: 2 }))
                .toMatchObject({ ok: false, errorCode: 'stale_input' });
            expect(rows.get(artifactId)).toEqual(retained);

            failDump = false;
            const recovered = await runBackup('op-exact-success');
            expect(recovered).toMatchObject({ kind: 'verified', operationId: 'op-exact-success',
                manifests: [expect.objectContaining({ snapshot: expect.objectContaining({ snapshotId: SNAPSHOT_ID }) })] });
            await vi.waitFor(async () => expect(await readNotice()).toMatchObject({
                healthPhase: 'recovered', resolved: false,
            }));
            expect([...rows.keys()]).toEqual([artifactId]);
        });
    });

    it('refuses non-PostgreSQL managed links (MySQL) and wrong controller machine cleanly', async () => {
        await withTempDir('managed-pg-refuse-', async root => {
            const identity = await identityStore.readOrCreateInstallationIdentity(join(root, 'identity.json'));
            vi.spyOn(identityStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
            vi.spyOn(identityStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(identity);

            const serverId = 'home';
            const machineId = 'machine-controller';
            const mysqlLinkId = 'managed-mysql';
            const mysqlEnv = createManagedEnvironment({ serverId, machineId, targetLinkId: mysqlLinkId, engine: 'mysql', pluginId: 'happier.deployment.railway' });
            const resolveSpy = vi.fn();

            const executor = createOwnServerDeploymentExecutor({
                credentials: { token: 'tok', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
                serverId, serverHttpBaseUrl: 'https://home.test', machineId,
                readEnvironment: async () => mysqlEnv,
                readReceipt: async () => { throw new Error('unused'); },
                writeTransition: async () => { throw new Error('unused'); },
                runtime: { acquire: async () => { throw new Error('unused'); } },
                managedPostgresBackup: {
                    resolveConnection: resolveSpy,
                    withRepository: async () => { throw new Error('must not open repository for MySQL'); },
                },
            });
            const backupAction = createDeploymentBackupActionForHost({
                serverId, machineId, assertCurrent: async () => {},
                backup: executor.backup,
            });
            const refusedMysql = await backupAction('deployments.backups.run', {
                serverId, environmentId: mysqlEnv.environment.id, machineId,
                installationId: identity.installationId, targetLinkId: mysqlLinkId,
                expectedRevision: mysqlEnv.environment.revision, configRevision: 1,
            }, {
                operationAcceptance: { actionId: 'deployments.backups.run', operationId: 'op-mysql-1', accept() {} },
            });
            expect(refusedMysql).toMatchObject({ ok: false, errorCode: 'unsupported_action' });
            expect(resolveSpy).not.toHaveBeenCalled();

            // Wrong controller machine
            const wrongControllerEnv = createManagedEnvironment({
                serverId, machineId, targetLinkId: 'managed-neon-pg', engine: 'postgres', controllerMachineId: 'other-machine',
            });
            const wrongExecutor = createOwnServerDeploymentExecutor({
                credentials: { token: 'tok', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
                serverId, serverHttpBaseUrl: 'https://home.test', machineId,
                readEnvironment: async () => wrongControllerEnv,
                readReceipt: async () => { throw new Error('unused'); },
                writeTransition: async () => { throw new Error('unused'); },
                runtime: { acquire: async () => { throw new Error('unused'); } },
                managedPostgresBackup: {
                    resolveConnection: resolveSpy,
                    withRepository: async () => { throw new Error('must not open repository for wrong controller'); },
                },
            });
            const wrongBackup = createDeploymentBackupActionForHost({
                serverId, machineId, assertCurrent: async () => {},
                backup: wrongExecutor.backup,
            });
            const refusedController = await wrongBackup('deployments.backups.run', {
                serverId, environmentId: wrongControllerEnv.environment.id, machineId,
                installationId: identity.installationId, targetLinkId: 'managed-neon-pg',
                expectedRevision: wrongControllerEnv.environment.revision, configRevision: 1,
            }, {
                operationAcceptance: { actionId: 'deployments.backups.run', operationId: 'op-wrong-1', accept() {} },
            });
            expect(refusedController).toMatchObject({ ok: false, errorCode: 'target_mismatch' });
            expect(resolveSpy).not.toHaveBeenCalled();
        });
    });

    it('refuses managed restore from another Environment or link before opening credentials', async () => {
        const serverId = 'home';
        const machineId = 'machine-controller';
        const targetLinkId = 'managed-neon-pg';
        const environment = createManagedEnvironment({ serverId, machineId, targetLinkId, engine: 'postgres' });
        const resolveConnection = vi.fn(async () => { throw new Error('opened destination credentials'); });
        const withRepository = vi.fn(async () => { throw new Error('opened backup repository'); });

        for (const origin of [
            { environmentId: 'other-environment', targetLinkId },
            { environmentId: environment.environment.id, targetLinkId: 'other-link' },
        ]) {
            await expect(executeManagedPostgresRestoreForHost({
                hostMachineId: machineId,
                environment,
                request: {
                    input: {
                        mode: 'prepare',
                        serverId, environmentId: environment.environment.id, machineId, targetLinkId,
                        installationId: 'installation', expectedRevision: environment.environment.revision,
                        source: { kind: 'repository', snapshotId: SNAPSHOT_ID, origin },
                    },
                    context: {
                        operationAcceptance: { actionId: 'deployments.backups.restore', operationId: 'prepare', accept() {} },
                    },
                },
                port: { resolveConnection, withRepository },
                signal: new AbortController().signal,
                async settleConfirm() { throw new Error('opened Restore settlement before admission'); },
            })).rejects.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
        }
        expect(resolveConnection).not.toHaveBeenCalled();
        expect(withRepository).not.toHaveBeenCalled();
    });

    it('refuses backup configuration with several sources before opening credentials', async () => {
        const serverId = 'home';
        const machineId = 'machine-controller';
        const targetLinkId = 'managed-neon-pg';
        const environment = createManagedEnvironment({ serverId, machineId, targetLinkId, engine: 'postgres' });
        const configuration = backupConfig(environment.environment.id, targetLinkId);
        const resolveConnection = vi.fn(async () => { throw new Error('opened database credentials'); });
        const withRepository = vi.fn(async () => { throw new Error('opened backup repository'); });

        await expect(executeManagedPostgresBackupForHost({
            hostMachineId: machineId,
            environment: {
                ...environment,
                content: {
                    ...environment.content,
                    backup: { ...configuration, sources: [...configuration.sources, {
                        kind: 'dump', sourceId: 'dump:second-managed-link',
                        consistency: 'logical', service: 'second-managed-link',
                    }] },
                },
            },
            request: {
                actionId: 'deployments.backups.run',
                input: {
                    serverId, environmentId: environment.environment.id, machineId, targetLinkId,
                    installationId: 'installation', expectedRevision: environment.environment.revision, configRevision: 1,
                },
                context: {
                    operationAcceptance: { actionId: 'deployments.backups.run', operationId: 'backup', accept() {} },
                },
            },
            port: { resolveConnection, withRepository },
            signal: new AbortController().signal,
            async executeAdmittedBackup() { throw new Error('Rejected backup cannot settle as an admitted operation'); },
        })).rejects.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
        expect(resolveConnection).not.toHaveBeenCalled();
        expect(withRepository).not.toHaveBeenCalled();
    });

    it('resolves a real Neon-shaped link-scoped write connection through createManagedPostgresBackupPortForHost with exact database check and refuses password-only/variable-only bindings', async () => {
        const seed = new Uint8Array(32).fill(51);
        const keys = nacl.sign.keyPair.fromSeed(seed);
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'owner' })), 'base64url')}.signature`;
        const installationId = 'installation-prod-port';
        vi.spyOn(identityStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
            version: 1,
            createdAt: 1,
            installationId,
            publicKey: encodeBase64(keys.publicKey, 'base64url'),
            privateKey: encodeBase64(keys.secretKey, 'base64url'),
        });
        vi.spyOn(identityStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);

        const serverId = 'home';
        const machineId = 'machine-controller';
        const targetLinkId = 'managed-neon-pg';
        // Exact unmodified output of real Neon `projects-link`: `{ kind: 'native', selection: { branchId } }`, NO preparedNative.database!
        const envRealNeonLink = createManagedEnvironment({ serverId, machineId, targetLinkId, engine: 'postgres' });
        expect(envRealNeonLink.targetLinks[0]?.content.preparedNative).toBeUndefined();
        expect(envRealNeonLink.targetLinks[0]?.content.providerEnvironment).toEqual({ kind: 'native', selection: { branchId: 'main' } });

        const writeBinding = {
            purpose: 'dataRole' as const,
            targetLinkId,
            role: 'write' as const,
            source: { kind: 'secret' as const, ref: formatSharedSavedSecretRefV1('managed-pg-write'), resourceRevision: 1 },
        };
        const envWithWrite = {
            ...envRealNeonLink,
            content: { ...envRealNeonLink.content, bindings: [writeBinding] },
        };
        const writeGrant = await sealMachineSecretGrant({
            issuer: machineSecretGrantTestIssuer,
            subject: {
                v: 1, kind: 'secret', environmentId: envWithWrite.environment.id,
                machineId, installationId, resourceId: 'managed-pg-write', resourceRevision: 1,
            },
            installationXWingPublicKey: (await machineSecretGrantTestKeys(keys.secretKey)).xWingPublicKey,
            content: { kind: 'secret', value: SECRET_URL },
        });
        const axiosSpy = vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { ok: true, grants: [writeGrant] } });

        const port = createManagedPostgresBackupPortForHost({
            credentials: { token, encryption: null },
            serverId,
            serverHttpBaseUrl: 'https://home.test',
            machineId,
            installationId,
        });

        // 1. Production port resolves unmodified real Neon link (no explicit database on backups.run, exact database on confirm)
        for (const [access, database] of [['read', undefined], ['write', 'neondb']] as const) {
            const resolved = await port.resolveConnection({
                environment: envWithWrite,
                targetLinkId,
                ...(database ? { database } : {}),
                access,
                context: {},
                signal: new AbortController().signal,
            });
            const libpq = await prepareManagedPostgresLibpqEnv(resolved);
            try {
                expect(libpq.database).toBe('neondb');
                expect(Buffer.from(libpq.pgPassLine).toString()).toBe(PASS_LINE);
                expect(libpq.env).not.toHaveProperty('PGPASSWORD');
                expect(libpq.env).toMatchObject({
                    PGHOST: 'ep-cool-123.neon.tech',
                    PGPORT: '5432',
                    PGUSER: 'neon_user',
                    PGDATABASE: 'neondb',
                        PGSSLMODE: 'verify-full',
                });
            } finally {
                await libpq.dispose();
            }
        }

        const endpointRequest = {
            environment: envWithWrite, targetLinkId, access: 'read' as const,
            context: { actionRequestId: 'approved-backup' }, signal: new AbortController().signal,
        };
        // One port per provider declaration: Railway's proxy (`encrypted_unverified`), a Supabase-shaped pooler
        // declaration that a retained direct writer does not match, and Neon/own-server links that declare nothing.
        const declaredPort = (declared: (() => object | undefined)) => createManagedPostgresBackupPortForHost({
            credentials: { token, encryption: null }, serverId, serverHttpBaseUrl: 'https://home.test', machineId, installationId,
            async acquirePluginRuntimeRegistryLease() {
                return {
                    registry: { contributes: { backupDestinations: [] }, targetActionInvocations: {} as never,
                        activateContributionsOnDemand: async () => {},
                        async withManagedDataEndpoint(request, use) {
                            expect(request.context).toBe(endpointRequest.context);
                            expect(request.targetLinkId).toBe(targetLinkId);
                            const endpoint = declared();
                            return endpoint ? use(endpoint as never, undefined) : undefined;
                        } },
                    release() {},
                };
            },
        });
        const trustedProxyPort = (hostname: string) => declaredPort(() => ({
            connectionString: `postgresql://${hostname}:5432/neondb`, trust: 'encrypted_unverified' as const }));
        const proxyConnection = await trustedProxyPort('ep-cool-123.neon.tech').resolveConnection(endpointRequest);
        const proxyLibpq = await prepareManagedPostgresLibpqEnv(proxyConnection);
        try {
            expect(proxyLibpq.env.PGSSLMODE).toBe('require');
            expect(proxyLibpq.env).not.toHaveProperty('PGSSLROOTCERT');
            expect(Buffer.from(proxyLibpq.pgPassLine).toString()).toBe(PASS_LINE);
        } finally { await proxyLibpq.dispose(); }
        // The declaration covers only its own endpoint: a retained writer on another host (a Supabase direct writer
        // behind a declared session pooler) keeps its stored address with verified TLS, as before D44.
        for (const port of [
            trustedProxyPort('another-provider-endpoint.test'),
            declaredPort(() => ({ connectionString: 'postgresql://aws-0-eu.pooler.supabase.com:5432/neondb', loginUsernameSuffix: '.ref' })),
            declaredPort(() => undefined),
        ]) {
            const retained = await port.resolveConnection(endpointRequest).catch((error: unknown) => error);
            expect(retained).toMatchObject({ tls: { trust: 'verified' } });
            if (!retained || typeof retained !== 'object' || !('connectionString' in retained)) throw new Error('Expected a connection');
            const retainedLibpq = await prepareManagedPostgresLibpqEnv(retained);
            try {
                expect(retainedLibpq.env.PGSSLMODE).toBe('verify-full');
                expect(retainedLibpq.env.PGHOST).toBe('ep-cool-123.neon.tech');
            } finally { await retainedLibpq.dispose(); }
        }

        // 2. Keeps Workbench's exact selected.database !== input.database check intact when explicit database is supplied
        const wrongDbGrant = await sealMachineSecretGrant({
            issuer: machineSecretGrantTestIssuer,
            subject: {
                v: 1, kind: 'secret', environmentId: envWithWrite.environment.id,
                machineId, installationId, resourceId: 'managed-pg-write', resourceRevision: 1,
            },
            installationXWingPublicKey: (await machineSecretGrantTestKeys(keys.secretKey)).xWingPublicKey,
            content: { kind: 'secret', value: `postgresql://neon_user:${SECRET_PASS}@ep-cool-123.neon.tech:5432/otherdb?sslmode=require` },
        });
        axiosSpy.mockResolvedValueOnce({ status: 200, data: { ok: true, grants: [wrongDbGrant] } });
        await expect(port.resolveConnection({
            environment: envWithWrite,
            targetLinkId,
            database: 'neondb',
            access: 'write',
            context: {},
            signal: new AbortController().signal,
        })).rejects.toMatchObject({ code: 'target_mismatch' });

        // 3. Password-only Neon readOnlyPassword binding (no write binding) is NEVER treated as a full URL
        const roBinding = {
            purpose: 'dataRole' as const,
            targetLinkId,
            role: 'readOnlyPassword' as const,
            source: { kind: 'secret' as const, ref: formatSharedSavedSecretRefV1('managed-pg-ro-pass'), resourceRevision: 1 },
        };
        const roGrant = await sealMachineSecretGrant({
            issuer: machineSecretGrantTestIssuer,
            subject: {
                v: 1, kind: 'secret', environmentId: envRealNeonLink.environment.id,
                machineId, installationId, resourceId: 'managed-pg-ro-pass', resourceRevision: 1,
            },
            installationXWingPublicKey: (await machineSecretGrantTestKeys(keys.secretKey)).xWingPublicKey,
            content: { kind: 'secret', value: 'neon-password-only-not-a-url' },
        });
        axiosSpy.mockResolvedValueOnce({ status: 200, data: { ok: true, grants: [roGrant] } });
        await expect(port.resolveConnection({
            environment: { ...envRealNeonLink, content: { ...envRealNeonLink.content, bindings: [roBinding] } },
            targetLinkId,
            access: 'read',
            context: {},
            signal: new AbortController().signal,
        })).rejects.toMatchObject({ code: 'write_connection_setup_required' });

        // 4. Standard Save variable-only binding (no link-scoped dataRole binding) refuses BEFORE any P42 secret request
        axiosSpy.mockClear();
        const variableOnlyEnv = {
            ...envRealNeonLink,
            content: {
                ...envRealNeonLink.content,
                bindings: [{
                    purpose: 'variable' as const,
                    phase: 'runtime' as const,
                    name: 'DATABASE_URL',
                    source: { kind: 'secret' as const, ref: formatSharedSavedSecretRefV1('var-db-url'), resourceRevision: 1 },
                }],
            },
        };
        await expect(port.resolveConnection({
            environment: variableOnlyEnv,
            targetLinkId,
            access: 'read',
            context: {},
            signal: new AbortController().signal,
        })).rejects.toMatchObject({ code: 'write_connection_setup_required' });
        expect(axiosSpy).not.toHaveBeenCalled();
    });

    it.skipIf(!existsSync('/usr/bin/openssl'))('selects the dump client from the authenticated PostgreSQL version on the selected TLS endpoint', async () => {
        await withTempDir('managed-pg-server-version-', async root => {
            const key = join(root, 'server.key');
            const cert = join(root, 'server.crt');
            await promisify(execFile)('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
                '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=provider-private-name']);
            const tls = { key: readFileSync(key), cert: readFileSync(cert) };
            const sockets = new Set<Socket>();
            const describePacket = (kind: string, value: Buffer) => {
                const header = Buffer.alloc(5);
                header.write(kind);
                header.writeUInt32BE(value.length + 4, 1);
                return Buffer.concat([header, value]);
            };
            const server = createServer(socket => {
                sockets.add(socket);
                socket.on('close', () => sockets.delete(socket));
                socket.once('data', request => {
                    if (request.length !== 8 || request.readUInt32BE(4) !== 80877103) return socket.destroy();
                    socket.write('S');
                    const secure = new TLSSocket(socket, { isServer: true, ...tls });
                    secure.on('error', () => socket.destroy());
                    secure.once('data', () => {
                        secure.write(describePacket('R', Buffer.from([0, 0, 0, 3])));
                        secure.once('data', login => {
                            if (login[0] !== 112 || login.subarray(5).toString() !== `${SECRET_PASS}\0`) return socket.destroy();
                            secure.write(Buffer.concat([
                                describePacket('R', Buffer.alloc(4)),
                                describePacket('S', Buffer.from('server_version\x0018.7 (provider build)\x00')),
                                describePacket('S', Buffer.from('standard_conforming_strings\x00on\x00')),
                                describePacket('Z', Buffer.from('I')),
                            ]));
                            secure.once('data', () => secure.end());
                        });
                    });
                });
            });
            server.listen(0, '127.0.0.1');
            await once(server, 'listening');
            try {
                const connection = { connectionString: `postgresql://writer:${SECRET_PASS}@127.0.0.1:${(server.address() as AddressInfo).port}/railway`,
                    tls: { trust: 'encrypted_unverified' as const } };
                await expect(Promise.resolve().then(() => resolveManagedPostgresClientImage(connection, new AbortController().signal)))
                    .resolves.toBe('postgres:18');
            } finally {
                for (const socket of sockets) socket.destroy();
                await new Promise<void>(resolve => server.close(() => resolve()));
            }
        });
    });

    it('authorizes the PostgreSQL client image with public TLS options and keeps the password outside Docker creation', async () => {
        await withTempDir('managed-pg-docker-client-', async root => {
            const binDir = join(root, 'bin');
            await mkdir(binDir, { recursive: true });
            const dockerPath = join(binDir, 'docker');
            await writeFile(dockerPath, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
            await chmod(dockerPath, 0o755);

            const originalPath = process.env.PATH;
            process.env.PATH = `${binDir}:${originalPath ?? ''}`;
            try {
                const signal = new AbortController().signal;
                const runtime = createOwnServerNativeRuntime({ cwd: root, signal, isCurrent: () => true });

                // Binary-safe rule: createOwnServerNativeRuntime declares ONLY docker; host pg_dump stays refused
                await expect(runtime.exec.systemTools.resolve({
                    toolId: 'pg_dump', purpose: 'deployment-managed-postgres-backup', cwd: root, signal,
                })).rejects.toMatchObject({ code: 'plugin_exec_system_tool_undeclared' });

                const docker = await runtime.exec.systemTools.resolve({
                    toolId: 'docker', purpose: 'deployment-native-compose', cwd: root, signal,
                });
                expect(docker.executable).toEqual({ kind: 'systemTool', id: 'docker' });

                const image = 'postgres:16';

                // 1. Public-CA verified TLS (no custom CA — genuine saved Neon arm) writes runtime public CA roots to the scratch cert file and mounts it read-only
                const publicCaLibpq = await prepareManagedPostgresLibpqEnv({
                    connectionString: SECRET_URL,
                    tls: { trust: 'verified' },
                });
                let publicCaHostPath: string | undefined;
                try {
                    const { containerEnv, caMount } = buildManagedPostgresContainerEnv(publicCaLibpq.env);
                    expect(containerEnv.PGSSLMODE).toBe('verify-full');
                    expect(containerEnv.PGSSLROOTCERT).toBe(MANAGED_POSTGRES_CUSTOM_CA_CONTAINER_PATH);
                    expect(caMount).toEqual({
                        hostPath: publicCaLibpq.env.PGSSLROOTCERT,
                        containerPath: MANAGED_POSTGRES_CUSTOM_CA_CONTAINER_PATH,
                    });
                    publicCaHostPath = caMount!.hostPath;
                    expect(existsSync(publicCaHostPath)).toBe(true);
                    expect(readFileSync(publicCaHostPath, 'utf8')).toContain('-----BEGIN CERTIFICATE-----');
                    const dockerArgs = buildManagedPostgresDockerClientArgs({
                        name: 'happier-postgres-client-fixture',
                        image,
                        toolName: 'pg_dump',
                        argv: ['-Fc', '--no-owner', '--no-acl'],
                        envNames: Object.keys(containerEnv),
                        caMount,
                    });
                    expect(dockerArgs).toContain('PGSSLROOTCERT');
                    expect(dockerArgs).toContain('--mount');
                    expect(dockerArgs).toContain(`type=bind,source=${publicCaHostPath},target=${MANAGED_POSTGRES_CUSTOM_CA_CONTAINER_PATH},readonly`);
                    expect(dockerArgs[dockerArgs.indexOf('--tmpfs') + 1]).toBe('/run/happier-pg:mode=0700');
                    expect(dockerArgs.join(' ')).not.toContain(SECRET_PASS);
                } finally {
                    await publicCaLibpq.dispose();
                }
                expect(existsSync(publicCaHostPath!)).toBe(false);

                // 2. Explicit encrypted-unverified preserves PGSSLMODE=require without PGSSLROOTCERT
                const unverifiedLibpq = await prepareManagedPostgresLibpqEnv({
                    connectionString: SECRET_URL,
                    tls: { trust: 'encrypted_unverified' },
                });
                try {
                    const { containerEnv, caMount } = buildManagedPostgresContainerEnv(unverifiedLibpq.env);
                    expect(caMount).toBeUndefined();
                    expect(containerEnv.PGSSLMODE).toBe('require');
                    expect(containerEnv.PGSSLROOTCERT).toBeUndefined();
                } finally {
                    await unverifiedLibpq.dispose();
                }

                // 3. Custom CA bind-mounts read-only at /run/happier/pg/root.crt
                const libpq = await prepareManagedPostgresLibpqEnv({
                    connectionString: SECRET_URL,
                    tls: { trust: 'verified', ca: '-----BEGIN CERTIFICATE-----\nFAKE\n-----END CERTIFICATE-----\n' },
                });
                try {
                    const caHostPath = libpq.env.PGSSLROOTCERT!;
                    const { containerEnv, caMount } = buildManagedPostgresContainerEnv(libpq.env);
                    expect(caMount).toEqual({ hostPath: caHostPath, containerPath: MANAGED_POSTGRES_CUSTOM_CA_CONTAINER_PATH });
                    const dockerArgs = buildManagedPostgresDockerClientArgs({
                        name: 'happier-postgres-client-fixture',
                        image,
                        toolName: 'pg_dump',
                        argv: ['-Fc', '--no-owner', '--no-acl'],
                        envNames: Object.keys(containerEnv),
                        ...(caMount ? { caMount } : {}),
                    });
                    // Zero credentials or passwords in docker argv (only -e NAME flags!)
                    expect(dockerArgs).toContain('--env');
                    expect(dockerArgs).not.toContain('PGPASSWORD');
                    expect(dockerArgs).toContain('postgres:16');
                    expect(dockerArgs).toContain('pg_dump');
                    expect(dockerArgs).toContain(`type=bind,source=${caHostPath},target=/run/happier/pg/root.crt,readonly`);
                    expect(dockerArgs.join(' ')).not.toContain(SECRET_PASS);
                    expect(dockerArgs.join(' ')).not.toContain(SECRET_URL);

                    const launch = await authorizePluginExecLaunchForHost(
                        runtime.exec,
                        { executable: docker.executable, args: dockerArgs, cwd: root, env: containerEnv },
                        { agentIsolation: null, signal },
                    );
                    try {
                        expect(launch.command).toBe(dockerPath);
                        expect(launch.args.join(' ')).not.toContain(SECRET_PASS);
                        expect(launch.env).not.toHaveProperty('PGPASSWORD');
                        expect(JSON.stringify(launch.env)).not.toContain(SECRET_PASS);
                        expect(launch.stdin).toBeUndefined();
                        expect(launch.env.PGSSLROOTCERT).toBe('/run/happier/pg/root.crt');
                    } finally {
                        await launch.release();
                    }
                } finally {
                    await libpq.dispose();
                }
            } finally {
                process.env.PATH = originalPath;
            }
        });
    });

    it('releases plugin registry lease when withRepository setup throws and never lets cleanup failures overwrite primary refusal', async () => {
        await withTempDir('managed-pg-cleanup-', async root => {
            const identity = await identityStore.readOrCreateInstallationIdentity(join(root, 'identity.json'));
            vi.spyOn(identityStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(identity);
            vi.spyOn(identityStore, 'readOrCreateInstallationXWingSeed').mockRejectedValue(new Error('seed_setup_failed'));

            const releaseSpy = vi.fn(async () => {
                throw new Error('secondary_release_cleanup_failed');
            });
            const serverId = 'home';
            const machineId = 'machine-controller';
            const targetLinkId = 'managed-neon-pg';
            const environment = createManagedEnvironment({ serverId, machineId, targetLinkId, engine: 'postgres' });
            const port = createManagedPostgresBackupPortForHost({
                credentials: { token: 'tok', encryption: null },
                serverId,
                serverHttpBaseUrl: 'https://home.test',
                machineId,
                installationId: identity.installationId,
                acquirePluginRuntimeRegistryLease: async () => ({
                    registry: {
                        contributes: { backupDestinations: [] },
                        targetActionInvocations: {} as never,
                        activateContributionsOnDemand: async () => {},
                    },
                    release: releaseSpy,
                }),
            });

            await expect(port.withRepository({
                environment,
                targetLinkId,
                configuration: backupConfig(environment.environment.id, targetLinkId),
                operationId: 'op-cleanup-1',
                operationKind: 'deployments.backups.run',
                vaultOperation: 'backup',
                context: {},
                signal: new AbortController().signal,
            }, async () => 'unreachable')).rejects.toThrow('seed_setup_failed');
            expect(releaseSpy).toHaveBeenCalledTimes(1);
        });
    });

    it('admits repository-only operations (inventory/verify/prune) on legacy managed links without a declared PostgreSQL version without opening a database connection', async () => {
        await withTempDir('managed-pg-missing-version-', async root => {
            const identity = await identityStore.readOrCreateInstallationIdentity(join(root, 'identity.json'));
            vi.spyOn(identityStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(identity);
            vi.spyOn(identityStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);

            const serverId = 'home';
            const machineId = 'machine-controller';
            const targetLinkId = 'managed-legacy-pg';
            const environment = createManagedEnvironment({ serverId, machineId, targetLinkId, engine: 'postgres' });
            // Legacy link has no declared PostgreSQL version.
            delete environment.targetLinks[0]!.content.data!.version;

            // 1. Repository-only backup inventory/verify/prune does NOT resolve the PostgreSQL client image before entering withRepository.
            const backupPort = createManagedPostgresBackupPortForHost({
                credentials: { token: 'tok', encryption: null },
                serverId,
                serverHttpBaseUrl: 'https://home.test',
                machineId,
                installationId: identity.installationId,
                acquirePluginRuntimeRegistryLease: async () => ({
                    registry: {
                        contributes: { backupDestinations: [] },
                        targetActionInvocations: {} as never,
                        activateContributionsOnDemand: async () => {},
                    },
                    release: async () => {},
                }),
            });
            // Reaching destination preparation (not throwing unsupported_action for missing version) proves withRepository admitted repository-only work.
            await expect(backupPort.withRepository({
                environment,
                targetLinkId,
                configuration: backupConfig(environment.environment.id, targetLinkId),
                operationId: 'op-verify-legacy',
                operationKind: 'deployments.backups.verify',
                vaultOperation: 'read',
                context: {},
                signal: new AbortController().signal,
            }, async () => 'ok')).rejects.not.toMatchObject({ code: 'unsupported_action', message: expect.stringContaining('PostgreSQL version') });

        });
    });
});
