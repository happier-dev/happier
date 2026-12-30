import { resolveMtlsHomeAdmissionForDecisions } from "@/app/auth/methods/mtlsHomeAdmission";
import { createHash } from "node:crypto";
import type { HomeMtlsMappingReviewV1 } from "@happier-dev/protocol/home/governance";
import { HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1 } from "@happier-dev/protocol/home/governance";
import { readHomeTrustedProxies } from "@happier-dev/protocol/serverConfig/serverConfigCodec";

import {
    ACCOUNT_DISPLAY_PROFILE_SELECT, resolveAccountDisplayLabelV1,
} from "@/app/account/profile/accountDisplayProfile";
import { compareHomeAuthenticationPolicyMethodsInTx } from "@/app/auth/methods/effectiveHomeAuthMethods";
import {
    checkAccountRetainsLoginRouteForDecisions,
    readAccountLoginViabilityFactsByAccountIdAfterProviderRemovalInTx,
    resolveAvailableAccountAuthenticationMethodIdsForDecisions,
    resolveEffectiveAccountLoginMethodsForDecisions,
    type AccountLoginViabilityFacts,
} from "@/app/auth/methods/effectiveAccountLoginMethods";
import { readMtlsMappingIdentitiesInTx, type MtlsIdentityChange } from "@/app/auth/providers/accountIdentityLifecycle";
import { API_RATE_LIMIT_GLOBAL_SERVER_CONFIG } from "@/app/api/utils/apiRateLimitDefaults";
import { FEATURE_ENV_KEYS } from "@/app/features/catalog/featureEnvSchema";
import { readAuthMtlsFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { readRecordedHomeCertificateMapping } from "@/app/home/settings/homeConfigOverlay";
import type { HomeGovernancePolicyRecord } from "@/app/home/governance/governancePolicy";
import { readTeamsUsingHomeIdentityMethodsInTx } from "@/app/teams/identity/teamIdentityConnectionProjection";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

import { isMtlsIdentityEligible, isMtlsLinkBindingRefused, isMtlsLinkRefusedAtSignIn, MtlsIdentityProfileSchema, projectMtlsIdentity } from "./mtlsIdentity";

const keys = FEATURE_ENV_KEYS;
const proxyKey = API_RATE_LIMIT_GLOBAL_SERVER_CONFIG.HAPPIER_SERVER_TRUST_PROXY.key;

const mappingKeys = new Set<string>([
    proxyKey, keys.authMtlsMode, keys.authMtlsForwardedFormat, keys.authMtlsIdentitySource, keys.authMtlsTrustForwardedHeaders,
    keys.authMtlsAllowedIssuers, keys.authMtlsAllowedEmailDomains, keys.authMtlsForwardedEmailHeader,
    keys.authMtlsForwardedUpnHeader, keys.authMtlsForwardedIssuerHeader, keys.authMtlsForwardedSubjectHeader,
    keys.authMtlsForwardedFingerprintHeader,
]);

export function isMtlsMappingSetting(key: string): boolean {
    return mappingKeys.has(key);
}

function normalizedMapping(env: NodeJS.ProcessEnv) {
    const config = readAuthMtlsFeatureEnv(env);
    const sortedSet = (values: readonly string[]) => [...new Set(values)].sort();
    const gateway = readHomeTrustedProxies(env[proxyKey]);
    return {
        gateway: gateway.kind === "list" ? sortedSet(gateway.addresses) : gateway.kind,
        mode: config.mode,
        source: config.identitySource,
        format: config.forwardedFormat,
        trust: config.trustForwardedHeaders,
        issuers: sortedSet(config.allowedIssuers),
        domains: sortedSet(config.allowedEmailDomains),
        legacyInput: config.forwardedFormat === "legacy_headers" ? [
            config.forwardedEmailHeader, config.forwardedUpnHeader, config.forwardedIssuerHeader,
            config.forwardedSubjectHeader, config.forwardedFingerprintHeader,
        ] : null,
    };
}

type ImpactItem = HomeMtlsMappingReviewV1["impact"]["items"][number];
type Proposed = Omit<ImpactItem, "displayName"> & { next: MtlsIdentityChange["next"] | null };

function withMtlsSignInRefusal(facts: AccountLoginViabilityFacts, refusedAtSignIn: boolean): AccountLoginViabilityFacts {
    if (!refusedAtSignIn) return facts;
    return {
        ...facts,
        providerIdentities: facts.providerIdentities.map(identity =>
            identity.providerId === "mtls" ? { ...identity, refusedAtSignIn } : identity),
    };
}

export async function planMtlsMappingChangeInTx(tx: Tx, input: Readonly<{
    currentEnv: NodeJS.ProcessEnv;
    currentAfterRestartEnv: NodeJS.ProcessEnv | undefined;
    proposedEnv: NodeJS.ProcessEnv;
    afterRestartEnv?: NodeJS.ProcessEnv;
    homeGovernancePolicy: HomeGovernancePolicyRecord;
    hasOtherLiveSettingsChanges: boolean;
    accountIds?: readonly string[];
    revision: number;
    confirmation?: string;
    cursor?: string;
}>): Promise<
    | { status: "unaffected" }
    | { status: "review"; review: HomeMtlsMappingReviewV1 }
    | { status: "conflict" }
    | { status: "refused"; code: "account_would_lose_all_login_routes" }
    | { status: "apply"; apply: () => Promise<void> }
> {
    const currentMapping = normalizedMapping(input.currentEnv);
    const runningMapping = normalizedMapping(input.proposedEnv);
    const proposedMapping = input.afterRestartEnv === undefined ? runningMapping : normalizedMapping(input.afterRestartEnv);
    const savedMapping = input.currentAfterRestartEnv === undefined ? currentMapping : normalizedMapping(input.currentAfterRestartEnv);
    const currentRecorded = readRecordedHomeCertificateMapping(input.currentEnv);
    const proposedRecorded = readRecordedHomeCertificateMapping(input.proposedEnv);
    const recordingMapping = (currentRecorded.source === undefined && proposedRecorded.source !== undefined)
        || (currentRecorded.format === undefined && proposedRecorded.format !== undefined);
    if (!recordingMapping && JSON.stringify(currentMapping) === JSON.stringify(runningMapping)
        && JSON.stringify(savedMapping) === JSON.stringify(proposedMapping)) return { status: "unaffected" };

    const mapping = await readMtlsMappingIdentitiesInTx(tx, input.accountIds ?? []);
    const { rows } = mapping;

    const current = readAuthMtlsFeatureEnv(input.currentEnv);
    const proposed = readAuthMtlsFeatureEnv(input.proposedEnv);
    if (input.homeGovernancePolicy.authentication.status === "unreadable") return { status: "conflict" };
    const policy = { homeGovernancePolicy: input.homeGovernancePolicy };
    const { current: before, prospectiveLoginDecisions } = await compareHomeAuthenticationPolicyMethodsInTx(tx, {
        ...policy,
        env: input.currentEnv,
        prospectiveEnv: input.proposedEnv,
        afterRestartEnv: input.afterRestartEnv,
        refreshProviderInventory: input.hasOtherLiveSettingsChanges,
        prospective: input.homeGovernancePolicy.authentication,
    });
    if (before.status !== "ready" || prospectiveLoginDecisions === null) return { status: "conflict" };
    const currentDecisions = before.decisions;
    const { running: proposedDecisions, afterRestart: afterRestartDecisions } = prospectiveLoginDecisions;
    const impactByAccount = new Map<string, Proposed>();
    const sourceChanged = currentMapping.source !== proposedMapping.source;
    const evidenceChanged = sourceChanged || currentMapping.format !== proposedMapping.format
        || JSON.stringify(currentMapping.issuers) !== JSON.stringify(proposedMapping.issuers)
        || JSON.stringify(currentMapping.domains) !== JSON.stringify(proposedMapping.domains);
    const inputChanged = JSON.stringify(currentMapping.legacyInput) !== JSON.stringify(proposedMapping.legacyInput);
    const gatewayChanged = JSON.stringify(currentMapping.gateway) !== JSON.stringify(proposedMapping.gateway);
    const gatewayOnly = !recordingMapping && !evidenceChanged && !inputChanged
        && currentMapping.mode === proposedMapping.mode && currentMapping.trust === proposedMapping.trust;
    for (const row of rows) {
        const profile = MtlsIdentityProfileSchema.safeParse(row.profile);
        const oldIdentity = profile.success ? projectMtlsIdentity(profile.data, current) : null;
        const nextIdentity = profile.success ? projectMtlsIdentity(profile.data, proposed) : null;
        const hasProposedEvidenceClass = (proposedMapping.format !== "legacy_headers")
            === (nextIdentity?.profile.evidence === "verified_leaf_v1");
        // A link the proposed rule already accepts moves nowhere, whatever the current rule says about it.
        const fitsCurrent = oldIdentity?.providerUserId === row.providerUserId && isMtlsIdentityEligible(oldIdentity, current);
        const mustMove = isMtlsLinkRefusedAtSignIn(input.proposedEnv, row, proposed);
        const requiresRelink = !nextIdentity || !isMtlsIdentityEligible(nextIdentity, proposed)
            || (mustMove && (!fitsCurrent || (sourceChanged && proposedMapping.source === "fingerprint")))
            || !hasProposedEvidenceClass
            || (inputChanged && currentMapping.format === "legacy_headers" && proposedMapping.format === "legacy_headers");
        if (!evidenceChanged && !inputChanged && (!recordingMapping || !requiresRelink)) {
            impactByAccount.set(row.accountId, { accountId: row.accountId, status: "automatic", reason: null,
                next: { providerUserId: row.providerUserId, providerLogin: row.providerLogin, profile: profile.success ? profile.data : {} },
            });
            continue;
        }
        if (requiresRelink || !nextIdentity) {
            impactByAccount.set(row.accountId, { accountId: row.accountId, status: "needs_attention", reason: "relink_required", next: null });
            continue;
        }
        impactByAccount.set(row.accountId, { accountId: row.accountId, status: "automatic", reason: null, next: nextIdentity });
    }

    const checked = mapping.prepareChanges(accountId => impactByAccount.get(accountId)?.next ?? null);
    if (checked.status === "collision") {
        for (const accountId of checked.accountIds) {
            const entry = impactByAccount.get(accountId)!;
            impactByAccount.set(accountId, { ...entry, status: "blocked", reason: "collision", next: null });
        }
    }

    const readFacts = await readAccountLoginViabilityFactsByAccountIdAfterProviderRemovalInTx(tx, {
        accountIds: rows.map(row => row.accountId), env: input.currentEnv,
        excludedProviderId: null, identityEligibility: "current", judgesCertificateLinks: true,
    });
    const accountsLosingTeamProof: string[] = [];
    for (const row of rows) {
        const { accountId } = row;
        const entry = impactByAccount.get(accountId)!;
        const facts = readFacts.get(accountId);
        if (!facts) continue;
        const currentFacts = withMtlsSignInRefusal(facts, isMtlsLinkBindingRefused(input.currentEnv, row, current));
        const before = resolveEffectiveAccountLoginMethodsForDecisions(currentDecisions, currentFacts);
        const proposedFacts = entry.next
            ? withMtlsSignInRefusal(facts, isMtlsLinkBindingRefused(input.proposedEnv, {
                ...entry.next, eligibilityStatus: row.eligibilityStatus,
            }, proposed))
            : { ...facts, providerIdentities: facts.providerIdentities.filter(identity => identity.providerId !== "mtls") };
        const verdict = checkAccountRetainsLoginRouteForDecisions(prospectiveLoginDecisions, proposedFacts);
        if (resolveAvailableAccountAuthenticationMethodIdsForDecisions(currentDecisions, facts).includes("mtls")
            && (!resolveAvailableAccountAuthenticationMethodIdsForDecisions(proposedDecisions, proposedFacts).includes("mtls")
                || (afterRestartDecisions !== null
                    && !resolveAvailableAccountAuthenticationMethodIdsForDecisions(afterRestartDecisions, proposedFacts).includes("mtls")))) {
            accountsLosingTeamProof.push(accountId);
        }
        if (entry.status !== "blocked" && before.viable && !verdict.ok) {
            if (gatewayChanged && !evidenceChanged && !inputChanged
                && verdict.reason === "account_would_lose_all_login_routes") {
                return { status: "refused", code: verdict.reason };
            }
            impactByAccount.set(accountId, { ...entry, status: "blocked", reason: "last_login", next: null });
        }
    }

    const withdrawsMethod = resolveMtlsHomeAdmissionForDecisions(currentDecisions).teamProof.available
        && (!resolveMtlsHomeAdmissionForDecisions(proposedDecisions).teamProof.available
            || (afterRestartDecisions !== null && !resolveMtlsHomeAdmissionForDecisions(afterRestartDecisions).teamProof.available));
    let blocksTeam = false;
    if (withdrawsMethod || accountsLosingTeamProof.length > 0) {
        const uses = (await readTeamsUsingHomeIdentityMethodsInTx(tx, ["mtls"])).get("mtls") ?? [];
        blocksTeam = withdrawsMethod && uses.length > 0;
        const teams = new Set(uses.map(use => use.teamId));
        if (teams.size > 0) {
            for (const accountIds of portableQueryChunks({ values: accountsLosingTeamProof, bindingsPerValue: 1, fixedBindings: 1 })) {
                const memberships = await tx.teamMembership.findMany({
                    where: { accountId: { in: [...accountIds] }, status: "active" },
                    select: { accountId: true, teamId: true },
                });
                for (const membership of memberships) {
                    const entry = impactByAccount.get(membership.accountId);
                    if (entry && teams.has(membership.teamId) && entry.status !== "blocked") {
                        impactByAccount.set(entry.accountId, { ...entry, status: "blocked", reason: "team_required", next: null });
                    }
                }
            }
        }
    }

    if (rows.length === 0 && !blocksTeam) return { status: "unaffected" };
    const entries = [...impactByAccount.values()];
    const counts = { automatic: 0, needsAttention: 0, blocked: 0 };
    for (const entry of entries) {
        if (entry.status === "automatic") counts.automatic += 1;
        else if (entry.status === "needs_attention") counts.needsAttention += 1;
        else counts.blocked += 1;
    }
    if (gatewayOnly && !blocksTeam && counts.blocked === 0) return { status: "unaffected" };
    const confirmation = counts.blocked || counts.needsAttention || blocksTeam
        ? null
        : createHash("sha256").update(JSON.stringify([
            input.revision, currentMapping, proposedMapping,
            rows.map(row => [row.id, row.updatedAt.toISOString(), impactByAccount.get(row.accountId)?.next?.providerUserId]),
        ])).digest("hex");
    if (input.confirmation) {
        if (confirmation !== input.confirmation || checked.status !== "ready") return { status: "conflict" };
        return { status: "apply", apply: checked.apply };
    }

    const cursorIndex = input.cursor === undefined ? -1 : entries.findIndex(entry => entry.accountId === input.cursor);
    if (input.cursor !== undefined && cursorIndex < 0) return { status: "conflict" };
    // A current client reveals the affected people from this response. Honor a cursor
    // from a review already opened against an older server.
    const page = input.cursor === undefined
        ? entries
        : entries.slice(cursorIndex + 1, cursorIndex + 1 + HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1);
    const labels = new Map<string, string | null>();
    for (const ids of portableQueryChunks({ values: page.map(entry => entry.accountId), bindingsPerValue: 1 })) {
        for (const row of await tx.account.findMany({ where: { id: { in: [...ids] } }, select: ACCOUNT_DISPLAY_PROFILE_SELECT })) {
            labels.set(row.id, resolveAccountDisplayLabelV1(row));
        }
    }
    return {
        status: "review",
        review: {
            error: "home_mtls_mapping_review",
            confirmation,
            impact: {
                counts,
                ...(blocksTeam ? { teamRequiresCertificate: true as const } : {}),
                nextCursor: entries.length > cursorIndex + 1 + page.length ? page.at(-1)?.accountId ?? null : null,
                items: page.map(({ accountId, status, reason }) => ({ accountId, status, reason, displayName: labels.get(accountId) ?? null })),
            },
        },
    };
}
