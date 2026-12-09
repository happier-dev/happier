import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import {
    readAccountAdministrationAuthenticationByIdInTx,
    readAccountLoginViabilityFactsByAccountIdAfterProviderRemovalInTx,
} from "@/app/auth/methods/effectiveAccountLoginMethods";
import { cleanupPluginWebhooksForAccountDeletionTxV1 } from "@/app/plugins/webhooks/accountDeletion";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { db } from "@/storage/db";
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { enforceSessionContextExternalSharingPolicyInTx } from "./sessionAccessExternalSharingPolicy";

const authentication = createPresentUserSessionAccessAuthentication({ env: {} });
const SQLITE_LEGACY_MAX_BIND_PARAMS = 999;

function findMaxInClauseSize(value: unknown, seen = new Set<unknown>()): number {
    if (!value || typeof value !== "object") return 0;
    if (seen.has(value)) return 0;
    seen.add(value);
    if (Array.isArray(value)) {
        let max = 0;
        for (const item of value) {
            const nested = findMaxInClauseSize(item, seen);
            if (nested > max) max = nested;
        }
        return max;
    }
    let max = 0;
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        if (key === "in" && Array.isArray(entry)) {
            if (entry.length > max) max = entry.length;
        } else {
            const nested = findMaxInClauseSize(entry, seen);
            if (nested > max) max = nested;
        }
    }
    return max;
}

/**
 * Wraps a real SQLite transaction client to enforce SQLite legacy P2029 ceiling (999 bind params per query)
 * on every Prisma delegate call, matching shipped SQLite builds compiled with SQLITE_MAX_VARIABLE_NUMBER=999.
 */
function withPortableBindCeilingGuard(tx: Tx): { guardedTx: Tx; getMaxInClause: () => number } {
    let maxInClause = 0;
    const guardedTx = new Proxy(tx, {
        get(target, prop, receiver) {
            const delegate = Reflect.get(target, prop, receiver);
            if (typeof prop !== "string" || prop.startsWith("_") || prop.startsWith("$") || !delegate || typeof delegate !== "object") {
                return delegate;
            }
            return new Proxy(delegate, {
                get(delTarget, op, delReceiver) {
                    const fn = Reflect.get(delTarget, op, delReceiver);
                    if (typeof fn !== "function") return fn;
                    return (...args: unknown[]) => {
                        const first = args[0] as { where?: unknown } | undefined;
                        if (first && typeof first === "object" && "where" in first) {
                            const size = findMaxInClauseSize(first.where);
                            if (size > maxInClause) maxInClause = size;
                            if (size > SQLITE_LEGACY_MAX_BIND_PARAMS) {
                                throw new Error(`P2029 portable SQLite bind ceiling exceeded on ${String(prop)}.${String(op)}: IN(${size}) > ${SQLITE_LEGACY_MAX_BIND_PARAMS}`);
                            }
                        }
                        return fn.apply(delTarget, args);
                    };
                },
            });
        },
    });
    return { guardedTx, getMaxInClause: () => maxInClause };
}

