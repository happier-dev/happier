import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withAuthenticatedTestApp } from '../../../../../../server/sources/app/api/testkit/sqliteFastify';
import type { Fastify as HomeApi } from '../../../../../../server/sources/app/api/types';
import { registerAccountEncryptionRoutes } from '../../../../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { sessionRoutes } from '../../../../../../server/sources/app/api/routes/session/sessionRoutes';
import { db } from '../../../../../../server/sources/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../../../../server/sources/testkit/lightSqliteHarness';
import { createSignedAccountContentBinding } from '../../../../../../server/sources/testkit/accountEncryption';
import { createServedHomeAccountToken } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { Encryption } from '@/sync/encryption/encryption';
import type { ServerAccountRequestAuthority } from './createServerRequestWithServerScope';
import { fetchSessionByIdWithServerScope } from './fetchSessionByIdWithServerScope';

/** What CLI 0.2.28 stored for an ordinary Claude Session, with an open question and one answered before. */
const releasedMetadata = {
    path: '/home/owner/project', host: 'computer', name: 'Renamed by the person', version: '0.2.28', os: 'linux', machineId: 'machine-1',
    homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier', happyLibDir: '/lib', happyToolsDir: '/lib/tools',
    startedFromDaemon: true, startedBy: 'daemon', hostPid: 4044875, flavor: 'claude', claudeSessionId: 'claude-1',
    lifecycleState: 'running', lifecycleStateSince: 1798120565673, permissionMode: 'default', permissionModeUpdatedAt: 1798120565518,
    summary: { text: 'What the Session is about', updatedAt: 1798120565600 },
    sessionRepositoryV1: { v: 1, machineId: 'machine-1', rootPath: '/home/owner/project', worktreePath: '/home/owner/project' },
};
const releasedAgentState = {
    controlledByUser: false,
    capabilities: { structuredQuestionAnswersV1Supported: true, askUserQuestionAnswersInPermission: true,
        localPermissionBridgeInLocalMode: true, permissionsInUiWhileLocal: true, userMessageHandlerReady: true,
        inFlightSteer: true, inFlightSteerSupported: true, inFlightSteerAvailable: true,
        inFlightSteerUnavailableReason: null, inFlightSteerStateAt: 1798120747563 },
    localControl: null,
    requests: { open: { tool: 'Bash', kind: 'permission', arguments: { command: 'git status' }, createdAt: 1798120747000,
        occurrenceId: 'occurrence-open' } },
    completedRequests: { answered: { tool: 'Bash', kind: 'permission', arguments: { command: 'ls' }, createdAt: 1798120746000,
        completedAt: 1798120746500, status: 'approved', occurrenceId: 'occurrence-answered' } },
};

describe('opening a Session a 0.2 computer wrote (App and Home, real SQLite)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-released-session-', initEncrypt: true });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it.each(['plain', 'e2ee'] as const)('carries it over once with everything the computer stored (%s Account)', async mode => {
        const secret = tweetnacl.randomBytes(32);
        const encryption = await Encryption.create(secret);
        const account = await db.account.create({ data: { encryptionMode: mode,
            ...createSignedAccountContentBinding(encryption.contentDataKey, tweetnacl.sign.keyPair.fromSeed(secret)) } });
        const sessionKey = tweetnacl.randomBytes(32);
        await encryption.initializeSessions(new Map([['writer', sessionKey]]));
        const cipher = encryption.getSessionEncryption('writer')!;
        const store = async (value: object) => mode === 'plain' ? JSON.stringify(value) : await cipher.encryptRaw(value);
        const session = await db.session.create({ data: { accountId: account.id, tag: `released-${mode}`, encryptionMode: mode,
            metadataLayoutVersion: 0, metadata: await store(releasedMetadata), metadataVersion: 5,
            agentState: await store(releasedAgentState), agentStateVersion: 7,
            ...(mode === 'plain' ? {} : { dataKeyEnvelopes: { create: { recipientAccountId: account.id,
                encryptedDataKey: new Uint8Array(await encryption.encryptEncryptionKey(sessionKey, { suite: 'legacy', purpose: 'session' })) } } }) } });

        await withAuthenticatedTestApp(app => {
            const api = app as unknown as HomeApi;
            registerAccountEncryptionRoutes(api);
            sessionRoutes(api);
        }, async app => {
            const writes: number[] = [];
            const request = async (path: string, init?: RequestInit) => {
                const method = init?.method === 'PATCH' ? 'PATCH' as const : 'GET' as const;
                const response = await app.inject({ method, url: path,
                    headers: { 'x-test-user-id': account.id, 'x-happier-account-stored-content-protocol': '2',
                        ...(method === 'PATCH' ? { 'content-type': 'application/json' } : {}) },
                    ...(method === 'PATCH' ? { payload: String(init?.body) } : {}) });
                if (method === 'PATCH') writes.push(response.statusCode);
                return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
            };
            const credentials = { token: createServedHomeAccountToken(account.id, true), secret: Buffer.from(secret).toString('base64url'),
                // The person's answer to the key question of an unencrypted Account: this key only opens earlier content.
                ...(mode === 'plain' ? { custody: 'historical' as const } : {}) };
            // The signed-in connection is the boundary; reading, converting and writing the Session stay real.
            const authority: ServerAccountRequestAuthority = { scope: { serverId: 'home', accountId: account.id }, request, release: async () => {},
                context: { scope: 'scoped', targetServerId: 'home', targetAccountId: account.id, targetServerUrl: 'https://home.test',
                    token: credentials.token, credentials, encryption, timeoutMs: 30_000 } };
            const open = async () => await fetchSessionByIdWithServerScope({ sessionId: session.id, serverId: 'home', authority,
                activeCredentials: credentials, activeEncryption: encryption, sessionDataKeys: new Map(), activeRequest: request,
                applySessions: () => {}, includeTurnsProjection: false, awaitDisplayProjectionMaintenance: true, log: { log: () => {} } });

            // A message still waiting from 0.2 has no sender proof: only the stored layout shows its computer that it may start.
            await db.session.update({ where: { id: session.id }, data: { pendingCount: 1 } });
            const waiting = await open();
            expect(waiting.displayProjectionMaintenance).toEqual({ status: 'deferred' });
            expect(waiting.ok && waiting.session).toMatchObject({ metadata: { claudeSessionId: 'claude-1' } });
            expect(writes).toEqual([]);
            await db.session.update({ where: { id: session.id }, data: { pendingCount: 0 } });

            const first = await open();
            expect(first.displayProjectionMaintenance).toEqual({ status: 'satisfied' });
            expect(writes).toEqual([200]);

            const stored = (await (await request(`/v2/sessions/${session.id}`)).json()).session;
            expect(stored).toMatchObject({ metadataLayoutVersion: 1, metadataVersion: 6, agentStateVersion: 8 });
            expect(mode === 'plain' ? JSON.parse(stored.agentState) : await cipher.decryptRaw(stored.agentState)).toEqual(releasedAgentState);

            const second = await open();
            expect(writes).toEqual([200]);
            expect(second.ok && second.session).toMatchObject({
                ownerMetadataView: { name: 'Renamed by the person', path: '/home/owner/project', summary: { text: 'What the Session is about' },
                    permissionMode: 'default', claudeSessionId: 'claude-1' },
                agentState: { requests: { open: { tool: 'Bash' } }, completedRequests: { answered: { status: 'approved' } } },
            });
        });
    });
});
