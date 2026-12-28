import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import {
    encodeQualifiedConnectedAccountV4StructuredQueryValue,
    QualifiedConnectedServiceUsageSourceV4Schema,
    readAccountScopedCiphertextKindByte,
} from "@happier-dev/protocol";

import { db } from "@/storage/db";
import { QualifiedProviderAccountUsageHistoryRequestV4Schema } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { sealProviderAccountUsageSnapshot } from '@happier-dev/protocol/connect/accountUsage';
import { readProviderAccountUsageChangedRecordIdsV1, readProviderAccountUsageDayChangeV1 } from '@happier-dev/protocol/changes/providerAccountUsage';
import { buildProviderAccountUsageRecordId } from '@happier-dev/protocol/connect/account-usage-primitives';
import { readConnectedServicesAccountChangeV1 } from '@happier-dev/protocol/changes';
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { connectRoutes } from "./connectRoutes";
import {
    closeProviderAccountUsageTrackedApps,
    createProviderAccountUsageRecordKey,
    createProviderAccountUsageTestApp,
    createUsageSnapshot,
} from "./providerAccountUsageTestkit";
import {
    resolveLegacyQualifiedConnectedAccountService,
} from "./qualifiedConnectedAccounts/identity";
import {
    createLegacyCredentialFixtureIdentity,
} from "./testkit/qualifiedConnectedAccountFixtureIdentity";

const predecessorUsageWritePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });

function createQualifiedLegacyRef() {
    return {
        service: resolveLegacyQualifiedConnectedAccountService("openai-codex"),
        accountId: "work",
    };
}

async function createLegacyProfileBinding(params: Readonly<{
    accountId: string;
    providerAccountId: string;
    legacyUnfenced?: boolean;
}>): Promise<void> {
    await db.serviceAccountToken.create({
        data: {
            accountId: params.accountId,
            vendor: "openai-codex",
            profileId: "work",
            ...createLegacyCredentialFixtureIdentity({
                serviceId: "openai-codex",
                profileId: "work",
                credentialKind: "oauth",
            }),
            token: Buffer.from("token:openai-codex:work", "utf8"),
            metadata: {
                v: 3,
                storage: "plain_json_v1",
                kind: "oauth",
                providerAccountId: params.providerAccountId,
                ...(!params.legacyUnfenced
                    ? {
                        credentialRevision:
                            "csr_abcdefghijklmnopqrstuvwxyz",
                    }
                    : {}),
            },
        },
    });
}

async function createReadyE2eeAccount() {
    return await db.account.create({
        data: {
            ...createSignedAccountContentBinding(),
            encryptionMode: "e2ee",
        },
        select: { id: true },
    });
}

const releasedServerV021PlainQuotaSnapshot = {
    v: 1,
    serviceId: "openai-codex",
    profileId: "work",
    fetchedAt: 1_234,
    staleAfterMs: 300_000,
    planLabel: "preview-release",
    accountLabel: "work",
    meters: [{
        meterId: "weekly",
        label: "Weekly",
        used: 42,
        limit: 100,
        unit: "credits",
        utilizationPct: 42,
        resetsAt: null,
        status: "ok",
    }],
} as const;

