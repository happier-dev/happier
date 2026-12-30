import { randomBytes, randomUUID } from 'node:crypto';
import fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SavedSecretResourceStoredContentV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { HOSTED_SANDBOX_DELETE_AFTER_MS } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { MANAGED_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { digestManagedControllerPresetContentV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import {
    replaceManagedMachinePresetLaunchNameV1,
    sealManagedMachinePresetContentV1,
} from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';

import {
    readArmedWorkflowStartForRunInTx,
    withdrawQueuedArmedWorkflowStartsInTx,
} from '@/app/automations/automationArmingGrant';
import { cancelAutomationRun } from '@/app/automations/automationRunService';
import { readSavedSecretAudienceRecipientEnvelopeCensusInTx } from '@/app/encryption/savedSecretRecipientEnvelopeCensus';
import { registerAccountErasureRoute } from '@/app/api/routes/auth/registerAccountErasureRoute';
import { homeGovernanceRoutes } from '@/app/api/routes/home/homeGovernanceRoutes';
import { startSocket } from '@/app/api/socket';
import type { Fastify as AppFastify } from '@/app/api/types';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { auth } from '@/app/auth/auth';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';
import { deleteAccountForErasure, finishPendingAccountErasures } from '@/app/plugins/data/accountDataErase';
import { startAccountErasureTestProcess } from '@/app/plugins/data/accountErasureProcess.testkit';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAccountSignInInTx } from '@/app/auth/accountSignIns';
import { SERVER_IDENTITY_CACHE_KEY } from '@/app/serverIdentity/serverIdentity';
import { prismaRuntime } from '@/storage/prisma';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import {
    destroyHostedPresetMachine,
    listHostedManagedMachineIdsForAccountInTx,
    reconcileMayExistHostedPresetOrphan,
    sealHostedTeardownCopyDataKey,
    settleGoneHostedMachine,
} from './hostedMachineCleanup';
import * as publicFiles from '@/storage/blob/files';
import { sealMadeComputerCredential } from './madeComputerCredential';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { ManagedResourceDispositionV1 } from '@happier-dev/protocol/machines/managed/managedDependencyV1';
import { deleteQualifiedConnectedServiceCredential, mutateQualifiedConnectedServiceCredential } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { admitManagedControl, reportManagedAcquire, submitManagedAcquire } from './managedMutations';
import { ManagedMachineError, readManagedAcquisitionIdentity, readManagedAdmissionState, readStoredOpaquePresetLaunch, storeOpaquePresetLaunch } from './managedRows';
import { startHostedPresetWorker } from '@/app/workers/hostedPresetWorker';
import { isManagedHomeOwnedControlV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';

const homeId = 'srv_hosted_cleanup_test_home_001';
const initialEnv = snapshotEnv();
let harness: LightSqliteHarness | undefined;

beforeEach(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'hosted-machine-cleanup-',
        initEncrypt: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: homeId },
    });
}, 120_000);

afterEach(async () => {
    try {
        await harness?.close();
    } finally {
        restoreEnv(initialEnv);
    }
});

async function createManagedRow(overrides: Partial<Parameters<typeof db.managedMachine.create>[0]['data']> & {
    custodianAccountId: string;
}) {
    return await db.managedMachine.create({
        data: {
            homeId,
            controllerMachineId: null,
            controllerInstallationId: null,
            admittedActionRequestId: randomUUID(),
            admittedInput: { v: 1 },
            launch: {},
            retention: { kind: 'until-delete' },
            wakeOnAcceptedMessage: true,
            presetId: randomUUID(),
            presetRevision: 1,
            presetConfigurationRevision: 1,
            presetSetupRevision: 1,
            allocation: 'bound',
            bootstrapCredentialRef: { kind: 'shared_resource', resourceId: randomUUID(), resourceRevision: 1 },
            ...overrides,
        },
    });
}

it('lists only current-Home hosted managed Machine IDs eligible for automatic erasure', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const otherAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
    const controller = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}' } });

    const eligible = await createManagedRow({ custodianAccountId: account.id });
    await createManagedRow({ custodianAccountId: account.id, homeId: 'srv_other_home_00000000000000002' });
    await createManagedRow({
        custodianAccountId: account.id,
        controllerMachineId: controller.id,
        controllerInstallationId: randomUUID(),
    });
    await createManagedRow({ custodianAccountId: account.id, presetId: null });
    await createManagedRow({ custodianAccountId: account.id, allocation: 'confirmed-absent' });
    await createManagedRow({ custodianAccountId: account.id, bootstrapCredentialRef: { kind: 'inline' } });
    await createManagedRow({ custodianAccountId: otherAccount.id });

    const env = { HAPPIER_SERVER_IDENTITY_ID: homeId };
    const listed = await inTx(tx => listHostedManagedMachineIdsForAccountInTx(tx, account.id, env));
    expect(listed).toEqual([eligible.id]);
    // A Home without an identity knows none of them as its own.
    await db.simpleCache.delete({ where: { key: SERVER_IDENTITY_CACHE_KEY } });
    expect(await inTx(tx => listHostedManagedMachineIdsForAccountInTx(tx, account.id, {}))).toEqual([]);
});

async function createEncryptedHostedCleanupFixture(input: Readonly<{
    sandboxId: string;
    allocation?: 'bound' | 'may-exist';
    unsubmitted?: true;
    secretOwnerAccountId?: string;
    hostedLifecycle?: Readonly<{
        state: 'running' | 'stopped';
        stoppedAt?: number;
        deleteAt: number | null;
    }>;
    /** Made with the key of an account the person connected, which the Home holds on the computer's row. */
    connectedKey?: string;
}>) {
    const { accountId, currentRecipient } = await createRotatedE2eeAccount();
    const connected = input.connectedKey === undefined ? undefined : await connectE2bAccount(accountId);
    const account = await db.account.findUniqueOrThrow({ where: { id: accountId } });
    const secretResourceId = randomUUID();
    const secretOwnerAccountId = input.secretOwnerAccountId ?? account.id;
    await db.savedSecretResource.create({
        data: {
            id: secretResourceId,
            ownerAccountId: secretOwnerAccountId,
            ...(input.secretOwnerAccountId ? { accountGrants: { create: {
                accountId: account.id, createdByAccountId: secretOwnerAccountId,
            } } } : {}),
            displayName: 'E2B Hosted Key',
            kind: 'token',
            encryptionMode: 'plain',
            revision: 1,
            storedContent: encodeSensitiveContentForAtRestStorage({
                contentMode: 'plain',
                keyPath: ['storage', 'saved_secret_resource', secretResourceId, 'v1'],
                contentSchema: SavedSecretResourceStoredContentV1Schema,
                content: {
                    t: 'plain',
                    v: {
                        ...(connected ? { v: 3, source: { kind: 'qualified-connected-account', ref: connected.ref } } : { v: 1, value: 'e2b-test-secret-key' }),
                        name: 'E2B Hosted Key',
                        kind: 'token',
                        hostedWorkerConsents: [
                            { service: 'always_on', purpose: 'cloud_machine_wake' },
                        ],
                    },
                },
            }),
        },
    });

    const presetId = randomUUID();
    const managedId = randomUUID();
    const copyDataKey = new Uint8Array(randomBytes(32));
    const launch = {
        provider: { pluginId: 'happier.machine.e2b', localId: 'sandbox' },
        schemaVersion: 1 as const,
        name: 'Scoped Copy E2B Sandbox',
        choices: { templateId: 'base', timeoutSeconds: 300 },
    };
    const census = await inTx(tx => readSavedSecretAudienceRecipientEnvelopeCensusInTx(tx, {
        ownerAccountId: account.id, accountIds: [], teamIds: [], groupIds: [], envelopes: [],
    }));
    const authored = await sealManagedMachinePresetContentV1({
        homeId,
        presetId,
        mode: 'e2ee',
        copyDataKey,
        randomBytes,
        recipientCensus: census.recipients,
        actor: { accountId: account.id, readXWingPublicKey: async () => currentRecipient.publicKey },
        content: {
            v: 1,
            name: 'Scoped Copy E2B Sandbox',
            launch,
        },
    });
    const boundContent = input.allocation === 'may-exist'
        ? authored.content
        : replaceManagedMachinePresetLaunchNameV1({
            presetId,
            mode: 'e2ee',
            content: authored.content,
            dataKey: copyDataKey,
            launchName: launch.name,
            randomBytes: n => new Uint8Array(randomBytes(n)),
            nativeResult: {
                kind: 'bound',
                resource: {
                    origin: 'created',
                    contributionRef: { pluginId: 'happier.machine.e2b', localId: 'sandbox' },
                    schemaVersion: 1,
                    value: { sandboxId: input.sandboxId, managedId, timeoutSeconds: 300 },
                },
            },
        });
    if (!boundContent) throw new Error('Expected bound encrypted preset content');
    const sealed = { content: boundContent, recipients: authored.recipients };
    const admittedActionRequestId = randomUUID();
    const hostedTeardownCopyDataKeySealed = sealHostedTeardownCopyDataKey(
        { homeId, custodianAccountId: account.id, id: managedId, admittedActionRequestId },
        copyDataKey,
    );
    const row = await db.managedMachine.create({
        data: {
            id: managedId,
            homeId,
            custodianAccountId: account.id,
            controllerMachineId: null,
            controllerInstallationId: null,
            admittedActionRequestId,
            admittedInput: {
                hostedTeardownCopyDataKeySealed,
                ...(connected ? { hostedWakeCredentialSealed: sealMadeComputerCredential(
                    { homeId, custodianAccountId: account.id, id: managedId, admittedActionRequestId },
                    { ref: connected.ref, credentialRevision: connected.credentialRevision, token: input.connectedKey! }) } : {}),
                ...(input.hostedLifecycle ? { hostedLifecycle: input.hostedLifecycle } : {}),
            },
            launch: storeOpaquePresetLaunch({
                contentEncryptionMode: 'e2ee',
                content: sealed.content,
                recipients: sealed.recipients,
            }),
            retention: { kind: 'until-delete' },
            wakeOnAcceptedMessage: false,
            presetId,
            presetRevision: 1,
            presetConfigurationRevision: 1,
            presetSetupRevision: 1,
            allocation: input.unsubmitted ? 'unsubmitted' : input.allocation ?? 'bound',
            bootstrapCredentialRef: { kind: 'shared_resource', resourceId: secretResourceId, resourceRevision: 1 },
        },
    });
    return { account, presetId, copyDataKey, row, secretResourceId, connected };
}

