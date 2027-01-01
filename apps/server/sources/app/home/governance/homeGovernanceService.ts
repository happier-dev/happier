import { isServerFeatureEnabledForHome, isServerFeatureEnabledForRequest } from "@/app/features/catalog/serverFeatureGate";
import { isDeepStrictEqual } from "node:util";

import type { HomeSessionDefaultsProjectionV1 } from '@happier-dev/protocol/home/governance/projection';
import { decodeKeysetCursorV1, encodeKeysetCursorV1, readKeysetCursorIdV1, readKeysetCursorTextV1 } from '@happier-dev/protocol/pagination/keysetCursorV1';
import { HOME_ACCOUNT_DETAIL_RECENT_EVENTS_LIMIT_V1, HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1, HOME_ACCOUNT_PAGE_LIMIT_MAX_V1, isActiveHomeAccountStatus, type HomeAccountDetailV1, type HomeAccountListResultV1, type HomeBillingPeopleListResultV1, type HomeBillingBulkPreviewResultV1, type HomeAccountPickerRowV1, type HomeAccountRowV1, type HomeAccountSearchScopeV1, type HomeAuthenticationPolicyReadV1, type HomeBillingPlanCancelInputV1, type HomeBillingPlanCancelResultV1, type HomeBillingPlanSetInputV1, type HomeRoleV1 } from '@happier-dev/protocol/home/governance';
import { normalizeVerifiedEmail } from '@happier-dev/protocol/auth/verifiedEmail';
import { readServerConfig } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { HomeBillingQueueIssueV1Schema, homeBillingIssueResyncs, isHomeBillingEvidenceIssue, type HomeBillingQueueCountsV1, type HomeBillingQueueIssueV1, type HomeBillingQueueListResultV1 } from '@happier-dev/protocol/home/governance';
import { type HomeAuthenticationPolicyProjectionV1, type HomeAuthenticationOptionsV1, type HomeGovernancePolicyProjectionV1, type HomeGovernanceProjectionV1, type HomeGovernanceEligibilityV1, type HomeIdentityDeploymentServicesV1 } from '@happier-dev/protocol/home/governance/projection';

import { deploymentAllowsPrivateIdentityNetwork } from "@/app/auth/providers/managed/managedIdentityNetworkPolicy";
import { resolveDeploymentTeamProviderKinds } from "@/app/auth/providers/teamProviderDeploymentCeiling";
import { resolveEffectiveHomeAuthMethodsInTx } from "@/app/auth/methods/effectiveHomeAuthMethods";
import {
    readAccountAdministrationAuthenticationByIdInTx,
    type AccountAdministrationAuthenticationProjection,
} from "@/app/auth/methods/effectiveAccountLoginMethods";
import { resolveAllowedAccountProvisionModes, resolveRecommendedAccountProvisionMode } from "@/app/auth/methods/accountProvisionModes";
import { resolveWorkosPlatformRuntimeMetadata } from "@/app/integrations/workos/workosPlatform";
import { resolveAuthProviderInstancesFromEnv } from "@/app/auth/providers/oidc/oidcProviderConfig";
import { buildAccountPersonSearchFilter } from "@/app/account/accountTextPrefixFilter";
import {
    ACCOUNT_DISPLAY_PROFILE_SELECT,
    projectAccountDisplayProfileV1,
    resolveAccountDisplayLabelV1,
    type AccountDisplayProfileRow,
} from "@/app/account/profile/accountDisplayProfile";
import { markAccountChanged } from "@/app/changes/markAccountChanged";
import {
    qualifyTeamOperationAuthenticationInTx,
    resolveTeamActorContextInTx,
    type TeamOperationAuthenticationContext,
} from "@/app/teams/actorContext";
import {
    assertTeamOwnershipAllowsAccountErasureInTx,
    readTeamOwnershipErasureDecisionsInTx,
} from "@/app/teams/memberships/erasurePrecondition";
import { afterTx, inTx, type Tx } from "@/storage/inTx";
import { publishHomeWorkerWake } from "@/app/workers/homeWorkerWake";
import { getDbProviderFromEnv, prismaRuntime } from "@/storage/prisma";
import { applyUsageGrantInTx, applyUsageGrantsInTx, publishUsageGrantChangesInTx, readUsageResetRequestInTx, usageResetRequestId, RESETTABLE_USAGE_METRICS, USAGE_GRANT_BATCH_OWNER_CHUNK_SIZE, type ResettableUsageMetric } from "@/app/plans/usageGrants";
import { readAccountEntitlementPageInTx, readHostedAccountLimitsInTx } from "@/app/plans/accountPlanEntitlement";
import { countEligibleBulkQuotaRecipientsInTx, readAccountEntitlementSqlRowsInTx, readEffectiveAccountPlanPageInTx, readProjectedEffectiveAccountPlanIdInTx } from "@/app/plans/accountEntitlementSql";
import { resolveAccountQuotaOwner } from "@/app/plans/accountQuotaOwner";
import { readAccountQuotaSnapshotInTx } from "@/app/plans/planQuotaSnapshot";
import { formatUtcUsagePeriod, utcUsagePeriodExpiresAt } from "@/app/plans/hostedUsageBucket";
import { adjustPrepaidCreditsInTx, readPrepaidBalanceInTx, type PrepaidCreditMeter } from "@/app/plans/creditLedgerFacade";
import { activePlanGrantWhere, readActivePlanGrantInTx, reconcileLocalBillingInTx } from "@/app/billing/reconcileBilling";
import { providerPlanProjectionSelect, readProviderPlanCandidatesInTx } from "@/app/billing/providerPlanCandidates";
import { isLiveProductionStorePlan, pickAccountBillingPlan, pickActiveProviderBillingPlan } from "@/app/billing/billingFacts";
import { readBillingQueueFactsInTx, readBillingQueueIssueFactsInTx } from "@/app/billing/billingQueueFacts";
import { readPlansConfig } from "@/app/plans/plansConfig";
import { resolveLimitTable } from "@/app/plans/accountLimits";

import {
    listHomeAdministrationEventsInTx,
    readHomePolarRefundRetrySubscriptionIdInTx,
    recordHomeAdministrationEventInTx,
} from "@/app/home/audit/homeAdministrationEvents";
import { persistentMachineWhere } from "@/app/machines/machineSelection";
import { SERVER_CONFIG_REGISTRY } from "@/config/serverConfigRegistry";
import { readTeamArtifactCustodyLossInTx } from "@/app/artifacts/artifactTeamCustody";
import { listTeamMembershipsForAccountInTx } from "@/app/teams/memberships/memberAdministration";
import { acquireHomeGovernanceAdmissionInTx, publishHomeGovernanceChangedInTx } from "./governanceChanges";
import {
    HOME_ANONYMOUS_SIGNUP_KEY,
    HOME_AUTH_METHOD_ENABLE_KEYS,
    HOME_AUTH_METHOD_PREREQUISITE_KEYS,
    HOME_STORAGE_POLICY_KEY,
    applyHomeAuthenticationPolicyToEnv,
    homeAuthenticationCeilingEnv,
    readHomeAuthenticationLock,
    readHomeAuthenticationLockEnv,
} from "./homeAuthenticationPolicyEnv";
import { resolveAuthPolicyFromEnv } from "@/app/auth/authPolicy";
import { readEncryptionFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { readHomeGovernancePolicyInTx, type HomeGovernancePolicyRecord } from "./governancePolicy";
import {
    ACTIVE_HOME_OWNER_WHERE,
    assertHomeOwnershipSurvivesTransitionInTx,
    authorizeHomeAccountErasureActorInTx,
    authorizeHomeGovernanceMutationInTx,
    countActiveHomeOwnersInTx,
    readHomeGovernanceAccountInTx,
    resolveHomeAccountMutationCapabilitiesV1,
    resolveHomePublicProfileManagementCapabilityV1,
    resolveHomeCapabilitiesV1,
    resolveHomeGovernanceAuthority,
    type HomeGovernanceAccountFacts,
} from "./homeCapabilities";

function homeGovernanceSqlIdentifier(name: string, provider: ReturnType<typeof getDbProviderFromEnv>) {
    return prismaRuntime.raw(provider === "mysql" ? `\`${name}\`` : `"${name}"`);
}

/** One server-authoritative answer for the empty Personal Home affordance. */
export async function readHomeEmptinessInTx(tx: Tx, input: Readonly<{ actorAccountId: string }>): Promise<
    Readonly<{ status: "ok"; isEmpty: boolean }> | Readonly<{ status: "forbidden" }>
> {
    const actor = await authorizeHomeAccountErasureActorInTx(tx, input.actorAccountId);
    if (actor.status === "rejected") return { status: "forbidden" };
    // Invitations belong to Teams, so an existing Team already makes the Home
    // nonempty regardless of whether its invitations are pending or accepted.
    const provider = getDbProviderFromEnv(process.env, "postgres");
    const identifier = (name: string) => homeGovernanceSqlIdentifier(name, provider);
    const [presence] = await tx.$queryRaw<readonly Readonly<{
        has_session: boolean | number | bigint;
        has_other_account: boolean | number | bigint;
        has_team: boolean | number | bigint;
    }>[]>(prismaRuntime.sql`
        SELECT EXISTS (SELECT 1 FROM ${identifier("Session")}) AS has_session,
            EXISTS (SELECT 1 FROM ${identifier("Account")} WHERE ${identifier("id")} <> ${input.actorAccountId}) AS has_other_account,
            EXISTS (SELECT 1 FROM ${identifier("Team")}) AS has_team
    `);
    return { status: "ok", isEmpty: !presence.has_session && !presence.has_other_account && !presence.has_team };
}

/** Every rejection these services can produce, as the wire already names them. */
export type HomeGovernanceRejectionCode =
    | "home_governance_forbidden"
    | "home_governance_setup_required"
    | "home_account_not_found"
    | "home_account_inactive"
    | "home_owner_transfer_required"
    | "invalid_home_cursor"
    | "home_billing_invalid_meter"
    | "home_billing_invalid_plan"
    | "home_billing_provider_managed"
    | "home_billing_plan_changed"
    | "home_billing_operation_unsupported"
    | "home_billing_provider_unavailable"
    | "home_billing_batch_conflict"
    | "home_billing_quota_unavailable"
    | "home_billing_credit_conflict";

export type HomeGovernanceResult<T> =
    | Readonly<{ status: "ok"; result: T }>
    | Readonly<{ status: "rejected"; code: HomeGovernanceRejectionCode }>;

/** Who a Billing row is about, so the owner's lists name people without a read per row. */
const HOME_BILLING_PERSON_ROW_SELECT = { ...ACCOUNT_DISPLAY_PROFILE_SELECT, homeRole: true, status: true } as const;

function projectHomeBillingPersonV1(row: AccountDisplayProfileRow & Readonly<{
    homeRole: HomeRoleV1; status: HomeAccountRowV1["status"];
}>, supporterEnabled: boolean) {
    return { accountId: row.id, homeRole: row.homeRole, status: row.status, profile: projectAccountDisplayProfileV1(row, supporterEnabled) };
}

type HomeBillingPeopleFilter = Readonly<{ planId?: string; source?: string; nearLimit?: boolean }>;

export async function listHomeBillingPeopleInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    filter: HomeBillingPeopleFilter & Readonly<{ accountIds?: readonly string[] }>;
    cursor?: string | null;
    limit?: number;
    env: NodeJS.ProcessEnv;
    now: Date;
}>): Promise<HomeGovernanceResult<HomeBillingPeopleListResultV1>> {
    const actor = await readHomeGovernanceAccountInTx(tx, input.actorAccountId);
    if (!actor || !resolveHomeGovernanceAuthority(actor).manageHomeSettings) {
        return { status: "rejected", code: "home_governance_forbidden" };
    }
    const limit = input.limit ?? HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1;
    if (limit < 1 || limit > HOME_ACCOUNT_PAGE_LIMIT_MAX_V1) return { status: "rejected", code: "invalid_home_cursor" };
    const queryKey = `home-billing-people:v1:${input.filter.planId ?? ""}:${input.filter.source ?? ""}`
        + (input.filter.nearLimit === true ? ":near" : "")
        + (input.filter.accountIds ? `:ids:${[...input.filter.accountIds].sort().join(",")}` : "");
    const cursor = input.cursor ? decodeKeysetCursorV1(input.cursor, queryKey) : null;
    const afterId = cursor?.status === "ok" && cursor.parts.length === 1
        ? readKeysetCursorIdV1(cursor.parts[0]) : null;
    if (input.cursor && !afterId) return { status: "rejected", code: "invalid_home_cursor" };
    const effective = await readEffectiveAccountPlanPageInTx(tx, {
        ...input.filter, env: input.env, now: input.now, take: limit + 1,
        ...(afterId ? { afterAccountId: afterId } : {}),
    });
    if (!effective.ok) return { status: "rejected", code: "home_billing_quota_unavailable" };
    const page = effective.rows.slice(0, limit);
    const accounts = await tx.account.findMany({ where: { id: { in: page.map(row => row.accountId) } },
        select: HOME_BILLING_PERSON_ROW_SELECT });
    const byId = new Map(accounts.map(row => [row.id, row]));
    const supporterEnabled = accounts.some((row) => row.supporterRing === true)
        && await isServerFeatureEnabledForHome("supporter", { tx });
    const last = page.at(-1);
    return { status: "ok", result: {
        items: page.flatMap((row) => {
            const account = byId.get(row.accountId);
            return account ? [{ ...projectHomeBillingPersonV1(account, supporterEnabled), planId: row.effectivePlanId,
                source: row.effectivePlanSource, planEndsAt: row.effectivePlanEndsAt?.getTime() ?? null }] : [];
        }),
        nextCursor: effective.rows.length > limit && last
            ? encodeKeysetCursorV1({ queryKey, parts: [last.accountId] }) : null,
    } };
}

