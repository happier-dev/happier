import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import {
    mutateQualifiedConnectedServiceCredential,
    readQualifiedConnectedAccountSourceIdentitiesInTx,
    readQualifiedConnectedAccountSourceIdentityInTx,
} from './credentialRepository';
import {
    createQualifiedConnectedAccountGroup,
    createQualifiedConnectedAccountGroupMember,
    patchQualifiedConnectedAccountGroupRuntimeState,
} from './groupRepository';

const SERVICE = Object.freeze({
    pluginId: 'example.connected-accounts.cost',
    localId: 'provider/main',
});

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('Connected account credential & group repository cost contracts (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-qca-repo-cost-',
            initAuth: false,
            initEncrypt: true,
            initFiles: false,
        });
    }, 120_000);

    afterEach(async () => {
        await db.connectedServiceAuthGroupMember.deleteMany();
        await db.connectedServiceAuthGroup.deleteMany();
        await db.serviceAccountToken.deleteMany();
        await db.accountChange.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    async function seedCredentials(accountId: string, count: number) {
        const refs: Array<{ service: typeof SERVICE; accountId: string }> = [];
        for (let i = 0; i < count; i += 1) {
            const ref = { service: SERVICE, accountId: `acct-${String(i).padStart(2, '0')}` };
            const res = await mutateQualifiedConnectedServiceCredential({
                accountId,
                ref,
                expectedCredentialRevision: null,
                authenticationModeId: 'api-key',
                content: { t: 'plain', v: { token: `secret-token-payload-${i}-${'x'.repeat(256)}` } },
                metadata: {
                    displayName: `Account ${i}`,
                    scopes: ['account.read'],
                    providerIdentity: { accountId: `provider-${i}` },
                },
            });
            expect(res.status).toBe('written');
            refs.push(ref);
        }
        return refs;
    }

    it('omits encrypted token and configurationContent blobs when reading source identities (batch and scalar)', async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const refs = await seedCredentials(account.id, 6);

        const observedSelects: Array<Record<string, unknown> | undefined> = [];
        const wrapTx = (tx: Tx): Tx => {
            const origFindMany = tx.serviceAccountToken.findMany.bind(tx.serviceAccountToken);
            const origFindUnique = tx.serviceAccountToken.findUnique.bind(tx.serviceAccountToken);
            return new Proxy(tx, {
                get(target, prop, receiver) {
                    if (prop === 'serviceAccountToken') {
                        return new Proxy(target.serviceAccountToken, {
                            get(modelTarget, modelProp, modelReceiver) {
                                if (modelProp === 'findMany') {
                                    return (args: Record<string, unknown>) => {
                                        observedSelects.push(args?.select as Record<string, unknown> | undefined);
                                        return origFindMany(args as never);
                                    };
                                }
                                if (modelProp === 'findUnique') {
                                    return (args: Record<string, unknown>) => {
                                        observedSelects.push(args?.select as Record<string, unknown> | undefined);
                                        return origFindUnique(args as never);
                                    };
                                }
                                return Reflect.get(modelTarget, modelProp, modelReceiver);
                            },
                        });
                    }
                    return Reflect.get(target, prop, receiver);
                },
            });
        };

        const batchResult = await inReadSnapshot((tx) =>
            readQualifiedConnectedAccountSourceIdentitiesInTx(
                wrapTx(tx),
                refs.map((ref) => ({ accountId: account.id, ref })),
            ),
        );
        expect(batchResult).toHaveLength(6);
        expect(batchResult.every((item) => item !== null && typeof item.credentialRevision === 'string')).toBe(true);

        const singleResult = await inReadSnapshot((tx) =>
            readQualifiedConnectedAccountSourceIdentityInTx(wrapTx(tx), {
                accountId: account.id,
                ref: refs[0]!,
            }),
        );
        expect(singleResult).not.toBeNull();
        expect(singleResult?.incarnation).toBe(batchResult[0]?.incarnation);

        expect(observedSelects.length).toBeGreaterThanOrEqual(2);
        for (const select of observedSelects) {
            expect(select, 'Source identity reads must use explicit narrow select').toBeDefined();
            expect(select?.token).toBeUndefined();
            expect(select?.configurationContent).toBeUndefined();
        }
    });

    it('skips unchanged ConnectedServiceAuthGroupMember updates when patching runtimeState for 1 of 12 members', async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const refs = await seedCredentials(account.id, 12);

        const created = await createQualifiedConnectedAccountGroup({
            accountId: account.id,
            service: SERVICE,
            group: {
                groupId: 'pool-main',
                displayName: 'Main Pool',
            },
            initialMembers: refs.slice(0, 11).map((ref, idx) => ({
                connectedAccountId: ref.accountId,
                priority: idx,
                enabled: true,
                state: { consecutiveFailures: 0 },
            })),
            activeConnectedAccountId: refs[0]!.accountId,
        });
        expect(created.status).toBe('written');
        if (created.status !== 'written') throw new Error(`unexpected status ${created.status}`);

        const added = await createQualifiedConnectedAccountGroupMember({
            accountId: account.id,
            mutation: {
                group: { service: SERVICE, groupId: 'pool-main' },
                connectedAccountId: refs[11]!.accountId,
                priority: 11,
                enabled: true,
                state: { consecutiveFailures: 0 },
                expectedGeneration: created.group.generation,
                expectedRuntimeStateRevision: created.group.runtimeStateRevision,
            },
        });
        expect(added.status).toBe('written');
        if (added.status !== 'written') throw new Error(`unexpected status ${added.status}`);

        const { result, summary } = await captureSqlTelemetry(() =>
            patchQualifiedConnectedAccountGroupRuntimeState({
                accountId: account.id,
                patch: {
                    service: SERVICE,
                    groupId: 'pool-main',
                    expectedGeneration: added.group.generation,
                    expectedRuntimeStateRevision: added.group.runtimeStateRevision,
                    runtimeState: {
                        memberStates: refs.map((ref, idx) => ({
                            connectedAccountId: ref.accountId,
                            state: idx === 0
                                ? { consecutiveFailures: 2 }
                                : { consecutiveFailures: 0 },
                        })),
                    },
                },
            }),
        );

        expect(result.status).toBe('written');
        if (result.status !== 'written') throw new Error(`unexpected status ${result.status}`);
        const changedMember = result.group.members.find(
            (m) => 'connectedAccountId' in m && m.connectedAccountId === refs[0]!.accountId,
        );
        expect(changedMember?.state).toEqual({ consecutiveFailures: 2 });

        const memberUpdates = countTableVerb(summary!, 'UPDATE', 'ConnectedServiceAuthGroupMember');
        const diag = `memberUpdates=${memberUpdates} sql=${summary!.sqlCount}`;
        expect(memberUpdates, diag).toBe(1);
    });
});
