import { getEventListeners } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { createMachineLiveStreamCaptureRegistry } from "./captureRegistry";
import type { MachineLiveStreamCaptureAdapter } from "./captureAdapter";
import { createCurrentSessionPresentationHost } from "@/session/presentation/currentSessionPresentationService";
import type { SessionClientPort } from "@/api/session/sessionClientPort";
import { createRequesterSessionAccessLossEnd } from "@/daemon/sessions/requesterSessionAccessLossEnd";
import type { TrackedSession } from "@/daemon/types";

async function forceGcAndSettle(): Promise<void> {
    for (let i = 0; i < 4; i += 1) {
        global.gc?.();
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
    }
    global.gc?.();
}

describe("w87 CLI daemon lifecycle memory leak closure pass #5", () => {
    it("C1: captureRegistry deletes retired capture sources from maps when retirementSignal aborts", async () => {
        const registry = createMachineLiveStreamCaptureRegistry();
        const CYCLES = 100;
        const adapterRefs: WeakRef<object>[] = [];

        const registerAndRetire = (i: number) => {
            const controller = new AbortController();
            const blob = "x".repeat(16 * 1024);
            const adapter: MachineLiveStreamCaptureAdapter & { blob: string } = {
                blob,
                start: async () => ({
                    ok: true,
                    session: { stop: async () => undefined },
                }),
            };
            adapterRefs.push(new WeakRef(adapter));
            registry.register({
                sourceId: `src-${i}`,
                streamFamily: "screen",
                adapter,
                retirementSignal: controller.signal,
            });
            controller.abort();
        };

        for (let i = 0; i < CYCLES; i += 1) {
            registerAndRetire(i);
        }

        // Also verify pre-aborted registration does not retain dead sources.
        const registerPreAborted = () => {
            const preAborted = new AbortController();
            preAborted.abort();
            const adapter: MachineLiveStreamCaptureAdapter & { blob: string } = {
                blob: "y".repeat(16 * 1024),
                start: async () => ({
                    ok: true,
                    session: { stop: async () => undefined },
                }),
            };
            adapterRefs.push(new WeakRef(adapter));
            registry.register({
                sourceId: "src-pre-aborted",
                streamFamily: "screen",
                adapter,
                retirementSignal: preAborted.signal,
            });
        };
        registerPreAborted();

        expect(registry.list()).toHaveLength(0);
        await forceGcAndSettle();
        const retainedAdapters = adapterRefs.filter((r) => r.deref() !== undefined).length;
        console.log(`[METRIC][C1] cycles=${CYCLES + 1} retainedAdapters=${retainedAdapters}`);

        if (typeof global.gc === "function") {
            expect(retainedAdapters).toBe(0);
        }
    });

    it("C2: createCurrentSessionPresentationHost detaches its AbortSignal listener on explicit retire()", () => {
        const controller = new AbortController();
        const baseline = getEventListeners(controller.signal, "abort").length;
        const CYCLES = 100;

        for (let i = 0; i < CYCLES; i += 1) {
            const session = {
                sessionId: `sess-host-${i}`,
                rpcHandlerManager: {
                    registerHandler: () => undefined,
                    invokeLocal: async () => undefined,
                },
                updateAgentState: async () => undefined,
            } as unknown as Pick<SessionClientPort, "sessionId" | "rpcHandlerManager" | "updateAgentState">;
            const host = createCurrentSessionPresentationHost({
                session,
                signal: controller.signal,
            });
            host.retire();
        }

        const leakedAbortListeners = getEventListeners(controller.signal, "abort").length - baseline;
        console.log(`[METRIC][C2] cycles=${CYCLES} leakedAbortListeners=${leakedAbortListeners}`);
        expect(leakedAbortListeners).toBe(0);
        controller.abort();
    });

    it("C3: createRequesterSessionAccessLossEnd detaches its AbortSignal listener when session ends settle normally", async () => {
        const daemonLifetime = new AbortController();
        const sharedCallerSignal = new AbortController();
        const CYCLES = 100;

        const session: TrackedSession = {
            startedBy: "daemon",
            happySessionId: "sess-access-loss-1",
            pid: 99999,
            requesterWorkAttributionV1: {
                v: 1,
                accountId: "acct-withdrawn",
                serverId: "srv-1",
                machineId: "mach-1",
                installationId: "inst-1",
            },
        } as unknown as TrackedSession;

        const endHandler = createRequesterSessionAccessLossEnd({
            serverId: "srv-1",
            happyHomeDir: join(tmpdir(), "happier-w87-nothing-stored"),
            readHomeServerIdentityId: async () => "home-identity",
            activeServerDir: join(tmpdir(), "happier-w87-nothing-stored"),
            readSessions: () => [session],
            readLiveWorkItems: async () => [
                {
                    ownerRef: session,
                    category: "session",
                    state: "settled",
                } as never,
            ],
            subscribeLiveWork: () => () => undefined,
            isRequesterAccessCurrent: async () => false,
            stopSession: async () => ({ status: "not_found" }),
            lifetimeSignal: daemonLifetime.signal,
        });

        const baseline = getEventListeners(sharedCallerSignal.signal, "abort").length;
        for (let i = 0; i < CYCLES; i += 1) {
            const res = await endHandler({
                requesterAccountId: "acct-withdrawn",
                machineId: "mach-1",
                installationId: "inst-1",
                signal: sharedCallerSignal.signal,
                runsEnded: Promise.resolve(true),
            });
            expect(res.kind).toBe("settled");
        }

        const leakedAbortListeners = getEventListeners(sharedCallerSignal.signal, "abort").length - baseline;
        console.log(`[METRIC][C3] cycles=${CYCLES} leakedAbortListeners=${leakedAbortListeners}`);
        expect(leakedAbortListeners).toBe(0);

        daemonLifetime.abort();
        sharedCallerSignal.abort();
    });
});
