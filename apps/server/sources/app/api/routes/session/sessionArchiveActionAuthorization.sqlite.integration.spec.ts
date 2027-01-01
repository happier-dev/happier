import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import {
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
  ExternalActionExecutionAuthorizationV1Schema,
  bindExternalActionExecutionAuthorizationHttpPathV1,
  computeExternalActionRequestEnvelopeDigestV1,
  encodeExternalActionResolvedTargetV1,
} from '@happier-dev/protocol/actions';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { SessionActionRpcOriginV1Schema } from '@happier-dev/protocol/socketRpc';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealSessionDataKeyBundleV0 } from '@happier-dev/protocol';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { executeAdmittedHomeDomainAction } from '@/app/api/routes/actions/executeAdmittedHomeDomainAction';
import type { SessionSectionActionIdV1 } from '@happier-dev/protocol/actions/sessionFolders';
import { registerSessionArchiveRoutes } from './registerSessionArchiveRoutes';
import { registerSessionResponsibilityRoutes } from './registerSessionResponsibilityRoutes';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { registerSessionPatchRoute } from './registerSessionPatchRoute';
import { auth } from '@/app/auth/auth';
import { verifyExternalActionDomainExecutionRequest } from '@/app/auth/externalActionExecutionAuthorization';
import { SessionMetadataTuplePatchV1Schema, createSessionOwnerMetadataV1,
    projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { writeSessionExplicitStopV1ToMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    buildAccountStoredContentCompatibilityHttpHeadersV1 } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { setSessionManager } from '@/app/session/follow/sessionManagerService';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { parseStoredPrimaryTurnStatus } from '@/app/session/readCursor/manualUnreadBoundary';
import { listPendingRequests } from '@happier-dev/session-core/pending';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import { applySessionTurnMutation } from '@/app/session/sessionWriteService';
import { eventRouter } from '@/app/events/eventRouter';
import * as lifecycleAdmission from '@/app/automations/automationSessionLifecycleAdmission';
import * as remoteActivityAlerts from '@/app/activity/remoteAlerts/submitSessionActivityRemoteAlerts';
import * as personalEvents from '@/app/session/personal/publishPersonalEvent';
import * as archiveAccessPolicy from '@/app/session/access/sessionAccess';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { initializeSessionSystemRecordsProtocolV1Activation, resetSessionSystemRecordsProtocolV1ActivationForTests } from '@/app/session/systemRecords/sessionSystemRecordProtocolContract';

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-session-archive-action-',
        initAuth: true, initEncrypt: true, initFiles: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0',
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    await expect(initializeSessionSystemRecordsProtocolV1Activation(db)).resolves.toBe(true);
}, 300_000);
afterEach(async () => {
    await db.sessionFollowEdge.deleteMany();
    await db.accessKey.deleteMany();
    await db.machine.deleteMany();
    await db.session.deleteMany();
    await db.account.deleteMany();
});