type HomeBillingQueueSelection = Readonly<{
    env: NodeJS.ProcessEnv;
    now: Date;
    issuesOnly?: boolean;
    issue?: HomeBillingQueueIssueV1;
}>;

type HomeBillingQueueIssueFacts = Awaited<ReturnType<typeof readBillingQueueIssueFactsInTx>>;

async function readHomeBillingQueuePageInTx(tx: Tx, input: HomeBillingQueueSelection & Readonly<{
    limit: number;
    afterAccountId?: string;
}>, prefetchedIssueFacts?: readonly HomeBillingQueueIssueFacts[number][]) {
    const { issue } = input;
    const pageInput = { env: input.env, now: input.now, take: input.limit + 1,
        ...(input.afterAccountId ? { afterAccountId: input.afterAccountId } : {}) };
    const evidenceIssue = issue && isHomeBillingEvidenceIssue(issue) ? issue : undefined;
    const entitlementIssue = issue && !isHomeBillingEvidenceIssue(issue) ? issue : undefined;
    const issueFacts = prefetchedIssueFacts ?? (evidenceIssue || (input.issuesOnly && !issue)
        ? await readBillingQueueIssueFactsInTx(tx, { ...pageInput, selection: evidenceIssue }) : undefined);
    const issueAccountIds = issueFacts?.map(fact => fact.accountId) ?? [];
    const page = await readAccountEntitlementPageInTx(tx, {
        ...pageInput, includeNearLimit: true,
        ...(evidenceIssue ? { accountIds: issueAccountIds }
            : entitlementIssue || input.issuesOnly ? { billingQueueIssueAccountIds: issueAccountIds, billingQueueEntitlementIssue: entitlementIssue }
                : {}),
    });
    const items = page.slice(0, input.limit);
    const accountIds = items.map(item => item.accountId);
    const factsById = new Map(issueFacts?.map(fact => [fact.accountId, fact]));
    const remainingFacts = await readBillingQueueFactsInTx(tx, { accountIds: accountIds.filter(id => !factsById.has(id)) });
    for (const fact of remainingFacts) factsById.set(fact.accountId, fact);
    return {
        items: items.flatMap((item) => {
            const fact = factsById.get(item.accountId);
            if (!fact) return [];
            return [{
                accountId: item.accountId,
                provider: fact.provider,
                vault: fact.vault,
                graceEndsAt: item.graceEndsAt?.getTime() ?? null,
                issueReasons: [
                    ...fact.issueReasons,
                    ...(item.inGrace ? ["grace" as const] : []),
                    ...(item.nearLimit ? ["near_limit" as const] : []),
                    ...(!item.planConfigAvailable ? ["quota_unavailable" as const] : []),
                ],
                planId: item.effectivePlanId,
                source: item.effectivePlanSource,
            }];
        }),
        nextAfterId: page.length > input.limit ? items.at(-1)?.accountId : undefined,
    };
}

type HomeBillingQueuePage = Awaited<ReturnType<typeof readHomeBillingQueuePageInTx>>;

async function countHomeBillingQueueInTx(tx: Tx, input: Pick<HomeBillingQueueSelection, "env" | "now"> & Readonly<{
    firstPageLimit?: number;
}>): Promise<Readonly<{ counts: HomeBillingQueueCountsV1; firstPage?: HomeBillingQueuePage }>> {
    const byIssue = Object.fromEntries(HomeBillingQueueIssueV1Schema.options.map(issue => [issue, 0])) as HomeBillingQueueCountsV1["byIssue"];
    let all = 0;
    let resyncable = 0;
    let afterAccountId: string | undefined;
    let firstPage: HomeBillingQueuePage | undefined;
    const limit = HOME_ACCOUNT_PAGE_LIMIT_MAX_V1;
    let pendingEvidence: HomeBillingQueueIssueFacts = [];
    let evidenceExhausted = false;
    do {
        // Entitlement issues can fill a page before the next billing evidence row.
        // Keep the unconsumed evidence in this snapshot instead of scanning it again.
        const missingEvidence = limit + 1 - pendingEvidence.length;
        if (missingEvidence > 0 && !evidenceExhausted) {
            const evidence = await readBillingQueueIssueFactsInTx(tx, {
                take: missingEvidence,
                afterAccountId: pendingEvidence.at(-1)?.accountId,
            });
            pendingEvidence.push(...evidence);
            evidenceExhausted = evidence.length < missingEvidence;
        }
        const page = await readHomeBillingQueuePageInTx(tx, {
            env: input.env, now: input.now, issuesOnly: true, limit, afterAccountId,
        }, pendingEvidence);
        if (firstPage === undefined && input.firstPageLimit !== undefined) {
            const items = page.items.slice(0, input.firstPageLimit);
            const hasMore = page.items.length > input.firstPageLimit || page.nextAfterId !== undefined;
            firstPage = { items, nextAfterId: hasMore ? items.at(-1)?.accountId : undefined };
        }
        for (const item of page.items) {
            all++;
            for (const issue of item.issueReasons) byIssue[issue]++;
            if (item.issueReasons.some(homeBillingIssueResyncs)) resyncable++;
        }
        // A full evidence lookahead has one more row than the merged page can consume.
        // Its last row is therefore still available as the cursor until evidence is exhausted.
        const consumedAccountIds = new Set(page.items.map(item => item.accountId));
        pendingEvidence = pendingEvidence.filter(fact => !consumedAccountIds.has(fact.accountId));
        afterAccountId = page.nextAfterId;
    } while (afterAccountId !== undefined);
    return { counts: { all, byIssue, resyncable }, ...(firstPage ? { firstPage } : {}) };
}

/** Counts are opt-in and span all issues. Only returned rows need display profiles. */
export async function listHomeBillingQueueInTx(tx: Tx, input: HomeBillingQueueSelection & Readonly<{
    actorAccountId: string;
    cursor?: string | null;
    limit?: number;
    includeCounts?: boolean;
}>): Promise<HomeGovernanceResult<HomeBillingQueueListResultV1>> {
    const actor = await readHomeGovernanceAccountInTx(tx, input.actorAccountId);
    if (!actor || !resolveHomeGovernanceAuthority(actor).manageHomeSettings) {
        return { status: "rejected", code: "home_governance_forbidden" } as const;
    }
    const limit = input.limit ?? HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1;
    if (limit < 1 || limit > HOME_ACCOUNT_PAGE_LIMIT_MAX_V1) {
        return { status: "rejected", code: "invalid_home_cursor" } as const;
    }
    const queryKey = `home-billing-queue:v1:${input.issuesOnly === true || Boolean(input.issue)}`
        + (input.issue ? `:${input.issue}` : "");
    const cursor = input.cursor ? decodeKeysetCursorV1(input.cursor, queryKey) : null;
    const afterId = cursor?.status === "ok" && cursor.parts.length === 1
        ? readKeysetCursorIdV1(cursor.parts[0]) : null;
    if (input.cursor && !afterId) return { status: "rejected", code: "invalid_home_cursor" } as const;
    const reuseCountFirstPage = Boolean(input.includeCounts && !afterId && input.issuesOnly && !input.issue);
    const counted = reuseCountFirstPage
        ? await countHomeBillingQueueInTx(tx, { env: input.env, now: input.now, firstPageLimit: limit })
        : undefined;
    const page = counted?.firstPage ?? await readHomeBillingQueuePageInTx(tx, {
        ...input, limit, ...(afterId ? { afterAccountId: afterId } : {}),
    });
    const accounts = page.items.length === 0 ? [] : await tx.account.findMany({
        where: { id: { in: page.items.map(item => item.accountId) } }, select: HOME_BILLING_PERSON_ROW_SELECT,
    });
    const byId = new Map(accounts.map(row => [row.id, row]));
    const supporterEnabled = accounts.some((row) => row.supporterRing === true)
        && await isServerFeatureEnabledForHome("supporter", { tx });
    const counts = counted?.counts ?? (input.includeCounts ? (await countHomeBillingQueueInTx(tx, input)).counts : undefined);
    return { status: "ok", result: {
        items: page.items.flatMap((item) => {
            const account = byId.get(item.accountId);
            return account ? [{ ...projectHomeBillingPersonV1(account, supporterEnabled), ...item }] : [];
        }),
        nextCursor: page.nextAfterId ? encodeKeysetCursorV1({ queryKey, parts: [page.nextAfterId] }) : null,
        ...(counts ? { counts } : {}),
    } } as const;
}

