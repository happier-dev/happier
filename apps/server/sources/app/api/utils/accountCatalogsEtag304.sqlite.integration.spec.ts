import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema } from "@happier-dev/protocol/acp/catalog/catalogRowsV1";
import {
    CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1,
    type ConnectedAccountCatalogContentV1,
} from "@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1";
import {
    CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1,
    CONNECTED_PRESENTATION_ROWS_ROUTE_V1,
} from "@happier-dev/protocol/connect/connectedAccountPresentationRowsV1";
import { PROVIDER_OFFERS_PATH } from "@happier-dev/protocol/plans/providerOffersV1";
import { emptyPromptLibraryRecordV1 } from "@happier-dev/protocol/prompts/library/promptLibraryCatalogV1";
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from "@happier-dev/protocol/prompts/library/promptLibraryRowsV1";
import {
    DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
    PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
} from "@happier-dev/protocol/providers/connections/connectionRowsV1";
import { REMOTE_HOST_ROWS_ROUTE_V1 } from "@happier-dev/protocol/remoteHosts/remoteHostRecordV1";
import { ACCOUNT_ACTIVITY_DELIVERY_PRESENCE_HTTP_PATH_V1 } from "@happier-dev/protocol/sessions/follow/accountActivityDeliveryPresenceV1";
import { buildBackendTargetKeyV2 } from "@happier-dev/protocol";

import { registerConfiguredAgentRowsRoutes } from "@/app/account/agents/registerConfiguredAgentRowsRoutes";
import { registerConnectedAccountConfigurationRowsRoutes } from "@/app/account/connectedAccounts/registerConfigurationRowsRoutes";
import { registerConnectedMetadataRoutes } from "@/app/account/connectedAccounts/registerConnectedMetadataRoutes";
import { registerPromptLibraryRoutes } from "@/app/account/prompts/registerPromptLibraryRoutes";
import { registerProviderConnectionsRoutes } from "@/app/account/providers/registerProviderConnectionsRoutes";
import { registerRemoteHostCatalogRoutes } from "@/app/account/remoteHosts/registerRemoteHostCatalogRoutes";
import { liveActivityTargetsRoutes } from "@/app/api/routes/activity/liveActivityTargetsRoutes";
import { mutateQualifiedConnectedServiceCredential } from "@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository";
import { createQualifiedConnectedAccountGroup } from "@/app/api/routes/connect/qualifiedConnectedAccounts/groupRepository";
import { pushRoutes } from "@/app/api/routes/push/pushRoutes";
import { hostedVoiceBridgeTestEnv } from "@/app/api/routes/voice/hostedVoiceBridge.testkit";
import { registerVoiceBalanceRoute } from "@/app/api/routes/voice/registerVoiceBalanceRoute";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { revokeAccountSignInInTx } from "@/app/auth/accountSignIns";
import { auth } from "@/app/auth/auth";
import { registerAccountPetLibraryRoutes } from "@/app/pets/accountPetLibraryRoutes";
import { registerProviderOfferRoutes } from "@/app/providerOffers/providerOfferRoutes";
import { registerSupporterPerkRoutes } from "@/app/supporter/supporterPerks";
import { resolveVoiceQuotaWindow } from "@/app/voice/voiceQuotaWindow";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

const STRONG_SHA256_ETAG_RE = /^"[0-9a-f]{64}"$/;

function parseVaryTokens(value: string | string[] | undefined): string[] {
    if (!value) return [];
    const list = Array.isArray(value) ? value : [value];
    return list
        .flatMap((entry) => entry.split(","))
        .map((entry) => entry.trim().toLowerCase())
        .filter(Boolean);
}

const providerOfferService = { pluginId: "happier.machine.vercel", localId: "vercel-account" };
const providerOffersEnv = {
    HAPPIER_FEATURE_PLANS__ENABLED: "true",
    HAPPIER_PLANS__CONFIG: "cloud",
    HAPPIER_PROVIDER_OFFERS__CONFIG: JSON.stringify({
        v: 1,
        offers: [
            {
                pluginId: providerOfferService.pluginId,
                descriptorId: providerOfferService.localId,
                audience: "no_connected_account",
                kind: "affiliate",
                url: "https://example.test/offer-nl",
                platformModes: ["web"],
                regions: ["NL"],
                approvedAt: "2020-01-01T00:00:00.000Z",
                validUntil: "2099-01-01T00:00:00.000Z",
            },
            {
                pluginId: "happier.machine.render",
                descriptorId: "render-account",
                audience: "all",
                kind: "affiliate",
                url: "https://example.test/offer-us",
                platformModes: ["web"],
                regions: ["US"],
                approvedAt: "2020-01-01T00:00:00.000Z",
                validUntil: "2099-01-01T00:00:00.000Z",
            },
        ],
    }),
};

