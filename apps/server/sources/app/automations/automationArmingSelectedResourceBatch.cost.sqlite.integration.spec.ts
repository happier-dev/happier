import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeAccountPqBindingDigestV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { AutomationArmingGrantV1Schema } from '@happier-dev/protocol/automations/automationApiV3';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, XWING_BOX_V1_OVERHEAD_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';

import { createLegacyCredentialFixtureIdentity } from '@/app/api/routes/connect/testkit/qualifiedConnectedAccountFixtureIdentity';
import { prepareArmedWorkflowGrantInTx, readTeamControllerArmingRecipientInTx } from '@/app/automations/automationArmingGrant';
import { AutomationValidationError } from '@/app/automations/automationValidation';
import { readCurrentAccountPqBindingInTx } from '@/app/encryption/accountContentKeyAdmission';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { SqliteDriverAdapterFactory } from '@/storage/sqliteDriverAdapter';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';

const HOME_ID = 'srv_arming_batch_sqlite_home';

function countTableSelects(queries: readonly string[], tableName: string): number {
    // Match only the top-level FROM table so WHERE EXISTS (SELECT ... FROM ...) subqueries
    // inside SavedSecretResource queries do not double-count TeamMembership SELECTs.
    const pattern = new RegExp(
        `^\\s*SELECT\\b(?:(?!\\bFROM\\b)[\\s\\S])*\\bFROM\\s+(?:["\`]?main["\`]?\\.)?["\`]?${tableName}["\`]?(?=[\\s,;.)]|$)`,
        'i',
    );
    return queries.filter((sql) => pattern.test(sql)).length;
}

