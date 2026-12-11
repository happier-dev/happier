import { describe, expect, it, vi } from "vitest";
import type { SessionMessageV1 } from "@happier-dev/protocol";
import { followSession, type FollowedSessionEvent } from "./followSession.js";

function plainMessage(seq: number, text: string): SessionMessageV1 {
    return {
        id: `msg-${seq}`,
        seq,
        localId: null,
        content: { t: "plain", v: { role: "agent", content: { type: "text", text } } },
        createdAt: 1_700_000_000_000 + seq,
        updatedAt: 1_700_000_000_000 + seq,
    };
}

describe("W89-SERVER-SCALE-WS-FANOUT-P7 followSession cost contracts (W10)", () => {
    it("drains out-of-order buffered messages and interleaved revisions without O(N^2) Map scans or per-pop Array.sort", async () => {
        const listeners = new Map<string, Set<(data: unknown) => void>>();
        const connection = {
            on(event: "update" | "ephemeral", handler: (data: unknown) => void) {
                let set = listeners.get(event);
                if (!set) { set = new Set(); listeners.set(event, set); }
                set.add(handler);
                return () => { set?.delete(handler); };
            },
            onConnected(_listener: () => void) {
                return () => undefined;
            },
        };
        const emitSocket = (event: "update" | "ephemeral", data: unknown) => {
            for (const fn of listeners.get(event) ?? []) fn(data);
        };

        const events: FollowedSessionEvent[] = [];
        const errors: unknown[] = [];
        const ac = new AbortController();

        // Hold initial drain open while we enqueue 300 gapped live messages + 300 interleaved revisions.
        let releaseInitialDrain!: () => void;
        const initialDrainGate = new Promise<void>((resolve) => { releaseInitialDrain = resolve; });
        let drainCount = 0;

        const follower = followSession({
            connection,
            sessionId: "sess-w10",
            afterSeq: 0,
            fetchPage: async (_afterSeq) => {
                drainCount += 1;
                if (drainCount === 1) await initialDrainGate;
                return { messages: [], hasMore: false, nextAfterSeq: null };
            },
            content: { mode: "plain" },
            onEvent: (ev) => { events.push(ev); },
            onError: (err) => { errors.push(err); },
            signal: ac.signal,
        });

        // Push 200 gapped messages (even seqs 2, 4, 6, ..., 400) so expectedSeq = lastSeq + 1 misses every time.
        const msgCount = 200;
        for (let i = msgCount; i >= 1; i -= 1) {
            const seq = i * 2;
            emitSocket("update", {
                id: `upd-m-${seq}`,
                seq,
                createdAt: 1_700_000_000_000 + seq,
                body: {
                    t: "new-message",
                    sid: "sess-w10",
                    delivery: "full",
                    message: plainMessage(seq, `m-${seq}`),
                },
            });
        }

        const sortSpy = vi.spyOn(Array.prototype, "sort");
        const origKeys = Map.prototype.keys;
        let mapKeysNextCalls = 0;
        const keysSpy = vi.spyOn(Map.prototype, "keys").mockImplementation(function (this: Map<unknown, unknown>) {
            const iter = origKeys.call(this);
            return {
                next: () => { mapKeysNextCalls += 1; return iter.next(); },
                [Symbol.iterator]() { return this; },
            } as MapIterator<unknown>;
        });

        try {
            releaseInitialDrain();
            // Wait for all 200 gapped messages to drain.
            await vi.waitFor(() => {
                expect(follower.lastSeq()).toBe(msgCount * 2);
            }, { timeout: 5_000 });

            // BEFORE: every gapped message scanned all remaining messages.keys() => 200*201/2 = ~20,100 next() calls!
            // AFTER: min-heap pops next seq directly => 0 Map.prototype.keys() full scans!
            expect(mapKeysNextCalls).toBeLessThanOrEqual(50);

            // Now stream interleaved out-of-order message-updated revisions while pump drains.
            sortSpy.mockClear();
            const revCount = 120;
            const emittedRevisionTexts: string[] = [];
            const startEventsLen = events.length;
            for (let i = 0; i < revCount; i += 1) {
                const seq = i % 2 === 0 ? revCount - i : i + 1;
                emitSocket("update", {
                    id: `upd-r-${i}`,
                    seq: 10_000 + i,
                    createdAt: 1_700_000_100_000 + i,
                    body: {
                        t: "message-updated",
                        sid: "sess-w10",
                        delivery: "full",
                        message: plainMessage(seq, `rev-${seq}-${i}`),
                    },
                });
            }
            // Also inject duplicate seq revisions to prove FIFO tie-breaking stability!
            emitSocket("update", {
                id: "upd-dup-1",
                seq: 20_001,
                createdAt: 1_700_000_200_001,
                body: {
                    t: "message-updated",
                    sid: "sess-w10",
                    delivery: "full",
                    message: plainMessage(50, "dup-first"),
                },
            });
            emitSocket("update", {
                id: "upd-dup-2",
                seq: 20_002,
                createdAt: 1_700_000_200_002,
                body: {
                    t: "message-updated",
                    sid: "sess-w10",
                    delivery: "full",
                    message: plainMessage(50, "dup-second"),
                },
            });

            await vi.waitFor(() => {
                const revEvents = events.slice(startEventsLen).filter((e) => e.kind === "message-updated");
                expect(revEvents.length).toBe(revCount + 2);
            }, { timeout: 5_000 });

            const revEvents = events
                .slice(startEventsLen)
                .filter((e): e is Extract<FollowedSessionEvent, { kind: "message-updated" }> => e.kind === "message-updated");
            for (const ev of revEvents) {
                if (ev.message.content.t === "plain") {
                    const v = ev.message.content.v as { content?: { text?: string } };
                    if (v.content?.text) emittedRevisionTexts.push(v.content.text);
                }
            }
            const dupFirstIdx = emittedRevisionTexts.indexOf("dup-first");
            const dupSecondIdx = emittedRevisionTexts.indexOf("dup-second");
            expect(dupFirstIdx).toBeGreaterThanOrEqual(0);
            expect(dupSecondIdx).toBeGreaterThan(dupFirstIdx);

            // BEFORE: Array.prototype.sort called on revisions on out-of-order arrivals.
            // AFTER: min-heap ordering => 0 Array.prototype.sort calls!
            expect(sortSpy).toHaveBeenCalledTimes(0);
            expect(errors).toEqual([]);
        } finally {
            keysSpy.mockRestore();
            sortSpy.mockRestore();
            ac.abort();
        }
    });
});
