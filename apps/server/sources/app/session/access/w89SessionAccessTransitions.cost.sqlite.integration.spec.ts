import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/storage/db";
import { inTx, type Tx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { applySessionAccessTransitionsEffectsInTx } from "./sessionAccessTransitionEffects";
import type { EffectiveSessionAccess } from "./sessionAccess";

type SessionAccessTransition = Parameters<typeof applySessionAccessTransitionsEffectsInTx>[1][number];

function createCountingTx(tx: Tx) {
    const counts: Record<string, number> = {};
    const proxy = new Proxy(tx, {
        get(target, prop, receiver) {
            const value = Reflect.get(target, prop, receiver);
            if (typeof prop !== "string" || prop.startsWith("$") || prop.startsWith("_") || typeof value !== "object" || value === null) {
                return value;
            }
            return new Proxy(value, {
                get(modelTarget, method) {
                    const fn = Reflect.get(modelTarget, method);
                    if (typeof method !== "string" || typeof fn !== "function") return fn;
                    return (...args: unknown[]) => {
                        const key = `${prop}.${method}`;
                        counts[key] = (counts[key] ?? 0) + 1;
                        return fn.apply(modelTarget, args);
                    };
                },
            });
        },
    });
    return { tx: proxy, counts };
}

function makeViewAccess(): EffectiveSessionAccess {
    return {
        level: "view",
        capabilities: {
            readTranscript: true,
            readMetadata: true,
            sendMessage: false,
            editSession: false,
            manageAccess: false,
            deleteSession: false,
            respondToRequests: false,
            controlSession: false,
        },
        sources: [{ kind: "direct", accessLevel: "view" }],
    } as unknown as EffectiveSessionAccess;
}

describe("W89 Server Session Access Transition Effects SQL batch cost contract (real SQLite)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w89-access-transitions-",
            initAuth: false,
        });
    }, 180_000);
    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("W4: batches candidate Session owner lookups to O(1) queries across 12 granted transitions", async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "e2ee" } });
        const grantee = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "e2ee" } });
        const sessionIds: string[] = [];

        for (let i = 0; i < 12; i += 1) {
            const session = await db.session.create({
                data: {
                    accountId: owner.id,
                    tag: crypto.randomUUID(),
                    metadata: "{}",
                    encryptionMode: "e2ee",
                    currentStorageState: "hosted",
                },
            });
            sessionIds.push(session.id);
        }

        const viewAccess = makeViewAccess();
        const transitions: SessionAccessTransition[] = sessionIds.map((sessionId) => ({
            sessionId,
            before: new Map([[grantee.id, null]]),
            after: new Map([[grantee.id, viewAccess]]),
            audienceFenced: true,
        }));

        const { counts, shareChangeCount } = await inTx(async (rawTx) => {
            const counter = createCountingTx(rawTx);
            await applySessionAccessTransitionsEffectsInTx(counter.tx, transitions);
            return {
                counts: { ...counter.counts },
                shareChangeCount: 0,
            };
        });

        const persistedShareChanges = await db.accountChange.count({
            where: { accountId: owner.id, kind: "share", entityId: { in: sessionIds } },
        });
        expect(shareChangeCount).toBe(0);
        expect(persistedShareChanges).toBe(12);

        // Unmodified code runs 12 separate tx.session.findFirst queries (one per granted transition).
        const sessionFindFirst = counts["session.findFirst"] ?? 0;
        const sessionFindMany = counts["session.findMany"] ?? 0;
        expect(sessionFindFirst).toBe(0);
        expect(sessionFindMany).toBeLessThanOrEqual(2);
    });
});