describe('Armed-automation selectedResourceRefusalInTx batching & refusal-order contracts (SQLite)', () => {
    let harness: LightSqliteHarness | undefined;
    const capturedQueries: string[] = [];
    let captureActive = false;
    let connectSpy: ReturnType<typeof vi.spyOn> | undefined;

    beforeAll(async () => {
        const originalConnect = SqliteDriverAdapterFactory.prototype.connect;
        connectSpy = vi.spyOn(SqliteDriverAdapterFactory.prototype, 'connect')
            .mockImplementation(async function (this: SqliteDriverAdapterFactory) {
                const adapter = await originalConnect.call(this);
                const record = (q: { sql: string }) => {
                    if (captureActive) capturedQueries.push(q.sql);
                };
                const origQueryRaw = adapter.queryRaw.bind(adapter);
                adapter.queryRaw = async (q) => {
                    const res = await origQueryRaw(q);
                    record(q);
                    return res;
                };
                const origStartTx = adapter.startTransaction.bind(adapter);
                adapter.startTransaction = async (isolationLevel) => {
                    const tx = await origStartTx(isolationLevel);
                    const origTxQueryRaw = tx.queryRaw.bind(tx);
                    tx.queryRaw = async (q) => {
                        const res = await origTxQueryRaw(q);
                        record(q);
                        return res;
                    };
                    return tx;
                };
                return adapter;
            });

        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-arming-batch-sqlite-',
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: HOME_ID },
        });
    }, 180_000);

    beforeEach(() => {
        capturedQueries.length = 0;
        captureActive = false;
    });

    afterAll(async () => {
        try {
            connectSpy?.mockRestore();
        } finally {
            await harness?.close();
        }
    });

    it('batches team-credential connected services and multi-owner saved secrets in O(1) SQL while enforcing exact refusal and cross-Account isolation', async () => {
        const actor = await db.account.create({ data: { encryptionMode: 'plain', name: 'Armed Actor' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain', name: 'Outsider' } });
        const custodianA = await db.account.create({ data: { encryptionMode: 'plain', name: 'Custodian A' } });
        const custodianB = await db.account.create({ data: { encryptionMode: 'plain', name: 'Custodian B' } });
        const team = await db.team.create({ data: { name: 'Armed Resource Scale Team', paidSeats: 10 } });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: custodianA.id, role: 'owner' },
                { teamId: team.id, accountId: custodianB.id, role: 'admin' },
                { teamId: team.id, accountId: actor.id, role: 'member' },
            ],
        });

        const CONNECTED_COUNT = 8;
        const connectedResources: Array<{
            kind: 'connectedService';
            ownerAccountId: string;
            ref: { service: { pluginId: string; localId: string }; accountId: string };
            credentialRevision: string;
            teamCredentialResource: { teamId: string; resourceId: string; resourceRevision: number };
        }> = [];
        const createdTeamResources: Array<{ id: string; revision: number }> = [];

        for (let i = 0; i < CONNECTED_COUNT; i += 1) {
            const custodian = i % 2 === 0 ? custodianA : custodianB;
            const profileId = `arm-prof-${i}`;
            const identity = createLegacyCredentialFixtureIdentity({
                serviceId: 'openai-codex',
                profileId,
            });
            const credentialRevision = `csr_arm_batch_revision_0000_${String(i).padStart(4, '0')}`;
            const tokenRow = await db.serviceAccountToken.create({
                data: {
                    accountId: custodian.id,
                    vendor: 'openai-codex',
                    profileId,
                    ...identity,
                    token: Buffer.from('encrypted'),
                    metadata: {
                        v: 4,
                        storage: 'stored_envelope_v1',
                        credentialRevision,
                        values: { scopes: [] },
                    },
                },
            });
            const ref = {
                service: { pluginId: identity.servicePluginId, localId: identity.serviceLocalId },
                accountId: identity.connectedAccountId,
            };
            const teamResource = await db.teamCredentialResource.create({
                data: {
                    teamId: team.id,
                    custodianAccountId: custodian.id,
                    displayName: `Armed Cred ${i}`,
                    enabled: true,
                    revision: 3,
                    disclosureCeiling: 'brokered_only',
                    sessionUsePolicy: 'personal_allowed',
                    allMembersDeliveryMode: JSON.stringify(['brokered']),
                    allMembersAllowTeamAutomations: true,
                    sourceBindingJson: JSON.stringify({
                        v: 1,
                        kind: 'connected_account',
                        credentialIncarnation: tokenRow.id,
                        target: { kind: 'account', account: ref },
                    }),
                },
            });
            createdTeamResources.push({ id: teamResource.id, revision: teamResource.revision });
            connectedResources.push({
                kind: 'connectedService',
                ownerAccountId: custodian.id,
                ref,
                credentialRevision,
                teamCredentialResource: {
                    teamId: team.id,
                    resourceId: teamResource.id,
                    resourceRevision: teamResource.revision,
                },
            });
        }

        const SAVED_OWNER_COUNT = 4;
        const savedResources: Array<{
            kind: 'savedSecret';
            ownerAccountId: string;
            resourceId: string;
            resourceRevision: number;
        }> = [];
        for (let i = 0; i < SAVED_OWNER_COUNT; i += 1) {
            const secretOwner = await db.account.create({ data: { encryptionMode: 'plain', name: `Secret Owner ${i}` } });
            const secret = await db.savedSecretResource.create({
                data: {
                    ownerAccountId: secretOwner.id,
                    displayName: `Shared Secret ${i}`,
                    kind: 'api_key',
                    encryptionMode: 'plain',
                    revision: 2,
                    storedContent: JSON.stringify({ t: 'plain', v: { value: `secret-${i}` } }),
                },
            });
            await db.savedSecretAccountGrant.create({
                data: {
                    resourceId: secret.id,
                    accountId: actor.id,
                    createdByAccountId: secretOwner.id,
                    allowTeamAutomations: true,
                },
            });
            savedResources.push({
                kind: 'savedSecret',
                ownerAccountId: secretOwner.id,
                resourceId: secret.id,
                resourceRevision: secret.revision,
            });
        }

        const allResources = [...savedResources, ...connectedResources];
        const target = { machineId: 'nonexistent-controller-machine', installationId: 'install-1' };

        // 1. Authorized actor passes selectedResourceRefusalInTx (proceeds to Machine lookup) in O(1) SQL.
        capturedQueries.length = 0;
        captureActive = true;
        try {
            await inTx((tx) =>
                readTeamControllerArmingRecipientInTx(
                    tx,
                    { accountId: actor.id, homeId: HOME_ID, resources: allResources },
                    target,
                ),
            );
        } finally {
            captureActive = false;
        }
        const actorQueries = [...capturedQueries];
        const teamCredSelects = countTableSelects(actorQueries, 'TeamCredentialResource');
        const teamMembershipSelects = countTableSelects(actorQueries, 'TeamMembership');
        const serviceTokenSelects = countTableSelects(actorQueries, 'ServiceAccountToken');
        const savedSecretSelects = countTableSelects(actorQueries, 'SavedSecretResource');
        const machineSelects = countTableSelects(actorQueries, 'Machine');

        expect(machineSelects).toBeGreaterThanOrEqual(1);
        expect(teamCredSelects).toBeLessThanOrEqual(1);
        expect(teamMembershipSelects).toBeLessThanOrEqual(1);
        expect(serviceTokenSelects).toBeLessThanOrEqual(1);
        expect(savedSecretSelects).toBeLessThanOrEqual(2);

        // 2. Cross-Account / outsider actor is refused BEFORE reaching Machine resolution.
        capturedQueries.length = 0;
        captureActive = true;
        let outsiderResult: unknown;
        try {
            outsiderResult = await inTx((tx) =>
                readTeamControllerArmingRecipientInTx(
                    tx,
                    { accountId: outsider.id, homeId: HOME_ID, resources: connectedResources },
                    target,
                ),
            );
        } finally {
            captureActive = false;
        }
        expect(outsiderResult).toBeNull();
        expect(countTableSelects(capturedQueries, 'Machine')).toBe(0);

        // 3. Stale credentialRevision on 1 of 8 connected services fails closed BEFORE Machine resolution.
        const staleCredentialResources = connectedResources.map((r, idx) =>
            idx === CONNECTED_COUNT - 1 ? { ...r, credentialRevision: 'csr_stale_revision_9999_00000000' } : r,
        );
        capturedQueries.length = 0;
        captureActive = true;
        let staleCredResult: unknown;
        try {
            staleCredResult = await inTx((tx) =>
                readTeamControllerArmingRecipientInTx(
                    tx,
                    { accountId: actor.id, homeId: HOME_ID, resources: staleCredentialResources },
                    target,
                ),
            );
        } finally {
            captureActive = false;
        }
        expect(staleCredResult).toBeNull();
        expect(countTableSelects(capturedQueries, 'Machine')).toBe(0);

        // 4. Stale SavedSecret revision on 1 of 4 owners fails closed BEFORE Machine resolution.
        const staleSavedResources = savedResources.map((r, idx) =>
            idx === SAVED_OWNER_COUNT - 1 ? { ...r, resourceRevision: r.resourceRevision + 1 } : r,
        );
        capturedQueries.length = 0;
        captureActive = true;
        let staleSavedResult: unknown;
        try {
            staleSavedResult = await inTx((tx) =>
                readTeamControllerArmingRecipientInTx(
                    tx,
                    { accountId: actor.id, homeId: HOME_ID, resources: staleSavedResources },
                    target,
                ),
            );
        } finally {
            captureActive = false;
        }
        expect(staleSavedResult).toBeNull();
        expect(countTableSelects(capturedQueries, 'Machine')).toBe(0);

        // 5. Resource without allowTeamAutomations fails closed BEFORE Machine resolution.
        await db.teamCredentialResource.update({
            where: { id: createdTeamResources[0]!.id },
            data: { allMembersAllowTeamAutomations: false },
        });
        capturedQueries.length = 0;
        captureActive = true;
        let disallowedAutomationResult: unknown;
        try {
            disallowedAutomationResult = await inTx((tx) =>
                readTeamControllerArmingRecipientInTx(
                    tx,
                    { accountId: actor.id, homeId: HOME_ID, resources: connectedResources },
                    target,
                ),
            );
        } finally {
            captureActive = false;
        }
        expect(disallowedAutomationResult).toBeNull();
        expect(countTableSelects(capturedQueries, 'Machine')).toBe(0);
    });

    it('preserves exact left-to-right typed refusal code through prepareArmedWorkflowGrantInTx when stale credentialRevision and allowTeamAutomations=false are swapped', async () => {
        const actor = await createRotatedE2eeAccount({ seed: 71 });
        const custodian = await db.account.create({ data: { encryptionMode: 'plain', name: 'Order Custodian' } });
        const team = await db.team.create({ data: { name: 'Arming Refusal Order Team', paidSeats: 5 } });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: custodian.id, role: 'owner' },
                { teamId: team.id, accountId: actor.accountId, role: 'member' },
            ],
        });

        const controllerMachineId = randomUUID();
        await db.machine.create({
            data: {
                id: controllerMachineId,
                accountId: actor.accountId,
                kind: 'persistent',
                accessClass: 'full',
                installationId: randomUUID(),
                metadata: '{}',
            },
        });

        const createTeamResource = async (label: string, allowTeamAutomations: boolean) => {
            const identity = createLegacyCredentialFixtureIdentity({
                serviceId: 'openai-codex',
                profileId: `order-${label}`,
            });
            const credentialRevision = `csr_order_rev_${label}_000001`;
            const tokenRow = await db.serviceAccountToken.create({
                data: {
                    accountId: custodian.id,
                    vendor: 'openai-codex',
                    profileId: `order-${label}`,
                    ...identity,
                    token: Buffer.from('encrypted'),
                    metadata: {
                        v: 4,
                        storage: 'stored_envelope_v1',
                        credentialRevision,
                        values: { scopes: [] },
                    },
                },
            });
            const ref = {
                service: { pluginId: identity.servicePluginId, localId: identity.serviceLocalId },
                accountId: identity.connectedAccountId,
            };
            const row = await db.teamCredentialResource.create({
                data: {
                    teamId: team.id,
                    custodianAccountId: custodian.id,
                    displayName: `Order Cred ${label}`,
                    enabled: true,
                    revision: 1,
                    disclosureCeiling: 'brokered_only',
                    sessionUsePolicy: 'personal_allowed',
                    allMembersDeliveryMode: JSON.stringify(['brokered']),
                    allMembersAllowTeamAutomations: allowTeamAutomations,
                    sourceBindingJson: JSON.stringify({
                        v: 1,
                        kind: 'connected_account',
                        credentialIncarnation: tokenRow.id,
                        target: { kind: 'account', account: ref },
                    }),
                },
            });
            return {
                kind: 'connectedService' as const,
                ownerAccountId: custodian.id,
                ref,
                credentialRevision,
                teamCredentialResource: {
                    teamId: team.id,
                    resourceId: row.id,
                    resourceRevision: row.revision,
                },
            };
        };

        const resource1Current = await createTeamResource('stale', true);
        const resource1Stale = {
            ...resource1Current,
            credentialRevision: 'csr_order_rev_stale_999999',
        };
        const resource2Disallowed = await createTeamResource('disallowed', false);

        const automationId = randomUUID();
        const presetId = randomUUID();
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            v: 2,
            templateVersion: 1,
            triggerEvidence: null,
            workflow: {
                t: 'plain',
                v: {
                    workspace: { directory: '/repo' },
                    executionTarget: { kind: 'session' },
                    inlineDefinition: {
                        version: 1,
                        blocks: [{
                            kind: 'action',
                            id: 'notice',
                            actionId: 'notifications.notify_me',
                            input: { message: { kind: 'literal', value: 'Arming order test' } },
                        }],
                    },
                },
            },
            presetTarget: { homeId: HOME_ID, presetId, controllerMachineId },
        });
        if (recipe.kind !== 'available') throw new Error('Expected valid workflow recipe fixture');

        const signing = await inTx((tx) => readCurrentAccountPqBindingInTx(tx, actor.accountId));
        if (!signing) throw new Error('Expected enrolled PQ binding for actor');
        const recipientBindingDigest = computeAccountPqBindingDigestV1(signing.proof);

        const sealedBytes = new Uint8Array(XWING_BOX_V1_OVERHEAD_BYTES + 32);
        sealedBytes[0] = ENCRYPTED_DATA_KEY_OTHER_TAG;
        const sealedContent = encodeBase64(sealedBytes, 'base64');

        const admit = (resources: readonly (typeof resource1Stale)[]) => inTx((tx) =>
            prepareArmedWorkflowGrantInTx(tx, {
                accountId: actor.accountId,
                automationId,
                enabled: true,
                scopeSessionId: null,
                templateCiphertext: recipe.serialized,
                templateVersion: 1,
                grant: AutomationArmingGrantV1Schema.parse({
                    v: 1,
                    homeId: HOME_ID,
                    automationId,
                    templateVersion: 1,
                    armingGrantId: randomUUID(),
                    recipientBindingDigest,
                    sealedContent,
                    resources,
                }),
            }),
        );

        // Order A: [resource1 (stale credentialRevision), resource2 (allowTeamAutomations=false)]
        // -> must report resource1's cause first: automation_rearm_required.
        await expect(admit([resource1Stale, resource2Disallowed])).rejects.toThrow(AutomationValidationError);
        await expect(admit([resource1Stale, resource2Disallowed])).rejects.toMatchObject({
            message: 'automation_rearm_required',
        });

        // Order B (swapped): [resource2 (allowTeamAutomations=false), resource1 (stale credentialRevision)]
        // -> must report resource2's cause first: automation_resource_consent_required.
        await expect(admit([resource2Disallowed, resource1Stale])).rejects.toThrow(AutomationValidationError);
        await expect(admit([resource2Disallowed, resource1Stale])).rejects.toMatchObject({
            message: 'automation_resource_consent_required',
        });
    });
});
