import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { encodeHex } from 'privacy-kit';
import nacl from 'tweetnacl';
import { createActionExecutor} from '@happier-dev/protocol/actions/actionExecutor';
import { getActionSpec} from '@happier-dev/protocol/actions/actionSpecs';
import { type ActionExecutorDeps} from '@happier-dev/protocol/actions/executor/types';
import { type ApprovalRequest,
    ApprovalRequestSchema} from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createMachineDataEncryptionKeyV1 } from '@happier-dev/protocol/machines/machineStoredContent';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { ensureRecoveryAccountPqRecipientAtHome } from '@/auth/flows/enrollCreatedAccountPq';
import { allowRealServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { serveActionHomes, type ServedHomeRequest } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { resolveServerProfileForPortableIdentity } from '@/sync/domains/server/serverProfiles';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createDefaultActionExecutor, isApprovalExecutionOriginCurrentForAccountContext } from '@/sync/ops/actions/defaultActionExecutor';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { createEnrolledE2eeFixtureAccount, createSignedAccountContentBinding } from '../../../../../server/sources/testkit/accountEncryption';
import { registerAccountEncryptionRoutes } from '../../../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { createMachineTerminalTokenForTests } from '../../../../../server/sources/testkit/machineTerminal.testkit';
import { createMachineContentCodec } from '../../../../../cli/src/api/machine/machineStoredContent';
import { makeShareEligibleForTest } from '../../../../../server/sources/testkit/shareEligibility.testkit';
import { auth } from '../../../../../server/sources/app/auth/auth';
import { db } from '../../../../../server/sources/storage/db';
import { eventRouter } from '../../../../../server/sources/app/events/eventRouter';
import { featuresRoutes } from '../../../../../server/sources/app/api/routes/features/featuresRoutes';
import { createHomeKeySignIn } from '../../../../../server/sources/testkit/homeKeySignIn';
import { registerKeyChallengeAuthRoute } from '../../../../../server/sources/app/api/routes/auth/registerKeyChallengeAuthRoute';
import { registerAuthPingRoute } from '../../../../../server/sources/app/api/routes/auth/registerAuthPingRoute';
import { startSocket } from '../../../../../server/sources/app/api/socket';
import { machinesRoutes } from '../../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { changesRoutes } from '../../../../../server/sources/app/api/routes/changes/changesRoutes';
import { executeMachineAccessHttpAction } from './machineAccessApi';
import { prepareMachineDataKeyEnvelopesDetachedForScope } from './machineDataKeyEnvelopesApi';
import { artifactsRoutes } from '../../../../../server/sources/app/api/routes/artifacts/artifactsRoutes';

async function serveNewEncryptedComputer(
    owner: Awaited<ReturnType<typeof createEnrolledE2eeFixtureAccount>>,
    afterRequest?: (request: ServedHomeRequest) => Promise<void>,
) {
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    machinesRoutes(app);
    artifactsRoutes(app);
    changesRoutes(app);
    registerKeyChallengeAuthRoute(app);
    registerAccountEncryptionRoutes(app);
    featuresRoutes(app);
    registerAuthPingRoute(app);
    const stopSocket = startSocket(app);
    onTestFinished(async () => {
        await stopSocket();
        eventRouter.clearIo();
        await app.close();
    });
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const realSocket = allowRealServerSocketBoundary(origin);
    onTestFinished(() => realSocket.dispose());
    const machineKey = createMachineDataEncryptionKeyV1({ contentRoot: owner.cliEncryption.contentRoot, randomBytes });
    const codec = createMachineContentCodec({ encryptionMode: 'e2ee', ...machineKey });
    const installation = installationKeyPairFixture();
    const machine = await db.machine.create({ data: {
        id: randomUUID(), accountId: owner.id, active: true,
        installationId: randomUUID(), installationMlDsa65PublicKey: installation.publicKey,
        metadata: codec.encodeStored({ host: 'test-host', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
        dataEncryptionKey: new Uint8Array(machineKey.dataEncryptionKey),
    } });
    await createMachineTerminalTokenForTests({ accountId: owner.id, machineId: machine.id });
    const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
    // Only network/device credentials are adapted. Requests enter the real strict HTTP
    // routes and disposable SQLite; approval, grant and key lifecycle owners stay real.
    const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl: origin,
        serverIdentityId: owner.homeId, accountId: owner.id, accountMode: 'e2ee',
        credentials: { token, encryption: {
            publicKey: encodeBase64(owner.cliEncryption.publicKey),
            machineKey: encodeBase64(owner.cliEncryption.machineKey),
            contentRoot: encodeBase64(owner.cliEncryption.contentRoot),
        } } }],
        route: async request => {
            const response = await app.inject({ method: request.method, url: request.url.pathname + request.url.search,
                headers: Object.fromEntries(request.headers),
                ...(request.body === undefined ? {} : { payload: request.body }) });
            await afterRequest?.(request);
            const headers = new Headers();
            for (const [name, values] of Object.entries(response.headers)) {
                if (values !== undefined) for (const value of [values].flat()) headers.append(name, String(value));
            }
            return new Response(response.body || null, { status: response.statusCode, headers });
        } });
    return { app, machine, machineKey, homes, home: homes.homes.home! };
}