/** What the person's own device sends: the Home can't read it. */
async function sealedOnDevice(accountId: string) {
    const { accountScopedWriteV2At } = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { accountScopedWriteV2At: true } });
    return { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: accountScopedWriteV2At?.getTime() ?? null }),
        kind: 'connected_service_credential', material: { type: 'dataKey', machineKey: randomBytes(32), contentRoot: randomBytes(32) },
        payload: { kind: 'token' }, randomBytes: length => new Uint8Array(randomBytes(length)),
    }) };
}

async function connectE2bAccount(accountId: string) {
    const ref = { service: { pluginId: 'happier.machine.e2b', localId: 'e2b-account' }, accountId: 'e2b-login' };
    const written = await mutateQualifiedConnectedServiceCredential({ accountId, ref, expectedCredentialRevision: null, authenticationModeId: 'api-key',
        content: await sealedOnDevice(accountId), metadata: { scopes: [] } });
    if (written.status !== 'written') throw new Error(`Expected a connected E2B account, got ${written.status}`);
    return { ref, credentialRevision: written.credentialRevision };
}

function createFakeE2bDeleteFetch(options: Readonly<{
    refuseDelete?: () => boolean;
    deletedIds: string[];
    managedIdBySandboxId: ReadonlyMap<string, string>;
}>): typeof fetch {
    return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const location = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (location.origin === 'https://api.e2b.app' && location.pathname === '/v2/sandboxes' && method === 'GET') {
            if (options.refuseDelete?.()) {
                return new Response(JSON.stringify({ message: 'provider unreachable' }), { status: 503 });
            }
            const remaining = [...options.managedIdBySandboxId.entries()]
                .filter(([id]) => !options.deletedIds.includes(id))
                .map(([sandboxID, managedId]) => ({ sandboxID, metadata: { 'happier-managed-id': managedId } }));
            return Response.json(remaining);
        }
        const match = /^\/(?:v2\/)?sandboxes\/([^/]+)$/.exec(location.pathname);
        if (location.origin !== 'https://api.e2b.app' || !match) return new Response(JSON.stringify({ error: 'unexpected' }), { status: 404 });
        const sandboxId = match[1]!;
        if (options.refuseDelete?.()) {
            return new Response(JSON.stringify({ message: 'provider unreachable' }), { status: 503 });
        }
        if (method === 'DELETE') {
            options.deletedIds.push(sandboxId);
            return new Response(null, { status: 204 });
        }
        if (method === 'GET') {
            const isDeleted = options.deletedIds.includes(sandboxId);
            return new Response(JSON.stringify(isDeleted
                ? { message: 'not found' }
                : {
                    sandboxID: sandboxId,
                    state: 'running',
                    endAt: new Date(Date.now() + 300_000).toISOString(),
                    envdAccessToken: 'guest-token',
                    metadata: { 'happier-managed-id': options.managedIdBySandboxId.get(sandboxId) ?? '' },
                }), {
                status: isDeleted ? 404 : 200,
                headers: { 'content-type': 'application/json' },
            });
        }
        return new Response(null, { status: 405 });
    }) as typeof fetch;
}

it('Proof 1: opt-out revokes start authority immediately while the held copyDataKey still completes teardown', async () => {
    const sandboxId = 'sbx-scoped-copy-proof-1';
    const { account, presetId, copyDataKey, row } = await createEncryptedHostedCleanupFixture({ sandboxId });

    // Zero plaintext teardown handle outside the encrypted snapshot.
    expect(row.resource).toBeNull();
    expect(JSON.stringify(row)).not.toContain(sandboxId);

    // Arm a hosted-escrow Automation and queue a Run for this Account.
    const automation = await db.automation.create({
        data: {
            accountId: account.id,
            name: 'Hosted Escrow Workflow',
            enabled: true,
            templateVersion: 1,
            templateCiphertext: '{}',
            armedWorkflowGrant: {
                v: 1,
                issuerMode: 'hosted_escrow',
                homeId,
                accountId: account.id,
                automationId: 'auto-placeholder',
                templateVersion: 1,
                armingGrantId: randomUUID(),
            },
        },
    });
    const queuedRun = await db.automationRun.create({
        data: {
            automationId: automation.id,
            accountId: account.id, linkedAccountId: account.id,
            state: 'queued',
            attempt: 0,
            workflowCustodyState: 'pending',
            dueAt: new Date(),
            scheduledAt: new Date(),
            causeKind: 'manual',
            causeOccurredAt: new Date(),
            occurrenceKey: randomUUID(),
            admittedPresetPlacement: { kind: 'hosted', homeId, presetId, templateVersion: 1 },
        },
    });

    // Revoke start authority via arm withdrawal + opt-out: armed grant is cleared and queued start is immediately blocked.
    await inTx(async tx => {
        await withdrawQueuedArmedWorkflowStartsInTx(tx, {
            accountId: account.id,
            automationId: automation.id,
            now: new Date(),
        });
        await tx.automation.update({
            where: { id: automation.id },
            data: { armedWorkflowGrant: prismaRuntime.DbNull },
        });
    });
    expect((await db.automation.findUniqueOrThrow({ where: { id: automation.id }, select: { armedWorkflowGrant: true } })).armedWorkflowGrant).toBeNull();
    expect(await db.automationRun.findUniqueOrThrow({ where: { id: queuedRun.id } })).toMatchObject({
        state: 'failed',
        errorCode: 'automation_rearm_required',
    });
    expect(await inTx(tx => readArmedWorkflowStartForRunInTx(tx, { accountId: account.id, runId: queuedRun.id })))
        .toEqual({ status: 'automation_rearm_required' });

    // Teardown still completes using the held copyDataKey even after start authority is revoked.
    const originalLaunchContent = readStoredOpaquePresetLaunch(row.launch).content;
    const deletedIds: string[] = [];
    const fakeFetch = createFakeE2bDeleteFetch({
        deletedIds,
        managedIdBySandboxId: new Map([[sandboxId, row.id]]),
    });
    const destroyed = await destroyHostedPresetMachine(row, {
        signal: new AbortController().signal,
        fetch: fakeFetch,
    });
    expect(destroyed).toBe(true);
    expect(deletedIds).toEqual([sandboxId]);

    const after = await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.allocation).toBe('confirmed-absent');
    expect(after.resource).toBeNull();
    expect(JSON.stringify(after)).not.toContain(sandboxId);
    expect(readManagedAdmissionState(after.admittedInput).hostedTeardownCopyDataKeySealed).toBeUndefined();

    // F2: copyDataKey is strictly read-only — launch.content ciphertext MUST NOT be rewritten during teardown.
    expect(readStoredOpaquePresetLaunch(after.launch).content).toEqual(originalLaunchContent);

    // Account erasure uses the encrypted snapshot for teardown and then purges the row.
    const erasedSandboxId = 'sbx-scoped-copy-proof-1-erasure';
    const erasureFixture = await createEncryptedHostedCleanupFixture({ sandboxId: erasedSandboxId });
    const erasedIds: string[] = [];
    vi.stubGlobal('fetch', createFakeE2bDeleteFetch({
        deletedIds: erasedIds,
        managedIdBySandboxId: new Map([[erasedSandboxId, erasureFixture.row.id]]),
    }));
    try {
        expect(await deleteAccountForErasure({ accountId: erasureFixture.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
    } finally {
        vi.unstubAllGlobals();
    }
    expect(erasedIds).toEqual([erasedSandboxId]);
    await expect(db.managedMachine.findUnique({ where: { id: erasureFixture.row.id } })).resolves.toBeNull();
});

it('purges an Account after its own cloud provider still refuses on the retention sweep', async () => {
    const sandboxId = 'erasure-own-cloud-sandbox';
    const deleteAt = Date.now() - 1;
    const { account, row } = await createEncryptedHostedCleanupFixture({
        sandboxId,
        hostedLifecycle: { state: 'stopped', stoppedAt: deleteAt - HOSTED_SANDBOX_DELETE_AFTER_MS, deleteAt },
    });
    const failedDestroyPath = `/sandboxes/${sandboxId}`;
    const child = startAccountErasureTestProcess(`
        const [accountId, expectedPath, managedId, sandboxId] = process.argv.slice(1);
        const attemptedPaths = [];
        const providerRequests = [];
        globalThis.fetch = async (input, init) => {
            const url = new URL(input instanceof Request ? input.url : input.toString());
            const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
            providerRequests.push({ origin: url.origin, path: url.pathname, method });
            if (url.origin === 'https://api.e2b.app' && url.pathname === expectedPath && method === 'GET') {
                return Response.json({ sandboxID: sandboxId, state: 'running', endAt: '2027-01-01T00:00:00.000Z',
                    metadata: { 'happier-managed-id': managedId } });
            }
            if (url.origin !== 'https://api.e2b.app' || url.pathname !== expectedPath || method !== 'DELETE') {
                throw new Error('Unexpected request in the first Account erasure process');
            }
            attemptedPaths.push(url.pathname);
            return Response.json({ message: 'provider unavailable' }, { status: 503 });
        };
        const result = await deleteAccountForErasure({ accountId });
        process.send({ result, attemptedPaths, providerRequests });
    `, [account.id, failedDestroyPath, row.id, sandboxId]);
    try {
        const outcome = await child.message;
        expect(outcome).toHaveProperty('providerRequests');
        expect(outcome, JSON.stringify(outcome)).toMatchObject({
            result: { status: 'disabled_pending_completion', unconfirmedMachines: [
                { managedId: row.id, provider: { pluginId: 'happier.machine.e2b', localId: 'sandbox' } },
            ] },
            attemptedPaths: [failedDestroyPath],
        });
    } finally {
        await child.completed;
    }
    await expect(db.account.findUnique({ where: { id: account.id } })).resolves.toMatchObject({ status: 'disabled' });

    const attempts = [failedDestroyPath];
    harness?.resetEnv({ POLAR_ACCESS_TOKEN: 'polar_oat_erasure_test' });
    const providerFetch = createFakeE2bDeleteFetch({ deletedIds: [], managedIdBySandboxId: new Map([[sandboxId, row.id]]) });
    const fetchBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const address = new URL(input instanceof Request ? input.url : input.toString());
        if (address.pathname === '/v1/subscriptions/') {
            await expect(db.account.findUnique({ where: { id: account.id } })).resolves.toBeNull();
            return Response.json({ items: [{ id: 'erasure-own-cloud-plan', status: 'active',
                product_id: 'plan-product', recurring_interval: 'month', metadata: { reference_id: account.id } }],
                pagination: { total_count: 1, max_page: 1 } });
        }
        if (address.pathname === '/v1/subscriptions/erasure-own-cloud-plan' && init?.method === 'DELETE') {
            attempts.push('billing');
            return Response.json({ message: 'billing unavailable' }, { status: 503 });
        }
        if (address.origin === 'https://api.e2b.app' && init?.method === 'DELETE') {
            attempts.push(address.pathname);
            return Response.json({ message: 'provider unreachable' }, { status: 503 });
        }
        return providerFetch(input, init);
    });
    const providerAttempts = () => attempts.filter(attempt => attempt !== 'billing');
    try {
        await finishPendingAccountErasures();
        expect(attempts).toEqual([failedDestroyPath, failedDestroyPath, 'billing']);
        await expect(db.account.findUnique({ where: { id: account.id } })).resolves.toBeNull();
        await expect(db.managedMachine.findUnique({ where: { id: row.id } })).resolves.toBeNull();
        await expect(db.savedSecretResource.findMany({ where: { ownerAccountId: account.id } })).resolves.toEqual([]);

        const pending = await db.simpleCache.findUniqueOrThrow({ where: { key: `account-erasure.self.v1:${account.id}` } });
        expect(pending.value).not.toContain('e2b-test-secret-key');
        expect(pending.value).not.toContain(readManagedAdmissionState(row.admittedInput).hostedTeardownCopyDataKeySealed);
        await finishPendingAccountErasures();
        expect(providerAttempts()).toHaveLength(2);
    } finally {
        fetchBoundary.mockRestore();
    }
});

