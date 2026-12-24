import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { APPROVAL_ARTIFACT_KINDS_V1, SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { encodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/storage/artifactStoredContent';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { checkArtifactStorageBudgetInTx } from './artifactStorageService';

const storedKind = (kindHint: string) => encodeArtifactKindV1({ kind: 'other', kindHint });

describe('approval Account exemption preserves document budget (owner R1, 2026-11-23)', () => {
    let harness: LightSqliteHarness | undefined;
    let accountId: string;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-approval-budget-', initAuth: false,
            env: { HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES: '100', HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES: '20' } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });
    beforeEach(async () => {
        // This Account already stores exactly its limit.
        accountId = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
        await db.artifact.create({ data: { id: randomUUID(), accountId, header: Buffer.alloc(0), body: Buffer.alloc(100),
            dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64') } });
    });
    const check = (nextKind: string | null, nextBodyBytes = 10) => inTx(tx => checkArtifactStorageBudgetInTx(tx, {
        accountId, artifactId: randomUUID(), nextKind, nextHeaderBytes: 0, nextBodyBytes, retainCurrentBody: false }));

    it.each(Object.values(APPROVAL_ARTIFACT_KINDS_V1))('admits %s at the Account cap but not above the document cap', async kind => {
        expect(await check(storedKind(kind))).toBeNull();
        expect(await check(storedKind(kind), 21)).toEqual({ error: 'quota_exceeded', budget: 'document', limitBytes: 20, usedBytes: 21 });
    });

    it.each([['an ordinary create', null], ['a non-approval internal consent', storedKind(SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1)]] as const)(
        'refuses %s at the Account cap with details', async (_name, kind) => {
            expect(await check(kind)).toEqual({ error: 'quota_exceeded', budget: 'account', limitBytes: 100, usedBytes: 110 });
            expect(await check(kind, 21)).toMatchObject({ budget: 'document' });
        });
});
