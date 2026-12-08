import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    buildAccountStoredContentCompatibilitySocketAuthV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import {
    deriveSessionRecordAssociationKeyV1, SESSION_RECORD_ASSOCIATION_CONFLICT, SESSION_RECORD_HISTORY_PATH_V1,
    SessionRecordHistoryResponseV1Schema,
} from '@happier-dev/protocol/sessions/listing/recordHistory';
import { createPlainSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';

import { db } from '@/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { eventRouter, type ClientConnection } from '@/app/events/eventRouter';
import { evaluateAccountStoredContentSocketCompatibility, writeAccountStoredContentCompatibilityForSocket } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { createFakeSocket } from '../../testkit/socketHarness';
import { withAuthenticatedTestApp } from '../../testkit/sqliteFastify';
import { sessionRoutes } from './sessionRoutes';

const authentication = { authentication: 'real' } as const;

async function createAccount() {
    const { id } = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
    const token = await createAccountTokenForTests(id, { kind: 'account', authority: 'present_user' });
    return { id, headers: {
        authorization: `Bearer ${token}`,
        ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
    } };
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
                    await app.inject({ method: 'POST', url: '/v1/sessions', headers: owner.headers, payload: birthPayload(tag, key) }),
                    await app.inject({ method: 'POST', url: '/v1/sessions', headers: owner.headers, payload: birthPayload(tag, key) }),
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

    it('reopens one Account’s exact record from bodyless persisted Session rows', async () => {
        const owner = await createAccount();
        const other = await createAccount();
        const key = deriveSessionRecordAssociationKeyV1({ accountId: owner.id, record: { kind: 'workflow', id: 'opaque-record-id' } });
        const anotherKey = deriveSessionRecordAssociationKeyV1({ accountId: owner.id, record: { kind: 'artifact', id: 'opaque-record-id' } });
        const matchingIds: string[] = [];

        await withAuthenticatedTestApp(sessionRoutes, async app => {
            const wrongMode = {
                accountId: owner.id, record: { kind: 'workflow', id: 'opaque-record-id' },
                accountContentKey: new Uint8Array(32).fill(13),
            };
            const mismatchedMode = await app.inject({ method: 'POST', url: '/v1/sessions', headers: owner.headers,
                payload: birthPayload(`wrong-mode-${crypto.randomUUID()}`, deriveSessionRecordAssociationKeyV1(wrongMode)) });
            expect(mismatchedMode.statusCode, mismatchedMode.body).toBe(400);

            for (const [prefix, associationKey, headers] of [
                ['matching-one', key, owner.headers], ['matching-two', key, owner.headers],
                ['wrong-record', anotherKey, owner.headers], ['other-account', key, other.headers],
                ['ordinary', undefined, owner.headers],
            ] as const) {
                const tag = `${prefix}-${crypto.randomUUID()}`;
                const birth = await app.inject({ method: 'POST', url: '/v1/sessions', headers,
                    payload: birthPayload(tag, associationKey) });
                expect(birth.statusCode, birth.body).toBe(200);
                const { id } = birth.json<{ session: { id: string } }>().session;
                if (prefix.startsWith('matching')) matchingIds.push(id);
                if (prefix === 'matching-one') {
                    const retry = await app.inject({ method: 'POST', url: '/v1/sessions', headers,
                        payload: birthPayload(tag, associationKey) });
                    expect(retry.statusCode, retry.body).toBe(200);
                    expect(retry.json().session.id).toBe(id);
                    const conflictingRetry = await app.inject({ method: 'POST', url: '/v1/sessions', headers,
                        payload: birthPayload(tag, anotherKey) });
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
