import { randomBytes, randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { SavedSecretResourceStoredContentV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { HOSTED_SANDBOX_DELETE_AFTER_MS } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import {
    openManagedMachinePresetRecipientProjectionWithDataKeyV1,
    replaceManagedMachinePresetLaunchNameV1,
    sealManagedMachinePresetContentV1,
} from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';

import {
    readArmedWorkflowStartForRunInTx,
    withdrawQueuedArmedWorkflowStartsInTx,
} from '@/app/automations/automationArmingGrant';
import { encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { prismaRuntime } from '@/storage/prisma';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import {
    destroyHostedPresetMachine,
    eraseHostedMachinesForAccount,
    listHostedManagedMachineIdsForAccountInTx,
    sealHostedTeardownCopyDataKey,
} from './hostedMachineCleanup';
import { readManagedAdmissionState, readStoredOpaquePresetLaunch, storeOpaquePresetLaunch } from './managedRows';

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
    expect(await inTx(tx => listHostedManagedMachineIdsForAccountInTx(tx, account.id, {}))).toEqual([]);
});

it('allows self-host erasure without a Home ID only when the retired Account has no hosted Machine custody', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain', status: 'disabled' } });

    expect(await eraseHostedMachinesForAccount(account.id, {})).toBe(true);

    await createManagedRow({ custodianAccountId: account.id });
    expect(await eraseHostedMachinesForAccount(account.id, {})).toBe(false);
});

