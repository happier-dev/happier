import { PlanDefinitionV1Schema, SupporterKindV1Schema, SupporterOfferV1Schema, type AccountPlanResponseV1 } from "@happier-dev/protocol";

import { readPolarConfig } from "@/app/billing/polarClient";
import { readRevenueCatConfig } from "@/app/billing/revenueCatClient";
import { ACTIVE_FINANCIAL_SUPPORTER, readNextSupporterNumberInTx } from "@/app/billing/supporterRecords";
import { countAccountPinsInTx } from "@/app/session/organization/sessionPinLimit";
import { CONTRIBUTOR_PASS_SELECT, toContributorPass } from "@/app/supporter/contributorRecords";
import { readDiscordConfig } from "@/app/supporter/supporterDiscord";
import { readWalletConfig } from "@/app/supporter/wallet/walletConfig";
import type { Tx } from "@/storage/inTx";

import { resolveAccountPlan, resolveLimitTable, UNLIMITED_ACCOUNT_LIMITS } from "./accountLimits";
import { defaultSupporterOffer, PUBLIC_SUPPORTER_PORTAL_URL } from "./plansConfig";

export type PlanDisplayBits = Readonly<{ plans: boolean; supporter: boolean }>;

/**
 * Builds `GET /v1/account/plan` with one Account read, one pin count, and one read per grant.
 * Billing servers also preview the next number when no active financial number is shown.
 * Plan and Supporter offers follow their display bits. The Supporter offer falls back to public defaults.
 */
export async function readAccountPlanInTx(tx: Tx, params: Readonly<{
    accountId: string;
    env: NodeJS.ProcessEnv;
    bits: PlanDisplayBits;
    now?: Date;
}>): Promise<AccountPlanResponseV1 | null> {
    const now = params.now ?? new Date();
    const [account, pinnedSessions, record, contributor] = await Promise.all([
        tx.account.findUnique({
            where: { id: params.accountId },
            select: { plan: true, planSource: true, planEndsAt: true, planRenews: true, supporterRing: true },
        }),
        countAccountPinsInTx(tx, params.accountId),
        tx.supporterRecord.findUnique({
            where: { accountId: params.accountId, AND: ACTIVE_FINANCIAL_SUPPORTER },
            select: { number: true, kind: true, grantedAt: true, recurringSince: true },
        }),
        tx.contributorRecord.findUnique({
            where: { accountId: params.accountId },
            select: CONTRIBUTOR_PASS_SELECT,
        }),
    ]);
    if (!account) return null;

    const table = resolveLimitTable(params.env);
    const resolved = resolveAccountPlan({ account, table, now });
    const endsAt = account.planEndsAt?.getTime() ?? null;
    const config = table.ok ? table.config : null;
    const billingReference = readPolarConfig(params.env) || readRevenueCatConfig(params.env) ? "account" : "supporter_code";
    const publicSupporterCheckout = billingReference === "supporter_code" && !config?.supporter;
    const supporterOffer = params.bits.supporter
        ? config?.supporter ?? defaultSupporterOffer(publicSupporterCheckout)
        : null;
    const wallet = readWalletConfig(params.env);

    return {
        plan: resolved.plan
            ? {
                id: resolved.plan.id,
                name: resolved.plan.name,
                via: "account",
                source: account.planSource === "app_store_sandbox" ? "app_store"
                    : account.planSource === "play_sandbox" ? "play" : account.planSource,
                endsAt,
                renews: account.planRenews,
                graceEndsAt: resolved.graceEndsAt?.getTime() ?? null,
                overdue: account.planRenews && endsAt !== null && endsAt < now.getTime(),
            }
            : null,
        limits: table.ok ? resolved.limits : UNLIMITED_ACCOUNT_LIMITS,
        usage: { pinnedSessions, artifactStorageBytes: null },
        supporter: {
            active: record !== null,
            since: record?.grantedAt?.getTime() ?? null,
            number: record?.number ?? null,
            recurringSince: record?.recurringSince?.getTime() ?? null,
        },
        ...(billingReference === "account" && record?.number == null && {
            nextSupporterNumber: await readNextSupporterNumberInTx(tx),
        }),
        supporterRing: account.supporterRing,
        contributor: contributor ? toContributorPass(contributor) : null,
        supporterKind: SupporterKindV1Schema.safeParse(record?.kind).data ?? null,
        discordAvailable: readDiscordConfig(params.env) !== null,
        walletAvailable: { apple: wallet.apple !== null, google: wallet.google !== null },
        offers: {
            baseLimits: params.bits.plans && table.ok ? table.base : null,
            graceDays: table.ok ? table.graceDays : 0,
            plans: params.bits.plans ? (config?.plans ?? []).map((plan) => PlanDefinitionV1Schema.parse(plan)) : [],
            teams: null,
            supporter: supporterOffer ? SupporterOfferV1Schema.parse(supporterOffer) : null,
            portalUrl: config?.portalUrl ?? (supporterOffer && publicSupporterCheckout ? PUBLIC_SUPPORTER_PORTAL_URL : null),
            billingReference,
        },
    };
}