it('keeps the connected provider credential needed to finish a computer erasure', async () => {
    const sandboxId = 'erasure-own-connected-sandbox';
    const { account, row } = await createEncryptedHostedCleanupFixture({ sandboxId, connectedKey: 'e2b-connected-test-key' });
    const machine = await db.machine.create({ data: {
        id: randomUUID(), accountId: account.id, metadata: 'metadata', metadataBytes: Buffer.from('metadata bytes'),
        daemonState: 'daemon state', daemonStateBytes: Buffer.from('daemon state bytes'),
        dataEncryptionKey: Buffer.from('key'), daemonStateVersion: 4, active: true,
    } });
    const admission = readManagedAdmissionState(row.admittedInput);
    const acquisition = readManagedAcquisitionIdentity(row.admittedInput);
    await db.managedMachine.update({ where: { id: row.id }, data: {
        enrolledMachineId: machine.id, machineSetup: { state: 'pending' },
        admittedInput: { ...admission, homeCreation: { agentStart: { prompt: 'Initial request' } } },
    } });
    const removed: string[] = [];
    const providerFetch = createFakeE2bDeleteFetch({ deletedIds: removed, managedIdBySandboxId: new Map([[sandboxId, row.id]]) });
    let available = false;
    const fetchBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        if (!available && init?.method === 'DELETE') {
            return Promise.resolve(Response.json({ message: 'provider unavailable' }, { status: 503 }));
        }
        return providerFetch(input, init);
    });
    try {
        expect(await deleteAccountForErasure({ accountId: account.id }))
            .toMatchObject({ status: 'disabled_pending_completion', unconfirmedMachines: [{ managedId: row.id }] });
        await expect(db.serviceAccountToken.count({ where: { accountId: account.id } })).resolves.toBe(1);
        await expect(db.machine.findUnique({ where: { id: machine.id } })).resolves.toMatchObject({
            metadata: '', metadataBytes: null, daemonState: null, daemonStateBytes: null, dataEncryptionKey: null,
            daemonStateVersion: 4, active: true,
        });
        const retained = await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } });
        expect(retained).toMatchObject({ machineSetup: null, launch: row.launch, resource: row.resource });
        const retainedAdmission = readManagedAdmissionState(retained.admittedInput);
        expect(retainedAdmission.homeCreation?.agentStart).toBeUndefined();
        expect(readManagedAcquisitionIdentity(retained.admittedInput)).toEqual(acquisition);
        expect(retainedAdmission).toMatchObject(admission);

        available = true;
        await finishPendingAccountErasures();
        expect(removed).toEqual([sandboxId]);
        await expect(db.account.findUnique({ where: { id: account.id } })).resolves.toBeNull();
        await expect(db.serviceAccountToken.count({ where: { accountId: account.id } })).resolves.toBe(0);
    } finally {
        fetchBoundary.mockRestore();
    }
});

it('purges without using the provider sign-in owned by another Account', async () => {
    const secretOwner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const sandboxId = 'erasure-shared-cloud-sandbox';
    const { account, row, secretResourceId } = await createEncryptedHostedCleanupFixture({
        sandboxId, secretOwnerAccountId: secretOwner.id,
    });
    const providerFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(createFakeE2bDeleteFetch({
        deletedIds: [], managedIdBySandboxId: new Map([[sandboxId, row.id]]),
    }));
    try {
        const result = await deleteAccountForErasure({ accountId: account.id });
        expect(providerFetch.mock.calls.filter(([input]) => new URL(input instanceof Request ? input.url : input.toString()).origin === 'https://api.e2b.app')).toEqual([]);
        expect(result).toMatchObject({ status: 'deleted', unconfirmedMachines: [
            { managedId: row.id, name: 'Scoped Copy E2B Sandbox', providerName: 'E2B Machines',
                provider: { pluginId: 'happier.machine.e2b', localId: 'sandbox' } },
        ] });
        expect(JSON.stringify(result)).not.toContain(secretOwner.id);
        await expect(db.account.findUnique({ where: { id: account.id } })).resolves.toBeNull();
        await expect(db.savedSecretResource.findUnique({ where: { id: secretResourceId } })).resolves.toMatchObject({
            ownerAccountId: secretOwner.id,
        });
        await finishPendingAccountErasures();
        expect(providerFetch.mock.calls.filter(([input]) => new URL(input instanceof Request ? input.url : input.toString()).origin === 'https://api.e2b.app')).toEqual([]);
    } finally {
        providerFetch.mockRestore();
    }
});

it('discloses sealed hosted Machine details only to the Account erasing itself', async () => {
    await auth.init();
    const owner = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } });
    const signIn = (id: string) => auth.createToken(id, undefined, { signIn: { replaces: { tokenEpoch: 0 } },
        kind: 'account', authority: 'present_user',
        authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
    });
    const self = await createEncryptedHostedCleanupFixture({ sandboxId: 'self-display', secretOwnerAccountId: owner.id });
    const other = await createEncryptedHostedCleanupFixture({ sandboxId: 'admin-display', secretOwnerAccountId: owner.id });
    const adminToken = await signIn(owner.id);
    const selfToken = await signIn(self.account.id);
    const app = fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    enableAuthentication(typed);
    startSocket(typed);
    registerAccountErasureRoute(typed);
    homeGovernanceRoutes(typed);
    try {
        const selfReply = await app.inject({
            method: 'POST', url: '/v1/auth/account/delete', headers: { authorization: `Bearer ${selfToken}` },
            payload: { confirmation: 'DELETE', storeCancellationAcknowledged: true },
        });
        expect({ code: selfReply.statusCode, body: selfReply.json() }).toMatchObject({
            code: 200, body: { status: 'deleted', unconfirmedMachines: [
                { managedId: self.row.id, name: 'Scoped Copy E2B Sandbox', providerName: 'E2B Machines' },
            ] },
        });
        const adminReply = await app.inject({
            method: 'POST', url: '/v1/home/accounts/delete', headers: { authorization: `Bearer ${adminToken}` },
            payload: { accountId: other.account.id },
        });
        expect(adminReply.statusCode).toBe(200);
        expect(adminReply.json()).toMatchObject({ status: 'deleted' });
        expect(adminReply.json().unconfirmedMachines).toEqual([{ managedId: other.row.id }]);
    } finally {
        await app.close();
    }
});

