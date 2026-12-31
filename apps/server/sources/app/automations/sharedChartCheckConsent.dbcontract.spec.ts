import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import type { LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createSharedChartCheckConsentFixture } from './sharedChartCheckConsent.testkit';

describe('Shared Chart Check database contract', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: 'happier-shared-chart-check-contract-', initEncrypt: true,
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    async function fixture() {
        return await createSharedChartCheckConsentFixture('plain', {
            harness: harness as unknown as LightSqliteHarness,
        });
    }

    async function accept(f: Awaited<ReturnType<typeof fixture>>, accountId: string) {
        const asked = await f.consent(accountId, { kind: 'ask' });
        if (asked.consent.kind !== 'viewer' || !asked.consent.myConsent) throw new Error('Expected a viewer question');
        await f.consent(f.ownerId, {
            kind: 'answer', decision: 'accept', requestId: asked.consent.myConsent.requestId,
        });
        return asked.consent.myConsent.requestId;
    }

    it('erases one of two recipients and preserves the other recipient', async () => {
        const f = await fixture();
        const otherRecipientId = await f.createViewer();
        await f.grant();
        await f.grant(otherRecipientId);
        const firstRequestId = await accept(f, f.viewerId);
        const secondRequestId = await accept(f, otherRecipientId);

        await expect(deleteAccountForErasure({ accountId: f.viewerId }))
            .resolves.toMatchObject({ status: 'deleted' });
        expect(await db.account.findUnique({ where: { id: f.viewerId } })).toBeNull();
        const trigger = await db.automationTrigger.findUniqueOrThrow({
            where: { id: f.triggerId }, select: { sharedChartNoticeRecipientsJson: true },
        });
        expect(JSON.parse(trigger.sharedChartNoticeRecipientsJson ?? '[]')).toEqual([
            { accountId: otherRecipientId, state: 'accepted', requestId: secondRequestId },
        ]);
        expect(firstRequestId).not.toBe(secondRequestId);
    });

    it('deletes an Account that is not present in any recipient list', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await expect(deleteAccountForErasure({ accountId: account.id }))
            .resolves.toMatchObject({ status: 'deleted' });
        expect(await db.account.findUnique({ where: { id: account.id } })).toBeNull();
    });

    it('writes and reads one accepted recipient through the real provider column', async () => {
        const f = await fixture();
        await f.grant();
        const requestId = await accept(f, f.viewerId);
        const trigger = await db.automationTrigger.findUniqueOrThrow({
            where: { id: f.triggerId }, select: { sharedChartNoticeRecipientsJson: true },
        });
        expect(JSON.parse(trigger.sharedChartNoticeRecipientsJson ?? '[]')).toEqual([
            { accountId: f.viewerId, state: 'accepted', requestId },
        ]);
    });
});