/** Payer facts are disclosed only from the Billing owner's verified persisted candidates. */
export async function readHomeBillingPersonInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    accountId: string;
    env: NodeJS.ProcessEnv;
    now: Date;
}>) {
    const actor = await readHomeGovernanceAccountInTx(tx, input.actorAccountId);
    if (!actor || !resolveHomeGovernanceAuthority(actor).manageHomeSettings) {
        return { status: "rejected", code: "home_governance_forbidden" } as const;
    }
    const table = resolveLimitTable(input.env, input.now);
    if (!table.ok) return { status: "rejected", code: "home_billing_quota_unavailable" } as const;
    const [account] = await readAccountEntitlementSqlRowsInTx(tx, { table, now: input.now, accountId: input.accountId, take: 1 });
    if (!account) return { status: "rejected", code: "home_account_not_found" } as const;
    const provider = await readProviderPlanCandidatesInTx(tx, account.accountId, input.now, account);
    const manualGrant = await readActivePlanGrantInTx(tx, account.accountId, table.planOrder, input.now);
    const quota = await readAccountQuotaSnapshotInTx(tx, { accountId: account.accountId, env: input.env, now: input.now });
    const providerAfterGrant = manualGrant && provider.verified
        ? pickActiveProviderBillingPlan(provider.candidates, table.planOrder, input.now)
        : null;
    const polar = provider.candidates.find(candidate => candidate.source === 'polar');
    const polarCancellationPlans = provider.verified && polar && account.effectivePlanSource === 'polar' ? await (async () => {
        const remaining = provider.candidates.filter(candidate => candidate !== polar);
        const project = async (now: Date, grant: typeof manualGrant) => {
            const personal = pickAccountBillingPlan(remaining, grant, table.planOrder, now);
            return readProjectedEffectiveAccountPlanIdInTx(tx, { table, accountId: account.accountId, now, personal });
        };
        const periodEnd = polar.endsAt;
        const now = await project(input.now, manualGrant);
        const atPeriodEnd = periodEnd
            ? await project(periodEnd, await readActivePlanGrantInTx(tx, account.accountId, table.planOrder, periodEnd))
            : undefined;
        return { now, ...(atPeriodEnd !== undefined ? { periodEnd: atPeriodEnd } : {}) };
    })() : undefined;
    const polarSubscriptionId = polar?.subscriptionId;
    const retrySubscriptionId = await readHomePolarRefundRetrySubscriptionIdInTx(tx, account.accountId);
    const retrySubscriptionLive = retrySubscriptionId !== undefined && provider.candidates.some(candidate =>
        candidate.source === 'polar' && candidate.subscriptionId === retrySubscriptionId);
    return { status: "ok", result: {
        accountId: account.accountId,
        ...(polarSubscriptionId ? { polarSubscriptionId } : {}),
        ...(retrySubscriptionId && !retrySubscriptionLive ? { polarRefundRetrySubscriptionId: retrySubscriptionId } : {}),
        effective: { planId: account.effectivePlanId, source: account.effectivePlanSource,
            endsAt: account.effectivePlanEndsAt?.getTime() ?? null },
        manualGrant: manualGrant ? {
            grantId: manualGrant.grantId, planId: manualGrant.planId, endsAt: manualGrant.endsAt?.getTime() ?? null,
        } : null,
        ...(providerAfterGrant ? { providerPlanAfterGrantEnds: providerAfterGrant.planId } : {}),
        ...(polarCancellationPlans ? { polarCancellationPlans } : {}),
        providerFactsVerified: provider.verified,
        providerPlans: provider.verified ? provider.candidates.map((candidate) => ({
            planId: candidate.planId, source: candidate.source,
            ...(candidate.interval && { interval: candidate.interval }),
            ...(candidate.renews && candidate.nextInterval && { nextInterval: candidate.nextInterval }),
            ...(candidate.renews && candidate.nextPlan && { nextPlan: candidate.nextPlan }),
            endsAt: candidate.endsAt?.getTime() ?? null, renews: candidate.renews,
        })) : [],
        quota,
    } } as const;
}

export async function authorizeHomeBillingPersonInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; accountId: string;
}>): Promise<HomeGovernanceResult<Readonly<{ accountId: string }>>> {
    const authorization = await authorizeHomeGovernanceMutationInTx(tx, {
        actorAccountId: input.actorAccountId, request: { operation: "manage_home_settings" },
    });
    if (authorization.status === "rejected") return authorization;
    const target = await tx.account.findUnique({ where: { id: input.accountId }, select: { id: true } });
    return target
        ? { status: "ok", result: { accountId: target.id } }
        : { status: "rejected", code: "home_account_not_found" };
}

function isResettableUsageMetric(meter: string): meter is ResettableUsageMetric {
    return (RESETTABLE_USAGE_METRICS as readonly string[]).includes(meter);
}

export async function previewHomeBillingBulkInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    filter: HomeBillingPeopleFilter;
    meter: string;
    env: NodeJS.ProcessEnv;
    now: Date;
}>): Promise<HomeGovernanceResult<HomeBillingBulkPreviewResultV1>> {
    const actor = await readHomeGovernanceAccountInTx(tx, input.actorAccountId);
    if (!actor || !resolveHomeGovernanceAuthority(actor).manageHomeSettings) {
        return { status: "rejected", code: "home_governance_forbidden" };
    }
    if (!isResettableUsageMetric(input.meter)) {
        return { status: "rejected", code: "home_billing_invalid_meter" };
    }
    const matches = await countEligibleBulkQuotaRecipientsInTx(tx, { ...input.filter, env: input.env, now: input.now });
    if (!matches.ok) return { status: "rejected", code: "home_billing_quota_unavailable" };
    const batches = await tx.usageGrantBatch.findMany({
        where: {
            issuedByAccountId: input.actorAccountId,
            meter: input.meter,
            status: "running",
            createdAt: {
                gte: new Date(`${formatUtcUsagePeriod(input.now)}-01T00:00:00Z`),
                lt: utcUsagePeriodExpiresAt(input.now),
            },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true, amount: true, selection: true },
    });
    for (const { id, amount, selection } of batches) {
        if (!selection || typeof selection !== "object" || Array.isArray(selection)
            || !("filter" in selection) || !isDeepStrictEqual(selection.filter, input.filter)) continue;
        const note = "note" in selection ? selection.note : undefined;
        if (note !== undefined && typeof note !== "string") continue;
        return { status: "ok", result: {
            matchCount: matches.count,
            unfinished: { batchId: id, amount, ...(note === undefined ? {} : { note }) },
        } };
    }
    return { status: "ok", result: { matchCount: matches.count } };
}

/** A persisted cursor lets a retry continue the same whole-filter grant batch. */
export async function applyHomeBillingBulk(input: Readonly<{
    actorAccountId: string;
    filter: HomeBillingPeopleFilter;
    meter: string;
    amount: number;
    note?: string;
    batchId: string;
    env: NodeJS.ProcessEnv;
    now: Date;
}>): Promise<HomeGovernanceResult<Readonly<{ batchId: string; affectedCount: number }>>> {
    const selection = { filter: input.filter, ...(input.note === undefined ? {} : { note: input.note }) };
    const admitted = await inTx(async (tx) => {
        const actor = await readHomeGovernanceAccountInTx(tx, input.actorAccountId);
        if (!actor || !resolveHomeGovernanceAuthority(actor).manageHomeSettings) {
            return { status: "rejected", code: "home_governance_forbidden" } as const;
        }
        if (!isResettableUsageMetric(input.meter)) {
            return { status: "rejected", code: "home_billing_invalid_meter" } as const;
        }
        const existing = await tx.usageGrantBatch.findUnique({ where: { id: input.batchId } });
        if (existing && (existing.issuedByAccountId !== input.actorAccountId
            || existing.meter !== input.meter || existing.amount !== input.amount
            || !isDeepStrictEqual(existing.selection, selection))) {
            return { status: "rejected", code: "home_billing_batch_conflict" } as const;
        }
        if (!existing) {
            const matches = await countEligibleBulkQuotaRecipientsInTx(tx, { ...input.filter, env: input.env, now: input.now });
            if (!matches.ok) return { status: "rejected", code: "home_billing_quota_unavailable" } as const;
        }
        const batch = existing ?? await tx.usageGrantBatch.create({ data: {
            id: input.batchId,
            meter: input.meter, amount: input.amount, status: "running",
            selection, issuedByAccountId: input.actorAccountId, createdAt: input.now,
        } });
        return { status: "ok", batch, meter: input.meter } as const;
    });
    if (admitted.status === "rejected") return admitted;
    const { id: batchId, createdAt: admittedAt } = admitted.batch;
    let cursor = admitted.batch.cursor;
    let completed = admitted.batch.status === "completed";
    while (true) {
        const currentCursor: string | null = cursor;
        const step = await inTx(async (tx) => {
            if (completed) {
                return { status: "done", affectedCount: await tx.usageGrant.count({ where: { batchId } }) } as const;
            }
            const rows = await readAccountEntitlementPageInTx(tx, {
                ...input.filter, env: input.env, now: admittedAt, take: USAGE_GRANT_BATCH_OWNER_CHUNK_SIZE,
                ...(currentCursor ? { afterAccountId: currentCursor } : {}),
            });
            if (rows.some((row) => !row.planConfigAvailable)) {
                return { status: "rejected", code: "home_billing_quota_unavailable" } as const;
            }
            const nextCursor = rows.at(-1)?.accountId ?? currentCursor;
            const isLastPage = rows.length < USAGE_GRANT_BATCH_OWNER_CHUNK_SIZE;
            // Advance from the admitted or last committed cursor. Only a competing retry needs a fresh batch read.
            const advanced = await tx.usageGrantBatch.updateMany({ where: { id: batchId, cursor: currentCursor, status: "running" },
                data: { cursor: nextCursor, ...(isLastPage ? { status: "completed", completedAt: input.now } : {}) } });
            if (advanced.count === 0) {
                const batch = await tx.usageGrantBatch.findUniqueOrThrow({ where: { id: batchId }, select: { cursor: true, status: true } });
                return { status: "next", cursor: batch.cursor, completed: batch.status === "completed" } as const;
            }
            const accountOwnerIds = new Set<string>();
            const teamOwnerIds = new Set<string>();
            for (const row of rows) {
                const owner = resolveAccountQuotaOwner(row.accountId, row.ownerKind === 'team' ? row.ownerId : null,
                    admitted.meter);
                (owner.ownerKind === 'team' ? teamOwnerIds : accountOwnerIds).add(owner.ownerId);
            }
            const granted = await applyUsageGrantsInTx(tx, {
                owners: [
                    ...[...accountOwnerIds].map((ownerId) => ({ ownerKind: "account" as const, ownerId })),
                    ...[...teamOwnerIds].map((ownerId) => ({ ownerKind: "team" as const, ownerId })),
                ], meter: admitted.meter,
                amount: input.amount, now: admittedAt, batchId,
            });
            await publishUsageGrantChangesInTx(tx, granted);
            if (!isLastPage) return { status: "next", cursor: nextCursor, completed: false } as const;
            const affectedCount = await tx.usageGrant.count({ where: { batchId } });
            await recordHomeAdministrationEventInTx(tx, {
                actor: { kind: "account", accountId: input.actorAccountId }, target: null,
                detail: { action: "billing.bulk.apply", summary: {
                    meter: input.meter, amount: input.amount, affectedCount, note: input.note,
                } },
            });
            return { status: "done", affectedCount } as const;
        });
        if (step.status === "rejected") return step;
        if (step.status === "done") return { status: "ok", result: { batchId, affectedCount: step.affectedCount } };
        cursor = step.cursor;
        completed = step.completed;
    }
}

