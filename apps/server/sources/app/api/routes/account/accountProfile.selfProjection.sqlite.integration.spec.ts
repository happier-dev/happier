import { randomUUID } from "node:crypto";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
    AccountProfileResponseSchema,
    ConnectedServiceAuthGroupPolicyV1Schema,
} from "@happier-dev/protocol";
import { AccountSelfProfileV1Schema } from "@happier-dev/protocol/account/profile";

import { db } from "@/storage/db";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import {
    createAccountTokenForTests,
    createLightSqliteHarness,
    type LightSqliteHarness,
} from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import {
    createLegacyCredentialFixtureIdentity,
    createLegacyGroupFixtureIdentity,
    createLegacyGroupMemberFixtureIdentity,
} from "../connect/testkit/qualifiedConnectedAccountFixtureIdentity";
import { registerAccountProfileRoute } from "./registerAccountProfileRoute";

function measureWireBytes(rawPayload: Buffer): Readonly<{ raw: number; gzip: number; br: number }> {
    return {
        raw: rawPayload.byteLength,
        gzip: gzipSync(rawPayload).byteLength,
        br: brotliCompressSync(rawPayload, {
            params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 },
        }).byteLength,
    };
}

describe("GET /v1/account/profile?projection=self (SQLite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-account-profile-self-",
            initAuth: true,
            initEncrypt: true,
            initFiles: false,
        });
    }, 180_000);

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    afterEach(async () => {
        harness.resetEnv({
            HAPPIER_SQL_TELEMETRY: "1",
            HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
        });
        await harness.resetDbTables([
            () => db.connectedServiceAuthGroupMember.deleteMany(),
            () => db.connectedServiceAuthGroup.deleteMany(),
            () => db.serviceAccountToken.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.homeGovernancePolicy.deleteMany(),
            () => db.accountIdentity.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function seedRealisticAccountFixture() {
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
                providerUserId: "gh-12345",
                providerLogin: "ada-dev",
                profile: {
                    id: 12345,
                    login: "ada-dev",
                    name: "Ada Lovelace",
                    avatar_url: "https://avatars.example.test/u/12345",
                } as any,
            },
        });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "oidc-work",
                providerUserId: "oidc-sub-ada",
                providerLogin: "ada@corp.example.test",
                profile: {
                    sub: "oidc-sub-ada",
                    preferred_username: "ada@corp.example.test",
                    name: "Ada Lovelace",
                } as any,
            },
        });

        for (let i = 0; i < 2; i += 1) {
            const team = await db.team.create({
                data: {
                    name: `Engineering Team ${i + 1}`,
                    authenticationPolicy: {
                        v: 1,
                        mode: "restricted",
                        accepted: [
                            { kind: "home_method", methodId: "key_challenge" },
                            { kind: "home_method", methodId: "github" },
                        ],
                    },
                },
            });
            await db.teamMembership.create({
                data: { teamId: team.id, accountId: account.id, role: "member", status: "active" },
            });
        }

        const codexCredential = await db.serviceAccountToken.create({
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
                    providerEmail: "ada-work@example.test",
                    providerAccountId: "acct-codex-work-001",
                    health: {
                        v: 1,
                        status: "connected",
                        reconnectRequired: false,
                        lastRefreshFailureKind: null,
                        lastRefreshFailureAt: null,
                    },
                } as any,
                expiresAt: new Date(Date.now() + 3600_000),
            },
        });
        await db.serviceAccountToken.create({
            data: {
                accountId: account.id,
                vendor: "github",
                profileId: "personal",
                ...createLegacyCredentialFixtureIdentity({
                    serviceId: "github",
                    profileId: "personal",
                    credentialKind: "token",
                }),
                token: Buffer.from("{}", "utf8"),
                metadata: {
                    v: 3,
                    storage: "plain_json_v1",
                    kind: "token",
                    providerEmail: "ada-gh@example.test",
                    providerAccountId: "gh-personal-001",
                } as any,
            },
        });
        await db.serviceAccountToken.create({
            data: {
                accountId: account.id,
                vendor: "anthropic",
                profileId: "default",
                ...createLegacyCredentialFixtureIdentity({
                    serviceId: "anthropic",
                    profileId: "default",
                }),
                token: Buffer.from("c2VhbGVkLWFudGhyb3BpYw==", "utf8"),
                metadata: {
                    v: 2,
                    format: "account_scoped_v1",
                    kind: "oauth",
                    credentialRevision: "csr_2223456789ABCDEFGHJKMNPQRS",
                    providerEmail: "ada-claude@example.test",
                    providerAccountId: "acct-claude-001",
                } as any,
            },
        });
        await db.serviceAccountToken.create({
            data: {
                accountId: account.id,
                vendor: "openai",
                profileId: "default",
                ...createLegacyCredentialFixtureIdentity({
                    serviceId: "openai",
                    profileId: "default",
                }),
                token: Buffer.from("c2VhbGVkLW9wZW5haQ==", "utf8"),
                metadata: {
                    v: 2,
                    format: "account_scoped_v1",
                    kind: "token",
                    credentialRevision: "csr_3323456789ABCDEFGHJKMNPQRS",
                    providerEmail: "ada-openai@example.test",
                } as any,
            },
        });

        const group = await db.connectedServiceAuthGroup.create({
            data: {
                accountId: account.id,
                vendor: "openai-codex",
                groupId: "codex-main",
                ...createLegacyGroupFixtureIdentity({
                    serviceId: "openai-codex",
                    groupId: "codex-main",
                }),
                displayName: "Codex Main Pool",
                activeProfileId: "work",
                activeConnectedAccountId: "work",
                generation: 3,
                policyJson: JSON.stringify(ConnectedServiceAuthGroupPolicyV1Schema.parse({})),
            },
        });
        await db.connectedServiceAuthGroupMember.create({
            data: {
                groupDbId: group.id,
                accountId: account.id,
                vendor: "openai-codex",
                groupId: "codex-main",
                profileId: "work",
                ...createLegacyGroupMemberFixtureIdentity({
                    serviceId: "openai-codex",
                    profileId: "work",
                    groupId: "codex-main",
                    credentialId: codexCredential.id,
                    credentialKind: "oauth",
                }),
                priority: 10,
            },
        });

        const token = await createAccountTokenForTests(account.id, {
            kind: "account",
            authority: "present_user",
        });
        return { accountId: account.id, headers: { authorization: `Bearer ${token}` } };
    }

    it("returns a minimal AccountSelfProfileV1 payload, skips connected-service and identity queries, and cuts wire bytes", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
            HAPPIER_SQL_TELEMETRY: "1",
            HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
        });
        const { accountId, headers } = await seedRealisticAccountFixture();

        await withAuthenticatedTestApp(registerAccountProfileRoute, async (app) => {
            // Warm up auth & statement caches on both routes.
            expect((await app.inject({ method: "GET", url: "/v1/account/profile", headers })).statusCode).toBe(200);

            const fullMeasured = await captureSqlTelemetry(() =>
                app.inject({ method: "GET", url: "/v1/account/profile", headers }),
            );
            const selfMeasured = await captureSqlTelemetry(() =>
                app.inject({ method: "GET", url: "/v1/account/profile?projection=self", headers }),
            );

            expect(fullMeasured.result.statusCode).toBe(200);
            expect(selfMeasured.result.statusCode).toBe(200);

            const fullJson = fullMeasured.result.json() as Record<string, unknown>;
            const selfJson = selfMeasured.result.json() as Record<string, unknown>;

            const parsedFull = AccountProfileResponseSchema.parse(fullJson);
            const parsedSelf = AccountSelfProfileV1Schema.parse(selfJson);

            expect(parsedSelf.id).toBe(accountId);
            expect(parsedSelf.name).toBe(parsedFull.name);
            expect(parsedSelf.firstName).toBe(parsedFull.firstName);
            expect(parsedSelf.lastName).toBe(parsedFull.lastName);
            expect(parsedSelf.username).toBe(parsedFull.username);
            expect(parsedSelf.avatar).toEqual(parsedFull.avatar);

            // Must omit all connected-services & linked-identity sections on the wire.
            for (const omittedKey of [
                "connectedServices",
                "connectedServicesV2",
                "connectedServiceCredentialRevisionsV1",
                "connectedAccountsV4",
                "connectedAccountGroupsV4",
                "linkedProviders",
                "linkedIdentityManagementV1",
                "deploymentArrival",
                "repairCandidates",
            ]) {
                expect(Object.prototype.hasOwnProperty.call(selfJson, omittedKey), `unexpected key ${omittedKey}`).toBe(false);
            }

            // Full profile still carries all 4 connected accounts and 2 linked providers.
            expect(parsedFull.connectedAccountsV4).toHaveLength(4);
            expect(parsedFull.connectedAccountGroupsV4).toHaveLength(1);
            expect(parsedFull.linkedProviders).toHaveLength(2);

            const fullWire = measureWireBytes(fullMeasured.result.rawPayload);
            const selfWire = measureWireBytes(selfMeasured.result.rawPayload);
            const fullSql = fullMeasured.summary!;
            const selfSql = selfMeasured.summary!;

            console.info("[W60-P3-PROOF]", JSON.stringify({
                before: {
                    wire: fullWire,
                    sqlCount: fullSql.sqlCount,
                    ormCount: fullSql.ormCount,
                    txCount: fullSql.txCount,
                    tables: fullSql.sqlFingerprints,
                },
                after: {
                    wire: selfWire,
                    sqlCount: selfSql.sqlCount,
                    ormCount: selfSql.ormCount,
                    txCount: selfSql.txCount,
                    tables: selfSql.sqlFingerprints,
                },
            }));

            // Wire reduction proof on the exact same workload.
            expect(selfWire.raw).toBeLessThan(fullWire.raw / 10);
            expect(selfWire.br).toBeLessThan(fullWire.br / 3);
            expect(selfWire.gzip).toBeLessThan(fullWire.gzip / 3);

            // SQL query count proof: self projection skips all connected-service, identity, governance & team queries.
            expect(selfSql.sqlCount).toBeLessThan(fullSql.sqlCount);
            expect(selfSql.ormCount).toBeLessThan(fullSql.ormCount);
            const selfTables = new Set((selfSql.sqlFingerprints ?? []).map(fp => fp.table));
            for (const skippedTable of [
                "AccountIdentity",
                "ServiceAccountToken",
                "ConnectedServiceAuthGroup",
                "ConnectedServiceAuthGroupMember",
                "TeamMembership",
                "Team",
                "HomeGovernancePolicy",
            ]) {
                expect(selfTables.has(skippedTable), `unexpected query on ${skippedTable}`).toBe(false);
            }
        }, { authentication: "real" });
    });

    it("keeps default and explicit projection=full identical and rejects unknown projection values with 400", async () => {
        const { headers } = await seedRealisticAccountFixture();

        await withAuthenticatedTestApp(registerAccountProfileRoute, async (app) => {
            const defaultRes = await app.inject({ method: "GET", url: "/v1/account/profile", headers });
            const explicitFullRes = await app.inject({ method: "GET", url: "/v1/account/profile?projection=full", headers });
            const invalidRes = await app.inject({ method: "GET", url: "/v1/account/profile?projection=unknown", headers });
            const unauthSelfRes = await app.inject({ method: "GET", url: "/v1/account/profile?projection=self" });

            expect(defaultRes.statusCode).toBe(200);
            expect(explicitFullRes.statusCode).toBe(200);
            expect(invalidRes.statusCode).toBe(400);
            expect(unauthSelfRes.statusCode).toBe(401);

            const defaultBody = AccountProfileResponseSchema.parse(defaultRes.json());
            const fullBody = AccountProfileResponseSchema.parse(explicitFullRes.json());
            expect({ ...fullBody, timestamp: 0 }).toEqual({ ...defaultBody, timestamp: 0 });
        }, { authentication: "real" });
    });
});