const routeEnv: NodeJS.ProcessEnv = {
    ...hostedVoiceBridgeTestEnv,
    HAPPIER_FEATURE_VOICE__ENABLED: "true",
    VOICE_FREE_MINUTES_PER_MONTH: "60",
    VOICE_MAX_SESSION_SECONDS: "600",
    HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: "none",
};

describe("Account catalog, polling, and supporter ETag / 304 (real SQLite + real auth)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-account-catalogs-etag-v2-",
            initAuth: true,
            initEncrypt: true,
            initFiles: true,
            env: routeEnv,
        });
    }, 600_000);

    afterAll(async () => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        await harness?.close();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        harness.resetEnv(routeEnv);
        await harness.resetDbTables([
            () => db.accountPetAsset.deleteMany(),
            () => db.accountPetPackage.deleteMany(),
            () => db.accountLiveActivityTarget.deleteMany(),
            () => db.accountPushToken.deleteMany(),
            () => db.voiceConversation.deleteMany(),
            () => db.supporterRecord.deleteMany(),
            () => db.serviceAccountToken.deleteMany(),
            () => db.connectedServiceAuthGroupMember.deleteMany(),
            () => db.connectedServiceAuthGroup.deleteMany(),
            () => db.userKVStore.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.accountSignIn.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    function registerAllRoutes(app: Parameters<typeof registerConfiguredAgentRowsRoutes>[0]) {
        registerConfiguredAgentRowsRoutes(app);
        registerConnectedAccountConfigurationRowsRoutes(app);
        registerConnectedMetadataRoutes(app);
        registerPromptLibraryRoutes(app);
        registerProviderConnectionsRoutes(app);
        registerRemoteHostCatalogRoutes(app);
        registerAccountPetLibraryRoutes(app);
        registerProviderOfferRoutes(app, providerOffersEnv);
        pushRoutes(app);
        liveActivityTargetsRoutes(app);
        registerVoiceBalanceRoute(app);
        registerSupporterPerkRoutes(app, process.env);
    }

    async function seedAccountsWithRealTokens() {
        const accountA = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", settingsVersion: 4 },
            select: { id: true },
        });
        const accountB = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", settingsVersion: 4 },
            select: { id: true },
        });
        const tokenA = await auth.createToken(accountA.id, undefined, {
            kind: "account",
            authority: "present_user",
            signIn: "new",
        });
        const terminalTokenA = await auth.createToken(accountA.id, undefined, {
            kind: "terminal",
            authority: "account_automation",
            signIn: "new",
        });
        const tokenB = await auth.createToken(accountB.id, undefined, {
            kind: "account",
            authority: "present_user",
            signIn: "new",
        });
        return {
            accountA,
            accountB,
            headersA: { authorization: `Bearer ${tokenA}` },
            terminalHeadersA: { authorization: `Bearer ${terminalTokenA}` },
            headersB: { authorization: `Bearer ${tokenB}` },
        };
    }

    it("enforces 200/304 byte savings, unconditional legacy reads, cross-account & principal isolation, and real DB mutation invalidation across all 14 authenticated GET routes", async () => {
        const { accountA, accountB, headersA, terminalHeadersA, headersB } = await seedAccountsWithRealTokens();
        const byteReport: Array<{ url: string; bytes200: number; bytes304: number }> = [];

        await withAuthenticatedTestApp(registerAllRoutes, async (app) => {
            async function verifyAuthenticatedRouteContract(params: Readonly<{
                url: string;
                mutate: () => Promise<void>;
                assertMutatedBody: (body: unknown) => void;
            }>): Promise<string> {
                // 1. Unconditional GET (released/legacy client): 200 + strong SHA-256 ETag + non-empty JSON body.
                const first = await app.inject({ method: "GET", url: params.url, headers: headersA });
                expect(first.statusCode, `${params.url}: ${first.body}`).toBe(200);
                const etagA = String(first.headers.etag ?? "");
                expect(etagA, `${params.url} must emit strong SHA-256 ETag`).toMatch(STRONG_SHA256_ETAG_RE);
                expect(first.headers["cache-control"]).toBe("private, no-cache");
                expect(parseVaryTokens(first.headers.vary)).toContain("authorization");
                const bytes200 = first.rawPayload.byteLength;
                expect(bytes200).toBeGreaterThan(0);

                // Repeat unconditional GET (without If-None-Match) still returns full 200 body for legacy clients.
                const legacyRepeat = await app.inject({ method: "GET", url: params.url, headers: headersA });
                expect(legacyRepeat.statusCode).toBe(200);
                expect(legacyRepeat.rawPayload.byteLength).toBe(bytes200);
                expect(legacyRepeat.headers.etag).toBe(etagA);

                // 2. Conditional GET with matching If-None-Match -> 304 Not Modified with 0 payload bytes.
                const hit304 = await app.inject({
                    method: "GET",
                    url: params.url,
                    headers: { ...headersA, "if-none-match": etagA },
                });
                expect(hit304.statusCode, `${params.url} conditional repeat`).toBe(304);
                expect(hit304.rawPayload.byteLength).toBe(0);
                expect(hit304.headers.etag).toBe(etagA);
                expect(hit304.headers["cache-control"]).toBe("private, no-cache");
                expect(parseVaryTokens(hit304.headers.vary)).toContain("authorization");

                byteReport.push({ url: params.url, bytes200, bytes304: hit304.rawPayload.byteLength });

                // 3. Cross-account isolation: Account B (identical JSON body!) presenting Account A's ETag NEVER gets 304.
                const crossAccount = await app.inject({
                    method: "GET",
                    url: params.url,
                    headers: { ...headersB, "if-none-match": etagA },
                });
                expect(crossAccount.statusCode, `${params.url} cross-account must not 304`).toBe(200);
                expect(crossAccount.body).toBe(first.body);
                expect(String(crossAccount.headers.etag ?? "")).toMatch(STRONG_SHA256_ETAG_RE);
                expect(crossAccount.headers.etag).not.toBe(etagA);

                // 4. Same-Account distinct principal/scope-shape isolation (terminal vs account): NEVER cross-304.
                const terminalScope = await app.inject({
                    method: "GET",
                    url: params.url,
                    headers: { ...terminalHeadersA, "if-none-match": etagA },
                });
                expect(terminalScope.statusCode, `${params.url} terminal scope must not 304`).toBe(200);
                expect(terminalScope.body).toBe(first.body);
                expect(String(terminalScope.headers.etag ?? "")).toMatch(STRONG_SHA256_ETAG_RE);
                expect(terminalScope.headers.etag).not.toBe(etagA);

                // 5. Real DB mutation invalidation -> stale If-None-Match returns fresh 200 with updated body & new ETag.
                await params.mutate();
                const afterMutation = await app.inject({
                    method: "GET",
                    url: params.url,
                    headers: { ...headersA, "if-none-match": etagA },
                });
                expect(afterMutation.statusCode, `${params.url} after mutation: ${afterMutation.body}`).toBe(200);
                const nextEtag = String(afterMutation.headers.etag ?? "");
                expect(nextEtag).toMatch(STRONG_SHA256_ETAG_RE);
                expect(nextEtag).not.toBe(etagA);
                expect(afterMutation.rawPayload.byteLength).toBeGreaterThan(0);
                params.assertMutatedBody(afterMutation.json());

                // 6. Repeat conditional GET with new ETag settles back to 0-byte 304.
                const settled304 = await app.inject({
                    method: "GET",
                    url: params.url,
                    headers: { ...headersA, "if-none-match": nextEtag },
                });
                expect(settled304.statusCode).toBe(304);
                expect(settled304.rawPayload.byteLength).toBe(0);
                expect(settled304.headers.etag).toBe(nextEtag);

                return nextEtag;
            }

            // (1) ACP catalog
            const acpRecord = AcpCatalogRecordV1Schema.parse({
                v: 1,
                definitions: [{
                    id: "configured-agent",
                    name: "configured-agent",
                    title: "Configured Agent",
                    launch: { kind: "command", command: "configured-agent", args: ["--acp"] },
                    env: {},
                    capabilities: {},
                    defaultModel: "default",
                    createdAt: 1,
                    updatedAt: 2,
                }],
            });
            const etagAcp = await verifyAuthenticatedRouteContract({
                url: ACP_CATALOG_ROWS_ROUTE_V1,
                mutate: async () => {
                    const res = await app.inject({
                        method: "POST",
                        url: ACP_CATALOG_ROWS_ROUTE_V1,
                        headers: headersA,
                        payload: {
                            expectedRevision: "absent",
                            source: "fresh",
                            sourceSettingsVersion: 4,
                            content: { t: "plain", v: acpRecord },
                        },
                    });
                    expect(res.statusCode, res.body).toBe(200);
                    expect(res.json()).toMatchObject({ status: "updated", revision: 0 });
                },
                assertMutatedBody: (body) => expect(body).toMatchObject({ status: "present", revision: 0 }),
            });

            // (2) Connected-account configuration rows (:key) + cross-key ETag isolation when both absent
            const configKeyUrl = `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/configurations`;
            const purposesKeyUrl = `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`;
            const absentConfig = await app.inject({ method: "GET", url: configKeyUrl, headers: headersA });
            const absentPurposes = await app.inject({
                method: "GET",
                url: purposesKeyUrl,
                headers: { ...headersA, "if-none-match": String(absentConfig.headers.etag ?? "") },
            });
            expect(absentPurposes.statusCode).toBe(200);
            expect(absentPurposes.headers.etag).not.toBe(absentConfig.headers.etag);

            const configContent: ConnectedAccountCatalogContentV1 = {
                t: "plain",
                v: {
                    key: "configurations",
                    value: {
                        v: 1,
                        entries: [{
                            service: { pluginId: "happier.connected-account.example", localId: "cloud" },
                            modeId: "native-api",
                            revision: "config-1",
                            values: { region: "eu" },
                            secretRefs: {},
                        }],
                    },
                },
            };
            const etagConfigRows = await verifyAuthenticatedRouteContract({
                url: configKeyUrl,
                mutate: async () => {
                    const res = await app.inject({
                        method: "POST",
                        url: configKeyUrl,
                        headers: headersA,
                        payload: {
                            expectedRevision: "absent",
                            sourceSettingsVersion: 4,
                            content: configContent,
                            referencedSavedSecretIds: [],
                        },
                    });
                    expect(res.statusCode, res.body).toBe(200);
                    expect(res.json()).toMatchObject({ status: "updated", revision: 0 });
                },
                assertMutatedBody: (body) => expect(body).toMatchObject({ status: "present", revision: 0 }),
            });

            // (3) Connected presentation
            const connectedService = { pluginId: "test.connected", localId: "service" };
            const etagPresentation = await verifyAuthenticatedRouteContract({
                url: CONNECTED_PRESENTATION_ROWS_ROUTE_V1,
                mutate: async () => {
                    const res = await app.inject({
                        method: "POST",
                        url: CONNECTED_PRESENTATION_ROWS_ROUTE_V1,
                        headers: headersA,
                        payload: {
                            expectedRevision: "absent",
                            sourceSettingsVersion: 4,
                            content: {
                                t: "plain",
                                v: {
                                    v: 1,
                                    entries: [{
                                        v: 1,
                                        subject: { kind: "account", account: { service: connectedService, accountId: "acct:1" } },
                                        label: "Primary Connected Account",
                                    }],
                                },
                            },
                        },
                    });
                    expect(res.statusCode, res.body).toBe(200);
                    expect(res.json()).toMatchObject({ status: "updated", revision: 0 });
                },
                assertMutatedBody: (body) => expect(body).toMatchObject({ status: "present", revision: 0 }),
            });

            // (4) Connected acknowledgements
            const ackAgentTargetKey = buildBackendTargetKeyV2({
                kind: "agent",
                identity: { pluginId: "happier.agent.codex", localId: "codex" },
            });
            const etagAcknowledgements = await verifyAuthenticatedRouteContract({
                url: CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1,
                mutate: async () => {
                    const createdGroup = await createQualifiedConnectedAccountGroup({
                        accountId: accountA.id,
                        service: connectedService,
                        group: { groupId: "pool-etag" },
                    });
                    expect(createdGroup.status).toBe("written");
                    const res = await app.inject({
                        method: "POST",
                        url: CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1,
                        headers: headersA,
                        payload: {
                            expectedRevision: "absent",
                            sourceSettingsVersion: 4,
                            content: {
                                t: "plain",
                                v: {
                                    v: 1,
                                    entries: [{
                                        v: 1,
                                        subject: {
                                            kind: "adoption",
                                            agentTargetKey: ackAgentTargetKey,
                                            service: connectedService,
                                            groupId: "pool-etag",
                                        },
                                        acknowledged: true,
                                    }],
                                },
                            },
                        },
                    });
                    expect(res.statusCode, res.body).toBe(200);
                    expect(res.json()).toMatchObject({ status: "updated", revision: 0 });
                },
                assertMutatedBody: (body) => expect(body).toMatchObject({ status: "present", revision: 0 }),
            });

            // (5) & (6) Prompt library single row (:key) and list (?keys=...) + cross-key/query isolation
            const promptCodingUrl = `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/coding`;
            const promptVoiceUrl = `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/voice`;
            const absentCoding = await app.inject({ method: "GET", url: promptCodingUrl, headers: headersA });
            const absentVoice = await app.inject({
                method: "GET",
                url: promptVoiceUrl,
                headers: { ...headersA, "if-none-match": String(absentCoding.headers.etag ?? "") },
            });
            expect(absentVoice.statusCode).toBe(200);
            expect(absentVoice.headers.etag).not.toBe(absentCoding.headers.etag);

            const etagPromptRow = await verifyAuthenticatedRouteContract({
                url: promptCodingUrl,
                mutate: async () => {
                    const res = await app.inject({
                        method: "POST",
                        url: promptCodingUrl,
                        headers: headersA,
                        payload: {
                            expectedRevision: "absent",
                            sourceSettingsVersion: 4,
                            content: { t: "plain", v: emptyPromptLibraryRecordV1("coding") },
                        },
                    });
                    expect(res.statusCode, res.body).toBe(200);
                    expect(res.json()).toMatchObject({ status: "updated", revision: 0 });
                },
                assertMutatedBody: (body) => expect(body).toMatchObject({ status: "present", revision: 0 }),
            });

            const etagPromptList = await verifyAuthenticatedRouteContract({
                url: `${PROMPT_LIBRARY_ROWS_ROUTE_V1}?keys=voice`,
                mutate: async () => {
                    const res = await app.inject({
                        method: "POST",
                        url: promptVoiceUrl,
                        headers: headersA,
                        payload: {
                            expectedRevision: "absent",
                            sourceSettingsVersion: 4,
                            content: { t: "plain", v: emptyPromptLibraryRecordV1("voice") },
                        },
                    });
                    expect(res.statusCode, res.body).toBe(200);
                    expect(res.json()).toMatchObject({ status: "updated", revision: 0 });
                },
                assertMutatedBody: (body) => expect(body).toMatchObject({
                    status: "listed",
                    rows: [expect.objectContaining({ key: "voice", revision: 0 })],
                }),
            });

            // (7) Provider connections catalog
            const etagProviderConn = await verifyAuthenticatedRouteContract({
                url: PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
                mutate: async () => {
                    const res = await app.inject({
                        method: "POST",
                        url: PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
                        headers: headersA,
                        payload: {
                            expectedRevision: "absent",
                            sourceSettingsVersion: 4,
                            referencedSavedSecretIds: [],
                            savedSecretRevisions: [],
                            content: { t: "plain", v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 },
                        },
                    });
                    expect(res.statusCode, res.body).toBe(200);
                    expect(res.json()).toMatchObject({ status: "updated", revision: 0 });
                },
                assertMutatedBody: (body) => expect(body).toMatchObject({ status: "present", revision: 0 }),
            });

            // (8) Remote hosts catalog
            const etagRemoteHosts = await verifyAuthenticatedRouteContract({
                url: REMOTE_HOST_ROWS_ROUTE_V1,
                mutate: async () => {
                    const res = await app.inject({
                        method: "POST",
                        url: REMOTE_HOST_ROWS_ROUTE_V1,
                        headers: headersA,
                        payload: {
                            mutation: {
                                expectedRevision: "absent",
                                sourceSettingsVersion: 4,
                                referencedSavedSecretRevisions: [],
                                content: {
                                    t: "plain",
                                    v: {
                                        v: 1,
                                        hosts: [{
                                            id: "host-etag-1",
                                            name: "Build host",
                                            ssh: { target: "builder@example.test", authMode: "agent" },
                                            createdAt: 1,
                                            updatedAt: 1,
                                            lastUsedAt: null,
                                        }],
                                    },
                                },
                            },
                        },
                    });
                    expect(res.statusCode, res.body).toBe(200);
                    expect(res.json()).toMatchObject({ status: "updated", revision: 0 });
                },
                assertMutatedBody: (body) => expect(body).toMatchObject({ status: "present", revision: 0 }),
            });

            // (9) Account pets
            const etagPets = await verifyAuthenticatedRouteContract({
                url: "/v1/account/pets",
                mutate: async () => {
                    await db.accountPetPackage.create({
                        data: {
                            id: "pet-etag-1",
                            accountId: accountA.id,
                            packageFormat: "codex-compatible-atlas-v1",
                            contentMode: "plain",
                            manifest: {
                                id: "blink",
                                displayName: "Blink",
                                description: "Happier companion pet",
                                spritesheetPath: "spritesheet.webp",
                            },
                            digest: "sha256:pkg-etag-1",
                            sizeBytes: 128,
                            origin: { kind: "manualImport" },
                            version: 1,
                        },
                    });
                    await db.accountPetAsset.create({
                        data: {
                            id: "asset-etag-1",
                            accountId: accountA.id,
                            petPackageId: "pet-etag-1",
                            contentMode: "plain",
                            storageKind: "privateFile",
                            objectKey: `pets/${accountA.id}/etag-1.webp`,
                            byteLength: 128,
                            mediaType: "image/webp",
                            digest: "sha256:asset-etag-1",
                        },
                    });
                },
                assertMutatedBody: (body) => expect(body).toMatchObject({
                    ok: true,
                    pets: [expect.objectContaining({ accountPetId: "pet-etag-1" })],
                }),
            });

            // (10) Provider offers (+ distinct region query isolation)
            const offersNlUrl = `${PROVIDER_OFFERS_PATH}?region=NL&platformMode=web`;
            const offersUsUrl = `${PROVIDER_OFFERS_PATH}?region=US&platformMode=web`;
            const offersNlRes = await app.inject({ method: "GET", url: offersNlUrl, headers: headersA });
            const offersUsRes = await app.inject({
                method: "GET",
                url: offersUsUrl,
                headers: { ...headersA, "if-none-match": String(offersNlRes.headers.etag ?? "") },
            });
            expect(offersUsRes.statusCode).toBe(200);
            expect(offersUsRes.headers.etag).not.toBe(offersNlRes.headers.etag);

            const etagProviderOffers = await verifyAuthenticatedRouteContract({
                url: offersNlUrl,
                mutate: async () => {
                    const seeded = await mutateQualifiedConnectedServiceCredential({
                        accountId: accountA.id,
                        ref: { service: providerOfferService, accountId: "primary" },
                        authenticationModeId: "api-key",
                        expectedCredentialRevision: null,
                        content: { t: "plain", v: { token: "fixture-only" } },
                        metadata: { displayName: "Fixture Primary", scopes: ["account.read"] },
                    });
                    expect(seeded.status).toBe("written");
                },
                assertMutatedBody: (body) => expect(body).toEqual({ offers: [] }),
            });

            // (11) & (12) Push tokens & Activity delivery presence
            const etagPushTokens = await verifyAuthenticatedRouteContract({
                url: "/v1/push-tokens",
                mutate: async () => {
                    await db.accountPushToken.create({
                        data: {
                            accountId: accountA.id,
                            token: "ExponentPushToken[etag-v2-1]",
                            clientServerUrl: "https://home.example.test",
                        },
                    });
                },
                assertMutatedBody: (body) => expect(body).toMatchObject({
                    tokens: [expect.objectContaining({ token: "ExponentPushToken[etag-v2-1]" })],
                }),
            });

            // Clear push tokens for both accounts so delivery-presence starts identical (`pushTokens: false`).
            await db.accountPushToken.deleteMany({ where: { accountId: accountA.id } });
            const etagDeliveryPresence = await verifyAuthenticatedRouteContract({
                url: ACCOUNT_ACTIVITY_DELIVERY_PRESENCE_HTTP_PATH_V1,
                mutate: async () => {
                    await db.accountPushToken.create({
                        data: {
                            accountId: accountA.id,
                            token: "ExponentPushToken[etag-presence-1]",
                        },
                    });
                },
                assertMutatedBody: (body) => expect(body).toMatchObject({ pushTokens: true }),
            });

            // (13) Live activity targets
            const etagLiveActivity = await verifyAuthenticatedRouteContract({
                url: "/v1/live-activity-targets",
                mutate: async () => {
                    await db.accountLiveActivityTarget.create({
                        data: {
                            accountId: accountA.id,
                            deviceId: "device-1",
                            serverId: "server-1",
                            sessionId: "session-1",
                            activityInstanceKey: "act-key-1",
                            activityId: "act-1",
                            activityName: "Session Activity",
                            targetIdentityHash: "identity-hash-1",
                            transportMode: "background_wake",
                            tokenKind: "expo_push",
                            expoPushToken: "ExponentPushToken[live-1]",
                        },
                    });
                },
                assertMutatedBody: (body) => expect(body).toMatchObject({
                    targets: [expect.objectContaining({ activityId: "act-1" })],
                }),
            });

            // (14) Hosted voice balance
            const etagVoiceBalance = await verifyAuthenticatedRouteContract({
                url: "/v1/voice/balance",
                mutate: async () => {
                    const now = new Date();
                    await db.voiceConversation.create({
                        data: {
                            accountId: accountA.id,
                            providerId: "elevenlabs_agents",
                            providerConversationId: `conv-etag-${randomUUID()}`,
                            startedAt: now,
                            endedAt: now,
                            durationSeconds: 120,
                            grantedBy: "free",
                            grantPeriodKey: resolveVoiceQuotaWindow(now).periodKey,
                        },
                    });
                },
                assertMutatedBody: (body) => expect(body).toMatchObject({
                    monthlyIncludedSeconds: 3600,
                    remainingSeconds: 3480,
                }),
            });

            // Refresh current live ETag for /v1/push-tokens after delivery-presence created a new push token,
            // so EVERY ETag in authenticatedEtags would return 304 if auth were not re-evaluated first.
            const livePushTokens = await app.inject({ method: "GET", url: "/v1/push-tokens", headers: headersA });
            expect(livePushTokens.statusCode).toBe(200);
            const livePushTokensEtag = String(livePushTokens.headers.etag ?? "");
            expect(livePushTokensEtag).toMatch(STRONG_SHA256_ETAG_RE);
            expect(livePushTokensEtag).not.toBe(etagPushTokens);

            // ------------------------------------------------------------------
            // Auth re-evaluation BEFORE 304: missing auth, invalid bearer, and
            // REAL revoked AccountSignIn MUST return 401 (NEVER 304, NO ETag)
            // across ALL 14 authenticated GET routes.
            // ------------------------------------------------------------------
            const authenticatedEtags: ReadonlyArray<readonly [string, string]> = [
                [ACP_CATALOG_ROWS_ROUTE_V1, etagAcp],
                [configKeyUrl, etagConfigRows],
                [CONNECTED_PRESENTATION_ROWS_ROUTE_V1, etagPresentation],
                [CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1, etagAcknowledgements],
                [promptCodingUrl, etagPromptRow],
                [`${PROMPT_LIBRARY_ROWS_ROUTE_V1}?keys=voice`, etagPromptList],
                [PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, etagProviderConn],
                [REMOTE_HOST_ROWS_ROUTE_V1, etagRemoteHosts],
                ["/v1/account/pets", etagPets],
                [offersNlUrl, etagProviderOffers],
                ["/v1/push-tokens", livePushTokensEtag],
                [ACCOUNT_ACTIVITY_DELIVERY_PRESENCE_HTTP_PATH_V1, etagDeliveryPresence],
                ["/v1/live-activity-targets", etagLiveActivity],
                ["/v1/voice/balance", etagVoiceBalance],
            ];

            // Missing and malformed bearers with Account A's valid ETag -> 401, no ETag.
            for (const [url, etag] of authenticatedEtags) {
                const missing = await app.inject({
                    method: "GET",
                    url,
                    headers: { "if-none-match": etag },
                });
                expect(missing.statusCode, `${url} missing auth`).toBe(401);
                expect(missing.headers.etag).toBeUndefined();

                const invalid = await app.inject({
                    method: "GET",
                    url,
                    headers: { authorization: "Bearer invalid-token", "if-none-match": etag },
                });
                expect(invalid.statusCode, `${url} invalid auth`).toBe(401);
                expect(invalid.headers.etag).toBeUndefined();
            }

            // Revoke Account A's real AccountSignIn in SQLite.
            const signIns = await db.accountSignIn.findMany({
                where: { accountId: accountA.id },
                select: { id: true },
            });
            expect(signIns.length).toBeGreaterThan(0);
            for (const signIn of signIns) {
                const revoked = await inTx((tx) => revokeAccountSignInInTx(tx, accountA.id, signIn.id));
                expect(revoked).toBe(true);
            }

            // Presenting the revoked token + Account A's previously matching ETag -> 401 (NEVER 304, NO ETag)!
            for (const [url, etag] of authenticatedEtags) {
                const revokedRes = await app.inject({
                    method: "GET",
                    url,
                    headers: { ...headersA, "if-none-match": etag },
                });
                expect(revokedRes.statusCode, `${url} revoked sign-in must return 401 before 304`).toBe(401);
                expect(revokedRes.headers.etag).toBeUndefined();
            }

            // 401 auth refusal before 304 on suspended/inactive account for delivery presence.
            const freshTokenB = await auth.createToken(accountB.id, undefined, {
                kind: "account",
                authority: "present_user",
                signIn: "new",
            });
            const presenceB = await app.inject({
                method: "GET",
                url: ACCOUNT_ACTIVITY_DELIVERY_PRESENCE_HTTP_PATH_V1,
                headers: { authorization: `Bearer ${freshTokenB}` },
            });
            expect(presenceB.statusCode).toBe(200);
            const presenceBEtag = String(presenceB.headers.etag ?? "");
            expect(presenceBEtag).toMatch(STRONG_SHA256_ETAG_RE);

            await db.account.update({ where: { id: accountB.id }, data: { status: "suspended" } });
            const inactiveRes = await app.inject({
                method: "GET",
                url: ACCOUNT_ACTIVITY_DELIVERY_PRESENCE_HTTP_PATH_V1,
                headers: { authorization: `Bearer ${freshTokenB}`, "if-none-match": presenceBEtag },
            });
            expect(inactiveRes.statusCode, "suspended account must be refused with 401 before 304").toBe(401);
            expect(inactiveRes.headers.etag).toBeUndefined();
            expect(inactiveRes.json()).toEqual(expect.objectContaining({ error: expect.any(String) }));

            console.info(
                `ACCOUNT_CATALOGS_ETAG_V2_BYTES ${byteReport.map((r) => `${r.url}:${r.bytes200}->${r.bytes304}`).join(" ")}`,
            );
        }, { authentication: "real" });
    }, 120_000);

    it("serves /v1/supporters/public with public Cache-Control, 0-byte 304, legacy unconditional 200, and real DB mutation invalidation", async () => {
        await db.supporterRecord.createMany({
            data: [
                {
                    code: randomUUID().replace(/-/g, ""),
                    number: 1,
                    kind: "supporter_once",
                    grantedAt: new Date("2026-01-15T00:00:00Z"),
                    publicName: "Alice",
                    githubLogin: "alice",
                },
                {
                    code: randomUUID().replace(/-/g, ""),
                    number: 2,
                    kind: "supporter_monthly",
                    grantedAt: new Date("2026-02-20T00:00:00Z"),
                    publicName: "Bob",
                    githubLogin: "bob",
                },
            ],
        });

        await withAuthenticatedTestApp(registerAllRoutes, async (app) => {
            const first = await app.inject({ method: "GET", url: "/v1/supporters/public" });
            expect(first.statusCode).toBe(200);
            const etag1 = String(first.headers.etag ?? "");
            expect(etag1).toMatch(STRONG_SHA256_ETAG_RE);
            expect(first.headers["cache-control"]).toBe("public, max-age=60, stale-while-revalidate=300");
            expect(parseVaryTokens(first.headers.vary)).not.toContain("authorization");
            expect(first.rawPayload.byteLength).toBeGreaterThan(0);

            // Repeat unconditional GET (legacy client) returns full 200 body.
            const legacy = await app.inject({ method: "GET", url: "/v1/supporters/public" });
            expect(legacy.statusCode).toBe(200);
            expect(legacy.rawPayload.byteLength).toBe(first.rawPayload.byteLength);

            // Conditional GET returns 304 with 0 payload bytes.
            const hit304 = await app.inject({
                method: "GET",
                url: "/v1/supporters/public",
                headers: { "if-none-match": etag1 },
            });
            expect(hit304.statusCode).toBe(304);
            expect(hit304.rawPayload.byteLength).toBe(0);
            expect(hit304.headers.etag).toBe(etag1);
            expect(hit304.headers["cache-control"]).toBe("public, max-age=60, stale-while-revalidate=300");

            // Mutate real SQLite SupporterRecord -> stale ETag returns fresh 200 with updated entries & new ETag.
            await db.supporterRecord.create({
                data: {
                    code: randomUUID().replace(/-/g, ""),
                    number: 3,
                    kind: "github_sponsor",
                    grantedAt: new Date("2026-03-10T00:00:00Z"),
                    publicName: "Carol",
                    githubLogin: "carol",
                },
            });
            const updated = await app.inject({
                method: "GET",
                url: "/v1/supporters/public",
                headers: { "if-none-match": etag1 },
            });
            expect(updated.statusCode).toBe(200);
            expect(updated.rawPayload.byteLength).toBeGreaterThan(first.rawPayload.byteLength);
            const etag2 = String(updated.headers.etag ?? "");
            expect(etag2).toMatch(STRONG_SHA256_ETAG_RE);
            expect(etag2).not.toBe(etag1);
            expect(updated.json()).toMatchObject({ total: 3 });

            // Settles back to 0-byte 304 on new ETag.
            const settled304 = await app.inject({
                method: "GET",
                url: "/v1/supporters/public",
                headers: { "if-none-match": etag2 },
            });
            expect(settled304.statusCode).toBe(304);
            expect(settled304.rawPayload.byteLength).toBe(0);

            console.info(
                `SUPPORTERS_PUBLIC_ETAG_V2_BYTES 200=${first.rawPayload.byteLength}->304=${hit304.rawPayload.byteLength} updated_200=${updated.rawPayload.byteLength}->304=${settled304.rawPayload.byteLength}`,
            );
        }, { authentication: "real" });
    }, 60_000);
});
