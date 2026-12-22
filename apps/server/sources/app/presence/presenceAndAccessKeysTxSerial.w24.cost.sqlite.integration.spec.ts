import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from "@happier-dev/protocol";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import { createSessionPublisherPresence } from "./sessionPublisherPresence";
import {
    createSessionMachineAccessKeyInTx,
    readSessionMachineBindingAdmissionInTx,
} from "@/app/accessKeys/sessionMachineAccessKeyMutations";

type TelemetrySummary = NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>;

function countTableVerb(summary: TelemetrySummary, verb: string, table: string): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

type MeasuredRun<T> = Readonly<{
    result: T;
    summary: TelemetrySummary;
    maxConcurrentTxOps: number;
    overlaps: readonly string[];
    requests: readonly Readonly<{ model?: string; action: string; transactionId?: string }>[];
}>;

async function measureTxAndSqlTelemetry<T>(label: string, fn: () => Promise<T>): Promise<MeasuredRun<T>> {
    const inFlightByTx = new Map<string, string[]>();
    let maxConcurrentTxOps = 0;
    const overlaps: string[] = [];
    const requests: Array<Readonly<{ model?: string; action: string; transactionId?: string }>> = [];

    const stop = observeSqliteRequests({
        before: (req) => {
            requests.push({ model: req.model, action: req.action, transactionId: req.transactionId });
            if (!req.transactionId) return;
            const opName = `${req.model ?? "raw"}.${req.action}`;
            const active = inFlightByTx.get(req.transactionId) ?? [];
            active.push(opName);
            inFlightByTx.set(req.transactionId, active);
            if (active.length > maxConcurrentTxOps) {
                maxConcurrentTxOps = active.length;
            }
            if (active.length > 1) {
                overlaps.push(`${label} tx=${req.transactionId} concurrent=${active.length} [${active.join(", ")}]`);
            }
        },
        after: (req) => {
            if (!req.transactionId) return;
            const active = inFlightByTx.get(req.transactionId);
            if (!active || active.length === 0) return;
            const opName = `${req.model ?? "raw"}.${req.action}`;
            const idx = active.lastIndexOf(opName);
            if (idx >= 0) active.splice(idx, 1);
            else active.pop();
        },
    });

    try {
        const captured = await captureSqlTelemetry(fn);
        if (!captured.summary) {
            throw new Error(`Expected SQL telemetry summary for ${label}`);
        }
        return {
            result: captured.result,
            summary: captured.summary,
            maxConcurrentTxOps,
            overlaps,
            requests,
        };
    } finally {
        stop();
    }
}

