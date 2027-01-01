import Fastify from 'fastify';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod/mini';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import * as sqlTelemetry from '@/utils/sqlTelemetry';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { registerAccountProfileRoute } from './account/registerAccountProfileRoute';
import { registerAccountSettingsRoutes } from './account/registerAccountSettingsRoutes';
import { userRoutes } from './user/userRoutes';
import { friendList } from '@/app/social/friendList';
import { pushRoutes } from './push/pushRoutes';
import { kvRoutes } from './kv/kvRoutes';
import { feedGet } from '@/app/feed/feedGet';
import { Context } from '@/context';
import { writeAccountSettingsInTx } from '@/app/accountSettings/writeAccountSettingsInTx';
import { mutateAccountSettingsHistorySnapshotInTx } from '@/app/accountSettings/accountSettingsHistoryRepository';
import { updateSessionMachineAccessKeyDataInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { liveActivityRemoteUpdateRoutes } from './activity/liveActivityRemoteUpdateRoutes';
import { readLegacyRolesV1 } from '@happier-dev/protocol';
import { normalizeTransferredAccountSettingsHistoryV1 } from '@happier-dev/protocol/account/settings/accountSettingsHistoryRestoreV1';
import { buildPromptLibraryPhysicalKeyV1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { MCP_SERVER_CATALOG_ACCOUNT_KEY_V1, McpServerCatalogV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { ACP_CATALOG_ACCOUNT_ROW_KEY_V1, AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { REMOTE_HOST_ACCOUNT_KV_KEY_V1 } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';

const sendPushNotificationsAsyncSpy = vi.hoisted(() => vi.fn(async (messages: unknown[]) =>
    messages.map(() => ({ status: 'error', message: 'rate limited', details: { error: 'MessageRateExceeded' } })),
));

vi.mock('expo-server-sdk', () => {
    class Expo {
        static isExpoPushToken(token: unknown) {
            return typeof token === 'string' && token.startsWith('ExponentPushToken[');
        }
        chunkPushNotifications(messages: unknown[]) {
            return [messages];
        }
        async sendPushNotificationsAsync(chunk: unknown[]) {
            return await sendPushNotificationsAsyncSpy(chunk);
        }
    }
    return { Expo };
});

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

function createValidatedRouteTestApp(authenticatedUserId: string) {
    const app = Fastify({ logger: false });
    enableSchemaValidation(app as never);
    const typed = app.withTypeProvider<ZodTypeProvider>() as any;
    typed.decorate('authenticate', async (request: any) => {
        request.userId = authenticatedUserId;
        request.authTokenKind = 'account';
        request.authAuthority = 'present_user';
    });
    return typed;
}

describe('W26-W server clean read/feed/account/settings/push/activity cost contracts (SQLite integration)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w26w-routes-cost-',
            initAuth: true,
            initEncrypt: true,
            initFiles: false,
            env: {
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
                HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
                HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
                HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: 'none',
            },
        });
    }, 180_000);

    afterEach(async () => {
        vi.restoreAllMocks();
        sendPushNotificationsAsyncSpy.mockClear();
        harness.resetEnv({
            HAPPIER_SQL_TELEMETRY: '1',
            HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
            HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: 'none',
        });
        await harness.resetDbTables([
            () => db.accountLiveActivityTarget.deleteMany(),
            () => db.accountPushToken.deleteMany(),
            () => db.accessKey.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.session.deleteMany(),
            () => db.userFeedItem.deleteMany(),
            () => db.userRelationship.deleteMany(),
            () => db.userKVStore.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.accountSettingsSnapshot.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.teamIdentityConnection.deleteMany(),
            () => db.identityProviderInstance.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.accountIdentity.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('Pillar A: GET /v1/account/profile batches restricted Team auth policies O(1) across 8 Teams and eliminates standalone AccountPasswordCredential lookup', async () => {
        harness.resetEnv({
            HAPPIER_SQL_TELEMETRY: '1',
            HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
            HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test',
        });
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', name: 'Multi Team Profile User' },
        });
        for (const provider of ['github', 'oidc-one']) {
            await db.accountIdentity.create({
                data: {
                    accountId: account.id,
                    provider,
                    providerUserId: `sub-${provider}-${randomUUID()}`,
                    providerLogin: `user-${provider}`,
                    profile: {},
                },
            });
        }
        for (let i = 0; i < 8; i += 1) {
            const team = await db.team.create({
                data: {
                    name: `Restricted Team ${i}`,
                    authenticationPolicy: {
                        v: 1,
                        mode: 'restricted',
                        accepted: [
                            { kind: 'home_method', methodId: 'key_challenge' },
                            { kind: 'home_method', methodId: 'github' },
                        ],
                    },
                },
            });
            await db.teamMembership.create({
                data: { teamId: team.id, accountId: account.id, role: 'member', status: 'active' },
            });
        }

        const token = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${token}` };

        await withAuthenticatedTestApp(registerAccountProfileRoute, async (app) => {
            expect((await app.inject({ method: 'GET', url: '/v1/account/profile', headers })).statusCode).toBe(200);

            const { result: res, summary } = await captureSqlTelemetry(() =>
                app.inject({ method: 'GET', url: '/v1/account/profile', headers }),
            );
            expect(res.statusCode, res.body).toBe(200);
            expect(res.json().linkedIdentityManagementV1).toHaveLength(2);

            const diag = `sql=${summary!.sqlCount} orm=${summary!.ormCount} tx=${summary!.txCount} fp=${JSON.stringify(summary!.sqlFingerprints)}`;
            const connectionSelects = countTableVerb(summary!, 'SELECT', 'TeamIdentityConnection');
            const providerSelects = countTableVerb(summary!, 'SELECT', 'IdentityProviderInstance');

            // BEFORE: 9 TeamIdentityConnection selects (M+1), 12 IdentityProviderInstance selects (M+4),
            // sql=37, orm=29.
            // AFTER: O(1) batched across all 8 Teams (1 TeamIdentityConnection select, 5 IdentityProviderInstance selects, sql=22, orm=14).
            expect(connectionSelects, diag).toBeLessThanOrEqual(2);
            expect(providerSelects, diag).toBeLessThanOrEqual(5);
            expect(summary!.sqlCount, diag).toBeLessThanOrEqual(22);
        }, { authentication: 'real' });
    });

    it('Pillar B: userRoutes (/v1/user/profiles, /v1/user/:id, /v1/user/search) and friendList use narrow Account select (never pulling Account.settings)', async () => {
        const viewer = await db.account.create({
            data: { publicKey: `viewer-${randomUUID()}`, username: 'viewer_narrow', name: 'Viewer', encryptionMode: 'plain', settings: '{"huge":"viewer"}' },
        });
        const target = await db.account.create({
            data: {
                ...createSignedAccountContentBinding(),
                username: 'target_narrow_01',
                name: 'Target Narrow',
                encryptionMode: 'e2ee',
                settings: 'x'.repeat(2048),
            },
        });
        await db.userRelationship.create({
            data: { fromUserId: viewer.id, toUserId: target.id, status: 'friend' },
        });

        const ormCalls: Array<{ model: string | undefined; operation: string; args: Record<string, unknown> }> = [];
        const ormSpy = vi.spyOn(sqlTelemetry, 'recordSqlOrmOperation').mockImplementation((modelName, operation, args, models) => {
            ormCalls.push({ model: modelName, operation, args: (args ?? {}) as Record<string, unknown> });
        });

        const app = createValidatedRouteTestApp(viewer.id);
        await userRoutes(app);
        await app.ready();
        try {
            await captureSqlTelemetry(async () => {
                const profilesRes = await app.inject({ method: 'POST', url: '/v1/user/profiles', payload: { ids: [target.id] } });
                expect(profilesRes.statusCode, profilesRes.body).toBe(200);
                expect(profilesRes.json().users).toHaveLength(1);
                expect(profilesRes.json().users[0]).toMatchObject({ id: target.id, status: 'friend' });

                const userRes = await app.inject({ method: 'GET', url: `/v1/user/${target.id}` });
                expect(userRes.statusCode, userRes.body).toBe(200);
                expect(userRes.json().user).toMatchObject({ id: target.id, status: 'friend', recipientEnvelopeReadiness: { status: 'unavailable' } });

                const searchRes = await app.inject({ method: 'GET', url: '/v1/user/search?query=target_narrow_' });
                expect(searchRes.statusCode, searchRes.body).toBe(200);
                expect(searchRes.json().users).toHaveLength(1);

                const friends = await friendList(Context.create(viewer.id));
                expect(friends).toHaveLength(1);
                expect(friends[0]).toMatchObject({ id: target.id, status: 'friend' });
            });

            const accountReads = ormCalls.filter(c => c.model === 'Account' && (c.operation === 'findMany' || c.operation === 'findUnique'));
            expect(accountReads.length).toBeGreaterThanOrEqual(3);
            for (const call of accountReads) {
                expect(call.args.include, JSON.stringify(call)).toBeUndefined();
                expect(call.args.select, JSON.stringify(call)).toBeDefined();
                expect((call.args.select as Record<string, unknown>).settings, JSON.stringify(call)).toBeUndefined();
            }
            const relReads = ormCalls.filter(c => c.model === 'UserRelationship' && (c.operation === 'findMany' || c.operation === 'findUnique' || c.operation === 'findFirst'));
            expect(relReads.length).toBeGreaterThanOrEqual(4);
            for (const call of relReads) {
                expect(call.args.include, JSON.stringify(call)).toBeUndefined();
                expect(call.args.select, JSON.stringify(call)).toBeDefined();
            }
        } finally {
            ormSpy.mockRestore();
            await app.close();
        }
    });

    it('Pillar C1: writeAccountSettingsInTx avoids redundant Account remoteAlertPolicy re-read and batches previous+next snapshot INSERTs into 1 SQL', async () => {
        const account = await db.account.create({
            data: {
                publicKey: `settings-${randomUUID()}`,
                encryptionMode: 'plain',
                settings: JSON.stringify({ t: 'plain', v: { preferredLanguage: 'en' } }),
                settingsVersion: 1,
            },
        });

        const { result, summary } = await captureSqlTelemetry(() =>
            inTx(tx => writeAccountSettingsInTx({
                tx,
                accountId: account.id,
                expectedVersion: 1,
                next: { kind: 'v2', content: { t: 'plain', v: { preferredLanguage: 'fr' } } },
            })),
        );
        expect(result).toMatchObject({ status: 'success', version: 2 });

        // Both previous (v1) and next (v2) snapshots must be persisted.
        const snapshots = await db.accountSettingsSnapshot.findMany({
            where: { accountId: account.id },
            orderBy: { version: 'asc' },
            select: { version: true },
        });
        expect(snapshots.map(s => s.version)).toEqual([1, 2]);

        const diag = `sql=${summary!.sqlCount} orm=${summary!.ormCount} fp=${JSON.stringify(summary!.sqlFingerprints)}`;
        const accountSelects = countTableVerb(summary!, 'SELECT', 'Account');
        const snapshotInserts = countTableVerb(summary!, 'INSERT', 'AccountSettingsSnapshot');
        // BEFORE: 2+ Account selects (fence + separate remoteAlertPolicy findUnique) and 2 snapshot INSERTs.
        // AFTER: 1 Account select (remoteAlertPolicy included in fence) and 1 batched snapshot INSERT.
        expect(accountSelects, diag).toBe(1);
        expect(snapshotInserts, diag).toBe(1);
    });

    it('Pillar C2: mutateAccountSettingsHistorySnapshotInTx batches roleTransfers artifacts and prompt/private KV reads into O(1) SQL while preserving cross-account refusal', async () => {
        const account = await db.account.create({
            data: { publicKey: `hist-${randomUUID()}`, encryptionMode: 'plain', settingsVersion: 9 },
        });
        const otherAccount = await db.account.create({
            data: { publicKey: `hist-other-${randomUUID()}`, encryptionMode: 'plain', settingsVersion: 1 },
        });

        const raw = {
            executionRunsGuidanceEnabled: true,
            executionRunsGuidanceEntries: Array.from({ length: 6 }, (_, i) => ({ id: `role-${i}`, description: `Role ${i}` })),
            promptFoldersV1: { v: 1, folders: [{ id: 'f1', name: 'F1' }] },
            promptStacksV1: { v: 1, surfaces: { coding: [], voice: [], profilesById: { private: [] } } },
            providerSettingsV1: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            mcpServersSettingsV1: McpServerCatalogV1Schema.parse({ v: 1, servers: [], bindings: [] }),
            acpCatalogSettingsV1: { v: 2, backends: [] },
            remoteHostsV1: [],
            preferredLanguage: 'de',
        };
        const legacyRoles = readLegacyRolesV1(raw, account.id);
        expect(legacyRoles).toHaveLength(6);
        for (const role of legacyRoles) {
            await db.artifact.create({
                data: {
                    id: role.artifactId,
                    accountId: account.id,
                    header: new Uint8Array([1]),
                    headerVersion: 2,
                    body: new Uint8Array([2]),
                    bodyVersion: 3,
                    dataEncryptionKey: new Uint8Array([3]),
                },
            });
        }
        const foreignArtifactId = `foreign-art-${randomUUID()}`;
        await db.artifact.create({
            data: {
                id: foreignArtifactId,
                accountId: otherAccount.id,
                header: new Uint8Array([1]),
                headerVersion: 1,
                body: new Uint8Array([2]),
                bodyVersion: 1,
                dataEncryptionKey: new Uint8Array([3]),
            },
        });

        const encodePlain = (v: unknown) => new Uint8Array(Buffer.from(JSON.stringify({ t: 'plain', v }), 'utf8'));
        await db.userKVStore.createMany({
            data: [
                { accountId: account.id, key: buildPromptLibraryPhysicalKeyV1('coding'), version: 1, value: encodePlain(emptyPromptLibraryRecordV1('coding')) },
                { accountId: account.id, key: buildPromptLibraryPhysicalKeyV1('voice'), version: 1, value: encodePlain(emptyPromptLibraryRecordV1('voice')) },
                { accountId: account.id, key: buildPromptLibraryPhysicalKeyV1('folders'), version: 1, value: null },
                { accountId: account.id, key: PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1, version: 3, value: encodePlain(DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1) },
                { accountId: account.id, key: MCP_SERVER_CATALOG_ACCOUNT_KEY_V1, version: 3, value: encodePlain(McpServerCatalogV1Schema.parse({ v: 1, servers: [], bindings: [] })) },
                { accountId: account.id, key: ACP_CATALOG_ACCOUNT_ROW_KEY_V1, version: 3, value: encodePlain(AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [] })) },
                { accountId: account.id, key: REMOTE_HOST_ACCOUNT_KV_KEY_V1, version: 3, value: encodePlain({ v: 1, hosts: [] }) },
            ],
        });

        await db.accountSettingsSnapshot.create({
            data: {
                accountId: account.id,
                version: 4,
                encryptionMode: 'plain',
                contentKind: 'plain',
                settingsDbValue: JSON.stringify({ t: 'plain', v: raw }),
            },
        });

        const removedRoots = [
            'executionRunsGuidanceEnabled',
            'executionRunsGuidanceEntries',
            'promptFoldersV1',
            'providerSettingsV1',
            'mcpServersSettingsV1',
            'acpCatalogSettingsV1',
            'remoteHostsV1',
        ];
        const transferredPromptLibraryKeys: ('coding' | 'voice' | 'folders')[] = ['coding', 'voice', 'folders'];
        const legacyRoleArtifactTransfers = legacyRoles.map(role => ({
            artifactId: role.artifactId,
            expectedRevision: { headerVersion: 2, bodyVersion: 3 },
        }));
        const expectedNormalized = normalizeTransferredAccountSettingsHistoryV1(raw, {
            activeTransferredRoots: removedRoots,
            activePromptLibraryKeys: transferredPromptLibraryKeys,
            legacyRoleArtifactTransfers,
        });
        expect(expectedNormalized.status).toBe('applied');
        if (expectedNormalized.status === 'invalid') throw new Error('expected normalized content');

        const baseMutation = {
            expectedSettingsVersion: 9,
            expectedProfileTransferRevision: 'absent' as const,
            expectedEncryptionCurrentness: { mode: 'plain' as const, signingKeyFingerprint: null, contentKeyFingerprint: null },
            expectedContent: { t: 'plain' as const, v: raw },
            operation: {
                kind: 'normalize' as const,
                removedRoots,
                transferredPromptLibraryKeys,
                transferredPrivateCatalogRevisions: {
                    providerConnections: 3,
                    mcp: 3,
                    acp: 3,
                    remoteHosts: 3,
                },
                legacyRoleArtifactTransfers,
                content: {
                    t: 'plain' as const,
                    v: expectedNormalized.raw,
                },
            },
        };

        // Cross-account artifact refusal must hold.
        const foreignRefusal = await inTx(tx => mutateAccountSettingsHistorySnapshotInTx({
            tx,
            accountId: account.id,
            version: 4,
            mutation: {
                ...baseMutation,
                operation: {
                    ...baseMutation.operation,
                    legacyRoleArtifactTransfers: [{ artifactId: foreignArtifactId, expectedRevision: { headerVersion: 1, bodyVersion: 1 } }],
                },
            },
        }));
        expect(foreignRefusal).toEqual({ status: 'invalid_content' });

        // Batched valid mutation must read all 6 artifacts in 1 SELECT and all KV catalogs/prompts in <= 2 SELECTs.
        const { result, summary } = await captureSqlTelemetry(() =>
            inTx(tx => mutateAccountSettingsHistorySnapshotInTx({
                tx,
                accountId: account.id,
                version: 4,
                mutation: baseMutation,
            })),
        );
        expect(result).toEqual({ status: 'applied' });

        const diag = `sql=${summary!.sqlCount} orm=${summary!.ormCount} fp=${JSON.stringify(summary!.sqlFingerprints)}`;
        const artifactSelects = countTableVerb(summary!, 'SELECT', 'Artifact');
        const kvSelects = countTableVerb(summary!, 'SELECT', 'UserKVStore');
        // BEFORE: 6 Artifact SELECTs and 8+ UserKVStore/Account JOIN SELECTs.
        // AFTER: 1 Artifact SELECT and <= 2 UserKVStore SELECTs.
        expect(artifactSelects, diag).toBe(1);
        expect(kvSelects, diag).toBeLessThanOrEqual(2);
    });

    it('Pillar D1: liveActivityRemoteUpdateRoutes batches failed background-wake updates into 1 updateMany per reason', async () => {
        harness.resetEnv({
            HAPPIER_SQL_TELEMETRY: '1',
            HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
            HAPPIER_LIVE_ACTIVITY_REMOTE_UPDATES_ENABLED: '1',
            HAPPIER_LIVE_ACTIVITY_REMOTE_UPDATE_MODE: 'background_wake_best_effort',
            HAPPIER_LIVE_ACTIVITY_BACKGROUND_WAKE_ENABLED: '1',
            HAPPIER_LIVE_ACTIVITY_REMOTE_UPDATE_DEDUPE_WINDOW_MS: '0',
            HAPPIER_LIVE_ACTIVITY_BACKGROUND_WAKE_MIN_INTERVAL_MS: '0',
        });
        const account = await db.account.create({
            data: { publicKey: `live-act-${randomUUID()}`, encryptionMode: 'plain' },
        });
        const sessionId = `sess-${randomUUID()}`;
        const targetCount = 12;
        await db.accountLiveActivityTarget.createMany({
            data: Array.from({ length: targetCount }, (_, i) => ({
                accountId: account.id,
                deviceId: `dev-${i}`,
                serverId: 'server-1',
                sessionId,
                activityInstanceKey: `inst-${i}`,
                activityId: `act-${i}`,
                activityName: 'HappierFocusLiveActivity',
                targetIdentityHash: `hash-${i}-${randomUUID()}`,
                transportMode: 'background_wake_best_effort',
                tokenKind: 'expo_push_token',
                expoPushToken: `ExponentPushToken[token-${i}]`,
            })),
        });

        const app = createValidatedRouteTestApp(account.id);
        liveActivityRemoteUpdateRoutes(app);
        await app.ready();
        try {
            const now = 1_800_000_000_000;
            const { result: res, summary } = await captureSqlTelemetry(() =>
                app.inject({
                    method: 'POST',
                    url: '/v1/live-activity-remote-updates',
                    payload: {
                        v: 1,
                        requestId: 'req-batch-fail-1',
                        createdAt: now,
                        transportMode: 'background_wake_best_effort',
                        activityKey: { serverId: 'server-1', sessionId, activityName: 'HappierFocusLiveActivity' },
                        snapshotFingerprint: 'fp-batch-fail-1',
                        event: 'update',
                        contentState: {
                            version: 1, generatedAt: now, staleAt: now + 30_000, sessionId,
                            title: 'Working', subtitle: null, previewText: null, statusText: 'Thinking',
                            attentionState: 'thinking', defaultTarget: 'happier://inbox',
                            sessionTarget: `happier://session/server-1/${sessionId}`,
                            overflowCount: 0, totalAttentionCount: 1, allowActionButtons: false,
                            labels: { title: 'Happier', openLabel: 'Open', inboxLabel: 'Inbox', attentionLabel: 'Attention' },
                        },
                    },
                }),
            );
            expect(res.statusCode, res.body).toBe(200);
            expect(res.json().deliveries).toHaveLength(targetCount);

            const diag = `sql=${summary!.sqlCount} orm=${summary!.ormCount} fp=${JSON.stringify(summary!.sqlFingerprints)}`;
            const targetUpdates = countTableVerb(summary!, 'UPDATE', 'AccountLiveActivityTarget');
            // BEFORE: 12 serial UPDATEs. AFTER: 1 batched updateMany.
            expect(targetUpdates, diag).toBe(1);

            const updatedRows = await db.accountLiveActivityTarget.findMany({
                where: { accountId: account.id, sessionId },
                select: { failureCount: true, lastFailureCode: true },
            });
            expect(updatedRows).toHaveLength(targetCount);
            expect(updatedRows.every(r => r.failureCount === 1 && typeof r.lastFailureCode === 'string')).toBe(true);
        } finally {
            await app.close();
        }
    });

    it('Pillar D2 & D3: pushRoutes narrows AccountPushToken select and updateSessionMachineAccessKeyDataInTx skips pre-update AccessKey SELECT on happy path', async () => {
        const account = await db.account.create({
            data: { publicKey: `push-ak-${randomUUID()}`, encryptionMode: 'plain' },
        });
        await db.accountPushToken.create({
            data: { accountId: account.id, token: 'ExponentPushToken[narrow-1]', remoteAlerts: { v: 1 } },
        });

        const pushOrmCalls: Array<{ model: string | undefined; operation: string; args: Record<string, unknown> }> = [];
        const pushOrmSpy = vi.spyOn(sqlTelemetry, 'recordSqlOrmOperation').mockImplementation((modelName, operation, args) => {
            pushOrmCalls.push({ model: modelName, operation, args: (args ?? {}) as Record<string, unknown> });
        });
        const app = createValidatedRouteTestApp(account.id);
        pushRoutes(app);
        await app.ready();
        try {
            const res = await app.inject({ method: 'GET', url: '/v1/push-tokens' });
            expect(res.statusCode, res.body).toBe(200);
            expect(res.json().tokens).toHaveLength(1);
            const tokenRead = pushOrmCalls.find(c => c.model === 'AccountPushToken' && c.operation === 'findMany');
            expect(tokenRead).toBeDefined();
            expect(tokenRead!.args.select).toBeDefined();
            expect((tokenRead!.args.select as Record<string, unknown>).remoteAlerts).toBeUndefined();
        } finally {
            pushOrmSpy.mockRestore();
            await app.close();
        }

        // AccessKey happy-path update: 0 AccessKey SELECTs, 1 AccessKey UPDATE.
        const session = await db.session.create({
            data: { id: `sess-ak-${randomUUID()}`, accountId: account.id, tag: `tag-${randomUUID()}`, metadata: '{}' },
        });
        const machine = await db.machine.create({
            data: { id: `mach-ak-${randomUUID()}`, accountId: account.id, metadata: '{}' },
        });
        await db.accessKey.create({
            data: { accountId: account.id, machineId: machine.id, sessionId: session.id, data: 'v1-data', dataVersion: 1 },
        });

        const { result: okUpdate, summary } = await captureSqlTelemetry(() =>
            inTx(tx => updateSessionMachineAccessKeyDataInTx(tx, {
                accountId: account.id,
                machineId: machine.id,
                sessionId: session.id,
                data: 'v2-data',
                expectedVersion: 1,
            })),
        );
        expect(okUpdate).toEqual({ ok: true, version: 2 });
        const diag = `sql=${summary!.sqlCount} orm=${summary!.ormCount} fp=${JSON.stringify(summary!.sqlFingerprints)}`;
        expect(countTableVerb(summary!, 'SELECT', 'AccessKey'), diag).toBe(0);
        expect(countTableVerb(summary!, 'UPDATE', 'AccessKey'), diag).toBe(1);

        // Version mismatch still returns exact currentVersion + currentData.
        const mismatch = await inTx(tx => updateSessionMachineAccessKeyDataInTx(tx, {
            accountId: account.id,
            machineId: machine.id,
            sessionId: session.id,
            data: 'v3-data',
            expectedVersion: 1,
        }));
        expect(mismatch).toEqual({ ok: false, reason: 'version-mismatch', currentVersion: 2, currentData: 'v2-data' });
    });

    it('Pillar E: feedGet uses narrow select and hot settings/kv/push routes hit recordAssembledResponse fast path', async () => {
        const account = await db.account.create({
            data: {
                ...createSignedAccountContentBinding(),
                encryptionMode: 'e2ee',
                settings: 'opaque-ciphertext-v1',
                settingsVersion: 3,
            },
        });
        await db.userFeedItem.create({
            data: { userId: account.id, counter: 1n, body: { kind: 'text', text: 'hello' } },
        });
        await db.userKVStore.create({
            data: { accountId: account.id, key: 'k1', value: new Uint8Array(Buffer.from('val1', 'utf8')), version: 1 },
        });

        const feedOrmCalls: Array<{ model: string | undefined; operation: string; args: Record<string, unknown> }> = [];
        const feedOrmSpy = vi.spyOn(sqlTelemetry, 'recordSqlOrmOperation').mockImplementation((modelName, operation, args) => {
            feedOrmCalls.push({ model: modelName, operation, args: (args ?? {}) as Record<string, unknown> });
        });
        const feed = await feedGet(db, Context.create(account.id), { limit: 10 });
        feedOrmSpy.mockRestore();
        expect(feed.items).toHaveLength(1);
        expect(Object.keys(feed.items[0]!).sort()).toEqual(['body', 'createdAt', 'cursor', 'id', 'repeatKey', 'userId']);
        const feedRead = feedOrmCalls.find(c => c.model === 'UserFeedItem' && c.operation === 'findMany');
        expect(feedRead).toBeDefined();
        expect(feedRead!.args.select).toBeDefined();
        expect((feedRead!.args.select as Record<string, unknown>).userId).toBeUndefined();
        expect((feedRead!.args.select as Record<string, unknown>).updatedAt).toBeUndefined();

        // Verify hot routes hit recordAssembledResponse (zero redundant Zod schema parse on 200 response).
        const schemaValidation = await import('@/app/api/utils/enableSchemaValidation');
        const assembledSpy = vi.spyOn(schemaValidation, 'recordAssembledResponse');
        const app = createValidatedRouteTestApp(account.id);
        registerAccountSettingsRoutes(app);
        kvRoutes(app);
        pushRoutes(app);
        await app.ready();
        try {
            const s1 = await app.inject({ method: 'GET', url: '/v1/account/settings' });
            expect(s1.statusCode, s1.body).toBe(200);
            expect(s1.json()).toEqual({ settings: 'opaque-ciphertext-v1', settingsVersion: 3 });

            const s2 = await app.inject({ method: 'GET', url: '/v2/account/settings' });
            expect(s2.statusCode, s2.body).toBe(200);
            expect(s2.json()).toEqual({ content: { t: 'encrypted', c: 'opaque-ciphertext-v1' }, version: 3 });

            const kv1 = await app.inject({ method: 'GET', url: '/v1/kv/k1' });
            expect(kv1.statusCode, kv1.body).toBe(200);
            expect(kv1.json()).toMatchObject({ key: 'k1', version: 1 });

            const kvListRes = await app.inject({ method: 'GET', url: '/v1/kv' });
            expect(kvListRes.statusCode, kvListRes.body).toBe(200);
            expect(kvListRes.json().items).toHaveLength(1);

            const kvBulkRes = await app.inject({ method: 'POST', url: '/v1/kv/bulk', payload: { keys: ['k1'] } });
            expect(kvBulkRes.statusCode, kvBulkRes.body).toBe(200);
            expect(kvBulkRes.json().values).toHaveLength(1);

            const pushDel = await app.inject({ method: 'DELETE', url: '/v1/push-tokens/ExponentPushToken%5Bnone%5D' });
            expect(pushDel.statusCode, pushDel.body).toBe(200);
            expect(pushDel.json()).toEqual({ success: true });

            // All 6 hot responses must have used recordAssembledResponse.
            expect(assembledSpy.mock.calls.length).toBeGreaterThanOrEqual(6);
        } finally {
            await app.close();
        }
    });
});
