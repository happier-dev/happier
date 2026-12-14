import { createProcessOwnershipReadFixture } from '@/daemon/processes/ownership/processOwnershipFixture.testkit';
import { describe, expect, it } from "vitest";
import { planGuard, planIdleSessions, readGuardSessionPss, type GuardOwnership, type GuardTarget } from "./guardPlanner";
import { resolveProcessOwnership } from "../processes/ownership/resolveProcessOwnership";
import type { HappierProcessRoot } from "../processes/ownership/types";
import type { ProcessCensusSnapshot } from "@/processes/census/processCensus";
import type { LiveWorkInventoryV1 } from "../lifecycle/managedActivity";
import type { TrackedSession } from "../types";
import { legacyPidSessionTrackingKey } from "@/daemon/sessions/sessionTrackingKey";

function countArrayReads<T>(items: readonly T[]): { proxy: readonly T[]; getReads: () => number; reset: () => void } {
    let reads = 0;
    const proxy = new Proxy(items, {
        get(target, prop, receiver) {
            if (typeof prop === "string" && /^\d+$/.test(prop)) {
                reads += 1;
            }
            return Reflect.get(target, prop, receiver);
        },
    });
    return {
        proxy,
        getReads: () => reads,
        reset: () => { reads = 0; },
    };
}