describe("Wave-24 presence pending groupBy & access key tx serialization (SQLite)", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w24-2-pres-akey-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            },
        });
    }, 180_000);

    afterEach(async () => {
        await harness?.resetDbTables([
            () => db.sessionPendingMessage.deleteMany(),
            () => db.accessKey.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it("aggregates queued and blocked SessionPendingMessage counts in 1 groupBy query with maxConcurrentTxOps === 1", async () => {
        const owner = await db.account.create({
            data: { publicKey: `pk-pres-owner-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const machineId = `machine-pres-${randomUUID()}`;
        await db.machine.create({
            data: { id: machineId, accountId: owner.id, metadata: "{}" },
        });
        const fence = new Date("2026-07-15T10:00:00.000Z");
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `w24-pres-sess-${randomUUID()}`,
                encryptionMode: "plain",
                metadata: "{}",
                active: false,
                lastActiveAt: fence,
                runtimeActivityState: "unknown",
                runtimeActivityActiveCount: 0,
                runtimeActivityRevision: 0n,
            },
            select: { id: true },
        });
        await db.accessKey.create({
            data: { accountId: owner.id, machineId, sessionId: session.id, data: "encrypted" },
        });
        await db.sessionPendingMessage.createMany({
            data: [
                {
                    sessionId: session.id,
                    authorAccountId: owner.id,
                    localId: `delivering-${randomUUID()}`,
                    content: { t: "plain", v: { role: "user", content: { type: "text", text: "a" } } },
                    requestedAction: { v: 1, kind: "enqueue" },
                    providerAction: "send",
                    status: "queued",
                    deliveryState: "delivering",
                    position: 1,
                },
                {
                    sessionId: session.id,
                    authorAccountId: owner.id,
                    localId: `retired-${randomUUID()}`,
                    content: { t: "plain", v: { role: "user", content: { type: "text", text: "b" } } },
                    requestedAction: { v: 1, kind: "enqueue" },
                    status: "queued",
                    deliveryState: "blocked",
                    deliveryBlockedReason: "host_retired_before_dispatch",
                    position: 2,
                },
                {
                    sessionId: session.id,
                    authorAccountId: owner.id,
                    localId: `blocked-${randomUUID()}`,
                    content: { t: "plain", v: { role: "user", content: { type: "text", text: "c" } } },
                    requestedAction: { v: 1, kind: "enqueue" },
                    status: "queued",
                    deliveryState: "blocked",
                    deliveryBlockedReason: "delivery_outcome_uncertain",
                    position: 3,
                },
                {
                    sessionId: session.id,
                    authorAccountId: owner.id,
                    localId: `queued-plain-${randomUUID()}`,
                    content: { t: "plain", v: { role: "user", content: { type: "text", text: "d" } } },
                    requestedAction: { v: 1, kind: "enqueue" },
                    status: "queued",
                    deliveryState: null,
                    position: 4,
                },
                {
                    sessionId: session.id,
                    authorAccountId: owner.id,
                    localId: `run-scoped-${randomUUID()}`,
                    targetExecutionRunId: "run-1",
                    content: { t: "plain", v: { role: "user", content: { type: "text", text: "e" } } },
                    requestedAction: { v: 1, kind: "enqueue" },
                    status: "queued",
                    deliveryState: "blocked",
                    deliveryBlockedReason: "delivery_outcome_uncertain",
                    position: 5,
                },
            ],
        });

        const presence = createSessionPublisherPresence({ now: () => new Date(fence.getTime() + 1_000) });
        const measured = await measureTxAndSqlTelemetry("registerPublisher:pendingCounts", () =>
            presence.registerPublisher({
                socket: {},
                binding: { accountId: owner.id, machineId, sessionId: session.id },
                completeActivitySnapshot: { state: "active", activeCount: 1 },
            }),
        );

        expect(measured.result.status).toBe("registered");
        if (measured.result.status !== "registered") throw new Error("expected registered publisher");
        // Delivering row becomes blocked (2 blocked total); retired-before-dispatch becomes null; run-scoped row excluded.
        expect(measured.result.pendingState).toEqual({
            pendingCount: 4,
            pendingBlockedCount: 2,
            pendingVersion: 1,
        });
        expect(measured.maxConcurrentTxOps, JSON.stringify(measured.overlaps)).toBe(1);

        const pendingAggregateOps = measured.requests.filter(
            (req) => req.model === "SessionPendingMessage"
                && (req.action === "aggregate" || req.action === "groupBy" || req.action === "count"),
        );
        expect(pendingAggregateOps).toHaveLength(1);
        expect(countTableVerb(measured.summary, "SELECT", "SessionPendingMessage")).toBe(1);
    });

    it("serializes session/machine lookups and skips Machine lookup when session is missing in sessionMachineAccessKeyMutations", async () => {
        const owner = await db.account.create({
            data: { publicKey: `pk-ak-owner-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: `w24-ak-sess-${randomUUID()}`, encryptionMode: "plain", metadata: "{}" },
            select: { id: true },
        });
        const installationId = `inst-${randomUUID()}`;
        const machine = await db.machine.create({
            data: {
                id: `mach-ak-${randomUUID()}`,
                accountId: owner.id,
                installationId,
                metadata: encodePlainMachineStoredContent({
                    host: "host",
                    platform: "linux",
                    happyCliVersion: "test",
                    homeDir: "/home/test",
                    happyHomeDir: "/home/test/.happier",
                }),
                dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64")),
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
                operationProtocolCapabilitiesRevision: 1,
            },
            select: { id: true, installationId: true },
        });

        // 1. Valid readSessionMachineBindingAdmissionInTx: serialized (maxConcurrentTxOps === 1)
        const validRead = await measureTxAndSqlTelemetry("readBindingAdmission:valid", () =>
            inTx((tx) => readSessionMachineBindingAdmissionInTx(tx, {
                accountId: owner.id,
                machineId: machine.id,
                sessionId: session.id,
            })),
        );
        expect(validRead.result.state).toBe("available");
        expect(validRead.maxConcurrentTxOps, JSON.stringify(validRead.overlaps)).toBe(1);

        // 2. Missing session in readSessionMachineBindingAdmissionInTx: skips tx.machine.findUnique completely
        const missingSessionRead = await measureTxAndSqlTelemetry("readBindingAdmission:missingSession", () =>
            inTx((tx) => readSessionMachineBindingAdmissionInTx(tx, {
                accountId: owner.id,
                machineId: machine.id,
                sessionId: `missing-session-${randomUUID()}`,
            })),
        );
        expect(missingSessionRead.result).toEqual({ state: "missing" });
        expect(missingSessionRead.maxConcurrentTxOps, JSON.stringify(missingSessionRead.overlaps)).toBe(1);
        expect(missingSessionRead.requests.filter((req) => req.model === "Machine")).toHaveLength(0);

        // 3. Missing machine (with valid session): still returns missing cleanly
        const missingMachineRead = await measureTxAndSqlTelemetry("readBindingAdmission:missingMachine", () =>
            inTx((tx) => readSessionMachineBindingAdmissionInTx(tx, {
                accountId: owner.id,
                machineId: `missing-machine-${randomUUID()}`,
                sessionId: session.id,
            })),
        );
        expect(missingMachineRead.result.state).toBe("missing");
        expect(missingMachineRead.maxConcurrentTxOps, JSON.stringify(missingMachineRead.overlaps)).toBe(1);

        // 4. createSessionMachineAccessKeyInTx (admittedMachineInstallationId) with missing session:
        //    Only acquireBindingMutationAccountsInTx reads Machine once; the admission branch skips its Machine lookup.
        const missingSessionCreate = await measureTxAndSqlTelemetry("createAccessKey:missingSession", () =>
            inTx((tx) => createSessionMachineAccessKeyInTx(tx, {
                accountId: owner.id,
                machineId: machine.id,
                sessionId: `missing-session-${randomUUID()}`,
                admittedMachineInstallationId: installationId,
                data: "encrypted-key",
            })),
        );
        expect(missingSessionCreate.result).toEqual({ ok: false, reason: "binding-not-found" });
        expect(missingSessionCreate.maxConcurrentTxOps, JSON.stringify(missingSessionCreate.overlaps)).toBe(1);
        expect(missingSessionCreate.requests.filter((req) => req.model === "Machine")).toHaveLength(1);

        // 5. createSessionMachineAccessKeyInTx (admittedMachineInstallationId) with valid session & machine
        const validCreate = await measureTxAndSqlTelemetry("createAccessKey:valid", () =>
            inTx((tx) => createSessionMachineAccessKeyInTx(tx, {
                accountId: owner.id,
                machineId: machine.id,
                sessionId: session.id,
                admittedMachineInstallationId: installationId,
                data: "encrypted-key",
            })),
        );
        expect(validCreate.result).toMatchObject({ ok: true, created: true });
        expect(validCreate.maxConcurrentTxOps, JSON.stringify(validCreate.overlaps)).toBe(1);
    });
});