async function createEncryptedHostedCleanupFixture(input: Readonly<{
    sandboxId: string;
    accountStatus?: 'active' | 'disabled';
    hostedLifecycle?: Readonly<{
        state: 'running' | 'stopped' | 'archived';
        stoppedAt?: number;
        archiveAt: number | null;
        deleteAt: number | null;
    }>;
}>) {
    const accountKeys = tweetnacl.box.keyPair();
    const account = await db.account.create({
        data: {
            encryptionMode: 'e2ee',
            ...(input.accountStatus ? { status: input.accountStatus } : {}),
        },
    });
    const secretResourceId = randomUUID();
    await db.savedSecretResource.create({
        data: {
            id: secretResourceId,
            ownerAccountId: account.id,
            displayName: 'E2B Hosted Key',
            kind: 'token',
            encryptionMode: 'plain',
            revision: 1,
            storedContent: encodeSensitiveContentForAtRestStorage({
                ownerAccountId: account.id,
                resourceId: secretResourceId,
                contentSchema: SavedSecretResourceStoredContentV1Schema,
                content: {
                    t: 'plain',
                    v: {
                        v: 1,
                        name: 'E2B Hosted Key',
                        kind: 'token',
                        value: 'e2b-test-secret-key',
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
    const authored = sealManagedMachinePresetContentV1({
        presetId,
        mode: 'e2ee',
        copyDataKey,
        randomBytes: n => new Uint8Array(randomBytes(n)),
        recipientCensus: [{
            account: { kind: 'account', accountId: account.id, firstName: account.id, lastName: null, username: account.id, avatarUrl: null },
            readiness: {
                status: 'available',
                contentPublicKey: encodeBase64(accountKeys.publicKey, 'base64'),
                contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(accountKeys.publicKey),
            },
            envelopeStatus: 'prepared',
        }],
        content: {
            v: 1,
            name: 'Scoped Copy E2B Sandbox',
            launch,
        },
    });
    const boundContent = replaceManagedMachinePresetLaunchNameV1({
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
            allocation: 'bound',
            bootstrapCredentialRef: { kind: 'shared_resource', resourceId: secretResourceId, resourceRevision: 1 },
        },
    });
    return { account, presetId, copyDataKey, row };
}

function createFakeE2bDeleteFetch(options: Readonly<{
    refuseDelete?: () => boolean;
    deletedIds: string[];
    managedIdBySandboxId: ReadonlyMap<string, string>;
}>): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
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

it('Proof 1: opt-out revokes start authority immediately while delete-only copyDataKey still completes teardown', async () => {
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
            accountId: account.id,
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

    // Teardown still completes using the held delete-only copyDataKey even after start authority is revoked.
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

    // Re-sealed encrypted snapshot opens with the same copyDataKey and records the terminal delete result.
    const storedLaunch = readStoredOpaquePresetLaunch(after.launch);
    const opened = await openManagedMachinePresetRecipientProjectionWithDataKeyV1({
        presetId,
        projection: { content: storedLaunch.content, recipientEnvelope: storedLaunch.recipients[0]!.envelope },
        openDataKey: async () => copyDataKey.slice(),
    });
    expect(opened?.nativeControlResult).toEqual({ kind: 'delete', result: { kind: 'confirmed' } });

    // Also verify eraseHostedMachinesForAccount completes teardown for a disabled Account with encrypted snapshot.
    const erasedSandboxId = 'sbx-scoped-copy-proof-1-erasure';
    const disabledFixture = await createEncryptedHostedCleanupFixture({
        sandboxId: erasedSandboxId,
        accountStatus: 'disabled',
    });
    const erasedIds: string[] = [];
    vi.stubGlobal('fetch', createFakeE2bDeleteFetch({
        deletedIds: erasedIds,
        managedIdBySandboxId: new Map([[erasedSandboxId, disabledFixture.row.id]]),
    }));
    try {
        expect(await eraseHostedMachinesForAccount(disabledFixture.account.id, { HAPPIER_SERVER_IDENTITY_ID: homeId })).toBe(true);
    } finally {
        vi.unstubAllGlobals();
    }
    expect(erasedIds).toEqual([erasedSandboxId]);
    const erasedRow = await db.managedMachine.findUniqueOrThrow({ where: { id: disabledFixture.row.id } });
    expect(erasedRow.allocation).toBe('confirmed-absent');
    expect(readManagedAdmissionState(erasedRow.admittedInput).hostedTeardownCopyDataKeySealed).toBeUndefined();
});

it('Proof 2: erases copyDataKey in the same transaction as terminal destroy and on +30d unreachable cleanup', async () => {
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

    // 2b: At +30d cleanup terminal when provider is unreachable, retires row AND erases copyDataKey in the same transaction.
    const sandboxB = 'sbx-scoped-copy-proof-2b';
    const stoppedAt = Date.parse('2026-11-01T00:00:00Z');
    const deleteAt = stoppedAt + HOSTED_SANDBOX_DELETE_AFTER_MS;
    const fixtureB = await createEncryptedHostedCleanupFixture({
        sandboxId: sandboxB,
        hostedLifecycle: { state: 'stopped', stoppedAt, archiveAt: null, deleteAt },
    });
    const deletedB: string[] = [];
    const unreachableFetch = createFakeE2bDeleteFetch({
        refuseDelete: () => true,
        deletedIds: deletedB,
        managedIdBySandboxId: new Map([[sandboxB, fixtureB.row.id]]),
    });

    // Before +30d: unreachable provider does NOT retire or erase copyDataKey.
    expect(await destroyHostedPresetMachine(fixtureB.row, {
        signal: new AbortController().signal,
        fetch: unreachableFetch,
        now: () => new Date(deleteAt - 60_000),
    })).toBe(false);
    const beforeDeadline = await db.managedMachine.findUniqueOrThrow({ where: { id: fixtureB.row.id } });
    expect(beforeDeadline.archivedAt).toBeNull();
    expect(readManagedAdmissionState(beforeDeadline.admittedInput).hostedTeardownCopyDataKeySealed).toEqual(expect.any(String));

    // At/after +30d: unreachable provider settles terminal retirement AND erases copyDataKey in the same transaction.
    expect(await destroyHostedPresetMachine(beforeDeadline, {
        signal: new AbortController().signal,
        fetch: unreachableFetch,
        now: () => new Date(deleteAt + 1_000),
    })).toBe(true);
    expect(deletedB).toEqual([]);
    const afterB = await db.managedMachine.findUniqueOrThrow({ where: { id: fixtureB.row.id } });
    expect(afterB.archivedAt).not.toBeNull();
    expect(afterB.cleanup).toEqual({ disposition: 'unavailable', reason: 'manual_responsibility' });
    expect(readManagedAdmissionState(afterB.admittedInput).hostedTeardownCopyDataKeySealed).toBeUndefined();
});
