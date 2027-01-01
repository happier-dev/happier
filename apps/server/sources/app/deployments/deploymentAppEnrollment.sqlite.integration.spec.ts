import { machineRegistrationKeys } from "../../testkit/machineRegistrationKeys.testkit";
import { signMachineInstallationMessage } from '@happier-dev/protocol/machines/identity/installationSignature';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { injectJson } from "@/testkit/injectJson";
import { randomUUID, createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as logging from '@/utils/logging/log';
import nacl from 'tweetnacl';
import * as privacyKit from 'privacy-kit';
import {
  ARTIFACT_PLAIN_DATA_KEY_MARKER,
  MACHINE_PLAIN_DATA_KEY_MARKER,
  encodePlainArtifactStoredContent,
  encodePlainMachineStoredContent,
  createPluginInstallationManifestPublisherSigningInputV1,
  PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1,
  stringifyPluginInstallationManifestCanonicalJsonV1,
  sealTerminalProvisioningV3TokenOnlyPayload,
  sealTerminalProvisioningV3Payload,
  computeDeploymentTransitionRequestDigestV1,
  type DeploymentTransitionInputV1,
} from '@happier-dev/protocol';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createMachineDataEncryptionKeyV1 } from '@happier-dev/protocol/machines/machineStoredContent';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount, registerLegacyFullMachine } from '@/testkit/accountEncryption';
import { db, initDbPostgres, initDbMysql } from '@/storage/db';
import { initEncrypt } from '@/modules/encrypt';
import { auth } from '@/app/auth/auth';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { registerTerminalAuthRequestRoutes } from '@/app/api/routes/auth/registerTerminalAuthRequestRoutes';
import { resolveTerminalAuthRequestPolicyFromEnv } from '@/app/api/routes/auth/terminalAuthRequestPolicy';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { io as ioClient } from 'socket.io-client';
import { startSocket } from '@/app/api/socket';
import { stopLocalMachinePresenceTimeout } from '@/app/presence/timeout';

