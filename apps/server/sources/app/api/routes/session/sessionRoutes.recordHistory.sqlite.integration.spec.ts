import { randomBytes } from 'node:crypto';
import { encodeBase64 } from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealEncryptedDataKeyEnvelopeV1, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol';
import {
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    buildAccountStoredContentCompatibilitySocketAuthV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import {
    deriveSessionRecordAssociationKeyV1, SESSION_RECORD_ASSOCIATION_CONFLICT, SESSION_RECORD_HISTORY_PATH_V1,
    SessionRecordHistoryResponseV1Schema,
} from '@happier-dev/protocol/sessions/listing/recordHistory';
import { SESSION_BIRTH_LAUNCH_WITNESS_HEADER_V1 } from '@happier-dev/protocol/sessions/creation/sessionBirthLaunchWitnessV1';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { createPlainSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';

import { db } from '@/storage/db';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createHomeCloudSessionBirth } from '@/app/session/cloud/createHomeCloudSessionBirth';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { eventRouter, type ClientConnection } from '@/app/events/eventRouter';
import { evaluateAccountStoredContentSocketCompatibility, writeAccountStoredContentCompatibilityForSocket } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { createFakeSocket } from '../../testkit/socketHarness';
import { withAuthenticatedTestApp } from '../../testkit/sqliteFastify';
import { sessionRoutes } from './sessionRoutes';

const authentication = { authentication: 'real' } as const;

async function createAccount(encryptionMode: 'plain' | 'e2ee' = 'plain') {
    const binding = encryptionMode === 'e2ee' ? createSignedAccountContentBinding() : null;
    const accountContentKey = binding ? randomBytes(32) : undefined;
    const { id } = await db.account.create({ data: { ...binding, encryptionMode }, select: { id: true } });
    const token = await createAccountTokenForTests(id, { kind: 'account', authority: 'present_user' });
    return {
        id,
        async birth(tag: string, recordAssociationKey?: string) {
            const plain = birthPayload(tag, recordAssociationKey);
            if (!binding || !accountContentKey) return plain;
            const sessionDataKey = randomBytes(32);
            return {
                ...plain,
                encryptionMode,
                sharedMetadata: { ciphertext: encodeBase64(await sealSessionDataKeyBundleV0({ v: 1 }, sessionDataKey)) },
                ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ ownerMetadata: { v: 1 },
                    material: { type: 'legacy', secret: accountContentKey }, randomBytes,
                    writePolicy: admitAccountWritePolicy({ mode: encryptionMode, accountScopedWriteV2At: null }) }),
                dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy',
                    dataKey: sessionDataKey, recipientPublicKey: binding.contentPublicKey, randomBytes })),
            };
        },
        accountContentKey,
        headers: {
            authorization: `Bearer ${token}`,
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
            ...(binding ? { [SESSION_BIRTH_LAUNCH_WITNESS_HEADER_V1]: '1' } : {}),
        },
    };
}

function birthPayload(tag: string, recordAssociationKey?: string) {
    return {
        tag,
        encryptionMode: 'plain',
        metadataLayoutVersion: 1,
        sharedMetadata: { ciphertext: '{"v":1}' },
        ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 }),
        ...(recordAssociationKey ? { recordAssociationKey } : {}),
    };
}

