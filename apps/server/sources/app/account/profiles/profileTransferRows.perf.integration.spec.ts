import { randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
} from '@happier-dev/protocol';
import { ProfileRecordV1Schema } from '@happier-dev/protocol/profiles/profileRecordSchemaV1';
import { ProfileTransferMutationV1Schema } from '@happier-dev/protocol/profiles/profileTransferV1';

import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { PROFILE_ACCOUNT_KV_PREFIX, PROFILE_TRANSFER_ACCOUNT_KV_KEY } from '@/app/kv/accountScopedKv';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { mutateProfileTransfer } from './profileTransferRows';

describe('Profile transfer inventory artifact verification batch cost contract (W34-K)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'w34k-profile-transfer-perf-',
            env: {
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: 'none',
            },
            initEncrypt: true,
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    beforeEach(async () => {
        harness.resetEnv();
        process.env.HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST = 'none';
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.userKVStore.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function seedArtifactBackedProfiles(count: number) {
        const account = await db.account.create({
            data: { encryptionMode: 'plain' },
            select: { id: true },
        });
        const inventory: Array<
            | { kind: 'account_row'; id: string; revision: number }
            | { kind: 'artifact'; id: string; revision: { headerVersion: number; bodyVersion: number } }
        > = [];

        for (let index = 0; index < count; index += 1) {
            const artifactId = randomUUID();
            const profileId = randomUUID();
            const launchProfilePayload = {
                kind: 'launch-profile.v1' as const,
                profile: {
                    v: 2 as const,
                    id: profileId,
                    name: `Profile ${index}`,
                    extraEnvironmentVariables: [],
                    defaultPermissionModeByTargetKey: {},
                    defaultPersistenceModeByTargetKey: {},
                    compatibilityByTargetKey: {},
                    createdAt: 1,
                    updatedAt: 1,
                },
                secretBindings: {},
            };
            const created = await createArtifact({
                actorUserId: account.id,
                artifactId,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({
                    kind: 'launch-profile.v1',
                    profileId,
                    name: `Profile ${index}`,
                    title: `Profile ${index}`,
                })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({
                    body: JSON.stringify(launchProfilePayload),
                })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            });
            if (!created.ok) throw new Error(created.error);

            const record = ProfileRecordV1Schema.parse({
                v: 1,
                id: profileId,
                enabled: true,
                promptStack: [],
                skillSeeds: [],
                secretBindings: {},
                definition: {
                    kind: 'artifact',
                    artifactId,
                },
            });

            await db.userKVStore.create({
                data: {
                    accountId: account.id,
                    key: `${PROFILE_ACCOUNT_KV_PREFIX}${profileId}`,
                    version: 0,
                    value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: record })),
                },
            });
            inventory.push({ kind: 'account_row', id: profileId, revision: 0 });
            inventory.push({
                kind: 'artifact',
                id: artifactId,
                revision: {
                    headerVersion: created.artifact.headerVersion,
                    bodyVersion: created.artifact.bodyVersion,
                },
            });
        }

        const preparedControl = {
            v: 1,
            phase: 'prepared' as const,
            sourceSettingsVersion: 0,
            migratedLogicalRevision: 0,
            inventory,
        };
        await db.userKVStore.create({
            data: {
                accountId: account.id,
                key: PROFILE_TRANSFER_ACCOUNT_KV_KEY,
                version: 0,
                value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: preparedControl })),
            },
        });

        const mutation = ProfileTransferMutationV1Schema.parse({
            operation: 'activate',
            sourceSettingsVersion: 0,
            expectedRevision: 0,
            inventory,
            content: { t: 'plain', v: { ...preparedControl, phase: 'active' } },
        });
        return { accountId: account.id, mutation, inventory };
    }

    it('verifies 20 artifact-backed profiles in O(1) batched artifact SQL instead of 20 N+1 readArtifactForCallerInTx loops', async () => {
        const { accountId, mutation } = await seedArtifactBackedProfiles(20);

        const { result, summary } = await captureSqlTelemetry(() =>
            mutateProfileTransfer({ accountId, mutation }),
        );

        expect(result).toMatchObject({ status: 'updated', revision: 1 });
        // Cost contract: batched readArtifactsForCallerInTx keeps total SQL bounded (~18-24 statements)
        // instead of 20 * N+1 per-artifact reads (~80-130 statements before).
        expect(summary?.sqlCount ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(32);
    });

    it('preserves invalid-reference and inventory-incomplete refusals with batched artifact reads', async () => {
        const { accountId, mutation, inventory } = await seedArtifactBackedProfiles(2);
        const firstArtifact = inventory.find((entry) => entry.kind === 'artifact')!;
        await db.artifact.update({
            where: { id: firstArtifact.id },
            data: { headerVersion: { increment: 1 } },
        });
        expect(await mutateProfileTransfer({ accountId, mutation })).toEqual({
            status: 'inventory-incomplete',
        });
        await db.artifact.update({
            where: { id: firstArtifact.id },
            data: { headerVersion: { decrement: 1 } },
        });

        const foreignOwner = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const foreignArtifactId = randomUUID();
        const created = await createArtifact({
            actorUserId: foreignOwner.id,
            artifactId: foreignArtifactId,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'profile.definition.v1', title: 'Foreign' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ v: 1 })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        if (!created.ok) throw new Error(created.error);

        const foreignInventory = [
            ...inventory,
            {
                kind: 'artifact' as const,
                id: foreignArtifactId,
                revision: {
                    headerVersion: created.artifact.headerVersion,
                    bodyVersion: created.artifact.bodyVersion,
                },
            },
        ];
        await db.userKVStore.update({
            where: { accountId_key: { accountId, key: PROFILE_TRANSFER_ACCOUNT_KV_KEY } },
            data: {
                value: new TextEncoder().encode(JSON.stringify({
                    t: 'plain',
                    v: {
                        v: 1,
                        phase: 'prepared',
                        sourceSettingsVersion: 0,
                        migratedLogicalRevision: 0,
                        inventory: foreignInventory,
                    },
                })),
            },
        });
        const foreignMutation = ProfileTransferMutationV1Schema.parse({
            ...mutation,
            inventory: foreignInventory,
            content: {
                t: 'plain',
                v: {
                    v: 1,
                    phase: 'active',
                    sourceSettingsVersion: 0,
                    migratedLogicalRevision: 0,
                    inventory: foreignInventory,
                },
            },
        });
        expect(await mutateProfileTransfer({ accountId, mutation: foreignMutation })).toEqual({
            status: 'invalid-reference',
        });
    });
});