describe('deployment App enrollment through ordinary registration', () => {
    const homeId = `srv_${'c'.repeat(32)}`;
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        if (process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID) {
            const provider = process.env.HAPPIER_DB_PROVIDER;
            const target = provider === 'postgres' ? process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
                : provider === 'mysql' ? process.env.HAPPIER_TEST_MYSQL_DATABASE_URL : undefined;
            if (!target || process.env.DATABASE_URL !== target) throw new Error('Run with the disposable native DB-contract harness');
            process.env.HAPPIER_SERVER_IDENTITY_ID = homeId;
            process.env.HANDY_MASTER_SECRET ??= 'app-enrollment-disposable-contract';
            if (provider === 'postgres') initDbPostgres();
            else await initDbMysql();
            await db.$connect();
            await auth.init();
            await initEncrypt();
            return;
        }
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-app-enrollment-', initAuth: true,
            initEncrypt: true, env: { HAPPIER_SERVER_IDENTITY_ID: homeId } });
    }, 180_000);
    afterAll(async () => { if (harness) await harness.close(); else await db.$disconnect(); });

    async function createDeploymentAppFixture(custodianId: string, requesterId: string) {
        const keys = installationKeyPairFixture();
        const controller = await db.machine.create({ data: { id: randomUUID(), accountId: custodianId,
            installationId: randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            metadata: encodePlainMachineStoredContent({ host: 'Controller', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) } });
        const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: custodianId,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'App' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
        const reference = { contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        const source = await db.projectSource.create({ data: { id: randomUUID(), createdByAccountId: custodianId,
            name: 'Collector', owner: { kind: 'account', accountId: custodianId }, audience: [], attachments: [] } });
        const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.id,
            createdByAccountId: custodianId, controllerMachineId: controller.id, protection: 'nonProduction',
            purpose: 'standard', deployerMode: 'managers', ...reference } });
        const link = await db.deploymentTargetLink.create({ data: { environmentId: environment.id,
            createdByAccountId: custodianId, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
            targetKind: 'ownServer', machineId: controller.id, installationId: controller.installationId,
            state: 'configured', ...reference } });
        await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });
        const receipt = await db.deployment.create({ data: { environmentId: environment.id, targetLinkId: link.id,
            requestedByAccountId: requesterId, requestKey: randomUUID(), actionOperationId: randomUUID(),
            operation: 'deploy', state: 'running', acceptedControllerMachineId: controller.id,
            acceptedControllerInstallationId: controller.installationId, ...reference } });
        const enrollment = { source: 'deploymentApp', homeId, environmentId: environment.id, deploymentId: receipt.id,
            actionOperationId: receipt.actionOperationId, controller: { machineId: controller.id,
                installationId: controller.installationId! } };
        const path = `/v1/deployments/environments/${environment.id}/deployments/${receipt.id}/app-enrollment`;
        const publisher = (body: unknown, requestPath = path) => {
            const proof = { v: 1 as const, alg: 'ml-dsa-65-machine-installation-v1' as const,
                machineId: controller.id, installationId: controller.installationId!, issuedAt: Date.now(), nonce: randomUUID(),
                method: 'POST' as const, path: requestPath, bodySha256Base64Url: createHash('sha256')
                    .update(stringifyPluginInstallationManifestCanonicalJsonV1(body)).digest('base64url') };
            const signature = signMachineInstallationMessage(createPluginInstallationManifestPublisherSigningInputV1({ proof }), keys.secretKey);
            return encodeBase64(new TextEncoder().encode(JSON.stringify({ proof: { ...proof,
                signatureBase64Url: encodeBase64(signature, 'base64url') } })), 'base64url');
        };
        return { controller, keys, reference, source, environment, link, receipt, enrollment, path, publisher };
    }

    it('binds a freshly enrolled E2EE App to its approved pairing and publishes an openable Machine key', async () => {
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const seed = new Uint8Array(randomBytes(32));
        const classical = nacl.box.keyPair();
        const requester = await db.account.create({ data: { encryptionMode: 'e2ee',
            ...createSignedAccountContentBinding(classical.publicKey, nacl.sign.keyPair.fromSeed(seed)) } });
        const { enrollment, path, publisher } = await createDeploymentAppFixture(custodian.id, requester.id);
        const controllerBearer = await auth.createToken(custodian.id, undefined,
            { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const requesterBearer = await auth.createToken(requester.id, undefined,
            { signIn: 'new', kind: 'account', authority: 'present_user' });
        await withAuthenticatedTestApp(app => {
            registerDeploymentRoutes(app);
            machinesRoutes(app);
            const terminalAuthPolicy = resolveTerminalAuthRequestPolicyFromEnv({});
            registerTerminalAuthRequestRoutes(app, { terminalAuthPolicy,
                isTerminalAuthExpired: createdAt => Date.now() - createdAt.getTime() > terminalAuthPolicy.ttlMs });
        }, async app => {
            await registerLegacyFullMachine(app, { accountId: requester.id, legacySecret: classical.secretKey });
            const enrolledAccount = await enrollE2eeFixtureAccount(requester.id, seed);
            expect(await db.account.findUniqueOrThrow({ where: { id: requester.id },
                select: { accountScopedWriteV2At: true } })).toEqual({ accountScopedWriteV2At: null });
            const contentRoot = deriveAccountContentRootV2(seed);
            const pairing = nacl.box.keyPair();
            const publicKey = encodeBase64(pairing.publicKey);
            const claimSecret = randomBytes(32).toString('base64url');
            expect((await app.inject({ method: 'POST', url: '/v1/auth/request', payload: { publicKey, supportsV2: true,
                claimSecretHash: createHash('sha256').update(Buffer.from(claimSecret, 'base64url')).digest('base64url') } })).statusCode).toBe(200);
            const bound = { ...enrollment, pairingPublicKey: publicKey };
            const admitted = await app.inject({ method: 'POST', url: path, payload: bound, headers: {
                authorization: `Bearer ${controllerBearer}`, [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: publisher(bound),
            } });
            expect(admitted.statusCode, admitted.body).toBe(200);
            const approved = await app.inject({ method: 'POST', url: '/v1/auth/response', headers: {
                authorization: `Bearer ${requesterBearer}`,
            }, payload: { publicKey, responseKind: 'dataKey', response: encodeBase64(sealTerminalProvisioningV3Payload({
                terminalEphemeralPublicKey: pairing.publicKey, pairingSecret: new Uint8Array(randomBytes(32)),
                contentPrivateKey: classical.secretKey, contentRoot, createdAtMs: Date.now(), expiresAtMs: Date.now() + 60_000, randomBytes,
            })) } });
            expect(approved.statusCode, approved.body).toBe(200);
            const claim = await app.inject({ method: 'POST', url: '/v1/auth/request/claim', payload: { publicKey, claimSecret } });
            expect(claim.statusCode, claim.body).toBe(200);
            const terminalBearer = claim.json().token as string;
            const pairingRequest = await db.terminalAuthRequest.findUniqueOrThrow({ where: { publicKey: privacyKit.encodeHex(new Uint8Array(pairing.publicKey)) } });
            const machineId = randomUUID(), installationId = randomUUID(), signing = installationKeyPairFixture();
            const keys = createMachineDataEncryptionKeyV1({ contentRoot, randomBytes });
            const contentPublicKeyFingerprint = computeContentPublicKeyFingerprint(Buffer.from(enrolledAccount.binding.xWingDraft11Pk, 'base64url'));
            const payload = { id: machineId, metadata: 'encrypted-collector-metadata',
                dataEncryptionKey: encodeBase64(keys.dataEncryptionKey), installationId,
                ...machineRegistrationKeys(signing), contentPublicKeyFingerprint,
                installationProof: signMachineInstallationProof({ payload: { version: 1, ...machineRegistrationKeys(signing), machineId, installationId,
                    accountId: requester.id, contentPublicKeyFingerprint }, privateKey: signing.secretKey }), managedEnrollment: enrollment };
            const register = (token: string) => app.inject({ method: 'POST', url: '/v1/machines', payload,
                headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${token}` } });
            expect((await register(requesterBearer)).statusCode).toBeGreaterThanOrEqual(400);
            expect(await db.machine.findUnique({ where: { id: machineId } })).toBeNull();
            const registered = await register(terminalBearer);
            expect(registered.statusCode, registered.body).toBe(200);
            const row = await db.machine.findUniqueOrThrow({ where: { id: machineId } });
            expect(row).toMatchObject({ deploymentAppDeploymentId: enrollment.deploymentId, contentPublicKeyFingerprint,
                signInId: pairingRequest.id });
            expect(openEncryptedDataKeyEnvelopeV1({ envelope: row.dataEncryptionKey!, purpose: 'machine', contentRoot })).toEqual(new Uint8Array(keys.encryptionKey));
        }, { authentication: 'real' });
    });

    it.each(['removal', 'drain', 'removal of the earlier target', 'removal of a platform'] as const)('withdraws the App enrolled before a target was added on %s, and only what was removed', async disposition => {
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { controller, keys, reference, environment, link: detached, receipt } = await createDeploymentAppFixture(custodian.id, requester.id);
        const bearer = await auth.createToken(custodian.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const machine = (accountId: string, deploymentAppDeploymentId?: string) => db.machine.create({ data: { id: randomUUID(),
            accountId, metadata: '{}', installationId: randomUUID(), ...(deploymentAppDeploymentId ? { deploymentAppDeploymentId } : {}) } });
        const peer = await machine(custodian.id), left = await machine(custodian.id);
        const member = (row: { id: string; installationId: string | null }) => ({ machineId: row.id, installationId: row.installationId! });
        const createLink = (machines: readonly ReturnType<typeof member>[], predecessorTargetLinkId?: string) =>
            db.deploymentTargetLink.create({ data: { environmentId: environment.id, createdByAccountId: custodian.id, role: 'runtime',
                sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer', state: 'deployed', predecessorTargetLinkId,
                machines: { create: machines.map((value, position) => ({ ...value, position, state: 'active' })) }, ...reference } });
        const deployedApp = async (targetLinkId: string, host: { id: string; installationId: string | null }) => {
            const deployment = await db.deployment.create({ data: { environmentId: environment.id, targetLinkId, requestedByAccountId: requester.id,
                requestKey: randomUUID(), actionOperationId: randomUUID(), operation: 'deploy', state: 'succeeded',
                acceptedControllerMachineId: host.id, acceptedControllerInstallationId: host.installationId, ...reference } });
            return { deployment, app: await machine(requester.id, deployment.id) };
        };
        await db.deployment.update({ where: { id: receipt.id }, data: { state: 'succeeded' } });
        // Kept running on purpose by an earlier Unlink: its App is no longer this target's.
        const detachedApp = await machine(requester.id, receipt.id);
        await db.deploymentTargetLink.update({ where: { id: detached.id }, data: { state: 'detached', deletedAt: new Date(), detachedAt: new Date() } });
        const first = await createLink([member(controller), member(left)], detached.id);
        const enrolled = await deployedApp(first.id, controller);
        // Still held by the earlier target, which this removal doesn't touch.
        const leftApp = await deployedApp(first.id, left);
        // Fleet Add keeps the serving version of the earlier target.
        const platform = disposition === 'removal of a platform';
        const added = platform ? await db.deploymentTargetLink.create({ data: { environmentId: environment.id, createdByAccountId: custodian.id,
            role: 'runtime', sourceKind: 'plugin', pluginId: 'happier.deploy.vercel', contributionLocalId: 'vercel', targetKind: 'vercel',
            state: 'deployed', predecessorTargetLinkId: first.id, ...reference } })
            : await createLink([member(controller), member(peer)], first.id);
        await db.deploymentTargetLink.update({ where: { id: added.id }, data: { activeDeploymentId: enrolled.deployment.id } });
        await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: added.id } });
        const peerApp = await deployedApp(added.id, peer);
        const sibling = await deployedApp((await createLink([member(controller)])).id, controller);
        const subject = disposition === 'removal of the earlier target' ? first : added;
        // The added target took over the shared Machine; only the other one is left to remove from the earlier target.
        const removed = subject === first ? [member(left)] : disposition === 'drain' || platform ? [member(controller)] : [member(controller), member(peer)];
        const teardown = await db.deployment.create({ data: { environmentId: environment.id, targetLinkId: subject.id,
            requestedByAccountId: custodian.id, requestKey: randomUUID(), actionOperationId: randomUUID(), operation: 'teardown', state: 'running',
            acceptedControllerMachineId: controller.id, acceptedControllerInstallationId: controller.installationId,
            ...(disposition === 'drain' ? { teardownProof: { admittedMachines: removed } } : {}), ...reference } });
        const body: Omit<DeploymentTransitionInputV1, 'proof'> = { serverId: homeId, environmentId: environment.id, deploymentId: teardown.id,
            expectedRevision: teardown.revision, actionOperationId: teardown.actionOperationId, machineId: controller.id,
            installationId: controller.installationId!, kind: 'settle', state: 'succeeded',
            teardownProof: { targetLinkRevision: subject.revision, machines: removed, workloadAbsent: true, retainedProviderResource: false,
                steps: ['admit', 'settleDeploy', 'removeTarget', 'removeDomain', 'removeRelease', 'withdrawBindings', 'verify'] } };
        await withAuthenticatedTestApp(app => { registerDeploymentRoutes(app); }, async app => {
            const settled = await app.inject({ method: 'POST',
                url: `/v1/deployments/environments/${environment.id}/deployments/${teardown.id}/transitions`,
                headers: { authorization: `Bearer ${bearer}` }, payload: { ...body, proof: signMachineInstallationProof({ payload: { version: 1,
                    accountId: custodian.id, machineId: controller.id, installationId: controller.installationId!, deploymentTransition: {
                        serverId: homeId, environmentId: environment.id, deploymentId: teardown.id, actionOperationId: teardown.actionOperationId,
                        expectedRevision: teardown.revision, requestBodyDigest: computeDeploymentTransitionRequestDigestV1(body) } },
                    privateKey: keys.secretKey }) } });
            expect(settled.statusCode, settled.body).toBe(200);
        }, { authentication: 'real' });
        const withdrawn = async (id: string) => (await db.machine.findUniqueOrThrow({ where: { id } })).revokedAt !== null;
        expect({ enrolled: await withdrawn(enrolled.app.id), peer: await withdrawn(peerApp.app.id), left: await withdrawn(leftApp.app.id),
            sibling: await withdrawn(sibling.app.id), detached: await withdrawn(detachedApp.id) })
            // A platform has no Machines of its own: its removal leaves the App on the controller running.
            .toEqual({ enrolled: subject === added && !platform, peer: disposition === 'removal' || platform, left: subject === first, sibling: false, detached: false });
    });

    it.each(['teardown', 'delete'] as const)('binds the requester’s App on another member’s host and revokes its Account credential on %s', async disposition => {
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { controller, keys, reference, source, environment, link, receipt, enrollment, path, publisher } =
            await createDeploymentAppFixture(custodian.id, requester.id);
        const bearer = await auth.createToken(custodian.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const requesterBearer = await auth.createToken(requester.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
        // A computer registers under its own sign-in.
        const controlBearer = await auth.createToken(requester.id, undefined, { signIn: 'new', kind: 'terminal', authority: 'account_automation' });
        const ordinaryTerminalBearer = await auth.createToken(requester.id, { session: randomUUID() },
            { signIn: { none: "readiness" }, kind: 'terminal', authority: 'account_automation' });
        const custodianPresentBearer = await auth.createToken(custodian.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
        const sockets: ReturnType<typeof ioClient>[] = [];
        let closeSocketServer: (() => Promise<void>) | undefined;
        await withAuthenticatedTestApp(app => {
            closeSocketServer = startSocket(app);
            registerDeploymentRoutes(app); machinesRoutes(app);
            const terminalAuthPolicy = resolveTerminalAuthRequestPolicyFromEnv({});
            registerTerminalAuthRequestRoutes(app, { terminalAuthPolicy,
                isTerminalAuthExpired: createdAt => Date.now() - createdAt.getTime() > terminalAuthPolicy.ttlMs });
        }, async app => {
            try {
            const controlKeys = installationKeyPairFixture(), controlId = randomUUID(), controlInstallationId = randomUUID();
            const control = await app.inject({ method: 'POST', url: '/v1/machines',
                headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${controlBearer}` },
                payload: { id: controlId, metadata: encodePlainMachineStoredContent({ host: 'Control', platform: 'linux',
                    happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
                    dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, installationId: controlInstallationId,
                    ...machineRegistrationKeys(controlKeys),
                    installationProof: signMachineInstallationProof({ payload: { version: 1, ...machineRegistrationKeys(controlKeys), machineId: controlId,
                        installationId: controlInstallationId, accountId: requester.id }, privateKey: controlKeys.secretKey }) } });
            expect(control.statusCode, control.body).toBe(200);
            const reads: { model?: string; action: string }[] = [];
            const stopObserving = observePrismaRequests(db, { before: read => { reads.push(read); } });
            try {
                const ordinary = await app.inject({ method: 'GET', url: `/v1/machines/${controlId}`,
                    headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${requesterBearer}` } });
                expect(ordinary.statusCode, ordinary.body).toBe(200);
                expect(reads.filter(read => read.model === 'Deployment')).toHaveLength(0);
            } finally { stopObserving(); }
            const admit = (body: unknown = enrollment, signed = true, url = path) => injectJson(app, { method: 'POST', url, payload: body,
                headers: { authorization: `Bearer ${bearer}`,
                    ...(signed ? { [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: publisher(body, url) } : {}) } });
            const accepted = await admit();
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect(accepted.json()).toMatchObject({ ok: true, enrollment, enrollmentAccountId: requester.id });
            const observe = vi.spyOn(logging, 'log');
            try {
                const denied = { ok: false, error: 'deployment_access_denied' };
                const unsigned = await admit(enrollment, false);
                expect(unsigned.statusCode).toBe(403);
                expect(unsigned.json()).toEqual(denied);
                const telemetry = await app.inject({ method: 'POST',
                    url: `/v1/deployments/machines/${controller.id}/telemetry-assignments`, payload: {},
                    headers: { authorization: `Bearer ${bearer}`,
                        [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: 'malformed-synthetic-proof' } });
                expect(telemetry.statusCode).toBe(403);
                expect(telemetry.json()).toEqual(denied);
                const diagnostics = observe.mock.calls.map(([entry]) => entry)
                    .filter(entry => typeof entry === 'object' && entry !== null && 'module' in entry && entry.module === 'deployments');
                expect(diagnostics).toEqual(expect.arrayContaining([
                    expect.objectContaining({ errorCode: 'deployment_access_denied',
                        diagnostic: expect.objectContaining({ phase: 'deployment.publisher_proof.required', causeKind: 'access_denied' }) }),
                    expect.objectContaining({ errorCode: 'deployment_access_denied',
                        diagnostic: expect.objectContaining({ phase: 'deployment.publisher_proof.invalid', causeKind: 'access_denied' }) }),
                ]));
                expect(JSON.stringify(diagnostics)).not.toContain('malformed-synthetic-proof');
            } finally { observe.mockRestore(); }
            const pairing = nacl.box.keyPair(), pairingPublicKey = privacyKit.encodeBase64(pairing.publicKey);
            const claimSecret = randomBytes(32).toString('base64url');
            expect((await app.inject({ method: 'POST', url: '/v1/auth/request', payload: { publicKey: pairingPublicKey,
                supportsV2: true, claimSecretHash: createHash('sha256').update(Buffer.from(claimSecret, 'base64url')).digest('base64url') } })).statusCode).toBe(200);
            const binding = { ...enrollment, pairingPublicKey };
            expect((await admit(binding)).statusCode).toBe(200);
            expect((await admit({ ...enrollment, existingMachineId: controlId })).statusCode).toBe(409);
            const redeploy = await db.deployment.create({ data: { environmentId: environment.id, targetLinkId: link.id,
                requestedByAccountId: requester.id, requestKey: randomUUID(), actionOperationId: randomUUID(),
                operation: 'deploy', state: 'running', acceptedControllerMachineId: controller.id,
                acceptedControllerInstallationId: controller.installationId, ...reference } });
            const nextEnrollment = { ...enrollment, deploymentId: redeploy.id, actionOperationId: redeploy.actionOperationId };
            const nextPath = `/v1/deployments/environments/${environment.id}/deployments/${redeploy.id}/app-enrollment`;
            expect((await admit({ ...nextEnrollment, pairingPublicKey }, true, nextPath)).statusCode).toBe(409);
            const response = privacyKit.encodeBase64(sealTerminalProvisioningV3TokenOnlyPayload({
                terminalEphemeralPublicKey: pairing.publicKey, pairingSecret: randomBytes(32), createdAtMs: Date.now(),
                expiresAtMs: Date.now() + 60_000, randomBytes: length => randomBytes(length) }));
            const approve = (token: string) => app.inject({ method: 'POST', url: '/v1/auth/response',
                headers: { authorization: `Bearer ${token}` }, payload: { publicKey: pairingPublicKey, response, responseKind: 'tokenOnly' } });
            const wrongApproval = await approve(custodianPresentBearer);
            expect(wrongApproval.statusCode).toBe(409);
            expect(wrongApproval.json()).toEqual({ error: 'enrollment_unavailable' });
            const approval = await approve(requesterBearer);
            expect(approval.statusCode, approval.body).toBe(200);
            const claimed = await app.inject({ method: 'POST', url: '/v1/auth/request/claim', payload: { publicKey: pairingPublicKey, claimSecret } });
            expect(claimed.statusCode, claimed.body).toBe(200);
            const terminalBearer = claimed.json().token as string;
            const pairingRequest = await db.terminalAuthRequest.findUniqueOrThrow({ where: { publicKey: privacyKit.encodeHex(Uint8Array.from(pairing.publicKey)) } });
            const preMarkerBearer = await auth.createToken(requester.id, { session: pairingRequest.id },
                { signIn: { none: "readiness" }, kind: 'terminal', authority: 'account_automation' });
            await app.listen({ port: 0, host: '127.0.0.1' });
            const address = app.server.address();
            if (!address || typeof address === 'string') throw new Error('Missing socket listener');
            const connect = async (token: string) => {
                const socket = ioClient(`http://127.0.0.1:${address.port}`, { path: '/v1/updates',
                    transports: ['websocket'], reconnection: false, autoConnect: false,
                    auth: { token, clientType: 'user-scoped' } });
                sockets.push(socket);
                const connected = new Promise<void>((resolve, reject) => {
                    socket.once('connect', resolve); socket.once('connect_error', reject);
                });
                socket.connect();
                await connected;
                await socket.timeout(5_000).emitWithAck('ping');
                return socket;
            };
            const pendingSocketOutcome = await connect(terminalBearer).then(() => ({ status: 'connected' }),
                (error: unknown) => ({ status: 'refused', data: (error as { data?: unknown }).data }));
            expect(pendingSocketOutcome).toMatchObject({ status: 'refused', data: { statusCode: 401, error: 'invalid-token' } });
            const ordinaryMachineId = randomUUID();
            const ordinaryRegistration = await app.inject({ method: 'POST', url: '/v1/machines',
                headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${terminalBearer}` },
                payload: { id: ordinaryMachineId, metadata: encodePlainMachineStoredContent({ host: 'Standalone' }),
                    dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER } });
            expect(ordinaryRegistration.statusCode, ordinaryRegistration.body).toBe(200);
            expect(await db.machine.findUniqueOrThrow({ where: { id: ordinaryMachineId }, select: { signInId: true } }))
                .toEqual({ signInId: null });
            // An unmarked terminal can have an open stream before ordinary App registration binds its selector.
            const preMarkerSocket = await connect(preMarkerBearer);
            const childKeys = installationKeyPairFixture();
            const childId = randomUUID(), installationId = randomUUID();
            const register = async (accountId: string, token: string, machineId = childId, registeredInstallationId = installationId) => app.inject({ method: 'POST', url: '/v1/machines',
                headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${token}` },
                payload: { id: machineId, metadata: encodePlainMachineStoredContent({ host: 'Collector', platform: 'linux',
                    happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
                    dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, installationId: registeredInstallationId,
                    ...machineRegistrationKeys(childKeys),
                    installationProof: signMachineInstallationProof({ payload: { version: 1, ...machineRegistrationKeys(childKeys), machineId,
                        installationId: registeredInstallationId, accountId }, privateKey: childKeys.secretKey }), managedEnrollment: enrollment } });
            expect((await register(custodian.id, bearer)).statusCode).toBe(409);
            expect((await register(requester.id, requesterBearer)).statusCode).toBe(409);
            expect(await db.machine.findUnique({ where: { id: childId } })).toBeNull();
            if (disposition === 'teardown') {
                // A fresh enrollment can retain the pre-binding Home's existing Machine identity.
                await db.machine.create({ data: { id: childId, accountId: requester.id, installationId,
                    installationMlDsa65PublicKey: new Uint8Array(childKeys.publicKey), deploymentAppDeploymentId: receipt.id,
                    metadata: encodePlainMachineStoredContent({ host: 'Collector', platform: 'linux', happyCliVersion: 'test',
                        homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
                    dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) } });
            }
            const enrolled = await register(requester.id, disposition === 'delete' ? preMarkerBearer : terminalBearer);
            expect(enrolled.statusCode, enrolled.body).toBe(200);
            expect(await db.machine.findUniqueOrThrow({ where: { id: childId } }))
                .toMatchObject({ signInId: pairingRequest.id });
            const appSocket = await connect(terminalBearer);
            const ordinarySocket = await connect(ordinaryTerminalBearer);
            const packetReads: { model?: string; action: string }[] = [];
            const stopPacketObserving = observePrismaRequests(db, { before: request => { packetReads.push(request); } });
            try {
                await appSocket.timeout(5_000).emitWithAck('ping');
                await preMarkerSocket.timeout(5_000).emitWithAck('ping');
                expect(packetReads.filter(request => request.model === 'Machine' || request.model === 'Deployment')).toEqual([]);
            } finally { stopPacketObserving(); }
            if (!process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID) {
                const bindingPlan = await db.$queryRawUnsafe<{ detail: string }[]>('EXPLAIN QUERY PLAN SELECT "id" FROM "Machine" WHERE "signInId" = ?', pairingRequest.id);
                expect(bindingPlan.map(row => row.detail).join('\n')).toContain('Machine_signInId_key');
                const lifecyclePlan = await db.$queryRawUnsafe<{ detail: string }[]>('EXPLAIN QUERY PLAN SELECT "id" FROM "Machine" WHERE "deploymentAppDeploymentId" = ?', receipt.id);
                expect(lifecyclePlan.map(row => row.detail).join('\n')).toContain('Machine_deploymentAppDeploymentId_idx');
            }
            const otherChildId = randomUUID();
            expect((await register(requester.id, terminalBearer, otherChildId, randomUUID())).statusCode).toBe(409);
            expect(await db.machine.findUnique({ where: { id: otherChildId } })).toBeNull();
            await db.terminalAuthRequest.deleteMany({ where: { publicKey: privacyKit.encodeHex(Uint8Array.from(pairing.publicKey)) } });
            await db.deployment.update({ where: { id: receipt.id }, data: { state: 'succeeded' } });
            expect((await register(requester.id, terminalBearer)).statusCode).toBe(200);
            // Existing Home volumes predate the durable selector. Retention must not
            // break their idempotent registration or invent a credential binding.
            const legacySession = randomUUID(), legacyId = randomUUID(), legacyInstallationId = randomUUID();
            const legacyBearer = await auth.createToken(requester.id, { session: legacySession },
                { signIn: { none: "readiness" }, kind: 'terminal', authority: 'account_automation' });
            await db.machine.create({ data: { id: legacyId, accountId: requester.id,
                metadata: encodePlainMachineStoredContent({ host: 'Collector', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
                dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                installationId: legacyInstallationId, installationMlDsa65PublicKey: new Uint8Array(childKeys.publicKey),
                deploymentAppDeploymentId: receipt.id } });
            const legacyRegistration = await register(requester.id, legacyBearer, legacyId, legacyInstallationId);
            expect(legacyRegistration.statusCode, legacyRegistration.body).toBe(200);
            expect(await db.machine.findUniqueOrThrow({ where: { id: legacyId } })).toMatchObject({ signInId: null });
            // A selector already bound to another child cannot adopt the legacy row.
            expect((await register(requester.id, terminalBearer, legacyId, legacyInstallationId)).statusCode).toBe(409);
            await db.deployment.update({ where: { id: receipt.id }, data: { state: 'running' } });
            expect((await admit({ ...enrollment, existingMachineId: childId })).json()).toMatchObject({ ok: true, machineId: childId });
            reads.length = 0;
            const stopAppObserving = observePrismaRequests(db, { before: read => { reads.push(read); } });
            const published = await (async () => {
                try {
                    return await app.inject({ method: 'GET', url: `/v1/machines/${childId}`,
                        headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${terminalBearer}` } });
                } finally { stopAppObserving(); }
            })();
            expect(published.statusCode, published.body).toBe(200);
            expect(reads.filter(read => read.model === 'Deployment' && read.action === 'findMany')).toHaveLength(1);
            expect(published.json().machine).toMatchObject({ id: childId, deploymentApp: null });
            const listRequesterMachines = () => app.inject({ method: 'GET', url: '/v1/machines',
                headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${requesterBearer}` } });
            const hidden = await listRequesterMachines();
            expect(hidden.statusCode, hidden.body).toBe(200);
            expect(hidden.json()).toContainEqual(expect.objectContaining({ id: childId, deploymentApp: null }));
            await db.projectSource.update({ where: { id: source.id }, data: {
                audience: [{ principal: { kind: 'account', accountId: requester.id }, level: 'view' }],
            } });
            const visible = await listRequesterMachines();
            expect(visible.statusCode, visible.body).toBe(200);
            expect(visible.json()).toContainEqual(expect.objectContaining({ id: childId,
                deploymentApp: { environmentId: environment.id, targetLinkId: link.id,
                    deploymentId: receipt.id, controller: enrollment.controller } }));
            await db.projectSource.update({ where: { id: source.id }, data: { audience: [] } });
            const { readDeploymentAppEnrollmentForMachineInTx } = await import('./deploymentAppEnrollment');
            const { inTx } = await import('@/storage/inTx');
            expect(await inTx(tx => readDeploymentAppEnrollmentForMachineInTx(tx, { machineId: childId })))
                .toMatchObject({ environmentId: environment.id, deploymentId: receipt.id, targetLinkId: link.id,
                    controller: enrollment.controller });
            const otherEnvironment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.id,
                createdByAccountId: custodian.id, controllerMachineId: controller.id, protection: 'nonProduction',
                purpose: 'standard', deployerMode: 'managers', ...reference } });
            const otherLink = await db.deploymentTargetLink.create({ data: { environmentId: otherEnvironment.id,
                createdByAccountId: custodian.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
                targetKind: 'ownServer', state: 'configured', ...reference } });
            const otherReceipt = await db.deployment.create({ data: { environmentId: otherEnvironment.id, targetLinkId: otherLink.id,
                requestedByAccountId: requester.id, requestKey: randomUUID(), actionOperationId: randomUUID(),
                operation: 'deploy', state: 'running', acceptedControllerMachineId: controller.id,
                acceptedControllerInstallationId: controller.installationId, ...reference } });
            const unrelatedApp = await db.machine.create({ data: { id: randomUUID(), accountId: requester.id,
                metadata: '{}', installationId: randomUUID(), deploymentAppDeploymentId: otherReceipt.id } });
            const siblingLink = await db.deploymentTargetLink.create({ data: { environmentId: environment.id,
                createdByAccountId: custodian.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
                targetKind: 'ownServer', state: 'configured', ...reference } });
            const siblingReceipt = await db.deployment.create({ data: { environmentId: environment.id, targetLinkId: siblingLink.id,
                requestedByAccountId: requester.id, requestKey: randomUUID(), actionOperationId: randomUUID(),
                operation: 'deploy', state: 'succeeded', acceptedControllerMachineId: controller.id,
                acceptedControllerInstallationId: controller.installationId, ...reference } });
            const siblingApp = await db.machine.create({ data: { id: randomUUID(), accountId: requester.id,
                metadata: '{}', installationId: randomUUID(), deploymentAppDeploymentId: siblingReceipt.id } });
            const otherEnrollment = { ...enrollment, environmentId: otherEnvironment.id, deploymentId: otherReceipt.id,
                actionOperationId: otherReceipt.actionOperationId, existingMachineId: childId };
            expect((await admit(otherEnrollment, true,
                `/v1/deployments/environments/${otherEnvironment.id}/deployments/${otherReceipt.id}/app-enrollment`)).statusCode).toBe(409);
            const rebound = await admit({ ...nextEnrollment, existingMachineId: childId }, true, nextPath);
            expect(rebound.statusCode, rebound.body).toBe(200);
            expect(rebound.json()).toMatchObject({ ok: true, machineId: childId });
            expect(await inTx(tx => readDeploymentAppEnrollmentForMachineInTx(tx, { machineId: childId })))
                .toMatchObject({ deploymentId: redeploy.id });
            await db.deployment.update({ where: { id: receipt.id }, data: { cancelRequestedAt: new Date() } });
            expect((await admit()).statusCode).toBe(409);
            // Use an unrelated Machine read: refusing the revoked Machine's own route alone
            // would not prove that the persisted full-Account terminal bearer was retired.
            const accountRead = (token: string) => app.inject({ method: 'GET', url: `/v1/machines/${controlId}`,
                headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${token}` } });
            expect((await accountRead(terminalBearer)).statusCode).toBe(200);
            expect((await accountRead(preMarkerBearer)).statusCode).toBe(200);
            const unboundPairing = nacl.box.keyPair();
            const unboundPublicKey = privacyKit.encodeBase64(unboundPairing.publicKey);
            const unboundClaimSecret = randomBytes(32).toString('base64url');
            expect((await app.inject({ method: 'POST', url: '/v1/auth/request', payload: { publicKey: unboundPublicKey,
                supportsV2: true, claimSecretHash: createHash('sha256').update(Buffer.from(unboundClaimSecret, 'base64url')).digest('base64url') } })).statusCode).toBe(200);
            expect((await admit({ ...nextEnrollment, pairingPublicKey: unboundPublicKey }, true, nextPath)).statusCode).toBe(200);
            expect((await app.inject({ method: 'POST', url: '/v1/auth/response',
                headers: { authorization: `Bearer ${requesterBearer}` }, payload: { publicKey: unboundPublicKey,
                    response: privacyKit.encodeBase64(sealTerminalProvisioningV3TokenOnlyPayload({
                        terminalEphemeralPublicKey: unboundPairing.publicKey, pairingSecret: randomBytes(32), createdAtMs: Date.now(),
                        expiresAtMs: Date.now() + 60_000, randomBytes: length => randomBytes(length) })), responseKind: 'tokenOnly' } })).statusCode).toBe(200);
            const unboundClaim = await app.inject({ method: 'POST', url: '/v1/auth/request/claim',
                payload: { publicKey: unboundPublicKey, claimSecret: unboundClaimSecret } });
            expect(unboundClaim.statusCode, unboundClaim.body).toBe(200);
            const unboundBearer = unboundClaim.json().token as string;
            expect((await accountRead(unboundBearer)).statusCode).toBe(200);
            await db.deployment.updateMany({ where: { environmentId: environment.id }, data: { state: 'succeeded' } });
            if (disposition === 'teardown') {
                const peer = await db.machine.create({ data: { id: randomUUID(), accountId: custodian.id,
                    metadata: '{}', installationId: randomUUID() } });
                const members = [controller, peer].map(machine => ({ machineId: machine.id, installationId: machine.installationId! }));
                await db.deploymentTargetLinkMachine.createMany({ data: members.map((member, position) => ({
                    targetLinkId: link.id, ...member, position, state: 'active' })) });
                const peerReceipt = await db.deployment.create({ data: { environmentId: environment.id, targetLinkId: link.id,
                    requestedByAccountId: requester.id, requestKey: randomUUID(), actionOperationId: randomUUID(),
                    operation: 'deploy', state: 'succeeded', acceptedControllerMachineId: peer.id,
                    acceptedControllerInstallationId: peer.installationId, ...reference } });
                const peerApp = await db.machine.create({ data: { id: randomUUID(), accountId: requester.id,
                    metadata: '{}', installationId: randomUUID(), deploymentAppDeploymentId: peerReceipt.id } });
                const settleTeardown = async (selected: typeof members, partial = false) => {
                    const teardown = await db.deployment.create({ data: { environmentId: environment.id, targetLinkId: link.id,
                        requestedByAccountId: custodian.id, requestKey: randomUUID(), actionOperationId: randomUUID(),
                        operation: 'teardown', state: 'running', acceptedControllerMachineId: controller.id,
                        acceptedControllerInstallationId: controller.installationId,
                        ...(partial ? { teardownProof: { admittedMachines: selected } } : {}), ...reference } });
                    const body: Omit<DeploymentTransitionInputV1, 'proof'> = { serverId: homeId,
                        environmentId: environment.id, deploymentId: teardown.id, expectedRevision: teardown.revision,
                        actionOperationId: teardown.actionOperationId, machineId: controller.id,
                        installationId: controller.installationId!, kind: 'settle', state: 'succeeded',
                        teardownProof: { targetLinkRevision: link.revision,
                            machines: selected,
                            workloadAbsent: true, retainedProviderResource: false,
                            steps: ['admit', 'settleDeploy', 'removeTarget', 'removeDomain', 'removeRelease', 'withdrawBindings', 'verify'] } };
                    const settled = await app.inject({ method: 'POST',
                        url: `/v1/deployments/environments/${environment.id}/deployments/${teardown.id}/transitions`,
                        headers: { authorization: `Bearer ${bearer}` }, payload: { ...body,
                            proof: signMachineInstallationProof({ payload: { version: 1, accountId: custodian.id,
                                machineId: controller.id, installationId: controller.installationId!, deploymentTransition: {
                                    serverId: homeId, environmentId: environment.id, deploymentId: teardown.id,
                                    actionOperationId: teardown.actionOperationId, expectedRevision: teardown.revision,
                                    requestBodyDigest: computeDeploymentTransitionRequestDigestV1(body) } }, privateKey: keys.secretKey }) } });
                    expect(settled.statusCode, settled.body).toBe(200);
                };
                await settleTeardown([members[1]!], true);
                expect((await accountRead(terminalBearer)).statusCode).toBe(200);
                expect.soft(await db.machine.findUniqueOrThrow({ where: { id: peerApp.id } })).toMatchObject({ revokedAt: expect.any(Date) });
                await settleTeardown(members);
            } else {
                const removed = await app.inject({ method: 'POST', url: `/v1/deployments/environments/${environment.id}/delete`,
                    headers: { authorization: `Bearer ${custodianPresentBearer}` }, payload: { serverId: homeId,
                        environmentId: environment.id, expectedRevision: environment.revision, requestKey: randomUUID(),
                        detachKeepRunning: true } });
                expect(removed.statusCode, removed.body).toBe(200);
            }
            reads.length = 0;
            const stopRefusalObserving = observePrismaRequests(db, { before: read => { reads.push(read); } });
            try {
                expect((await accountRead(terminalBearer)).statusCode).toBe(401);
                console.info('Revoked App credential request-boundary cost', {
                    selectorLookups: reads.filter(read => read.model === 'Machine' && read.action === 'findUnique').length,
                });
            } finally { stopRefusalObserving(); }
            expect((await accountRead(preMarkerBearer)).statusCode).toBe(401);
            expect((await accountRead(unboundBearer)).statusCode).toBe(401);
            expect((await accountRead(requesterBearer)).statusCode).toBe(200);
            expect((await accountRead(ordinaryTerminalBearer)).statusCode).toBe(200);
            await expect.poll(() => appSocket.connected).toBe(false);
            await expect.poll(() => preMarkerSocket.connected).toBe(false);
            expect(ordinarySocket.connected).toBe(true);
            await ordinarySocket.timeout(5_000).emitWithAck('ping');
            const reconnectOutcome = await connect(terminalBearer).then(() => ({ status: 'connected' }),
                (error: unknown) => ({ status: 'refused', data: (error as { data?: unknown }).data }));
            expect(reconnectOutcome).toMatchObject({ status: 'refused', data: { statusCode: 401, error: 'invalid-token' } });
            expect(await db.machine.findUniqueOrThrow({ where: { id: childId } })).toMatchObject({ revokedAt: expect.any(Date) });
            expect(await db.machine.findUniqueOrThrow({ where: { id: controlId } })).toMatchObject({ revokedAt: null });
            expect(await db.machine.findUniqueOrThrow({ where: { id: controller.id } })).toMatchObject({ revokedAt: null });
            expect(await db.machine.findUniqueOrThrow({ where: { id: unrelatedApp.id } })).toMatchObject({ revokedAt: null });
            expect(await db.machine.findUniqueOrThrow({ where: { id: siblingApp.id } }))
                .toMatchObject({ revokedAt: disposition === 'delete' ? expect.any(Date) : null });
            } finally {
                for (const socket of sockets) socket.disconnect();
                await closeSocketServer?.();
                await stopLocalMachinePresenceTimeout();
            }
        }, { authentication: 'real' });
    });
});