describe('record Session history over the ordinary Session routes', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-session-record-history-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it('lists an ordinary Home Cloud birth under its pinned record and rejoins the same Session', async () => {
        const owner = await createAccount();
        const homeId = await getOrCreateServerIdentityId();
        const providerSessionId = `bc-${crypto.randomUUID()}`;
        const key = (id: string) => deriveSessionRecordAssociationKeyV1({ accountId: owner.id, record: { kind: 'artifact', id } });
        const tag = `cloud-${crypto.randomUUID()}`;
        const create = () => createHomeCloudSessionBirth({
            homeId, providerSessionId, authentication: createPresentUserSessionAccessAuthentication(),
            input: {
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.cursor', localId: 'cursor' } },
                directory: { kind: 'managed' }, sessionPlacement: { kind: 'home' }, recordAssociationKey: key('pinned'),
            },
            descriptor: { v: 1, agentId: 'cursor', agent: { source: 'cloud', providerSessionId } },
            birth: { accountId: owner.id, tag, accountEncryptionMode: 'plain', defaultAccountMode: 'plain', storagePolicy: 'optional' },
        });
        const first = await create();
        expect(first.kind).toBe('created');
        if (first.kind !== 'created') throw new Error('Expected the Home Session birth');
        await expect(create()).resolves.toMatchObject({ kind: 'rejoined', session: { id: first.session.id } });
        await withAuthenticatedTestApp(sessionRoutes, async app => {
            const list = async (id: string) => {
                const page = await app.inject({ method: 'POST', url: SESSION_RECORD_HISTORY_PATH_V1, headers: owner.headers,
                    payload: { associationKey: key(id) } });
                expect(page.statusCode, page.body).toBe(200);
                return SessionRecordHistoryResponseV1Schema.parse(page.json()).sessions.map(row => row.sessionId);
            };
            await expect(list('pinned')).resolves.toEqual([first.session.id]);
            await expect(list('active')).resolves.toEqual([]);
        }, authentication);
    });

    it('sends one exact pinned birth to its Account without publishing a second birth on rejoin', async () => {
        const [owner, other] = await Promise.all([createAccount(), createAccount()]);
        const sockets = [owner, other].map(account => {
            const socket = Object.assign(createFakeSocket({ id: account.id }), {
                data: { userId: account.id, clientType: 'user-scoped', authAuthority: 'present_user', authTokenAuthenticationEvidence: [] },
            });
            writeAccountStoredContentCompatibilityForSocket(socket, evaluateAccountStoredContentSocketCompatibility(
                buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION)));
            const connection: ClientConnection = {
                connectionType: 'user-scoped', userId: account.id, socket: socket as unknown as ClientConnection['socket'],
            };
            eventRouter.addConnection(account.id, connection);
            return { socket, connection };
        });
        const key = deriveSessionRecordAssociationKeyV1({ accountId: owner.id, record: { kind: 'workflow', id: 'opaque-record-id' } });
        const tag = `pushed-${crypto.randomUUID()}`;
        try {
            await withAuthenticatedTestApp(sessionRoutes, async app => {
                const births = [
                    await app.inject({ method: 'POST', url: '/v1/sessions', headers: owner.headers, payload: await owner.birth(tag, key) }),
                    await app.inject({ method: 'POST', url: '/v1/sessions', headers: owner.headers, payload: await owner.birth(tag, key) }),
                ];
                for (const birth of births) expect(birth.statusCode, birth.body).toBe(200);
                const { id, createdAt } = births[0]!.json<{ session: { id: string; createdAt: number } }>().session;
                const readBirthUpdates = () => sockets.map(({ socket }) => socket.emit.mock.calls.filter(([event]) => event === 'update')
                    .map(([, payload]) => UpdateContainerSchema.parse(payload).body).filter(body => body.t === 'new-session'));
                await vi.waitFor(() => expect(readBirthUpdates()[0]).toHaveLength(1));
                const received = readBirthUpdates();
                expect(received[0]![0]).toMatchObject({ id, createdAt, recordAssociationKey: key });
                expect(received[1]).toHaveLength(0);
            }, authentication);
        } finally {
            for (const { connection } of sockets) eventRouter.removeConnection(connection.userId, connection);
        }
    });

    it.each(['plain', 'e2ee'] as const)('reopens one %s Account’s exact record from bodyless persisted Session rows', async mode => {
        const [owner, other] = await Promise.all([createAccount(mode), createAccount(mode)]);
        const record = { kind: 'workflow', id: 'opaque-record-id' };
        const association = { accountId: owner.id, record, accountContentKey: owner.accountContentKey };
        const key = deriveSessionRecordAssociationKeyV1(association);
        const anotherKey = deriveSessionRecordAssociationKeyV1({ ...association, record: { ...record, kind: 'artifact' } });
        const matchingIds: string[] = [];

        await withAuthenticatedTestApp(sessionRoutes, async app => {
            const wrongMode = { ...association, accountContentKey: mode === 'plain' ? randomBytes(32) : undefined };
            const mismatchedMode = await app.inject({ method: 'POST', url: '/v1/sessions', headers: owner.headers,
                payload: await owner.birth(`wrong-mode-${crypto.randomUUID()}`, deriveSessionRecordAssociationKeyV1(wrongMode)) });
            expect(mismatchedMode.statusCode, mismatchedMode.body).toBe(400);

            for (const [prefix, associationKey, account] of [
                ['matching-one', key, owner], ['matching-two', key, owner],
                ['wrong-record', anotherKey, owner], ['other-account', key, other],
                ['ordinary', undefined, owner],
            ] as const) {
                const tag = `${prefix}-${crypto.randomUUID()}`;
                const payload = await account.birth(tag, associationKey);
                const birth = await app.inject({ method: 'POST', url: '/v1/sessions', headers: account.headers, payload });
                expect(birth.statusCode, birth.body).toBe(200);
                const { id } = birth.json<{ session: { id: string } }>().session;
                if (prefix.startsWith('matching')) matchingIds.push(id);
                if (prefix === 'matching-one') {
                    const retry = await app.inject({ method: 'POST', url: '/v1/sessions', headers: account.headers, payload });
                    expect(retry.statusCode, retry.body).toBe(200);
                    expect(retry.json().session.id).toBe(id);
                    const conflictingRetry = await app.inject({ method: 'POST', url: '/v1/sessions', headers: account.headers,
                        payload: { ...payload, recordAssociationKey: anotherKey } });
                    expect(conflictingRetry.statusCode).toBe(409);
                    expect(conflictingRetry.json()).toEqual({ error: SESSION_RECORD_ASSOCIATION_CONFLICT });
                }
            }
        }, authentication);

        // Read a fresh app instance through the authenticated route with no UI or Session body cache.
        await withAuthenticatedTestApp(sessionRoutes, async app => {
            const defaultPage = await app.inject({ method: 'POST', url: SESSION_RECORD_HISTORY_PATH_V1, headers: owner.headers,
                payload: { associationKey: key } });
            expect(defaultPage.statusCode, defaultPage.body).toBe(200);
            const fullPage = SessionRecordHistoryResponseV1Schema.parse(defaultPage.json());
            const first = await app.inject({ method: 'POST', url: SESSION_RECORD_HISTORY_PATH_V1, headers: owner.headers,
                payload: { associationKey: key, limit: 1 } });
            expect(first.statusCode, first.body).toBe(200);
            const firstPage = SessionRecordHistoryResponseV1Schema.parse(first.json());
            expect(firstPage.sessions).toHaveLength(1);
            expect(firstPage.nextCursor).toEqual(firstPage.sessions[0]);
            const second = await app.inject({ method: 'POST', url: SESSION_RECORD_HISTORY_PATH_V1, headers: owner.headers,
                payload: { associationKey: key, cursor: firstPage.nextCursor, limit: 1 } });
            expect(second.statusCode, second.body).toBe(200);
            const secondPage = SessionRecordHistoryResponseV1Schema.parse(second.json());
            expect(secondPage.sessions).toHaveLength(1);
            expect(secondPage.nextCursor).toBeNull();
            const pagedSessions = [...firstPage.sessions, ...secondPage.sessions];
            expect(fullPage).toEqual({ sessions: pagedSessions, nextCursor: null });
            expect(pagedSessions.map(row => row.sessionId).sort()).toEqual(matchingIds.sort());
        }, authentication);
    });
});
