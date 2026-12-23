import { randomBytes, randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { decodeBase64, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER,
    normalizePluginReleaseFactsV1, PluginManifestV2Schema, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { formatPluginWebhookEndpointIdV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { prefetchWorkspaceSyncMachines } from '@/app/auth/externalActionExecutionAuthorization';
import { resolveMachineAdmissionInTx } from '@/app/machines/machineAccess';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { readMachineDevcontainerWorkspaceSyncEndpointInTx } from './managedRows';
import { bindPresetAcquiredMachineToWebhookDeliveryInTx, readManagedWakeTargets } from './managedWake';
import { measurePostgresCreate } from './managedProjectionVolume.composed.testkit';

const homeId = `srv_${'e'.repeat(32)}`;
const pluginId = 'fixture.managed-webhook';
const version = '1.0.0';
const archiveDigest = `sha256:${'a'.repeat(64)}`;
const launch = { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} };
const resource = { contributionRef: launch.provider, schemaVersion: 1, value: {} };
const machineReads = (sql: string) => /\bFROM (?:"[^"]+"\.)?"Machine"/u.test(sql);
const managedReads = (sql: string) => /\bFROM (?:"[^"]+"\.)?"ManagedMachine"/u.test(sql);
const materializationReads = (sql: string) => /\bFROM (?:"[^"]+"\.)?"PluginMachineMaterialization"/u.test(sql);
const releaseReads = (sql: string) => /\bFROM (?:"[^"]+"\.)?"AccountPluginRelease"/u.test(sql);
const intentReads = (sql: string) => /\bFROM (?:"[^"]+"\.)?"AccountPluginIntent"/u.test(sql);

beforeAll(async () => {
    if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
        || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
        throw new Error('Use only the disposable PostgreSQL DB-contract harness');
    }
    vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', homeId);
    vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
    initDbPostgres();
    await db.$connect();
});

afterAll(async () => {
    await shutdownDbClient();
    vi.unstubAllEnvs();
});

async function createMachine(accountId: string) {
    return db.machine.create({ data: { id: randomUUID(), accountId, installationId: randomUUID(),
        metadata: encodePlainMachineStoredContent({ host: 'fixture', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier' }),
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        pluginMaterializationRevision: 1n, operationProtocolCapabilitiesRevision: 1,
        operationProtocolCapabilities: { pluginWebhookClaim: { protocolVersions: [1] } } },
        select: { id: true, installationId: true },
    });
}

async function queueWebhook(accountId: string, presetId: string, controllerMachineId?: string) {
    const executionTarget = { kind: 'managedPreset', homeId, presetId, controllerMachineId };
    const id = formatPluginWebhookEndpointIdV1(randomBytes(16));
    const route = await db.pluginWebhookRoute.create({ data: { opaqueRouteId: id,
        verifierKind: 'github_hmac_sha256_v1', routingKind: 'accountEndpoint' } });
    const endpoint = await db.pluginWebhookEndpoint.create({ data: { id, accountId, pluginId,
        routingKind: 'accountEndpoint', routeId: route.id, executionTarget,
        webhookContributionId: 'receive', handlerActionId: 'receive', sourceInstanceId: id, setupKind: 'accountEndpointV1' } });
    await db.pluginWebhookRoute.update({ where: { id: route.id }, data: { accountEndpointId: endpoint.id } });
    const now = new Date();
    return db.pluginWebhookDelivery.create({ data: { endpointId: endpoint.id, routeId: route.id, accountId,
        deliveryIdentityDigest: randomBytes(32).toString('hex'), verifierKind: route.verifierKind, executionTarget,
        targetPluginId: pluginId, targetPluginVersion: version, endpointRevision: endpoint.revision,
        endpointWebhookContributionId: 'receive', endpointHandlerActionId: 'fixture.managed-webhook.receive',
        endpointSourceInstanceId: id, payloadKind: 'plain', payload: { t: 'plain', v: { v: 1 } }, payloadBytes: 1n,
        wireVersion: 1, payloadVersion: 1,
        state: 'queued', receivedAt: now, nextAttemptAt: now, metadataDeleteAt: new Date(now.getTime() + 60_000),
    } });
}

it('opens live Workspace Sync storage once per model or consumes preloaded enrollment facts', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const guest = await createMachine(owner.id);
    const input = {
        accountServerId: homeId, machineId: guest.id, rootPath: '/workspace',
        operation: { actorAccountId: owner.id, callerAuthority: 'present_user' as const,
            rpcMethod: RPC_METHODS.DAEMON_DIRECT_TRANSFER_IMPORT_PREPARE },
    };
    const read = () => inReadSnapshot(tx => readMachineDevcontainerWorkspaceSyncEndpointInTx(tx, input));
    const expected = { custodianAccountId: owner.id, machineId: guest.id, installationId: guest.installationId };
    expect(await read()).toEqual(expected);
    const enrolled = await db.managedMachine.create({ data: {
        homeId, enrolledMachineId: guest.id, custodianAccountId: owner.id,
        admittedActionRequestId: randomUUID(), admittedInput: {}, launch, wakeOnAcceptedMessage: false,
        allocation: 'bound', creationState: 'active', resource, retention: { kind: 'until-delete' },
    } });
    const unprefetched = await measurePostgresCreate(read);
    const prefetchedMachine = (await prefetchWorkspaceSyncMachines([guest.id])).get(guest.id);
    if (!prefetchedMachine) throw new Error('Expected the prefetched guest');
    const prefetched = await measurePostgresCreate(() => inReadSnapshot(tx =>
        readMachineDevcontainerWorkspaceSyncEndpointInTx(tx, { ...input, prefetchedMachine })));

    expect(unprefetched.value).toEqual(expected);
    expect(prefetched.value).toEqual(expected);
    const counts = [unprefetched, prefetched].map(({ statements }) => ({
        machine: statements.filter(machineReads).length, managed: statements.filter(managedReads).length,
    }));
    console.info('MANAGED_WORKSPACE_STORAGE_SQL', JSON.stringify(counts));
    expect(counts[0].machine).toBeLessThanOrEqual(1);
    expect(counts[0].managed).toBeLessThanOrEqual(1);
    expect(counts[1]).toEqual({ machine: 0, managed: 0 });

    await db.managedMachine.update({ where: { id: enrolled.id }, data: { admittedInput: { enrollmentAccountId: randomUUID() } } });
    expect(await read()).toBeNull();
    await db.managedMachine.update({ where: { id: enrolled.id }, data: { admittedInput: {} } });
    await db.machine.update({ where: { id: guest.id }, data: { revokedAt: new Date() } });
    expect(await read()).toBeNull();
});

it('binds the first current exact-version webhook materialization as rejected candidates grow', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const guest = await createMachine(owner.id);
    const presetId = randomUUID();
    const [first, second] = [await queueWebhook(owner.id, presetId), await queueWebhook(owner.id, presetId)];
    const managed = await db.managedMachine.create({ data: {
        homeId, enrolledMachineId: guest.id, custodianAccountId: owner.id, presetId,
        admittedActionRequestId: first.id, admittedInput: {}, launch, wakeOnAcceptedMessage: false,
        allocation: 'bound', creationState: 'active', resource, retention: { kind: 'until-delete' },
    } });
    const differentVersion = '2.0.0';
    for (const candidateVersion of [version, differentVersion]) {
        const manifest = PluginManifestV2Schema.parse({ schemaVersion: 2, id: pluginId, version: candidateVersion,
            displayName: 'Fixture Webhook', description: 'Webhook availability test fixture',
            engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 } });
        const release = normalizePluginReleaseFactsV1({ ref: { pluginId, version: candidateVersion },
            normalizedManifest: manifest, archiveDigestSha256: archiveDigest, collectionContracts: [], uiSlots: [],
            packageAssetArchive: { archiveDigestSha256: archiveDigest, resources: [] } });
        await db.accountPluginRelease.create({ data: { accountId: owner.id, pluginId, version: candidateVersion,
            archiveDigestSha256: release.archiveDigestSha256, normalizedManifest: release.normalizedManifest,
            collectionContracts: [], uiSlots: [], packageAssetArchive: release.packageAssetArchive } });
    }
    const add = (materializationId: string, opts: { digest?: string; version?: string; portableRelease?: boolean } = {}) =>
        db.pluginMachineMaterialization.create({ data: { accountId: owner.id, serverIdentityId: homeId,
            machineId: guest.id, materializationId, pluginId, version: opts.version ?? version,
            sourceClass: opts.portableRelease === false ? 'bundledFirstParty' : 'registryPackage',
            portableRelease: opts.portableRelease ?? true, archiveDigestSha256: opts.digest ?? archiveDigest,
            uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: new Date() } });
    await add('a-other-release', { version: differentVersion });
    await add('b-nonportable-without-intent', { portableRelease: false });
    await add('c-mismatched-package', { digest: `sha256:${'b'.repeat(64)}` });
    await add('z-later');
    await add('y-first');

    const bind = (deliveryId: string) => measurePostgresCreate(() => inTx(tx => bindPresetAcquiredMachineToWebhookDeliveryInTx(tx, {
        custodianAccountId: owner.id, homeId, presetId, deliveryId, enrolledMachineId: guest.id, managedId: managed.id,
    })));
    const small = await bind(first.id);
    await db.managedMachine.update({ where: { id: managed.id }, data: { admittedActionRequestId: second.id } });
    for (let index = 0; index < 8; index++) {
        await add(`d-rejected-${index}`, { digest: `sha256:${'c'.repeat(64)}` });
    }
    const large = await bind(second.id);
    expect(small.value).toEqual({ bound: true });
    expect(large.value).toEqual({ bound: true });
    const selection = await db.pluginWebhookDelivery.findMany({ where: { id: { in: [first.id, second.id] } },
        select: { targetMaterializationId: true, targetMachineInstallationId: true } });
    expect(selection).toEqual(Array(2).fill({ targetMaterializationId: 'y-first', targetMachineInstallationId: guest.installationId }));
    const counts = [small, large].map(({ statements }) => ({
        installations: statements.filter(sql => machineReads(sql) && sql.includes('"pluginMaterializationRevision"')).length,
        candidates: statements.filter(materializationReads).length,
        points: statements.filter(sql => materializationReads(sql) && /\bWHERE\b.*"materializationId"\s*=\s*\$/su.test(sql)).length,
        releases: statements.filter(releaseReads).length,
        intents: statements.filter(intentReads).length,
    }));
    console.info('MANAGED_WEBHOOK_BIND_SQL', JSON.stringify(counts));
    expect(counts).toEqual(Array(2).fill({ installations: 1, candidates: 1, points: 0, releases: 1, intents: 1 }));
    const retired = await queueWebhook(owner.id, presetId);
    await db.managedMachine.update({ where: { id: managed.id }, data: { admittedActionRequestId: retired.id } });
    await db.machine.update({ where: { id: guest.id }, data: { operationProtocolCapabilities: {} } });
    expect((await bind(retired.id)).value).toEqual({ bound: false });
});

