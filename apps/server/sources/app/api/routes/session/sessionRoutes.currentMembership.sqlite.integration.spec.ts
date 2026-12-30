import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyReply, FastifyRequest } from "fastify";
import tweetnacl from "tweetnacl";
import { sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests, pauseSqliteRequest, selectsField } from "@/testkit/observeSqliteRequests";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { sessionRoutes } from "./sessionRoutes";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { inspectSessionAccessGrants } from "@/app/session/access/sessionAccessGrantInspection";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { V2SessionListResponseSchema, V2SessionRecordSchema, projectSessionDisplayV1,
    sealSessionSharedDisplayEnvelopeV1Sync, sealSessionOwnerDisplayEnvelopeV1 } from '@happier-dev/protocol';
import { matchSessionListFilterV1, normalizeSessionListFilterV1, readSessionListAudiencesV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';

type Deferred = Readonly<{
    promise: Promise<void>;
    resolve: () => void;
}>;

function deferred(): Deferred {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

async function expectBarrierEnteredBeforeResponse(
    barrier: Readonly<{ reached: Promise<void> }>,
    response: Promise<unknown>,
): Promise<void> {
    await expect(Promise.race([
        barrier.reached.then(() => "barrier-entered" as const),
        response.then(() => "response-completed" as const),
    ])).resolves.toBe("barrier-entered");
}

function pauseAfterSessionDetailRead(sessionId: string) {
    const reached = deferred();
    const release = deferred();
    let paused = false;
    // Each read gets its own transaction delegate. Pause the actual pinned snapshot after it returns this Session.
    const stop = observeSqliteRequests({ after: async (request, rows) => {
        if (paused || request.model !== 'Session' || request.action !== 'findMany' || !request.transactionId) return;
        if (!Array.isArray(rows) || !rows.some((row: unknown) =>
            row && typeof row === 'object' && 'id' in row && row.id === sessionId && 'metadata' in row)) return;
        paused = true;
        reached.resolve();
        await release.promise;
    } });
    return { reached: reached.promise, release: release.resolve, stop };
}

/** Hold a request before its read snapshot sees the database. */
const pauseBeforeReadSnapshot = () => pauseSqliteRequest(request => request.transactionId !== undefined);

async function createSharedSessionFixture(encryptionMode: 'plain' | 'e2ee' = 'plain'): Promise<Readonly<{
    ownerId: string;
    collaboratorId: string;
    sessionId: string;
    messageId: string;
    localId: string;
    observedRevision: string;
}>> {
    const owner = await db.account.create({
        data: encryptionMode === 'e2ee' ? { ...createSignedAccountContentBinding(), encryptionMode }
            : { publicKey: `pk-current-member-owner-${crypto.randomUUID()}`, encryptionMode },
        select: { id: true },
    });
    const collaborator = await db.account.create({
        data: encryptionMode === 'e2ee' ? { ...createSignedAccountContentBinding(), encryptionMode }
            : { publicKey: `pk-current-member-collaborator-${crypto.randomUUID()}`, encryptionMode },
        select: { id: true },
    });
    const session = await db.session.create({
        data: {
            tag: `current-member-${crypto.randomUUID()}`,
            accountId: owner.id,
            encryptionMode,
            metadata: encryptionMode === 'plain' ? JSON.stringify({ t: "plain", v: {} }) : 'encrypted-metadata',
            agentState: null,
        },
        select: { id: true },
    });
    await db.sessionGrant.create({
        data: { principalKind: 'account',
            sessionId: session.id,
            createdByAccountId: owner.id,
            accountId: collaborator.id,
            accessLevel: "view",
        },
    });
    const message = await db.sessionMessage.create({
        data: {
            sessionId: session.id,
            localId: "input-1",
            seq: 1,
            messageRole: "user",
            content: encryptionMode === 'e2ee' ? { t: 'encrypted', c: 'encrypted-transcript-original' } : {
                t: "plain",
                v: {
                    role: "user",
                    content: { type: "text", text: "private transcript content" },
                },
            },
            inputAdmissionReceipt: {
                v: 1,
                issuer: "authenticatedAccount",
                actorAccountId: collaborator.id,
                sessionRelationship: "sharedEditor",
            },
        },
        select: { id: true, updatedAt: true },
    });
    await db.sessionTurn.create({
        data: {
            sessionId: session.id,
            turnId: "turn-1",
            status: "completed",
            startedAt: 1n,
            updatedAt: 2n,
        },
    });

    return {
        ownerId: owner.id,
        collaboratorId: collaborator.id,
        sessionId: session.id,
        messageId: message.id,
        localId: "input-1",
        observedRevision: `message-updated-at:${message.updatedAt.getTime()}`,
    };
}

async function revokeShare(params: Readonly<{ sessionId: string; collaboratorId: string }>): Promise<void> {
    await db.sessionGrant.delete({
        where: { principalKind: 'account',
            sessionId_accountId: {
                sessionId: params.sessionId,
                accountId: params.collaboratorId,
            },
        },
    });
}

describe("sessionRoutes current shared-participant reads (integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-session-current-participant-",
            initAuth: false,
            sqliteConnectionLimit: 2,
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    beforeEach(() => {
        vi.resetModules();
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional" });
    });

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.sessionTurnMutationReceipt.deleteMany(),
            () => db.sessionTurn.deleteMany(),
            () => db.sessionMessage.deleteMany(),
            () => db.sessionGrant.deleteMany({ where: { principalKind: 'account' } }),
            () => db.accountChange.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('retains an admitted manager roster and observes capability downgrade on the next inspection', async () => {
        const fixture = await createSharedSessionFixture();
        const share = { sessionId_accountId: { sessionId: fixture.sessionId, accountId: fixture.collaboratorId } };
        await db.sessionGrant.update({ where: { principalKind: 'account', ...share }, data: { accessLevel: 'admin' } });
        const params = { actorAccountId: fixture.collaboratorId, sessionId: fixture.sessionId,
            authentication: createPresentUserSessionAccessAuthentication() };
        expect(await inspectSessionAccessGrants(params)).toMatchObject({ ok: true, value: { visibility: 'complete' } });
        const barrier = pauseSqliteRequest(request =>
            request.model === 'Session' && request.action === 'findUniqueOrThrow' && selectsField(request, 'grants'));
        const response = inspectSessionAccessGrants(params);
        try {
            await expectBarrierEnteredBeforeResponse(barrier, response);
            await db.sessionGrant.update({ where: { principalKind: 'account', ...share }, data: { accessLevel: 'view' } });
            barrier.release();
            const result = await response;
            expect(await inspectSessionAccessGrants(params)).toMatchObject({ ok: true, value: { visibility: 'self', grants: [] } });
            expect(result).toMatchObject({ ok: true, value: { visibility: 'complete' } });
        } finally {
            barrier.release(); await response; barrier.restore();
        }
    });

    it.each(['downgraded', 'revoked'] as const)('retains admitted recipient access until the next inspection after its grant is %s', async (scenario) => {
        const fixture = await createSharedSessionFixture();
        const share = { sessionId_accountId: { sessionId: fixture.sessionId, accountId: fixture.collaboratorId } };
        await db.sessionGrant.update({ where: { principalKind: 'account', ...share }, data: { accessLevel: 'edit' } });
        const params = { actorAccountId: fixture.ownerId, sessionId: fixture.sessionId,
            recipientAccountId: fixture.collaboratorId, authentication: createPresentUserSessionAccessAuthentication() };
        const barrier = pauseSqliteRequest(request =>
            request.model === 'Session' && request.action === 'findUniqueOrThrow' && selectsField(request, 'grants'));
        const response = inspectSessionAccessGrants(params);
        try {
            await expectBarrierEnteredBeforeResponse(barrier, response);
            if (scenario === 'revoked') await revokeShare(fixture);
            else await db.sessionGrant.update({ where: { principalKind: 'account', ...share }, data: { accessLevel: 'view' } });
            barrier.release();
            expect(await response).toMatchObject({ ok: true, value: { visibility: 'complete', recipientAccess: {
                accountId: fixture.collaboratorId,
                effectiveAccess: { level: 'edit', capabilities: { readTranscript: true, submitAgentInput: true } },
            } } });
            expect(await inspectSessionAccessGrants(params)).toMatchObject({ ok: true, value: { visibility: 'complete', recipientAccess: {
                accountId: fixture.collaboratorId,
                effectiveAccess: scenario === 'revoked' ? null : { level: 'view', capabilities: { readTranscript: true, submitAgentInput: false } },
            } } });
        } finally {
            barrier.release(); await response; barrier.restore();
        }
    });

    it.each(['owner', 'mode mismatch', 'revoked'] as const)('applies initial detail admission through the route (%s)', async (scenario) => {
        const fixture = await createSharedSessionFixture();
        await db.account.update({ where: { id: fixture.ownerId }, data: {
            ...createSignedAccountContentBinding(), encryptionMode: 'plain',
        } });
        await db.session.update({ where: { id: fixture.sessionId }, data: {
            metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
            ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1 } }),
        } });
        if (scenario !== 'owner') await db.account.update({ where: { id: fixture.ownerId }, data: { encryptionMode: 'e2ee' } });
        if (scenario === 'revoked') await revokeShare(fixture);
        await withAuthenticatedTestApp(app => sessionRoutes(app), async app => {
            const response = await app.inject({ method: 'GET',
                url: `/v2/sessions/${fixture.sessionId}?accessProjectionVersion=1`,
                headers: { 'x-test-user-id': scenario === 'revoked' ? fixture.collaboratorId : fixture.ownerId,
                    'x-happier-account-stored-content-protocol': '4' } });
            expect(response.statusCode, response.body).toBe(scenario === 'owner' ? 200 : scenario === 'mode mismatch' ? 409 : 404);
        });
    });

    it.each(['plain', 'e2ee'] as const)('captures %s owner session detail from one snapshot with no later admission', async (accountMode) => {
        const fixture = await createSharedSessionFixture();
        await db.account.update({ where: { id: fixture.ownerId }, data: {
            ...createSignedAccountContentBinding(), encryptionMode: accountMode,
        } });
        const ciphertext = 'oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==';
        const ownerMetadata = accountMode === 'plain'
            ? { t: 'plain', v: { v: 1 } } : { t: 'encrypted', c: ciphertext };
        await db.session.update({ where: { id: fixture.sessionId }, data: {
            metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
            ownerMetadata: JSON.stringify(ownerMetadata),
        } });
        await withAuthenticatedTestApp(app => sessionRoutes(app), async app => {
            // Session and Account facts come from one snapshot: a second one would be a re-admission.
            const snapshots = new Set<string | undefined>();
            const stop = observeSqliteRequests({ before: request => {
                if (request.model === 'Session' || request.model === 'Account') snapshots.add(request.transactionId);
            } });
            try {
                const result = await app.inject({ method: 'GET',
                    url: `/v2/sessions/${fixture.sessionId}?accessProjectionVersion=1`,
                    headers: { 'x-test-user-id': fixture.ownerId, 'x-happier-account-stored-content-protocol': '4' } });
                expect(result.statusCode).toBe(200);
                expect(result.json().session).toMatchObject({ id: fixture.sessionId,
                    effectiveAccess: { level: 'owner' }, ownerMetadata });
                expect(snapshots.size).toBe(1);
            } finally {
                stop();
            }
        });
    });

    it.each([
        { methodId: 'key_challenge', statusCode: 403, error: 'team_authentication_required' },
        { methodId: 'missing-method', statusCode: 503, error: 'team_authentication_unavailable' },
    ])('says a message needs the Team sign-in ($statusCode) without writing it', async ({ methodId, statusCode, error }) => {
        harness.resetEnv({ HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1' });
        const fixture = await createSharedSessionFixture();
        await revokeShare(fixture);
        const team = await db.team.create({ data: { name: crypto.randomUUID(),
            authenticationPolicy: { v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId }] } } });
        await db.teamMembership.create({ data: {
            teamId: team.id, accountId: fixture.collaboratorId, role: 'member', sessionAccessStartsAt: null } });
        const grant = await db.sessionGrant.create({ data: { principalKind: 'team',
            sessionId: fixture.sessionId, teamId: team.id, accessLevel: 'edit', effectiveAt: new Date() } });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        const before = await db.sessionMessage.count({ where: { sessionId: fixture.sessionId } });
        try {
            await withAuthenticatedTestApp(app => sessionRoutes(app), async app => {
                const send = (accountId: string) => app.inject({ method: 'POST', url: `/v2/sessions/${fixture.sessionId}/messages`,
                    headers: { 'x-test-user-id': accountId, 'x-happier-account-stored-content-protocol': '4' },
                    payload: { localId: crypto.randomUUID(), messageRole: 'user',
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Hello' } } } } });
                const refused = await send(fixture.collaboratorId);
                expect(refused.statusCode, refused.body).toBe(statusCode);
                expect(refused.json()).toEqual({ error });
                const unrelated = await send(stranger.id);
                expect(unrelated.statusCode, unrelated.body).toBe(404);
                expect(unrelated.json()).toEqual({ error: 'Session not found' });
            });
            expect(await db.sessionMessage.count({ where: { sessionId: fixture.sessionId } })).toBe(before);
        } finally {
            await db.sessionGrant.delete({ where: { id: grant.id } });
        }
    });

    it('returns typed Team sign-in denials on the turns route while hiding the Session from outsiders', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1' });
        const fixture = await createSharedSessionFixture();
        await revokeShare(fixture);
        const team = await db.team.create({ data: { name: crypto.randomUUID(),
            authenticationPolicy: { v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }] },
        } });
        await db.teamMembership.create({ data: {
            teamId: team.id, accountId: fixture.collaboratorId, role: 'member', sessionAccessStartsAt: null,
        } });
        const grant = await db.sessionGrant.create({ data: { principalKind: 'team',
            sessionId: fixture.sessionId, teamId: team.id, accessLevel: 'view', effectiveAt: new Date() } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        try {
            await withAuthenticatedTestApp(sessionRoutes, async app => {
                const readTurns = (accountId: string, sessionId: string, evidence?: string) => app.inject({
                    method: 'GET', url: `/v1/sessions/${sessionId}/turns`,
                    headers: { 'x-test-user-id': accountId,
                        ...(evidence ? { 'x-test-authentication-evidence': evidence } : {}) },
                });
                const required = await readTurns(fixture.collaboratorId, fixture.sessionId);
                const signedIn = await readTurns(fixture.collaboratorId, fixture.sessionId,
                    JSON.stringify([{ kind: 'home_method', methodId: 'key_challenge' }]));
                expect(signedIn.statusCode, signedIn.body).toBe(200);
                expect(signedIn.json()).toMatchObject({
                    v: 1, sessionId: fixture.sessionId, turns: [expect.objectContaining({ turnId: 'turn-1' })],
                });

                await db.team.update({ where: { id: team.id }, data: {
                    authenticationPolicy: { v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'missing-method' }] },
                } });
                const unavailable = await readTurns(fixture.collaboratorId, fixture.sessionId);
                const hidden = await readTurns(outsider.id, fixture.sessionId);
                const missing = await readTurns(outsider.id, crypto.randomUUID());
                expect(hidden.statusCode).toBe(404);
                expect(missing.statusCode).toBe(404);
                expect(hidden.json()).toEqual({ error: 'Session not found' });
                expect(missing.json()).toEqual(hidden.json());

                expect.soft(required.statusCode, required.body).toBe(403);
                expect.soft(required.json()).toEqual({ error: 'team_authentication_required' });
                expect.soft(unavailable.statusCode, unavailable.body).toBe(503);
                expect.soft(unavailable.json()).toEqual({ error: 'team_authentication_unavailable' });
            });
        } finally {
            await db.sessionGrant.delete({ where: { id: grant.id } });
        }
    });

    it.each([
        { methodId: 'key_challenge', statusCode: 403, error: 'team_authentication_required' },
        { methodId: 'missing-method', statusCode: 503, error: 'team_authentication_unavailable' },
    ])('retains admitted Team detail and applies authentication denial ($statusCode) on the next request', async ({ methodId, statusCode, error }) => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1' });
        const fixture = await createSharedSessionFixture();
        await db.account.update({ where: { id: fixture.ownerId }, data: {
            ...createSignedAccountContentBinding(), encryptionMode: 'plain',
        } });
        await db.account.update({ where: { id: fixture.collaboratorId }, data: {
            ...createSignedAccountContentBinding(), encryptionMode: 'e2ee',
        } });
        await db.session.update({ where: { id: fixture.sessionId }, data: {
            metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
            ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1 } }),
        } });
        await revokeShare(fixture);
        const team = await db.team.create({ data: { name: crypto.randomUUID() } });
        const membership = await db.teamMembership.create({ data: {
            teamId: team.id, accountId: fixture.collaboratorId, role: 'member', sessionAccessStartsAt: null,
        } });
        const grant = await db.sessionGrant.create({ data: { principalKind: 'team',
            sessionId: fixture.sessionId, teamId: team.id, accessLevel: 'view', effectiveAt: new Date(),
        } });
        try {
            await withAuthenticatedTestApp(app => sessionRoutes(app), async app => {
                const barrier = pauseAfterSessionDetailRead(fixture.sessionId);
                const request = { method: 'GET' as const,
                    url: `/v2/sessions/${fixture.sessionId}?accessProjectionVersion=1`,
                    headers: { 'x-test-user-id': fixture.collaboratorId,
                        'x-happier-account-stored-content-protocol': '4' } };
                const response = app.inject(request);
                try {
                    await expectBarrierEnteredBeforeResponse(barrier, response);
                    await db.team.update({ where: { id: team.id }, data: {
                        authenticationPolicy: { v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId }] },
                    } });
                    barrier.release();
                    const result = await response;
                    expect(result.statusCode, result.body).toBe(200);
                    const current = await app.inject(request);
                    expect(current.statusCode, current.body).toBe(statusCode);
                    expect(current.json()).toEqual({ error, ...(statusCode === 403 ? { signInTeamId: team.id } : {}) });
                } finally {
                    barrier.stop();
                    barrier.release();
                    await response;
                }
            });
        } finally {
            await db.sessionGrant.delete({ where: { id: grant.id } });
            await db.teamMembership.delete({ where: { id: membership.id } });
            await db.team.delete({ where: { id: team.id } });
        }
    });

    it("tells each reader every Team of theirs that has the Session, and no other", async () => {
        const fixture = await createSharedSessionFixture();
        await db.session.update({ where: { id: fixture.sessionId }, data: { metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
            ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1 } }), displayProjectionV1: JSON.stringify({ v: 1, sourceMetadataVersion: 0,
                metadataLayoutVersion: 1, shared: { t: 'plain', v: { v: 1 } } }) } });
        const teams = await Promise.all(['both', 'both', 'owner', 'nobody'].map(() => db.team.create({ data: { name: crypto.randomUUID() } })));
        const [first, second, ownerOnly, unseen] = teams.map(team => team.id) as [string, string, string, string];
        const teamIds = teams.map(team => team.id);
        await db.teamMembership.createMany({ data: [
            ...[first, second, ownerOnly].map(teamId => ({ teamId, accountId: fixture.ownerId, role: 'member' as const })),
            ...[first, second].map(teamId => ({ teamId, accountId: fixture.collaboratorId, role: 'member' as const })),
        ] });
        await db.sessionGrant.createMany({ data: teamIds.map(teamId => ({
            principalKind: 'team', sessionId: fixture.sessionId, teamId, accessLevel: 'view' as const, effectiveAt: new Date(),
        })) });
        try {
            await withAuthenticatedTestApp(app => sessionRoutes(app), async app => {
                const read = async (accountId: string, query = '?accessProjectionVersion=1') => {
                    const response = await app.inject({ url: `/v2/sessions/${fixture.sessionId}${query}`,
                        headers: { 'x-test-user-id': accountId, 'x-happier-account-stored-content-protocol': '4' } });
                    expect(response.statusCode, response.body).toBe(200);
                    return V2SessionRecordSchema.parse(response.json().session).effectiveAccess;
                };
                const follows = (access: Awaited<ReturnType<typeof read>>, teamId: string) => matchSessionListFilterV1(
                    normalizeSessionListFilterV1({ scope: 'all_accessible', homeServerIds: ['home'],
                        startedBy: ['you', 'other_account', 'triggers', 'agents'],
                        audiences: { include: [{ serverId: 'home', kind: 'team', teamId }], exclude: [] } }),
                    { serverId: 'home', kind: 'session', startedBy: 'you', audiences: readSessionListAudiencesV1(access?.audienceContext) }, 'daemonRule');
                const owner = await read(fixture.ownerId);
                expect(teamIds.map(teamId => follows(owner, teamId))).toEqual(['match', 'match', 'match', 'miss']);
                const member = await read(fixture.collaboratorId);
                expect(teamIds.map(teamId => follows(member, teamId))).toEqual(['match', 'match', 'miss', 'miss']);
                for (const hidden of [ownerOnly, unseen]) expect(JSON.stringify(member)).not.toContain(hidden);
                // The released request leaves Teams out, so it must not say that there are none.
                const released = await read(fixture.ownerId, '');
                expect(follows(released, first)).toBe('unavailable');
            });
        } finally {
            await db.sessionGrant.deleteMany({ where: { sessionId: fixture.sessionId } });
            await db.teamMembership.deleteMany({ where: { teamId: { in: teamIds } } });
            await db.team.deleteMany({ where: { id: { in: teamIds } } });
        }
    });

    it.each(['plain', 'e2ee'] as const)('returns only the %s notification title to a current Team member before Team sign-in', async encryptionMode => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1' });
        const fixture = await createSharedSessionFixture(encryptionMode);
        const title = 'Shared Session title';
        const senderName = 'Session sender';
        const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
        const sessionKey = randomBytes(32);
        const recipientKey = tweetnacl.box.keyPair();
        await db.account.update({ where: { id: fixture.ownerId }, data: { name: senderName } });
        await db.account.update({ where: { id: fixture.collaboratorId }, data: {
            ...createSignedAccountContentBinding(recipientKey.publicKey), encryptionMode: 'e2ee',
        } });
        let dataEncryptionKey: string | null = null;
        if (encryptionMode === 'e2ee') {
            const encryptedDataKey = sealEncryptedDataKeyEnvelopeV1({
                suite: 'legacy', purpose: 'session', dataKey: sessionKey, recipientPublicKey: recipientKey.publicKey, randomBytes,
            });
            await db.sessionDataKeyEnvelope.create({ data: {
                sessionId: fixture.sessionId, recipientAccountId: fixture.collaboratorId, encryptedDataKey: new Uint8Array(encryptedDataKey),
            } });
            dataEncryptionKey = Buffer.from(encryptedDataKey).toString('base64');
        }
        const metadata = { v: 1 as const, summary: { text: title, updatedAt: 0 } };
        const shared = sealSessionSharedDisplayEnvelopeV1Sync({
            sessionMode: encryptionMode,
            display: { v: 1, summaryText: title, lifecycleStateReason: 'machine_access_withdrawn' },
            encryptPayload: payload => {
                const nonce = new Uint8Array(tweetnacl.secretbox.nonceLength).fill(3);
                const ciphertext = tweetnacl.secretbox(Buffer.from(JSON.stringify(payload)), nonce, sessionKey);
                return Buffer.concat([nonce, ciphertext]).toString('base64');
            },
        });
        if (!shared.ok) throw new Error('Shared display fixture could not be sealed');
        await db.session.update({ where: { id: fixture.sessionId }, data: {
            metadataLayoutVersion: 1,
            metadata: encryptionMode === 'plain' ? JSON.stringify(metadata) : 'encrypted-metadata',
            ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1, name: 'Owner-only title' } }),
            displayProjectionV1: JSON.stringify({
                v: 1, sourceMetadataVersion: 0, metadataLayoutVersion: 1, shared: shared.envelope,
            }),
        } });
        await revokeShare(fixture);
        const team = await db.team.create({ data: { name: crypto.randomUUID(), authenticationPolicy: {
            v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }],
        } } });
        const membership = await db.teamMembership.create({ data: {
            teamId: team.id, accountId: fixture.collaboratorId, role: 'member', sessionAccessStartsAt: null,
        } });
        const grant = await db.sessionGrant.create({ data: {
            principalKind: 'team', sessionId: fixture.sessionId, teamId: team.id, accessLevel: 'view', effectiveAt: new Date(),
        } });
        try {
            await withAuthenticatedTestApp(app => sessionRoutes(app), async app => {
                const headers = { 'x-test-user-id': fixture.collaboratorId,
                    'x-happier-account-stored-content-protocol': '4' };
                const url = `/v2/sessions/${fixture.sessionId}/notification-title`;
                const response = await app.inject({ url, headers });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toEqual(encryptionMode === 'plain' ? { senderName, title }
                    : { senderName, sharedDisplay: shared.envelope, dataEncryptionKey });

                const detail = await app.inject({ url: `/v2/sessions/${fixture.sessionId}?accessProjectionVersion=1`, headers });
                expect(detail.statusCode, detail.body).toBe(403);
                expect(detail.json()).toEqual({ error: 'team_authentication_required', signInTeamId: team.id });

                const terminal = await app.inject({ url, headers: { ...headers, 'x-test-auth-token-kind': 'terminal' } });
                expect(terminal.statusCode, terminal.body).toBe(403);

                const assignmentUrl = `${url}?assigned=true`;
                const staleAssignment = await app.inject({ url: assignmentUrl, headers });
                expect(staleAssignment.statusCode, staleAssignment.body).toBe(404);
                await db.session.update({ where: { id: fixture.sessionId }, data: { responsibleAccountId: fixture.collaboratorId } });
                const currentAssignment = await app.inject({ url: assignmentUrl, headers });
                expect(currentAssignment.statusCode, currentAssignment.body).toBe(200);
                expect(currentAssignment.json()).toEqual(response.json());

                await db.teamMembership.update({ where: { id: membership.id }, data: { status: 'suspended' } });
                const suspended = await app.inject({ url, headers });
                expect(suspended.statusCode, suspended.body).toBe(404);
                expect(suspended.json()).toEqual({ error: 'not_found' });
                await db.teamMembership.delete({ where: { id: membership.id } });
                const removed = await app.inject({ url, headers });
                expect(removed.statusCode, removed.body).toBe(404);
                expect(removed.json()).toEqual(suspended.json());
            });
        } finally {
            await db.sessionGrant.delete({ where: { id: grant.id } });
            await db.teamMembership.deleteMany({ where: { id: membership.id } });
            await db.team.delete({ where: { id: team.id } });
        }
    });

    it('finishes admitted metadata disclosure and refuses the next request after share revocation', async () => {
        const fixture = await createSharedSessionFixture();
        await db.account.update({ where: { id: fixture.ownerId }, data: {
            ...createSignedAccountContentBinding(), encryptionMode: 'plain',
        } });
        await db.session.update({ where: { id: fixture.sessionId }, data: {
            metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
            ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1 } }),
        } });
        await withAuthenticatedTestApp(app => sessionRoutes(app), async app => {
            const barrier = pauseAfterSessionDetailRead(fixture.sessionId);
            const request = { method: 'GET' as const,
                url: `/v2/sessions/${fixture.sessionId}?accessProjectionVersion=1`,
                headers: { 'x-test-user-id': fixture.collaboratorId, 'x-happier-account-stored-content-protocol': '4' } };
            const response = app.inject(request);
            try {
                await expectBarrierEnteredBeforeResponse(barrier, response);
                await revokeShare(fixture);
                barrier.release();
                const result = await response;
                expect((await app.inject(request)).statusCode).toBe(404);
                expect(result.statusCode).toBe(200);
                expect(result.json()).toMatchObject({ session: { id: fixture.sessionId } });
            } finally {
                barrier.stop();
                barrier.release();
                await response;
            }
        });
    });

    it('retains admitted owner metadata and refuses mismatched Account mode on the next request', async () => {
        const fixture = await createSharedSessionFixture();
        await db.account.update({ where: { id: fixture.ownerId }, data: {
            ...createSignedAccountContentBinding(), encryptionMode: 'plain',
        } });
        await db.session.update({ where: { id: fixture.sessionId }, data: {
            metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
            ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1 } }),
        } });
        await withAuthenticatedTestApp(app => sessionRoutes(app), async app => {
            const request = { method: 'GET' as const,
                url: `/v2/sessions/${fixture.sessionId}?accessProjectionVersion=1`,
                headers: { 'x-test-user-id': fixture.ownerId, 'x-happier-account-stored-content-protocol': '4' } };
            expect((await app.inject(request)).statusCode).toBe(200);
            const barrier = pauseSqliteRequest(request =>
                request.model === 'Session' && request.action === 'findMany' && selectsField(request, 'metadata'), 'after');
            const response = app.inject(request);
            try {
                await expectBarrierEnteredBeforeResponse(barrier, response);
                await db.account.update({ where: { id: fixture.ownerId }, data: { encryptionMode: 'e2ee' } });
                barrier.release();
                const result = await response;
                expect((await app.inject(request)).statusCode).toBe(409);
                expect(result.statusCode).toBe(200);
                expect(result.json()).toMatchObject({ session: { id: fixture.sessionId } });
            } finally {
                barrier.release(); await response; barrier.restore();
            }
        });
    });

    it.each([['plain', 'e2ee'], ['e2ee', 'plain']] as const)(
        'uses current %s to %s Account mode on the next display request', async (fromMode, toMode) => {
        const fixture = await createSharedSessionFixture();
        await db.account.update({ where: { id: fixture.ownerId }, data: {
            ...createSignedAccountContentBinding(), encryptionMode: fromMode,
        } });
        const ownerMetadata = { v: 1 as const, workspace: { name: 'Mode-bound private display' } };
        const sharedMetadata = { v: 1 as const, summary: { text: 'Mode-neutral shared display', updatedAt: 0 } };
        const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(7) };
        const randomBytes = (length: number) => new Uint8Array(length).fill(4);
        const encryptedOwner = sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), ownerMetadata, material, randomBytes });
        const plainOwner = { t: 'plain' as const, v: ownerMetadata };
        const semantic = projectSessionDisplayV1({ sharedMetadata, ownerMetadata });
        const shared = sealSessionSharedDisplayEnvelopeV1Sync({
            sessionMode: 'plain', display: semantic.shared });
        const owner = sealSessionOwnerDisplayEnvelopeV1({
            writePolicy: admitAccountWritePolicy({ mode: fromMode, accountScopedWriteV2At: null }),
            accountMode: fromMode, display: semantic.owner!, material, randomBytes });
        if (!shared.ok || !owner.ok) throw new Error('Canonical mode-bound display producer failed');
        const displayProjectionV1 = { v: 1 as const, sourceMetadataVersion: 0, metadataLayoutVersion: 1 as const,
            shared: shared.envelope, owner: owner.envelope };
        await db.session.update({ where: { id: fixture.sessionId }, data: {
            metadataLayoutVersion: 1, metadata: JSON.stringify(sharedMetadata),
            ownerMetadata: JSON.stringify(fromMode === 'plain' ? plainOwner : encryptedOwner),
            displayProjectionV1: JSON.stringify(displayProjectionV1),
        } });
        await withAuthenticatedTestApp(app => sessionRoutes(app), async app => {
            const headers = { 'x-test-user-id': fixture.ownerId, 'x-happier-account-stored-content-protocol': '4' };
            const list = await app.inject({ method: 'GET', url: '/v2/sessions?limit=50', headers });
            expect(list.statusCode, list.body).toBe(200);
            const captured = V2SessionListResponseSchema.parse(list.json()).sessions.find(row => row.id === fixture.sessionId);
            if (!captured) throw new Error('Expected captured compact owner row');
            expect(captured.displayProjectionV1).toEqual(displayProjectionV1);
            const detail = await app.inject({ method: 'GET', url: `/v2/sessions/${fixture.sessionId}?accessProjectionVersion=1`, headers });
            expect(detail.statusCode, detail.body).toBe(200);
            V2SessionRecordSchema.parse(detail.json().session);
            // Persist the valid atomic post-transition state at the database
            // boundary; the next route request must consume the new projection.
            const { owner: _owner, ...sharedOnly } = displayProjectionV1;
            await db.$transaction([
                db.account.update({ where: { id: fixture.ownerId }, data: { encryptionMode: toMode } }),
                db.session.update({ where: { id: fixture.sessionId }, data: {
                    ownerMetadata: JSON.stringify(toMode === 'plain' ? plainOwner : encryptedOwner),
                    displayProjectionV1: JSON.stringify(sharedOnly),
                } }),
            ]);
            const current = await app.inject({ method: 'GET', url: '/v2/sessions?limit=50', headers });
            expect(current.statusCode, current.body).toBe(200);
            const row = V2SessionListResponseSchema.parse(current.json()).sessions.find(row => row.id === fixture.sessionId);
            expect(row?.displayProjectionV1).toEqual(sharedOnly);
            expect(JSON.stringify(row)).not.toContain('Mode-bound private display');
        });
    });

    it("returns only the server-derived coarse actor for an eligible external-shareable page", async () => {
        const fixture = await createSharedSessionFixture();

        await withAuthenticatedTestApp(
            (app) => sessionRoutes(app),
            async (app) => {
                const response = await app.inject({
                    method: "GET",
                    url: `/v1/sessions/${fixture.sessionId}/messages?projection=externalShareableV1&afterSeq=0`,
                    headers: { "x-test-user-id": fixture.collaboratorId },
                });

                expect(response.statusCode).toBe(200);
                const message = response.json().messages[0];
                expect(message).toMatchObject({
                    id: fixture.messageId,
                    externalShareableActor: "collaborator",
                });
                expect(message).not.toHaveProperty("inputAdmissionReceipt");
                expect(JSON.stringify(response.json())).not.toContain(fixture.collaboratorId);
                expect(JSON.stringify(response.json())).not.toContain("sharedEditor");
            },
        );
    });

    it("keeps authenticated Account authorship when a public caller supplies the retired transcript-only hint", async () => {
        const fixture = await createSharedSessionFixture();
        await db.sessionGrant.update({
            where: { principalKind: 'account',
                sessionId_accountId: {
                    sessionId: fixture.sessionId,
                    accountId: fixture.collaboratorId,
                },
            },
            data: { accessLevel: "edit" },
        });

        await withAuthenticatedTestApp(
            (app) => sessionRoutes(app),
            async (app) => {
                const response = await app.inject({
                    method: "POST",
                    url: `/v2/sessions/${fixture.sessionId}/messages`,
                    headers: {
                        "content-type": "application/json",
                        "x-test-user-id": fixture.collaboratorId,
                    },
                    payload: {
                        content: {
                            t: "plain",
                            v: { role: "user", content: { type: "text", text: "voice transcript" } },
                        },
                        localId: "voice-transcript-1",
                        messageRole: "user",
                        transcriptOnly: true,
                    },
                });

                expect(response.statusCode, response.body).toBe(200);
            },
        );

        expect(await db.sessionMessage.findUniqueOrThrow({
            where: {
                sessionId_localId: {
                    sessionId: fixture.sessionId,
                    localId: "voice-transcript-1",
                },
            },
            select: { authorAccountId: true, inputAdmissionReceipt: true },
        })).toEqual({
            authorAccountId: fixture.collaboratorId,
            inputAdmissionReceipt: expect.objectContaining({
                v: 1,
                issuer: "authenticatedAccount",
                actorAccountId: fixture.collaboratorId,
                sessionRelationship: "sharedEditor",
            }),
        });
    });

    it.each(["plain", "e2ee"] as const)("lets a collaborator change only rows they wrote in a %s Session", async (encryptionMode) => {
        const fixture = await createSharedSessionFixture(encryptionMode);
        await db.sessionGrant.update({
            where: { principalKind: 'account', sessionId_accountId: { sessionId: fixture.sessionId, accountId: fixture.collaboratorId } },
            data: { accessLevel: "admin" },
        });
        const words = (role: "user" | "agent", text: string) => encryptionMode === "e2ee"
            ? { t: "encrypted" as const, c: Buffer.from(`${role}:${text}`).toString("base64") }
            : { t: "plain" as const, v: { role, content: { type: "text", text } } };
        // Rows the Session's own process wrote carry no input receipt.
        const runtimeRows = [
            { localId: "agent-answer", messageRole: "agent", content: words("agent", "original answer") },
            { localId: "agent-event", messageRole: "event", content: words("agent", "original event") },
            { localId: "terminal-message", messageRole: "user", content: words("user", "original terminal message") },
        ];
        await db.sessionMessage.createMany({ data: runtimeRows.map((row, index) => ({ ...row, sessionId: fixture.sessionId, seq: index + 2 })) });
        await db.session.update({ where: { id: fixture.sessionId }, data: { seq: 4 } });
        const stored = (localId: string) => db.sessionMessage.findUniqueOrThrow({
            where: { sessionId_localId: { sessionId: fixture.sessionId, localId } },
        });

        await withAuthenticatedTestApp((app) => sessionRoutes(app), async (app) => {
            const post = (accountId: string, payload: Record<string, unknown>) => app.inject({
                method: "POST", url: `/v2/sessions/${fixture.sessionId}/messages`,
                headers: { "content-type": "application/json", "x-test-user-id": accountId }, payload,
            });
            for (const row of runtimeRows) {
                const before = await stored(row.localId);
                const role = row.messageRole === "user" ? "user" : "agent";
                // Other words, and the same words sent back to claim the row.
                for (const content of [words(role, "replaced"), row.content]) {
                    const refused = await post(fixture.collaboratorId, { content, localId: row.localId, messageRole: row.messageRole });
                    expect(refused.statusCode, refused.body).toBe(400);
                    expect(refused.json()).toMatchObject({ code: "session_input_idempotency_conflict" });
                    expect(await stored(row.localId)).toEqual(before);
                }
            }

            const own = { content: words("agent", "invocation"), localId: "own-row", messageRole: "event" };
            expect((await post(fixture.collaboratorId, own)).json()).toMatchObject({ didWrite: true });
            const retry = await post(fixture.collaboratorId, own);
            expect(retry.statusCode, retry.body).toBe(200);
            expect(retry.json()).toMatchObject({ didWrite: false });
            const changed = await post(fixture.collaboratorId, { ...own, content: words("agent", "invocation settled") });
            expect(changed.statusCode, changed.body).toBe(200);
            expect(changed.json()).toMatchObject({ didUpdate: true });

            const continued = await post(fixture.ownerId, { content: words("agent", "longer answer"), localId: "agent-answer", messageRole: "agent" });
            expect(continued.statusCode, continued.body).toBe(200);
            expect(continued.json()).toMatchObject({ didUpdate: true });
        });
    });

    it("does not page messages after a collaborator share is revoked before the deciding transaction", async () => {
        const fixture = await createSharedSessionFixture();
        const reached = deferred();
        const release = deferred();
        const barrier = { reached: reached.promise, release: release.resolve };

        try {
            await withAuthenticatedTestApp(
                (app) => {
                    // Pause the real authentication boundary before the route opens its
                    // read snapshot. The database and access decisions remain real.
                    const authenticate = app.authenticate;
                    app.authenticate = async (request: FastifyRequest, reply: FastifyReply) => {
                        await authenticate(request, reply);
                        reached.resolve();
                        await release.promise;
                    };
                    sessionRoutes(app);
                },
                async (app) => {
                    const responsePromise = app.inject({
                        method: "GET",
                        url: `/v1/sessions/${fixture.sessionId}/messages?projection=externalShareableV1&afterSeq=0`,
                        headers: { "x-test-user-id": fixture.collaboratorId },
                    });
                    await expectBarrierEnteredBeforeResponse(barrier, responsePromise);
                    await revokeShare(fixture);
                    barrier.release();

                    const response = await responsePromise;
                    expect(response.statusCode).toBe(404);
                    expect(response.json()).toEqual({ error: "Session not found" });
                },
            );
        } finally {
            barrier.release();
        }
    });

    it("does not resolve a local message after a collaborator share is revoked before the deciding transaction", async () => {
        const fixture = await createSharedSessionFixture();
        const barrier = pauseBeforeReadSnapshot();

        try {
            await withAuthenticatedTestApp(
                (app) => sessionRoutes(app),
                async (app) => {
                    const responsePromise = app.inject({
                        method: "GET",
                        url: `/v2/sessions/${fixture.sessionId}/messages/by-local-id/${fixture.localId}`,
                        headers: { "x-test-user-id": fixture.collaboratorId },
                    });
                    await expectBarrierEnteredBeforeResponse(barrier, responsePromise);
                    await revokeShare(fixture);
                    barrier.release();

                    const response = await responsePromise;
                    expect(response.statusCode).toBe(404);
                    expect(response.json()).toEqual({ error: "Session not found" });
                },
            );
        } finally {
            barrier.restore();
        }
    });

    it("returns unavailable rather than deleted or available after a share is revoked before action-reference lookup", async () => {
        const fixture = await createSharedSessionFixture();
        const barrier = pauseBeforeReadSnapshot();

        try {
            await withAuthenticatedTestApp(
                (app) => sessionRoutes(app),
                async (app) => {
                    const responsePromise = app.inject({
                        method: "POST",
                        url: `/v1/sessions/${fixture.sessionId}/messages/action-reference/resolve`,
                        headers: {
                            "content-type": "application/json",
                            "x-test-user-id": fixture.collaboratorId,
                        },
                        payload: {
                            v: 1,
                            sessionId: fixture.sessionId,
                            messageId: fixture.messageId,
                            observedRevision: fixture.observedRevision,
                        },
                    });
                    await expectBarrierEnteredBeforeResponse(barrier, responsePromise);
                    await revokeShare(fixture);
                    barrier.release();

                    const response = await responsePromise;
                    expect(response.statusCode).toBe(200);
                    expect(response.json()).toEqual({ status: "unavailable" });
                },
            );
        } finally {
            barrier.restore();
        }
    });

    it("does not project turns after a collaborator share is revoked before the deciding transaction", async () => {
        const fixture = await createSharedSessionFixture();
        const barrier = pauseBeforeReadSnapshot();

        try {
            await withAuthenticatedTestApp(
                (app) => sessionRoutes(app),
                async (app) => {
                    const responsePromise = app.inject({
                        method: "GET",
                        url: `/v1/sessions/${fixture.sessionId}/turns`,
                        headers: { "x-test-user-id": fixture.collaboratorId },
                    });
                    await expectBarrierEnteredBeforeResponse(barrier, responsePromise);
                    await revokeShare(fixture);
                    barrier.release();

                    const response = await responsePromise;
                    expect(response.statusCode).toBe(404);
                    expect(response.json()).toEqual({ error: "Session not found" });
                },
            );
        } finally {
            barrier.restore();
        }
    });

    it.each([
        ["local message", "findFirst", "GET", "local", 'plain'],
        ["action reference", "findFirst", "POST", "reference", 'plain'],
        ["message page", "findMany", "GET", "page", 'plain'],
        ["local message", "findFirst", "GET", "local", 'e2ee'],
        ["action reference", "findFirst", "POST", "reference", 'e2ee'],
        ["message page", "findMany", "GET", "page", 'e2ee'],
    ] as const)("finishes a captured %s after revocation and refuses the next request (%s %s %s %s)", async (_name, method, httpMethod, route, encryptionMode) => {
        const fixture = await createSharedSessionFixture(encryptionMode);
        const barrier = pauseSqliteRequest(request =>
            request.model === 'SessionMessage' && request.action === method, 'after');
        const url = route === "local"
            ? `/v2/sessions/${fixture.sessionId}/messages/by-local-id/${fixture.localId}`
            : route === "reference"
                ? `/v1/sessions/${fixture.sessionId}/messages/action-reference/resolve`
                : `/v1/sessions/${fixture.sessionId}/messages?afterSeq=0`;
        try {
            await withAuthenticatedTestApp(
                app => sessionRoutes(app),
                async app => {
                    const request = {
                        method: httpMethod,
                        url,
                        headers: { "x-test-user-id": fixture.collaboratorId, 'x-happier-account-stored-content-protocol': '4' },
                        ...(route === "reference" ? { payload: {
                            v: 1,
                            sessionId: fixture.sessionId,
                            messageId: fixture.messageId,
                            observedRevision: fixture.observedRevision,
                        } } : {}),
                    };
                    const responsePromise = app.inject(request);
                    await expectBarrierEnteredBeforeResponse(barrier, responsePromise);
                    await revokeShare(fixture);
                    barrier.release();
                    const response = await responsePromise;
                    expect(response.statusCode).toBe(200);
                    expect(response.json()).toMatchObject(route === 'reference' ? { status: 'available' }
                        : route === 'local' ? { message: { id: fixture.messageId } }
                            : { messages: [{ id: fixture.messageId }] });
                    const next = await app.inject(request);
                    expect(next.statusCode).toBe(route === 'reference' ? 200 : 404);
                    expect(next.json()).toEqual(route === 'reference'
                        ? { status: 'unavailable' } : { error: 'Session not found' });
                },
            );
        } finally {
            barrier.restore();
        }
    });

    it.each([
        ["owner", (fixture: Awaited<ReturnType<typeof createSharedSessionFixture>>) => fixture.ownerId],
        ["shared recipient", (fixture: Awaited<ReturnType<typeof createSharedSessionFixture>>) => fixture.collaboratorId],
    ])("keeps the %s turns projection at the server publication ceiling without a client projection query", async (_recipient, resolveUserId) => {
        const fixture = await createSharedSessionFixture();
        const publicationObservedAt = 1_700_000_000_000;
        const privateUpdatedAt = new Date(publicationObservedAt + 60_000);
        await db.sessionTurn.update({
            where: {
                sessionId_turnId: {
                    sessionId: fixture.sessionId,
                    turnId: "turn-1",
                },
            },
            data: {
                transcriptAnchorsJson: JSON.stringify({
                    startUserMessageSeq: 1,
                    userMessageSeqs: [1],
                    startSeqInclusive: 1,
                    endSeqInclusive: 1,
                    finalAssistantMessageSeq: 1,
                }),
            },
        });
        await db.sessionTurn.create({
            data: {
                sessionId: fixture.sessionId,
                turnId: "turn-private-tail",
                status: "completed",
                startedAt: 2n,
                updatedAt: 3n,
                transcriptAnchorsJson: JSON.stringify({
                    startUserMessageSeq: 2,
                    userMessageSeqs: [2],
                    startSeqInclusive: 2,
                    endSeqInclusive: 2,
                    finalAssistantMessageSeq: 2,
                }),
            },
        });
        await db.session.update({
            where: { id: fixture.sessionId },
            data: {
                seq: 2,
                currentStorageState: "snapshot_complete",
                acceptedThroughServerSeq: 2,
                materializationPublicationId: "publication-current-membership",
                materializedThroughSourceAt: BigInt(publicationObservedAt),
                publishedThroughServerSeq: 1,
                latestTurnId: "turn-private-tail",
                updatedAt: privateUpdatedAt,
            },
        });

        await withAuthenticatedTestApp(
            (app) => sessionRoutes(app),
            async (app) => {
                const response = await app.inject({
                    method: "GET",
                    url: `/v1/sessions/${fixture.sessionId}/turns`,
                    headers: { "x-test-user-id": resolveUserId(fixture) },
                });

                expect(response.statusCode).toBe(200);
                expect(response.json()).toEqual({
                    v: 1,
                    sessionId: fixture.sessionId,
                    updatedAt: publicationObservedAt,
                    turns: [expect.objectContaining({ turnId: "turn-1" })],
                });
            },
        );
    });

    it("rejects the retired external-shareable turns projection", async () => {
        const fixture = await createSharedSessionFixture();

        await withAuthenticatedTestApp(
            (app) => sessionRoutes(app),
            async (app) => {
                const response = await app.inject({
                    method: "GET",
                    url: `/v1/sessions/${fixture.sessionId}/turns?projection=externalShareableV1`,
                    headers: { "x-test-user-id": fixture.collaboratorId },
                });

                expect(response.statusCode).toBe(400);
            },
        );
    });
});
