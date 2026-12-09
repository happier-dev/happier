import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
    buildProviderAccountUsageRecordId,
    ConnectedServiceUsageSourceV1Schema,
    type ConnectedServiceUsageSourceV1,
    type ProviderAccountUsageSnapshotV1,
} from "@happier-dev/protocol";
import * as storedReadSchemaMod from "@happier-dev/protocol/json/storedReadSchema";
import { createProviderAccountUsageStore } from "./store";
import { materializeQualifiedConnectedAccountLaunchUses } from "../materialize/materializeQualifiedConnectedAccountLaunchUses";
import { listExternalSessionOperationRecords, writeExternalSessionOperationRecord } from "@/session/actions/externalSessions/operationRecordStore";
import { ExternalSessionOperationRecordV1Schema, resolveExternalSessionOperationTimelineV1, type ExternalSessionOperationSemanticRequestV1 } from "@happier-dev/protocol";

vi.mock("@/persistence", () => {
    const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify({ sub: "acct-w53f" })).toString("base64url");
    return {
        readStoredCredentials: async () => ({ token: `${header}.${payload}.sig`, encryption: null }),
    };
});

function makeSnapshot(id: string): ProviderAccountUsageSnapshotV1 {
    const recordKey = {
        providerId: "codex",
        accountSubjectId: id,
        subjectKind: "account" as const,
        quotaScope: "account" as const,
    };
    return {
        v: 1,
        recordId: buildProviderAccountUsageRecordId(recordKey),
        recordKey,
        providerId: "codex",
        accountSubject: { kind: "providerSubject", id },
        observedAtMs: 1_000,
        fetchedAtMs: 1_000,
        staleAfterMs: 60_000,
        source: "connectedServiceProbe",
        confidence: "confirmed",
        state: "loaded_data",
        planLabel: null,
        accountLabel: null,
        meters: [],
    };
}

