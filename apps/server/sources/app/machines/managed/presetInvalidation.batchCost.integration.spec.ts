import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { readSqlTelemetrySummary, withSqlTelemetryScope } from '@/utils/sqlTelemetry';
import {
    migrateAccountManagedMachinePresetsForModeInTx,
    readMachinePresetRecipientCensus,
} from './machinePresetService';

const HOME_ID = `srv_${'c'.repeat(32)}`;
const LAUNCH = {
    provider: { pluginId: 'fixture.creator', localId: 'vm' },
    schemaVersion: 1 as const,
    name: 'Fixture guest',
    choices: {},
};

async function measureSql<T>(run: () => Promise<T>): Promise<Readonly<{ result: T; sqlCount: number }>> {
    return await withSqlTelemetryScope(async () => {
        const result = await run();
        return { result, sqlCount: readSqlTelemetrySummary()?.sqlCount ?? 0 };
    });
}

describe('machinePresetService migration batch invalidation SQL cost', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-preset-migration-sql-',
            initAuth: false,
            initEncrypt: false,
            env: {
                HAPPIER_SERVER_IDENTITY_ID: HOME_ID,
                HAPPIER_SQL_TELEMETRY: '1',
            },
        });
    }, 120_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    async function seedAndMigrate(pairCount: number) {
        const accountId = `preset-mig-cost-${pairCount}-${randomUUID()}`;
        const keys = tweetnacl.box.keyPair();
        const binding = createSignedAccountContentBinding(keys.publicKey);
        await db.account.create({
            data: { id: accountId, encryptionMode: 'e2ee', ...binding },
        });

        const census = await readMachinePresetRecipientCensus({
            accountId,
            input: { homeId: HOME_ID, owner: { kind: 'account', accountId } },
        });
        if (census.kind !== 'ready') throw new Error(`Expected ready recipient census, got ${census.kind}`);

        let ownerContentPublicKeyFingerprint: string | null = null;
        const presetDirectives = [];
        const snapshotDirectives = [];

        for (let i = 0; i < pairCount; i += 1) {
            const presetId = `preset-${pairCount}-${i}-${randomUUID()}`;
            const managedId = `managed-${pairCount}-${i}-${randomUUID()}`;
            const sourceBody = { v: 1 as const, name: `Preset ${i}`, launch: LAUNCH };
            const snapshotBody = { v: 1 as const, name: `Snapshot ${i}`, launch: LAUNCH };
            const sourceContent = { t: 'plain' as const, v: sourceBody };
            const snapshotContent = { t: 'plain' as const, v: snapshotBody };

            await db.managedMachinePreset.create({
                data: {
                    id: presetId,
                    homeId: HOME_ID,
                    custodianAccountId: accountId,
                    name: '',
                    launch: { contentEncryptionMode: 'plain', content: sourceContent, recipients: [] },
                },
            });
            await db.managedMachine.create({
                data: {
                    id: managedId,
                    homeId: HOME_ID,
                    custodianAccountId: accountId,
                    presetId,
                    presetRevision: 0,
                    launch: { contentEncryptionMode: 'plain', content: snapshotContent, recipients: [] },
                    admittedActionRequestId: `req-${managedId}`,
                    admittedInput: { enrollmentAccountId: accountId },
                    allocation: 'bound',
                    retention: { kind: 'until-delete' },
                    wakeOnAcceptedMessage: false,
                },
            });

            const sealedSource = sealManagedMachinePresetContentV1({
                presetId,
                mode: 'e2ee',
                content: sourceBody,
                recipientCensus: census.recipients,
                randomBytes: tweetnacl.randomBytes,
            });
            const sealedSnapshot = sealManagedMachinePresetContentV1({
                presetId,
                mode: 'e2ee',
                content: snapshotBody,
                recipientCensus: census.recipients,
                randomBytes: tweetnacl.randomBytes,
            });

            ownerContentPublicKeyFingerprint ??= sealedSource.recipients[0]!.envelope.recipientContentPublicKeyFingerprint;
            presetDirectives.push({
                presetId,
                expectedRevision: 0,
                replacement: { ...sealedSource, recipients: [...sealedSource.recipients] },
            });
            snapshotDirectives.push({
                managedId,
                presetId,
                expectedContentEncryptionMode: 'plain' as const,
                expectedContent: snapshotContent,
                expectedRecipientEnvelope: null,
                replacement: { ...sealedSnapshot, recipients: [...sealedSnapshot.recipients] },
            });
        }

        return await measureSql(() =>
            inTx(tx => migrateAccountManagedMachinePresetsForModeInTx(tx, {
                accountId,
                fromMode: 'plain',
                toMode: 'e2ee',
                ownerContentPublicKeyFingerprint,
                directive: {
                    presets: presetDirectives,
                    snapshots: snapshotDirectives,
                },
            })),
        );
    }

    it('batches preset and managed-machine invalidations once per migration instead of per row', async () => {
        const one = await seedAndMigrate(1);
        const four = await seedAndMigrate(4);

        expect(one.result).toEqual({ status: 'applied' });
        expect(four.result).toEqual({ status: 'applied' });

        // 3 additional (preset, snapshot) pairs require only 6 CAS updateMany queries +
        // 6 per-managedId accountChange writes (down from 36 before batching preset & managed invalidations).
        const deltaSql = four.sqlCount - one.sqlCount;
        expect(deltaSql).toBe(12);
    });
});