it('preserves the unconfirmed Machine notice if the physical Account purge fails', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const { account, row } = await createEncryptedHostedCleanupFixture({
        sandboxId: 'db-purge-fails', secretOwnerAccountId: owner.id,
    });
    await db.$executeRawUnsafe(`CREATE TRIGGER refuse_account_purge BEFORE DELETE ON "Account"
        WHEN OLD.id = '${account.id}' BEGIN SELECT RAISE(ABORT, 'test purge refused'); END`);
    expect(await deleteAccountForErasure({ accountId: account.id })).toMatchObject({
        status: 'disabled_pending_completion', unconfirmedMachines: [{ managedId: row.id }],
    });
    await expect(db.account.findUnique({ where: { id: account.id } })).resolves.toMatchObject({ status: 'disabled' });
});

it('cancels an unsubmitted Machine without using another Account’s Saved Secret', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const { account, secretResourceId, row } = await createEncryptedHostedCleanupFixture({
        sandboxId: 'cancel-unsubmitted-foreign', secretOwnerAccountId: owner.id, unsubmitted: true,
    });
    // Require the real cancellation before the purge can consume the allocation.
    await db.$executeRawUnsafe(`CREATE TRIGGER require_canceled_machine BEFORE DELETE ON "ManagedMachine"
        WHEN OLD.id = '${row.id}' AND OLD.allocation <> 'confirmed-absent'
        BEGIN SELECT RAISE(ABORT, 'test cancellation not applied'); END`);
    const providerFetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected cloud request'));
    try {
        expect(await deleteAccountForErasure({ accountId: account.id })).toEqual({
            status: 'deleted', unconfirmedExternalSteps: [],
        });
        expect(providerFetch).not.toHaveBeenCalled();
        await expect(db.savedSecretResource.findUnique({ where: { id: secretResourceId } })).resolves.toMatchObject({
            ownerAccountId: owner.id,
        });
    } finally {
        providerFetch.mockRestore();
    }
});

it('finds and destroys an unresolved own-cloud allocation before purging the Account', async () => {
    const sandboxId = 'erasure-unresolved-own-cloud';
    const { account, row } = await createEncryptedHostedCleanupFixture({ sandboxId, allocation: 'may-exist', unsubmitted: true });
    expect(await submitManagedAcquire({ homeId, managedId: row.id, requestId: row.admittedActionRequestId,
        expectedIntentRevision: row.intentRevision })).toMatchObject({ submitted: true, machine: { allocation: 'may-exist' } });
    const deletedIds: string[] = [];
    const deleteFetch = createFakeE2bDeleteFetch({ deletedIds, managedIdBySandboxId: new Map([[sandboxId, row.id]]) });
    const lookups: string[] = [];
    const providerFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const address = new URL(input instanceof Request ? input.url : input.toString());
        if (address.origin === 'https://api.e2b.app' && address.pathname === '/v2/sandboxes' && init?.method === 'GET') {
            lookups.push(new URLSearchParams(address.searchParams.get('metadata') ?? '').get('happier-managed-id') ?? '');
        }
        return deleteFetch(input, init);
    });
    try {
        const result = await deleteAccountForErasure({ accountId: account.id });
        expect(new Set(lookups)).toEqual(new Set([row.id]));
        expect(result).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(deletedIds).toEqual([sandboxId]);
        await expect(db.account.findUnique({ where: { id: account.id } })).resolves.toBeNull();
    } finally {
        providerFetch.mockRestore();
    }
});

it('tries the owned cloud Machine and reports it when deleting a public blob fails', async () => {
    const sandboxId = 'erasure-blob-failure-machine';
    const { account, row } = await createEncryptedHostedCleanupFixture({ sandboxId });
    const path = 'account-erasure/' + account.id + '/public.png';
    await db.uploadedFile.create({ data: { accountId: account.id, path } });
    const effects: string[] = [];
    const deleteFile = vi.spyOn(publicFiles, 'deletePublicFile').mockImplementation(async (key) => {
        expect(key).toBe(path);
        effects.push('blob');
        throw new Error('Public object store unavailable');
    });
    const providerFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const address = new URL(input instanceof Request ? input.url : input.toString());
        expect(address.pathname).toBe('/sandboxes/' + sandboxId);
        if (init?.method === 'GET') return Response.json({ sandboxID: sandboxId, state: 'running',
            endAt: '2027-01-01T00:00:00.000Z', metadata: { 'happier-managed-id': row.id } });
        expect(init?.method).toBe('DELETE');
        effects.push('machine');
        return new Response(null, { status: 503 });
    });
    try {
        expect(await deleteAccountForErasure({ accountId: account.id })).toMatchObject({
            status: 'disabled_pending_completion', unconfirmedMachines: [{ managedId: row.id }],
        });
        expect(effects).toEqual(['blob', 'machine']);
        await expect(db.account.findUnique({ where: { id: account.id } })).resolves.toMatchObject({ status: 'disabled' });
    } finally {
        deleteFile.mockRestore();
        providerFetch.mockRestore();
    }
});

it('purges a retiring Account even when its hosted Machine launch is unreadable', async () => {
    const { account, row, secretResourceId } = await createEncryptedHostedCleanupFixture({ sandboxId: 'unreadable-launch-sandbox' });
    await db.managedMachine.update({
        where: { id: row.id },
        data: { launch: { contentEncryptionMode: 'e2ee' } },
    });
    const providerFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 503 }));
    try {
        expect(await deleteAccountForErasure({ accountId: account.id })).toEqual({
            status: 'disabled_pending_completion', unconfirmedMachines: [{ managedId: row.id }],
        });
        expect(providerFetch).not.toHaveBeenCalled();
        await finishPendingAccountErasures();
        expect(providerFetch).not.toHaveBeenCalled();
        await expect(db.account.findUnique({ where: { id: account.id } })).resolves.toBeNull();
        await expect(db.managedMachine.findUnique({ where: { id: row.id } })).resolves.toBeNull();
        await expect(db.savedSecretResource.findUnique({ where: { id: secretResourceId } })).resolves.toBeNull();
    } finally {
        providerFetch.mockRestore();
    }
});

it('leaves the retiring Account Machine to the erasure sweep while the hosted worker cleans other Machines', async () => {
    const stoppedAt = Date.now();
    const deleteAt = stoppedAt + HOSTED_SANDBOX_DELETE_AFTER_MS;
    const retiring = await createEncryptedHostedCleanupFixture({
        sandboxId: 'erasing-owner-sandbox',
        hostedLifecycle: { state: 'stopped', stoppedAt, deleteAt },
    });
    const stillActive = await createEncryptedHostedCleanupFixture({ sandboxId: 'active-owner-sandbox' });
    for (const fixture of [retiring, stillActive]) {
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: fixture.account.id, metadata: '{}',
        } });
        await db.managedMachine.update({ where: { id: fixture.row.id }, data: {
            enrolledMachineId: machine.id,
        } });
    }
    await admitManagedControl({
        actorAccountId: stillActive.account.id,
        custodianAccountId: stillActive.account.id,
        admittedCreationRecovery: true,
        input: {
            action: MANAGED_DELETE_ACTION_ID_V1,
            requestId: randomUUID(),
            input: {
                homeId, managedId: stillActive.row.id, intent: 'delete', when: 'now',
                expectedRevision: stillActive.row.intentRevision, reviewedDependencies: true,
            },
        },
    });
    const removed: string[] = [];
    const fallback = createFakeE2bDeleteFetch({ deletedIds: removed, managedIdBySandboxId: new Map([
        ['erasing-owner-sandbox', retiring.row.id],
        ['active-owner-sandbox', stillActive.row.id],
    ]) });
    const attempts: string[] = [];
    const providerFetch: typeof fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input.toString());
        if (url.origin === 'https://api.e2b.app' && init?.method === 'DELETE') {
            attempts.push(url.pathname);
            if (url.pathname === '/sandboxes/erasing-owner-sandbox') {
                return Response.json({ message: 'provider unavailable' }, { status: 503 });
            }
        }
        return await fallback(input, init);
    };
    const external = vi.spyOn(globalThis, 'fetch').mockImplementation(providerFetch);
    try {
        expect(await deleteAccountForErasure({ accountId: retiring.account.id }))
            .toMatchObject({ status: 'disabled_pending_completion' });
        expect(attempts).toEqual(['/sandboxes/erasing-owner-sandbox']);

        const worker = startHostedPresetWorker({
            serverRole: 'all', fetch: providerFetch, now: () => new Date(deleteAt + 1),
        });
        try {
            await worker.settled();
        } finally {
            await worker.stop();
        }

        expect(removed).toEqual(['active-owner-sandbox']);
        expect(attempts).toEqual(['/sandboxes/erasing-owner-sandbox', '/sandboxes/active-owner-sandbox']);
        await expect(db.account.findUnique({ where: { id: retiring.account.id } })).resolves.toMatchObject({ status: 'disabled' });
        await expect(db.managedMachine.findUnique({ where: { id: retiring.row.id } })).resolves.toMatchObject({ allocation: 'bound', archivedAt: null });
    } finally {
        external.mockRestore();
    }
});

