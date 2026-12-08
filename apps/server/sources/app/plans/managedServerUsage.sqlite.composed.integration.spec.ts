import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { AccountPlanResponseV1Schema, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { computeMachineRepairSetupReceiptDigestV1 } from '@happier-dev/protocol/machines/managed/repairCredentialV1';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { registerAccountPlanRoute } from './registerAccountPlanRoute';
import { decryptString } from '@/modules/encrypt';

import { countAccountManagedServersInTx, setManagedServerEnrollmentInTx } from './accountPlanEntitlement';

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'managed-server-usage-', initEncrypt: true });
}, 120_000);

afterAll(async () => { await harness?.close(); });

it('toggles enrollment through its Machine Action with the configured slot limit and price', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const outsider = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const machines = Array.from({ length: 4 }, () => randomUUID());
    const first = machines[0]!;
    const fourth = machines[3]!;
    const homeId = `srv_${'e'.repeat(32)}`;
    vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', homeId);
    vi.stubEnv('HAPPIER_CANONICAL_SERVER_URL', 'https://api.happier.dev');
    await db.machine.createMany({ data: machines.map(id => ({ id, accountId: owner.id, metadata: '{}', active: true })) });
    const installed = tweetnacl.sign.keyPair();
    const installationId = randomUUID();
    await db.machine.update({ where: { id: first }, data: { installationId,
        installationPublicKey: Buffer.from(installed.publicKey) } });
    const controller = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, active: true,
        installationId: randomUUID(), installationPublicKey: Buffer.alloc(32, 1),
        dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier' }),
    } });
    await db.managedMachine.create({ data: {
        homeId, custodianAccountId: owner.id, controllerMachineId: controller.id,
        controllerInstallationId: controller.installationId!, enrolledMachineId: first,
        admittedActionRequestId: randomUUID(), admittedInput: {}, allocation: 'bound', creationState: 'active', desired: 'stop',
        launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Server', choices: {} },
        resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
        wakeOnAcceptedMessage: false, retention: { kind: 'until-delete' }, observation: { observedAt: 1, availability: 'present', power: 'stopped', storage: 'retained' },
    } });
    const plan = 'enrollment-pro';
    const pricePreview = { amountMinor: 400, currency: 'usd', interval: 'month', unitsPerPack: 1 };
    vi.stubEnv('HAPPIER_PLANS__CONFIG', JSON.stringify({
        v: 1, graceDays: 0, supporter: null, teams: null,
        plans: [{ id: plan, name: 'Pro · Always-On', prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }],
            limits: { sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null, pinnedSessions: null,
                artifactStorageBytes: null, includedManagedServers: 3, includedServerMonitors: 25 } }],
        alwaysOn: { planId: plan, managedServers: { polarProductId: randomUUID(), amountMinor: pricePreview.amountMinor },
            serverMonitors: { polarProductId: randomUUID(), amountMinor: 500 } },
    }));
    try {
        await withAuthenticatedTestApp(app => {
            machinesRoutes(app);
            registerAccountPlanRoute(app);
        }, async app => {
            const readPlan = async (accountId = owner.id) => {
                const response = await app.inject({ url: '/v1/account/plan', headers: { 'x-test-user-id': accountId } });
                expect(response.statusCode, response.body).toBe(200);
                return AccountPlanResponseV1Schema.parse(response.json());
            };
            const expectEnrollments = async (expected: readonly { machineId: string; canControlPower: boolean }[]) => {
                const plan = await readPlan();
                expect(plan.offers?.alwaysOn?.managedServers).toMatchObject({
                    active: expected.length, repairAccessSupported: true,
                    enrolledMachines: expect.arrayContaining(expected.map(entry => expect.objectContaining(entry))),
                });
                expect(plan.usage.managedServers).toBe(expected.length);
                expect(plan.offers?.alwaysOn?.managedServers.enrolledMachines).toHaveLength(expected.length);
            };
            await expectEnrollments([]);
            const set = (machineId: string, enabled: boolean, accountId = owner.id,
                termsAcceptance?: { version: '2026-12-06' }, requestRepairAccess = false) => app.inject({
                method: 'POST', url: '/v1/machines/always-on/enrollment/set',
                headers: { 'x-test-user-id': accountId }, payload: { machineId, enabled,
                    ...(requestRepairAccess ? { requestRepairAccess: true } : {}),
                    ...(termsAcceptance ? { termsAcceptance } : {}) },
            });
            expect((await set(first, true, outsider.id)).statusCode).toBe(404);
            const free = await set(first, true);
            expect(free.statusCode, free.body).toBe(409);
            expect(free.json()).toMatchObject({ error: 'managed_server_limit', included: 0, current: 0, pricePreview });
            await db.account.update({ where: { id: owner.id }, data: { plan } });
            const missingTerms = await set(first, true);
            expect(missingTerms.statusCode).toBe(403);
            expect(missingTerms.json()).toEqual({ ok: false, error: 'terms_acceptance_required' });
            await expectEnrollments([]);
            let repairPublicKey = '';
            for (const machineId of machines.slice(0, 3)) {
                const enabled = await set(machineId, true, owner.id,
                    machineId === first ? { version: '2026-12-06' } : undefined, machineId === first);
                expect(enabled.statusCode, enabled.body).toBe(200);
                expect(enabled.json()).toEqual({ ok: true, machineId, enabled: true, canControlPower: false,
                    ...(machineId === first ? { repairPublicKey: expect.stringMatching(/^ssh-ed25519 /u) } : {}) });
                if (machineId === first) repairPublicKey = enabled.json().repairPublicKey;
            }
            expect(await db.machineRepairCredential.count()).toBe(1);
            expect((await readPlan()).offers?.alwaysOn?.managedServers.enrolledMachines?.find(entry => entry.machineId === machines[1])
                ?.repairSetupStatus).toBeUndefined();
            const pending = await db.machineRepairCredential.findUniqueOrThrow({ where: { machineId: first } });
            expect(pending.activatedAt).toBeNull();
            expect((await readPlan()).offers?.alwaysOn?.managedServers.enrolledMachines?.find(entry => entry.machineId === first)
                ?.repairSetupStatus).toBe('needs_setup');
            expect(pending.encryptedPrivateKey).not.toEqual(Buffer.from(repairPublicKey));
            expect(decryptString(['machine-repair', first], pending.encryptedPrivateKey)).toContain('OPENSSH PRIVATE KEY');
            const receiptBody = { machineId: first, installationId, publicKey: repairPublicKey,
                address: 'server.example', port: 2202,
                hostKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h' };
            const proof = signMachineInstallationProof({ privateKey: installed.secretKey, payload: {
                version: 1, machineId: first, installationId, accountId: owner.id,
                machineRepairSetup: { requestBodyDigest: computeMachineRepairSetupReceiptDigestV1(receiptBody) },
            } });
            const sendReceipt = (payload: unknown, accountId = owner.id) => app.inject({ method: 'POST',
                url: `/v1/machines/${first}/repair/setup-receipt`, headers: { 'x-test-user-id': accountId }, payload });
            expect((await sendReceipt({ ...receiptBody, address: 'attacker.example', proof })).statusCode).toBe(403);
            expect((await sendReceipt({ ...receiptBody, proof }, outsider.id)).statusCode).toBe(403);
            expect((await sendReceipt({ ...receiptBody, proof })).statusCode).toBe(200);
            expect(await db.machineRepairCredential.findUniqueOrThrow({ where: { machineId: first } })).toMatchObject({
                installationId, address: 'server.example', port: 2202, hostKey: receiptBody.hostKey,
                activatedAt: expect.any(Date),
            });
            expect((await readPlan()).offers?.alwaysOn?.managedServers.enrolledMachines?.find(entry => entry.machineId === first)
                ?.repairSetupStatus).toBe('ready');
            expect(await db.accountLegalAcceptance.findMany({ where: { accountId: owner.id } })).toEqual([
                expect.objectContaining({ termsVersion: '2026-12-06', context: 'always_on', acceptedAt: expect.any(Date) }),
            ]);
            await expectEnrollments(machines.slice(0, 3).map(machineId => ({ machineId, canControlPower: false })));
            const { fixture } = await import('../../../../cli/src/plugins/runtime/invocation/actions/managedCustody.testkit');
            const provisioner = fixture().manifest.contributes?.machineProvisioners?.[0];
            if (!provisioner?.actions.power) throw new Error('Expected the native power fixture');
            await db.managedMachine.updateMany({ where: { enrolledMachineId: first }, data: {
                admittedInput: { acquireProvisioner: { provisioner, accountAcquire: false } },
            } });
            await expectEnrollments([{ machineId: first, canControlPower: true },
                ...machines.slice(1, 3).map(machineId => ({ machineId, canControlPower: false }))]);
            expect((await readPlan(outsider.id)).offers?.alwaysOn?.managedServers.enrolledMachines).toEqual([]);
            const full = await set(fourth, true);
            expect(full.statusCode, full.body).toBe(409);
            expect(full.json()).toMatchObject({ error: 'managed_server_limit', included: 3, current: 3, pricePreview });
            expect((await set(first, false)).json()).toMatchObject({ ok: true, enabled: false });
            expect(await db.machineRepairCredential.count({ where: { machineId: first } })).toBe(1);
            const reenabled = await set(first, true, owner.id, undefined, true);
            expect(reenabled.statusCode, reenabled.body).toBe(200);
            expect(reenabled.json()).toEqual({ ok: true, machineId: first, enabled: true, canControlPower: true });
            expect((await db.machineRepairCredential.findUniqueOrThrow({ where: { machineId: first } })).publicKey)
                .toBe(repairPublicKey);
            expect((await readPlan()).offers?.alwaysOn?.managedServers.enrolledMachines?.find(entry => entry.machineId === first)
                ?.repairSetupStatus).toBe('ready');
            expect((await set(first, false)).statusCode).toBe(200);
            expect((await set(fourth, true)).json()).toMatchObject({ ok: true, enabled: true });
            expect(await inTx(tx => countAccountManagedServersInTx(tx, owner.id))).toBe(3);
            await expectEnrollments(machines.slice(1).map(machineId => ({ machineId, canControlPower: false })));
            for (const machineId of machines.slice(1)) expect((await set(machineId, false)).statusCode).toBe(200);
            expect(await inTx(tx => countAccountManagedServersInTx(tx, owner.id))).toBe(0);
            await expectEnrollments([]);
            expect(await db.machine.count({ where: { accountId: owner.id, active: true } })).toBe(5);
        });
    } finally { vi.unstubAllEnvs(); }
});