describe("W36-E Server large-set (>999) portable SQLite P2029 contracts", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w36e-p2029-",
            initAuth: false,
        });
    }, 180_000);

    afterEach(async () => {
        await db.pluginWebhookEndpoint.deleteMany();
        await db.pluginWebhookRoute.deleteMany();
        await db.sessionGrant.deleteMany();
        await db.session.deleteMany();
        await db.teamMembership.deleteMany();
        await db.team.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        await harness?.close();
    });

    it("enforces session external sharing policy across >1,050 audience accounts within <=999 bind params per query", async () => {
        const owner = await db.account.create({
            data: { publicKey: `pk-owner-${randomUUID()}` },
            select: { id: true },
        });
        const team = await db.team.create({
            data: { name: "Large Team", externalSharingPolicy: "disabled" },
            select: { id: true },
        });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: owner.id, role: "admin", status: "active" },
        });
        const memberCount = 1_050;
        const memberIds = Array.from({ length: memberCount }, (_, i) => `acc-ext-${String(i).padStart(4, "0")}`);
        await db.account.createMany({
            data: memberIds.map((id) => ({ id, publicKey: `pk-${id}` })),
        });
        await db.teamMembership.createMany({
            data: memberIds.map((accountId) => ({ teamId: team.id, accountId, role: "member", status: "active" })),
        });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: "{}", encryptionMode: "plain" },
            select: { id: true },
        });
        await db.sessionGrant.create({
            data: {
                sessionId: session.id,
                principalKind: "team",
                teamId: team.id,
                effectiveAt: new Date(),
                accessLevel: "view",
                createdByAccountId: owner.id,
            },
        });

        const internalResult = await inReadSnapshot((tx) => {
            const { guardedTx } = withPortableBindCeilingGuard(tx);
            return enforceSessionContextExternalSharingPolicyInTx(guardedTx, {
                actorAccountId: owner.id,
                sessionId: session.id,
                primaryTeamId: team.id,
                authentication,
                qualifiedTeamId: team.id,
            });
        });
        expect(internalResult).toBeNull();

        const outsider = await db.account.create({
            data: { publicKey: `pk-outsider-${randomUUID()}` },
            select: { id: true },
        });
        await db.sessionGrant.create({
            data: {
                sessionId: session.id,
                principalKind: "account",
                accountId: outsider.id,
                accessLevel: "view",
                createdByAccountId: owner.id,
            },
        });
        const externalResult = await inReadSnapshot((tx) => {
            const { guardedTx } = withPortableBindCeilingGuard(tx);
            return enforceSessionContextExternalSharingPolicyInTx(guardedTx, {
                actorAccountId: owner.id,
                sessionId: session.id,
                primaryTeamId: team.id,
                authentication,
                qualifiedTeamId: team.id,
            });
        });
        expect(externalResult).toBe("session_access_external_sharing_disabled");
    });

    it("reads account login viability and administration authentication across >1,050 accounts within <=999 bind params per query", async () => {
        const count = 1_050;
        const accountIds = Array.from({ length: count }, (_, i) => `acc-auth-${String(i).padStart(4, "0")}`);
        await db.account.createMany({
            data: accountIds.map((id) => ({ id, publicKey: `pk-${id}` })),
        });

        const viability = await inReadSnapshot((tx) => {
            const { guardedTx } = withPortableBindCeilingGuard(tx);
            return readAccountLoginViabilityFactsByAccountIdAfterProviderRemovalInTx(guardedTx, {
                accountIds,
                env: {},
                excludedProviderId: null,
                identityEligibility: "current",
            });
        });
        expect(viability.size).toBe(count);

        const adminAuth = await inReadSnapshot((tx) => {
            const { guardedTx } = withPortableBindCeilingGuard(tx);
            return readAccountAdministrationAuthenticationByIdInTx(guardedTx, {
                accountIds,
                env: {},
                decisions: [],
            });
        });
        expect(adminAuth.size).toBe(count);
    });

    it("cleans up >1,050 account-scoped plugin webhook endpoints and routes on account deletion within <=999 bind params per query", async () => {
        const owner = await db.account.create({
            data: { publicKey: `pk-wh-${randomUUID()}` },
            select: { id: true },
        });
        const count = 1_050;
        const routes = Array.from({ length: count }, (_, i) => ({
            id: `route-${String(i).padStart(4, "0")}`,
            opaqueRouteId: `opaque-${String(i).padStart(4, "0")}`,
            verifierKind: "github_hmac_sha256_v1",
            routingKind: "accountEndpoint",
        }));
        await db.pluginWebhookRoute.createMany({ data: routes });
        const endpoints = Array.from({ length: count }, (_, i) => ({
            id: `ep-${String(i).padStart(4, "0")}`,
            accountId: owner.id,
            routeId: routes[i]!.id,
            routingKind: "accountEndpoint",
        }));
        await db.pluginWebhookEndpoint.createMany({ data: endpoints });

        const result = await inTx((tx) => {
            const { guardedTx } = withPortableBindCeilingGuard(tx);
            return cleanupPluginWebhooksForAccountDeletionTxV1(guardedTx, { accountId: owner.id });
        });
        expect(result.accountEndpointsDeleted).toBe(count);
        expect(result.accountRoutesDeleted).toBe(count);
    });
});
