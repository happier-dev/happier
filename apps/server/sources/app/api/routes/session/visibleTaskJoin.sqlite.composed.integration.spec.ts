import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import {
    CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
    SessionCurrentProjectionRecordV1Schema,
    V2SessionByIdResponseSchema,
    sealEncryptedDataKeyEnvelopeV1,
    sealSessionDataKeyBundleV0,
} from '@happier-dev/protocol';
import { PrepareSessionGrantRecipientResponseV1Schema, SessionInitialAccessIneligibleSubjectsV1Schema } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { addSessionInitialAccessShareStatement, materializeSessionInitialAccessCreateFields } from '@happier-dev/protocol/sessions/access/sessionInitialAccessCreateV1';
import { deriveSessionCreationTagV1, PRESENT_USER_SESSION_CREATION_NAMESPACE } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { TaskAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/todos/taskResourceV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { readCurrentAccountPqBindingInTx } from '@/app/encryption/accountContentKeyAdmission';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { resolveSessionAccessCapabilityDecisions } from '@/app/session/access/sessionAccess';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { buildVisibleTaskInitialAccess } from '../../../../../../ui/sources/components/sharing/tasks/visibleTaskJoin';
import { settingsDefaults } from '../../../../../../ui/sources/sync/domains/settings/settings';
import { createUiPrepareSessionSpawnNewInput } from '../../../../../../ui/sources/sync/ops/actions/prepareSessionSpawnNewInput';
import { withAuthenticatedTestApp } from '../../testkit/sqliteFastify';
import { taskRoutes } from '../todos/taskRoutes';
import { sessionRoutes } from './sessionRoutes';

const routes: Parameters<typeof withAuthenticatedTestApp>[0] = app => {
    taskRoutes(app);
    sessionRoutes(app);
};
const plainAccount = () => db.account.create({ data: { encryptionMode: 'plain', publicKey: randomUUID() } });
const accountPrincipal = (accountId: string) => ({ kind: 'account' as const, accountId });
const headers = async (accountId: string, agent = false) => ({
    authorization: `Bearer ${await createAccountTokenForTests(accountId, agent
        ? { kind: 'terminal', authority: 'account_automation' }
        : { kind: 'account', authority: 'present_user' })}`,
    'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION),
});
const plainSession = (tag: string) => ({
    tag,
    metadataLayoutVersion: 1,
    sharedMetadata: { ciphertext: JSON.stringify({ v: 1 }) },
    ownerMetadata: { t: 'plain', v: { v: 1 } },
    encryptionMode: 'plain',
    dataEncryptionKey: null,
});
const workCapabilities = [
    { capability: 'submitAgentInput' },
    { capability: 'approveRuntimePermissions' },
    { capability: 'stopSession' },
] as const;

describe('Visible Task join at the Home authorities (SQLite)', () => {
    let harness: LightSqliteHarness;
    let homeId: string;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-visible-task-join-',
            initAuth: true,
            env: {
                HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            },
        });
        homeId = await getOrCreateServerIdentityId();
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it.each(['plain', 'e2ee'] as const)('starts Sam’s %s Session with the opposite-mode Nora on the actual Task roster', async samMode => {
        const encrypted = await createRotatedE2eeAccount();
        const plain = await plainAccount();
        const [sam, nora] = samMode === 'e2ee' ? [encrypted.accountId, plain.id] : [plain.id, encrypted.accountId];
        const accountScopedWriteV2At = samMode === 'e2ee' ? new Date() : null;
        if (accountScopedWriteV2At) {
            await db.account.update({ where: { id: sam }, data: { accountScopedWriteV2At } });
        }
        const stranger = (await plainAccount()).id;
        const later = (await plainAccount()).id;
        await makeShareEligibleForTest(nora, [sam, later]);
        await makeShareEligibleForTest(sam, nora);

        const taskId = randomUUID();
        const taskUrl = `/v1/tasks/${nora}/${taskId}`;
        const plainTask = { t: 'plain', v: { id: taskId, title: 'Nora’s Task', done: false, linkedSessions: [] } };
        const personalTask = { t: 'encrypted', c: 'personal-account-ciphertext' };
        const noraEncrypted = samMode === 'plain';
        await db.userKVStore.create({ data: { accountId: nora, key: `todo.${taskId}`, version: 2,
            value: new TextEncoder().encode(JSON.stringify(noraEncrypted ? personalTask : plainTask)) } });
        const noraHeaders = await headers(nora);
        const samHeaders = await headers(sam);
        const samAgentHeaders = await headers(sam, true);
        const strangerHeaders = await headers(stranger);
        const laterHeaders = await headers(later);

        await withAuthenticatedTestApp(routes, async app => {
            const promotion = noraEncrypted ? {
                expectedVersion: 2,
                content: { t: 'encrypted', k: 'task', c: 'resource-data-key-ciphertext' },
                ownerKeyEnvelope: await inReadSnapshot(async tx => {
                    const proof = await readCurrentAccountPqBindingInTx(tx, nora);
                    if (!proof) throw new Error('Expected Nora’s enrolled Task recipient');
                    return sealAccountRecipientDataKey({
                        recipient: { kind: 'other', recipient: projectVerifiedOtherResourceRecipientV1(proof.binding) },
                        purpose: 'task', dataKey: tweetnacl.randomBytes(32), randomBytes: tweetnacl.randomBytes,
                    });
                }),
                recipientKeyEnvelopes: [],
            } : undefined;
            const grantTask = (accountId: string, taskPromotion?: typeof promotion) => app.inject({
                method: 'PUT', url: `${taskUrl}/grants`, headers: noraHeaders,
                payload: { principal: accountPrincipal(accountId), accessLevel: 'view', ...(taskPromotion ? { promotion: taskPromotion } : {}) },
            });
            const share = await grantTask(sam, promotion);
            expect(share.statusCode, share.body).toBe(200);

            const task = await app.inject({ method: 'GET', url: taskUrl, headers: samAgentHeaders });
            if (noraEncrypted) {
                expect(task.json()).toEqual({ error: 'task_content_unavailable' });
                const tasks = await app.inject({ method: 'GET', url: '/v1/tasks', headers: samAgentHeaders });
                expect(tasks.statusCode, tasks.body).toBe(200);
                expect(tasks.json()).toMatchObject({ unavailableTasks: [
                    { ownerAccountId: nora, taskId, error: 'task_content_unavailable', reason: 'plain_account' },
                ] });
            } else {
                expect(task.statusCode, task.body).toBe(200);
                expect(task.json()).toMatchObject({ ownerAccountId: nora, access: 'view', content: plainTask });
            }

            const census = await app.inject({ method: 'GET', url: `${taskUrl}/grants`, headers: samHeaders });
            expect(census.statusCode, census.body).toBe(200);
            const { grants } = TaskAccessGrantsListResponseV1Schema.parse(census.json());
            const initialAccess = buildVisibleTaskInitialAccess(nora, grants.map(({ principal }) => principal), sam);

            const sessionDataKey = samMode === 'e2ee' ? tweetnacl.randomBytes(32) : null;
            const recipientReadiness: Array<ReturnType<typeof PrepareSessionGrantRecipientResponseV1Schema.parse>> = [];
            const fields = await materializeSessionInitialAccessCreateFields({
                fields: { initialAccess }, sessionEncryptionMode: samMode, sessionDataKey,
                homeId, randomBytes: tweetnacl.randomBytes,
                async readRecipient(recipientAccountId) {
                    const prepared = await app.inject({
                        method: 'POST', url: '/v2/sessions/access-grants/prepare-initial-recipient', headers: samHeaders,
                        payload: { recipientAccountId },
                    });
                    expect(prepared.statusCode, prepared.body).toBe(200);
                    const readiness = PrepareSessionGrantRecipientResponseV1Schema.parse(prepared.json());
                    recipientReadiness.push(readiness);
                    return readiness;
                },
            });
            expect(recipientReadiness).toEqual(samMode === 'e2ee'
                ? [{ kind: 'unavailable', recipientAccountId: nora, reason: 'plain_account' }]
                : []);
            const plainBirth = plainSession(randomUUID());
            const birth = sessionDataKey === null ? plainBirth : {
                ...plainBirth,
                encryptionMode: samMode,
                dataEncryptionKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({
                    purpose: 'session', suite: 'self', dataKey: sessionDataKey,
                    contentRoot: encrypted.rotatedRoot, randomBytes: tweetnacl.randomBytes,
                })).toString('base64'),
                sharedMetadata: { ciphertext: Buffer.from(await sealSessionDataKeyBundleV0(
                    addSessionInitialAccessShareStatement({ v: 1 }, { initialAccess }, samMode), sessionDataKey,
                )).toString('base64') },
                ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
                    ownerMetadata: { v: 1 }, material: { type: 'contentRoot', contentRoot: encrypted.rotatedRoot },
                    randomBytes: tweetnacl.randomBytes,
                    writePolicy: admitAccountWritePolicy({
                        mode: 'e2ee', accountScopedWriteV2At: accountScopedWriteV2At?.getTime() ?? null,
                    }),
                }),
            };
            const created = await app.inject({
                method: 'POST', url: '/v1/sessions', headers: samHeaders, payload: { ...birth, ...fields },
            });
            expect(created.statusCode, created.body).toBe(200);
            const sessionId: string = created.json().session.id;
            const detail = (reader: typeof samHeaders) => app.inject({
                method: 'GET', url: `/v2/sessions/${sessionId}?accessProjectionVersion=1`, headers: reader,
            });
            const shared = await detail(noraHeaders);
            expect(shared.statusCode, shared.body).toBe(200);
            const record = SessionCurrentProjectionRecordV1Schema.parse(V2SessionByIdResponseSchema.parse(shared.json()).session);
            expect(record).toMatchObject({ id: sessionId, encryptionMode: samMode, dataEncryptionKey: null,
                effectiveAccess: { level: 'view', capabilities: { readTranscript: true } } });

            const messagesUrl = `/v2/sessions/${sessionId}/messages`;
            const message = { role: 'user', content: { type: 'text', text: 'Work in progress' } };
            const content = sessionDataKey === null ? { t: 'plain', v: message } : {
                t: 'encrypted', c: Buffer.from(await sealSessionDataKeyBundleV0(message, sessionDataKey)).toString('base64'),
            };
            const localId = randomUUID();
            const write = (writer: typeof samHeaders, id: string) => app.inject({
                method: 'POST', url: messagesUrl, headers: writer,
                payload: { localId: id, messageRole: 'user', content },
            });
            const written = await write(samHeaders, localId);
            expect(written.statusCode, written.body).toBe(200);
            const readMessage = (reader: typeof samHeaders) => app.inject({
                method: 'GET', url: `${messagesUrl}/by-local-id/${localId}`, headers: reader,
            });
            const messageRead = await readMessage(noraHeaders);
            expect(messageRead.statusCode, messageRead.body).toBe(200);
            expect(messageRead.json()).toMatchObject({ message: { localId, content } });
            const refusedWrite = await write(noraHeaders, randomUUID());
            expect(refusedWrite.statusCode, refusedWrite.body).toBe(403);
            expect(refusedWrite.json()).toEqual({ error: 'forbidden', code: 'session_access_forbidden' });
            const checkWork = (accountId: string) => inReadSnapshot(tx => resolveSessionAccessCapabilityDecisions(tx, {
                accountId, sessionId, authentication: { env: process.env, authority: 'present_user', authenticationEvidence: undefined },
            }, workCapabilities));
            expect((await checkWork(nora)).map(({ status }) => status)).toEqual(['forbidden', 'forbidden', 'unavailable']);
            expect((await checkWork(sam)).map(({ status }) => status)).toEqual(['allowed', 'allowed', 'allowed']);
            expect((await readMessage(strangerHeaders)).statusCode).toBe(404);

            const lateShare = await grantTask(later);
            expect(lateShare.statusCode, lateShare.body).toBe(200);
            const lateGrants = await app.inject({ method: 'GET', url: `${taskUrl}/grants`, headers: laterHeaders });
            expect(lateGrants.statusCode, lateGrants.body).toBe(200);
            expect((await readMessage(laterHeaders)).statusCode).toBe(404);

            const revoked = await app.inject({
                method: 'POST', url: '/v2/sessions/access-grants/remove', headers: samHeaders,
                payload: { sessionId, subject: accountPrincipal(nora) },
            });
            expect(revoked.statusCode, revoked.body).toBe(200);
            expect((await detail(noraHeaders)).statusCode).toBe(404);
            expect((await readMessage(noraHeaders)).statusCode).toBe(404);
            expect((await detail(samHeaders)).statusCode).toBe(200);
        }, { authentication: 'real' });
    });

    it.each(['group', 'team'] as const)('keeps the Task’s %s on View without making its required Team the primary Team', async kind => {
        const sam = await plainAccount();
        const viewer = await plainAccount();
        const otherMember = await plainAccount();
        const team = await db.team.create({ data: { name: 'Required Team', sessionCreationPolicy: 'team_required' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: sam.id, role: 'owner' } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: viewer.id, role: 'member' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: otherMember.id, role: 'member' } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Reviewers') } });
        await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id } });
        const principal = kind === 'group' ? { kind, teamId: team.id, groupId: group.id } : { kind, teamId: team.id };

        const taskId = randomUUID();
        const taskUrl = `/v1/tasks/${sam.id}/${taskId}`;
        await db.userKVStore.create({ data: {
            accountId: sam.id, key: `todo.${taskId}`, version: 1,
            value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { id: taskId, title: 'Review', done: false, linkedSessions: [] } })),
        } });
        const samHeaders = await headers(sam.id);
        const viewerHeaders = await headers(viewer.id);
        const otherHeaders = await headers(otherMember.id);
        const prepare = createUiPrepareSessionSpawnNewInput({
            readSettings: async () => settingsDefaults,
            createLoader: () => ({ readSource: async () => { throw new Error('No Project Source was requested'); } }),
        });

        await withAuthenticatedTestApp(routes, async app => {
            const shared = await app.inject({
                method: 'PUT', url: `${taskUrl}/grants`, headers: samHeaders, payload: { principal, accessLevel: 'view' },
            });
            expect(shared.statusCode, shared.body).toBe(200);
            const census = await app.inject({ method: 'GET', url: `${taskUrl}/grants`, headers: samHeaders });
            expect(census.statusCode, census.body).toBe(200);
            const roster = TaskAccessGrantsListResponseV1Schema.parse(census.json());
            const initialAccess = buildVisibleTaskInitialAccess(sam.id, roster.grants.map(({ principal }) => principal), sam.id);
            const spawn = {
                executionTarget: { serverId: homeId, machineId: 'sam-computer' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                directory: { kind: 'path', path: '/repo' },
                initialAccess,
            } as const;
            const birth = async (input: typeof spawn & { primaryTeamId?: null }) => {
                const prepared = await prepare(input, { surface: 'ui' });
                const fields = await materializeSessionInitialAccessCreateFields({
                    fields: { initialAccess: prepared.input.initialAccess, primaryTeamId: prepared.input.primaryTeamId },
                    sessionEncryptionMode: 'plain', sessionDataKey: null,
                    homeId, randomBytes: tweetnacl.randomBytes,
                    readRecipient: async () => { throw new Error('A Plain Session requires no recipient key'); },
                });
                const tag = randomUUID();
                const response = await app.inject({
                    method: 'POST', url: '/v1/sessions', headers: samHeaders, payload: { ...plainSession(tag), ...fields },
                });
                expect(response.statusCode, response.body).toBe(200);
                return await db.session.findUniqueOrThrow({
                    where: { accountId_tag: { accountId: sam.id, tag } },
                    select: { id: true, primaryTeamId: true, grants: { select: {
                        principalKind: true, teamId: true, teamGroupId: true, accessLevel: true, canApprovePermissions: true, requiredByTeamPolicy: true,
                    } } },
                });
            };

            const inferred = await birth(spawn);
            expect(inferred.primaryTeamId).toBe(team.id);
            expect(inferred.grants).toContainEqual({
                principalKind: 'team', teamId: team.id, teamGroupId: null,
                accessLevel: 'edit', canApprovePermissions: false, requiredByTeamPolicy: true,
            });

            const visible = await birth({ ...spawn, primaryTeamId: null });
            expect(visible.primaryTeamId).toBeNull();
            expect(visible.grants).toEqual([{
                principalKind: kind, teamId: kind === 'team' ? team.id : null, teamGroupId: kind === 'group' ? group.id : null,
                accessLevel: 'view', canApprovePermissions: false, requiredByTeamPolicy: false,
            }]);
            const detail = (reader: typeof samHeaders) => app.inject({
                method: 'GET', url: `/v2/sessions/${visible.id}?accessProjectionVersion=1`, headers: reader,
            });
            const read = await detail(viewerHeaders);
            expect(read.statusCode, read.body).toBe(200);
            expect(SessionCurrentProjectionRecordV1Schema.parse(V2SessionByIdResponseSchema.parse(read.json()).session)).toMatchObject({
                id: visible.id, effectiveAccess: { level: 'view', sources: [principal], capabilities: { readTranscript: true } },
            });
            const other = await detail(otherHeaders);
            expect(other.statusCode, other.body).toBe(kind === 'group' ? 404 : 200);
            if (kind === 'team') {
                expect(SessionCurrentProjectionRecordV1Schema.parse(V2SessionByIdResponseSchema.parse(other.json()).session)).toMatchObject({
                    effectiveAccess: { level: 'view', sources: [principal] },
                });
            }
            const work = await inReadSnapshot(tx => resolveSessionAccessCapabilityDecisions(tx, {
                accountId: viewer.id, sessionId: visible.id,
                authentication: { env: process.env, authority: 'present_user', authenticationEvidence: undefined },
            }, workCapabilities));
            expect(work.map(({ status }) => status)).toEqual(['forbidden', 'forbidden', 'unavailable']);
            const messagesUrl = `/v2/sessions/${visible.id}/messages`;
            const content = { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Work in progress' } } };
            const localId = randomUUID();
            const write = (writer: typeof samHeaders, id: string) => app.inject({
                method: 'POST', url: messagesUrl, headers: writer, payload: { localId: id, messageRole: 'user', content },
            });
            const written = await write(samHeaders, localId);
            expect(written.statusCode, written.body).toBe(200);
            const readMessage = (reader: typeof samHeaders) => app.inject({
                method: 'GET', url: `${messagesUrl}/by-local-id/${localId}`, headers: reader,
            });
            const transcript = await readMessage(viewerHeaders);
            expect(transcript.statusCode, transcript.body).toBe(200);
            expect(transcript.json()).toMatchObject({ message: { localId, content } });
            expect((await readMessage(otherHeaders)).statusCode).toBe(kind === 'group' ? 404 : 200);
            const deniedWrite = await write(viewerHeaders, randomUUID());
            expect(deniedWrite.statusCode, deniedWrite.body).toBe(403);
            expect(deniedWrite.json()).toEqual({ error: 'forbidden', code: 'session_access_forbidden' });
        }, { authentication: 'real' });
    });

    it('names every ineligible Task person and creates one Session after a new press with the remaining audience', async () => {
        const sam = await plainAccount();
        const nora = await plainAccount();
        const otherMember = await plainAccount();
        const firstDisconnected = await plainAccount();
        const secondDisconnected = await plainAccount();
        const disconnected = [firstDisconnected, secondDisconnected];
        await makeShareEligibleForTest(nora.id, [sam.id, ...disconnected.map(({ id }) => id)]);
        await makeShareEligibleForTest(sam.id, nora.id);
        const team = await db.team.create({ data: { name: 'Required Team on Nora’s Task', sessionCreationPolicy: 'team_required' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: nora.id, role: 'owner' } });
        await db.teamMembership.createMany({ data: [sam.id, otherMember.id].map(accountId => ({ teamId: team.id, accountId, role: 'member' })) });
        const teamPrincipal = { kind: 'team', teamId: team.id } as const;
        const taskId = randomUUID();
        const taskUrl = `/v1/tasks/${nora.id}/${taskId}`;
        await db.userKVStore.create({ data: {
            accountId: nora.id, key: `todo.${taskId}`, version: 1,
            value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { id: taskId, title: 'Review', done: false, linkedSessions: [] } })),
        } });
        const samHeaders = await headers(sam.id);
        const noraHeaders = await headers(nora.id);
        const tagFor = (creationKey: string) => deriveSessionCreationTagV1({ callerCreationNamespace: PRESENT_USER_SESSION_CREATION_NAMESPACE, creationKey });
        const refusedTag = tagFor(randomUUID());
        const acceptedTag = tagFor(randomUUID());

        await withAuthenticatedTestApp(routes, async app => {
            const grants = [
                { principal: accountPrincipal(sam.id), accessLevel: 'edit' },
                { principal: teamPrincipal, accessLevel: 'view' },
                ...disconnected.map(({ id }) => ({ principal: accountPrincipal(id), accessLevel: 'view' })),
            ];
            for (const payload of grants) {
                const grant = await app.inject({ method: 'PUT', url: `${taskUrl}/grants`, headers: noraHeaders, payload });
                expect(grant.statusCode, grant.body).toBe(200);
            }
            const census = await app.inject({ method: 'GET', url: `${taskUrl}/grants`, headers: samHeaders });
            expect(census.statusCode, census.body).toBe(200);
            const roster = TaskAccessGrantsListResponseV1Schema.parse(census.json());
            const initialAccess = buildVisibleTaskInitialAccess(nora.id, roster.grants.map(({ principal }) => principal), sam.id);
            const birth = (tag: string, access: typeof initialAccess) => app.inject({
                method: 'POST', url: '/v1/sessions', headers: samHeaders,
                payload: { ...plainSession(tag), primaryTeamId: null, initialAccess: access },
            });
            const refused = await birth(refusedTag, initialAccess);
            expect(refused.statusCode, refused.body).toBe(400);
            expect(refused.json()).toEqual({
                error: 'session_access_subject_ineligible',
                ineligibleSubjects: initialAccess.grants.flatMap(({ subject }) =>
                    subject.kind === 'account' && disconnected.some(({ id }) => id === subject.accountId) ? [subject] : []),
            });
            expect(await db.session.count({ where: { accountId: sam.id } })).toBe(0);

            const rejected = new Set(SessionInitialAccessIneligibleSubjectsV1Schema.parse(refused.json().ineligibleSubjects).flatMap(subject =>
                subject.kind === 'account' ? [subject.accountId] : []));
            expect(rejected.size).toBe(disconnected.length);
            const confirmedAudience = { grants: initialAccess.grants.filter(({ subject }) => subject.kind !== 'account' || !rejected.has(subject.accountId)) };
            const created = await birth(acceptedTag, confirmedAudience);
            expect(created.statusCode, created.body).toBe(200);
            const sessionId: string = created.json().session.id;
            const replay = await birth(acceptedTag, confirmedAudience);
            expect(replay.statusCode, replay.body).toBe(200);
            expect(replay.json()).toMatchObject({ session: { id: sessionId } });
            expect(await db.session.findMany({ where: { accountId: sam.id }, select: { id: true, tag: true, primaryTeamId: true } })).toEqual([
                { id: sessionId, tag: acceptedTag, primaryTeamId: null },
            ]);

            const detail = async (accountId: string) => app.inject({
                method: 'GET', url: `/v2/sessions/${sessionId}?accessProjectionVersion=1`, headers: await headers(accountId),
            });
            for (const accountId of [nora.id, otherMember.id]) {
                const read = await detail(accountId);
                expect(read.statusCode, read.body).toBe(200);
                expect(SessionCurrentProjectionRecordV1Schema.parse(V2SessionByIdResponseSchema.parse(read.json()).session)).toMatchObject({
                    effectiveAccess: { level: 'view', capabilities: { readTranscript: true } },
                });
            }
            for (const { id } of disconnected) expect((await detail(id)).statusCode).toBe(404);
        }, { authentication: 'real' });
    });

    it('preserves the primary Team’s outside-sharing refusal and creates no Session', async () => {
        const sam = await plainAccount();
        const nora = await plainAccount();
        await makeShareEligibleForTest(sam.id, nora.id);
        const team = await db.team.create({ data: { name: 'No outside sharing', externalSharingPolicy: 'disabled' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: sam.id, role: 'owner' } });
        const tag = randomUUID();
        await withAuthenticatedTestApp(routes, async app => {
            const created = await app.inject({
                method: 'POST', url: '/v1/sessions', headers: await headers(sam.id),
                payload: { ...plainSession(tag), primaryTeamId: team.id,
                    initialAccess: buildVisibleTaskInitialAccess(nora.id, [accountPrincipal(sam.id)], sam.id) },
            });
            expect(created.statusCode, created.body).toBe(403);
            expect(created.json()).toEqual({ error: 'session_access_external_sharing_disabled' });
        }, { authentication: 'real' });
        expect(await db.session.findUnique({ where: { accountId_tag: { accountId: sam.id, tag } } })).toBeNull();
    });
});