/** One owner-authorized reset and one audit event commit together. */
export async function grantHomeBillingResetInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    accountId: string;
    meter: string;
    amount: number;
    reason?: string;
    key?: string;
    env: NodeJS.ProcessEnv;
    now: Date;
}>): Promise<HomeGovernanceResult<Readonly<{ grantId: string; expiresAt: number }>>> {
    const actor = await readHomeGovernanceAccountInTx(tx, input.actorAccountId);
    if (!actor || !resolveHomeGovernanceAuthority(actor).manageHomeSettings) {
        return { status: "rejected", code: "home_governance_forbidden" };
    }
    if (!isResettableUsageMetric(input.meter)) {
        return { status: "rejected", code: "home_billing_invalid_meter" };
    }
    const target = await tx.account.findUnique({ where: { id: input.accountId }, select: { id: true } });
    if (!target) return { status: "rejected", code: "home_account_not_found" };
    const requestId = usageResetRequestId('grant', input.actorAccountId, target.id, input.key);
    if (requestId !== undefined) {
        const replay = await readUsageResetRequestInTx(tx, requestId);
        if (replay) return { status: "ok", result: { grantId: replay.id, expiresAt: replay.expiresAt!.getTime() } };
    }
    const limits = await readHostedAccountLimitsInTx(tx, target.id, input.env, input.now, { includeVoiceBilling: false });
    if (!limits.ok) return { status: "rejected", code: "home_billing_quota_unavailable" };
    const owner = resolveAccountQuotaOwner(target.id, limits.teamPool?.teamId ?? null, input.meter);
    const grant = await applyUsageGrantInTx(tx, {
        ...owner,
        meter: input.meter, amount: input.amount, now: input.now, requestId,
    });
    await recordHomeAdministrationEventInTx(tx, {
        actor: { kind: "account", accountId: input.actorAccountId },
        target: { kind: "account", id: target.id },
        detail: { action: "billing.reset.grant", summary: {
            meter: input.meter, amount: input.amount, reason: input.reason,
        } },
    });
    return { status: "ok", result: { grantId: grant.id, expiresAt: grant.expiresAt!.getTime() } };
}

/** Admit the Polar change or apply a local grant and its effective billing state in one transaction. */
export async function prepareHomeBillingPlanSetInTx(tx: Tx, input: HomeBillingPlanSetInputV1 & Readonly<{
    actorAccountId: string;
    env: NodeJS.ProcessEnv;
    now: Date;
}>): Promise<HomeGovernanceResult<Readonly<{ kind: "grant"; grantId: string; providerRecoveryNeeded: boolean }>
    | Readonly<{ kind: "polar"; accountId: string; effectiveAt: NonNullable<HomeBillingPlanSetInputV1["effectiveAt"]> }>>> {
    const actor = await readHomeGovernanceAccountInTx(tx, input.actorAccountId);
    if (!actor || !resolveHomeGovernanceAuthority(actor).manageHomeSettings) {
        return { status: "rejected", code: "home_governance_forbidden" };
    }
    const catalog = readPlansConfig(input.env);
    if (!catalog.ok || !catalog.config?.plans.some((plan) => plan.id === input.planId)
        || (input.endsAt !== undefined && input.endsAt !== null && input.endsAt <= input.now.getTime())) {
        return { status: "rejected", code: "home_billing_invalid_plan" };
    }
    const target = await tx.account.findUnique({ where: { id: input.accountId },
        select: { id: true, ...providerPlanProjectionSelect } });
    if (!target) return { status: "rejected", code: "home_account_not_found" };
    const provider = await readProviderPlanCandidatesInTx(tx, target.id, input.now, target);
    const hasPolar = provider.candidates.some((candidate) => candidate.source === "polar")
        || (!provider.verified && target.planSource === "polar");
    if (input.effectiveAt !== undefined || input.reviewedSource !== undefined) {
        return hasPolar && input.effectiveAt !== undefined && input.endsAt === undefined
            ? { status: "ok", result: { kind: "polar", accountId: target.id, effectiveAt: input.effectiveAt } }
            : { status: "rejected", code: "home_billing_plan_changed" };
    }
    if (hasPolar) return { status: "rejected", code: "home_billing_plan_changed" };
    if (!provider.verified && (target.planSource === "app_store" || target.planSource === "play"
        || provider.candidates.some((candidate) => candidate.source === "app_store" || candidate.source === "play"))) {
        return { status: "rejected", code: "home_billing_provider_unavailable" };
    }
    const table = resolveLimitTable(input.env);
    if (!table.ok) return { status: "rejected", code: "home_billing_quota_unavailable" };
    const order = table.planOrder;
    if (provider.verified && provider.candidates.some((candidate) =>
        isLiveProductionStorePlan(candidate, input.now)
        && order.indexOf(candidate.planId) >= order.indexOf(input.planId))) {
        return { status: "rejected", code: "home_billing_provider_managed" };
    }
    await tx.planGrant.updateMany({ where: { accountId: target.id, revokedAt: null },
        data: { revokedAt: input.now } });
    const grant = await tx.planGrant.create({ data: {
        accountId: target.id, planId: input.planId, source: "home_admin", startsAt: input.now,
        endsAt: input.endsAt == null ? null : new Date(input.endsAt),
    } });
    const reconciled = await reconcileLocalBillingInTx(tx, target.id, { env: input.env, now: input.now });
    await recordHomeAdministrationEventInTx(tx, {
        actor: { kind: "account", accountId: input.actorAccountId },
        target: { kind: "account", id: target.id },
        detail: { action: "billing.plan.set", summary: {
            planId: input.planId, reason: input.reason, grantId: grant.id, effectiveAt: "now",
        } },
    });
    afterTx(tx, () => publishHomeWorkerWake('billing-grants'));
    return { status: "ok", result: { kind: "grant", grantId: grant.id,
        providerRecoveryNeeded: reconciled.providerRecoveryNeeded === true } };
}

/** Execute a local grant cancellation, or admit the confirmed Polar target for provider execution after commit. */
export async function prepareHomeBillingPlanCancellationInTx(tx: Tx, input: HomeBillingPlanCancelInputV1 & Readonly<{
    actorAccountId: string;
    env: NodeJS.ProcessEnv;
    now: Date;
}>): Promise<HomeGovernanceResult<Extract<HomeBillingPlanCancelResultV1, { kind: 'grant' }>
    | Readonly<{ kind: 'polar'; accountId: string; retrySubscriptionId?: string }>>> {
    const actor = await readHomeGovernanceAccountInTx(tx, input.actorAccountId);
    if (!actor || !resolveHomeGovernanceAuthority(actor).manageHomeSettings) {
        return { status: "rejected", code: "home_governance_forbidden" };
    }
    const target = await tx.account.findUnique({ where: { id: input.accountId }, select: { id: true, planSource: true } });
    if (!target) return { status: "rejected", code: "home_account_not_found" };
    const grantId = input.grantId;
    if (grantId !== undefined && (input.target === "polar" || input.subscriptionId !== undefined
        || input.retryRefundForSubscriptionId !== undefined)) {
        return { status: "rejected", code: "home_billing_operation_unsupported" };
    }
    if (input.retryRefundForSubscriptionId !== undefined) {
        if (input.target !== 'polar' || !input.refundLastOrder || input.timing === 'period_end') {
            return { status: "rejected", code: "home_billing_operation_unsupported" };
        }
        const retrySubscriptionId = await readHomePolarRefundRetrySubscriptionIdInTx(tx, target.id);
        if (retrySubscriptionId !== input.retryRefundForSubscriptionId) {
            return { status: "rejected", code: "home_billing_provider_managed" };
        }
        return { status: "ok", result: { kind: "polar", accountId: target.id, retrySubscriptionId } };
    }
    // A named subscription is Polar's, so it never ends a Home grant in its place.
    if (input.target === 'polar') return { status: 'ok', result: { kind: 'polar', accountId: target.id } };
    if (input.target === undefined && grantId === undefined
        && (input.subscriptionId !== undefined || target.planSource === 'polar' || await hasPolarProviderCandidateInTx(tx, target.id, input.now))) {
        return { status: 'ok', result: { kind: 'polar', accountId: target.id } };
    }
    const activeGrants = activePlanGrantWhere(target.id, input.now);
    if (grantId === undefined && target.planSource !== "manual"
        && await tx.planGrant.count({ where: activeGrants }) === 0) {
        return { status: "rejected", code: "home_billing_provider_managed" };
    }
    if (input.refundLastOrder || input.timing === "period_end") {
        return { status: "rejected", code: "home_billing_operation_unsupported" };
    }
    const revoked = await tx.planGrant.updateMany({
        where: grantId === undefined
            ? { accountId: target.id, revokedAt: null }
            : { ...activeGrants, id: grantId },
        data: { revokedAt: input.now },
    });
    if (grantId !== undefined && revoked.count === 0) {
        return { status: "rejected", code: "home_billing_plan_changed" };
    }
    const reconciled = await reconcileLocalBillingInTx(tx, target.id, { env: input.env, now: input.now });
    await recordHomeAdministrationEventInTx(tx, {
        actor: { kind: "account", accountId: input.actorAccountId },
        target: { kind: "account", id: target.id },
        detail: { action: "billing.plan.cancel", summary: { reason: input.reason, revoked: revoked.count } },
    });
    if (revoked.count > 0) afterTx(tx, () => publishHomeWorkerWake('billing-grants'));
    return { status: "ok", result: { kind: "grant", revoked: revoked.count,
        providerRecoveryNeeded: reconciled.providerRecoveryNeeded === true } };
}

export async function adjustHomeBillingCreditsInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    accountId: string;
    meter: PrepaidCreditMeter;
    amount: number;
    key: string;
    reason?: string;
}>): Promise<HomeGovernanceResult<Readonly<{ balance: number }>>> {
    const authorized = await authorizeHomeBillingPersonInTx(tx, input);
    if (authorized.status === "rejected") return authorized;
    let created: boolean;
    try {
        ({ created } = await adjustPrepaidCreditsInTx(tx, {
            accountId: input.accountId, meter: input.meter, amount: input.amount, key: input.key,
        }));
    } catch (error) {
        if (error instanceof RangeError) return { status: "rejected", code: "home_billing_credit_conflict" };
        throw error;
    }
    if (created) await recordHomeAdministrationEventInTx(tx, {
        actor: { kind: "account", accountId: input.actorAccountId },
        target: { kind: "account", id: input.accountId },
        detail: { action: "billing.credits.adjust", summary: {
            meter: input.meter, amount: input.amount, reason: input.reason, key: input.key,
        } },
    });
    return { status: "ok", result: { balance: await readPrepaidBalanceInTx(tx, {
        accountId: input.accountId, meter: input.meter,
    }) } };
}

async function hasPolarProviderCandidateInTx(tx: Tx, accountId: string, now: Date): Promise<boolean> {
    const { candidates } = await readProviderPlanCandidatesInTx(tx, accountId, now);
    return candidates.some((candidate) => candidate.source === 'polar');
}

/**
 * Flattens the stored authentication narrowing for the administration surface.
 *
 * An absent optional field becomes an explicit `null` rather than being omitted:
 * the form must be able to distinguish "this Home does not narrow methods" from
 * "this Home narrows methods to none", and `unreadable` must stay visible as an
 * actionable configuration problem instead of collapsing into `inherited`.
 */
function projectHomeAuthenticationPolicyV1(
    read: HomeAuthenticationPolicyReadV1,
): HomeAuthenticationPolicyProjectionV1 {
    if (read.status !== "narrowed") return { status: read.status };
    return {
        status: "narrowed",
        enabledMethodIds: read.policy.enabledMethodIds ?? null,
        permittedAccountModes: read.policy.permittedAccountModes ?? null,
        recommendedProvisioningMode: read.policy.recommendedProvisioningMode ?? null,
        admission: read.policy.admission ?? null,
        signInServiceDisabled: read.policy.signInService?.mode === "disabled",
        // Stored, never effective: an editor that replaces the document carries these over (§3.4).
        anonymousSignup: read.policy.anonymousSignup ?? null,
        storagePolicy: read.policy.storagePolicy ?? null,
    };
}

/**
 * Projects the stored policy record onto the wire. Lane 03's provider and
 * network ceilings pass through their own canonical codecs unchanged; this
 * surface renders them and never reinterprets their semantics.
 */
export function projectHomeGovernancePolicyV1(
    record: HomeGovernancePolicyRecord,
): HomeGovernancePolicyProjectionV1 {
    return {
        revision: record.revision,
        teamCreationPolicy: record.teamCreationPolicy,
        teamsVisibleToMembers: record.teamsVisibleToMembers,
        authentication: projectHomeAuthenticationPolicyV1(record.authentication),
        teamProviders: record.teamProviders,
        identityNetwork: record.identityNetwork,
        sessionDefaults: record.sessionDefaults ?? null,
    };
}

/**
 * The deployment's identity-service ceiling as an administration fact.
 *
 * Both answers come from the owners that already enforce them — the WorkOS
 * platform metadata resolver and the managed identity network policy — so the
 * surface cannot drift from the runtime. Only the resulting capability travels;
 * credentials, hosts and environment variable names stay on the server.
 */
function projectHomeIdentityDeploymentServicesV1(
    env: NodeJS.ProcessEnv,
): HomeIdentityDeploymentServicesV1 {
    const workos = resolveWorkosPlatformRuntimeMetadata(env);
    const deploymentOidcSourceKey = (env.AUTH_PROVIDERS_CONFIG_PATH ?? "").trim()
        ? "AUTH_PROVIDERS_CONFIG_PATH" as const
        : "AUTH_PROVIDERS_CONFIG_JSON" as const;
    return {
        workos: workos.available
            ? "configured"
            : workos.reason === "partial_configuration"
                ? "partially_configured"
                : "not_configured",
        privateIdentityNetworkAllowed: deploymentAllowsPrivateIdentityNetwork(env),
        teamProviderKinds: [...resolveDeploymentTeamProviderKinds(env)],
        deploymentOidcProviders: resolveAuthProviderInstancesFromEnv(env).instances.map((instance) => ({
            id: instance.id,
            displayName: instance.displayName,
            sourceKey: deploymentOidcSourceKey,
        })),
    };
}

async function projectHomeAuthenticationOptionsV1(
    tx: Tx,
    env: NodeJS.ProcessEnv,
    emailDeliveryReady: boolean,
    home: HomeGovernancePolicyRecord,
): Promise<HomeAuthenticationOptionsV1> {
    const stored = home.authentication;
    // The choices are what this Home could offer if it turned everything on that the deployment
    // leaves unset (§3.4: both directions within the env locks); the persisted-Home decision supplies
    // their current action state. Both are projections of the same canonical resolver, never
    // parallel availability formulas. A fixed-on method can also be unavailable, so the console
    // can keep it in a new policy even when a prerequisite is missing.
    const ceilingEnv = homeAuthenticationCeilingEnv(env);
    const ceiling = await resolveEffectiveHomeAuthMethodsInTx(tx, {
        env: ceilingEnv,
        homeAuthenticationPolicyOverride: { status: "inherited" },
        homeGovernancePolicy: home,
        emailDeliveryReady,
    });
    const effective = await resolveEffectiveHomeAuthMethodsInTx(tx, {
        env, emailDeliveryReady, homeAuthenticationPolicyOverride: stored,
        homeGovernancePolicy: home,
    });
    const permittedAccountModes = [...resolveAllowedAccountProvisionModes(ceilingEnv)];
    const recommendedProvisioningMode = resolveRecommendedAccountProvisionMode(env);
    const anonymousSignup = {
        enabled: resolveAuthPolicyFromEnv(applyHomeAuthenticationPolicyToEnv(env, stored)).anonymousSignupEnabled,
        fixedBy: readHomeAuthenticationLock(env, HOME_ANONYMOUS_SIGNUP_KEY),
    };
    // The storage policy applies at the next start: `running` is what this process uses.
    const runningStoragePolicy = readEncryptionFeatureEnv(env).storagePolicy;
    const storagePolicyFixedBy = readHomeAuthenticationLock(env, HOME_STORAGE_POLICY_KEY);
    const storedStoragePolicy = stored.status === "narrowed" ? stored.policy.storagePolicy : undefined;
    const storagePolicy = {
        running: runningStoragePolicy,
        pending: !storagePolicyFixedBy && storedStoragePolicy && storedStoragePolicy !== runningStoragePolicy
            ? storedStoragePolicy
            : null,
        fixedBy: storagePolicyFixedBy,
    };
    if (ceiling.status !== "ready" || effective.status !== "ready") {
        return {
            methods: [],
            permittedAccountModes,
            recommendedProvisioningMode,
            signInService: { deploymentMode: null, canDisable: false },
            anonymousSignup,
            storagePolicy,
        };
    }
    const effectiveById = new Map(effective.decisions.map((decision) => [decision.id, decision]));
    return {
        methods: ceiling.decisions.map((decision) => {
            // Connect alone counts: on an encrypted-only Home that is what a certificate is for.
            const viable = decision.actions.some((action) => action.enabled);
            const enableKey = Object.prototype.hasOwnProperty.call(HOME_AUTH_METHOD_ENABLE_KEYS, decision.id)
                ? HOME_AUTH_METHOD_ENABLE_KEYS[decision.id]!
                : null;
            const fixedBy = enableKey ? readHomeAuthenticationLock(env, enableKey) : null;
            const fixedEntry = fixedBy ? SERVER_CONFIG_REGISTRY[fixedBy] : undefined;
            const unavailable = !viable && (!fixedBy || (fixedEntry?.type === "boolean"
                && readServerConfig(readHomeAuthenticationLockEnv(env), fixedEntry) === true));
            const current = effectiveById.get(decision.id) ?? decision;
            return {
                id: decision.id,
                actions: current.actions.map(({ id, enabled, mode, reason }) => ({
                    id,
                    enabled,
                    mode,
                    ...(reason ? { reason } : {}),
                })),
                ...(decision.ui?.displayName ? { displayName: decision.ui.displayName } : {}),
                ...(decision.ui?.iconHint !== undefined ? { iconHint: decision.ui.iconHint } : {}),
                ...(fixedBy ? { fixedBy } : {}),
                ...(unavailable
                    ? { unavailable: { requires: [...(HOME_AUTH_METHOD_PREREQUISITE_KEYS[decision.id] ?? [])] } }
                    : {}),
            };
        }),
        permittedAccountModes,
        recommendedProvisioningMode,
        signInService: {
            deploymentMode: ceiling.signInService?.mode ?? null,
            canDisable: ceiling.signInService !== null && ceiling.signInService.mode !== "disabled",
        },
        anonymousSignup,
        storagePolicy,
    };
}

/**
 * The Home Administration snapshot for one viewer of one explicit Home.
 *
 * Administration stays admin-only. The explicit session_defaults projection
 * authorizes active Home membership once and discloses no other policy fields.
 */
