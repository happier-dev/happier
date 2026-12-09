import { afterEach, describe, expect, it, vi } from "vitest";
import { createUsageQuerySessionInputs, getUsageQuerySessionInputDemand, type SessionInputEvidence } from "./usageQuerySessionInputs";
import { storage } from "@/sync/domains/state/storage";
import { createSessionFixture } from "@/dev/testkit/fixtures/sessionFixtures";
import { projectUsageSessionInput } from "@/sync/domains/usage/usageWorkEvidence";
import { projectSessionUsageWorkEvidence } from "@happier-dev/protocol/usage/usageWorkEvidence";
import { normalizeUsageQuery } from "@happier-dev/protocol/inputs/usageQuery";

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

afterEach(() => vi.restoreAllMocks());

describe("W36-E usageQuerySessionInputs O(N) invalidation & membership reconciliation cost contract", () => {
    it("scales linearly (not O(N^2)) on large entityIds invalidations and membershipChangedSessionIds partitions", async () => {
        const scope = { serverId: "usage-w36e-cost.test", accountId: "account" };
        const N = 400;
        const allIds = Array.from({ length: N }, (_, i) => `sess-${String(i).padStart(4, "0")}`);
        const halfPresentSessions: Record<string, ReturnType<typeof createSessionFixture>> = {};
        for (let i = 0; i < N / 2; i += 1) {
            const id = allIds[i]!;
            halfPresentSessions[id] = createSessionFixture({ id, encryptionMode: "plain" });
        }
        const previousState = storage.getState();
        storage.setState({ profileScope: scope, sessions: halfPresentSessions });

        const controller = new AbortController();
        const owner = createUsageQuerySessionInputs({
            lifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
            signal: controller.signal,
            assertCurrent() {},
        });
        const demand = getUsageQuerySessionInputDemand(normalizeUsageQuery({ period: { relative: "90days" } }), 1_800_000_000_000);
        const makeEvidence = (id: string): SessionInputEvidence => {
            const session = projectUsageSessionInput(createSessionFixture({ id, encryptionMode: "plain" }));
            return {
                session,
                callerDataKeyEnvelope: null,
                completeMessageCoverage: true,
                detail: projectSessionUsageWorkEvidence(session),
            };
        };

        try {
            // Seed retained selection and N entries
            await owner.readSelection(demand.key, async () => ({ ids: allIds }));
            await Promise.all(allIds.map((id) => owner.read(id, false, async () => makeEvidence(id), undefined, undefined, demand)));

            // 1. invalidateForHomeChange with N entityIds (previously O(N^2) via event.entityIds.includes(entry.sessionId))
            const entityCounter = countArrayReads(allIds);
            const invalidated = owner.invalidateForHomeChange({
                serverId: scope.serverId, source: "socket",
                changeKinds: ["session"],
                entityIds: entityCounter.proxy,
            });
            expect(invalidated).toBe(true);
            // On HEAD: N entries x N includes scan = ~80,000+ element reads. Linear is <= 5 * N.
            expect(entityCounter.getReads(), "invalidateForHomeChange entityIds reads must be O(N)").toBeLessThan(N * 5);

            // 2. reconcile with N membershipChangedSessionIds (previously O(N^2) via left.includes(id))
            const membershipCounter = countArrayReads(allIds);
            const reconciled = owner.reconcile([], {
                scopeChanged: false,
                membershipChangedSessionIds: membershipCounter.proxy,
            });
            expect(reconciled).toBe(true);
            // On HEAD: N x (N/2) left.includes scans = ~40,000+ element reads. Single-pass partition is <= 5 * N.
            expect(membershipCounter.getReads(), "reconcile membershipChangedSessionIds reads must be O(N)").toBeLessThan(N * 5);
        } finally {
            owner.dispose();
            controller.abort();
            storage.setState(previousState);
        }
    });
});