describe("W53-F CLI Connected Services & OperationRecordStore cost contracts", () => {
    it("accountUsage/store avoids per-call Zod parse and JSON.stringify on canonical resolveBySource while staying fail-closed", () => {
        const store = createProviderAccountUsageStore();
        const sources: ConnectedServiceUsageSourceV1[] = Array.from({ length: 20 }, (_, i) => (
            i % 2 === 0
                ? {
                    serviceId: "happier.agent.codex/openai-codex",
                    profileId: `profile-${i}`,
                    bindingKind: "profile",
                }
                : {
                    serviceId: "happier.agent.claude/anthropic",
                    profileId: `profile-${i}`,
                    bindingKind: "group_member",
                    groupId: `group-${i}`,
                    groupGeneration: i,
                }
        ));
        for (let i = 0; i < sources.length; i += 1) {
            store.recordSnapshot(makeSnapshot(`acct-${i}`), { sources: [sources[i]!] });
        }

        // Warm canonical serviceId cache once
        for (const s of sources) {
            expect(store.resolveBySource(s)).not.toBeNull();
        }

        const zodParseSpy = vi.spyOn(ConnectedServiceUsageSourceV1Schema, "parse");
        const stringifySpy = vi.spyOn(JSON, "stringify");
        const t0 = performance.now();
        for (let i = 0; i < 10_000; i += 1) {
            const s = sources[i % sources.length]!;
            const resolved = store.resolveBySource(s);
            if (!resolved) throw new Error("expected snapshot");
        }
        const elapsedMs = performance.now() - t0;
        const zodCalls = zodParseSpy.mock.calls.length;
        const stringifyCalls = stringifySpy.mock.calls.length;
        zodParseSpy.mockRestore();
        stringifySpy.mockRestore();

        console.log(`[W53-F] accountUsage store.resolveBySource x10000: ${elapsedMs.toFixed(2)} ms, zodParse=${zodCalls}, jsonStringify=${stringifyCalls}`);
        expect(zodCalls).toBe(0);
        expect(stringifyCalls).toBe(0);

        // Fail-closed parity checks: invalid / extra-key / untrimmed inputs still reject via Zod
        expect(() => store.resolveBySource({
            serviceId: "happier.agent.codex/openai-codex",
            profileId: "bad profile id!",
            bindingKind: "profile",
        } as any)).toThrow();
        expect(() => store.resolveBySource({
            serviceId: "happier.agent.codex/openai-codex",
            profileId: "profile-0",
            bindingKind: "profile",
            unexpected: true,
        } as any)).toThrow();
        expect(() => store.resolveBySource({
            serviceId: "happier.agent.codex/openai-codex",
            profileId: "profile-0",
            bindingKind: "group_member",
            groupId: "   ",
        } as any)).toThrow();
    });

    it("materializeQualifiedConnectedAccountLaunchUses deduplicates getBinding per purpose and materializes uses concurrently", async () => {
        const purposes = Array.from({ length: 4 }, (_, i) => ({
            consumer: { pluginId: "acme.agent", localId: "runner" },
            purpose: `purpose-${i}`,
        }));
        const service = { pluginId: "acme.auth", localId: "acct" };
        const bindings = purposes.map((purpose, i) => ({
            purpose,
            serviceRefs: [service],
            target: { kind: "account" as const, account: { service, accountId: `acct-${i}` } },
        }));
        const environmentUses = Array.from({ length: 12 }, (_, i) => ({
            purpose: purposes[i % purposes.length]!,
            serviceRefs: [service],
            environmentKey: `TOKEN_ENV_${i}`,
        }));
        const fileEnvironmentUses = Array.from({ length: 8 }, (_, i) => ({
            purpose: purposes[i % purposes.length]!,
            serviceRefs: [service],
            fileId: `file-${i}`,
            environmentKey: `FILE_ENV_${i}`,
        }));

        let getBindingCalls = 0;
        let inFlight = 0;
        let peakInFlight = 0;
        const connectedAccountsOwner = {
            getBinding: vi.fn(async (req: any) => {
                getBindingCalls += 1;
                await new Promise((r) => setTimeout(r, 10));
                const idx = Number(String(req.purpose.purpose).split("-")[1]);
                return { account: { service, accountId: `acct-${idx}` } };
            }),
            materialize: vi.fn(async (req: any) => {
                inFlight += 1;
                peakInFlight = Math.max(peakInFlight, inFlight);
                await new Promise((r) => setTimeout(r, 15));
                inFlight -= 1;
                if (req.request.kind === "environment") {
                    const key = req.request.keys[0]!;
                    return { kind: "environment" as const, env: { [key]: `val-${key}` } };
                }
                const fid = req.request.fileIds[0]!;
                return { kind: "files" as const, files: { [fid]: new Uint8Array([1, 2, 3]) } };
            }),
        } as any;

        const credentialFileOwner = {
            materialize: vi.fn(async (req: any) => ({
                pathsByFileId: Object.fromEntries(Object.keys(req.files).map((id) => [id, `/tmp/cred/${id}`])),
            })),
        } as any;

        const t0 = performance.now();
        const result = await materializeQualifiedConnectedAccountLaunchUses({
            snapshot: { bindings, environmentUses, fileEnvironmentUses } as any,
            connectedAccountsOwner,
            credentialFileOwner,
            credentialFileScope: { kind: "spawn", id: "s-1" } as any,
            retainCredentialFileCleanup: () => {},
            signal: new AbortController().signal,
        });
        const elapsedMs = performance.now() - t0;
        console.log(`[W53-F] materializeLaunchUses (12 env + 8 file): ${elapsedMs.toFixed(2)} ms, getBinding=${getBindingCalls}, peakConcurrency=${peakInFlight}`);

        expect(Object.keys(result.env)).toHaveLength(20);
        expect(result.env.TOKEN_ENV_0).toBe("val-TOKEN_ENV_0");
        expect(result.env.FILE_ENV_7).toBe("/tmp/cred/7");
        expect(getBindingCalls).toBe(4);
        expect(peakInFlight).toBeGreaterThanOrEqual(4);
    });

    it("operationRecordStore hoists stored read schemas and avoids failing terminal-receipt Zod parses on full_record inventory reads", async () => {
        const dir = await mkdtemp(join(tmpdir(), "w53f-opstore-"));
        try {
            const accountScope = { activeServerDir: dir, serverId: "srv-1", accountId: "acct-1" } as any;
            const baseRequest: ExternalSessionOperationSemanticRequestV1 = {
                v: 1,
                idempotencyKey: "idem-000",
                sessionId: "sess-1",
                source: {
                    machineId: "machine-1",
                    remoteSessionId: "remote-1",
                    qualifiedIdentity: {
                        v: 1,
                        agent: { pluginId: "com.example.agent", localId: "example" },
                        source: { kind: "jsonl", contractVersion: 1 },
                    },
                    linkGeneration: "link-1",
                    sourceGeneration: "source-1",
                    sourceCustody: { kind: "development", registeredRootId: "contribution-1" },
                },
                plan: "takeover",
                targetStorageMode: "persisted",
                targetDirectory: "/local/selected/workspace",
                targetRuntimeMode: "terminal",
            };
            const sample = ExternalSessionOperationRecordV1Schema.parse({
                v: 1,
                operationId: "op-000",
                revision: 1,
                request: baseRequest,
                status: "running",
                phase: "staging",
                timeline: resolveExternalSessionOperationTimelineV1(baseRequest),
                createdAtMs: 1_700_000_000_000,
                updatedAtMs: 1_700_000_000_000,
                priorStableStorage: { state: "machine_only" },
                currentStorageState: "machine_only",
                checkpoint: {
                    sourcePagesRead: 0,
                    stagedItemCount: 0,
                    importedItemCount: 0,
                    requiredItemFailures: { total: 0, record: 0, media: 0, conversion: 0, diagnosticsTruncated: false, diagnostics: [] },
                },
                bindings: { operationClaimId: "private-claim-1" },
                progressProjection: { acknowledgedRevision: null },
                canonicalOwnerEvidence: { linkedSessionRevision: 1 },
                fence: { kind: "none" },
            });
            // Write 1 record via canonical writer to discover the exact scoped records directory
            await writeExternalSessionOperationRecord(dir, sample);
            // Write 199 more full records directly into the same partition for benchmark scale
            const firstDir = join(dir, "external-session-operations");
            const { readdir } = await import("node:fs/promises");
            const walkJsonDir = async (base: string): Promise<string> => {
                const entries = await readdir(base, { withFileTypes: true });
                for (const e of entries) {
                    const full = join(base, e.name);
                    if (e.isFile() && e.name.endsWith(".json")) return base;
                    if (e.isDirectory()) {
                        const found = await walkJsonDir(full);
                        if (found) return found;
                    }
                }
                return "";
            };
            const partitionDir = await walkJsonDir(firstDir);
            expect(partitionDir).toBeTruthy();
            await Promise.all(
                Array.from({ length: 199 }, (_, i) => {
                    const idx = String(i + 1).padStart(3, "0");
                    const opId = `op-${idx}`;
                    const rec = {
                        ...sample,
                        operationId: opId,
                        request: { ...sample.request, idempotencyKey: `idem-${idx}` },
                    };
                    const fileHash = createHash("sha256").update(opId, "utf8").digest("hex");
                    return writeFile(join(partitionDir, `${fileHash}.json`), JSON.stringify(rec), "utf8");
                }),
            );

            const createSchemaSpy = vi.spyOn(storedReadSchemaMod, "createStoredReadSchema");
            const t0 = performance.now();
            const records = await listExternalSessionOperationRecords(dir);
            const elapsedMs = performance.now() - t0;
            const schemaCalls = createSchemaSpy.mock.calls.length;
            createSchemaSpy.mockRestore();

            console.log(`[W53-F] listExternalSessionOperationRecords (200 full_records): ${elapsedMs.toFixed(2)} ms, createStoredReadSchemaCalls=${schemaCalls}`);
            expect(records).toHaveLength(200);
            expect(schemaCalls).toBe(0);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});