it('Proof 2: erases copyDataKey in the same transaction as terminal destroy and after 30 days of failed tries', async () => {
    // 2a: Temporary provider failure BEFORE +30d keeps copyDataKey; subsequent terminal destroy erases it atomically.
    const sandboxA = 'sbx-scoped-copy-proof-2a';
    const fixtureA = await createEncryptedHostedCleanupFixture({ sandboxId: sandboxA });
    let refuseA = true;
    const deletedA: string[] = [];
    const fetchA = createFakeE2bDeleteFetch({
        refuseDelete: () => refuseA,
        deletedIds: deletedA,
        managedIdBySandboxId: new Map([[sandboxA, fixtureA.row.id]]),
    });

    expect(await destroyHostedPresetMachine(fixtureA.row, {
        signal: new AbortController().signal,
        fetch: fetchA,
    })).toBe(false);
    const midA = await db.managedMachine.findUniqueOrThrow({ where: { id: fixtureA.row.id } });
    expect(midA.allocation).toBe('bound');
    expect(readManagedAdmissionState(midA.admittedInput).hostedTeardownCopyDataKeySealed).toEqual(expect.any(String));

    refuseA = false;
    expect(await destroyHostedPresetMachine(midA, {
        signal: new AbortController().signal,
        fetch: fetchA,
    })).toBe(true);
    expect(deletedA).toEqual([sandboxA]);
    const afterA = await db.managedMachine.findUniqueOrThrow({ where: { id: fixtureA.row.id } });
    expect(afterA.allocation).toBe('confirmed-absent');
    expect(readManagedAdmissionState(afterA.admittedInput).hostedTeardownCopyDataKeySealed).toBeUndefined();

    // 2b: 30 days after the day it was to be deleted the Home gives up: the row stays, without copyDataKey.
    const sandboxB = 'sbx-scoped-copy-proof-2b';
    const stoppedAt = Date.parse('2026-11-01T00:00:00Z');
    const deleteAt = stoppedAt + HOSTED_SANDBOX_DELETE_AFTER_MS;
    const fixtureB = await createEncryptedHostedCleanupFixture({
        sandboxId: sandboxB,
        hostedLifecycle: { state: 'stopped', stoppedAt, deleteAt },
    });
    const signInId = await inTx(tx => createAccountSignInInTx(tx, { accountId: fixtureB.account.id, kind: 'terminal', method: 'hosted_managed_enrollment' }));
    const guest = await db.machine.create({ data: { id: randomUUID(), accountId: fixtureB.account.id, metadata: 'opaque', signInId } });
    fixtureB.row = await db.managedMachine.update({ where: { id: fixtureB.row.id }, data: { enrolledMachineId: guest.id } });
    const deletedB: string[] = [];
    const unreachableFetch = createFakeE2bDeleteFetch({
        refuseDelete: () => true,
        deletedIds: deletedB,
        managedIdBySandboxId: new Map([[sandboxB, fixtureB.row.id]]),
    });

    // Until then the Home goes on trying, also on the day itself.
    expect(await destroyHostedPresetMachine(fixtureB.row, {
        signal: new AbortController().signal,
        fetch: unreachableFetch,
        now: () => new Date(deleteAt + HOSTED_SANDBOX_DELETE_AFTER_MS - 60_000),
    })).toBe(false);
    const beforeDeadline = await db.managedMachine.findUniqueOrThrow({ where: { id: fixtureB.row.id } });
    expect(beforeDeadline.archivedAt).toBeNull();
    expect(readManagedAdmissionState(beforeDeadline.admittedInput).hostedTeardownCopyDataKeySealed).toEqual(expect.any(String));

    expect(await destroyHostedPresetMachine(beforeDeadline, {
        signal: new AbortController().signal,
        fetch: unreachableFetch,
        now: () => new Date(deleteAt + HOSTED_SANDBOX_DELETE_AFTER_MS + 1_000),
    })).toBe(true);
    expect(deletedB).toEqual([]);
    const afterB = await db.managedMachine.findUniqueOrThrow({ where: { id: fixtureB.row.id } });
    expect(afterB).toMatchObject({ allocation: 'bound', archivedAt: null });
    expect(afterB.cleanup).toEqual({ disposition: 'unavailable', reason: 'manual_responsibility' });
    expect(readManagedAdmissionState(afterB.admittedInput).hostedTeardownCopyDataKeySealed).toBeUndefined();
    // The computer may still exist at its provider; it may no longer act for the Account.
    expect(await db.accountSignIn.count({ where: { id: signInId } })).toBe(0);
});

it.each(['stopped', 'suspended'] as const)('keeps a %s computer marked off during the 30 days after its first failed Delete', async power => {
    const sandboxId = 'sbx-scoped-copy-f3-old';
    const fixture = await createEncryptedHostedCleanupFixture({ sandboxId });
    const createdAtMs = Date.parse('2026-10-01T00:00:00Z');
    const pressedAtMs = createdAtMs + HOSTED_SANDBOX_DELETE_AFTER_MS + 10 * 24 * 60 * 60_000;
    const row = await db.managedMachine.update({
        where: { id: fixture.row.id },
        data: {
            desired: 'delete',
            desiredWhen: 'now',
            createdAt: new Date(createdAtMs),
            observation: { observedAt: createdAtMs, availability: 'present', power },
        },
    });
    const unreachableFetch = createFakeE2bDeleteFetch({
        refuseDelete: () => true,
        deletedIds: [],
        managedIdBySandboxId: new Map([[sandboxId, row.id]]),
    });

    const tryAt = async (at: number) => await destroyHostedPresetMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } }), {
        signal: new AbortController().signal, fetch: unreachableFetch, now: () => new Date(at) });
    for (const at of [pressedAtMs, pressedAtMs + 60_000, pressedAtMs + HOSTED_SANDBOX_DELETE_AFTER_MS - 60_000]) {
        expect(await tryAt(at)).toBe(false);
        const waiting = await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } });
        expect(waiting).toMatchObject({ allocation: 'bound', archivedAt: null });
        expect(readManagedAdmissionState(waiting.admittedInput)).toMatchObject({
            hostedLifecycle: { state: 'stopped', deleteAt: pressedAtMs },
            hostedTeardownCopyDataKeySealed: expect.any(String),
        });
    }
    expect(await tryAt(pressedAtMs + HOSTED_SANDBOX_DELETE_AFTER_MS)).toBe(true);
    const after = await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } });
    expect(after).toMatchObject({ allocation: 'bound', archivedAt: null });
    expect(after.cleanup).toEqual({ disposition: 'unavailable', reason: 'manual_responsibility' });
    expect(readManagedAdmissionState(after.admittedInput).hostedTeardownCopyDataKeySealed).toBeUndefined();
});

it('F4: gives up and erases an undecryptable hostedTeardownCopyDataKeySealed after the same 30 days', async () => {
    const sandboxId = 'sbx-scoped-copy-f4-corrupt-key';
    const stoppedAt = Date.parse('2026-10-01T00:00:00Z');
    const deleteAt = stoppedAt + HOSTED_SANDBOX_DELETE_AFTER_MS;
    const fixture = await createEncryptedHostedCleanupFixture({
        sandboxId,
        hostedLifecycle: { state: 'stopped', stoppedAt, deleteAt },
    });
    const corrupted = await db.managedMachine.update({
        where: { id: fixture.row.id },
        data: {
            admittedInput: {
                ...readManagedAdmissionState(fixture.row.admittedInput),
                hostedTeardownCopyDataKeySealed: 'bm90LWEtdmFsaWQtc2VhbGVkLWtleQ==',
            },
        },
    });
    const fetchSpy = vi.fn(createFakeE2bDeleteFetch({
        deletedIds: [],
        managedIdBySandboxId: new Map([[sandboxId, corrupted.id]]),
    }));

    // Until then an undecryptable key fails closed.
    expect(await destroyHostedPresetMachine(corrupted, {
        signal: new AbortController().signal,
        fetch: fetchSpy,
        now: () => new Date(deleteAt + HOSTED_SANDBOX_DELETE_AFTER_MS - 60_000),
    })).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    const mid = await db.managedMachine.findUniqueOrThrow({ where: { id: corrupted.id } });
    expect(mid.archivedAt).toBeNull();
    expect(readManagedAdmissionState(mid.admittedInput).hostedTeardownCopyDataKeySealed).toBe('bm90LWEtdmFsaWQtc2VhbGVkLWtleQ==');

    expect(await destroyHostedPresetMachine(mid, {
        signal: new AbortController().signal,
        fetch: fetchSpy,
        now: () => new Date(deleteAt + HOSTED_SANDBOX_DELETE_AFTER_MS + 1_000),
    })).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    const after = await db.managedMachine.findUniqueOrThrow({ where: { id: corrupted.id } });
    expect(after).toMatchObject({ allocation: 'bound', archivedAt: null });
    expect(after.cleanup).toEqual({ disposition: 'unavailable', reason: 'manual_responsibility' });
    expect(readManagedAdmissionState(after.admittedInput).hostedTeardownCopyDataKeySealed).toBeUndefined();
});