describe("connectRoutes provider-account usage source-of-truth phase 4 contract", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-provider-account-usage-phase4-",
            initAuth: true,
            initEncrypt: true,
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    afterEach(async () => {
        await closeProviderAccountUsageTrackedApps();
        harness.resetEnv();
        await db.connectedServiceUsageSource.deleteMany().catch(() => {});
        await db.providerAccountUsageRecord.deleteMany().catch(() => {});
        await db.serviceAccountToken.deleteMany().catch(() => {});
        await db.account.deleteMany().catch(() => {});
    });

    it.each(['plain', 'plain-without-fingerprint', 'e2ee'] as const)(
        'publishes each new %s observation clock and deduplicates equal-clock writes through the real route', async mode => {
        harness.resetEnv({
            HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED: 'true',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_CREDENTIALS_AT_REST: 'none',
        });
        const account = mode === 'e2ee' ? await createReadyE2eeAccount()
            : await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' }, select: { id: true } });
        const app = createProviderAccountUsageTestApp();
        connectRoutes(app as never);
        await app.ready();
        const headers = { 'x-test-user-id': account.id };
        const ref = createQualifiedLegacyRef();
        const observedAtMs = Date.now() - 30_000;
        const first = { ...createUsageSnapshot({ fetchedAt: observedAtMs }), subscription: {
            status: 'subscribed' as const, renewal: 'on' as const, observedAtMs, staleAfterMs: 60_000,
        } };
        // Load the real writer fixture without adding CLI compilation roots to
        // the server package; Vitest resolves the CLI module's own aliases.
        const { computeProviderAccountUsageSnapshotFingerprint }: {
            computeProviderAccountUsageSnapshotFingerprint: (snapshot: ReturnType<typeof createUsageSnapshot>, key: Uint8Array) => string;
        } = await import(new URL('../../../../../../cli/src/daemon/connectedServices/accountUsage/fingerprint.ts', import.meta.url).href);
        const credential = await app.inject({ method: 'POST', url: '/v4/connect/qualified/credential', headers, payload: {
            ref, authenticationModeId: 'oauth', expectedCredentialRevision: null,
            content: mode === 'e2ee' ? { t: 'encrypted', c: 'fixture-credential' } : { t: 'plain', v: { token: 'fixture' } },
            metadata: { scopes: ['quota.read'], providerIdentity: { accountId: first.recordKey.accountSubjectId } },
        } });
        expect(credential.statusCode, credential.body).toBe(200);
        const basis = credential.json();
        const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) };
        const fingerprintKey = new Uint8Array(32).fill(8);
        const write = async (snapshot: ReturnType<typeof createUsageSnapshot>, status: 'ok' | 'error' = 'ok') => {
            const response = await app.inject({ method: 'POST', url: '/v4/connect/qualified/provider-account-usage', headers, payload: {
                source: { ref, bindingKind: 'account' }, expectedCredentialRevision: basis.credentialRevision,
                expectedConfigurationRevision: basis.configurationRevision,
                recordId: snapshot.recordId, recordKey: snapshot.recordKey,
                payloadMode: mode === 'e2ee' ? 'sealed_account_scoped_v1' : 'plain_json_v1', status,
                ...(mode === 'e2ee' ? { sealedPayload: sealProviderAccountUsageSnapshot({ writePolicy: predecessorUsageWritePolicy, snapshot, material,
                    randomBytes: length => new Uint8Array(length).fill(9) }) } : { snapshot }),
                fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs,
                ...(mode === 'plain-without-fingerprint' ? {} : { metadata: {
                    materialFingerprint: computeProviderAccountUsageSnapshotFingerprint(snapshot, fingerprintKey),
                } }),
            } });
            expect(response.statusCode, response.body).toBe(200);
        };
        const cursor = async () => (await db.accountChange.findFirstOrThrow({ where: {
            accountId: account.id, kind: 'account', entityId: 'provider-account-usage',
        } })).cursor;
        const beforeFirstLink = (await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true } })).seq;
        await write(first);
        const initialChanges = await db.accountChange.findMany({ where: { accountId: account.id, cursor: { gt: beforeFirstLink } },
            orderBy: { cursor: 'asc' } });
        const bindingChange = initialChanges.at(-1)!;
        expect(readConnectedServicesAccountChangeV1(bindingChange)).not.toBeNull();
        const materialChanges = await db.accountChange.findMany({ where: { accountId: account.id, kind: 'account',
            entityId: { startsWith: 'provider-account-usage' } } });
        expect(materialChanges.map(change => change.entityId).sort()).toEqual([
            'provider-account-usage', `provider-account-usage-record:${first.recordId}`,
        ].sort());
        expect(readProviderAccountUsageDayChangeV1(materialChanges)).toMatchObject({
            history: { fromAtMs: first.fetchedAtMs }, publication: { kind: 'observation' },
        });
        expect(readProviderAccountUsageChangedRecordIdsV1(materialChanges)).toEqual([first.recordId]);
        let previousCursor = await cursor();
        let refreshed = first;
        for (let index = 1; index <= 20; index++) {
            refreshed = { ...first, fetchedAtMs: first.fetchedAtMs + index * 1000, observedAtMs: first.observedAtMs + index * 1000,
                subscription: { ...first.subscription, observedAtMs: first.subscription.observedAtMs + index * 1000 } };
            await write(refreshed);
            const nextCursor = await cursor();
            expect(nextCursor).toBe(index === 1 ? bindingChange.cursor + 1 : previousCursor + 2);
            previousCursor = nextCursor;
        }
        const latest = await app.inject({ method: 'GET', url: '/v4/connect/qualified/provider-account-usage/record?recordId=' + encodeURIComponent(first.recordId), headers });
        expect(latest.statusCode, latest.body).toBe(200);
        expect(latest.json().metadata.fetchedAt).toBe(refreshed.fetchedAtMs);
        const changed = { ...refreshed, fetchedAtMs: refreshed.fetchedAtMs + 1000, observedAtMs: refreshed.observedAtMs + 1000,
            meters: refreshed.meters.map(meter => ({ ...meter, used: 83 })) };
        await write(changed);
        expect(await cursor()).toBe(previousCursor + 2);
        previousCursor = await cursor();
        await write({ ...changed, fetchedAtMs: changed.fetchedAtMs + 1, observedAtMs: changed.observedAtMs + 1 }, 'error');
        expect(await cursor()).toBe(previousCursor + 2);
        previousCursor = await cursor();
        const renewalChanged = { ...changed, fetchedAtMs: changed.fetchedAtMs + 2, observedAtMs: changed.observedAtMs + 2,
            subscription: { ...changed.subscription, renewal: 'off' as const, observedAtMs: changed.fetchedAtMs + 2 } };
        await write(renewalChanged, 'error');
        expect(await cursor()).toBe(previousCursor + 2);
        const refresh = await app.inject({ method: 'POST', url: '/v4/connect/qualified/provider-account-usage/record/refresh',
            headers, payload: { recordId: first.recordId } });
        expect(refresh.statusCode, refresh.body).toBe(200);
        const refreshCursor = (await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true } })).seq;
        const completionAt = Date.now();
        const completed = { ...renewalChanged, fetchedAtMs: completionAt, observedAtMs: completionAt,
            subscription: { ...renewalChanged.subscription, observedAtMs: completionAt } };
        await write(completed, 'error');
        expect(await cursor()).toBe(refreshCursor + 1);
        await write(completed, 'error');
        expect(await cursor()).toBe(refreshCursor + 1);
        // A retained source can legally move to another quota record without
        // replacing its credential. Its readers still know the previous ID.
        const beforeRemap = (await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true } })).seq;
        const remappedKey = { ...completed.recordKey, quotaScopeId: 'replacement-scope' };
        const remapped = { ...completed, recordKey: remappedKey, recordId: buildProviderAccountUsageRecordId(remappedKey) };
        await write(remapped, 'error');
        const remapChanges = await db.accountChange.findMany({ where: { accountId: account.id, cursor: { gt: beforeRemap } } });
        expect(remapChanges.some(change => readConnectedServicesAccountChangeV1(change) !== null),
            'A changed source binding must wake readers admitted to its previous record').toBe(true);
        expect(readProviderAccountUsageChangedRecordIdsV1(remapChanges)).toBeUndefined();
    });

    it("resolves a V4 qualified usage source without exposing its snapshot payload", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED: "true",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_CREDENTIALS_AT_REST: "none",
        });
        const user = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        const app = createProviderAccountUsageTestApp();
        connectRoutes(app as never);
        await app.ready();

        const ref = createQualifiedLegacyRef();
        const credential = await app.inject({
            method: "POST",
            url: "/v4/connect/qualified/credential",
            headers: {
                "content-type": "application/json",
                "x-test-user-id": user.id,
            },
            payload: {
                ref,
                authenticationModeId: "oauth",
                expectedCredentialRevision: null,
                content: { t: "plain", v: { token: "v4-credential" } },
                metadata: {
                    scopes: ["quota.read"],
                    providerIdentity: { accountId: "acct_exact_source" },
                },
                initialConfiguration: {
                    expectedConfigurationRevision: null,
                    replacementContentEnvelope: {
                        t: "plain",
                        v: { region: "eu" },
                    },
                },
            },
        });
        expect(credential.statusCode, credential.body).toBe(200);
        const credentialBody = credential.json();
        const snapshot = createUsageSnapshot({
            fetchedAt: Date.now() - 3000,
            recordKey: createProviderAccountUsageRecordKey({
                accountSubjectId: "acct_exact_source",
            }),
            planLabel: "exact-source",
        });
        const source = { ref, bindingKind: "account" } as const;
        const write = await app.inject({
            method: "POST",
            url: "/v4/connect/qualified/provider-account-usage",
            headers: {
                "content-type": "application/json",
                "x-test-user-id": user.id,
            },
            payload: {
                source,
                expectedCredentialRevision: credentialBody.credentialRevision,
                expectedConfigurationRevision:
                    credentialBody.configurationRevision,
                recordId: snapshot.recordId,
                recordKey: snapshot.recordKey,
                payloadMode: "plain_json_v1",
                status: "ok",
                snapshot,
                fetchedAt: snapshot.fetchedAtMs,
                staleAfterMs: snapshot.staleAfterMs,
            },
        });
        expect(write.statusCode, write.body).toBe(200);
        expect(write.json()).toEqual({
            success: true,
            source: { status: "linked" },
        });

        const encodedSource = encodeQualifiedConnectedAccountV4StructuredQueryValue(
            QualifiedConnectedServiceUsageSourceV4Schema,
            source,
        );
        const response = await app.inject({
            method: "GET",
            url:
                "/v4/connect/qualified/provider-account-usage/sources/resolve?source="
                + encodeURIComponent(encodedSource),
            headers: { "x-test-user-id": user.id },
        });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toEqual({
            source,
            recordId: snapshot.recordId,
            providerAccountId: "acct_exact_source",
            fetchedAt: snapshot.fetchedAtMs,
            staleAfterMs: snapshot.staleAfterMs,
        });

        const changed = { ...snapshot, fetchedAtMs: snapshot.fetchedAtMs + 1000, observedAtMs: snapshot.observedAtMs + 1000, planLabel: 'changed-source' };
        const nextWrite = await app.inject({ method: 'POST', url: '/v4/connect/qualified/provider-account-usage', headers: { 'content-type': 'application/json', 'x-test-user-id': user.id }, payload: { source, expectedCredentialRevision: credentialBody.credentialRevision, expectedConfigurationRevision: credentialBody.configurationRevision, recordId: changed.recordId, recordKey: changed.recordKey, payloadMode: 'plain_json_v1', status: 'ok', snapshot: changed, fetchedAt: changed.fetchedAtMs, staleAfterMs: changed.staleAfterMs } });
        expect(nextWrite.statusCode, nextWrite.body).toBe(200);
        const historyRead = (query: ReturnType<typeof QualifiedProviderAccountUsageHistoryRequestV4Schema.parse>, accountId = user.id) => app.inject({ method: 'GET', url: '/v4/connect/qualified/provider-account-usage/history?query=' + encodeURIComponent(encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedProviderAccountUsageHistoryRequestV4Schema, query)), headers: { 'x-test-user-id': accountId } });
        const history = { range: { startAtMs: snapshot.fetchedAtMs, endAtMs: changed.fetchedAtMs + 1 }, pageSize: 1 };
        const firstPage = await historyRead({ recordId: snapshot.recordId, history });
        expect(firstPage.statusCode, firstPage.body).toBe(200);
        const firstPageBody = firstPage.json();
        expect(firstPageBody.entries).toMatchObject([{ observedAtMs: snapshot.fetchedAtMs, record: { content: { t: 'plain', v: snapshot } } }]);
        const nextPage = await historyRead({ recordId: snapshot.recordId, history: { ...history, cursor: firstPageBody.nextCursor } });
        expect(nextPage.statusCode, nextPage.body).toBe(200);
        expect(nextPage.json().entries).toMatchObject([{ record: { content: { t: 'plain', v: changed } } }]);
        expect(nextPage.json().nextCursor).toBeNull();
        const witness = await historyRead({ recordId: snapshot.recordId, witness: { id: firstPageBody.entries[0].id, observedAtMs: snapshot.fetchedAtMs } });
        expect(witness.statusCode, witness.body).toBe(200);
        expect(witness.json().entries).toEqual(firstPageBody.entries);
        const foreign = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' }, select: { id: true } });
        expect((await historyRead({ recordId: snapshot.recordId, history }, foreign.id)).statusCode).toBe(404);
        await db.account.update({ where: { id: user.id }, data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } });
        expect((await historyRead({ recordId: snapshot.recordId, history })).statusCode).toBe(409);
    });

    it("projects the server-v0.2.1 V3 profile quota through refresh and delete", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED: "true",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_CREDENTIALS_AT_REST: "none",
        });
        const user = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        await createLegacyProfileBinding({
            accountId: user.id,
            providerAccountId: "acct_released_preview_v3",
            legacyUnfenced: true,
        });
        const app = createProviderAccountUsageTestApp();
        connectRoutes(app as never);
        await app.ready();

        const write = await app.inject({
            method: "POST",
            url: "/v3/connect/openai-codex/profiles/work/quotas",
            headers: {
                "content-type": "application/json",
                "x-test-user-id": user.id,
            },
            payload: {
                content: {
                    t: "plain",
                    v: releasedServerV021PlainQuotaSnapshot,
                },
                metadata: {
                    fetchedAt: releasedServerV021PlainQuotaSnapshot.fetchedAt,
                    staleAfterMs:
                        releasedServerV021PlainQuotaSnapshot.staleAfterMs,
                    status: "ok",
                },
            },
        });
        expect(write.statusCode, write.body).toBe(200);

        const read = await app.inject({
            method: "GET",
            url: "/v3/connect/openai-codex/profiles/work/quotas",
            headers: { "x-test-user-id": user.id },
        });
        expect(read.statusCode, read.body).toBe(200);
        expect(read.json()).toMatchObject({
            content: {
                t: "plain",
                v: releasedServerV021PlainQuotaSnapshot,
            },
        });

        const refresh = await app.inject({
            method: "POST",
            url: "/v3/connect/openai-codex/profiles/work/quotas/refresh",
            headers: { "x-test-user-id": user.id },
        });
        expect(refresh.statusCode, refresh.body).toBe(200);

        const deleted = await app.inject({
            method: "DELETE",
            url: "/v3/connect/openai-codex/profiles/work/quotas",
            headers: { "x-test-user-id": user.id },
        });
        expect(deleted.statusCode, deleted.body).toBe(200);
    });

    it("projects the server-v0.2.1 V2 sealed profile quota through refresh and delete", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED: "true",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "required_e2ee",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "e2ee",
        });
        const user = await createReadyE2eeAccount();
        await createLegacyProfileBinding({
            accountId: user.id,
            providerAccountId: "acct_released_preview_v2",
            legacyUnfenced: true,
        });
        const ciphertext =
            "oQQhIiMkJSYnKCkqKywtLi8wMTIzNDU2Nzg5fEl9K9e0gbQcLrSkvsMc0Wbde5VEgjODqJnwlP50/98/oh/sEPqZQamcCTwpYsU=";
        expect(readAccountScopedCiphertextKindByte(ciphertext)).toBe(4);
        const app = createProviderAccountUsageTestApp();
        connectRoutes(app as never);
        await app.ready();

        const write = await app.inject({
            method: "POST",
            url: "/v2/connect/openai-codex/profiles/work/quotas",
            headers: {
                "content-type": "application/json",
                "x-test-user-id": user.id,
            },
            payload: {
                sealed: { format: "account_scoped_v1", ciphertext },
                metadata: {
                    fetchedAt: 1_234,
                    staleAfterMs: 300_000,
                    status: "ok",
                },
            },
        });
        expect(write.statusCode, write.body).toBe(200);

        const read = await app.inject({
            method: "GET",
            url: "/v2/connect/openai-codex/profiles/work/quotas",
            headers: { "x-test-user-id": user.id },
        });
        expect(read.statusCode, read.body).toBe(200);
        expect(read.json()).toMatchObject({
            sealed: { format: "account_scoped_v1", ciphertext },
        });

        const refresh = await app.inject({
            method: "POST",
            url: "/v2/connect/openai-codex/profiles/work/quotas/refresh",
            headers: { "x-test-user-id": user.id },
        });
        expect(refresh.statusCode, refresh.body).toBe(200);

        const deleted = await app.inject({
            method: "DELETE",
            url: "/v2/connect/openai-codex/profiles/work/quotas",
            headers: { "x-test-user-id": user.id },
        });
        expect(deleted.statusCode, deleted.body).toBe(200);
    });

    it("fails closed when an E2EE account lacks a signed content binding", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED: "true",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "required_e2ee",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "e2ee",
        });
        const binding = createSignedAccountContentBinding();
        const user = await db.account.create({
            data: {
                publicKey: binding.publicKey,
                encryptionMode: "e2ee",
                contentPublicKey: null,
                contentPublicKeySig: null,
            },
            select: { id: true },
        });
        await createLegacyProfileBinding({
            accountId: user.id,
            providerAccountId: "acct_unbound_e2ee_v2",
        });
        const app = createProviderAccountUsageTestApp();
        connectRoutes(app as never);
        await app.ready();

        const write = await app.inject({
            method: "POST",
            url: "/v2/connect/openai-codex/profiles/work/quotas",
            headers: {
                "content-type": "application/json",
                "x-test-user-id": user.id,
            },
            payload: {
                sealed: {
                    format: "account_scoped_v1",
                    ciphertext:
                        "oQQhIiMkJSYnKCkqKywtLi8wMTIzNDU2Nzg5fEl9K9e0gbQcLrSkvsMc0Wbde5VEgjODqJnwlP50/98/oh/sEPqZQamcCTwpYsU=",
                },
                metadata: {
                    fetchedAt: 1_234,
                    staleAfterMs: 300_000,
                    status: "ok",
                },
            },
        });
        expect(write.statusCode, write.body).toBe(400);
        expect(write.json()).toEqual({ error: "invalid-params" });
    });
});