it.each([
    { machineOnline: false, sessionActive: true },
    { machineOnline: false, sessionActive: false },
    { machineOnline: true, sessionActive: true },
])('reports physical Stop pending for an offline Machine with Session active=$sessionActive, Machine online=$machineOnline', async ({
    machineOnline, sessionActive,
}) => {
    const { account, machine } = await createFixture();
    await db.machine.update({ where: { id: machine.id }, data: { active: machineOnline } });
    const session = await db.session.create({ data: { accountId: account.id,
        tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}', active: sessionActive } });
    await db.session.update({ where: { id: session.id }, data: { runtimeMachineTarget: {
        homeId: 'archive-test-home', accountId: account.id, sessionId: session.id,
        machineId: machine.id, installationId: machine.installationId,
    } } });
    const { app } = await createApp(async () => machine.id, routes => {
        routes.post<{ Body: { actionId: SessionSectionActionIdV1; input: unknown } }>(
            '/__test/admitted-folder-action', { preHandler: [routes.authenticate] },
            async request => executeAdmittedHomeDomainAction(routes, request, request.body.actionId, request.body.input, {
                encryptionMode: 'plain', signal: new AbortController().signal,
            }),
        );
    });
    try {
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${token}` };
        const folderAction = async (actionId: SessionSectionActionIdV1, input: unknown) =>
            (await app.inject({ method: 'POST', url: '/__test/admitted-folder-action', headers, payload: { actionId, input } })).json();
        const section = await folderAction('session.folders.create', { name: 'Archive candidates' });
        expect(section).toMatchObject({ ok: true, result: { folder: { folderId: expect.any(String) } } });
        const folderId = section.result.folder.folderId;
        expect(await folderAction('session.folder.set', { folderId, sessionIds: [session.id] })).toMatchObject({
            ok: true, result: { results: [{ ok: true, sessionId: session.id }] },
        });
        const response = await app.inject({ method: 'POST', url: `/v2/sessions/${session.id}/archive`, payload: {}, headers });
        if (machineOnline) {
            expect(response.statusCode, response.body).toBe(409);
            expect(response.json()).toEqual({ error: 'session-active' });
            expect(await folderAction('session.folders.archive', { folderId })).toMatchObject({
                ok: true, result: { archivedSessionIds: [], failures: [{ sessionId: session.id, code: 'session_active' }] },
            });
            return;
        }
        expect(response.statusCode, response.body).toBe(200);
        const persisted = await db.session.findUniqueOrThrow({ where: { id: session.id } });
        expect(persisted.active).toBe(sessionActive);
        expect(persisted.archivedAt).toBeInstanceOf(Date);
        expect(response.json()).toEqual({
            success: true,
            archivedAt: persisted.archivedAt?.getTime(),
            stopOutcome: { status: 'physical_stop_unconfirmed', reason: 'target_daemon_unavailable' },
        });
        if (sessionActive) {
            const changes = await db.accountChange.findMany({ where: { accountId: account.id } });
            await db.machine.update({ where: { id: machine.id }, data: { active: true } });
            const repeated = await app.inject({ method: 'POST', url: `/v2/sessions/${session.id}/archive`,
                payload: {}, headers: { authorization: `Bearer ${token}` } });
            expect(repeated.statusCode, repeated.body).toBe(200);
            expect(repeated.json()).toEqual({ success: true, archivedAt: persisted.archivedAt?.getTime() });
            expect(await folderAction('session.folders.archive', { folderId })).toEqual({
                ok: true, result: { archivedSessionIds: [session.id], failures: [], unknownSessionIds: [] },
            });
            expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toEqual(persisted);
            expect(await db.accountChange.findMany({ where: { accountId: account.id } })).toEqual(changes);
        }
    } finally {
        await app.close();
    }
});

it('publishes only real archive edges and preserves receipts and Account cursors on repeated requests', async () => {
    const fixture = await createFixture();
    const session = await db.session.create({ data: { accountId: fixture.account.id,
        tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}', active: false } });
    const { app } = await createApp(async () => fixture.machine.id);
    const publications = vi.spyOn(eventRouter, 'emitUpdate');
    const admissions = vi.spyOn(archiveAccessPolicy, 'resolveSessionAccessForOperation');
    const phaseRechecks = vi.spyOn(archiveAccessPolicy, 'assertSessionCapabilityInTx');
    try {
        const token = await auth.createToken(fixture.account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        for (const operation of ['archive', 'unarchive'] as const) {
            const invoke = () => app.inject({ method: 'POST', url: `/v2/sessions/${session.id}/${operation}`,
                payload: {}, headers: { authorization: `Bearer ${token}` } });
            publications.mockClear();
            admissions.mockClear();
            phaseRechecks.mockClear();
            const changed = await invoke();
            expect(changed.statusCode, changed.body).toBe(200);
            expect(admissions.mock.calls).toHaveLength(1);
            expect(phaseRechecks.mock.calls).toHaveLength(0);
            // The route commits and returns its receipt before its asynchronous
            // realtime publication. Observe that owned event before measuring
            // the next request, rather than counting an earlier cursor wake.
            await vi.waitFor(() => expect(publications.mock.calls.some(([update]) =>
                update.payload.body.t === 'update-session'
                && update.payload.body.id === session.id
                && update.payload.body.archivedAt === changed.json().archivedAt,
            )).toBe(true));
            const row = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            expect(row.archivedAt === null).toBe(operation === 'unarchive');
            const account = await db.account.findUniqueOrThrow({ where: { id: fixture.account.id }, select: { seq: true } });
            const changes = await db.accountChange.findMany({ where: { accountId: fixture.account.id } });
            publications.mockClear();
            admissions.mockClear();
            phaseRechecks.mockClear();
            const unchanged = await invoke();
            expect(unchanged.statusCode, unchanged.body).toBe(200);
            expect(admissions.mock.calls).toHaveLength(1);
            expect(phaseRechecks.mock.calls).toHaveLength(0);
            expect(unchanged.json()).toEqual(changed.json());
            expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toEqual(row);
            expect(await db.account.findUniqueOrThrow({ where: { id: fixture.account.id }, select: { seq: true } })).toEqual(account);
            expect(await db.accountChange.findMany({ where: { accountId: fixture.account.id } })).toEqual(changes);
            expect(publications.mock.calls.filter(([update]) =>
                update.payload.body.t === 'update-session' && update.payload.body.id === session.id,
            )).toHaveLength(0);
        }
    } finally {
        publications.mockRestore();
        admissions.mockRestore();
        phaseRechecks.mockRestore();
        await app.close();
    }
});

it.each([
    ['session.open', 'manager'], ['session.stop', 'manager'],
    ['session.open', 'person'], ['session.stop', 'person'],
] as const)('enforces owner tuple access under the original signed %s root (%s)', async (actionId, actor) => {
    const fixture = await createFixture();
    const caller = await db.session.create({ data: { accountId: fixture.account.id,
        tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
    const child = await db.session.create({ data: { accountId: fixture.account.id,
        tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}', active: false } });
    await db.accessKey.create({ data: { accountId: fixture.account.id, machineId: fixture.machine.id,
        sessionId: caller.id, data: 'installed-resume-source' } });
    const authentication = createPresentUserSessionAccessAuthentication({ env: { NODE_ENV: 'test' } });
    expect(await setSessionManager({ accountId: fixture.account.id, sessionId: child.id,
        managerSessionId: caller.id, expectedManagerSessionId: null, authentication })).toMatchObject({ ok: true });
    let publisher: string | null = fixture.machine.id;
    let publisherReads = 0;
    const { app } = await createApp(async () => publisher);
    try {
        const token = await auth.createToken(fixture.account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const homeId = await getOrCreateServerIdentityId();
        const origin = SessionActionRpcOriginV1Schema.parse({ v: 1,
            caller: { kind: 'session', sessionId: caller.id, starterDepth: 0, turnDepth: 0 },
            sourceTurnId: 'resume-turn', requestId: crypto.randomUUID(), callerPermissionMode: 'default' });
        const source = { machineId: fixture.machine.id, installationId: fixture.machine.installationId! };
        const envelope = { v: 1 as const, requestId: origin.requestId,
            target: { kind: 'machine' as const, machineId: fixture.machine.id },
            input: { sessionId: child.id, ...(actionId === 'session.open' ? { intent: 'resume' } : {}) } };
        const installationProof = signMachineInstallationProof({ privateKey: fixture.keyPair.secretKey,
            payload: { version: 1, accountId: fixture.account.id, ...source,
                externalActionOrigin: { homeId, actionId, requestId: origin.requestId,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), origin } } });
        const minted = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
            headers: { authorization: `Bearer ${token}` }, payload: { v: 1, machineId: fixture.machine.id,
                envelope, ...(actor === 'manager' ? { sessionActionOrigin: origin, sessionActionSource: source, installationProof } : {}) } });
        expect(minted.statusCode, minted.body).toBe(200);
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
        const metadata = writeSessionExplicitStopV1ToMetadata({}, { v: 1, cause: 'explicit_stop',
            requestId: origin.requestId, requestedAtMs: 1, ...(actor === 'manager' ? { managerSessionId: caller.id } : {}) });
        const held = createSessionOwnerMetadataV1({ metadata });
        if (!held.ok) throw new Error('Canonical Stop producer must project to owner metadata');
        const previousOwner = { t: 'plain' as const, v: actionId === 'session.open' ? held.ownerMetadata : { v: 1 as const } };
        const nextOwner = { t: 'plain' as const, v: actionId === 'session.stop' ? held.ownerMetadata : { v: 1 as const } };
        const patch = SessionMetadataTuplePatchV1Schema.parse({ mode: 'owner', metadataLayoutVersion: 1,
            expectedOwnerMetadata: previousOwner,
            sharedMetadata: { ciphertext: JSON.stringify(projectSessionSharedMetadataV1({ metadata })), expectedVersion: 0 },
            ownerMetadata: nextOwner, agentState: { ciphertext: null, expectedVersion: 0 } });
        if (patch.mode !== 'owner') throw new Error('Expected the native owner metadata tuple');
        const verify = (method: string, body: unknown, sessionId = child.id) => {
            const path = `/v2/sessions/${sessionId}`;
            return verifyExternalActionDomainExecutionRequest({ authorizationToken: authorization.token,
                encodedTarget: encodeExternalActionResolvedTargetV1(authorization.binding.target), effectActionId: actionId,
                method, path, body, sessionRouteTarget: { kind: 'session', sessionId },
                resolveCurrentSessionMachine: async () => { publisherReads += 1; return publisher; },
                machineSignature: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                    effectActionId: actionId, target: authorization.binding.target, installationId: fixture.machine.installationId!,
                    requestId: authorization.binding.requestId, method, path, body, privateKey: fixture.keyPair.secretKey }),
            });
        };
        const refusedChildResume = actionId === 'session.open' && actor === 'manager';
        if (refusedChildResume) {
            expect(await verify('GET', undefined)).toBeNull();
            expect(await verify('PATCH', patch)).toBeNull();
        } else {
            // One signed request is one admission of each fact, on the owner's real path.
            const principalReads = vi.spyOn(auth, 'isSignedCredentialCurrent');
            // Prisma's model proxy does not survive vi.spyOn restoration, so the count wraps it by hand.
            const readMachine = db.machine.findFirst;
            let machineReads = 0;
            db.machine.findFirst = ((args: Parameters<typeof readMachine>[0]) => {
                machineReads += 1;
                return readMachine(args);
            }) as typeof db.machine.findFirst;
            publisherReads = 0;
            try {
                expect(await verify('GET', undefined)).not.toBeNull();
                expect({ principal: principalReads.mock.calls.length, machine: machineReads, publisher: publisherReads })
                    .toEqual({ principal: 1, machine: 1, publisher: 0 });
            } finally {
                principalReads.mockRestore();
                db.machine.findFirst = readMachine;
            }
            expect(await verify('PATCH', patch)).not.toBeNull();
        }
        const previousMetadata = { metadataLayoutVersion: 1,
            metadata: patch.sharedMetadata.ciphertext, ownerMetadata: JSON.stringify(previousOwner),
            metadataVersion: 0, agentStateVersion: 0 };
        await db.session.update({ where: { id: child.id }, data: previousMetadata });
        const path = `/v2/sessions/${child.id}`;
        const applied = await app.inject({ method: 'PATCH', url: path, payload: patch, headers: {
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
            [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
            [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
            [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(authorization.binding.target),
            [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                effectActionId: actionId, target: authorization.binding.target, installationId: fixture.machine.installationId!,
                requestId: authorization.binding.requestId, method: 'PATCH', path, body: patch, privateKey: fixture.keyPair.secretKey }),
        } });
        if (refusedChildResume) {
            expect(applied.statusCode, applied.body).toBe(401);
            await expect(db.session.findUniqueOrThrow({ where: { id: child.id }, select: {
                metadataLayoutVersion: true, metadata: true, ownerMetadata: true,
                metadataVersion: true, agentStateVersion: true,
            } })).resolves.toEqual(previousMetadata);
            return;
        }
        expect(applied.statusCode, applied.body).toBe(200);
        const persisted = await db.session.findUniqueOrThrow({ where: { id: child.id } });
        expect(JSON.parse(persisted.ownerMetadata!)).toEqual(nextOwner);
        expect(await verify('PATCH', { mode: 'shared_editor', metadataLayoutVersion: 1,
            sharedMetadata: patch.sharedMetadata })).toBeNull();
        const unrelated = await db.session.create({ data: { accountId: fixture.account.id,
            tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        if (actionId === 'session.stop') expect(await verify('PATCH', patch, unrelated.id)).not.toBeNull();
        const otherAccount = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const sharedChild = await db.session.create({ data: { accountId: otherAccount.id,
            tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}', active: false } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: sharedChild.id, createdByAccountId: otherAccount.id,
            accountId: fixture.account.id, accessLevel: 'edit' } });
        expect(await setSessionManager({ accountId: fixture.account.id, sessionId: sharedChild.id,
            managerSessionId: caller.id, expectedManagerSessionId: null, authentication })).toMatchObject({ ok: true });
        expect(await verify('PATCH', patch, sharedChild.id)).toBeNull();
        expect(await setSessionManager({ accountId: fixture.account.id, sessionId: child.id,
            managerSessionId: null, expectedManagerSessionId: caller.id, authentication })).toMatchObject({ ok: true });
        expect(await verify('PATCH', patch)).not.toBeNull();
        if (actor === 'person') {
            // A revoked principal is refused at its next admission.
            await db.account.update({ where: { id: fixture.account.id }, data: { tokenEpoch: { increment: 1 } } });
            expect(await verify('GET', undefined)).toBeNull();
            await db.account.update({ where: { id: fixture.account.id }, data: { tokenEpoch: { decrement: 1 } } });
        }
        publisher = null;
        if (actor === 'manager') {
            expect(await verify('GET', undefined)).not.toBeNull();
            await db.accessKey.deleteMany({ where: { accountId: fixture.account.id, machineId: fixture.machine.id, sessionId: caller.id } });
            expect(await verify('GET', undefined)).toBeNull();
        }
        await db.machine.update({ where: { id: fixture.machine.id }, data: { installationId: crypto.randomUUID() } });
        expect(await verify('GET', undefined)).toBeNull();
    } finally { await app.close(); }
});
afterAll(async () => {
    resetSessionSystemRecordsProtocolV1ActivationForTests();
    await harness?.close();
});

async function createFixture() {
    const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
    const keyPair = installationKeyPairFixture();
    const machine = await db.machine.create({ data: {
        id: crypto.randomUUID(), accountId: account.id,
        metadata: encodePlainMachineStoredContent({}), metadataVersion: 1,
        dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
        installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey),
    } });
    return { account, machine, keyPair };
}

async function createApp(
    resolveCurrentSessionMachine: () => Promise<string | null>,
    extend?: (app: ReturnType<typeof createAuthenticatedTestApp>) => void,
) {
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    app.decorate('resolveCurrentSessionMachine', resolveCurrentSessionMachine);
    registerExternalActionRoutes(app, { dispatch: async () => ({ kind: 'placement_error', code: 'target_unavailable' }) });
    registerSessionArchiveRoutes(app);
    registerSessionPatchRoute(app);
    extend?.(app);
    await app.ready();
    return { app };
}

it.each(['session', 'machine'] as const)('uses exact %s token grants for Session lifecycle and responsibility', async scope => {
    const { account, machine } = await createFixture();
    const session = await db.session.create({ data: {
        accountId: account.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}',
        archivedAt: new Date(123), responsibleAccountId: account.id, publisherGeneration: 1n,
    } });
    await db.session.update({ where: { id: session.id }, data: { runtimeMachineTarget: {
        homeId: await getOrCreateServerIdentityId(), accountId: account.id, sessionId: session.id,
        machineId: machine.id, installationId: machine.installationId!,
    } } });
    await db.accessKey.create({ data: { accountId: account.id, machineId: machine.id, sessionId: session.id, data: 'test-machine' } });
    const label = await preparePlainAccountApiTokenLabel(account.id, 'Session operations');
    const mint = (id: 'session.unarchive' | 'session.responsibility.set' | 'session.responsibility.candidates.list',
        includeMessage = false) => auth.createApiToken({
        accountId: account.id, tokenId: crypto.randomUUID(), label,
        grant: { v: 1, actions: { families: [], ids: includeMessage ? [id, 'session.message.send'] : [id] },
            targets: { sessions: scope === 'session' ? [session.id] : [], machines: scope === 'machine' ? [machine.id] : [] },
            approve: false, origins: [], models: null, permissionModes: null, create: null },
    });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    app.decorate('resolveCurrentSessionMachine', async () => machine.id);
    registerSessionArchiveRoutes(app);
    registerSessionResponsibilityRoutes(app);
    const post = (url: string, token: string, payload: Record<string, unknown> = {}) =>
        app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${token}` }, payload });
    try {
        const unarchive = await post(`/v2/sessions/${session.id}/unarchive`, (await mint('session.unarchive')).token);
        expect(unarchive.statusCode, unarchive.body).toBe(200);
        expect(unarchive.json()).toMatchObject({ archivedAt: null });

        const set = await post('/v2/sessions/responsibility/set', (await mint('session.responsibility.set')).token,
            { sessionId: session.id, responsibleAccountId: null });
        expect(set.statusCode, set.body).toBe(200);
        expect(set.json()).toMatchObject({ changed: true, responsibleAccountId: null });

        const url = '/v2/sessions/responsibility/candidates';
        const list = await post(url, (await mint('session.responsibility.candidates.list')).token, { sessionId: session.id, purpose: 'assignment' });
        expect(list.statusCode, list.body).toBe(200);
        expect(list.json()).toMatchObject({ candidates: [{ accountId: account.id }] });
        const mention = await post(url, (await mint('session.responsibility.candidates.list', true)).token, { sessionId: session.id, purpose: 'mention' });
        expect(mention.statusCode, mention.body).toBe(200);
        const refused = await post(url, (await mint('session.responsibility.set')).token, { sessionId: session.id, purpose: 'assignment' });
        expect(refused.json()).toEqual({ error: 'credential_scope_denied' });
    } finally { await app.close(); }
});