it('F2 may-exist: keeps encrypted orphan in may-exist on transient destroy failure, then re-reconciles and erases key atomically', async () => {
    const sandboxId = 'sbx-scoped-copy-may-exist-retry';
    const fixture = await createEncryptedHostedCleanupFixture({ sandboxId, allocation: 'may-exist' });
    const originalLaunchContent = readStoredOpaquePresetLaunch(fixture.row.launch).content;
    let refuseDeleteOnly = true;
    const deletedIds: string[] = [];
    const fetchWithTransientDeleteFailure = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const method = (init?.method ?? 'GET').toUpperCase();
        if (method === 'DELETE' && refuseDeleteOnly) {
            return new Response(JSON.stringify({ message: 'transient delete failure' }), { status: 503 });
        }
        return await createFakeE2bDeleteFetch({
            deletedIds,
            managedIdBySandboxId: new Map([[sandboxId, fixture.row.id]]),
        })(input, init);
    }) as typeof fetch;

    // First sweep: reconciles sandbox via launch.choices correlation, destroy fails transiently -> stays may-exist with key intact.
    expect(await reconcileMayExistHostedPresetOrphan(fixture.row, {
        signal: new AbortController().signal,
        fetch: fetchWithTransientDeleteFailure,
    })).toBe(false);
    const mid = await db.managedMachine.findUniqueOrThrow({ where: { id: fixture.row.id } });
    expect(mid.allocation).toBe('may-exist');
    expect(mid.creationState).toBe('canceled');
    expect(readStoredOpaquePresetLaunch(mid.launch).content).toEqual(originalLaunchContent);
    expect(readManagedAdmissionState(mid.admittedInput).hostedTeardownCopyDataKeySealed).toEqual(expect.any(String));

    // Second sweep: re-reconciles from unchanged encrypted launch.choices, succeeds destroy, transitions to confirmed-absent & erases key.
    refuseDeleteOnly = false;
    expect(await reconcileMayExistHostedPresetOrphan(mid, {
        signal: new AbortController().signal,
        fetch: fetchWithTransientDeleteFailure,
    })).toBe(true);
    expect(deletedIds).toEqual([sandboxId]);
    const after = await db.managedMachine.findUniqueOrThrow({ where: { id: fixture.row.id } });
    expect(after.allocation).toBe('confirmed-absent');
    expect(readStoredOpaquePresetLaunch(after.launch).content).toEqual(originalLaunchContent);
    expect(readManagedAdmissionState(after.admittedInput).hostedTeardownCopyDataKeySealed).toBeUndefined();
});

it('reportManagedAcquire rejects a mismatched expectedPresetContentDigest without mutating the row and succeeds when it matches', async () => {
    const sandboxId = 'sbx-report-digest-contract';
    const fixture = await createEncryptedHostedCleanupFixture({ sandboxId, allocation: 'may-exist' });
    const originalContent = readStoredOpaquePresetLaunch(fixture.row.launch).content;
    const nextPresetContent = replaceManagedMachinePresetLaunchNameV1({
        presetId: fixture.presetId,
        mode: 'e2ee',
        content: originalContent,
        dataKey: fixture.copyDataKey,
        launchName: 'Scoped Copy E2B Sandbox',
        randomBytes: n => new Uint8Array(randomBytes(n)),
        nativeResult: {
            kind: 'bound',
            resource: {
                origin: 'created',
                contributionRef: { pluginId: 'happier.machine.e2b', localId: 'sandbox' },
                schemaVersion: 1,
                value: { sandboxId, managedId: fixture.row.id, timeoutSeconds: 300 },
            },
        },
    });
    if (!nextPresetContent) throw new Error('Expected replacement encrypted preset content');

    const currentDigest = digestManagedControllerPresetContentV1(originalContent);
    const staleDigest = digestManagedControllerPresetContentV1(nextPresetContent);
    expect(staleDigest).not.toBe(currentDigest);

    const canonical = {
        homeId,
        requestId: fixture.row.admittedActionRequestId,
        managedId: fixture.row.id,
        expectedIntentRevision: fixture.row.intentRevision,
        presetContent: nextPresetContent,
        result: { kind: 'bound' as const },
    };

    await expect(
        reportManagedAcquire(canonical, { expectedPresetContentDigest: staleDigest }),
    ).rejects.toSatisfy((error: unknown) => error instanceof ManagedMachineError && error.code === 'intent_changed');

    const unchanged = await db.managedMachine.findUniqueOrThrow({ where: { id: fixture.row.id } });
    expect(unchanged.allocation).toBe('may-exist');
    expect(unchanged.intentRevision).toBe(fixture.row.intentRevision);
    expect(readStoredOpaquePresetLaunch(unchanged.launch).content).toEqual(originalContent);

    const reported = await reportManagedAcquire(canonical, { expectedPresetContentDigest: currentDigest });
    expect(reported.machine.allocation).toBe('bound');

    const updated = await db.managedMachine.findUniqueOrThrow({ where: { id: fixture.row.id } });
    expect(updated.allocation).toBe('bound');
    expect(readStoredOpaquePresetLaunch(updated.launch).content).toEqual(nextPresetContent);
});

/** The computer a Home made for a scheduled Run of an encrypted Account: it is on, its Happier answers, and nobody uses it. */
async function createIdleEncryptedComputer(sandboxId: string, retention: Readonly<{ kind: 'until-delete' } | { kind: 'unused'; afterMs: number; effect: 'delete' | 'stop' }>, connectedKey?: string) {
    const { account, row, secretResourceId, connected } = await createEncryptedHostedCleanupFixture({ sandboxId, ...(connectedKey ? { connectedKey } : {}) });
    const idleSince = new Date(Date.now() - 2 * 3_600_000);
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}', active: true, lastActiveAt: new Date(),
        managedActivityKind: 'idle', managedActivityIdleSince: idleSince } });
    await db.managedMachine.update({ where: { id: row.id }, data: { enrolledMachineId: machine.id, retention, createdAt: idleSince,
        observation: { observedAt: idleSince.getTime(), availability: 'present', power: 'running', storage: 'retained' } } });
    const deletedIds: string[] = [];
    const startWorker = () => startHostedPresetWorker({ redisEnabled: false,
        fetch: createFakeE2bDeleteFetch({ deletedIds, managedIdBySandboxId: new Map([[sandboxId, row.id]]) }) });
    return { account, row, secretResourceId, connected, deletedIds, startWorker, read: () => db.managedMachine.findUniqueOrThrow({ where: { id: row.id } }) };
}

it('deletes a computer it made for an encrypted Account when its owner presses Delete once', async () => {
    const { account, row, deletedIds, startWorker, read } = await createIdleEncryptedComputer('encrypted-owner-delete', { kind: 'until-delete' });
    const worker = startWorker();
    try {
        await worker.settled();
        expect(deletedIds).toEqual([]);
        const admitted = await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
            action: MANAGED_DELETE_ACTION_ID_V1, requestId: randomUUID(), input: { homeId, managedId: row.id,
                intent: 'delete', when: 'now', expectedRevision: row.intentRevision, reviewedDependencies: true } } });
        // So the App and the CLI leave it to the Home instead of asking the provider themselves.
        expect.soft(isManagedHomeOwnedControlV1(admitted.machine, MANAGED_DELETE_ACTION_ID_V1, {})).toBe(true);
        await worker.settled();
        expect(deletedIds).toEqual(['encrypted-owner-delete']);
        const after = await read();
        expect(after.allocation).toBe('confirmed-absent');
        expect(readManagedAdmissionState(after.admittedInput).hostedTeardownCopyDataKeySealed).toBeUndefined();
    } finally { await worker.stop(); }
});

it('deletes a computer it made for an encrypted Account when nobody has used it for the time that was set', async () => {
    const { deletedIds, startWorker, read } = await createIdleEncryptedComputer('encrypted-unused-delete', { kind: 'unused', afterMs: 3_600_000, effect: 'delete' });
    const worker = startWorker();
    try {
        await worker.settled();
        expect(deletedIds).toEqual(['encrypted-unused-delete']);
        expect((await read()).allocation).toBe('confirmed-absent');
    } finally { await worker.stop(); }
});

