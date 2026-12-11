import type { LocalServicePreviewResourceV1 } from "@happier-dev/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createLocalServicePreviewRuntime } from "./runtime";
import { scheduleApiTokenSocketExpiry } from "@/app/api/socket";

const resource: LocalServicePreviewResourceV1 = {
    previewId: "preview-leak-1",
    sessionId: "session_1",
    machineId: "machine_1",
    owner: { kind: "session", id: "session_1" },
    target: { scheme: "http", host: "127.0.0.1", port: 5173 },
    initialPath: { pathname: "/dashboard", search: "" },
    display: { title: "App", addressLabel: "127.0.0.1:5173" },
    originMode: "host",
    policy: {
        allowedMethods: ["GET", "HEAD"],
        cookiePolicy: "drop",
        compressionPolicy: "identity",
        redirectPolicy: "preserve_host_origin",
        maxRequestBodyBytes: 1024 * 1024,
        maxResponseBodyBytes: 1024 * 1024,
    },
};

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("w86 Server lifecycle memory leak closure pass #3", () => {
    it("S1: preview runtime evicts expired tokenRecords during exchangeAccessToken & validateAccess", () => {
        let now = 1_000;
        const runtime = createLocalServicePreviewRuntime({
            tokenSecret: "test-secret",
            publicBaseUrl: "https://app.happier.test",
            hostOriginBaseDomain: "preview.other.test",
            tokenTtlMs: 60_000,
            nowMs: () => now,
        });

        const TOKENS = 100;
        const urlTokens: string[] = [];
        const initial = runtime.registerPreview({ resource, accountId: "account_1" });
        expect(initial.ok).toBe(true);
        if (!initial.ok) return;
        if (!initial.accessUrl) throw new Error(`missing accessUrl: ${JSON.stringify(initial)}`);
        const initialUrlToken = new URL(initial.accessUrl).searchParams.get("previewToken")!;
        const binding = { previewId: resource.previewId, sessionId: resource.sessionId, machineId: resource.machineId };
        const viewer = runtime.exchangeAccessToken({ ...binding, rawToken: initialUrlToken });
        expect(viewer.ok).toBe(true);
        if (!viewer.ok) return;

        for (let i = 0; i < TOKENS; i += 1) {
            const reg = runtime.registerPreview({ resource, accountId: "account_1" });
            expect(reg.ok).toBe(true);
            if (!reg.ok) return;
            urlTokens.push(new URL(reg.accessUrl!).searchParams.get("previewToken")!);
        }

        now = 100_000;
        expect(runtime.exchangeAccessToken({ ...binding, rawToken: urlTokens[0]! })).toEqual({
            ok: false,
            reasonCode: "expired",
        });

        let stillRetained = 0;
        for (const token of urlTokens) {
            const res = runtime.exchangeAccessToken({ ...binding, rawToken: token });
            if (!res.ok && res.reasonCode === "expired") {
                stillRetained += 1;
            }
        }

        expect(runtime.validateAccess({ ...binding, rawToken: viewer.rawToken })).toEqual({ ok: true });
        console.log(`[METRIC][S1] expiredTokens=${TOKENS} stillRetained=${stillRetained}`);
        expect(stillRetained).toBe(0);
    });

    it("S2: scheduleApiTokenSocketExpiry unrefs active timers and does not arm timers on already-disconnected sockets", () => {
        vi.useFakeTimers();
        const CYCLES = 50;
        const future = new Date(Date.now() + 60_000);

        for (let i = 0; i < CYCLES; i += 1) {
            const socket = {
                connected: false,
                disconnect: vi.fn(),
                once: vi.fn(),
            };
            scheduleApiTokenSocketExpiry(socket as never, future);
        }
        const leakedOnDisconnected = vi.getTimerCount();

        const origSetTimeout = globalThis.setTimeout;
        let unrefCalls = 0;
        let armedLiveTimers = 0;
        const cleanups: Array<() => void> = [];
        vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
            const handle = origSetTimeout(fn, ms, ...(args as []));
            armedLiveTimers += 1;
            const origUnref = (handle as unknown as { unref?: () => unknown }).unref;
            (handle as unknown as { unref: () => unknown }).unref = () => {
                unrefCalls += 1;
                return origUnref?.call(handle);
            };
            return handle;
        }) as typeof setTimeout);

        for (let i = 0; i < CYCLES; i += 1) {
            const socket = {
                connected: true,
                disconnect: vi.fn(),
                once: (_event: string, listener: () => void) => {
                    cleanups.push(listener);
                },
            };
            scheduleApiTokenSocketExpiry(socket as never, future);
        }
        const refdTimers = armedLiveTimers - unrefCalls;
        for (const cleanup of cleanups) cleanup();

        console.log(
            `[METRIC][S2] cycles=${CYCLES} leakedOnDisconnected=${leakedOnDisconnected} refdLiveTimers=${refdTimers}`,
        );
        expect(leakedOnDisconnected).toBe(0);
        expect(refdTimers).toBe(0);
    });
});