type HomeGovernanceAdministrationInputs = Readonly<{
    teamsEnabled: boolean;
    env: NodeJS.ProcessEnv;
    emailDeliveryReady: boolean;
}>;
type HomeGovernanceReadInput = Readonly<{ viewerAccountId: string }> & (
    | (HomeGovernanceAdministrationInputs & Readonly<{ projection?: 'administration_with_ownership' }>)
    | (Partial<HomeGovernanceAdministrationInputs> & Readonly<{ projection: 'session_defaults' }>)
);
export function readHomeGovernanceProjectionInTx(tx: Tx, input: HomeGovernanceReadInput & { projection: 'session_defaults' }): Promise<HomeGovernanceResult<HomeSessionDefaultsProjectionV1>>;
export function readHomeGovernanceProjectionInTx(tx: Tx, input: HomeGovernanceReadInput & { projection?: 'administration_with_ownership' }): Promise<HomeGovernanceResult<HomeGovernanceProjectionV1>>;
export function readHomeGovernanceProjectionInTx(tx: Tx, input: HomeGovernanceReadInput): Promise<HomeGovernanceResult<HomeGovernanceProjectionV1 | HomeSessionDefaultsProjectionV1>>;
export async function readHomeGovernanceProjectionInTx(tx: Tx, input: HomeGovernanceReadInput): Promise<HomeGovernanceResult<HomeGovernanceProjectionV1 | HomeSessionDefaultsProjectionV1>> {
    if (input.projection === 'session_defaults') {
        const member = await readHomeGovernanceAccountInTx(tx, input.viewerAccountId);
        if (!member || !isActiveHomeAccountStatus(member.status)) {
            return { status: 'rejected', code: 'home_governance_forbidden' };
        }
        const policy = await readHomeGovernancePolicyInTx(tx);
        return { status: 'ok', result: { homeDefaults: policy.sessionDefaults ?? null } };
    }
    const authorization = await authorizeHomeGovernanceMutationInTx(tx, {
        actorAccountId: input.viewerAccountId,
        request: { operation: "view" },
    });
    const owners = input.projection === 'administration_with_ownership'
        && authorization.status === "authorized" && authorization.authority.manageAccounts
        ? await tx.account.findMany({
            where: ACTIVE_HOME_OWNER_WHERE,
            select: ACCOUNT_DISPLAY_PROFILE_SELECT,
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        })
        : undefined;
    const activeOwnerCount = owners?.length ?? await countActiveHomeOwnersInTx(tx);
    // Report setup before the authorization result and before reading policy or provider configuration.
    if (activeOwnerCount === 0) return { status: "rejected", code: "home_governance_setup_required" };
    if (authorization.status === "rejected") return authorization;
    const viewer = authorization.actor;
    const policy = await readHomeGovernancePolicyInTx(tx);
    const authenticationOptions = await projectHomeAuthenticationOptionsV1(tx, input.env, input.emailDeliveryReady, policy);
    const ownership = owners ? await readHomeOverviewOwnershipInTx(tx, owners, isServerFeatureEnabledForRequest("supporter", input.env)) : undefined;
    return { status: "ok", result: {
        ...ownership,
        identityServices: projectHomeIdentityDeploymentServicesV1(input.env),
        viewer: { accountId: viewer.accountId, homeRole: viewer.homeRole, status: viewer.status },
        capabilities: resolveHomeCapabilitiesV1({
            account: viewer,
            teamCreationPolicy: policy.teamCreationPolicy,
            teamsEnabled: input.teamsEnabled,
        }),
        policy: projectHomeGovernancePolicyV1(policy),
        setupState: "owned",
        activeOwnerCount,
        teamsEnabled: input.teamsEnabled,
        authenticationOptions,
    } };
}

async function readHomeOverviewOwnershipInTx(tx: Tx, owners: readonly AccountDisplayProfileRow[], supporterEnabled: boolean) {
    const counts = await tx.account.groupBy({ by: ["homeRole"], _count: { _all: true } });
    return {
        activeOwners: owners.map(owner => ({
            accountId: owner.id,
            profile: projectAccountDisplayProfileV1(owner, supporterEnabled),
        })),
        totalAccountCount: counts.reduce((total, row) => total + row._count._all, 0),
        totalAdminCount: counts.find(row => row.homeRole === "admin")?._count._all ?? 0,
    };
}

/**
 * Projects only the effective Team eligibility facts ordinary members
 * consume. Role, deployment-service, owner-count and every other policy fact
 * never enter this result, so transport serialization is not relied on for
 * nondisclosure.
 *
 * An active Account additionally learns how Teams are created here (the policy
 * class) and who administers the Home (display names only, never ids or
 * emails), so a member who cannot create a Team is told whom to ask, and
 * whether its Teams destination is shown. That disclosure is a 2026-09-26 user
 * ruling; an Account that is not active on this Home receives none of it.
 * Every viewer also learns whether the administration read would serve it
 * (P03 ORCH ruling 2026-12-01), which is its own answer and no one else's.
 */
export async function readHomeGovernanceEligibilityInTx(tx: Tx, input: Readonly<{
    viewerAccountId: string;
    teamsEnabled: boolean;
}>): Promise<HomeGovernanceEligibilityV1 | null> {
    const viewer = await readHomeGovernanceAccountInTx(tx, input.viewerAccountId);
    if (!viewer) return null;
    const policy = await readHomeGovernancePolicyInTx(tx);
    const createTeam = resolveHomeCapabilitiesV1({
        account: viewer,
        teamCreationPolicy: policy.teamCreationPolicy,
        teamsEnabled: input.teamsEnabled,
    }).createTeam;
    const viewerActive = isActiveHomeAccountStatus(viewer.status);
    // Active viewers also receive the administrator names list, which already reads every
    // active owner and admin; reuse that set for ownerless-Home setup detection and reuse
    // the already-loaded viewer through the canonical authority resolver.
    const activeAdministrators = viewerActive ? await readActiveHomeAdministratorsInTx(tx) : null;
    const hasActiveOwner = activeAdministrators
        ? activeAdministrators.some((row) => row.homeRole === "owner")
        : await countActiveHomeOwnersInTx(tx) > 0;
    const homeAdministration = !hasActiveOwner || resolveHomeGovernanceAuthority(viewer).viewAdministration;
    return {
        homeAdministration,
        teamsEnabled: input.teamsEnabled,
        createTeam,
        // Managed creation must name its first owner (`createTeamInTx` refuses it
        // otherwise). Only a viewer who may create learns this, and such a viewer
        // already administers the policy it reflects.
        createTeamForChosenAccount: createTeam && policy.teamCreationPolicy === "managed_only",
        ...(viewerActive ? {
            teamCreationPolicy: policy.teamCreationPolicy,
            administratorNames: projectActiveHomeAdministratorNames(activeAdministrators!),
            showTeams: input.teamsEnabled && await resolveTeamsDestinationShownInTx(tx, { viewer, policy }),
        } : {}),
    };
}

/**
 * Whether this viewer is offered the Teams destination on this Home.
 *
 * Belonging to a Team always keeps it: those Teams stay reachable whatever the
 * policy says. Otherwise creation turned off leaves nothing to find there, and
 * a Home may hide it from members who are in no Team; its administrators keep
 * it so they can still create Teams for others.
 */
async function resolveTeamsDestinationShownInTx(tx: Tx, input: Readonly<{
    viewer: HomeGovernanceAccountFacts;
    policy: HomeGovernancePolicyRecord;
}>): Promise<boolean> {
    if (input.policy.teamCreationPolicy !== "disabled"
        && (input.policy.teamsVisibleToMembers || resolveHomeGovernanceAuthority(input.viewer).viewAdministration)) {
        return true;
    }
    const membership = await tx.teamMembership.findFirst({
        where: { accountId: input.viewer.accountId, status: "active" },
        select: { id: true },
    });
    return membership !== null;
}

/**
 * The active Home owners and administrators as a member would name them:
 * owners first, then administrators, each in the order they joined. Only the
 * canonical display label crosses; an administrator without one is omitted
 * rather than identified another way.
 */
