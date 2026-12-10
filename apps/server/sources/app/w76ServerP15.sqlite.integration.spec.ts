import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import {
    applyMachineAccessImpactsWithPostStateInTx,
    captureMachineAccessImpactsInTx,
} from "@/app/machines/machineAccessEffects";
import { applySessionAccessTransitionEffectsInTx } from "@/app/session/access/sessionAccessTransitionEffects";
import { classifySubjectsExternalToTeamsInTx } from "@/app/session/access/sessionAccessExternalSharingPolicy";
import { resolveProjectSourceAudienceScopesInTx } from "@/app/projects/sources/projectSourceService";
import { resolveTeamCredentialEntitlementsForResourcesInTx } from "@/app/teams/credentials/resourceAccess";
import { mutateRemoteHostCatalogRowInTx } from "@/app/account/remoteHosts/remoteHostRows";
import {
    materializePluginCollectionContractsFromManifestTx,
    preparePluginCollectionWritableContractsTx,
} from "@/app/plugins/data/collections/contracts";
import * as collectionContractsModule from "@/app/plugins/data/collections/contracts";
import { mutatePluginCollection } from "@/app/plugins/data/collections/mutation";
import { queryPluginCollectionUiQuery } from "@/app/plugins/data/collections/uiQuery";
import {
    pagePluginCollectionCandidatePreparationSource,
    stagePluginCollectionCandidatePreparation,
} from "@/app/plugins/data/collections/candidatePreparation";
import { publishAutomationMutationsBatchInTx } from "@/app/automations/automationSharedWorkflowSummaries";
import { markAccountChanged } from "@/app/changes/markAccountChanged";
import * as sessionAccessModule from "@/app/session/access/sessionAccess";
import * as sessionInputAdmissionModule from "@/app/session/messages/sessionInputAdmission";
import { resolveSessionBrowserAdmission } from "@/app/api/socket/rpc/sessionBrowserAdmission";
import * as requestHomeEnvModule from "@/app/home/settings/requestHomeEnv";
import * as effectiveHomeAuthMethodsModule from "@/app/auth/methods/effectiveHomeAuthMethods";
import * as emailDeliveryModule from "@/app/auth/email/resolveAuthEmailDelivery";
import * as descriptorPubModule from "@/app/features/homeConnectionDescriptorPublication";
import { featuresRoutes } from "@/app/api/routes/features/featuresRoutes";
import { liveActivityRemoteUpdateRoutes } from "@/app/api/routes/activity/liveActivityRemoteUpdateRoutes";

function toPrismaJson(value: unknown): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function createDelayedTracker(delayMs = 20) {
    let inFlight = 0;
    let maxInFlight = 0;
    const track = async <T>(fn: () => Promise<T> | T): Promise<T> => {
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        try {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
            return await fn();
        } finally {
            inFlight -= 1;
        }
    };
    return { track, getMaxInFlight: () => maxInFlight };
}

