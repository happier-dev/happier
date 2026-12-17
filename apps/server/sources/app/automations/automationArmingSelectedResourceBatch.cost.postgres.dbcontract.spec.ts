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
import { initEncrypt } from '@/modules/encrypt';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';

const HOME_ID = 'srv_arming_batch_postgres_home';

function countTableSelects(queries: readonly string[], tableName: string): number {
    const pattern = new RegExp(
        `^\\s*SELECT\\b(?:(?!\\bFROM\\b)[\\s\\S])*\\bFROM\\s+(?:["\`]?public["\`]?\\.)?["\`]?${tableName}["\`]?(?=[\\s,;.)]|$)`,
        'i',
    );
    return queries.filter((sql) => pattern.test(sql)).length;
}

describe.skipIf(process.env.HAPPIER_DB_PROVIDER !== 'postgres')('Armed automation resource batching and refusal order (PostgreSQL)', () => {
    const capturedQueries: string[] = [];
    let captureActive = false;

    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Run with the disposable PostgreSQL DB-contract harness');
        }
        vi.stubEnv('HANDY_MASTER_SECRET', 'arming-batch-postgres-test-only');
        vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', HOME_ID);
        await initEncrypt();
        initDbPostgres({
            onDriverStatement: (stmt) => {
                if (captureActive) capturedQueries.push(stmt.query);
            },
        });
        await db.$connect();
    });

    beforeEach(() => {
        capturedQueries.length = 0;
        captureActive = false;
    });

    afterAll(async () => {
        await shutdownDbClient();
        vi.unstubAllEnvs();
    });

    it('batches team-credential connected services and multi-owner saved secrets in O(1) SQL on migrated PostgreSQL', async () => {
        const actor = await db.account.create({ data: { encryptionMode: 'plain', name: 'PG Armed Actor' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain', name: 'PG Outsider' } });
        const custodianA = await db.account.create({ data: { encryptionMode: 'plain', name: 'PG Custodian A' } });
        const custodianB = await db.account.create({ data: { encryptionMode: 'plain', name: 'PG Custodian B' } });
        const team = await db.team.create({ data: { name: 'PG Armed Resource Scale Team', paidSeats: 10 } });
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
        for (let i = 0; i < CONNECTED_COUNT; i += 1) {
            const custodian = i % 2 === 0 ? custodianA : custodianB;
            const profileId = `pg-arm-prof-${i}`;
            const identity = createLegacyCredentialFixtureIdentity({
                serviceId: 'openai-codex',
                profileId,
            });
            const credentialRevision = `csr_pg_arm_batch_revision_0000_${String(i).padStart(4, '0')}`;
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
                    displayName: `PG Armed Cred ${i}`,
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

        const savedResources: Array<{
            kind: 'savedSecret';
            ownerAccountId: string;
            resourceId: string;
            resourceRevision: number;
        }> = [];
        for (let i = 0; i < 4; i += 1) {
            const secretOwner = await db.account.create({ data: { encryptionMode: 'plain', name: `PG Secret Owner ${i}` } });
            const secret = await db.savedSecretResource.create({
                data: {
                    ownerAccountId: secretOwner.id,
                    displayName: `PG Shared Secret ${i}`,
                    kind: 'api_key',
                    encryptionMode: 'plain',
                    revision: 2,
                    storedContent: JSON.stringify({ t: 'plain', v: { value: `pg-secret-${i}` } }),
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

        const target = { machineId: 'nonexistent-pg-controller', installationId: 'pg-install-1' };
        capturedQueries.length = 0;
        captureActive = true;
        try {
            await inTx((tx) =>
                readTeamControllerArmingRecipientInTx(
                    tx,
                    { accountId: actor.id, homeId: HOME_ID, resources: [...savedResources, ...connectedResources] },
                    target,
                ),
            );
        } finally {
            captureActive = false;
        }
        const actorQueries = [...capturedQueries];
        expect(countTableSelects(actorQueries, 'Machine')).toBeGreaterThanOrEqual(1);
        expect(countTableSelects(actorQueries, 'TeamCredentialResource')).toBeLessThanOrEqual(1);
        expect(countTableSelects(actorQueries, 'TeamMembership')).toBeLessThanOrEqual(1);
        expect(countTableSelects(actorQueries, 'ServiceAccountToken')).toBeLessThanOrEqual(1);
        expect(countTableSelects(actorQueries, 'SavedSecretResource')).toBeLessThanOrEqual(2);

        // Cross-Account outsider fails closed before Machine lookup.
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
    });

    it('preserves exact left-to-right typed refusal code through prepareArmedWorkflowGrantInTx on migrated PostgreSQL', async () => {
        const actor = await createRotatedE2eeAccount({ seed: 73 });
        const custodian = await db.account.create({ data: { encryptionMode: 'plain', name: 'PG Order Custodian' } });
        const team = await db.team.create({ data: { name: 'PG Arming Refusal Order Team', paidSeats: 5 } });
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
                profileId: `pg-order-${label}`,
            });
            const credentialRevision = `csr_pg_order_rev_${label}_000001`;
            const tokenRow = await db.serviceAccountToken.create({
                data: {
                    accountId: custodian.id,
                    vendor: 'openai-codex',
                    profileId: `pg-order-${label}`,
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
                    displayName: `PG Order Cred ${label}`,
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

        const resource1Stale = {
            ...(await createTeamResource('stale', true)),
            credentialRevision: 'csr_pg_order_rev_stale_999999',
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
                            input: { message: { kind: 'literal', value: 'PG arming order test' } },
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

        await expect(admit([resource1Stale, resource2Disallowed])).rejects.toThrow(AutomationValidationError);
        await expect(admit([resource1Stale, resource2Disallowed])).rejects.toMatchObject({
            message: 'automation_rearm_required',
        });

        await expect(admit([resource2Disallowed, resource1Stale])).rejects.toThrow(AutomationValidationError);
        await expect(admit([resource2Disallowed, resource1Stale])).rejects.toMatchObject({
            message: 'automation_resource_consent_required',
        });
    });
});
