import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type FakeHandler = (...args: unknown[]) => void;

const http2State = vi.hoisted(() => {
    class FakeRequest {
        private readonly handlers = new Map<string, FakeHandler[]>();
        closed = false;

        setEncoding(_encoding: string): void {}

        on(event: string, handler: FakeHandler): this {
            const handlers = this.handlers.get(event) ?? [];
            handlers.push(handler);
            this.handlers.set(event, handlers);
            return this;
        }

        end(_body: string): void {
            if (http2State.behavior === "succeed") {
                this.emit("response", { ":status": 200, "apns-id": "apns-ok" });
                this.emit("end");
                this.emit("close");
            }
        }

        close(): void {
            this.closed = true;
        }

        emit(event: string, ...args: unknown[]): void {
            for (const handler of this.handlers.get(event) ?? []) {
                handler(...args);
            }
        }
    }

    class FakeSession {
        readonly requests: FakeRequest[] = [];
        private readonly handlers = new Map<string, FakeHandler[]>();
        destroyed = false;
        closed = false;

        request(_headers: Readonly<Record<string, unknown>>): FakeRequest {
            const req = new FakeRequest();
            this.requests.push(req);
            return req;
        }

        once(event: string, handler: FakeHandler): this {
            const handlers = this.handlers.get(event) ?? [];
            handlers.push(handler);
            this.handlers.set(event, handlers);
            return this;
        }

        emit(event: string, ...args: unknown[]): void {
            for (const handler of this.handlers.get(event) ?? []) {
                handler(...args);
            }
            this.handlers.delete(event);
        }
    }

    const sessions: FakeSession[] = [];
    const state = {
        behavior: "succeed" as "succeed" | "hang",
        sessions,
        connect: vi.fn((_endpoint: string) => {
            const session = new FakeSession();
            sessions.push(session);
            return session;
        }),
    };
    return state;
});

vi.mock("node:http2", () => ({
    connect: http2State.connect,
}));

describe("apnsLiveActivityHttp2Sender all-day stability", () => {
    beforeEach(() => {
        vi.resetModules();
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-12-08T12:00:00.000Z"));
        http2State.connect.mockClear();
        http2State.sessions.length = 0;
        http2State.behavior = "succeed";
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllEnvs();
    });

    it.each(["aborted", "close"] as const)(
        "clears the request timeout and settles immediately when an HTTP/2 stream emits %s before end",
        async (streamEvent) => {
            http2State.behavior = "hang";
            const { sendApnsLiveActivityHttp2Request } = await import("./apnsLiveActivityHttp2Sender");

            const pending = sendApnsLiveActivityHttp2Request({
                endpoint: "https://api.push.apple.com",
                deviceToken: "token-1",
                headers: { "apns-topic": "dev.happier.push-type.liveactivity" },
                payload: { aps: { event: "update" } },
                timeoutMs: 15_000,
            });

            expect(vi.getTimerCount()).toBe(1);
            const req = http2State.sessions[0]!.requests[0]!;
            req.emit(streamEvent);

            await expect(pending).rejects.toThrow(/APNs Live Activity request/);
            expect(vi.getTimerCount()).toBe(0);
        },
    );

    it("bounds reconnectBackoffUntilMsBySessionKey so retired endpoint/topic keys do not leak forever", async () => {
        vi.stubEnv("HAPPIER_LIVE_ACTIVITY_APNS_RECONNECT_BACKOFF_MS", "60000");
        const { sendApnsLiveActivityHttp2Request } = await import("./apnsLiveActivityHttp2Sender");

        const totalKeys = 400;
        for (let i = 0; i < totalKeys; i += 1) {
            await sendApnsLiveActivityHttp2Request({
                endpoint: "https://api.push.apple.com",
                deviceToken: `token-${i}`,
                headers: { "apns-topic": `dev.happier.topic-${i}.push-type.liveactivity` },
                payload: { aps: { event: "update" } },
            });
            http2State.sessions[i]!.emit("close");
        }

        // Most recent key is still protected by active reconnect backoff.
        await expect(sendApnsLiveActivityHttp2Request({
            endpoint: "https://api.push.apple.com",
            deviceToken: "token-recent",
            headers: { "apns-topic": `dev.happier.topic-${totalKeys - 1}.push-type.liveactivity` },
            payload: { aps: { event: "update" } },
        })).rejects.toThrow("APNs Live Activity HTTP/2 session is in reconnect backoff");

        // Oldest key was evicted by the bounded cap instead of leaking indefinitely.
        await expect(sendApnsLiveActivityHttp2Request({
            endpoint: "https://api.push.apple.com",
            deviceToken: "token-oldest-retry",
            headers: { "apns-topic": "dev.happier.topic-0.push-type.liveactivity" },
            payload: { aps: { event: "update" } },
        })).resolves.toMatchObject({ status: 200 });
    });
});
