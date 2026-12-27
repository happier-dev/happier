import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from "@happier-dev/protocol/plans/happierCloudPlansCatalog";

import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { writeProviderPlanCandidatesInTx } from "@/app/billing/providerPlanCandidates";
import { HomeBillingPersonGetResultV1Schema } from "@happier-dev/protocol/home/governance";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { listHomeBillingPeopleInTx, readHomeBillingPersonInTx } from "./homeGovernanceService";

let harness: LightSqliteHarness;

beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: "happier-home-billing-people-",
        initAuth: false,
        initEncrypt: false,
        initFiles: false,
    });
    await db.account.createMany({ data: [
        { id: "owner", publicKey: "billing-owner", homeRole: "owner", name: "Owner" },
        { id: "admin", publicKey: "billing-admin", homeRole: "admin", plan: "pro", planSource: "polar", name: "Admin" },
        { id: "pro-a", publicKey: "billing-pro-a", plan: "pro", planSource: "manual", name: "Alpha" },
        { id: "pro-b", publicKey: "billing-pro-b", plan: "pro", planSource: "manual", name: "Beta" },
        { id: "free", publicKey: "billing-free", plan: "free", name: "Gamma" },
    ] });
});
afterAll(async () => { if (harness) await harness.close(); });

describe("Home billing People", () => {
    it("reports the paid Polar interval on the person's verified payer row", async () => {
        const now = new Date("2026-12-06T12:00:00.000Z");
        const endsAt = new Date("2027-12-06T12:00:00.000Z");
        const env = { ...process.env, HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
        const payer = await db.account.create({ data: {
            publicKey: "billing-yearly-payer", plan: "plus", planSource: "polar", planEndsAt: endsAt, planRenews: true,
        } });
        await inTx(tx => writeProviderPlanCandidatesInTx(tx, payer.id, [
            { planId: "plus", source: "polar", interval: "year", endsAt, renews: true, voiceBillingBlocked: false },
        ]));
        const person = await inReadSnapshot(tx => readHomeBillingPersonInTx(tx, {
            actorAccountId: "owner", accountId: payer.id, env, now,
        }));
        expect(person.status).toBe("ok");
        if (person.status !== "ok") throw new Error("owner read refused");
        expect(HomeBillingPersonGetResultV1Schema.parse(person.result).providerPlans)
            .toEqual([{ planId: "plus", source: "polar", endsAt: endsAt.getTime(), renews: true, interval: "year" }]);
        await db.account.delete({ where: { id: payer.id } });
    });

    it("applies plan and source before the cursor and refuses an administrator", async () => {
        const env = { ...process.env, HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
        const now = new Date("2026-12-06T12:00:00.000Z");
        const first = await inReadSnapshot((tx) => listHomeBillingPeopleInTx(tx, {
            actorAccountId: "owner", filter: { planId: "pro", source: "manual" }, limit: 1, env, now,
        }));
        expect(first).toMatchObject({ status: "ok", result: { items: [{ accountId: "pro-a" }] } });
        if (first.status !== "ok") throw new Error("owner listing refused");
        expect(first.result.nextCursor).not.toBeNull();
        const next = await inReadSnapshot((tx) => listHomeBillingPeopleInTx(tx, {
            actorAccountId: "owner", filter: { planId: "pro", source: "manual" },
            cursor: first.result.nextCursor, limit: 1, env, now,
        }));
        expect(next).toMatchObject({ status: "ok", result: { items: [{ accountId: "pro-b" }], nextCursor: null } });
        expect(await inReadSnapshot((tx) => listHomeBillingPeopleInTx(tx, {
            actorAccountId: "admin", filter: { planId: "pro" }, env, now,
        }))).toEqual({ status: "rejected", code: "home_governance_forbidden" });
    });

    it("filters for the configured Free plan without including base-tier Accounts", async () => {
        const catalog = HAPPIER_CLOUD_PLANS_CONFIG_V1;
        const config = {
            ...catalog,
            plans: [...catalog.plans, { id: "free", name: "Free", prices: [], limits: catalog.plans[0]!.limits }],
        };
        const env = { ...process.env, HAPPIER_PLANS__CONFIG: JSON.stringify(config) };
        const now = new Date("2026-12-06T12:00:00.000Z");
        const page = await inReadSnapshot((tx) => listHomeBillingPeopleInTx(tx, {
            actorAccountId: "owner", filter: { planId: "free" }, env, now,
        }));
        expect(page).toMatchObject({ status: "ok", result: { nextCursor: null, items: [
            { accountId: "free", planId: "free" },
        ] } });
    });

    it("finds sandbox purchases under their corresponding store filters", async () => {
        await db.account.createMany({ data: [
            { id: "store-apple", publicKey: "billing-store-apple", plan: "pro", planSource: "app_store_sandbox" },
            { id: "store-play", publicKey: "billing-store-play", plan: "pro", planSource: "play_sandbox" },
        ] });
        const env = { ...process.env, HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
        const now = new Date("2026-12-06T12:00:00.000Z");
        for (const [source, accountId] of [["app_store", "store-apple"], ["play", "store-play"]]) {
            const page = await inReadSnapshot((tx) => listHomeBillingPeopleInTx(tx, {
                actorAccountId: "owner", filter: { source }, env, now,
            }));
            expect(page).toMatchObject({ status: "ok", result: { items: [{ accountId }], nextCursor: null } });
        }
    });

    it("names each person and projects only the asked page of people", async () => {
        const env = { ...process.env, HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
        const now = new Date("2026-12-06T12:00:00.000Z");
        const page = await inReadSnapshot((tx) => listHomeBillingPeopleInTx(tx, {
            actorAccountId: "owner", filter: { accountIds: ["free", "admin", "missing"] }, env, now,
        }));
        expect(page).toMatchObject({ status: "ok", result: { nextCursor: null, items: [
            { accountId: "admin", planId: "pro", source: "polar", homeRole: "admin", status: "active",
                profile: { name: "Admin" } },
            { accountId: "free", planId: null, source: null, homeRole: "member", status: "active",
                profile: { name: "Gamma" } },
        ] } });
        if (page.status !== "ok") throw new Error("owner listing refused");
        expect(page.result.items).toHaveLength(2);
    });
});