/** The same computer at E2B, which can be paused and connected again; `powered` lists what it was asked, in order, and `renewals` when it was asked to keep running. */
async function createPausableEncryptedComputer(sandboxId: string, retention: Parameters<typeof createIdleEncryptedComputer>[1], connectedKey?: string) {
    const computer = await createIdleEncryptedComputer(sandboxId, retention, connectedKey);
    /** The keys the provider was asked with. */
    const keys = new Set<string | null>();
    const { account, row } = computer;
    const powered: string[] = [];
    const renewals: string[] = [];
    /** What it was still asked after somebody deleted it there. */
    const onGone: string[] = [];
    let paused = false;
    let endAt: string | undefined;
    const deletes = createFakeE2bDeleteFetch({ deletedIds: computer.deletedIds, managedIdBySandboxId: new Map([[sandboxId, row.id]]) });
    const e2b = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const { pathname } = new URL(String(input));
        keys.add(new Headers(init?.headers).get('x-api-key'));
        if (computer.deletedIds.includes(sandboxId) && /\/(timeout|pause|connect)$/.test(pathname)) { onGone.push(pathname); return new Response(null, { status: 404 }); }
        if (pathname.endsWith(`/sandboxes/${sandboxId}/timeout`)) {
            renewals.push(pathname);
            endAt = new Date(Date.now() + 1000 * (await new Response(init?.body).json() as { timeout: number }).timeout).toISOString();
            return new Response(null, { status: 204 });
        }
        const action = new RegExp(`/sandboxes/${sandboxId}/(pause|connect)$`).exec(pathname)?.[1];
        if (action) {
            powered.push(action);
            paused = action === 'pause';
            return paused ? new Response(null, { status: 204 }) : Response.json({ sandboxID: sandboxId, envdAccessToken: 'guest-token' });
        }
        const answer = await deletes(input, init);
        return pathname.endsWith(`/sandboxes/${sandboxId}`) && (init?.method ?? 'GET') === 'GET' && answer.ok
            ? Response.json({ ...await answer.json() as object, ...(endAt ? { endAt } : {}), state: paused ? 'paused' : 'running' }) : answer;
    }) as typeof fetch;
    const errors: unknown[] = [];
    const startWorker = () => startHostedPresetWorker({ redisEnabled: false, fetch: e2b, onError: error => { errors.push(error); } });
    const press = async (intent: 'stop' | 'suspend' | 'start' | 'resume') => await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id,
        input: { action: 'machines.managed.power.set', requestId: randomUUID(), input: { homeId, managedId: row.id, intent, when: 'now',
            expectedRevision: (await computer.read()).intentRevision } } });
    const remove = async () => await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
        action: MANAGED_DELETE_ACTION_ID_V1, requestId: randomUUID(), input: { homeId, managedId: row.id,
            intent: 'delete', when: 'now', expectedRevision: (await computer.read()).intentRevision, reviewedDependencies: true } } });
    return { ...computer, keys, powered, renewals, onGone, errors, startWorker, press, remove };
}

type ConnectedComputer = Awaited<ReturnType<typeof createPausableEncryptedComputer>>;

it.each([
    ['nothing changed', async () => {}],
    ['the person no longer allows cloud runs', async ({ secretResourceId }: ConnectedComputer) => {
        await db.savedSecretResource.delete({ where: { id: secretResourceId } });
    }],
])('stops, starts and deletes a computer made with a connected account whose Workflow is gone (%s)', async (_change, change) => {
    const computer = await createPausableEncryptedComputer('connected', { kind: 'until-delete' }, 'connected-e2b-key');
    const { keys, powered, renewals, deletedIds, errors, startWorker, press, remove, read } = computer;
    await change(computer);
    const worker = startWorker();
    try {
        await worker.settled();
        expect(renewals).toHaveLength(1);
        await press('stop');
        await worker.settled();
        await press('start');
        await worker.settled();
        expect(powered).toEqual(['pause', 'connect']);
        const { machine } = await remove();
        expect(JSON.stringify(machine)).not.toMatch(/connected-e2b-key|WakeCredential/);
        await worker.settled();
        expect(deletedIds).toEqual(['connected']);
        expect([...keys]).toEqual(['connected-e2b-key']);
        expect(errors).toEqual([]);
        const after = await read();
        expect(after.allocation).toBe('confirmed-absent');
        expect(readManagedAdmissionState(after.admittedInput)).not.toHaveProperty('hostedWakeCredentialSealed');
    } finally { await worker.stop(); }
});

it.each([
    ['was disconnected', async ({ account, connected, row }: ConnectedComputer) => {
        const disconnect = async (managedResourceDispositions?: ManagedResourceDispositionV1[]) => await deleteQualifiedConnectedServiceCredential({
            accountId: account.id, ref: connected!.ref, expectedCredentialRevision: connected!.credentialRevision, cleanupGroupReferences: false,
            ...(managedResourceDispositions ? { managedResourceDispositions } : {}) });
        // The person is told first that this computer still exists.
        expect(await disconnect()).toMatchObject({ status: 'managed_resources_review_required',
            resources: [{ managedId: row.id, allocation: 'bound', opaquePreset: true }] });
        expect(await disconnect([{ managedId: row.id, expectedIntentRevision: row.intentRevision, expectedAllocation: 'bound',
            responsibility: 'manual', opaquePreset: true }])).toMatchObject({ status: 'deleted' });
    }],
    ['has another key', async ({ account, connected }: ConnectedComputer) => {
        expect(await mutateQualifiedConnectedServiceCredential({ accountId: account.id, ref: connected!.ref,
            expectedCredentialRevision: connected!.credentialRevision, expectedConfigurationRevision: null, authenticationModeId: 'api-key',
            content: await sealedOnDevice(account.id), metadata: { scopes: [] } })).toMatchObject({ status: 'written' });
    }],
    ["comes with another computer's copy", async ({ row }: ConnectedComputer) => {
        const other = await createEncryptedHostedCleanupFixture({ sandboxId: 'other-connected', connectedKey: 'other-key' });
        await db.managedMachine.update({ where: { id: row.id }, data: { admittedInput: { ...row.admittedInput as object,
            hostedWakeCredentialSealed: readManagedAdmissionState(other.row.admittedInput).hostedWakeCredentialSealed! } } });
    }],
])('says that a computer has to be ended at its provider when the account it was made with %s', async (_change, change) => {
    const computer = await createPausableEncryptedComputer('connected-lost', { kind: 'until-delete' }, 'connected-e2b-key');
    const { keys, startWorker, press, remove, read } = computer;
    await change(computer);
    const before = await read();
    await expect(press('stop')).rejects.toMatchObject({ code: 'computer_key_unavailable' });
    await expect(press('start')).rejects.toMatchObject({ code: 'computer_key_unavailable' });
    expect(await read()).toEqual(before);
    await remove();
    const worker = startWorker();
    try {
        await worker.settled();
        expect([...keys]).toEqual([]);
        expect(await read()).toMatchObject({ allocation: 'bound', archivedAt: null, desired: 'delete',
            cleanup: { disposition: 'unavailable', reason: 'computer_key_unavailable' } });
    } finally { await worker.stop(); }
});

it('records a computer made with a connected account as deleted after the Run that waited for it was let go', async () => {
    const { row, account } = await createEncryptedHostedCleanupFixture({ sandboxId: 'connected-gone', connectedKey: 'connected-e2b-key' });
    const automation = await db.automation.create({ data: { accountId: account.id, name: 'Nightly', enabled: true, templateVersion: 1, templateCiphertext: '{}' } });
    await db.automationRun.create({ data: { id: row.admittedActionRequestId, automationId: automation.id, accountId: account.id, linkedAccountId: account.id,
        state: 'queued', attempt: 0, workflowCustodyState: 'pending', dueAt: new Date(), scheduledAt: new Date(), causeKind: 'manual',
        causeOccurredAt: new Date(), occurrenceKey: randomUUID() } });
    expect(await settleGoneHostedMachine(row.id, { signal: new AbortController().signal,
        fetch: createFakeE2bDeleteFetch({ deletedIds: ['connected-gone'], managedIdBySandboxId: new Map() }) }))
        .toEqual({ settled: true, waitingRunId: row.admittedActionRequestId });
    const after = await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.allocation).toBe('confirmed-absent');
    expect(readManagedAdmissionState(after.admittedInput)).not.toHaveProperty('hostedWakeCredentialSealed');
});

