import { resolveMtlsHomeAdmissionForDecisions } from "@/app/auth/methods/mtlsHomeAdmission";
import { createHash } from "node:crypto";
import type { HomeMtlsMappingReviewV1 } from "@happier-dev/protocol/home/governance";
import { HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1 } from "@happier-dev/protocol/home/governance";
import { readHomeTrustedProxies } from "@happier-dev/protocol/serverConfig/serverConfigCodec";

import {
    ACCOUNT_DISPLAY_PROFILE_SELECT, resolveAccountDisplayLabelV1,
} from "@/app/account/profile/accountDisplayProfile";
import { resolveEffectiveHomeAuthMethodsInTx } from "@/app/auth/methods/effectiveHomeAuthMethods";
import {
    readAccountLoginViabilityFactsByAccountIdAfterProviderRemovalInTx,
    resolveAvailableAccountAuthenticationMethodIdsForDecisions,
    resolveEffectiveAccountLoginMethodsForDecisions,
} from "@/app/auth/methods/effectiveAccountLoginMethods";
import { type MtlsIdentityChange } from "@/app/auth/providers/accountIdentityLifecycle";
import { API_RATE_LIMIT_GLOBAL_SERVER_CONFIG } from "@/app/api/utils/apiRateLimitDefaults";
import { FEATURE_ENV_KEYS } from "@/app/features/catalog/featureEnvSchema";
import { readAuthMtlsFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import type { HomeGovernancePolicyRecord } from "@/app/home/governance/governancePolicy";
import { readTeamsUsingHomeIdentityMethodsInTx } from "@/app/teams/identity/teamIdentityConnectionProjection";
import { TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

import { isMtlsIdentityEligible, MtlsIdentityProfileSchema, projectMtlsIdentity } from "./mtlsIdentity";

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

export async function planMtlsMappingChangeInTx(tx: Tx, input: Readonly<{
    currentEnv: NodeJS.ProcessEnv;
    proposedEnv: NodeJS.ProcessEnv;
    homeGovernancePolicy: HomeGovernancePolicyRecord;
    accountIds?: readonly string[];
    revision: number;
    confirmation?: string;
    cursor?: string;
}>): Promise<
    | { status: "unaffected" }
    | { status: "review"; review: HomeMtlsMappingReviewV1 }
    | { status: "conflict" }
    | { status: "apply"; changes: readonly MtlsIdentityChange[] }
> {
    const currentMapping = normalizedMapping(input.currentEnv);
    const proposedMapping = normalizedMapping(input.proposedEnv);
    if (JSON.stringify(currentMapping) === JSON.stringify(proposedMapping)) return { status: "unaffected" };

    const rows = await tx.accountIdentity.findMany({
        where: { provider: "mtls" },
        select: { id: true, accountId: true, providerUserId: true, providerLogin: true, profile: true, updatedAt: true },
        orderBy: { accountId: "asc" },
    });

    const admitted = new Set(input.accountIds ?? []);
    if (admitted.size !== rows.length || rows.some(row => !admitted.has(row.accountId))) {
        throw new TransactionReplayRequiredError("transaction-account-audience-changed");
    }

    const current = readAuthMtlsFeatureEnv(input.currentEnv);
    const proposed = readAuthMtlsFeatureEnv(input.proposedEnv);
    const options = { homeGovernancePolicy: input.homeGovernancePolicy };
    const before = await resolveEffectiveHomeAuthMethodsInTx(tx, { ...options, env: input.currentEnv });
    const after = await resolveEffectiveHomeAuthMethodsInTx(tx, { ...options, env: input.proposedEnv });
    if (before.status !== "ready" || after.status !== "ready") return { status: "conflict" };
    const currentDecisions = before.decisions;
    const proposedDecisions = after.decisions;
    const occupiesSubject = new Map(rows.map(row => [row.providerUserId, row.accountId]));
    const targets = new Map<string, number>();
    const impactByAccount = new Map<string, Proposed>();
    const sourceChanged = currentMapping.source !== proposedMapping.source;
    const evidenceChanged = sourceChanged || currentMapping.format !== proposedMapping.format
        || JSON.stringify(currentMapping.issuers) !== JSON.stringify(proposedMapping.issuers)
        || JSON.stringify(currentMapping.domains) !== JSON.stringify(proposedMapping.domains);
    const inputChanged = JSON.stringify(currentMapping.legacyInput) !== JSON.stringify(proposedMapping.legacyInput);
    for (const row of rows) {
        const profile = MtlsIdentityProfileSchema.safeParse(row.profile);
        const oldIdentity = profile.success ? projectMtlsIdentity(profile.data, current) : null;
        const nextIdentity = profile.success ? projectMtlsIdentity(profile.data, proposed) : null;
        const hasProposedEvidenceClass = (proposedMapping.format !== "legacy_headers")
            === (nextIdentity?.profile.evidence === "verified_leaf_v1");
        const requiresRelink = !oldIdentity || oldIdentity.providerUserId !== row.providerUserId || !isMtlsIdentityEligible(oldIdentity, current)
            || !nextIdentity || !isMtlsIdentityEligible(nextIdentity, proposed)
            || (sourceChanged && proposedMapping.source === "fingerprint")
            || !hasProposedEvidenceClass
            || (inputChanged && currentMapping.format === "legacy_headers" && proposedMapping.format === "legacy_headers");
        if (!evidenceChanged && !inputChanged) {
            impactByAccount.set(row.accountId, { accountId: row.accountId, status: "automatic", reason: null,
                next: { providerUserId: row.providerUserId, providerLogin: row.providerLogin, profile: profile.success ? profile.data : {} },
            });
            continue;
        }
        if (requiresRelink || !nextIdentity) {
            impactByAccount.set(row.accountId, { accountId: row.accountId, status: "needs_attention", reason: "relink_required", next: null });
            continue;
        }
        targets.set(nextIdentity.providerUserId, (targets.get(nextIdentity.providerUserId) ?? 0) + 1);
        impactByAccount.set(row.accountId, { accountId: row.accountId, status: "automatic", reason: null, next: nextIdentity });
    }

    for (const [accountId, entry] of impactByAccount) {
        if (!entry.next) continue;
        const occupant = occupiesSubject.get(entry.next.providerUserId);
        if ((occupant && occupant !== accountId) || (targets.get(entry.next.providerUserId) ?? 0) > 1) {
            impactByAccount.set(accountId, { ...entry, status: "blocked", reason: "collision", next: null });
        }
    }

    const readFacts = await readAccountLoginViabilityFactsByAccountIdAfterProviderRemovalInTx(tx, {
        accountIds: rows.map(row => row.accountId), env: input.currentEnv,
        excludedProviderId: null, identityEligibility: "current",
    });
    const accountsLosingTeamProof: string[] = [];
    for (const [accountId, entry] of impactByAccount) {
        const facts = readFacts.get(accountId);
        if (!facts) continue;
        const before = resolveEffectiveAccountLoginMethodsForDecisions(currentDecisions, facts);
        const proposedFacts = entry.next ? facts : {
            ...facts, providerIdentities: facts.providerIdentities.filter(identity => identity.providerId !== "mtls"),
        };
        const after = resolveEffectiveAccountLoginMethodsForDecisions(proposedDecisions, proposedFacts);
        if (resolveAvailableAccountAuthenticationMethodIdsForDecisions(currentDecisions, facts).includes("mtls")
            && !resolveAvailableAccountAuthenticationMethodIdsForDecisions(proposedDecisions, proposedFacts).includes("mtls")) {
            accountsLosingTeamProof.push(accountId);
        }
        if (entry.status !== "blocked" && before.viable && !after.viable) {
            impactByAccount.set(accountId, { ...entry, status: "blocked", reason: "last_login", next: null });
        }
    }

    const withdrawsMethod = resolveMtlsHomeAdmissionForDecisions(currentDecisions).teamProof.available
        && !resolveMtlsHomeAdmissionForDecisions(proposedDecisions).teamProof.available;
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
    const confirmation = counts.blocked || counts.needsAttention || blocksTeam
        ? null
        : createHash("sha256").update(JSON.stringify([
            input.revision, currentMapping, proposedMapping,
            rows.map(row => [row.id, row.updatedAt.toISOString(), impactByAccount.get(row.accountId)?.next?.providerUserId]),
        ])).digest("hex");
    if (input.confirmation) {
        if (confirmation !== input.confirmation) return { status: "conflict" };
        const changes = rows.flatMap(row => {
            const next = impactByAccount.get(row.accountId)?.next;
            if (!next || (next.providerUserId === row.providerUserId && next.providerLogin === row.providerLogin)) return [];
            const { updatedAt: _updatedAt, ...current } = row;
            return [{ current, next }];
        });
        return { status: "apply", changes };
    }

    const cursorIndex = input.cursor === undefined ? -1 : entries.findIndex(entry => entry.accountId === input.cursor);
    if (input.cursor !== undefined && cursorIndex < 0) return { status: "conflict" };
    const page = entries.slice(cursorIndex + 1, cursorIndex + 1 + HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1);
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