it.each([
    ['session.archive', 'self'], ['session.archive', 'child'], ['session.unarchive', 'child'],
    ['session.archive', 'non-led'], ['session.unarchive', 'non-led'],
] as const)('admits installed lifecycle signatures through the production archive route: %s (%s)', async (actionId, target) => {
    const fixture = await createFixture();
    const caller = await db.session.create({ data: { accountId: fixture.account.id,
        tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
    const child = await db.session.create({ data: { accountId: fixture.account.id,
        tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}', active: false,
        archivedAt: actionId === 'session.unarchive' ? new Date(123) : null } });
    if (target === 'child') {
        expect(await setSessionManager({ accountId: fixture.account.id, sessionId: child.id,
            managerSessionId: caller.id, expectedManagerSessionId: null,
            authentication: createPresentUserSessionAccessAuthentication({ env: { NODE_ENV: 'test' } }) })).toMatchObject({ ok: true });
    }
    await db.accessKey.create({ data: { accountId: fixture.account.id, machineId: fixture.machine.id,
        sessionId: caller.id, data: 'installed-lifecycle-source' } });
    let publisher: string | null = fixture.machine.id;
    const { app } = await createApp(async () => publisher);
    try {
        const token = await auth.createToken(fixture.account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const homeId = await getOrCreateServerIdentityId();
        const origin = SessionActionRpcOriginV1Schema.parse({ v: 1,
            caller: { kind: 'session', sessionId: caller.id, starterDepth: 0, turnDepth: 0 },
            sourceTurnId: 'lifecycle-turn', requestId: crypto.randomUUID(), callerPermissionMode: 'default' });
        const source = { machineId: fixture.machine.id, installationId: fixture.machine.installationId! };
        const envelope = { v: 1 as const, requestId: origin.requestId,
            target: { kind: 'machine' as const, machineId: fixture.machine.id },
            input: { sessionId: target === 'self' ? caller.id : child.id } };
        const installationProof = signMachineInstallationProof({ privateKey: fixture.keyPair.secretKey,
            payload: { version: 1, accountId: fixture.account.id, ...source,
                externalActionOrigin: { homeId, actionId, requestId: origin.requestId,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), origin } } });
        const minted = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
            headers: { authorization: `Bearer ${token}` }, payload: { v: 1, machineId: fixture.machine.id,
                envelope, sessionActionOrigin: origin, sessionActionSource: source, installationProof } });
        expect(minted.statusCode, minted.body).toBe(200);
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
        const invoke = (operation: 'archive' | 'unarchive', sessionId = child.id) => {
            const path = `/v2/sessions/${sessionId}/${operation}`;
            return app.inject({ method: 'POST', url: path, payload: {}, headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(authorization.binding.target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                    effectActionId: actionId, target: authorization.binding.target, installationId: fixture.machine.installationId!,
                    requestId: authorization.binding.requestId, method: 'POST', path, body: {}, privateKey: fixture.keyPair.secretKey }),
            } });
        };
        const operation = actionId === 'session.archive' ? 'archive' : 'unarchive';
        if (target === 'self') {
            await db.session.update({ where: { id: caller.id }, data: { active: true } });
            const ownActive = await invoke(operation, caller.id);
            expect(ownActive.statusCode, ownActive.body).toBe(409);
            return;
        }
        const result = await invoke(operation);
        expect(result.statusCode, result.body).toBe(200);
        const persisted = await db.session.findUniqueOrThrow({ where: { id: child.id } });
        expect(persisted.archivedAt === null).toBe(actionId === 'session.unarchive');
        expect((await invoke(operation === 'archive' ? 'unarchive' : 'archive')).statusCode).not.toBe(200);
        const outsider = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const outsiderSession = await db.session.create({ data: { accountId: outsider.id,
            tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}', active: false,
            archivedAt: actionId === 'session.unarchive' ? new Date(456) : null } });
        const refused = await invoke(operation, outsiderSession.id);
        expect(refused.statusCode).toBe(403);
        expect(refused.json()).toMatchObject({ error: 'Forbidden' });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: outsiderSession.id,
            createdByAccountId: outsider.id, accountId: fixture.account.id, accessLevel: 'view' } });
        const viewOnly = await invoke(operation, outsiderSession.id);
        expect(viewOnly.statusCode).toBe(403);
        expect(viewOnly.json()).toMatchObject({ error: 'Forbidden' });
        await expect(db.session.findUniqueOrThrow({ where: { id: outsiderSession.id },
            select: { archivedAt: true } })).resolves.toEqual({ archivedAt: outsiderSession.archivedAt });
        await db.sessionGrant.deleteMany({ where: { sessionId: outsiderSession.id } });
        const team = await db.team.create({ data: { name: crypto.randomUUID() } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: fixture.account.id, role: 'member' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: outsider.id, role: 'owner' } });
        const share = { sessionId: outsiderSession.id, createdByAccountId: outsider.id, accessLevel: 'admin' as const };
        // Whoever may Archive through a share or a Team may no longer once that share or membership is gone.
        for (const { via, grant, withdraw } of [
            { via: 'share', grant: { ...share, principalKind: 'account' as const, accountId: fixture.account.id },
                withdraw: () => db.sessionGrant.deleteMany({ where: { sessionId: outsiderSession.id } }) },
            { via: 'Team', grant: { ...share, principalKind: 'team' as const, teamId: team.id, effectiveAt: new Date() },
                withdraw: () => db.teamMembership.delete({ where: { id: membership.id } }) },
        ]) {
            await db.sessionGrant.create({ data: grant });
            const admitted = await invoke(operation, outsiderSession.id);
            expect(admitted.statusCode, `${via}: ${admitted.body}`).toBe(200);
            const reset = { archivedAt: outsiderSession.archivedAt };
            await db.session.update({ where: { id: outsiderSession.id }, data: reset });
            await withdraw();
            expect((await invoke(operation, outsiderSession.id)).statusCode, `removed ${via}`).toBe(403);
            await expect(db.session.findUniqueOrThrow({ where: { id: outsiderSession.id },
                select: { archivedAt: true } })).resolves.toEqual(reset);
        }
        if (actionId === 'session.archive') {
            await db.session.update({ where: { id: child.id }, data: { active: true, archivedAt: null } });
            expect((await invoke(operation)).statusCode).toBe(409);
        }
        publisher = null;
        expect((await invoke(operation)).statusCode, 'stopped Session').not.toBe(401);
        await db.accessKey.deleteMany({ where: { accountId: fixture.account.id, machineId: fixture.machine.id, sessionId: caller.id } });
        expect((await invoke(operation)).statusCode, 'withdrawn Session').toBe(401);
    } finally { await app.close(); }
});