describe('Machine share approval across device Home profiles (real SQLite)', () => {
    let database: LightSqliteHarness;
    beforeAll(async () => {
        database = await createLightSqliteHarness({ tempDirPrefix: 'happier-r34-machine-approval-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_SOCKET_ADAPTER: 'memory' } });
    }, 180_000);
    afterAll(async () => { if (database) await database.close(); });

    it.each(['creator-profile', 'decider-profile', 'portable-home', 'other-home', 'other-origin'] as const)(
        'replays %s arguments only at the verified Home and continues recipient key preparation', async targetKind => {
        const owner = await createEnrolledE2eeFixtureAccount();
        const recipient = await createEnrolledE2eeFixtureAccount();
        await makeShareEligibleForTest(owner.id, recipient.id);
        const { machine, machineKey, homes, home } = await serveNewEncryptedComputer(owner);
        const account = await captureLazyActionAccountContext(home.id);
        const creatorProfile = 'stack_agent-qa-find-search__id_default';
        const originIdentity = targetKind === 'other-origin' ? 'srv_r34_other' : owner.homeId;
        const input = getActionSpec('machines.access.grant.set').inputSchema.parse({
            serverId: targetKind === 'portable-home' ? owner.homeId : targetKind === 'decider-profile' ? home.id
                : targetKind === 'other-home' ? 'srv_r34_other' : creatorProfile,
            machineId: machine.id, principal: { kind: 'account', accountId: recipient.id }, level: 'view' });
        const policy = ActionsSettingsV1Schema.parse({ v: 1 });
        let produced: ApprovalRequest | undefined;
        const producerDeps = {
            readActionsSettings: () => policy,
            approvalsCreate: async ({ request }) => {
                produced = ApprovalRequestSchema.parse(request);
                const artifactId = await account.createArtifact(buildApprovalRequestArtifactHeaderV1(request), JSON.stringify(request));
                return { artifactId };
            },
        } satisfies Pick<ActionExecutorDeps, 'readActionsSettings' | 'approvalsCreate'>;
        const producer = createActionExecutor(producerDeps as unknown as ActionExecutorDeps);
        try {
            const proposed = await producer.execute('machines.access.grant.set', input, { surface: 'cli',
                authority: 'account_automation', serverId: creatorProfile, serverIdentityId: originIdentity,
                runtimeAccountId: owner.id, actionRequestId: `share-${machine.id}`, actionCaller: { kind: 'host' } });
            expect(proposed, proposed.ok ? undefined : proposed.errorCode).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
            if (!proposed.ok || !proposed.result || typeof proposed.result !== 'object' || !('artifactId' in proposed.result)
                || typeof proposed.result.artifactId !== 'string') throw new Error('Approval was not created');
            expect(produced).toMatchObject({ v: 2, actionArgs: input,
                executionOriginV1: { serverId: creatorProfile, serverIdentityId: originIdentity } });
            expect(await db.machineGrant.count({ where: { principalKind: 'account', machineId: machine.id } })).toBe(0);
            const original = ApprovalRequestSchema.parse(produced);
            if (original.v !== 2) throw new Error('Approval origin missing');
            const decidingAccount = await captureLazyActionAccountContext(home.id);
            try {
                const resolution = resolveServerProfileForPortableIdentity(originIdentity);
                const current = isApprovalExecutionOriginCurrentForAccountContext({ origin: original.executionOriginV1,
                    accountServerId: decidingAccount.serverId, accountId: decidingAccount.accountId });
                expect({ current, originalAccount: original.executionOriginV1.accountId, decidingAccount: decidingAccount.accountId,
                    expectedAccount: owner.id, originalHome: original.executionOriginV1.serverIdentityId,
                    decidingHome: decidingAccount.serverId, resolution: resolution.kind,
                    resolvedHome: resolution.kind === 'resolved' ? resolution.profile.serverIdentityId : null,
                    accountCurrent: decidingAccount.accountLifetime.isCurrent() }).toMatchObject({
                    current: targetKind !== 'other-origin', originalAccount: owner.id, decidingAccount: owner.id,
                    accountCurrent: true,
                });
            } finally { decidingAccount.dispose(); }
            const decided = await createDefaultActionExecutor().execute('approval.request.decide',
                { artifactId: proposed.result.artifactId, decision: 'approve' }, { surface: 'ui', serverId: home.id });
            if (targetKind === 'other-home' || targetKind === 'other-origin') {
                if (targetKind === 'other-origin') {
                    expect(decided, JSON.stringify(decided)).toMatchObject({ ok: false, errorCode: 'approval_stale' });
                } else {
                    expect(decided).toMatchObject({ ok: true, result: { status: 'failed', execution: { ok: false,
                        errorCode: 'server_target_mismatch' } } });
                }
                expect(await db.machineGrant.count({ where: { principalKind: 'account', machineId: machine.id } })).toBe(0);
                expect(await db.machineKeyEnvelope.count({ where: { machineId: machine.id } })).toBe(0);
                expect(homes.requests.some(request => request.path.endsWith('/access'))).toBe(false);
                return;
            }
            expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
            expect(await db.machineGrant.findUniqueOrThrow({ where: { principalKind: 'account', machineId_accountId: { machineId: machine.id, accountId: recipient.id } } }))
                .toMatchObject({ accessLevel: 'view', createdByAccountId: owner.id });
            const retained = await db.machine.findUniqueOrThrow({ where: { id: machine.id } });
            const delivered = await db.machineKeyEnvelope.findFirstOrThrow({ where: { machineId: machine.id, recipientAccountId: recipient.id } });
            expect(Buffer.from(retained.dataEncryptionKey ?? []).equals(machineKey.dataEncryptionKey)).toBe(true);
            const recipientDataKey = await recipient.openDataKey(delivered.encryptedDataKey, 'machine');
            expect(recipientDataKey !== null && Buffer.from(recipientDataKey).equals(machineKey.encryptionKey)).toBe(true);
            const stored = await account.fetchArtifact(proposed.result.artifactId);
            if (typeof stored?.body !== 'string') throw new Error('Approval body is unavailable');
            expect(ApprovalRequestSchema.parse(JSON.parse(stored.body))).toMatchObject({
                status: 'executed', actionArgs: input, executionOriginV1: { serverId: creatorProfile } });
        } finally { account.dispose(); await homes.dispose(); }
    });

    it.each(['first grant', 'first grant during an older delivery pass'] as const)(
        'delivers to the enrolled Team Member on %s and to the Admin after enrollment', async scenario => {
        const owner = await createEnrolledE2eeFixtureAccount();
        const member = await createEnrolledE2eeFixtureAccount();
        const adminSecret = randomBytes(32);
        const adminSigning = nacl.sign.keyPair.fromSeed(adminSecret);
        const admin = await db.account.create({ data: {
            publicKey: encodeHex(new Uint8Array(adminSigning.publicKey)),
            encryptionMode: 'e2ee',
        } });
        const team = await db.team.create({ data: { name: 'Machine sharing Team', memberships: { create: [
            { accountId: owner.id, role: 'owner' }, { accountId: member.id, role: 'member' }, { accountId: admin.id, role: 'admin' },
        ] } } });

        const olderCensus = Promise.withResolvers<void>();
        const releaseOlderCensus = Promise.withResolvers<void>();
        let captureOlderCensus = false;
        const { app, machine, machineKey, homes, home } = await serveNewEncryptedComputer(owner, async request => {
            if (captureOlderCensus && request.method === 'GET' && request.path.endsWith('/data-key-envelopes')) {
                captureOlderCensus = false;
                olderCensus.resolve();
                await releaseOlderCensus.promise;
            }
        });
        const scope = { serverId: home.id, accountId: owner.id };
        const target = { serverId: home.id, machineId: machine.id };
        const press = () => executeMachineAccessHttpAction({ scope, actionId: 'machines.access.grant.set',
            input: { ...target, principal: { kind: 'team', teamId: team.id }, level: 'admin' },
        });
        const list = () => executeMachineAccessHttpAction({ scope, actionId: 'machines.access.grants.list', input: target });
        const envelopes = () => db.machineKeyEnvelope.findMany({ where: { machineId: machine.id } });
        let olderPass: ReturnType<typeof prepareMachineDataKeyEnvelopesDetachedForScope> | undefined;
        let firstPress: ReturnType<typeof press> | undefined;
        try {
            if (scenario !== 'first grant') {
                captureOlderCensus = true;
                olderPass = prepareMachineDataKeyEnvelopesDetachedForScope({ scope, machineId: machine.id, settleOnEmptyFirstPage: true });
                await Promise.race([olderCensus.promise, olderPass.then(() => { throw new Error('Older census did not reach Home'); })]);
            }
            firstPress = press();
            if (olderPass) {
                // Release the already-read census after the real socket mutation has published the share record.
                await vi.waitFor(async () => {
                    const row = await db.machine.findUniqueOrThrow({ where: { id: machine.id } });
                    expect(row.metadataVersion).toBeGreaterThan(machine.metadataVersion);
                });
                releaseOlderCensus.resolve();
                await olderPass;
            }
            expect(await firstPress).toMatchObject({ kind: 'saved' });
            const first = await envelopes();
            expect.soft(first.map(row => row.recipientAccountId)).toEqual([member.id]);
            const firstCopy = first.find(row => row.recipientAccountId === member.id);
            if (firstCopy) {
                const key = await member.openDataKey(firstCopy.encryptedDataKey, 'machine');
                expect(key !== null && Buffer.from(key).equals(machineKey.encryptionKey)).toBe(true);
            }
            expect.soft(await list()).toMatchObject({ grants: [expect.objectContaining({ audience: expect.arrayContaining([
                expect.objectContaining({ accountId: member.id, readiness: 'ready', reason: null }),
                expect.objectContaining({ accountId: admin.id, readiness: 'key_pending', reason: 'encryption_material_unavailable', canPrepareKeys: false }),
            ]) })] });

            if (olderPass) {
                expect(await press()).toMatchObject({ kind: 'saved' });
                const afterSecondPress = await envelopes();
                expect.soft(afterSecondPress.map(row => row.recipientAccountId)).toEqual([member.id]);
                if (firstCopy && afterSecondPress[0]) {
                    expect(Buffer.from(afterSecondPress[0].encryptedDataKey).equals(firstCopy.encryptedDataKey)).toBe(true);
                }
            }

            // Restore the Admin's recipient material through ordinary sign-in, then enroll.
            const binding = createSignedAccountContentBinding(nacl.box.keyPair.fromSecretKey(adminSecret).publicKey, adminSigning);
            const signIn = await app.inject({ method: 'POST', url: '/v1/auth',
                payload: await createHomeKeySignIn(app, { signing: adminSigning, requireExistingAccount: true,
                    contentPublicKey: binding.contentPublicKey, contentPublicKeySig: binding.contentPublicKeySig }),
            });
            expect(signIn.statusCode).toBe(200);
            const { token } = signIn.json<{ token: string }>();
            expect((await auth.verifyToken(token))?.userId).toBe(admin.id);
            await ensureRecoveryAccountPqRecipientAtHome(async (path, init, consume) => {
                const response = await app.inject({ method: 'PATCH', url: path,
                    headers: { ...Object.fromEntries(new Headers(init.headers)), authorization: `Bearer ${token}` },
                    payload: String(init.body),
                });
                return consume(new Response(response.body || null, { status: response.statusCode }));
            }, { homeId: owner.homeId, accountId: admin.id, recoverySecret: adminSecret, credentialIsCurrent: async () => true });
            await vi.waitFor(async () => {
                const delivered = await envelopes();
                expect(delivered.map(row => row.recipientAccountId).sort()).toEqual([member.id, admin.id].sort());
            }, { timeout: 10_000 });
            const memberCopy = await db.machineKeyEnvelope.findFirstOrThrow({ where: { machineId: machine.id, recipientAccountId: member.id } });
            if (firstCopy) expect(Buffer.from(memberCopy.encryptedDataKey).equals(firstCopy.encryptedDataKey)).toBe(true);
            const adminCopy = await db.machineKeyEnvelope.findFirstOrThrow({ where: { machineId: machine.id, recipientAccountId: admin.id } });
            const adminRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(adminSecret)));
            const adminKey = openEncryptedDataKeyEnvelopeV1({ envelope: adminCopy.encryptedDataKey, purpose: 'machine',
                recipient: adminRecipient, kem: await loadXWingDraft11() });
            expect(adminKey !== null && Buffer.from(adminKey).equals(machineKey.encryptionKey)).toBe(true);
        } finally {
            releaseOlderCensus.resolve();
            await Promise.allSettled([olderPass, firstPress]);
            await homes.dispose();
        }
    }, 30_000);

});