it('counts active Machine enrollments independently of coding, manual and API-only deployments', async () => {
    const account = await db.account.create({ data: { publicKey: randomUUID(), plan: 'always-on' } });
    const codingIds = Array.from({ length: 4 }, () => randomUUID());
    const sandboxIds = Array.from({ length: 5 }, () => randomUUID());
    const servers = [randomUUID(), randomUUID(), randomUUID()];
    await db.machine.createMany({ data: [...codingIds, ...sandboxIds, ...servers].map((id) => ({
        id, accountId: account.id, metadata: '{}',
        kind: sandboxIds.includes(id) ? 'ephemeral_session_runner' : 'persistent',
    })) });

    const count = () => inTx(tx => countAccountManagedServersInTx(tx, account.id));
    const setEnrollment = (machineIds: readonly string[], enabled = true) => inTx(tx =>
        setManagedServerEnrollmentInTx(tx, account.id, { machineIds, enabled }));
    expect(await count()).toBe(0);

    const project = await db.projectSource.create({ data: { createdByAccountId: account.id, name: 'Usage fixture', audience: {}, attachments: [] } });
    const content = await db.artifact.create({ data: { id: randomUUID(), accountId: account.id,
        header: Buffer.from('{}'), body: Buffer.from('{}'), dataEncryptionKey: Buffer.alloc(0) } });
    const revision = { contentArtifactId: content.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
    async function place(machineId: string | null) {
        const environment = await db.deploymentEnvironment.create({ data: {
            ...revision, projectSourceId: project.id, createdByAccountId: account.id, controllerMachineId: codingIds[3]!,
            deployerMode: 'managers', protection: 'nonProduction', purpose: 'standard',
        } });
        const target = await db.deploymentTargetLink.create({ data: {
            ...revision, environmentId: environment.id, createdByAccountId: account.id, role: 'runtime',
            sourceKind: machineId === null ? 'plugin' : 'host',
            ...(machineId === null ? { pluginId: 'example.cloud', contributionLocalId: 'deploy', targetKind: 'apiOnly' } : {
                hostTargetId: 'own-server', targetKind: 'ownServer',
                machines: { create: { machineId, position: 0, installationId: randomUUID(), state: 'active' } },
            }), state: 'configured',
        } });
        await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: target.id } });
        return environment.id;
    }
    await place(codingIds[0]!);
    await place(null);
    expect(await count()).toBe(0);
    await place(servers[0]!);
    await place(servers[0]!);
    const secondServerEnvironment = await place(servers[1]!);
    expect(await count()).toBe(0);
    await expect(setEnrollment([sandboxIds[0]!])).resolves.toEqual({ ok: false, error: 'deployment_access_denied' });
    await expect(setEnrollment([servers[0]!, servers[0]!, servers[1]!])).resolves.toBeNull();
    await expect(setEnrollment([servers[0]!])).resolves.toBeNull();
    expect(await count()).toBe(2);
    await expect(inTx(tx => countAccountManagedServersInTx(tx, account.id, [servers[0]!, servers[2]!])))
        .resolves.toEqual({ current: 2, projected: 3 });
    await db.deploymentEnvironment.update({ where: { id: secondServerEnvironment }, data: { deletedAt: new Date() } });
    expect(await count()).toBe(2);
    await expect(setEnrollment([servers[1]!], false)).resolves.toBeNull();
    expect(await count()).toBe(1);
    await db.machine.update({ where: { id: servers[0]! }, data: { revokedAt: new Date() } });
    expect(await count()).toBe(0);
});