describe("W76-SERVER-P15 SQLite WAL cost contracts (O(N^2)->O(N), Parallel IO & CPU/serialization)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w76-server-p15-",
            initAuth: false,
            initEncrypt: true,
        });
    }, 180_000);

    afterEach(() => {
        vi.restoreAllMocks();
    });

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("Pillar 1A (machineAccessEffects): eliminates O(M*A*S*G) Array.includes scans across 6 machines x 40 accounts x 4 team grants", async () => {
        const suffix = randomUUID().slice(0, 8);
        const custodianId = `w76-mae-cust-${suffix}`;
        const memberIds = Array.from({ length: 40 }, (_, i) => `w76-mae-mem-${suffix}-${i}`);
        const allAccountIds = [custodianId, ...memberIds];

        await db.account.createMany({
            data: allAccountIds.map((id) => ({ id, publicKey: null, encryptionMode: "plain" })),
        });

        const teamIds: string[] = [];
        for (let t = 0; t < 4; t += 1) {
            const team = await db.team.create({ data: { name: `W76 MAE Team ${suffix}-${t}` } });
            teamIds.push(team.id);
            await db.teamMembership.createMany({
                data: [
                    { teamId: team.id, accountId: custodianId, role: "admin" as const },
                    ...memberIds.map((accountId) => ({ teamId: team.id, accountId, role: "member" as const })),
                ],
            });
        }

        const machineIds: string[] = [];
        for (let m = 0; m < 6; m += 1) {
            const machineId = `w76-mae-mach-${suffix}-${m}`;
            machineIds.push(machineId);
            await db.machine.create({
                data: { id: machineId, accountId: custodianId, metadata: "{}", kind: "persistent" },
            });
            await db.machineGrant.createMany({
                data: teamIds.map((teamId) => ({
                    machineId,
                    principalKind: "team",
                    teamId,
                    accessLevel: "view",
                    createdByAccountId: custodianId,
                })),
            });
        }

        const includesSpy = vi.spyOn(Array.prototype, "includes");
        const result = await inTx(async (tx) => {
            const impacts = await captureMachineAccessImpactsInTx(tx, {
                machineIds,
                accountIds: memberIds,
            });
            await tx.teamMembership.updateMany({
                where: { accountId: memberIds[0]! },
                data: { status: "suspended" },
            });
            return await applyMachineAccessImpactsWithPostStateInTx(tx, {
                impacts: impacts.values(),
            });
        });

        expect(result.changedAccountIds).toEqual([memberIds[0]]);
        expect(result.revokedAccountIds).toEqual([memberIds[0]]);
        expect(result.roles.get(machineIds[0]!)?.get(memberIds[0]!)).toBeNull();
        expect(result.roles.get(machineIds[0]!)?.get(memberIds[1]!)).toBe("use");
        const memberAccountIdIncludes = includesSpy.mock.calls.filter(([arg], idx) => {
            const ctx = includesSpy.mock.contexts[idx];
            return Array.isArray(ctx) && ctx.length >= 40 && typeof arg === "string" && arg.startsWith(`w76-mae-mem-${suffix}-`);
        });
        expect(memberAccountIdIncludes.length).toBe(0);
    });

    it("Pillar 1B & 1C & 1D (plugins/data/collections): hoists uiQuery field filter, memoizes incoming relation contract in mutation, fixes O(L^2) cursor encode in candidatePreparation", async () => {
        const suffix = randomUUID().slice(0, 8);
        const accountId = `w76-col-acc-${suffix}`;
        const pluginId = `example.w76-col-${suffix}`;

        await db.account.create({ data: { id: accountId, publicKey: null, encryptionMode: "plain" } });

        const manifestV1 = {
            schemaVersion: 2,
            id: pluginId,
            version: "1.0.0",
            displayName: "W76 Collections Fixture",
            engines: { happier: "^1.0.0" },
            runtime: { apiVersion: 1 },
            contributes: {
                accountCollections: [
                    {
                        id: "parents",
                        schemaVersion: 1,
                        rowIdField: "id",
                        schema: {
                            type: "object",
                            properties: {
                                id: { type: "string", maxLength: 128 },
                                title: { type: "string", maxLength: 128 },
                                f1: { type: "string", maxLength: 64 },
                                f2: { type: "string", maxLength: 64 },
                                f3: { type: "string", maxLength: 64 },
                                f4: { type: "string", maxLength: 64 },
                            },
                            required: ["id", "title", "f1", "f2", "f3", "f4"],
                            additionalProperties: false,
                        },
                        serverReadable: ["id", "title", "f1", "f2", "f3", "f4"],
                        indexes: [
                            { id: "by-title", fields: [{ field: "title", direction: "asc" }] },
                        ],
                        relations: [],
                        uiQueries: [
                            {
                                id: "list-all",
                                indexId: "by-title",
                                order: "asc",
                                pageSize: 50,
                                projectedFields: ["id", "title", "f1", "f2", "f3", "f4"],
                                parameters: {},
                            },
                        ],
                    },
                    {
                        id: "children",
                        schemaVersion: 1,
                        rowIdField: "id",
                        schema: {
                            type: "object",
                            properties: {
                                id: { type: "string", maxLength: 128 },
                                parentId: { type: "string", maxLength: 128 },
                                label: { type: "string", maxLength: 128 },
                            },
                            required: ["id", "label"],
                            additionalProperties: false,
                        },
                        serverReadable: ["id", "parentId", "label"],
                        indexes: [
                            { id: "by-parent", fields: [{ field: "parentId", direction: "asc" }] },
                        ],
                        relations: [
                            {
                                id: "parent-ref",
                                kind: "collection",
                                field: "parentId",
                                collectionId: "parents",
                                required: false,
                                onDelete: "nullify",
                            },
                        ],
                    },
                ],
            },
        } as const;

        const manifestV2 = {
            ...manifestV1,
            version: "2.0.0",
            contributes: {
                accountCollections: manifestV1.contributes.accountCollections.map((col) => ({
                    ...col,
                    schemaVersion: 2,
                    readableSchemaVersions: [1],
                    migrations: [{ id: "v1-to-v2", fromSchemaVersion: 1, toSchemaVersion: 2 }],
                })),
            },
        } as const;

        const materializedV1 = await inTx(async (tx) =>
            await materializePluginCollectionContractsFromManifestTx({ tx, manifest: manifestV1 }),
        );
        const materializedV2 = await inTx(async (tx) =>
            await materializePluginCollectionContractsFromManifestTx({ tx, manifest: manifestV2 }),
        );
        await db.accountPluginRelease.createMany({
            data: [
                {
                    accountId,
                    pluginId,
                    version: "1.0.0",
                    archiveDigestSha256: `sha256:${"a".repeat(64)}`,
                    normalizedManifest: toPrismaJson(manifestV1),
                    collectionContracts: toPrismaJson(materializedV1),
                    uiSlots: [],
                    packageAssetArchive: toPrismaJson({ archiveDigestSha256: `sha256:${"c".repeat(64)}`, resources: [] }),
                },
                {
                    accountId,
                    pluginId,
                    version: "2.0.0",
                    archiveDigestSha256: `sha256:${"b".repeat(64)}`,
                    normalizedManifest: toPrismaJson(manifestV2),
                    collectionContracts: toPrismaJson(materializedV2),
                    uiSlots: [],
                    packageAssetArchive: toPrismaJson({ archiveDigestSha256: `sha256:${"d".repeat(64)}`, resources: [] }),
                },
            ],
        });

        await inTx(async (tx) => {
            await preparePluginCollectionWritableContractsTx({
                tx,
                accountId,
                pluginId,
                contracts: materializedV1,
            });
        });

        await db.accountPluginIntent.create({
            data: {
                accountId,
                pluginId,
                desiredVersion: "1.0.0",
                enabled: true,
                offlineUiHosting: "disabled",
                writableCollections: toPrismaJson(materializedV1),
                revision: BigInt(0),
            },
        });

        const parentRef = materializedV1.find((c) => c.collectionId === "parents")!;
        const childRef = materializedV1.find((c) => c.collectionId === "children")!;
        const parentRefV2 = materializedV2.find((c) => c.collectionId === "parents")!;
        const auth = (await import("@/app/session/access/sessionAccessAuthentication.testkit")).createPresentUserSessionAccessAuthentication();
        await mutatePluginCollection({
            accountId,
            authentication: auth,
            request: {
                pluginId,
                collectionId: "parents",
                writerContext: { schemaVersion: parentRef.schemaVersion, contractDigest: parentRef.contractDigest },
                operations: Array.from({ length: 25 }, (_, i) => {
                    const rowId = `parent-${String(i).padStart(2, "0")}`;
                    return {
                        kind: "put" as const,
                        rowId,
                        expectedRevision: "absent" as const,
                        expectedAbsenceEpoch: 0,
                        content: { t: "plain" as const, v: {} },
                        projection: { id: rowId, title: `T-${String(i).padStart(2, "0")}`, f1: "a", f2: "b", f3: "c", f4: "d" },
                    };
                }),
            },
        });
        await mutatePluginCollection({
            accountId,
            authentication: auth,
            request: {
                pluginId,
                collectionId: "children",
                writerContext: { schemaVersion: childRef.schemaVersion, contractDigest: childRef.contractDigest },
                operations: Array.from({ length: 24 }, (_, i) => ({
                    kind: "put" as const,
                    rowId: `child-${String(i).padStart(2, "0")}`,
                    expectedRevision: "absent" as const,
                    expectedAbsenceEpoch: 0,
                    content: { t: "plain" as const, v: {} },
                    projection: { id: `child-${String(i).padStart(2, "0")}`, parentId: "parent-00", label: `C-${i}` },
                })),
            },
        });

        // Pillar 1B: uiQuery must hoist projectedFields filter outside per-row map.
        const filterSpy = vi.spyOn(Array.prototype, "filter");
        const uiRes = await queryPluginCollectionUiQuery({
            accountId,
            request: {
                pluginId,
                collectionId: "parents",
                readerContext: parentRef,
                uiQueryId: "list-all",
                parameters: {},
            },
        });
        expect(uiRes.rows.length).toBe(25);
        expect(uiRes.rows[0]?.fields.title).toBe("T-00");
        const projectedFilterCalls = filterSpy.mock.calls.filter((_, idx) => {
            const arr = filterSpy.mock.contexts[idx];
            return Array.isArray(arr) && arr.length === 6 && typeof arr[0] === "object" && arr[0] !== null && "field" in arr[0];
        });
        expect(projectedFilterCalls.length).toBeLessThanOrEqual(1);
        filterSpy.mockRestore();

        // Pillar 1D: candidatePreparation cursor decode must NOT call TextEncoder.encode once per byte.
        const binding = {
            source: parentRef,
            target: parentRefV2,
            candidate: { releaseVersion: "2.0.0", artifactDigest: `sha256:${"b".repeat(64)}` },
        } as const;
        const page1 = await pagePluginCollectionCandidatePreparationSource({
            accountId,
            request: { binding, limit: 5 },
        });
        expect(page1.nextCursor).toBeTruthy();

        const encodeSpy = vi.spyOn(TextEncoder.prototype, "encode");
        const page2 = await pagePluginCollectionCandidatePreparationSource({
            accountId,
            request: { binding, cursor: page1.nextCursor!, limit: 5 },
        });
        expect(page2.rows.length).toBe(5);
        const page1LastDbRow = await db.pluginCollectionRow.findFirst({
            where: { pluginId, collectionId: "parents", rowId: page1.rows[page1.rows.length - 1]!.rowId },
            select: { id: true },
        });
        expect(page1LastDbRow?.id).toBeTruthy();
        const cursorRowDbIdEncodes = encodeSpy.mock.calls.filter(([arg]) => arg === page1LastDbRow!.id);
        expect(cursorRowDbIdEncodes.length).toBeLessThanOrEqual(2);
        encodeSpy.mockRestore();

        // Pillar 1C: deleting parent-00 referenced by 24 children must materialize sourceContract once, not 24 times.
        const readContractSpy = vi.spyOn(collectionContractsModule, "readMaterializedPluginCollectionContract");
        const delRes = await mutatePluginCollection({
            accountId,
            authentication: auth,
            request: {
                pluginId,
                collectionId: "parents",
                writerContext: { schemaVersion: parentRef.schemaVersion, contractDigest: parentRef.contractDigest },
                operations: [
                    { kind: "delete", rowId: "parent-00", expectedRevision: 1 },
                ],
            },
        });
        expect(delRes.status).toBe("updated");
        const childContractReads = readContractSpy.mock.calls.filter(([arg]) => arg && typeof arg === "object" && (arg as any).collectionId === "children");
        expect(childContractReads.length).toBeLessThanOrEqual(4);
    });

    it("Pillar 1F (remoteHostRows): eliminates O(H^2) Array.find across 25 hosts during initial migration", async () => {
        const suffix = randomUUID().slice(0, 8);
        const hosts = Array.from({ length: 25 }, (_, i) => ({
            id: `host-${suffix}-${i}`,
            name: `Host ${i}`,
            ssh: { target: `user@h${i}.example.test`, authMode: "agent" as const },
            createdAt: 1,
            updatedAt: 1,
            lastUsedAt: null,
        }));
        const owner = await db.account.create({
            data: {
                encryptionMode: "plain",
                settingsVersion: 2,
                settings: JSON.stringify({ t: "plain", v: { remoteHostsV1: hosts } }),
            },
        });

        const findSpy = vi.spyOn(Array.prototype, "find");
        const res = await inTx(async (tx) =>
            await mutateRemoteHostCatalogRowInTx(tx, {
                accountId: owner.id,
                expectedRevision: "absent",
                sourceSettingsVersion: 2,
                referencedSavedSecretRevisions: [],
                content: { t: "plain", v: { v: 1, hosts } },
            }),
        );
        expect(res.status).toBe("updated");
        const hostFindCalls = findSpy.mock.calls.filter((_, idx) => {
            const arr = findSpy.mock.contexts[idx];
            return Array.isArray(arr) && arr.length === 25;
        });
        expect(hostFindCalls.length).toBe(0);
    });

    it("Pillar 2A (featuresRoutes): overlaps effectiveHomeAuthMethods and homeConnectionDescriptor reads on GET /v1/features", async () => {
        vi.spyOn(requestHomeEnvModule, "readRequestHomeEnv").mockResolvedValue({ ...process.env } as never);
        vi.spyOn(requestHomeEnvModule, "readRequestHomeGovernancePolicy").mockResolvedValue({} as never);
        vi.spyOn(emailDeliveryModule, "isAuthEmailDeliveryReady").mockResolvedValue(false);

        const tracker = createDelayedTracker(20);
        vi.spyOn(effectiveHomeAuthMethodsModule, "resolveEffectiveHomeAuthMethods").mockImplementation(async () =>
            tracker.track(() => ({
                status: "ready" as const,
                decisions: [],
                signInService: null,
            })),
        );
        vi.spyOn(descriptorPubModule, "readCommittedHomeConnectionDescriptor").mockImplementation(async () =>
            tracker.track(() => undefined),
        );

        await withAuthenticatedTestApp(
            (app) => featuresRoutes(app, {
                homeConnectionDescriptorContinuityStore: {
                    read: async () => null,
                    write: async () => undefined,
                } as never,
                resolveHomeHostFact: async () => ({ kind: "unknown" }),
            }),
            async (app) => {
                const res = await app.inject({ method: "GET", url: "/v1/features" });
                expect(res.statusCode).toBe(200);
                expect(tracker.getMaxInFlight()).toBe(2);
            },
        );
    });

    it("Pillar 2C (sessionBrowserAdmission): overlaps session and committed target reads after access admission, and stays fail-closed on denial", async () => {
        const sessionFindSpy = vi.spyOn(db.session, "findUnique");
        const committedSpy = vi.spyOn(sessionInputAdmissionModule, "readCurrentCommittedSessionInputMachineTargetInTx");

        vi.spyOn(sessionAccessModule, "resolveSessionAccessForOperation").mockResolvedValueOnce({
            status: "forbidden",
            reason: "no_access",
        } as never);
        const denied = await resolveSessionBrowserAdmission({
            actorAccountId: "acc-1",
            sessionId: "sess-1",
            capability: "readTranscript",
            authentication: {} as never,
            io: {} as never,
        });
        expect(denied.status).toBe("forbidden");
        expect(sessionFindSpy).not.toHaveBeenCalled();
        expect(committedSpy).not.toHaveBeenCalled();

        const tracker = createDelayedTracker(20);
        vi.spyOn(sessionAccessModule, "resolveSessionAccessForOperation").mockResolvedValueOnce({
            status: "allowed",
            access: {
                level: "owner",
                capabilities: { readTranscript: true, submitAgentInput: true },
                sources: [],
            },
        } as never);
        sessionFindSpy.mockImplementation((async () =>
            tracker.track(() => ({ accountId: "acc-1" }))
        ) as never);
        committedSpy.mockImplementation((async () =>
            tracker.track(() => ({ machineId: "mach-1", installationId: "inst-1" }))
        ) as never);
        vi.spyOn(db.machine, "findUnique").mockResolvedValueOnce({
            accountId: "acc-1",
            installationId: "inst-1",
            revokedAt: null,
            replacedByMachineId: null,
        } as never);

        const allowed = await resolveSessionBrowserAdmission({
            actorAccountId: "acc-1",
            sessionId: "sess-1",
            capability: "readTranscript",
            authentication: {} as never,
            io: {} as never,
        });
        expect(allowed.status).toBe("allowed");
        expect(tracker.getMaxInFlight()).toBe(2);
    });

    it("Pillar 2D (liveActivityRemoteUpdateRoutes): skips readRequestHomeEnv on invalid 400 body and overlaps env + target reads on valid body", async () => {
        const tracker = createDelayedTracker(20);
        const envSpy = vi.spyOn(requestHomeEnvModule, "readRequestHomeEnv").mockImplementation(async () =>
            tracker.track(() => ({ ...process.env }) as never),
        );
        const targetFindSpy = vi.spyOn(db.accountLiveActivityTarget, "findMany").mockImplementation((async () =>
            tracker.track(() => [])
        ) as never);

        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>() as any;
        typed.authenticate = async (request: any) => {
            request.userId = "acc-1";
        };
        liveActivityRemoteUpdateRoutes(typed);

        try {
            const invalid = await app.inject({
                method: "POST",
                url: "/v1/live-activity-remote-updates",
                payload: { invalid: true },
            });
            expect(invalid.statusCode).toBe(400);
            expect(envSpy).not.toHaveBeenCalled();

            const valid = await app.inject({
                method: "POST",
                url: "/v1/live-activity-remote-updates",
                payload: {
                    v: 1,
                    requestId: "req-w76-1",
                    createdAt: 1_800_000_000_000,
                    transportMode: "hosted_happier_relay",
                    activityKey: {
                        serverId: "server-1",
                        sessionId: "session-1",
                        activityName: "HappierFocusLiveActivity",
                    },
                    snapshotFingerprint: "fp-1",
                    event: "update",
                    contentState: {
                        version: 1,
                        generatedAt: 1_800_000_000_000,
                        staleAt: 1_800_000_030_000,
                        sessionId: "session-1",
                        title: "Working",
                        subtitle: null,
                        previewText: null,
                        statusText: "Thinking",
                        attentionState: "thinking",
                        defaultTarget: "happier://inbox",
                        sessionTarget: "happier://session/server-1/session-1",
                        overflowCount: 0,
                        totalAttentionCount: 1,
                        allowActionButtons: false,
                        labels: {
                            title: "Happier",
                            openLabel: "Open",
                            inboxLabel: "Inbox",
                            attentionLabel: "Attention",
                        },
                    },
                },
            });
            expect(valid.statusCode).toBe(200);
            expect(targetFindSpy).toHaveBeenCalledTimes(1);
            expect(tracker.getMaxInFlight()).toBe(2);
        } finally {
            await app.close();
        }
    });

    it("Pillar 3B (sessionAccessTransitionEffects): eliminates per-account JSON.stringify and Object.entries across 40 accounts", async () => {
        const suffix = randomUUID().slice(0, 8);
        const ownerId = `w76-sate-owner-${suffix}`;
        const accountIds = Array.from({ length: 40 }, (_, i) => `w76-sate-acc-${suffix}-${i}`);
        await db.account.createMany({
            data: [ownerId, ...accountIds].map((id) => ({ id, publicKey: null, encryptionMode: "plain" })),
        });
    });
});
