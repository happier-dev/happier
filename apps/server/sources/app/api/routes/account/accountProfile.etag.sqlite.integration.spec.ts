import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { AccountProfileResponseSchema } from "@happier-dev/protocol";
import { AccountSelfProfileV1Schema } from "@happier-dev/protocol/account/profile";
import { buildConnectedAccountCatalogPhysicalKeyV1 } from "@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1";
import { createXWingDraft11Recipient } from "@happier-dev/protocol/crypto/xWingDraft11";
import { signMachineContentRootRequestV1 } from "@happier-dev/protocol/machines/identity/contentRootUpgradeV1";

import { db } from "@/storage/db";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import {
    createAccountTokenForTests,
    createLightSqliteHarness,
    type LightSqliteHarness,
} from "@/testkit/lightSqliteHarness";
import {
    createLegacyCredentialFixtureIdentity,
} from "../connect/testkit/qualifiedConnectedAccountFixtureIdentity";
import { registerAccountProfileRoute } from "./registerAccountProfileRoute";

const ACCOUNT_PROFILE_CONNECTED_ACCOUNTS_ACCEPT_V1 =
    "application/json;happier-account-profile-projection=connected-accounts-v1";

function delayMs(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("GET /v1/account/profile content-only ETag (excluding timestamp)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-account-profile-etag-",
            initAuth: true,
            initEncrypt: true,
            initFiles: true,
        });
    }, 180_000);

    afterAll(async () => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        await harness?.close();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.connectedServiceAuthGroupMember.deleteMany(),
            () => db.connectedServiceAuthGroup.deleteMany(),
            () => db.serviceAccountToken.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.homeGovernancePolicy.deleteMany(),
            () => db.accountIdentity.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("names only this Account's unanswered Machine key requests in the start-up read", async () => {
        const base64Url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(3));
        const { publicKey: xwingPk } = await createXWingDraft11Recipient(new Uint8Array(32).fill(4));
        const [owner, other] = await Promise.all(["owner", "other"].map(() => db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "e2ee" }, select: { id: true },
        })));
        const seedMachine = async (accountId: string, waiting: boolean, revokedAt: Date | null = null) => {
            const id = randomUUID();
            const request = { v: 1 as const, homeId: "srv_waiting", accountId, machineId: id, installationId: randomUUID(),
                installationEd25519Pk: base64Url(installation.ed25519PublicKey), signInId: null, xwingPk: base64Url(xwingPk) };
            await db.machine.create({ data: { id, accountId, metadata: "opaque", revokedAt, ...(waiting ? { contentRootUpgradeV1: {
                phase: "pending", request: { op: "request", request,
                    installationSignature: signMachineContentRootRequestV1(request, installation.secretKey) },
            } } : {}) } });
            return id;
        };
        const waiting = await seedMachine(owner!.id, true);
        await seedMachine(owner!.id, false);
        await seedMachine(owner!.id, true, new Date());
        await seedMachine(other!.id, true);
        const token = await createAccountTokenForTests(owner!.id, { kind: "account", authority: "present_user" });

        await withAuthenticatedTestApp(registerAccountProfileRoute, async app => {
            const read = async (query: string) => {
                const response = await app.inject({ method: "GET", url: `/v1/account/profile${query}`,
                    headers: { authorization: `Bearer ${token}` } });
                expect(response.statusCode, response.body).toBe(200);
                return response.json();
            };
            expect((await read("?includeRepairCandidates=1")).pendingMachineContentRootIds).toEqual([waiting]);
            expect(await read("")).not.toHaveProperty("pendingMachineContentRootIds");
        }, { authentication: "real" });
    });

    it("names the GitHub account 0.2 used by itself until the Account has a row of choices", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" }, select: { id: true } });
        const connect = async (profileId: string, createdAt: string, savedAt: string, values: Record<string, unknown>) => db.serviceAccountToken.create({ data: {
            accountId: account.id, vendor: "github", profileId, token: new Uint8Array([1]), createdAt: new Date(createdAt), updatedAt: new Date(savedAt),
            ...createLegacyCredentialFixtureIdentity({ serviceId: "github", profileId }),
            metadata: { v: 3, storage: "plain_json_v1", kind: "token", credentialRevision: `csr_${"a".repeat(32)}`, ...values } } });
        const token = await createAccountTokenForTests(account.id, { kind: "account", authority: "present_user" });
        await withAuthenticatedTestApp(registerAccountProfileRoute, async app => {
            const read = async (query = "?includeRepairCandidates=1") => (await app.inject({ method: "GET", url: `/v1/account/profile${query}`,
                headers: { authorization: `Bearer ${token}` } })).json().releasedGithubAccountId;
            expect(await read()).toBeUndefined();
            await connect("new", "2026-11-01", "2026-12-09", { v: 4, storage: "stored_envelope_v1", values: { kind: "token", displayName: "octocat", scopes: [] }, kind: undefined });
            await connect("expired", "2026-11-02", "2026-12-08", { health: { v: 1, status: "needs_reauth", reconnectRequired: true } });
            expect(await read()).toBeUndefined();
            // 0.2 took the one saved last, not the first of the list, which is the oldest.
            await connect("private", "2026-11-03", "2026-12-04", {});
            // The check of 0.3 can fail once before the App opens, as without a network. The sign-in still works.
            await connect("work", "2026-11-04", "2026-12-05", { health: { v: 1, status: "refresh_failed_retryable", reconnectRequired: false } });
            expect(await read()).toBe("work");
            expect(await read("")).toBeUndefined();
            await db.userKVStore.create({ data: { accountId: account.id, key: buildConnectedAccountCatalogPhysicalKeyV1("purposes"),
                value: Buffer.from(JSON.stringify({ t: "plain", v: { key: "purposes", value: { v: 1, bindings: [] } } })) } });
            expect(await read()).toBeUndefined();
        }, { authentication: "real" });
    });

    async function seedAccountWithContent() {
        const account = await db.account.create({
            data: {
                publicKey: randomUUID(),
                encryptionMode: "plain",
                name: "Ada Lovelace",
                username: "ada",
                avatar: {
                    width: 512,
                    height: 512,
                    thumbhash: "1QcSHQRnh493V4dIh4eXh1h4kJUI",
                    path: "avatars/ada.webp",
                } as any,
            },
            select: { id: true },
        });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "github",
                providerUserId: `gh-${randomUUID()}`,
                providerLogin: "ada-dev",
                profile: {
                    id: 12345,
                    login: "ada-dev",
                    name: "Ada Lovelace",
                    avatar_url: "https://avatars.example.test/u/12345",
                } as any,
            },
        });
        await db.serviceAccountToken.create({
            data: {
                accountId: account.id,
                vendor: "openai-codex",
                profileId: "work",
                ...createLegacyCredentialFixtureIdentity({
                    serviceId: "openai-codex",
                    profileId: "work",
                    credentialKind: "oauth",
                }),
                token: Buffer.from("c2VhbGVkLWNvZGV4", "utf8"),
                metadata: {
                    v: 2,
                    format: "account_scoped_v1",
                    kind: "oauth",
                    credentialRevision: "csr_1123456789ABCDEFGHJKMNPQRS",
                    providerEmail: "ada@example.test",
                } as any,
            },
        });
        const token = await createAccountTokenForTests(account.id, {
            kind: "account",
            authority: "present_user",
        });
        return { accountId: account.id, authHeaders: { authorization: `Bearer ${token}` } };
    }

    it("Branch 1 (projection=self): returns identical content-only ETag and 0-byte 304 across ticks, invalidating on real changes", async () => {
        const { accountId, authHeaders } = await seedAccountWithContent();

        await withAuthenticatedTestApp(registerAccountProfileRoute, async (app) => {
            const first = await app.inject({
                method: "GET",
                url: "/v1/account/profile?projection=self",
                headers: authHeaders,
            });
            expect(first.statusCode).toBe(200);
            const etag1 = String(first.headers.etag ?? "");
            expect(etag1.length).toBeGreaterThan(2);
            expect(first.headers["cache-control"]).toBe("private, no-cache");
            const body1 = AccountSelfProfileV1Schema.parse(first.json());
            expect(body1.id).toBe(accountId);
            expect(body1.name).toBe("Ada Lovelace");
            expect(body1.timestamp).toBeGreaterThan(0);
            expect(first.rawPayload.byteLength).toBeGreaterThan(0);

            await delayMs(5);

            // Unconditional repeat after 5ms: ETag must stay identical even though timestamp advances.
            const secondUnconditional = await app.inject({
                method: "GET",
                url: "/v1/account/profile?projection=self",
                headers: authHeaders,
            });
            expect(secondUnconditional.statusCode).toBe(200);
            const etag2Unconditional = String(secondUnconditional.headers.etag ?? "");
            const body2Unconditional = AccountSelfProfileV1Schema.parse(secondUnconditional.json());
            expect(body2Unconditional.timestamp).toBeGreaterThan(body1.timestamp);
            // Conditional repeat after 5ms: must short-circuit with 304 and 0 body bytes.
            const conditional = await app.inject({
                method: "GET",
                url: "/v1/account/profile?projection=self",
                headers: { ...authHeaders, "if-none-match": etag1 },
            });
            console.log(
                `[P6-METRIC] branch=self status=${conditional.statusCode} firstBytes=${first.rawPayload.byteLength} conditionalBytes=${conditional.rawPayload.byteLength} etagStable=${etag2Unconditional === etag1}`,
            );
            expect(etag2Unconditional).toBe(etag1);
            expect(conditional.statusCode).toBe(304);
            expect(conditional.headers.etag).toBe(etag1);
            expect(conditional.rawPayload.byteLength).toBe(0);

            // Real change: update name via POST /v1/account/profile -> ETag must change and return 200.
            const rename = await app.inject({
                method: "POST",
                url: "/v1/account/profile",
                headers: authHeaders,
                payload: { name: "Grace Hopper" },
            });
            expect(rename.statusCode).toBe(200);

            const afterRename = await app.inject({
                method: "GET",
                url: "/v1/account/profile?projection=self",
                headers: { ...authHeaders, "if-none-match": etag1 },
            });
            expect(afterRename.statusCode).toBe(200);
            const etagAfterRename = String(afterRename.headers.etag ?? "");
            expect(etagAfterRename).not.toBe(etag1);
            expect(AccountSelfProfileV1Schema.parse(afterRename.json()).name).toBe("Grace Hopper");

            // Real change: update username -> ETag changes again.
            await db.account.update({ where: { id: accountId }, data: { username: "grace" } });
            const afterUsername = await app.inject({
                method: "GET",
                url: "/v1/account/profile?projection=self",
                headers: { ...authHeaders, "if-none-match": etagAfterRename },
            });
            expect(afterUsername.statusCode).toBe(200);
            const etagAfterUsername = String(afterUsername.headers.etag ?? "");
            expect(etagAfterUsername).not.toBe(etagAfterRename);
            expect(AccountSelfProfileV1Schema.parse(afterUsername.json()).username).toBe("grace");

            // Real change: clear avatar -> ETag changes again.
            await db.account.update({ where: { id: accountId }, data: { avatar: null as any } });
            const afterAvatar = await app.inject({
                method: "GET",
                url: "/v1/account/profile?projection=self",
                headers: { ...authHeaders, "if-none-match": etagAfterUsername },
            });
            expect(afterAvatar.statusCode).toBe(200);
            expect(String(afterAvatar.headers.etag ?? "")).not.toBe(etagAfterUsername);
            expect(AccountSelfProfileV1Schema.parse(afterAvatar.json()).avatar).toBeNull();
        }, { authentication: "real" });
    });

    it("Branch 4 (full profile + optional query variants): returns identical content-only ETag and 0-byte 304, invalidating on name/username/avatar/identity/connected-service changes", async () => {
        const { accountId, authHeaders } = await seedAccountWithContent();

        await withAuthenticatedTestApp(registerAccountProfileRoute, async (app) => {
            const first = await app.inject({
                method: "GET",
                url: "/v1/account/profile",
                headers: authHeaders,
            });
            expect(first.statusCode).toBe(200);
            const etag1 = String(first.headers.etag ?? "");
            const body1 = AccountProfileResponseSchema.parse(first.json());
            expect(body1.id).toBe(accountId);
            expect(body1.timestamp).toBeGreaterThan(0);
            expect(body1.linkedProviders).toHaveLength(1);
            expect(body1.connectedServicesV2).toHaveLength(1);

            await delayMs(5);

            // 5 repeated conditional GETs spaced across distinct ms ticks -> 5/5 304s, 0 bytes.
            let hits304 = 0;
            let conditionalTotalBytes = 0;
            const repeatEtags: string[] = [];
            for (let i = 0; i < 5; i += 1) {
                await delayMs(2);
                const res = await app.inject({
                    method: "GET",
                    url: "/v1/account/profile",
                    headers: { ...authHeaders, "if-none-match": etag1 },
                });
                if (res.statusCode === 304) hits304 += 1;
                conditionalTotalBytes += res.rawPayload.byteLength;
                repeatEtags.push(String(res.headers.etag ?? ""));
            }
            console.log(
                `[P6-METRIC] branch=full firstBytes=${first.rawPayload.byteLength} repeat304=${hits304}/5 repeatBytes=${conditionalTotalBytes}`,
            );
            expect(repeatEtags).toEqual(Array(5).fill(etag1));
            expect(hits304).toBe(5);
            expect(conditionalTotalBytes).toBe(0);

            // Optional query variant (?includeDeploymentArrival=1&includeRepairCandidates=1) also stabilizes.
            const withOptional1 = await app.inject({
                method: "GET",
                url: "/v1/account/profile?includeDeploymentArrival=1&includeRepairCandidates=1",
                headers: authHeaders,
            });
            expect(withOptional1.statusCode).toBe(200);
            const optionalEtag = String(withOptional1.headers.etag ?? "");
            expect(optionalEtag).not.toBe(etag1);
            await delayMs(5);
            const withOptional2 = await app.inject({
                method: "GET",
                url: "/v1/account/profile?includeDeploymentArrival=1&includeRepairCandidates=1",
                headers: { ...authHeaders, "if-none-match": optionalEtag },
            });
            expect(withOptional2.statusCode).toBe(304);
            expect(withOptional2.rawPayload.byteLength).toBe(0);

            // Mutation 1: name change -> 200 + new ETag.
            await app.inject({
                method: "POST",
                url: "/v1/account/profile",
                headers: authHeaders,
                payload: { name: "Ada Byron" },
            });
            const afterName = await app.inject({
                method: "GET",
                url: "/v1/account/profile",
                headers: { ...authHeaders, "if-none-match": etag1 },
            });
            expect(afterName.statusCode).toBe(200);
            const etagAfterName = String(afterName.headers.etag ?? "");
            expect(etagAfterName).not.toBe(etag1);
            expect(AccountProfileResponseSchema.parse(afterName.json()).name).toBe("Ada Byron");

            // Mutation 2: linked identity visibility change -> 200 + new ETag.
            await db.accountIdentity.updateMany({
                where: { accountId, provider: "github" },
                data: { showOnProfile: false },
            });
            const afterIdentity = await app.inject({
                method: "GET",
                url: "/v1/account/profile",
                headers: { ...authHeaders, "if-none-match": etagAfterName },
            });
            expect(afterIdentity.statusCode).toBe(200);
            const etagAfterIdentity = String(afterIdentity.headers.etag ?? "");
            expect(etagAfterIdentity).not.toBe(etagAfterName);
            expect(AccountProfileResponseSchema.parse(afterIdentity.json()).linkedProviders[0]?.showOnProfile).toBe(false);

            // Mutation 3: connected service change -> 200 + new ETag.
            await db.serviceAccountToken.deleteMany({ where: { accountId } });
            const afterDisconnect = await app.inject({
                method: "GET",
                url: "/v1/account/profile",
                headers: { ...authHeaders, "if-none-match": etagAfterIdentity },
            });
            expect(afterDisconnect.statusCode).toBe(200);
            expect(String(afterDisconnect.headers.etag ?? "")).not.toBe(etagAfterIdentity);
            expect(AccountProfileResponseSchema.parse(afterDisconnect.json()).connectedServicesV2).toEqual([]);
        }, { authentication: "real" });
    });

    it("Branch 2 (Postgres fast-path empty identities) and Branch 3 (Postgres fast-path with identities): stable content-only ETag and 0-byte 304", async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", name: "PG Fast Path" },
            select: { id: true },
        });
        const token = await createAccountTokenForTests(account.id, {
            kind: "account",
            authority: "present_user",
        });
        const authHeaders = { authorization: `Bearer ${token}` };

        let pgRow: Record<string, unknown> = {
            name: "PG Fast Path",
            firstName: "PG",
            lastName: "Fast Path",
            username: "pgfast",
            avatar: null,
            status: "active",
            publicKey: "pk-pg-fast",
            encryptionMode: "plain",
            identities: [],
            hasTokens: false,
            hasGroups: false,
        };

        const testUserHeaders = { "x-test-user-id": account.id };

        await withAuthenticatedTestApp(registerAccountProfileRoute, async (app) => {
            vi.stubEnv("HAPPIER_DB_PROVIDER", "postgres");
            const originalQueryRaw = (db as any).$queryRaw;
            const originalQueryRawUnsafe = (db as any).$queryRawUnsafe;
            const originalExecuteRaw = (db as any).$executeRaw;
            const originalExecuteRawUnsafe = (db as any).$executeRawUnsafe;
            const originalTransaction = (db as any).$transaction;
            let queryRawCalls = 0;
            (db as any).$queryRaw = async (query: any, ...rest: any[]) => {
                const sqlText = Array.isArray(query?.strings)
                    ? query.strings.join("")
                    : Array.isArray(query)
                        ? query.join("")
                        : String(query ?? "");
                if (sqlText.includes('FROM "Account"')) {
                    queryRawCalls += 1;
                    return [pgRow];
                }
                if (/^\s*SHOW\s+/i.test(sqlText)) {
                    return [{ statement_timeout: "0" }];
                }
                return originalQueryRaw.call(db, query, ...rest);
            };
            (db as any).$executeRaw = async (query: any, ...rest: any[]) => {
                const sqlText = Array.isArray(query?.strings)
                    ? query.strings.join("")
                    : Array.isArray(query)
                        ? query.join("")
                        : String(query ?? "");
                if (/^\s*(SET\s+TRANSACTION|SET\s+LOCAL)/i.test(sqlText)) {
                    return 0;
                }
                return originalExecuteRaw.call(db, query, ...rest);
            };
            (db as any).$queryRawUnsafe = async (sql: string, ...params: any[]) => {
                if (typeof sql === "string" && sql.includes('"HomeSettings"')) {
                    return [{
                        revision: null,
                        values: null,
                        encryptedSecrets: null,
                        policyRevision: null,
                        teamCreationPolicy: null,
                        teamsVisibleToMembers: null,
                        authenticationPolicy: null,
                        teamProviderPolicy: null,
                        identityNetworkPolicy: null,
                        sessionDefaults: null,
                    }];
                }
                if (typeof sql === "string" && /^\s*(SET\s+LOCAL|SHOW\s+)/i.test(sql)) {
                    return [];
                }
                return originalQueryRawUnsafe.call(db, sql, ...params);
            };
            (db as any).$executeRawUnsafe = async (sql: string, ...params: any[]) => {
                if (typeof sql === "string" && /^\s*SET\s+LOCAL/i.test(sql)) {
                    return 0;
                }
                return originalExecuteRawUnsafe.call(db, sql, ...params);
            };
            (db as any).$transaction = async (fn: any) => fn(db);
            try {
                // Branch 2: Postgres fast-path with empty identities & no tokens/groups.
                const empty1 = await app.inject({
                    method: "GET",
                    url: "/v1/account/profile",
                    headers: testUserHeaders,
                });
                expect(empty1.statusCode).toBe(200);
                expect(queryRawCalls).toBeGreaterThan(0);
                const emptyEtag1 = String(empty1.headers.etag ?? "");
                expect(AccountProfileResponseSchema.parse(empty1.json()).timestamp).toBeGreaterThan(0);

                await delayMs(5);

                const empty2 = await app.inject({
                    method: "GET",
                    url: "/v1/account/profile",
                    headers: { ...testUserHeaders, "if-none-match": emptyEtag1 },
                });
                console.log(
                    `[P6-METRIC] branch=pg-empty status=${empty2.statusCode} firstBytes=${empty1.rawPayload.byteLength} conditionalBytes=${empty2.rawPayload.byteLength}`,
                );
                expect(empty2.statusCode).toBe(304);
                expect(empty2.headers.etag).toBe(emptyEtag1);
                expect(empty2.rawPayload.byteLength).toBe(0);

                // Real change in Branch 2 invalidates ETag.
                pgRow = { ...pgRow, name: "PG Fast Path Renamed" };
                const empty3 = await app.inject({
                    method: "GET",
                    url: "/v1/account/profile",
                    headers: { ...testUserHeaders, "if-none-match": emptyEtag1 },
                });
                expect(empty3.statusCode).toBe(200);
                expect(String(empty3.headers.etag ?? "")).not.toBe(emptyEtag1);
                expect(AccountProfileResponseSchema.parse(empty3.json()).name).toBe("PG Fast Path Renamed");

                // Branch 3: Postgres fast-path with linked identities & no tokens/groups.
                pgRow = {
                    ...pgRow,
                    identities: [
                        {
                            provider: "github",
                            providerLogin: "pg-octocat",
                            profile: { id: 42, login: "pg-octocat", name: "PG Octocat", avatar_url: "https://example.test/a.png" },
                            showOnProfile: true,
                            eligibilityStatus: "eligible",
                        },
                    ],
                };
                const id1 = await app.inject({
                    method: "GET",
                    url: "/v1/account/profile",
                    headers: testUserHeaders,
                });
                expect(id1.statusCode).toBe(200);
                const idEtag1 = String(id1.headers.etag ?? "");
                const idBody1 = AccountProfileResponseSchema.parse(id1.json());
                expect(idBody1.linkedProviders).toHaveLength(1);
                expect(idBody1.linkedProviders[0]?.login).toBe("pg-octocat");
                expect(idBody1.timestamp).toBeGreaterThan(0);

                await delayMs(5);

                const id2 = await app.inject({
                    method: "GET",
                    url: "/v1/account/profile",
                    headers: { ...testUserHeaders, "if-none-match": idEtag1 },
                });
                console.log(
                    `[P6-METRIC] branch=pg-identities status=${id2.statusCode} firstBytes=${id1.rawPayload.byteLength} conditionalBytes=${id2.rawPayload.byteLength}`,
                );
                expect(id2.statusCode).toBe(304);
                expect(id2.headers.etag).toBe(idEtag1);
                expect(id2.rawPayload.byteLength).toBe(0);

                // Real change in Branch 3 invalidates ETag.
                pgRow = {
                    ...pgRow,
                    identities: [
                        {
                            provider: "github",
                            providerLogin: "pg-octocat",
                            profile: { id: 42, login: "pg-octocat", name: "PG Octocat", avatar_url: "https://example.test/a.png" },
                            showOnProfile: false,
                            eligibilityStatus: "eligible",
                        },
                    ],
                };
                const id3 = await app.inject({
                    method: "GET",
                    url: "/v1/account/profile",
                    headers: { ...testUserHeaders, "if-none-match": idEtag1 },
                });
                expect(id3.statusCode).toBe(200);
                expect(String(id3.headers.etag ?? "")).not.toBe(idEtag1);
                expect(AccountProfileResponseSchema.parse(id3.json()).linkedProviders[0]?.showOnProfile).toBe(false);
            } finally {
                (db as any).$queryRaw = originalQueryRaw;
                (db as any).$queryRawUnsafe = originalQueryRawUnsafe;
                (db as any).$executeRaw = originalExecuteRaw;
                (db as any).$executeRawUnsafe = originalExecuteRawUnsafe;
                (db as any).$transaction = originalTransaction;
            }
        });
    });

    it("Accept connected-accounts-v1 branch preserves stable ETag and 0-byte 304", async () => {
        const { authHeaders } = await seedAccountWithContent();

        await withAuthenticatedTestApp(registerAccountProfileRoute, async (app) => {
            const first = await app.inject({
                method: "GET",
                url: "/v1/account/profile",
                headers: { ...authHeaders, accept: ACCOUNT_PROFILE_CONNECTED_ACCOUNTS_ACCEPT_V1 },
            });
            expect(first.statusCode).toBe(200);
            const etag1 = String(first.headers.etag ?? "");
            expect(etag1.length).toBeGreaterThan(2);

            await delayMs(5);

            const second = await app.inject({
                method: "GET",
                url: "/v1/account/profile",
                headers: {
                    ...authHeaders,
                    accept: ACCOUNT_PROFILE_CONNECTED_ACCOUNTS_ACCEPT_V1,
                    "if-none-match": etag1,
                },
            });
            expect(second.statusCode).toBe(304);
            expect(second.rawPayload.byteLength).toBe(0);
        }, { authentication: "real" });
    });
});