it('shares a controller opening across Accounts while selecting only their eligible preset work', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const controller = await createMachine(owner.id);
    const presetId = randomUUID();
    const request = { homeId, controller: { machineId: controller.id, installationId: controller.installationId! } };
    const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
        ...createAutomationWorkflowRecipeFixture({ templateVersion: 2, directory: '/workspace', prompt: 'Check the fixture' }),
        presetTarget: { homeId, presetId, controllerMachineId: controller.id },
    });
    if (recipe.kind !== 'available') throw new Error('Expected a preset Automation workflow recipe');
    const stage = async (accountId: string) => {
        const automation = await db.automation.create({ data: { accountId, name: 'Fixture', templateVersion: 2,
            templateCiphertext: recipe.serialized } });
        const now = new Date();
        const run = await db.automationRun.create({ data: { accountId, linkedAccountId: accountId, automationId: automation.id, causeKind: 'manual', causeOccurredAt: now, scheduledAt: now, dueAt: now } });
        const delivery = await queueWebhook(accountId, presetId, controller.id);
        return [run.id, delivery.id];
    };
    const allowed = await stage(owner.id);
    const census = () => measurePostgresCreate(() => readManagedWakeTargets({ actorAccountId: owner.id, request }));
    const small = await census();
    for (const level of ['admin', 'admin', 'view'] as const) {
        const recipient = await db.account.create({ data: { encryptionMode: 'plain' } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { machineId: controller.id, actorAccountId: owner.id,
            principal: { kind: 'account', accountId: recipient.id }, level }))).toMatchObject({ kind: 'saved' });
        const point = await inReadSnapshot(tx => resolveMachineAdmissionInTx(tx, {
            actorAccountId: recipient.id, machineId: controller.id, requiredRole: 'manage', requireOnline: false,
        }));
        expect(point).toMatchObject(level === 'admin'
            ? { kind: 'admitted', actorAccountId: recipient.id, installationId: controller.installationId, role: 'manage' }
            : { kind: 'denied', code: 'access_denied' });
        const jobs = await stage(recipient.id);
        if (level === 'admin') allowed.push(...jobs);
    }
    const large = await census();
    const requests = (wake: typeof small.value) => wake.presetAcquisitions?.map(row => 'runId' in row ? row.runId : row.requestId).sort();
    expect(requests(small.value)).toEqual(allowed.slice(0, 2).sort());
    expect(requests(large.value)).toEqual(allowed.sort());

    // Count the common Machine access row separately from its controller custody and audience reads.
    const counts = [small, large].map(({ statements }) => statements.filter(sql => machineReads(sql)
        && (sql.includes('"operationProtocolCapabilitiesRevision"') && sql.includes('"dataEncryptionKey"')
            || sql.includes('SELECT m.*,') && sql.includes('JOIN "Account"'))).length);
    console.info('MANAGED_PRESET_CONTROLLER_SQL', JSON.stringify(counts));
    expect(counts).toEqual([1, 1]);
    const ownerKeys = tweetnacl.box.keyPair();
    await db.account.update({ where: { id: owner.id }, data: {
        ...createSignedAccountContentBinding(ownerKeys.publicKey), encryptionMode: 'e2ee',
    } });
    await db.machine.update({ where: { id: controller.id }, data: {
        metadata: 'encrypted metadata', dataEncryptionKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
            purpose: 'machine',
            suite: 'legacy',
            dataKey: tweetnacl.randomBytes(32), recipientPublicKey: ownerKeys.publicKey, randomBytes: tweetnacl.randomBytes,
        })),
    } });
    const locked = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } });
    expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { machineId: controller.id, actorAccountId: owner.id,
        principal: { kind: 'account', accountId: locked.id }, level: 'admin' }))).toMatchObject({ kind: 'saved' });
    await stage(locked.id);
    expect(await inReadSnapshot(tx => resolveMachineAdmissionInTx(tx, {
        actorAccountId: locked.id, machineId: controller.id, requiredRole: 'manage', requireOnline: false,
    }))).toMatchObject({ kind: 'denied', code: 'recipient_key_pending' });
    expect(requests((await census()).value)).toEqual(requests(small.value));

    await db.machine.update({ where: { id: controller.id }, data: { installationId: randomUUID() } });
    await expect(readManagedWakeTargets({ actorAccountId: owner.id, request })).rejects.toMatchObject({ code: 'controller_retired' });
});
