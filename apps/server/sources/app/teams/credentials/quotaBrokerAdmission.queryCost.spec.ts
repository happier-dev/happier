import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { deriveBoxSecretKeyFromSeed, openBoxBundleWithSecretKey } from '@happier-dev/protocol/crypto/boxBundle';
import {
    mutateQualifiedConnectedServiceCredential, readQualifiedConnectedAccountSourceIdentityInTx,
} from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import {
    createQualifiedConnectedAccountGroupDigest, createQualifiedConnectedAccountServiceDigest,
} from '@/app/api/routes/connect/qualifiedConnectedAccounts/identity';
import { verifyProviderBrokerQuotaRouteGrantSignatureV4 } from '@/app/machines/peer/mediation/signProviderBrokerRouteGrantV1';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { admitTeamCredentialQuotaRead, openTeamCredentialQuotaBroker } from './quotaBrokerAdmission';

describe('quotaBrokerAdmission query cost', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'quota-broker-query-cost-',
            initAuth: false,
            env: { HAPPIER_SQL_TELEMETRY: '1' },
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

    it('reads each distinct broker Machine Pool once for demand and once for placement', async () => {
        const custodian = await db.account.create({
            data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() },
        });
        const recipient = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Pooled Quota Cost Team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: 'owner' } });
        const membership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: recipient.id, role: 'member' },
        });
        const initiator = await db.machine.create({ data: {
            id: 'quota-cost-initiator', accountId: recipient.id, active: true, metadata: '{}',
            operationProtocolCapabilities: { irohMachineEndpoint: { protocolVersions: [1], endpointId: '1'.repeat(64) } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const brokerKey = tweetnacl.sign.keyPair();
        const broker = await db.machine.create({ data: {
            id: 'quota-cost-broker', accountId: custodian.id, active: true, metadata: '{}',
            operationProtocolCapabilities: {
                irohMachineEndpoint: { protocolVersions: [1], endpointId: '2'.repeat(64) },
                providerBrokerIngress: { protocolVersions: [1, 4] },
            },
            operationProtocolCapabilitiesRevision: 1,
            installationPublicKey: brokerKey.publicKey,
        } });
        const createPlacement = (id: string) => db.machinePool.create({ data: {
            id, accountId: custodian.id, name: storedPlainPrivateLabel(id),
            members: { create: { machineId: broker.id, priorityTier: 0, enabled: true } },
        } });
        const placement = await createPlacement('quota-cost-placement');
        const otherPlacement = await createPlacement('quota-cost-other-placement');
        const service = { pluginId: 'example.connected-accounts', localId: 'quota-query-cost' };
        const resourceData = {
            teamId: team.id, custodianAccountId: custodian.id, enabled: true, quotaVisible: true,
            disclosureCeiling: 'brokered_only', sessionUsePolicy: 'personal_allowed',
            memberGrants: { create: { teamMembershipId: membership.id, deliveryMode: 'brokered' } },
        } as const;
        const sources = [];
        for (const accountId of ['first', 'second', 'third']) {
            const ref = { service, accountId };
            const credential = await mutateQualifiedConnectedServiceCredential({
                accountId: custodian.id, ref, expectedCredentialRevision: null, authenticationModeId: 'api-key',
                content: { t: 'encrypted', c: 'opaque-quota-cost-fixture' }, metadata: { scopes: [] },
            });
            expect(credential.status).toBe('written');
            const identity = await inReadSnapshot(tx =>
                readQualifiedConnectedAccountSourceIdentityInTx(tx, { accountId: custodian.id, ref }));
            if (!identity) throw new Error('Expected a current Connected Account');
            const binding = { v: 1, kind: 'connected_account', target: { kind: 'account', account: ref },
                credentialIncarnation: identity.incarnation };
            const resource = await db.teamCredentialResource.create({ data: {
                ...resourceData, displayName: accountId, brokerPoolId: placement.id, sourceBindingJson: JSON.stringify(binding),
            } });
            sources.push({ resourceId: resource.id, binding });
        }
        const groupId = 'quota-cost-group';
        const digests = { qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
            qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service, groupId }) };
        const group = await db.connectedServiceAuthGroup.create({ data: {
            accountId: custodian.id, ...digests, servicePluginId: service.pluginId, serviceLocalId: service.localId,
            groupId, policyJson: '{}',
        } });
        await db.connectedServiceAuthGroupMember.createMany({ data: sources.map(({ resourceId }, priority) => ({
            accountId: custodian.id, ...digests, groupDbId: group.id, teamCredentialResourceId: resourceId, priority,
        })) });
        const root = await db.teamCredentialResource.create({ data: {
            ...resourceData, displayName: groupId, sourceBindingJson: JSON.stringify({
                v: 1, kind: 'connected_pool', target: { kind: 'group', service, groupId }, poolIncarnation: group.id,
            }),
        } });

        const nowMs = Date.now();
        const homeKey = tweetnacl.sign.keyPair();
        const signingKey = { keyId: 'quota-cost', secretKey: homeKey.secretKey };
        const grantId = 'quota-placement-cost';
        const open = async (resourceId: string) => {
            let presenceRead = false;
            const poolReads = { demand: 0, placement: 0 };
            const stopObserving = observeSqliteRequests({ before(request) {
                if (request.model === 'MachinePool') poolReads[presenceRead ? 'placement' : 'demand']++;
            } });
            try {
                const { result, summary } = await captureSqlTelemetry(() => openTeamCredentialQuotaBroker({
                    actorAccountId: recipient.id,
                    request: { v: 4, resourceId, initiatorMachineId: initiator.id, consumer: { kind: 'quota_read' } },
                    readCurrentPresence: async ({ brokerMachineIds }) => {
                        expect(brokerMachineIds).toEqual([broker.id]);
                        presenceRead = true;
                        return {
                            initiatorPresence: { state: 'known', machineIds: new Set([initiator.id]) },
                            brokerPresence: { state: 'known', machineIds: new Set([broker.id]) },
                        };
                    },
                    nowMs, grantId, signingKey, signal: new AbortController().signal,
                }));
                expect(summary?.sqlCount).toBeGreaterThan(0);
                if (!result.ok) throw new Error(result.reasonCode);
                expect(result.routes).toHaveLength(1);
                const authority = result.routes[0]!.authority;
                expect(authority.payload).toMatchObject({
                    grantId, resourceId, target: { custodianAccountId: custodian.id, machineId: broker.id },
                });
                return { authority, poolReads, sqlCount: summary!.sqlCount };
            } finally {
                stopObserving();
            }
        };
        const single = await open(sources[0]!.resourceId);
        const shared = await open(root.id);
        const admit = (authority: typeof shared.authority) => admitTeamCredentialQuotaRead({
            authenticatedBrokerAccountId: custodian.id, authority, signingSecretKey: homeKey.secretKey,
            verifyAuthority: candidate => verifyProviderBrokerQuotaRouteGrantSignatureV4({
                authority: candidate, nowMs, signingCapability: {
                    keyId: signingKey.keyId, publicKey: Buffer.from(homeKey.publicKey).toString('base64url'), expiresAt: null,
                },
            }),
        });
        // The second call re-checks only the Team quota decision (SEC72): entitlement and the
        // witnessed revisions. It reads each witnessed resource once and no source currentness.
        const admissionRequests: Array<{ model?: string; action: string }> = [];
        const stopAdmissionObserving = observeSqliteRequests({ before(request) {
            admissionRequests.push({ model: request.model, action: request.action });
        } });
        let admission: Awaited<ReturnType<typeof admit>>;
        try {
            admission = await admit(shared.authority);
        } finally {
            stopAdmissionObserving();
        }
        if (!admission.ok) throw new Error(admission.reasonCode);
        expect(admissionRequests.filter(request => request.model === 'TeamCredentialResource'))
            .toEqual(Array.from({ length: sources.length + 1 }, () => ({ model: 'TeamCredentialResource', action: 'findUnique' })));
        expect(admissionRequests.filter(request => request.model?.startsWith('ConnectedService'))).toEqual([]);
        const sealed = openBoxBundleWithSecretKey({
            bundle: Buffer.from(admission.sealedSources, 'base64'),
            recipientSecretKey: deriveBoxSecretKeyFromSeed(brokerKey.secretKey.subarray(0, 32)),
        });
        expect(sealed).not.toBeNull();
        expect(JSON.parse(Buffer.from(sealed!).toString('utf8'))).toEqual(sources.map(source => source.binding));

        await db.teamCredentialResource.update({
            where: { id: sources[1]!.resourceId }, data: { brokerPoolId: otherPlacement.id },
        });
        const distinct = await open(root.id);
        expect(single.poolReads).toEqual({ demand: 1, placement: 1 });
        expect(shared.poolReads).toEqual(single.poolReads);
        expect(distinct.poolReads).toEqual({ demand: 2, placement: 2 });
        expect(shared.sqlCount).toBeLessThan(distinct.sqlCount);

        // Withdrawal stays per request: a revised share, then a removed Team member, are refused.
        await db.teamCredentialResource.update({ where: { id: sources[0]!.resourceId }, data: { revision: { increment: 1 } } });
        await expect(admit(shared.authority)).resolves.toEqual({ ok: false, reasonCode: 'quota_unavailable' });
        const reopened = await open(root.id);
        await expect(admit(reopened.authority)).resolves.toMatchObject({ ok: true });
        await db.teamMembership.delete({ where: { id: membership.id } });
        await expect(admit(reopened.authority)).resolves.toEqual({ ok: false, reasonCode: 'access_removed' });
    });
});
