import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { db } from '@/storage/db';
import { openTeamCredentialQuotaBroker } from './quotaBrokerAdmission';

describe('quotaBrokerAdmission query cost', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'quota-broker-query-cost-',
            initAuth: false,
        });
    }, 180_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it('reads TeamCredentialResource once per source during quota broker admission and still fails closed when disabled', async () => {
        const custodian = await db.account.create({
            data: { publicKey: 'pk-custodian-quota-cost-1', encryptionMode: 'plain' },
        });
        const recipient = await db.account.create({
            data: { publicKey: 'pk-recipient-quota-cost-1', encryptionMode: 'plain' },
        });
        const team = await db.team.create({
            data: {
                name: 'Quota Cost Team',
            },
        });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: custodian.id, role: 'owner', status: 'active' },
                { teamId: team.id, accountId: recipient.id, role: 'member', status: 'active' },
            ],
        });
        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: custodian.id,
                displayName: 'Shared Quota Source',
                enabled: true,
                quotaVisible: true,
                disclosureCeiling: 'brokered_only',
                sessionUsePolicy: 'personal_allowed',
                allMembersDeliveryMode: 'brokered',
                sourceBindingJson: JSON.stringify({
                    v: 1,
                    kind: 'connected_account',
                    target: { account: { service: 'openai-codex', accountId: 'acct-1' } },
                    credentialIncarnation: 'inc-1',
                }),
            },
        });

        const requests: Array<{ model?: string; action: string }> = [];
        const stopObserving = observeSqliteRequests({
            before(request) {
                requests.push({ model: request.model, action: request.action });
            },
        });
        try {
            await openTeamCredentialQuotaBroker({
                actorAccountId: recipient.id,
                request: {
                    v: 4,
                    resourceId: resource.id,
                    consumer: { kind: 'account' },
                },
                readCurrentPresence: async () => ({
                    initiatorPresence: null,
                    brokerPresence: new Map(),
                }),
                nowMs: Date.now(),
                grantId: 'grant-cost-1',
                signal: new AbortController().signal,
            });
        } finally {
            stopObserving();
        }

        const resourceReads = requests.filter(
            (r) => r.model === 'TeamCredentialResource' && r.action === 'findUnique',
        );
        expect(resourceReads).toHaveLength(1);

        // Real-change control: disabling the resource must fail closed with 'disabled'.
        await db.teamCredentialResource.update({
            where: { id: resource.id },
            data: { enabled: false },
        });
        const disabledResult = await openTeamCredentialQuotaBroker({
            actorAccountId: recipient.id,
            request: {
                v: 4,
                resourceId: resource.id,
                consumer: { kind: 'account' },
            },
            readCurrentPresence: async () => ({
                initiatorPresence: null,
                brokerPresence: new Map(),
            }),
            nowMs: Date.now(),
            grantId: 'grant-cost-2',
            signal: new AbortController().signal,
        });
        expect(disabledResult).toEqual({ ok: false, reasonCode: 'disabled' });
    });
});