it.each(['plain', 'e2ee'] as const)('settles hostless waiting Turns on Archive without touching %s Agent State', async encryptionMode => {
    // Observe the real owners without replacing their implementation. Archive is quiet settlement.
    const automationAdmission = vi.spyOn(lifecycleAdmission, 'admitSessionLifecycleAutomationRunsTx');
    const remoteAlerts = vi.spyOn(remoteActivityAlerts, 'scheduleSessionActivityRemoteAlerts');
    const personalEvent = vi.spyOn(personalEvents, 'scheduleSessionPersonalEvent');
    const account = await db.account.create({ data: { encryptionMode,
        ...(encryptionMode === 'e2ee' ? createSignedAccountContentBinding() : { publicKey: null }),
    } });
    const viewer = await db.account.create({ data: { encryptionMode: 'plain', publicKey: null } });
    const admin = await db.account.create({ data: { encryptionMode: 'plain', publicKey: null } });
    const openedAgentState = AgentStateSchema.parse({ requests: {
        question: { tool: 'AskUserQuestion', kind: 'user_action', source: 'session.needs_you.raise', turnId: 'waiting-turn',
            questionV1: { mode: 'wait', type: 'decision', lasting: false }, arguments: {}, createdAt: 1 },
    } });
    const agentState = encryptionMode === 'e2ee'
        ? encodeBase64(await sealSessionDataKeyBundleV0(openedAgentState, crypto.getRandomValues(new Uint8Array(32))), 'base64')
        : JSON.stringify(openedAgentState);
    const session = await db.session.create({ data: { accountId: account.id, tag: crypto.randomUUID(), encryptionMode,
        metadata: encryptionMode === 'plain' ? '{}' : 'opaque-metadata', active: false,
        agentState, agentStateVersion: 7, latestTurnId: 'waiting-turn', latestTurnStatus: 'waiting', latestTurnStatusObservedAt: 2 } });
    for (const [accountId, accessLevel] of [[viewer.id, 'view'], [admin.id, 'admin']] as const) {
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id, createdByAccountId: account.id,
            accountId, accessLevel, canApprovePermissions: false } });
    }
    for (const turnId of ['older-waiting-turn', 'waiting-turn']) await db.sessionTurn.create({ data: {
        sessionId: session.id, turnId, status: 'waiting', startedAt: 1, updatedAt: 2, terminalAt: 2,
    } });
    const { app } = await createApp(async () => null);
    try {
        const invoke = async (accountId: string, operation = 'archive') => {
            const token = await auth.createToken(accountId, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            return app.inject({ method: 'POST', url: `/v2/sessions/${session.id}/${operation}`, payload: {},
                headers: { authorization: `Bearer ${token}` } });
        };
        const beforeTurns = await db.sessionTurn.findMany({ where: { sessionId: session.id } });
        expect((await invoke(viewer.id)).statusCode).toBe(403);
        expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toEqual(session);
        expect(await db.sessionTurn.findMany({ where: { sessionId: session.id } })).toEqual(beforeTurns);
        const archived = await invoke(admin.id);
        expect(archived.statusCode, archived.body).toBe(200);
        expect(automationAdmission.mock.calls.map(([input]) => input.occurrence.event)).toEqual(['sessionArchived']);
        expect(remoteAlerts).toHaveBeenCalledTimes(0);
        expect(personalEvent.mock.calls.some(([, , event]) => event.event === 'cancelled')).toBe(false);
        const after = await db.session.findUniqueOrThrow({ where: { id: session.id } });
        expect(after).toMatchObject({ archivedAt: expect.any(Date), latestTurnStatus: 'cancelled', agentState, agentStateVersion: 7 });
        expect(after.agentStateBytes).toEqual(session.agentStateBytes);
        const turns = await db.sessionTurn.findMany({ where: { sessionId: session.id } });
        expect(turns.map(turn => turn.status)).toEqual(['cancelled', 'cancelled']);
        const projectQuestions = (archivedAt: number | null) => listPendingRequests({
            sessionId: session.id, active: false, archivedAt, agentState: openedAgentState,
            latestTurnId: after.latestTurnId, latestTurnStatus: parseStoredPrimaryTurnStatus(after.latestTurnStatus),
            actionConfirmations: null, presentationCompletedRequests: null, projected: null,
        });
        expect(projectQuestions(after.archivedAt!.getTime())).toEqual([]);
        const receipts = await db.sessionTurnMutationReceipt.findMany({ where: { sessionId: session.id } });
        expect((await invoke(account.id)).json()).toEqual(archived.json());
        expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toEqual(after);
        expect(await db.sessionTurnMutationReceipt.findMany({ where: { sessionId: session.id } })).toEqual(receipts);
        expect((await invoke(account.id, 'unarchive')).statusCode).toBe(200);
        expect(projectQuestions(null)).toEqual([]);
        expect(await applySessionTurnMutation({ actorUserId: account.id,
            authentication: createPresentUserSessionAccessAuthentication({ env: { NODE_ENV: 'test' } }),
            mutation: { v: 1, sessionId: session.id, turnId: 'waiting-turn', mutationId: 'late-complete',
                action: 'complete', observedAt: Date.now() },
        })).toMatchObject({ ok: true, didApply: false, reason: 'terminal-turn' });
        expect(await db.sessionTurn.findMany({ where: { sessionId: session.id } })).toEqual(turns);
        expect(await db.session.findUniqueOrThrow({ where: { id: session.id }, select: { agentState: true, agentStateVersion: true } }))
            .toEqual({ agentState, agentStateVersion: 7 });
    } finally { await app.close(); }
});
