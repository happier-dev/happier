import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { transitionSessionArchiveStateInTx } from "@/app/session/archive/transitionSessionArchiveStateInTx";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";

import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";

const authentication = createPresentUserSessionAccessAuthentication();

import { setSessionPin } from "./organizationMutations";
import { reorderSessionPins } from "./organizationOrdering";

const PLUS = {
    id: "plus",
    name: "Happier Plus",
    limits: { sessionRetentionDays: 365, subagentRetentionDays: 30, toolOutputRetentionDays: null, pinnedSessions: 3, artifactStorageBytes: null },
    prices: [],
};

describe("session pin limit follows the Account's plan", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-session-pin-limit-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);

    beforeEach(() => {
        harness.resetEnv();
        process.env.HAPPIER_SESSION_PINS__MAX = "2";
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify({ v: 1, graceDays: 90, plans: [PLUS], teams: null, supporter: null });
    });

    afterAll(async () => {
        await harness.close();
    });

    async function createAccountWithSessions(count: number, plan: string | null = null) {
        const account = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, plan, planEndsAt: plan ? new Date(Date.now() + 86_400_000) : null },
            select: { id: true },
        });
        const sessions = [];
        for (let index = 0; index < count; index++) {
            sessions.push(await db.session.create({
                data: { accountId: account.id, tag: `s-${randomUUID()}`, metadata: "{}", metadataVersion: 0, agentState: null, agentStateVersion: 0 },
                select: { id: true },
            }));
        }
        return { accountId: account.id, sessionIds: sessions.map((session) => session.id) };
    }

    it("refuses a new pin past the base limit with the limit, keeps re-pins and unpins working", async () => {
        const { accountId, sessionIds } = await createAccountWithSessions(3);
        const pin = (sessionId: string, pinned = true) => setSessionPin({ accountId, authentication, sessionId, request: { pinned } });

        expect(await pin(sessionIds[0]!)).toHaveProperty("pin");
        expect(await pin(sessionIds[1]!)).toHaveProperty("pin");
        expect(await pin(sessionIds[2]!)).toEqual({ error: "session-pin-limit-exceeded", limit: 2 });
        // Re-pinning an already pinned session at the limit is not a new pin.
        expect(await pin(sessionIds[1]!)).toHaveProperty("pin");
        await inTx(tx => transitionSessionArchiveStateInTx({
            tx, sessionId: sessionIds[0]!, wasArchived: false, archivedAt: new Date(),
        }));
        expect(await pin(sessionIds[2]!)).toEqual({ error: "session-pin-limit-exceeded", limit: 2 });
        expect(await pin(sessionIds[0]!, false)).toEqual({ pin: null });
        expect(await pin(sessionIds[2]!)).toHaveProperty("pin");
    });

    it("enforces the Always-On plan pin limit without reading purchased add-ons", async () => {
        const managedProductId = randomUUID();
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify({
            v: 1, graceDays: 90, teams: null, supporter: null,
            plans: [{ ...PLUS, prices: [{ interval: "month", amountMinor: 299, currency: "usd" }] }],
            alwaysOn: { planId: PLUS.id, managedServers: { polarProductId: managedProductId, amountMinor: 400 },
                serverMonitors: { polarProductId: randomUUID(), amountMinor: 500 } },
        });
        const { accountId, sessionIds } = await createAccountWithSessions(4, "plus");
        const addOnKey = `billing.polar-monthly-add-ons.v1:${accountId}`;
        await db.simpleCache.create({ data: {
            key: addOnKey,
            value: JSON.stringify({ managedServers: { productId: managedProductId, units: 2 }, serverMonitors: null }),
        } });
        let addOnReads = 0;
        const stop = observeSqliteRequests({ before: request => {
            if (request.model !== "SimpleCache" || request.action !== "findUnique") return;
            const args = request.args as { where?: { key?: string } } | undefined;
            if (args?.where?.key === addOnKey) addOnReads++;
        } });
        try {
            for (const sessionId of sessionIds.slice(0, 3)) {
                expect(await setSessionPin({ accountId, authentication, sessionId, request: { pinned: true } })).toHaveProperty("pin");
            }
            expect(await setSessionPin({ accountId, authentication, sessionId: sessionIds[3]!, request: { pinned: true } }))
                .toEqual({ error: "session-pin-limit-exceeded", limit: 3 });
        } finally {
            stop();
        }
        expect(addOnReads).toBe(0);
        // Reordering still cannot create membership.
        expect(await reorderSessionPins({
            accountId, authentication,
            request: {
                scopeKind: "pinned",
                scopeKey: "root",
                entries: sessionIds.map((sessionId, index) => ({ itemKind: "session" as const, itemKey: sessionId, sortKey: `a${index}` })),
            },
        })).toMatchObject({ orderEntries: expect.any(Array) });
        expect(await db.sessionPin.count({ where: { accountId } })).toBe(3);
    });

    it("existing pins above a lowered limit stay pinned", async () => {
        const { accountId, sessionIds } = await createAccountWithSessions(3);
        process.env.HAPPIER_SESSION_PINS__MAX = "5";
        for (const sessionId of sessionIds) {
            await setSessionPin({ accountId, authentication, sessionId, request: { pinned: true } });
        }
        process.env.HAPPIER_SESSION_PINS__MAX = "1";
        expect(await db.sessionPin.count({ where: { accountId } })).toBe(3);
        expect(await setSessionPin({ accountId, authentication, sessionId: sessionIds[0]!, request: { pinned: true } })).toHaveProperty("pin");
    });
});
