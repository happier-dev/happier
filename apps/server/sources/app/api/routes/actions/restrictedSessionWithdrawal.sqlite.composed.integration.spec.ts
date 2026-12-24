import { afterAll, beforeAll, expect, it } from 'vitest';
import nacl from 'tweetnacl';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
    encodeExternalActionResolvedTargetV1, signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions';
import { deriveRestrictedSpawnSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createAuthenticatedTestApp } from '../../testkit/sqliteFastify';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';
import { registerSessionCreateOrLoadRoute } from '../session/registerSessionCreateOrLoadRoute';
import { registerSessionListingRoutes } from '../session/registerSessionListingRoutes';
import { registerAccountSignInRoutes } from '../auth/registerAccountSignInRoutes';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'restricted-session-withdrawal-', initAuth: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it.each(['leave', 'revoke', 'archive', 'signOutEverywhere', 'signOutCurrent'] as const)('M3 refuses saved signed start after %s without disclosure or recreation', async loss => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
    const signIn = await db.accountSignIn.create({ data: { accountId: owner.id, kind: 'terminal' } });
    const keys = nacl.sign.keyPair();
    const homeId = await getOrCreateServerIdentityId();
    const machineId = crypto.randomUUID();
    const installationId = crypto.randomUUID();
    await db.machine.create({ data: { id: machineId, accountId: owner.id, signInId: signIn.id,
        accessClass: 'restricted', active: true, installationId, installationPublicKey: keys.publicKey,
        metadata: encodePlainMachineStoredContent({ host: 'shared', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/shared', happyHomeDir: '/home/shared/.happier' }),
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        operationProtocolCapabilitiesRevision: 1,
        operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] } } } });
    expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId,
        principal: { kind: 'account', accountId: requester.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
    const bearer = await auth.createToken(owner.id, { restrictedMachine: { v: 1, homeId, machineId, installationId } },
        { kind: 'restricted_machine', authority: 'account_automation', signIn: { existing: signIn.id } });
    const requesterBearer = await auth.createToken(requester.id, undefined,
        { kind: 'account', authority: 'present_user',
            signIn: loss === 'signOutCurrent' ? 'new' : { none: 'readiness' } });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    registerExternalActionRoutes(app);
    registerSessionCreateOrLoadRoute(app);
    registerSessionListingRoutes(app);
    registerAccountSignInRoutes(app);
    try {
        const actionId = 'session.spawn_new';
        const envelope = { v: 1, requestId: crypto.randomUUID(), target: { kind: 'machine', machineId }, input: {
            directory: { kind: 'path', path: '/workspace' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        } };
        const mint = async (requesterDeviceBearer: string) => {
            const minted = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}/execution-authorization`,
                headers: { authorization: `Bearer ${requesterDeviceBearer}` },
                payload: { v: 1, machineId, envelope: { ...envelope, requestId: crypto.randomUUID() } } });
            expect(minted.statusCode, minted.body).toBe(200);
            const mintedProof = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
            expect(mintedProof.binding).toMatchObject({ accountId: requester.id, custodianAccountId: owner.id });
            return mintedProof;
        };
        const birthFor = (bound: Awaited<ReturnType<typeof mint>>) => ({ tag: deriveRestrictedSpawnSessionCreationTagV1(bound.binding),
            metadataLayoutVersion: 1, sharedMetadata: { ciphertext: JSON.stringify({ v: 1 }) }, ownerMetadata: { t: 'plain', v: { v: 1 } },
            dataEncryptionKey: null, encryptionMode: 'plain' });
        const installedFor = (proof: Awaited<ReturnType<typeof mint>>) => (method: 'GET' | 'POST', path: string,
            body?: ReturnType<typeof birthFor>) => app.inject({
            method, url: path, ...(body ? { payload: body } : {}), headers: {
                ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${bearer}`,
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: proof.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(proof.binding.target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: proof.token,
                    effectActionId: actionId, target: proof.binding.target, installationId, requestId: proof.binding.requestId,
                    method, path, body, privateKey: keys.secretKey }),
            },
        });
        const proof = await mint(requesterBearer);
        const birth = birthFor(proof);
        const installed = installedFor(proof);
        const born = await installed('POST', '/v1/sessions', birth);
        expect(born.statusCode, born.body).toBe(200);
        expect(born.json()).toMatchObject({ created: true });
        const sessionId: string = born.json().session.id;
        const path = `/v2/sessions/${sessionId}`;
        // Control: first start works before any AccessKey row exists.
        const firstDetail = await installed('GET', path);
        expect(firstDetail.statusCode, firstDetail.body).toBe(200);
        expect(V2SessionByIdResponseSchema.parse(firstDetail.json()).session.id).toBe(sessionId);
        // Persisted opaque bytes are the storage boundary: the detail route must not disclose them after withdrawal.
        const machineEnvelope = nacl.randomBytes(48);
        await db.accessKey.create({ data: { accountId: requester.id, machineId, sessionId,
            data: 'requester-only', machineEnvelope } });
        const detail = await installed('GET', path);
        expect(detail.statusCode, detail.body).toBe(200);
        expect(V2SessionByIdResponseSchema.parse(detail.json()).session.id).toBe(sessionId);
        expect(detail.json()).toMatchObject({ accessKey: { machineEnvelope: encodeBase64(machineEnvelope) } });
        const rejoin = await installed('POST', '/v1/sessions', birth);
        expect(rejoin.statusCode, rejoin.body).toBe(200);
        expect(rejoin.json()).toMatchObject({ created: false, session: { id: sessionId } });

        if (loss === 'archive') {
            await db.session.update({ where: { id: sessionId }, data: { archivedAt: new Date() } });
        } else if (loss === 'signOutEverywhere') {
            await db.account.update({ where: { id: requester.id }, data: { tokenEpoch: { increment: 1 } } });
        } else if (loss === 'signOutCurrent') {
            const logOutDevice = async (deviceBearer: string) => {
                const logOut = await app.inject({ method: 'POST', url: ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1,
                    headers: { authorization: `Bearer ${deviceBearer}` }, payload: {} });
                expect(logOut.statusCode, logOut.body).toBe(200);
                expect(logOut.json()).toMatchObject({ status: 'signed_out' });
            };
            // The requester's other device starts its own scoped Session on the same Machine.
            const otherDeviceBearer = await auth.createToken(requester.id, undefined,
                { kind: 'account', authority: 'present_user', signIn: 'new' });
            const otherProof = await mint(otherDeviceBearer);
            const otherInstalled = installedFor(otherProof);
            const otherBorn = await otherInstalled('POST', '/v1/sessions', birthFor(otherProof));
            expect(otherBorn.statusCode, otherBorn.body).toBe(200);
            const otherPath = `/v2/sessions/${otherBorn.json().session.id}`;
            // Cross-person: the custodian signing out their own App device leaves the requester's work running.
            const custodianAppBearer = await auth.createToken(owner.id, undefined,
                { kind: 'account', authority: 'present_user', signIn: 'new' });
            await logOutDevice(custodianAppBearer);
            const afterCustodianSignOut = await installed('GET', path);
            expect(afterCustodianSignOut.statusCode, afterCustodianSignOut.body).toBe(200);

            await logOutDevice(requesterBearer);
            await expect(auth.verifyToken(requesterBearer)).resolves.toBeNull();
            await expect(auth.verifyToken(otherDeviceBearer)).resolves.toMatchObject({ userId: requester.id });
            await expect(auth.verifyToken(bearer)).resolves.toMatchObject({ userId: owner.id });
            // Only the signed-out device's work stops; the other device's worker keeps its Session.
            const otherDetail = await otherInstalled('GET', otherPath);
            expect.soft(otherDetail.statusCode, otherDetail.body).toBe(200);
        } else {
            expect(await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: loss === 'leave' ? requester.id : owner.id,
                machineId, principal: { kind: 'account', accountId: requester.id }, ...(loss === 'leave' ? { leave: true } : {}) })))
                .toMatchObject({ kind: loss === 'leave' ? 'left' : 'removed' });
        }
        const deniedDetail = await installed('GET', path);
        // An archived Session keeps its requester's admission and says why it cannot start (c4a579e1ac6).
        expect.soft(deniedDetail.statusCode, deniedDetail.body).toBe(loss === 'archive' ? 409 : 403);
        expect.soft(deniedDetail.json()).toMatchObject({ error: loss === 'archive' ? 'session_archived' : 'credential_scope_denied' });
        expect.soft(deniedDetail.body).not.toContain(encodeBase64(machineEnvelope));
        const deniedRejoin = await installed('POST', '/v1/sessions', birth);
        if (loss === 'leave' || loss === 'revoke') {
            expect.soft(deniedRejoin.statusCode, deniedRejoin.body).toBe(403);
            expect.soft(deniedRejoin.json()).toMatchObject({ error: 'credential_scope_denied' });
        } else if (loss === 'signOutEverywhere' || loss === 'signOutCurrent') {
            expect.soft(deniedRejoin.statusCode, deniedRejoin.body).toBe(403);
            expect.soft(deniedRejoin.json()).toMatchObject({ error: 'credential_scope_denied' });
        } else {
            expect.soft(deniedRejoin.statusCode, deniedRejoin.body).toBeGreaterThanOrEqual(400);
        }
        if (loss !== 'archive') {
            await db.accessKey.deleteMany({ where: { sessionId } });
            await db.session.delete({ where: { id: sessionId } });
            const deniedRecreate = await installed('POST', '/v1/sessions', birth);
            expect.soft(deniedRecreate.statusCode, deniedRecreate.body).toBe(403);
            expect.soft(deniedRecreate.json()).toMatchObject({ error: 'credential_scope_denied' });
            expect.soft(await db.session.count({ where: { accountId: requester.id, tag: birth.tag } })).toBe(0);
        }
    } finally { await app.close(); }
});