describe("W36-E guardPlanner O(T + P + R + I) cost contract", () => {
    it("scales linearly with targets, process rows, roots, and inventory items across readGuardSessionPss, planIdleSessions, and planGuard", async () => {
        const SESSION_COUNT = 25;
        const SERVICE_COUNT = 25;
        const BROWSER_COUNT = 25;
        const EXTRA_PROCESSES = 250;
        const now = 180_000;

        const roots: HappierProcessRoot[] = [];
        const censusRows: Extract<ProcessCensusSnapshot, { status: "ok" }>["rows"][number][] = [];
        const inventoryItems: LiveWorkInventoryV1["items"][number][] = [];
        const targets: GuardTarget[] = [];
        const sessionPssByPid = new Map<number, number>();
        let nextPid = 1000;

        for (let i = 0; i < BROWSER_COUNT; i += 1) {
            const pid = nextPid++;
            const ownerRef = { kind: "browser", i };
            const root: HappierProcessRoot = {
                owner: { kind: "browser_sidecar" },
                pid,
                start: { startTimeMs: 1 },
                live: true,
                ownerCreatedAtMs: 1,
                stop: async () => {},
            };
            roots.push(root);
            censusRows.push({
                pid, ppid: null, start: root.start, principal: { kind: "uid", value: "1" },
                name: `browser-${i}`, memory: { bytes: 100_000 + i, kind: "rss" }, cpuTimeUs: 0,
            });
            inventoryItems.push({
                category: "service", ownerRef, attribution: { kind: "unknown" }, state: "settled", settledAt: 10_000,
            });
            targets.push({
                kind: "browser", root, ownerRef, idle: true, settledAt: 10_000, label: `Browser ${i}`,
                wayBack: [{ label: "reopen", actionId: "browser.view.open", input: { machineId: "m" } }],
            });
        }

        for (let i = 0; i < SERVICE_COUNT; i += 1) {
            const pid = nextPid++;
            const ownerRef = { kind: "service", i };
            const root: HappierProcessRoot = {
                owner: { kind: "service", serviceId: `svc-${i}` },
                pid,
                start: { startTimeMs: 1 },
                live: true,
                ownerCreatedAtMs: 1,
                stop: async () => {},
            };
            roots.push(root);
            censusRows.push({
                pid, ppid: null, start: root.start, principal: { kind: "uid", value: "1" },
                name: `svc-${i}`, memory: { bytes: 200_000 + i, kind: "rss" }, cpuTimeUs: 0,
            });
            inventoryItems.push({
                category: "service", ownerRef, attribution: { kind: "unknown" }, state: "settled", settledAt: 10_000,
            });
            targets.push({
                kind: "service", root, ownerRef, scope: "project", workspacePath: `/p/${i}`, workspaceIdle: true,
                connectionMinutes: [{ t: 120_000, quiet: true, quietSince: 10_000 }, { t: now, quiet: true, quietSince: 10_000 }],
                listeners: [{ establishedConnections: 0 }], label: `Svc ${i}`,
                wayBack: [{ label: "start_again", actionId: "localServices.launcher.start", input: { machineId: "m", serviceId: `svc-${i}` } }],
            });
        }

        for (let i = 0; i < SESSION_COUNT; i += 1) {
            const pid = nextPid++;
            const sessionId = `sess-${i}`;
            const tracked: TrackedSession = {
                trackingKey: legacyPidSessionTrackingKey(pid),
                pid,
                happySessionId: sessionId,
                startedBy: "daemon",
            };
            const root: HappierProcessRoot = {
                owner: { kind: "session", sessionId },
                pid,
                start: { startTimeMs: 1 },
                live: true,
                ownerCreatedAtMs: 1,
            };
            roots.push(root);
            censusRows.push({
                pid, ppid: null, start: root.start, principal: { kind: "uid", value: "1" },
                name: `sess-${i}`, memory: { bytes: 300_000 + i, kind: "rss" }, cpuTimeUs: 0,
            });
            sessionPssByPid.set(pid, 300_000 + i);
            inventoryItems.push({
                category: "session", ownerRef: tracked, attribution: { kind: "unknown" }, state: "settled", settledAt: 10_000,
            });
            targets.push({
                kind: "session", root, tracked, label: `Session ${i}`,
                eligibility: { eligible: true, settledAt: 10_000, resumeOptions: { directory: "/p", sessionId } as never },
            });
        }

        for (let i = 0; i < EXTRA_PROCESSES; i += 1) {
            const pid = nextPid++;
            censusRows.push({
                pid, ppid: null, start: { startTimeMs: 1 }, principal: { kind: "uid", value: "1" },
                name: `bg-${i}`, memory: { bytes: 50_000, kind: "rss" }, cpuTimeUs: 0,
            });
        }

        const snapshot: Extract<ProcessCensusSnapshot, { status: "ok" }> = {
            status: "ok",
            capturedAtMs: now,
            logicalCpus: 4,
            rows: censusRows,
        };
        const resolvedRows = resolveProcessOwnership({
            snapshot,
            roots,
            daemonPrincipal: { kind: "uid", value: "1" },
            platform: "linux",
        });

        const rowsCounter = countArrayReads(resolvedRows);
        const rootsCounter = countArrayReads(roots);
        const invCounter = countArrayReads(inventoryItems);

        const ownership: GuardOwnership = createProcessOwnershipReadFixture({
            snapshot,
            roots: rootsCounter.proxy as HappierProcessRoot[],
            rows: rowsCounter.proxy as typeof resolvedRows,
        }, { platform: 'linux', bootTimeMs: undefined });
        const inventory: LiveWorkInventoryV1 = {
            coverage: "complete",
            items: invCounter.proxy,
        };
        const memoryPolicy = {
            enabled: true,
            actAt: "critical" as const,
            sustainMs: 60_000,
            cooldownMs: 60_000,
            steps: { browsers: true, devServers: true, idleSessions: true },
            pausedUntil: null,
        };

        const guardResult = planGuard({
            policy: memoryPolicy,
            ownership,
            inventory,
            targets,
            sessionPssByPid,
            now,
        });
        expect(guardResult.ladder.steps.reduce((acc, s) => acc + s.candidates.length, 0)).toBe(
            BROWSER_COUNT + SERVICE_COUNT + SESSION_COUNT,
        );
        // On HEAD, planGuard scans ownership.rows (325) x 75 = 24,375 + roots (75) x 2 x 75 = 11,250 + inventory (75) x 2 x 75 = 11,250+!
        // Indexed O(T + P + R + I) reads each source array once.
        expect(rowsCounter.getReads(), "planGuard ownership.rows reads must be O(P)").toBeLessThan(resolvedRows.length * 3);
        expect(rootsCounter.getReads(), "planGuard ownership.roots reads must be O(R)").toBeLessThan(roots.length * 3);
        expect(invCounter.getReads(), "planGuard inventory.items reads must be O(I)").toBeLessThan(inventoryItems.length * 3);

        rowsCounter.reset();
        rootsCounter.reset();
        invCounter.reset();
        const idleResult = planIdleSessions({
            policy: { enabled: true, afterMs: 60_000, warnBeforeMs: 10_000 },
            ownership,
            inventory,
            targets,
            sessionPssByPid,
            now,
            keepRunningAnchors: new Map(),
        });
        expect(idleResult.items).toHaveLength(SESSION_COUNT);
        expect(rowsCounter.getReads(), "planIdleSessions ownership.rows reads must be O(P)").toBeLessThan(resolvedRows.length * 3);
        expect(rootsCounter.getReads(), "planIdleSessions ownership.roots reads must be O(R)").toBeLessThan(roots.length * 3);
        expect(invCounter.getReads(), "planIdleSessions inventory.items reads must be O(I)").toBeLessThan(inventoryItems.length * 3);

        rowsCounter.reset();
        rootsCounter.reset();
        const pssResult = await readGuardSessionPss(ownership, targets, async (members) => new Map(members.map((m) => [m.pid, 42])));
        expect(pssResult.size).toBe(SESSION_COUNT);
        expect(rowsCounter.getReads(), "readGuardSessionPss ownership.rows reads must be O(P)").toBeLessThan(resolvedRows.length * 3);
        expect(rootsCounter.getReads(), "readGuardSessionPss ownership.roots reads must be O(R)").toBeLessThan(roots.length * 3);
    });
});