async function readActiveHomeAdministratorsInTx(tx: Tx) {
    return await tx.account.findMany({
        where: { homeRole: { in: ["owner", "admin"] }, status: "active" },
        select: { homeRole: true, name: true, username: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
}

function projectActiveHomeAdministratorNames(
    rows: readonly Readonly<{ homeRole: HomeRoleV1; name: string | null; username: string | null }>[],
): string[] {
    return [...rows.filter((row) => row.homeRole === "owner"), ...rows.filter((row) => row.homeRole !== "owner")]
        .flatMap((row) => {
            const label = resolveAccountDisplayLabelV1(row);
            return label ? [label] : [];
        });
}

type HomeAccountRow = AccountDisplayProfileRow & Readonly<{
    homeRole: HomeRoleV1;
    status: HomeAccountRowV1["status"];
    createdAt: Date;
}>;

const HOME_ACCOUNT_ROW_SELECT = {
    ...ACCOUNT_DISPLAY_PROFILE_SELECT,
    homeRole: true,
    status: true,
    createdAt: true,
} as const;

function projectHomeAccountRowV1(row: HomeAccountRow, input: Readonly<{
    actor: NonNullable<Awaited<ReturnType<typeof readHomeGovernanceAccountInTx>>>;
    activeOwnerCount: number;
    teamOwnershipAllowsErasure: boolean;
    authentication: AccountAdministrationAuthenticationProjection;
    supporterEnabled: boolean;
}>): HomeAccountRowV1 {
    return {
        accountId: row.id,
        homeRole: row.homeRole,
        status: row.status,
        profile: projectAccountDisplayProfileV1(row, input.supporterEnabled),
        createdAt: row.createdAt.getTime(),
        authentication: {
            signInEmail: input.authentication.signInEmail,
            usableMethodIds: [...input.authentication.usableMethodIds],
        },
        mutationCapabilities: resolveHomeAccountMutationCapabilitiesV1({
            actor: input.actor,
            target: { accountId: row.id, homeRole: row.homeRole, status: row.status },
            activeOwnerCount: input.activeOwnerCount,
            teamOwnershipAllowsErasure: input.teamOwnershipAllowsErasure,
        }),
    };
}

async function projectHomeAccountRowForViewerInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    actor?: NonNullable<Awaited<ReturnType<typeof readHomeGovernanceAccountInTx>>>;
    activeOwnerCount?: number;
    teamOwnershipAllowsErasure?: boolean;
    authentication?: AccountAdministrationAuthenticationProjection;
    env: NodeJS.ProcessEnv;
    emailDeliveryReady: boolean;
    supporterEnabled?: boolean;
    row: HomeAccountRow;
}>): Promise<HomeAccountRowV1 | null> {
    const actor = input.actor ?? await readHomeGovernanceAccountInTx(tx, input.actorAccountId);
    if (!actor) return null;
    const activeOwnerCount = input.activeOwnerCount ?? await countActiveHomeOwnersInTx(tx);
    const teamOwnershipAllowsErasure = input.teamOwnershipAllowsErasure
        ?? (resolveHomeGovernanceAuthority(actor).eraseAccounts
            && (await assertTeamOwnershipAllowsAccountErasureInTx(tx, { accountId: input.row.id })).status === "ok");
    const authentication = input.authentication ?? (await readHomeAccountAuthenticationByIdInTx(tx, {
        accountIds: [input.row.id],
        env: input.env,
        emailDeliveryReady: input.emailDeliveryReady,
    })).get(input.row.id) ?? { signInEmail: null, usableMethodIds: [], linkedProviderIds: [] };
    return projectHomeAccountRowV1(input.row, {
        actor,
        activeOwnerCount,
        teamOwnershipAllowsErasure,
        authentication,
        supporterEnabled: input.supporterEnabled ?? isServerFeatureEnabledForRequest("supporter", input.env),
    });
}

async function readHomeAccountAuthenticationByIdInTx(
    tx: Tx,
    input: Readonly<{ accountIds: readonly string[]; env: NodeJS.ProcessEnv; emailDeliveryReady: boolean }>,
): Promise<ReadonlyMap<string, AccountAdministrationAuthenticationProjection>> {
    const effective = await resolveEffectiveHomeAuthMethodsInTx(tx, {
        env: input.env,
        emailDeliveryReady: input.emailDeliveryReady,
    });
    return await readAccountAdministrationAuthenticationByIdInTx(tx, {
        accountIds: input.accountIds,
        env: input.env,
        decisions: effective.status === "ready" ? effective.decisions : [],
    });
}

const HOME_ACCOUNT_CURSOR_QUERY_V1 = "home-accounts:role-label:v1";
// Sort precision, not a name limit: 32 code points at up to 6 JSON-escaped
// bytes each leave room for the tuple/query binding and UUID under the 512-character cursor ceiling.
const HOME_ACCOUNT_SORT_PRECISION_CODE_POINTS = 32;
type HomeAccountCursor = Readonly<{ roleRank: number; unnamedFlag: number; sortKey: string; accountId: string }>;

function encodeHomeAccountCursor(cursor: HomeAccountCursor): string {
    return encodeKeysetCursorV1({
        queryKey: HOME_ACCOUNT_CURSOR_QUERY_V1,
        parts: [cursor.roleRank, cursor.unnamedFlag, cursor.sortKey, cursor.accountId],
    });
}

function decodeHomeAccountCursor(cursor: string): HomeAccountCursor | null {
    const decoded = decodeKeysetCursorV1(cursor, HOME_ACCOUNT_CURSOR_QUERY_V1);
    if (decoded.status !== "ok" || decoded.parts.length !== 4) return null;
    const roleRank = decoded.parts[0];
    const unnamedFlag = decoded.parts[1];
    const sortKey = readKeysetCursorTextV1(decoded.parts[2]);
    const accountId = readKeysetCursorIdV1(decoded.parts[3]);
    if (typeof roleRank !== "number" || !Number.isInteger(roleRank) || roleRank < 0 || roleRank > 2
        || (unnamedFlag !== 0 && unnamedFlag !== 1)
        || sortKey === null || [...sortKey].length > HOME_ACCOUNT_SORT_PRECISION_CODE_POINTS
        || accountId === null) return null;
    return { roleRank, unnamedFlag, sortKey, accountId };
}

/**
 * The administrator People page.
 *
 * Captures `(roleRank, unnamedFlag, sortKey, accountId)` from the ordering query.
 * Renamed rows can cross the boundary (and recur); unchanged rows stay complete
 * even if the boundary Account is renamed or deleted. No boundary reread occurs.
 * A malformed or foreign cursor is rejected rather
 * than silently restarting and duplicating rows already rendered by the client.
 */
export async function listHomeAccountsInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    env: NodeJS.ProcessEnv;
    emailDeliveryReady: boolean;
    cursor?: string | null;
    limit?: number;
}>): Promise<HomeGovernanceResult<HomeAccountListResultV1>> {
    const actor = await readHomeGovernanceAccountInTx(tx, input.actorAccountId);
    const actorAuthority = resolveHomeGovernanceAuthority(actor);
    if (!actor || !actorAuthority.manageAccounts) {
        return { status: "rejected", code: "home_governance_forbidden" };
    }

    const limit = input.limit ?? HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1;
    const after = input.cursor ? decodeHomeAccountCursor(input.cursor) : null;
    if (input.cursor && !after) return { status: "rejected", code: "invalid_home_cursor" };
    const sql = prismaRuntime.sql;
    const provider = getDbProviderFromEnv(process.env, "postgres");
    const postgres = provider === "postgres" || provider === "pglite";
    const identifier = (name: string) => homeGovernanceSqlIdentifier(name, provider);
    // Match the display-label owner's JavaScript trim, including whitespace-only
    // names falling back to username. SQL TRIM's default only removes spaces.
    const whitespace = "\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
    const trimmed = (column: string) => provider === "mysql"
        ? sql`REGEXP_REPLACE(${identifier(column)}, ${`^[${whitespace}]+|[${whitespace}]+$`}, '')`
        : postgres
            ? sql`BTRIM(${identifier(column)}, ${whitespace})`
            : sql`TRIM(${identifier(column)}, ${whitespace})`;
    const label = sql`COALESCE(NULLIF(${trimmed("name")}, ''), NULLIF(${trimmed("username")}, ''), '')`;
    // Prisma binds this number as int8; PostgreSQL SUBSTR takes an int4 length.
    const sortKeyLength = postgres
        ? sql`${HOME_ACCOUNT_SORT_PRECISION_CODE_POINTS}::integer`
        : sql`${HOME_ACCOUNT_SORT_PRECISION_CODE_POINTS}`;
    const sortKeyExpression = sql`SUBSTR(LOWER(${label}), 1, ${sortKeyLength})`;
    // Provider-native folding, with one bytewise comparison for both ordering
    // and the captured boundary (not a second JavaScript sort/normalizer).
    const orderedText = (expression: ReturnType<typeof sql>) => provider === "mysql"
        ? sql`CAST(${expression} AS BINARY)`
        : sql`${expression} COLLATE ${prismaRuntime.raw(postgres ? '"C"' : "BINARY")}`;
    const roleRank = identifier("roleRank");
    const unnamedFlag = identifier("unnamedFlag");
    const sortKey = orderedText(sql`${identifier("sortKey")}`);
    const accountId = orderedText(sql`${identifier("accountId")}`);
    const boundary = after
        ? sql`WHERE (${roleRank}, ${unnamedFlag}, ${sortKey}, ${accountId}) >
            (${after.roleRank}, ${after.unnamedFlag}, ${orderedText(sql`${after.sortKey}`)}, ${orderedText(sql`${after.accountId}`)})`
        : prismaRuntime.empty;
    const positions = await tx.$queryRaw<readonly Readonly<{
        roleRank: number | bigint;
        unnamedFlag: number | bigint;
        sortKey: string;
        accountId: string;
    }>[]>(sql`
        SELECT ${roleRank}, ${unnamedFlag}, ${identifier("sortKey")}, ${identifier("accountId")}
        FROM (
            SELECT ${identifier("id")} AS ${identifier("accountId")},
                CASE ${identifier("homeRole")} WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END AS ${roleRank},
                CASE WHEN ${label} = '' THEN 1 ELSE 0 END AS ${unnamedFlag},
                ${sortKeyExpression} AS ${identifier("sortKey")}
            FROM ${identifier("Account")}
        ) roster
        ${boundary}
        ORDER BY ${roleRank}, ${unnamedFlag}, ${sortKey}, ${accountId}
        LIMIT ${limit + 1}
    `);
    const selected = await tx.account.findMany({
        where: { id: { in: positions.slice(0, limit).map((position) => position.accountId) } },
        select: HOME_ACCOUNT_ROW_SELECT,
    });
    const byId = new Map(selected.map((row) => [row.id, row]));
    const page: readonly HomeAccountRow[] = positions.slice(0, limit).map((position) => {
        const row = byId.get(position.accountId);
        if (!row) throw new Error("home_governance_account_disappeared_in_transaction");
        return row;
    });

    const last = positions.length > limit ? positions[limit - 1] : undefined;
    // PostgreSQL enums need an explicit cast when compared to bound strings.
    const censusColumn = (column: string) => postgres ? sql`CAST(${identifier(column)} AS TEXT)` : identifier(column);
    const [census] = await tx.$queryRaw<readonly Readonly<{ total: bigint; active_owners: bigint }>[]>(sql`
        SELECT COUNT(*) AS total,
            COUNT(CASE WHEN ${censusColumn("homeRole")} = ${ACTIVE_HOME_OWNER_WHERE.homeRole}
                AND ${censusColumn("status")} = ${ACTIVE_HOME_OWNER_WHERE.status} THEN 1 END) AS active_owners
        FROM ${identifier("Account")}
    `);
    const total = Number(census.total);
    const activeOwnerCount = Number(census.active_owners);
    const teamOwnership = actorAuthority.eraseAccounts
        ? await readTeamOwnershipErasureDecisionsInTx(tx, { accountIds: page.map((row) => row.id) })
        : null;
    const supporterEnabled = isServerFeatureEnabledForRequest("supporter", input.env);
    const authenticationByAccountId = await readHomeAccountAuthenticationByIdInTx(tx, {
        accountIds: page.map((row) => row.id),
        env: input.env,
        emailDeliveryReady: input.emailDeliveryReady,
    });
    const items: HomeAccountRowV1[] = [];
    for (const row of page) {
        const projected = await projectHomeAccountRowForViewerInTx(tx, {
            actorAccountId: input.actorAccountId,
            actor,
            activeOwnerCount,
            supporterEnabled,
            teamOwnershipAllowsErasure: teamOwnership?.get(row.id)?.status === "ok",
            authentication: authenticationByAccountId.get(row.id)
                ?? { signInEmail: null, usableMethodIds: [], linkedProviderIds: [] },
            env: input.env,
            emailDeliveryReady: input.emailDeliveryReady,
            row,
        });
        if (!projected) throw new Error("home_governance_actor_disappeared_in_transaction");
        items.push(projected);
    }
    return {
        status: "ok",
        result: {
            total,
            items,
            nextCursor: last
                ? encodeHomeAccountCursor({
                    roleRank: Number(last.roleRank), unnamedFlag: Number(last.unnamedFlag),
                    sortKey: last.sortKey, accountId: last.accountId,
                })
                : null,
        },
    };
}

/**
 * The Account picker behind Home People, Team member add, and initial-owner
 * selection.
 *
 * One query answers the identities the Home already owns, as a union: the
 * exact Account id, the exact verified mailbox (the same `AccountEmail`
 * evidence admission and invitations write, compared only after the shared
 * normalizer canonicalized the typed address), and — in Home scope only — the
 * username or any word of the display name, through the shared person search.
 *
 * The text arm's ceiling: it is offered only where the actor already holds
 * Home-list authority. `manageAccounts` pages the entire roster through
 * `home.accounts.list`, so exact-only there would protect nothing and only
 * degrade the administrator's picker. Team management carries no such reach,
 * and the Homes-owned directory/privacy classification that could widen it
 * does not exist, so Team scope takes the plan's fallback and resolves exact
 * identifiers only. Do not re-add the arm for Team scope without that
 * classification producer. The page stays bounded to the People page size so a
 * one-letter prefix can never enumerate a whole Home in one answer.
 *
 * Nothing here changes who may ask: Home scope still needs `manageAccounts`,
 * and Team scope still needs management of that exact Team — resolved and
 * qualified by the Team corridor's own owners, so a restricted Team refuses the
 * picker for exactly the credentials for which it already refuses the member
 * mutations the picker feeds.
 */