it.each(['bound', 'may-exist'] as const)("deletes a %s computer made with a connected account before its Account is erased, also without the person's link", async allocation => {
    const { row, account, secretResourceId } = await createEncryptedHostedCleanupFixture({ sandboxId: 'connected-erased', connectedKey: 'connected-e2b-key', allocation });
    await db.savedSecretResource.delete({ where: { id: secretResourceId } });
    const deletedIds: string[] = [];
    vi.stubGlobal('fetch', createFakeE2bDeleteFetch({ deletedIds, managedIdBySandboxId: new Map([['connected-erased', row.id]]) }));
    try {
        expect(await deleteAccountForErasure({ accountId: account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
    } finally { vi.unstubAllGlobals(); }
    expect(deletedIds).toEqual(['connected-erased']);
    expect(await db.managedMachine.findUnique({ where: { id: row.id } })).toBeNull();
});

it.each([['stop', 'start'], ['suspend', 'resume']] as const)('turns a computer it made for an encrypted Account off and on again when its owner presses %s and %s', async (off, on) => {
    const sandboxId = `encrypted-${off}`;
    const { row, powered, renewals, errors, startWorker, press, read } = await createPausableEncryptedComputer(sandboxId, { kind: 'until-delete' });
    const worker = startWorker();
    try {
        await worker.settled();
        // E2B turns a computer off by itself when nobody extends its time.
        expect(renewals).toHaveLength(1);
        const { machine } = await press(off);
        // So the App and the CLI leave it to the Home instead of asking the provider themselves.
        expect.soft(isManagedHomeOwnedControlV1(machine, 'machines.managed.power.set', { intent: off, when: 'now' })).toBe(true);
        await worker.settled();
        expect(powered).toEqual(['pause']);
        expect((await read()).observation).toMatchObject({ power: 'stopped' });
        await press(on);
        await worker.settled();
        expect(powered).toEqual(['pause', 'connect']);
        const after = await read();
        expect(after).toMatchObject({ desired: 'start', observation: { power: 'running' } });
        // Nothing opened stays behind, and the sealed report is the one the computer was made with.
        expect(after.launch).toEqual(row.launch);
        expect(JSON.stringify(after)).not.toContain(sandboxId);
        expect(readManagedAdmissionState(after.admittedInput).hostedTeardownCopyDataKeySealed)
            .toBe(readManagedAdmissionState(row.admittedInput).hostedTeardownCopyDataKeySealed);
        expect(errors).toEqual([]);
    } finally { await worker.stop(); }
});

it.each(['first setup', 'first setup after restart', 'used before', 'person-created', 'kept by a person', 'kept after Start', 'classified failure'] as const)('handles an ended first Run on an until-delete computer after enrollment (%s)', async kind => {
    const { account, row, powered, startWorker, read, press } = await createPausableEncryptedComputer('cancelled-setup', { kind: 'until-delete' });
    const enrolled = await read();
    await db.machine.update({ where: { id: enrolled.enrolledMachineId! }, data: {
        active: false, daemonStateVersion: kind === 'used before' ? 1 : 0,
    } });
    if (kind === 'person-created') {
        await db.managedMachine.update({ where: { id: row.id }, data: { admittedInput: {
            ...readManagedAdmissionState(enrolled.admittedInput), homeCreation: { pending: true },
        } } });
    }
    const now = new Date();
    const automation = await db.automation.create({ data: { accountId: account.id, name: 'First setup',
        enabled: true, templateVersion: 1, templateCiphertext: '{}' } });
    const run = await db.automationRun.create({ data: {
        id: row.admittedActionRequestId,
        accountId: account.id, automationId: automation.id, linkedAccountId: account.id,
        state: 'queued', causeKind: 'manual', causeOccurredAt: now, occurrenceKey: randomUUID(), scheduledAt: now, dueAt: now,
    } });
    const cancel = async () => {
        expect(await cancelAutomationRun({ accountId: account.id, runId: run.id })).toMatchObject({ state: 'cancelled' });
    };
    if (kind === 'kept after Start') await press('start');
    if (kind === 'kept by a person' || kind === 'kept after Start') {
        await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
            action: 'machines.managed.retention.update', requestId: randomUUID(), input: { homeId, managedId: row.id,
                expectedIntentRevision: (await read()).intentRevision, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } } });
    }
    if (kind === 'first setup after restart') await cancel();
    if (kind === 'classified failure') {
        await db.automationRun.update({ where: { id: run.id }, data: {
            state: 'failed', errorCode: 'provider_unavailable', workflowCustodyState: 'settled', finishedAt: new Date(),
        } });
    }
    const worker = startWorker();
    try {
        await worker.settled();
        if (kind !== 'first setup after restart' && kind !== 'classified failure') {
            expect(await read()).toMatchObject({ desired: 'start', observation: { power: 'running' } });
            await cancel();
            await worker.settled();
        }
        const shouldStop = kind === 'first setup' || kind === 'first setup after restart';
        expect(await read()).toMatchObject({
            allocation: 'bound',
            desired: shouldStop ? 'stop' : 'start',
            observation: { power: shouldStop ? 'stopped' : 'running' },
        });
        expect(powered).toEqual(shouldStop ? ['pause'] : []);
        if (kind === 'first setup') {
            await press('start');
            await worker.settled();
            expect(await read()).toMatchObject({ desired: 'start', observation: { power: 'running' } });
            expect(powered).toEqual(['pause', 'connect']);
        }
    } finally { await worker.stop(); }
});

it('turns off a computer it made for an encrypted Account when nobody has used it for the time that was set', async () => {
    const { powered, startWorker, read } = await createPausableEncryptedComputer('encrypted-unused-stop', { kind: 'unused', afterMs: 3_600_000, effect: 'stop' });
    const worker = startWorker();
    try {
        await worker.settled();
        expect(powered).toEqual(['pause']);
        expect(await read()).toMatchObject({ desired: 'stop', observation: { power: 'stopped' } });
    } finally { await worker.stop(); }
});

it("opens nothing with another computer's key, and says so to whoever presses Stop", async () => {
    const other = await createEncryptedHostedCleanupFixture({ sandboxId: 'encrypted-other' });
    const { row, powered, startWorker, press, read } = await createPausableEncryptedComputer('encrypted-swapped', { kind: 'unused', afterMs: 3_600_000, effect: 'stop' });
    await db.managedMachine.update({ where: { id: row.id }, data: { admittedInput: other.row.admittedInput as object } });
    const before = await read();
    await expect(press('stop')).rejects.toMatchObject({ code: 'computer_unreadable' });
    expect(await read()).toEqual(before);
    const worker = startWorker();
    try {
        await worker.settled();
        expect(powered).toEqual([]);
    } finally { await worker.stop(); }
});

it('leaves a computer whose setup never ended as it is when its owner presses Start: its sealed setup is not opened for that', async () => {
    const { account, row, startWorker, press, read } = await createPausableEncryptedComputer('encrypted-never-reported', { kind: 'until-delete' });
    const { enrolledMachineId } = await read();
    const signInId = await inTx(tx => createAccountSignInInTx(tx, { accountId: account.id, kind: 'terminal', method: 'hosted_managed_enrollment' }));
    await db.machine.update({ where: { id: enrolledMachineId! }, data: { active: false, daemonStateVersion: 0, signInId } });
    await db.managedMachine.update({ where: { id: row.id }, data: { desired: 'stop', observation: { observedAt: Date.now(), availability: 'present', power: 'stopped', storage: 'retained' } } });
    const worker = startWorker();
    try {
        await press('start');
        expect(readManagedAdmissionState((await read()).admittedInput).homeCreation).toBeUndefined();
    } finally { await worker.stop(); }
});

it('records a computer it made for an encrypted Account as deleted when it went silent because somebody deleted it at its provider', async () => {
    const { row, deletedIds, onGone, startWorker, read } = await createPausableEncryptedComputer('encrypted-gone', { kind: 'until-delete' });
    const { enrolledMachineId } = await read();
    await db.machine.update({ where: { id: enrolledMachineId! }, data: { daemonStateVersion: 1 } });
    // The Home has been listening for longer than any computer may be silent.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 3_600_000 });
    const worker = startWorker();
    try {
        await worker.settled();
        vi.useRealTimers();
        worker.wake();
        await worker.settled();
        deletedIds.push('encrypted-gone');
        await db.machine.update({ where: { id: enrolledMachineId! }, data: { active: false, lastActiveAt: new Date(Date.now() - 1_800_000) } });
        worker.wake();
        await worker.settled();
        await vi.waitFor(async () => expect((await read()).allocation).toBe('confirmed-absent'), { timeout: 3_000 });
        // Its silence was enough: no other step at the provider had to fail first.
        expect(onGone).toEqual([]);
        expect(readManagedAdmissionState((await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).admittedInput).hostedTeardownCopyDataKeySealed).toBeUndefined();
    } finally { vi.useRealTimers(); await worker.stop(); }
});

it('lets go of a Run that waited for a computer of an encrypted Account that is gone, and still records the computer as deleted', async () => {
    const { account, row } = await createEncryptedHostedCleanupFixture({ sandboxId: 'encrypted-gone-waiting' });
    const automation = await db.automation.create({ data: { accountId: account.id, name: 'Nightly', enabled: true, templateVersion: 1, templateCiphertext: '{}' } });
    await db.automationRun.create({ data: { id: row.admittedActionRequestId, automationId: automation.id, accountId: account.id, linkedAccountId: account.id,
        state: 'queued', attempt: 0, workflowCustodyState: 'pending', dueAt: new Date(), scheduledAt: new Date(), causeKind: 'manual',
        causeOccurredAt: new Date(), occurrenceKey: randomUUID() } });
    const settled = await settleGoneHostedMachine(row.id, { signal: new AbortController().signal,
        fetch: createFakeE2bDeleteFetch({ deletedIds: ['encrypted-gone-waiting'], managedIdBySandboxId: new Map() }) });
    expect(settled).toEqual({ settled: true, waitingRunId: row.admittedActionRequestId });
    const after = await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.allocation).toBe('confirmed-absent');
    expect(readManagedAdmissionState(after.admittedInput).hostedTeardownCopyDataKeySealed).toBeUndefined();
    expect(await db.automationRun.findUniqueOrThrow({ where: { id: row.admittedActionRequestId } })).toMatchObject({ state: 'queued', errorCode: null });
});

it("keeps an encrypted Account's computer running again once its provider key is back", async () => {
    const { row, renewals, errors, startWorker } = await createPausableEncryptedComputer('encrypted-key-back', { kind: 'until-delete' });
    const key = await db.savedSecretResource.findFirstOrThrow({ where: { ownerAccountId: row.custodianAccountId }, select: { id: true } });
    const away = await db.savedSecretResource.update({ where: key, data: { id: randomUUID() }, select: { id: true } });
    const worker = startWorker();
    try {
        await worker.settled();
        expect(renewals).toEqual([]);
        expect(errors).toContainEqual(expect.objectContaining({ code: 'automation_resource_consent_required' }));
        await db.savedSecretResource.update({ where: away, data: key });
        worker.wake();
        await worker.settled();
        expect(renewals).toHaveLength(1);
    } finally { await worker.stop(); }
});
