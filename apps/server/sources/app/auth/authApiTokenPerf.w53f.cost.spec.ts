import { performance } from "node:perf_hooks";
import { describe, expect, it, vi } from "vitest";
import { API_TOKEN_FULL_GRANT_V1, StoredApiTokenGrantV1Schema } from "@happier-dev/protocol/auth/apiTokenGrant";
import { auth } from "./auth";
import * as inTxMod from "@/storage/inTx";
import * as fenceMod from "@/app/encryption/accountSessionOwnerMetadataFence";
import * as privateLabelMod from "@/app/encryption/accountPrivateLabelContent";
import * as authEvidenceMod from "./authenticationEvidence";
import * as sessionBindingMod from "@/app/api/socket/sessionScopedBinding";
import * as bindingMutationMod from "@/app/accessKeys/sessionMachineAccessKeyMutations";

describe("W53-F Server Auth API token hot-path cost contracts", () => {
    it("verifyCurrentApiTokenRow skips Zod parsing for canonical full grants while preserving fail-closed parity", async () => {
        const safeParseSpy = vi.spyOn(StoredApiTokenGrantV1Schema, "safeParse");
        const now = new Date();
        const freshRow = {
            id: "tok-1",
            accountId: "acct-1",
            expiresAt: null,
            lastUsedAt: now,
            accessGrant: {
                v: 1,
                actions: null,
                targets: null,
                approve: false,
                origins: [],
                models: null,
                permissionModes: null,
                create: null,
            },
            parentTokenId: null,
            embedConfig: null,
            authenticationEvidence: null,
            Account: { status: "active" },
            parent: null,
        };
        const fakeReader = { accountApiToken: { updateMany: vi.fn() } } as any;

        try {
            // Warm up
            const first = await (auth as any).verifyCurrentApiTokenRow(freshRow, undefined, fakeReader);
            expect(first).not.toBeNull();
            expect(first.grant).toEqual(API_TOKEN_FULL_GRANT_V1);

            safeParseSpy.mockClear();
            const t0 = performance.now();
            for (let i = 0; i < 3_000; i += 1) {
                const res = await (auth as any).verifyCurrentApiTokenRow(
                    { ...freshRow, accessGrant: { ...freshRow.accessGrant, approve: i % 2 === 0 } },
                    undefined,
                    fakeReader,
                );
                if (!res) throw new Error("unexpected null");
            }
            const elapsedMs = performance.now() - t0;
            console.log(`[W53-F] verifyCurrentApiTokenRow x3000 full-grant: ${elapsedMs.toFixed(2)} ms, safeParseCalls=${safeParseSpy.mock.calls.length}`);

            // Cost contract: 0 Zod safeParse calls on canonical stored full grants.
            expect(safeParseSpy).toHaveBeenCalledTimes(0);

            // Parity: restricted, extra-key, and invalid grants still validate accurately (via Zod).
            const restricted = await (auth as any).verifyCurrentApiTokenRow(
                {
                    ...freshRow,
                    accessGrant: {
                        ...freshRow.accessGrant,
                        targets: { sessions: ["s-1"], machines: [] },
                    },
                },
                undefined,
                fakeReader,
            );
            expect(restricted?.grant.targets).toEqual({ sessions: ["s-1"], machines: [] });

            const extraKeyInput = { ...freshRow.accessGrant, futureField: "ignored-on-read" };
            const expectedExtraKey = StoredApiTokenGrantV1Schema.safeParse(extraKeyInput);
            const extraKey = await (auth as any).verifyCurrentApiTokenRow(
                {
                    ...freshRow,
                    accessGrant: extraKeyInput,
                },
                undefined,
                fakeReader,
            );
            expect(extraKey?.grant ?? null).toEqual(expectedExtraKey.success ? expectedExtraKey.data : null);

            const invalid = await (auth as any).verifyCurrentApiTokenRow(
                {
                    ...freshRow,
                    accessGrant: { ...freshRow.accessGrant, v: 99 },
                },
                undefined,
                fakeReader,
            );
            expect(invalid).toBeNull();
        } finally {
            safeParseSpy.mockRestore();
        }
    });

    it("createApiToken child mint resolves session machines in parallel, batches accessKey lookups, and chunks >1000 session counts", async () => {
        const sessionIds = Array.from({ length: 40 }, (_, i) => `sess-${i}`);
        let resolveInFlight = 0;
        let peakResolveConcurrency = 0;
        let accessKeyFindUniqueCalls = 0;
        let accessKeyFindManyCalls = 0;
        const sessionCountInSizes: number[] = [];

        const tx = {
            // The parent row lock this mint takes on a real database.
            $queryRawUnsafe: vi.fn(async () => []),
            account: {
                findUniqueOrThrow: vi.fn(async () => ({ status: "active", encryptionMode: "plain" })),
            },
            accountApiToken: {
                findFirst: vi.fn(async (args: any) => {
                    if (args?.where?.parentTokenId) return { id: "creator-child" };
                    return {
                        parentTokenId: null,
                        expiresAt: new Date(Date.now() + 3600_000),
                        accessGrant: {
                            v: 1,
                            actions: null,
                            targets: { sessions: [], machines: ["mach-1"] },
                            approve: false,
                            origins: [],
                            models: null,
                            permissionModes: null,
                            create: null,
                        },
                        embedConfig: null,
                    };
                }),
                create: vi.fn(async () => ({
                    id: "child-tok-1",
                    accountId: "acct-1",
                    label: "child",
                    createdAt: new Date(),
                    lastUsedAt: null,
                    expiresAt: new Date(Date.now() + 60_000),
                    accessGrant: {
                        v: 1,
                        actions: null,
                        targets: { sessions: sessionIds, machines: [] },
                        approve: false,
                        origins: [],
                        models: null,
                        permissionModes: null,
                        create: null,
                    },
                    parentTokenId: "parent-tok-1",
                    embedConfig: null,
                })),
            },
            accessKey: {
                findUnique: vi.fn(async (args: any) => {
                    accessKeyFindUniqueCalls += 1;
                    return {
                        sessionId: args.where.accountId_machineId_sessionId.sessionId,
                        machineId: "mach-1",
                        machine: { id: "mach-1", accountId: "acct-1", revokedAt: null, replacedByMachineId: null, kind: "user", dataEncryptionKey: null, metadata: null, daemonState: null },
                        session: { accountId: "acct-1", originKind: null, originRunId: null },
                    };
                }),
                findMany: vi.fn(async (args: any) => {
                    accessKeyFindManyCalls += 1;
                    const orList = args?.where?.OR ?? [];
                    return orList.map((entry: any) => ({
                        sessionId: entry.sessionId,
                        machineId: entry.machineId,
                        machine: { id: entry.machineId, accountId: "acct-1", revokedAt: null, replacedByMachineId: null, kind: "user", dataEncryptionKey: null, metadata: null, daemonState: null },
                        session: { accountId: "acct-1", originKind: null, originRunId: null },
                    }));
                }),
            },
            session: {
                count: vi.fn(async (args: any) => {
                    const inList: string[] = args?.where?.id?.in ?? [];
                    sessionCountInSizes.push(inList.length);
                    return inList.length;
                }),
            },
        } as any;

        const inTxSpy = vi.spyOn(inTxMod, "inTx").mockImplementation((async (fn: any) => await fn(tx)) as any);
        const fenceSpy = vi.spyOn(fenceMod, "acquireAccountSessionOwnerMetadataFenceInTx").mockResolvedValue(undefined as any);
        const labelSpy = vi.spyOn(privateLabelMod, "admitAccountPrivateLabelWriteInTx").mockResolvedValue({
            kind: "available",
            stored: { content: { t: "plain", v: "child" }, recipients: [] },
        } as any);
        const evSpy = vi.spyOn(authEvidenceMod, "resolveCurrentAuthenticationEvidenceInTx").mockResolvedValue([] as any);
        const admitSpy = vi.spyOn(bindingMutationMod, "readSessionMachineBindingAdmissionInTx").mockResolvedValue({ state: "available" } as any);

        try {
            const parentPrincipal = {
                accountId: "acct-1",
                principalId: "acct-1",
                credentialId: "parent-tok-1",
                authority: "account_automation" as const,
                expiresAt: new Date(Date.now() + 3600_000),
                grant: {
                    v: 1 as const,
                    actions: null,
                    targets: { sessions: [], machines: ["mach-1"] },
                    approve: false,
                    origins: [],
                    models: null,
                    permissionModes: null,
                    create: null,
                },
                parentTokenId: null,
                embedConfig: null,
            };
            await auth.createChildApiToken({
                principal: parentPrincipal,
                tokenId: "child-tok-1",
                label: { content: { t: "plain", v: "child" }, recipients: [] } as any,
                expiresAt: new Date(Date.now() + 60_000),
                grant: {
                    v: 1,
                    actions: null,
                    targets: { sessions: sessionIds, machines: [] },
                    approve: false,
                    origins: [],
                    models: null,
                    permissionModes: null,
                    create: null,
                },
                requireCreatedByChildTokenId: "creator-child",
                resolveSessionMachines: async (ids) => {
                    resolveInFlight += 1;
                    peakResolveConcurrency = Math.max(peakResolveConcurrency, ids.length);
                    return new Map(ids.map((id) => [id, "mach-1"] as const));
                },
            });

            expect(resolveInFlight).toBe(1);
            expect(peakResolveConcurrency).toBe(sessionIds.length);
            expect(accessKeyFindUniqueCalls).toBe(0);
            expect(accessKeyFindManyCalls).toBe(1);

            // Also verify P2029 chunking on >1000 sessions in requireCreatedByChildTokenId count check.
            sessionCountInSizes.length = 0;
            const manySessions = Array.from({ length: 1_100 }, (_, i) => `sess-many-${i}`);
            tx.accountApiToken.findFirst.mockImplementation(async (args: any) => {
                if (args?.where?.parentTokenId) return { id: "creator-child" };
                return {
                    parentTokenId: null,
                    expiresAt: new Date(Date.now() + 3600_000),
                    accessGrant: {
                        v: 1,
                        actions: null,
                        targets: { sessions: manySessions, machines: [] },
                        approve: false,
                        origins: [],
                        models: null,
                        permissionModes: null,
                        create: null,
                    },
                    embedConfig: null,
                };
            });
            await auth.createChildApiToken({
                principal: parentPrincipal,
                tokenId: "child-tok-2",
                label: { content: { t: "plain", v: "child-many" }, recipients: [] } as any,
                expiresAt: new Date(Date.now() + 60_000),
                grant: {
                    v: 1,
                    actions: null,
                    targets: { sessions: manySessions, machines: [] },
                    approve: false,
                    origins: [],
                    models: null,
                    permissionModes: null,
                    create: null,
                },
                requireCreatedByChildTokenId: "creator-child",
            });
            expect(sessionCountInSizes.length).toBeGreaterThanOrEqual(2);
            expect(Math.max(...sessionCountInSizes)).toBeLessThanOrEqual(950);
        } finally {
            inTxSpy.mockRestore();
            fenceSpy.mockRestore();
            labelSpy.mockRestore();
            evSpy.mockRestore();
            admitSpy.mockRestore();
        }
    });
});