export async function searchHomeAccountsInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    query: string;
    scope: HomeAccountSearchScopeV1;
    teamsEnabled: boolean;
    env: NodeJS.ProcessEnv;
    authentication?: TeamOperationAuthenticationContext;
}>): Promise<HomeGovernanceResult<readonly HomeAccountPickerRowV1[]>> {
    if (input.scope.kind === "home") {
        const actor = await readHomeGovernanceAccountInTx(tx, input.actorAccountId);
        if (!resolveHomeGovernanceAuthority(actor).manageAccounts) {
            return { status: "rejected", code: "home_governance_forbidden" };
        }
    } else {
        if (!input.teamsEnabled) return { status: "rejected", code: "home_governance_forbidden" };
        const context = await resolveTeamActorContextInTx(tx, {
            teamId: input.scope.teamId,
            actorAccountId: input.actorAccountId,
        });
        if (!context?.teamCapabilities.manageMembers) {
            return { status: "rejected", code: "home_governance_forbidden" };
        }
        // Team-derived authority is qualified before it discloses anything,
        // exactly as every other Team-derived read is. The picker keeps the
        // Home's single refusal code: an unqualified caller learns nothing
        // about the Team's policy from a disclosure surface, and the Team's own
        // entry surface is where they qualify.
        const qualification = await qualifyTeamOperationAuthenticationInTx(tx, {
            ...input.authentication,
            context,
        });
        if (!qualification.ok) return { status: "rejected", code: "home_governance_forbidden" };
    }

    const query = input.query.trim();
    if (query.length === 0) return { status: "ok", result: [] };
    const mailbox = normalizeVerifiedEmail(query);
    const matches = await tx.account.findMany({
        where: {
            OR: [
                { id: query },
                ...(mailbox ? [{ AccountEmail: { some: { normalizedEmail: mailbox.normalizedEmail } } }] : []),
                ...(input.scope.kind === "home"
                    ? [buildAccountPersonSearchFilter(query, getDbProviderFromEnv(input.env, "postgres"))]
                    : []),
            ],
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1,
        select: { ...ACCOUNT_DISPLAY_PROFILE_SELECT, status: true },
    });
    if (matches.length === 0) return { status: "ok", result: [] };
    const supporterEnabled = matches.some((row) => row.supporterRing === true)
        && await isServerFeatureEnabledForHome("supporter", { tx });

    // Eligibility is what the picker's own next mutation will recheck: an
    // active Account, and for Team scope one that is not already a member.
    const existingMembers = input.scope.kind === "team"
        ? new Set((await tx.teamMembership.findMany({
            where: { teamId: input.scope.teamId, accountId: { in: matches.map((match) => match.id) } },
            select: { accountId: true },
        })).map((membership) => membership.accountId))
        : new Set<string>();
    return {
        status: "ok",
        result: matches.map((match) => ({
            accountId: match.id,
            profile: projectAccountDisplayProfileV1(match, supporterEnabled),
            eligible: isActiveHomeAccountStatus(match.status) && !existingMembers.has(match.id),
        })),
    };
}

export type HomeRoleSetOutcome = Readonly<{ account: HomeAccountRowV1 }>;

/**
 * Changes one Account's Home role.
 *
 * Authority, target state, and the last-active-owner invariant are all read
 * inside the caller's serializable transaction, so a concurrent demotion cannot
 * be raced into a Home with zero active owners. Only an active Account may be
 * given authority: a suspended or retired Account can never be promoted.
 */
export async function setHomeRoleInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    targetAccountId: string;
    homeRole: HomeRoleV1;
    env: NodeJS.ProcessEnv;
    emailDeliveryReady: boolean;
}>): Promise<HomeGovernanceResult<HomeRoleSetOutcome>> {
    await acquireHomeGovernanceAdmissionInTx(tx,
        { accountIds: [input.actorAccountId, input.targetAccountId], intent: "exclusive" });
    const admission = await authorizeHomeGovernanceMutationInTx(tx, {
        actorAccountId: input.actorAccountId,
        request: {
            operation: "set_home_role",
            targetAccountId: input.targetAccountId,
            nextHomeRole: input.homeRole,
        },
    });
    if (admission.status === "rejected") return { status: "rejected", code: admission.code };
    const target = admission.target;
    if (!target) return { status: "rejected", code: "home_account_not_found" };

    let updatedRow: HomeAccountRow | null = null;
    if (target.homeRole !== input.homeRole) {
        if (input.homeRole !== "member" && !isActiveHomeAccountStatus(target.status)) {
            return { status: "rejected", code: "home_account_inactive" };
        }
        const ownership = await assertHomeOwnershipSurvivesTransitionInTx(tx, {
            targetAccountId: target.accountId,
            nextHomeRole: input.homeRole,
        });
        if (ownership.status === "rejected") return { status: "rejected", code: ownership.code };
        if (ownership.status === "target_not_found") {
            return { status: "rejected", code: "home_account_not_found" };
        }
        updatedRow = await tx.account.update({
            where: { id: target.accountId },
            data: { homeRole: input.homeRole },
            select: HOME_ACCOUNT_ROW_SELECT,
        });
        await recordHomeAdministrationEventInTx(tx, {
            actor: { kind: "account", accountId: input.actorAccountId },
            target: { kind: "account", id: target.accountId },
            detail: { action: "account.role.set", summary: { from: target.homeRole, to: input.homeRole } },
        });
        await markAccountChanged(tx, { accountId: target.accountId, kind: "account", entityId: "self" });
        await publishHomeGovernanceChangedInTx(tx, { facet: "roster", excludeAccountIds: [target.accountId] });
    }

    const row = updatedRow ?? await tx.account.findUniqueOrThrow({
        where: { id: target.accountId },
        select: HOME_ACCOUNT_ROW_SELECT,
    });
    const postMutationActor = input.actorAccountId === target.accountId
        ? { ...admission.actor, homeRole: input.homeRole }
        : admission.actor;
    const account = await projectHomeAccountRowForViewerInTx(tx, {
        actorAccountId: input.actorAccountId,
        actor: postMutationActor,
        env: input.env,
        emailDeliveryReady: input.emailDeliveryReady,
        row,
    });
    if (!account) return { status: "rejected", code: "home_governance_forbidden" };
    return { status: "ok", result: { account } };
}

/** Reads one Account row with capabilities for the currently authenticated actor. */
export async function readHomeAccountRowInTx(
    tx: Tx,
    input: Readonly<{ actorAccountId: string; accountId: string; env: NodeJS.ProcessEnv; emailDeliveryReady: boolean }>,
): Promise<HomeAccountRowV1 | null> {
    const row = await tx.account.findUnique({ where: { id: input.accountId }, select: HOME_ACCOUNT_ROW_SELECT });
    if (!row) return null;
    // For a self-transition this row already carries the actor's post-effect role and status.
    const actor = input.actorAccountId === row.id
        ? { accountId: row.id, homeRole: row.homeRole, status: row.status }
        : undefined;
    return await projectHomeAccountRowForViewerInTx(tx, {
        actorAccountId: input.actorAccountId,
        actor,
        env: input.env,
        emailDeliveryReady: input.emailDeliveryReady,
        row,
    });
}

/**
 * One person as Home administration sees them (plan §3.12), in one read.
 *
 * The row half is the People row with its capabilities, unchanged. The rest comes from each fact's
 * own owner: sign-in facts and linked provider ids from the authentication domain, Team names and
 * roles from the Team membership owner, the latest events about this person from the audit reader,
 * and two indexed counts. Nothing here is a second decision: no device model exists (D-8), so the
 * detail carries Machine and API-token counts, never token labels, prefixes or provider user ids.
 */
export async function readHomeAccountDetailInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    accountId: string;
    env: NodeJS.ProcessEnv;
    emailDeliveryReady: boolean;
    includeDisableImpact?: true;
}>): Promise<HomeGovernanceResult<HomeAccountDetailV1>> {
    const actor = await readHomeGovernanceAccountInTx(tx, input.actorAccountId);
    if (!actor || !resolveHomeGovernanceAuthority(actor).viewAdministration) {
        return { status: "rejected", code: "home_governance_forbidden" };
    }
    const row = await tx.account.findUnique({ where: { id: input.accountId }, select: {
        ...HOME_ACCOUNT_ROW_SELECT,
        publicProfile: { select: { removedAt: true } },
    } });
    if (!row) return { status: "rejected", code: "home_account_not_found" };

    const authentication = (await readHomeAccountAuthenticationByIdInTx(tx, {
        accountIds: [row.id],
        env: input.env,
        emailDeliveryReady: input.emailDeliveryReady,
    })).get(row.id) ?? { signInEmail: null, usableMethodIds: [], linkedProviderIds: [] };
    const account = await projectHomeAccountRowForViewerInTx(tx, {
        actorAccountId: input.actorAccountId,
        actor,
        env: input.env,
        emailDeliveryReady: input.emailDeliveryReady,
        row,
        authentication,
    });
    if (!account) return { status: "rejected", code: "home_governance_forbidden" };

    const teams = await listTeamMembershipsForAccountInTx(tx, {
        actorAccountId: input.actorAccountId,
        accountId: row.id,
    });
    if (!teams.ok) return { status: "rejected", code: "home_governance_forbidden" };
    const machineCount = await tx.machine.count({ where: { accountId: row.id, ...persistentMachineWhere } });
    const apiTokens = await tx.accountApiToken.aggregate({
        where: { accountId: row.id },
        _count: { _all: true },
        _max: { lastUsedAt: true },
    });
    const events = await listHomeAdministrationEventsInTx(tx, {
        targetId: row.id,
        limit: HOME_ACCOUNT_DETAIL_RECENT_EVENTS_LIMIT_V1,
    });

    return {
        status: "ok",
        result: {
            ...account,
            publicProfile: {
                managementCapability: resolveHomePublicProfileManagementCapabilityV1({ actor, target: {
                    accountId: row.id, homeRole: row.homeRole, status: row.status,
                } }),
                restricted: row.publicProfile?.removedAt != null,
            },
            authentication: {
                ...account.authentication,
                linkedProviderIds: [...authentication.linkedProviderIds],
            },
            teams: teams.value.map((team) => ({ ...team })),
            ...(input.includeDisableImpact && account.mutationCapabilities.disable.status === "available" ? {
                teamArtifactCustodyLoss: await readTeamArtifactCustodyLossInTx(tx, { accountId: row.id, fence: "read" }),
            } : {}),
            machines: { count: machineCount },
            apiTokens: {
                count: apiTokens._count._all,
                lastUsedAt: apiTokens._max.lastUsedAt?.getTime() ?? null,
            },
            recentEvents: events.status === "ok" ? [...events.result.items] : [],
        },
    };
}
