import { projectTeamCredentialBrokerPersonSource, isSavedDeploymentShareDelivery } from './sourceResolution';
import { brokerPermissionWithdrawalRowSelect, removeTeamCredentialRecipientRowsInTx } from './privateBrokerRecipient';
import { deleteTeamCredentialUsageCountersForLimitsInTx } from './teamCredentialUsageCounters';
import { isDeepStrictEqual } from "node:util";
import { z } from 'zod/mini';
import { TeamCredentialSessionUsePolicyV1Schema, TeamCredentialRequestPolicyV1Schema, TeamCredentialResourceReplacementV1Schema, TeamCredentialResourceUpdateInputV1Schema, type TeamCredentialDeliveryPolicyV1, type TeamCredentialResourceUpdateInputV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { readTeamCredentialSourceBinding } from './sourceBindingRead';
import { isTeamCredentialAudienceNarrowing, narrowTeamCredentialAudience, readTeamCredentialAudience, readTeamCredentialDeliveryConfiguration, serializeTeamCredentialAudience, serializeTeamCredentialAudienceWithAutomationScopes } from './resourceDeliveryRead';
import { TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { storageSql } from "@/storage/storageSql";
import { acquireTeamMembershipAccountAdmissionInTx } from "../memberships/membershipService";
import { AccountStatus } from "@/storage/enums.generated";
import { acquireTeamMutationLockInTx, resolveTeamActorContextInTx, type TeamOperationAuthenticationContext } from "../actorContext";
import { admitAccountCredentialResourceCustodianInTx, isTeamCredentialResourceOutsider } from "./resourceAccess";
import { resolveTeamCredentialCapabilities } from "../capabilities";
import { admitTeamCredentialAccountResourceMutationInTx, publishTeamCredentialResourceChangedInTx } from "./resourcePublication";
import { publishNativeCredentialPolicyChangesInTx, readNativeCredentialPolicyPublicationAccountIdsInTx } from "./nativePolicyChanges";
import { recordTeamCredentialResourceActivityInTx, teamCredentialResourceActivityScope } from "./resourceActivity";
import { readTeamCredentialBrokerPlacement, validateTeamCredentialBrokerPlacementForSaveInTx } from "./brokerPlacementResolver";
import { qualifyTeamCredentialOperationInTx } from "./resourceRead";
import { resolveTeamCredentialResourceSourceInTx } from "./resourceSourceResolver";
import {
    readTeamCredentialAccountGrantsInTx,
    validateTeamCredentialAudienceDraftInTx,
    writeTeamCredentialAccountGrantsInTx,
} from "./resourceAudience";
import { retainEntitledTeamCredentialRecipientMaterialInTx } from "./recipientMaterial";
import { readTeamCredentialUsageLimitSubjectsInTx, validateTeamCredentialUsageLimitDraftInTx } from "./resourceLimits";
import {
    findTeamCredentialUsageLimitCapabilityRefusal,
    resolveCurrentTeamCredentialUsageCapabilitiesForResource,
} from "./usageCapabilities";
import {
    isTeamCredentialRequestPolicySupportEvidenceCurrent,
    normalizeTeamCredentialRequestPolicyForPersistence,
    type TeamCredentialRequestPolicySupportEvidence,
} from "./resourceRequestPolicySupport";
import {
    prepareTeamCredentialResourceDisplayNameForWriteInTx,
    readTeamCredentialResourceDisplayNameStored,
} from './privateLabels';

const NULLABLE_REQUEST_POLICY_SCHEMA = z.nullable(TeamCredentialRequestPolicyV1Schema);

export type UpdateTeamCredentialResourceInput = TeamCredentialResourceUpdateInputV1;

export type UpdateTeamCredentialResourceResult =
    | Readonly<{ ok: false; error: 'access_only_expiry_unavailable'; message?: string }>
    | Readonly<{ ok: true; resourceId: string; revision: number }>
    | Readonly<{ ok: false; error: "resource_not_found" | "resource_forbidden" | "resource_changed" | "invalid_resource_input" | "invalid_audience" | "invalid_limit" | "subject_not_in_team" | "token_limit_unavailable" | "cost_limit_unavailable" | "source_replaced_or_missing" | "disclosure_not_allowed" | "broker_unavailable" | "update_required" | "resource_corrupt" | "team_authentication_required" | "team_authentication_policy_unavailable" }>;

type TeamCredentialAuthorityRefusal = Readonly<{
    ok: false;
    error: "resource_forbidden" | "team_authentication_required" | "team_authentication_policy_unavailable";
}>;
type TeamCredentialAuthorityResult = Readonly<{ ok: true }> | TeamCredentialAuthorityRefusal;
type TeamCredentialActor = NonNullable<Awaited<ReturnType<typeof resolveTeamActorContextInTx>>>;

/**
 * A custodian's consent to expand or retarget their own credential (widen
 * route consent, select another source or broker location, run the saved test)
 * is current Team participation: the custodian may offer credentials in this
 * unarchived Team and satisfies its authentication policy.
 */
export async function authorizeTeamCredentialCustodianConsentInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; actorAccountId: string; authentication: TeamOperationAuthenticationContext; actor?: TeamCredentialActor | null }>,
): Promise<TeamCredentialAuthorityResult> {
    const actor = input.actor !== undefined ? input.actor : await resolveTeamActorContextInTx(tx, {
        teamId: input.teamId,
        actorAccountId: input.actorAccountId,
    });
    if (actor === null || !resolveTeamCredentialCapabilities({ ...actor, teamArchivedAt: actor.team.archivedAt }).offerOwnCredential) {
        return { ok: false, error: "resource_forbidden" };
    }
    const qualification = await qualifyTeamCredentialOperationInTx(tx, actor, input.authentication);
    return qualification.ok ? { ok: true } : qualification;
}

/**
 * The one update authority decision shared by patch and replacement.
 *
 * Withdrawal (disabling the resource or narrowing route consent) stays
 * available to the active source custodian even after they leave the Team, so
 * they can always take their own credential out of service. Every expanding or
 * retargeting custodian change needs current custodian consent, and every
 * manager-owned change needs a qualified Team manager. Only an active custodian
 * or a qualified manager is admitted to read stored row state.
 */
async function resolveTeamCredentialUpdateAuthorityInTx(
    tx: Tx,
    input: Readonly<{
        resource: Readonly<{ teamId: string | null; custodianAccountId: string }>;
        actorAccountId: string;
        authentication: TeamOperationAuthenticationContext;
    }>,
) {
    const { teamId } = input.resource;
    if (teamId === null) {
        if (!await admitAccountCredentialResourceCustodianInTx(tx, {
            custodianAccountId: input.resource.custodianAccountId, actorAccountId: input.actorAccountId,
        })) {
            return { ok: false as const, error: "resource_forbidden" as const };
        }
        const allow = (): Promise<TeamCredentialAuthorityResult> => Promise.resolve({ ok: true });
        return { ok: true as const, isCustodian: true, requireManager: allow, requireCustodianConsent: allow, requireWithdrawal: allow };
    }
    const actor = await resolveTeamActorContextInTx(tx, {
        teamId,
        actorAccountId: input.actorAccountId,
    });
    const canManageStructurally = actor !== null
        && resolveTeamCredentialCapabilities({ ...actor, teamArchivedAt: actor.team.archivedAt }).manageCredentials;
    const isCustodian = input.resource.custodianAccountId === input.actorAccountId;
    const isActiveCustodian = isCustodian && (
        actor !== null
            ? actor.accountStatus === AccountStatus.active
            : (await tx.account.findUnique({ where: { id: input.actorAccountId }, select: { status: true } }))?.status === AccountStatus.active
    );
    let manager: Promise<TeamCredentialAuthorityResult> | undefined;
    let consent: Promise<TeamCredentialAuthorityResult> | undefined;
    const requireManager = (): Promise<TeamCredentialAuthorityResult> => manager ??= actor === null || !canManageStructurally
        ? Promise.resolve({ ok: false, error: "resource_forbidden" })
        : qualifyTeamCredentialOperationInTx(tx, actor, input.authentication)
            .then((result): TeamCredentialAuthorityResult => result.ok ? { ok: true } : result);
    const requireCustodianConsent = (): Promise<TeamCredentialAuthorityResult> => consent ??= !isActiveCustodian
        ? Promise.resolve({ ok: false, error: "resource_forbidden" })
        : authorizeTeamCredentialCustodianConsentInTx(tx, {
            teamId,
            actorAccountId: input.actorAccountId,
            authentication: input.authentication,
            actor,
        });
    const requireWithdrawal = (): Promise<TeamCredentialAuthorityResult> => isActiveCustodian
        ? Promise.resolve({ ok: true })
        : requireManager();
    if (!canManageStructurally && !isActiveCustodian) {
        return { ok: false as const, error: isTeamCredentialResourceOutsider({
            actor, custodianAccountId: input.resource.custodianAccountId, actorAccountId: input.actorAccountId,
        }) ? "resource_not_found" as const : "resource_forbidden" as const };
    }
    // An actor admitted only as a manager qualifies before any stored-row
    // state is disclosed; the active custodian may read its own resource.
    if (!isActiveCustodian) {
        const qualified = await requireManager();
        if (!qualified.ok) return qualified;
    }
    return { ok: true as const, isCustodian, requireManager, requireCustodianConsent, requireWithdrawal };
}

/** Keeping or removing routes in their stored order withdraws; adding or reordering is consent. */
function withdrawsRouteConsent(
    stored: TeamCredentialDeliveryPolicyV1,
    next: TeamCredentialDeliveryPolicyV1,
): boolean {
    const kept = stored.preferredAllowedModes.filter(route => next.preferredAllowedModes.includes(route));
    return isDeepStrictEqual(kept, next.preferredAllowedModes);
}

function parseJson(value: string | null): unknown {
    if (value === null) return null;
    try { return JSON.parse(value) as unknown; } catch { return undefined; }
}

function sortedAudience<T extends { deliveryMode: string }>(rows: readonly T[], id: keyof T): readonly (readonly string[])[] {
    return rows.map((row) => [String(row[id]), row.deliveryMode] as const)
        .sort(([left], [right]) => left.localeCompare(right));
}

async function applyResourceReplacementInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        authentication: TeamOperationAuthenticationContext;
        resource: NonNullable<Awaited<ReturnType<Tx["teamCredentialResource"]["findUnique"]>>>;
        expectedRevision: number;
        replacement: NonNullable<TeamCredentialResourceUpdateInputV1['replacement']>;
        quotaVisible: boolean | undefined;
        currentAccountGrants: Awaited<ReturnType<typeof readTeamCredentialAccountGrantsInTx>>;
        authority: Extract<Awaited<ReturnType<typeof resolveTeamCredentialUpdateAuthorityInTx>>, { ok: true }>;
        requestPolicySupport?: TeamCredentialRequestPolicySupportEvidence;
    }>,
): Promise<UpdateTeamCredentialResourceResult> {
    const resource = input.resource;
    const { authority } = input;
    if (resource.revision !== input.expectedRevision) return { ok: false, error: "resource_changed" };

    const storedSource = readTeamCredentialSourceBinding(resource.sourceBindingJson);
    const storedPolicy = parseJson(resource.requestPolicyJson);
    const storedDelivery = readTeamCredentialDeliveryConfiguration(resource.disclosureCeiling);
    const storedSessionPolicy = TeamCredentialSessionUsePolicyV1Schema.safeParse(resource.sessionUsePolicy);
    const storedRequestPolicy = NULLABLE_REQUEST_POLICY_SCHEMA.safeParse(storedPolicy);
    const storedPlacement = readTeamCredentialBrokerPlacement(resource);
    const storedDisplayName = readTeamCredentialResourceDisplayNameStored(resource.displayName);
    if (!storedSource.success || !storedDelivery.success || !storedSessionPolicy.success
        || !storedRequestPolicy.success || !storedPlacement.ok || storedDisplayName === null) {
        return { ok: false, error: "resource_corrupt" };
    }

    const currentGroups = await tx.teamCredentialGroupGrant.findMany({
        where: { resourceId: resource.id },
        select: { teamGroupId: true, deliveryMode: true, allowTeamAutomations: true },
    });
    const currentMembers = await tx.teamCredentialMemberGrant.findMany({
        where: { resourceId: resource.id },
        select: { teamMembershipId: true, deliveryMode: true, allowTeamAutomations: true },
    });
    const currentLimits = await tx.teamCredentialUsageLimit.findMany({
        where: { resourceId: resource.id },
        select: { id: true, subjectKind: true, subjectId: true, period: true, metric: true, enabled: true },
    });
    const currentAudience = readTeamCredentialAudience({ allMembersDeliveryMode: resource.allMembersDeliveryMode,
        groupGrants: currentGroups, memberGrants: currentMembers, accountGrants: input.currentAccountGrants });
    if (!currentAudience.success) return { ok: false, error: "resource_corrupt" };
    const storedCurrentAudience = serializeTeamCredentialAudience(currentAudience.data);
    // The public summary masks manager-owned fields for custodians. Complete
    // omitted fields from locked storage, never from those presentation values.
    const parsedReplacement = TeamCredentialResourceReplacementV1Schema.safeParse({
        enabled: input.replacement.enabled ?? resource.enabled,
        displayName: input.replacement.displayName ?? storedDisplayName,
        sessionUsePolicy: input.replacement.sessionUsePolicy ?? storedSessionPolicy.data,
        requestPolicy: input.replacement.requestPolicy === undefined ? storedRequestPolicy.data : input.replacement.requestPolicy,
        allMembersAllowedRoutes: input.replacement.allMembersAllowedRoutes === undefined
            ? currentAudience.data.allMembersAllowedRoutes : input.replacement.allMembersAllowedRoutes,
        groupGrants: input.replacement.groupGrants ?? currentAudience.data.groupGrants,
        memberGrants: input.replacement.memberGrants ?? currentAudience.data.memberGrants,
        accountGrants: input.replacement.accountGrants ?? currentAudience.data.accountGrants,
        usageLimitDelta: input.replacement.usageLimitDelta ?? { upserts: [], deleteIds: [] },
        custodian: input.replacement.custodian,
    });
    if (!parsedReplacement.success) return { ok: false, error: "resource_corrupt" };
    const replacement = parsedReplacement.data;
    const requestedAudience = serializeTeamCredentialAudience(replacement);
    const audienceChanged = storedCurrentAudience.allMembersDeliveryMode !== requestedAudience.allMembersDeliveryMode
        || !isDeepStrictEqual(
            sortedAudience(storedCurrentAudience.groupGrants, "teamGroupId"),
            sortedAudience(requestedAudience.groupGrants, "teamGroupId"),
        )
        || !isDeepStrictEqual(
            sortedAudience(storedCurrentAudience.memberGrants, "teamMembershipId"),
            sortedAudience(requestedAudience.memberGrants, "teamMembershipId"),
        )
        || !isDeepStrictEqual(
            sortedAudience(storedCurrentAudience.accountGrants, "accountId"),
            sortedAudience(requestedAudience.accountGrants, "accountId"),
        );
    const managerOwnedChanged = (!resource.enabled && replacement.enabled)
        || input.replacement.displayName !== undefined
        || resource.sessionUsePolicy !== replacement.sessionUsePolicy
        || !isDeepStrictEqual(storedRequestPolicy.data, replacement.requestPolicy)
        || audienceChanged
        || replacement.usageLimitDelta.upserts.length > 0
        || replacement.usageLimitDelta.deleteIds.length > 0;
    const requestPolicyChanged = !isDeepStrictEqual(storedRequestPolicy.data, replacement.requestPolicy);
    const disablesResource = resource.enabled && !replacement.enabled;

    if (managerOwnedChanged) {
        const managerAuthority = await authority.requireManager();
        if (!managerAuthority.ok) return managerAuthority;
    }
    if (disablesResource) {
        const withdrawal = await authority.requireWithdrawal();
        if (!withdrawal.ok) return withdrawal;
    }

    const custodianBlock = replacement.custodian;
    const nextSource = custodianBlock?.source ?? storedSource.data;
    const nextDeliveryPolicy = custodianBlock?.deliveryPolicy ?? storedDelivery.data.policy;
    const nextPlacement = custodianBlock === undefined ? storedPlacement.placement : custodianBlock.brokerPlacement;
    if (nextSource.kind === 'saved_secret' && !isSavedDeploymentShareDelivery({
        teamId: resource.teamId, brokerPlacement: nextPlacement, deliveryPolicy: nextDeliveryPolicy,
        sessionUsePolicy: replacement.sessionUsePolicy, requestPolicy: replacement.requestPolicy,
    })) return { ok: false, error: 'invalid_resource_input' };
    const sourceChanged = !isDeepStrictEqual(storedSource.data, nextSource);
    const placementChanged = !isDeepStrictEqual(storedPlacement.placement, nextPlacement);
    const retainsCustodianConsent = !sourceChanged && !placementChanged
        && withdrawsRouteConsent(storedDelivery.data.policy, nextDeliveryPolicy);
    if (custodianBlock !== undefined) {
        if (!authority.isCustodian) return { ok: false, error: "resource_forbidden" };
        const custodianAuthority = retainsCustodianConsent
            ? await authority.requireWithdrawal()
            : await authority.requireCustodianConsent();
        if (!custodianAuthority.ok) return custodianAuthority;
    }
    const deliveryPolicyChanged = !isDeepStrictEqual(storedDelivery.data.policy, nextDeliveryPolicy);
    const removesAllowedRoute = storedDelivery.data.policy.preferredAllowedModes.some(route => !nextDeliveryPolicy.preferredAllowedModes.includes(route));
    const nextAudience = removesAllowedRoute
        ? narrowTeamCredentialAudience(replacement, nextDeliveryPolicy.preferredAllowedModes)
        : replacement;
    const storedNextAudience = serializeTeamCredentialAudience(nextAudience);
    const nextAudienceChanged = storedCurrentAudience.allMembersDeliveryMode !== storedNextAudience.allMembersDeliveryMode
        || !isDeepStrictEqual(
            sortedAudience(storedCurrentAudience.groupGrants, "teamGroupId"),
            sortedAudience(storedNextAudience.groupGrants, "teamGroupId"),
        )
        || !isDeepStrictEqual(
            sortedAudience(storedCurrentAudience.memberGrants, "teamMembershipId"),
            sortedAudience(storedNextAudience.memberGrants, "teamMembershipId"),
        )
        || !isDeepStrictEqual(
            sortedAudience(storedCurrentAudience.accountGrants, "accountId"),
            sortedAudience(storedNextAudience.accountGrants, "accountId"),
        );
    const source = await resolveTeamCredentialResourceSourceInTx(tx, {
        custodianAccountId: resource.custodianAccountId,
        source: nextSource,
    });
    if (source.status !== "current") return { ok: false, error: "source_replaced_or_missing" };
    if (nextDeliveryPolicy.preferredAllowedModes.includes('direct') && source.directExportFailure) {
        return { ok: false, error: source.directExportFailure.code, message: source.directExportFailure.message };
    }
    if ((!storedDelivery.data.policy.preferredAllowedModes.includes('direct')
            || (nextSource.kind === 'connected_account' && nextSource.providerPurpose !== undefined))
        && nextDeliveryPolicy.preferredAllowedModes.includes('direct')
        && source.directExportSupport === "unsupported") {
        return { ok: false, error: "disclosure_not_allowed" };
    }
    const nextRequestPolicy = requestPolicyChanged && replacement.requestPolicy !== null
        ? input.requestPolicySupport
            && isTeamCredentialRequestPolicySupportEvidenceCurrent({
                evidence: input.requestPolicySupport,
                source: nextSource,
                sourceCurrentness: source.requestPolicyCurrentness,
            })
            ? normalizeTeamCredentialRequestPolicyForPersistence({
                policy: replacement.requestPolicy,
                models: input.requestPolicySupport.models,
            })
            : null
        : replacement.requestPolicy;
    if (replacement.requestPolicy !== null && nextRequestPolicy === null) {
        return { ok: false, error: "update_required" };
    }
    const requestedRoutes = [
        ...(nextAudience.allMembersAllowedRoutes === null ? [] : [nextAudience.allMembersAllowedRoutes]),
        ...nextAudience.groupGrants.map((grant) => grant.allowedRoutes),
        ...nextAudience.memberGrants.map((grant) => grant.allowedRoutes),
        ...(nextAudience.accountGrants ?? []).map((grant) => grant.allowedRoutes),
    ];
    if (source.directExportSupport === "unsupported"
        && requestedRoutes.some((routes) => routes.includes('direct'))) {
        return { ok: false, error: "disclosure_not_allowed" };
    }
    const audience = await validateTeamCredentialAudienceDraftInTx(tx, {
        teamId: resource.teamId,
        custodianAccountId: resource.custodianAccountId,
        existingAccountGrants: input.currentAccountGrants,
        deliveryPolicy: nextDeliveryPolicy,
        brokerPlacement: nextPlacement,
        hostedBroker: resource.teamId !== null && projectTeamCredentialBrokerPersonSource(source) !== null,
        sessionUsePolicy: replacement.sessionUsePolicy,
        audience: nextAudience,
    });
    if (!audience.ok) return audience;
    const currentAccountIds = new Set(input.currentAccountGrants.map(grant => grant.accountId));
    const recipientAccountIds = storedNextAudience.accountGrants.map(grant => grant.accountId);
    const preparesDisplayName = input.replacement.displayName !== undefined
        || recipientAccountIds.some(accountId => !currentAccountIds.has(accountId));
    const displayName = preparesDisplayName
        ? await prepareTeamCredentialResourceDisplayNameForWriteInTx({
            tx,
            ownerAccountId: input.actorAccountId,
            teamId: resource.teamId,
            recipientAccountIds,
            label: replacement.displayName,
        })
        : { kind: 'ready' as const, label: storedDisplayName, serialized: resource.displayName };
    if (displayName.kind !== 'ready') return { ok: false, error: 'invalid_resource_input' };
    // A replacement may withdraw consent while retaining an unavailable broker.
    // Selecting a broker or granting more authority still needs save readiness.
    const withdrawsFromSavedBroker = retainsCustodianConsent
        && (disablesResource || removesAllowedRoute || (resource.teamId === null && nextAudienceChanged
            && isTeamCredentialAudienceNarrowing(currentAudience.data, nextAudience)))
        && (resource.enabled || !replacement.enabled)
        && replacement.sessionUsePolicy === storedSessionPolicy.data
        && !requestPolicyChanged
        && replacement.usageLimitDelta.upserts.length === 0
        && replacement.usageLimitDelta.deleteIds.length === 0
        && isTeamCredentialAudienceNarrowing(
            narrowTeamCredentialAudience(currentAudience.data, ['brokered']),
            narrowTeamCredentialAudience(nextAudience, ['brokered']),
        );
    if (!withdrawsFromSavedBroker && (placementChanged || requestedRoutes.some(routes => routes.includes('brokered')))) {
        const placement = await validateTeamCredentialBrokerPlacementForSaveInTx(tx, {
            custodianAccountId: resource.custodianAccountId,
            placement: nextPlacement,
        });
        if (!placement.ok) return placement;
    }
    const deleteIds = new Set(replacement.usageLimitDelta.deleteIds);
    const existingLimitsById = new Map(currentLimits.map((limit) => [limit.id, limit]));
    if ([...deleteIds].some((id) => !existingLimitsById.has(id))) return { ok: false, error: "invalid_limit" };
    const limitIdentity = (limit: Readonly<{ subjectKind: string; subjectId: string; period: string; metric: string }>) => (
        JSON.stringify([limit.subjectKind, limit.subjectId, limit.period, limit.metric])
    );
    const existingLimitsByIdentity = new Map(currentLimits.map((limit) => [limitIdentity(limit), limit]));
    const seenUpsertIds = new Set<string>();
    const seenUpsertIdentities = new Set<string>();
    const validatedUpserts: Array<Readonly<{
        existingId: string | null;
        subjectKind: string;
        subjectId: string;
        period: string;
        metric: string;
        maximum: string;
        enabled: boolean;
    }>> = [];
    const usageCapabilities = resolveCurrentTeamCredentialUsageCapabilitiesForResource({
        ...storedNextAudience,
        teamId: resource.teamId,
        sessionUsePolicy: replacement.sessionUsePolicy,
    });
    const usageLimitScope = resource.teamId ?? { teamId: null, accountGrants: storedNextAudience.accountGrants };
    const limitSubjects = await readTeamCredentialUsageLimitSubjectsInTx(tx, usageLimitScope, replacement.usageLimitDelta.upserts);
    for (const limit of replacement.usageLimitDelta.upserts) {
        const identity = limitIdentity(limit);
        if (seenUpsertIdentities.has(identity) || (limit.id !== undefined && seenUpsertIds.has(limit.id))) {
            return { ok: false, error: "invalid_limit" };
        }
        seenUpsertIdentities.add(identity);
        if (limit.id !== undefined) seenUpsertIds.add(limit.id);
        const byId = limit.id === undefined ? null : existingLimitsById.get(limit.id) ?? null;
        const byIdentity = existingLimitsByIdentity.get(identity) ?? null;
        if (limit.id !== undefined && byId === null) return { ok: false, error: "invalid_limit" };
        if (byId !== null && limitIdentity(byId) !== identity) return { ok: false, error: "invalid_limit" };
        if (byId !== null && byIdentity !== null && byIdentity.id !== byId.id) return { ok: false, error: "invalid_limit" };
        const existing = byId ?? byIdentity;
        if (existing !== null && deleteIds.has(existing.id)) return { ok: false, error: "invalid_limit" };
        const validated = await validateTeamCredentialUsageLimitDraftInTx(tx, {
            teamId: resource.teamId,
            limit,
            usageCapabilities,
            subjects: limitSubjects,
        });
        if (!validated.ok) {
            if (validated.error === "subject_not_in_team") {
                return { ok: false, error: "subject_not_in_team" };
            }
            if (validated.error === "token_limit_unavailable") {
                return { ok: false, error: "token_limit_unavailable" };
            }
            if (validated.error === "cost_limit_unavailable") {
                return { ok: false, error: "cost_limit_unavailable" };
            }
            return { ok: false, error: "invalid_limit" };
        }
        validatedUpserts.push({
            existingId: existing?.id ?? null,
            subjectKind: limit.subjectKind,
            subjectId: limit.subjectId,
            period: limit.period,
            metric: limit.metric,
            maximum: validated.maximum,
            enabled: limit.enabled,
        });
    }
    const replacedLimitIds = new Set(validatedUpserts.flatMap((limit) => limit.existingId === null ? [] : [limit.existingId]));
    const retainedLimitRefusal = findTeamCredentialUsageLimitCapabilityRefusal(
        currentLimits.filter((limit) => !deleteIds.has(limit.id) && !replacedLimitIds.has(limit.id)),
        usageCapabilities,
    );
    if (retainedLimitRefusal) return { ok: false, error: retainedLimitRefusal };

    const directAuthorityChanged = sourceChanged
        || storedDelivery.data.policy.preferredAllowedModes.includes('direct') !== nextDeliveryPolicy.preferredAllowedModes.includes('direct')
        || (resource.enabled && !replacement.enabled);
    // `revision` is the authority revision: selection mutations and fresh
    // broker opens use it as their CAS precondition, and every request presents
    // the revision it evaluated against the current resource. Accepted Session
    // bindings and established operations are not locked to it. It advances
    // only when an authority fact changes; a display-name or usage-limit edit
    // keeps it (the CAS precondition still applies). Limits are enforced by
    // usage admission, so an edit must not retire admitted broker jobs.
    const authorityChanged = sourceChanged
        || deliveryPolicyChanged
        || placementChanged
        || resource.enabled !== replacement.enabled
        || resource.sessionUsePolicy !== replacement.sessionUsePolicy
        || requestPolicyChanged
        || nextAudienceChanged;
    const nextRevision = authorityChanged ? input.expectedRevision + 1 : input.expectedRevision;
    const scopedNextAudience = serializeTeamCredentialAudienceWithAutomationScopes(nextAudience, {
        ...resource, groupGrants: currentGroups, memberGrants: currentMembers,
    });
    const updated = await tx.teamCredentialResource.updateMany({
        where: { id: resource.id, revision: input.expectedRevision },
        data: {
            enabled: replacement.enabled,
            quotaVisible: input.quotaVisible,
            displayName: displayName.serialized,
            sourceBindingJson: JSON.stringify(nextSource),
            disclosureCeiling: JSON.stringify({ ...storedDelivery.data, policy: nextDeliveryPolicy }),
            sessionUsePolicy: replacement.sessionUsePolicy,
            requestPolicyJson: !requestPolicyChanged ? resource.requestPolicyJson
                : nextRequestPolicy === null ? null : JSON.stringify(nextRequestPolicy),
            brokerMachineId: nextPlacement?.kind === "machine" ? nextPlacement.machineId : null,
            brokerPoolId: nextPlacement?.kind === "machine_pool" ? nextPlacement.poolId : null,
            allMembersDeliveryMode: scopedNextAudience.allMembersDeliveryMode,
            allMembersAllowTeamAutomations: scopedNextAudience.allMembersAllowTeamAutomations,
            ...(directAuthorityChanged ? { directSourceVersionsJson: null } : {}),
            revision: nextRevision,
        },
    });
    if (updated.count !== 1) return { ok: false, error: "resource_changed" };
    if (nextAudienceChanged && resource.teamId === null) {
        await writeTeamCredentialAccountGrantsInTx(tx, { resourceId: resource.id, grants: storedNextAudience.accountGrants, replace: true });
    } else if (nextAudienceChanged) {
        await tx.teamCredentialGroupGrant.deleteMany({ where: { resourceId: resource.id } });
        await tx.teamCredentialMemberGrant.deleteMany({ where: { resourceId: resource.id } });
        if (scopedNextAudience.groupGrants.length > 0) {
            const rows = scopedNextAudience.groupGrants.map((grant) => ({ resourceId: resource.id, ...grant }));
            for (const chunk of portableQueryChunks({ values: rows, bindingsPerValue: 5 })) {
                await tx.teamCredentialGroupGrant.createMany({ data: [...chunk] });
            }
        }
        if (scopedNextAudience.memberGrants.length > 0) {
            const rows = scopedNextAudience.memberGrants.map((grant) => ({ resourceId: resource.id, ...grant }));
            for (const chunk of portableQueryChunks({ values: rows, bindingsPerValue: 5 })) {
                await tx.teamCredentialMemberGrant.createMany({ data: [...chunk] });
            }
        }
    }
    if (deleteIds.size > 0) {
        for (const chunk of portableQueryChunks({ values: [...deleteIds], bindingsPerValue: 1, fixedBindings: 2 })) {
            await tx.teamCredentialUsageLimit.deleteMany({
                where: { resourceId: resource.id, id: { in: [...chunk] } },
            });
        }
        await deleteTeamCredentialUsageCountersForLimitsInTx(tx, resource.custodianAccountId, [...deleteIds]);
    }
    const limitsToCreate: Array<{
        resourceId: string;
        subjectKind: string;
        subjectId: string;
        period: string;
        metric: string;
        maximum: string;
        enabled: boolean;
    }> = [];
    const limitsToUpdate: Array<{ id: string; maximum: string; enabled: boolean }> = [];
    for (const limit of validatedUpserts) {
        if (limit.existingId !== null) {
            limitsToUpdate.push({
                id: limit.existingId,
                maximum: limit.maximum,
                enabled: limit.enabled,
            });
        } else {
            limitsToCreate.push({
                resourceId: resource.id,
                subjectKind: limit.subjectKind,
                subjectId: limit.subjectId,
                period: limit.period,
                metric: limit.metric,
                maximum: limit.maximum,
                enabled: limit.enabled,
            });
        }
    }
    if (limitsToUpdate.length > 1 && typeof (tx as Partial<Pick<Tx, '$executeRaw'>>).$executeRaw === 'function') {
        const { sql, identifier } = storageSql();
        const table = identifier('TeamCredentialUsageLimit');
        const idCol = identifier('id');
        const resourceIdCol = identifier('resourceId');
        const maximumCol = identifier('maximum');
        const enabledCol = identifier('enabled');
        const updatedAtCol = identifier('updatedAt');
        const now = new Date();
        for (const chunk of portableQueryChunks({ values: limitsToUpdate, bindingsPerValue: 4, fixedBindings: 2 })) {
            const maximumCases = sql.join(
                chunk.map((item) => sql.sql`WHEN ${item.id} THEN ${item.maximum}`),
                ' ',
            );
            const enabledCases = sql.join(
                chunk.map((item) => sql.sql`WHEN ${item.id} THEN ${item.enabled ? sql.raw('TRUE') : sql.raw('FALSE')}`),
                ' ',
            );
            const ids = sql.join(chunk.map((item) => sql.sql`${item.id}`));
            await tx.$executeRaw(sql.sql`
                UPDATE ${table}
                SET ${maximumCol} = CASE ${idCol} ${maximumCases} ELSE ${maximumCol} END,
                    ${enabledCol} = CASE ${idCol} ${enabledCases} ELSE ${enabledCol} END,
                    ${updatedAtCol} = ${now}
                WHERE ${resourceIdCol} = ${resource.id} AND ${idCol} IN (${ids})
            `);
        }
    } else {
        for (const limit of limitsToUpdate) {
            await tx.teamCredentialUsageLimit.update({
                where: { id: limit.id },
                data: { maximum: limit.maximum, enabled: limit.enabled },
            });
        }
    }
    if (limitsToCreate.length > 0) {
        for (const chunk of portableQueryChunks({ values: limitsToCreate, bindingsPerValue: 10, fixedBindings: 1 })) {
            await tx.teamCredentialUsageLimit.createMany({ data: [...chunk] });
        }
    }
    if (directAuthorityChanged) {
        const rows = await tx.teamCredentialRecipientMaterial.findMany({
            where: { resourceId: resource.id }, select: brokerPermissionWithdrawalRowSelect,
        });
        await removeTeamCredentialRecipientRowsInTx(tx, rows, sourceChanged
            ? { kind: 'end', actorAccountId: input.actorAccountId }
            : { kind: 'preserve' });
    }
    if (!sourceChanged && nextAudienceChanged) {
        await retainEntitledTeamCredentialRecipientMaterialInTx(tx, { resourceId: resource.id, actorAccountId: input.actorAccountId });
    }
    // Vendor-native rules keep serving until their controller re-reads the
    // authority, so an authority change wakes it like resource deletion does.
    if (authorityChanged) await publishNativeCredentialPolicyChangesInTx(tx, { resourceIds: [resource.id] });
    await recordTeamCredentialResourceActivityInTx(tx, {
        ...teamCredentialResourceActivityScope(resource),
        resourceId: resource.id,
        kind: "resource_updated",
        actor: { kind: "account", accountId: input.actorAccountId },
        subjectDisplayName: displayName.label,
    });
    await publishTeamCredentialResourceChangedInTx(tx, {
        teamId: resource.teamId, custodianAccountId: resource.custodianAccountId,
        accountIds: resource.teamId === null ? [...new Set([...currentAccountIds, ...recipientAccountIds])] : [input.actorAccountId],
    });
    return { ok: true, resourceId: resource.id, revision: nextRevision };
}

export async function updateTeamCredentialResourceInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        patch: UpdateTeamCredentialResourceInput;
        authentication: TeamOperationAuthenticationContext;
        requestPolicySupport?: TeamCredentialRequestPolicySupportEvidence;
    }>,
): Promise<UpdateTeamCredentialResourceResult> {
    const parsedPatch = TeamCredentialResourceUpdateInputV1Schema.safeParse(input.patch);
    if (!parsedPatch.success) return { ok: false, error: "invalid_resource_input" };
    const patch = parsedPatch.data;
    if (!Number.isSafeInteger(patch.expectedRevision) || patch.expectedRevision < 0) {
        return { ok: false, error: "invalid_resource_input" };
    }
    const resourceIdentity = await tx.teamCredentialResource.findUnique({
        where: { id: patch.resourceId }, select: { id: true, custodianAccountId: true, teamId: true },
    });
    if (!resourceIdentity) return { ok: false, error: "resource_not_found" };
    if (resourceIdentity.teamId === null && resourceIdentity.custodianAccountId !== input.actorAccountId) {
        return { ok: false, error: "resource_not_found" };
    }
    const materializedRecipients = await tx.teamCredentialRecipientMaterial.findMany({
        where: { resourceId: patch.resourceId }, select: { recipientAccountId: true }, distinct: ["recipientAccountId"],
    });
    const nativePolicyAccountIds = await readNativeCredentialPolicyPublicationAccountIdsInTx(tx, { resourceIds: [patch.resourceId] });
    const additionalAccountIds = [...materializedRecipients.map(row => row.recipientAccountId), ...nativePolicyAccountIds];
    const requestedAccountIds = patch.replacement?.accountGrants?.map(grant => grant.accountId) ?? [];
    const currentBeforeAdmission = await readTeamCredentialAccountGrantsInTx(tx, resourceIdentity);
    if (resourceIdentity.teamId === null) {
        await admitTeamCredentialAccountResourceMutationInTx(tx, {
            custodianAccountId: resourceIdentity.custodianAccountId,
            accountIds: [...additionalAccountIds, ...requestedAccountIds, ...currentBeforeAdmission.map(grant => grant.accountId)],
        });
    } else {
        const recheckAdmission = await acquireTeamMembershipAccountAdmissionInTx(tx, {
            discussions: 'unchanged',
            teamId: resourceIdentity.teamId,
            accountIds: [input.actorAccountId, resourceIdentity.custodianAccountId, ...additionalAccountIds],
            membershipIds: patch.replacement?.memberGrants?.map(grant => grant.teamMembershipId) ?? [],
        });
        await acquireTeamMutationLockInTx(tx, resourceIdentity.teamId);
        await recheckAdmission();
    }
    const resource = await tx.teamCredentialResource.findUnique({ where: { id: patch.resourceId } });
    if (!resource) return { ok: false, error: "resource_not_found" };
    if (resource.custodianAccountId !== resourceIdentity.custodianAccountId || resource.teamId !== resourceIdentity.teamId) {
        throw new TransactionReplayRequiredError("transaction-account-audience-changed");
    }
    const authority = await resolveTeamCredentialUpdateAuthorityInTx(tx, {
        resource,
        actorAccountId: input.actorAccountId,
        authentication: input.authentication,
    });
    if (!authority.ok) return authority;
    if (patch.quotaVisible !== undefined) {
        if (!authority.isCustodian) return { ok: false, error: "resource_forbidden" };
        const visibilityAuthority = patch.quotaVisible
            ? await authority.requireCustodianConsent()
            : await authority.requireWithdrawal();
        if (!visibilityAuthority.ok) return visibilityAuthority;
    }
    const currentAccountGrants = await readTeamCredentialAccountGrantsInTx(tx, resource);
    const admittedAccountIds = new Set([...requestedAccountIds, ...currentBeforeAdmission.map(grant => grant.accountId)]);
    if (currentAccountGrants.some(grant => !admittedAccountIds.has(grant.accountId))) {
        throw new TransactionReplayRequiredError("transaction-account-audience-changed");
    }
    if (patch.replacement !== undefined) {
        return applyResourceReplacementInTx(tx, {
            actorAccountId: input.actorAccountId,
            authentication: input.authentication,
            resource,
            expectedRevision: patch.expectedRevision,
            replacement: patch.replacement,
            quotaVisible: patch.quotaVisible,
            currentAccountGrants,
            authority,
            requestPolicySupport: input.requestPolicySupport,
        });
    }
    // A broker Machine is part of the private source binding, and delivery
    // allowance and preference are the custodian's consent. Team managers may
    // administer policy and audience within that allowance, but they neither
    // receive nor set another Account's Machine identity or route consent.
    if ((patch.brokerPlacement !== undefined || patch.deliveryPolicy !== undefined) && !authority.isCustodian) {
        return { ok: false, error: "resource_forbidden" };
    }
    if (patch.displayName !== undefined
        || patch.requestPolicy !== undefined
        || patch.sessionUsePolicy !== undefined
        || patch.enabled === true) {
        const managerAuthority = await authority.requireManager();
        if (!managerAuthority.ok) return managerAuthority;
    }
    if (patch.enabled === false) {
        const withdrawal = await authority.requireWithdrawal();
        if (!withdrawal.ok) return withdrawal;
    }
    const storedPlacement = readTeamCredentialBrokerPlacement(resource);
    if (!storedPlacement.ok) return { ok: false, error: "resource_corrupt" };
    const nextPlacement = patch.brokerPlacement === undefined ? storedPlacement.placement : patch.brokerPlacement;
    const placementChanged = !isDeepStrictEqual(storedPlacement.placement, nextPlacement);
    if (placementChanged) {
        const consent = await authority.requireCustodianConsent();
        if (!consent.ok) return consent;
    }
    if (resource.revision !== patch.expectedRevision) return { ok: false, error: "resource_changed" };
    const storedDisplayName = readTeamCredentialResourceDisplayNameStored(resource.displayName);
    if (storedDisplayName === null) return { ok: false, error: 'resource_corrupt' };
    const storedDelivery = readTeamCredentialDeliveryConfiguration(resource.disclosureCeiling);
    if (!storedDelivery.success) return { ok: false, error: "resource_corrupt" };
    let sessionUsePolicy = patch.sessionUsePolicy;
    if (sessionUsePolicy === undefined) {
        const storedSessionPolicy = TeamCredentialSessionUsePolicyV1Schema.safeParse(resource.sessionUsePolicy);
        if (!storedSessionPolicy.success) return { ok: false, error: "resource_corrupt" };
        sessionUsePolicy = storedSessionPolicy.data;
    }

    let requestPolicy = patch.requestPolicy;
    let requestPolicyChanged: boolean;
    if (requestPolicy === undefined) {
        const storedRequestPolicy = parseJson(resource.requestPolicyJson);
        const parsed = NULLABLE_REQUEST_POLICY_SCHEMA.safeParse(storedRequestPolicy);
        if (!parsed.success) return { ok: false, error: "resource_corrupt" };
        requestPolicy = parsed.data;
        requestPolicyChanged = !isDeepStrictEqual(storedRequestPolicy, requestPolicy);
    } else if (requestPolicy === null) {
        requestPolicyChanged = resource.requestPolicyJson !== null
            && !/^[\t\r\n ]*null[\t\r\n ]*$/.test(resource.requestPolicyJson);
    } else {
        // Identical admitted bytes are already valid. Noncanonical historical
        // JSON still needs structural equality for no-op revision semantics.
        requestPolicyChanged = resource.requestPolicyJson !== JSON.stringify(requestPolicy)
            && !isDeepStrictEqual(parseJson(resource.requestPolicyJson), requestPolicy);
    }
    const nextDeliveryPolicy = patch.deliveryPolicy ?? storedDelivery.data.policy;
    const storedSource = readTeamCredentialSourceBinding(resource.sourceBindingJson);
    if (!storedSource.success) return { ok: false, error: 'resource_corrupt' };
    if (storedSource.data.kind === 'saved_secret' && !isSavedDeploymentShareDelivery({
        teamId: resource.teamId, brokerPlacement: nextPlacement, deliveryPolicy: nextDeliveryPolicy,
        sessionUsePolicy, requestPolicy,
    })) return { ok: false, error: 'invalid_resource_input' };
    const deliveryPolicyChanged = !isDeepStrictEqual(storedDelivery.data.policy, nextDeliveryPolicy);
    if (!withdrawsRouteConsent(storedDelivery.data.policy, nextDeliveryPolicy)) {
        const consent = await authority.requireCustodianConsent();
        if (!consent.ok) return consent;
    }
    const currentGroups = await tx.teamCredentialGroupGrant.findMany({ where: { resourceId: resource.id }, select: { teamGroupId: true, deliveryMode: true, allowTeamAutomations: true } });
    const currentMembers = await tx.teamCredentialMemberGrant.findMany({ where: { resourceId: resource.id }, select: { teamMembershipId: true, deliveryMode: true, allowTeamAutomations: true } });
    const currentAudience = readTeamCredentialAudience({ allMembersDeliveryMode: resource.allMembersDeliveryMode,
        groupGrants: currentGroups, memberGrants: currentMembers, accountGrants: currentAccountGrants });
    if (!currentAudience.success) return { ok: false, error: 'resource_corrupt' };
    if (sessionUsePolicy !== resource.sessionUsePolicy) {
        const limits = await tx.teamCredentialUsageLimit.findMany({ where: { resourceId: resource.id }, select: { metric: true, enabled: true } });
        const limitRefusal = findTeamCredentialUsageLimitCapabilityRefusal(limits, resolveCurrentTeamCredentialUsageCapabilitiesForResource({
            allMembersDeliveryMode: resource.allMembersDeliveryMode,
            groupGrants: currentGroups,
            memberGrants: currentMembers,
            accountGrants: currentAccountGrants,
            teamId: resource.teamId,
            sessionUsePolicy,
        }));
        if (limitRefusal) return { ok: false, error: limitRefusal };
    }
    let nextRequestPolicy = requestPolicy;
    if (requestPolicyChanged && requestPolicy !== null) {
        const storedSource = readTeamCredentialSourceBinding(resource.sourceBindingJson);
        if (!storedSource.success) return { ok: false, error: "resource_corrupt" };
        const currentSource = await resolveTeamCredentialResourceSourceInTx(tx, {
            custodianAccountId: resource.custodianAccountId,
            source: storedSource.data,
        });
        if (currentSource.status !== "current") return { ok: false, error: "source_replaced_or_missing" };
        nextRequestPolicy = input.requestPolicySupport
            && isTeamCredentialRequestPolicySupportEvidenceCurrent({
                evidence: input.requestPolicySupport,
                source: storedSource.data,
                sourceCurrentness: currentSource.requestPolicyCurrentness,
            })
            ? normalizeTeamCredentialRequestPolicyForPersistence({
                policy: requestPolicy,
                models: input.requestPolicySupport.models,
            })
            : null;
        if (nextRequestPolicy === null) return { ok: false, error: "update_required" };
    }
    const isWideningDisclosure = nextDeliveryPolicy.preferredAllowedModes.some(route => !storedDelivery.data.policy.preferredAllowedModes.includes(route));
    if (isWideningDisclosure) {
        // Widening was consented above; the source must still be current and
        // able to export direct material.
        const storedSource = readTeamCredentialSourceBinding(resource.sourceBindingJson);
        if (!storedSource.success) return { ok: false, error: "resource_corrupt" };
        const currentSource = await resolveTeamCredentialResourceSourceInTx(tx, {
            custodianAccountId: resource.custodianAccountId,
            source: storedSource.data,
        });
        if (currentSource.status !== "current") return { ok: false, error: "source_replaced_or_missing" };
        if (nextDeliveryPolicy.preferredAllowedModes.includes('direct') && currentSource.directExportFailure) {
            return { ok: false, error: currentSource.directExportFailure.code, message: currentSource.directExportFailure.message };
        }
        if (!storedDelivery.data.policy.preferredAllowedModes.includes('direct')
            && nextDeliveryPolicy.preferredAllowedModes.includes('direct')
            && currentSource.directExportSupport === "unsupported") return { ok: false, error: "disclosure_not_allowed" };
    }
    const isLoweringDisclosure = storedDelivery.data.policy.preferredAllowedModes.some(route => !nextDeliveryPolicy.preferredAllowedModes.includes(route));
    const nextAudience = isLoweringDisclosure
        ? narrowTeamCredentialAudience(currentAudience.data, nextDeliveryPolicy.preferredAllowedModes)
        : currentAudience.data;
    if (resource.teamId === null && patch.sessionUsePolicy !== undefined) {
        const audience = await validateTeamCredentialAudienceDraftInTx(tx, {
            teamId: resource.teamId, custodianAccountId: resource.custodianAccountId,
            existingAccountGrants: currentAccountGrants, deliveryPolicy: nextDeliveryPolicy,
            brokerPlacement: nextPlacement, sessionUsePolicy, audience: nextAudience,
        });
        if (!audience.ok) return audience;
    }
    const storedNextAudience = serializeTeamCredentialAudienceWithAutomationScopes(nextAudience, {
        ...resource, groupGrants: currentGroups, memberGrants: currentMembers,
    });
    const brokerMachineId = nextPlacement?.kind === "machine" ? nextPlacement.machineId : null;
    const brokerPoolId = nextPlacement?.kind === "machine_pool" ? nextPlacement.poolId : null;
    const existingBrokerAudience = nextAudience.allMembersAllowedRoutes?.includes('brokered') === true
        || nextAudience.groupGrants.some(grant => grant.allowedRoutes.includes('brokered'))
        || nextAudience.memberGrants.some(grant => grant.allowedRoutes.includes('brokered'))
        || (nextAudience.accountGrants?.some(grant => grant.allowedRoutes.includes('brokered')) ?? false);
    const changesBrokeredUse = existingBrokerAudience && (
        isWideningDisclosure
        || (patch.enabled === true && !resource.enabled)
        || sessionUsePolicy !== resource.sessionUsePolicy
        || requestPolicyChanged
    );
    if (placementChanged || changesBrokeredUse) {
        if (existingBrokerAudience && nextPlacement === null) {
            if (resource.teamId === null) return { ok: false, error: "broker_unavailable" };
            const storedSource = readTeamCredentialSourceBinding(resource.sourceBindingJson);
            if (!storedSource.success) return { ok: false, error: "resource_corrupt" };
            const currentSource = await resolveTeamCredentialResourceSourceInTx(tx, {
                custodianAccountId: resource.custodianAccountId,
                source: storedSource.data,
            });
            if (!projectTeamCredentialBrokerPersonSource(currentSource)) return { ok: false, error: "broker_unavailable" };
        }
        const placement = await validateTeamCredentialBrokerPlacementForSaveInTx(tx, {
            custodianAccountId: resource.custodianAccountId,
            placement: nextPlacement,
        });
        if (!placement.ok) return placement;
    }
    const displayName = patch.displayName === undefined
        ? { kind: 'ready' as const, label: storedDisplayName, serialized: resource.displayName }
        : await prepareTeamCredentialResourceDisplayNameForWriteInTx({
            tx,
            ownerAccountId: input.actorAccountId,
            teamId: resource.teamId,
            recipientAccountIds: (nextAudience.accountGrants ?? []).map(grant => grant.accountId),
            label: patch.displayName,
        });
    if (displayName.kind !== 'ready') return { ok: false, error: 'invalid_resource_input' };
    // See applyResourceReplacementInTx: only authority facts advance `revision`.
    const authorityChanged = (patch.enabled !== undefined && patch.enabled !== resource.enabled)
        || deliveryPolicyChanged
        || sessionUsePolicy !== resource.sessionUsePolicy
        || requestPolicyChanged
        || placementChanged;
    const clearsDirectMaterial = patch.enabled === false
        || (isLoweringDisclosure && !nextDeliveryPolicy.preferredAllowedModes.includes('direct'));
    const nextRevision = authorityChanged ? patch.expectedRevision + 1 : patch.expectedRevision;
    const updated = await tx.teamCredentialResource.updateMany({ where: { id: resource.id, revision: patch.expectedRevision }, data: {
        ...(patch.displayName === undefined ? {} : { displayName: displayName.serialized }),
        ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
        quotaVisible: patch.quotaVisible,
        disclosureCeiling: JSON.stringify({ ...storedDelivery.data, policy: nextDeliveryPolicy }), sessionUsePolicy,
        requestPolicyJson: nextRequestPolicy === null ? null : JSON.stringify(nextRequestPolicy),
        brokerMachineId, brokerPoolId, revision: nextRevision,
        allMembersDeliveryMode: storedNextAudience.allMembersDeliveryMode,
        allMembersAllowTeamAutomations: storedNextAudience.allMembersAllowTeamAutomations,
        ...(clearsDirectMaterial ? { directSourceVersionsJson: null } : {}),
    } });
    if (updated.count !== 1) return { ok: false, error: "resource_changed" };
    if (isLoweringDisclosure && resource.teamId === null) {
        await writeTeamCredentialAccountGrantsInTx(tx, { resourceId: resource.id, grants: storedNextAudience.accountGrants, replace: true });
    } else if (isLoweringDisclosure) {
        await tx.teamCredentialGroupGrant.deleteMany({ where: { resourceId: resource.id } });
        await tx.teamCredentialMemberGrant.deleteMany({ where: { resourceId: resource.id } });
        if (storedNextAudience.groupGrants.length) await tx.teamCredentialGroupGrant.createMany({
            data: storedNextAudience.groupGrants.map(grant => ({ resourceId: resource.id, ...grant })),
        });
        if (storedNextAudience.memberGrants.length) await tx.teamCredentialMemberGrant.createMany({
            data: storedNextAudience.memberGrants.map(grant => ({ resourceId: resource.id, ...grant })),
        });
    }
    if (clearsDirectMaterial) {
        const rows = await tx.teamCredentialRecipientMaterial.findMany({
            where: { resourceId: resource.id }, select: brokerPermissionWithdrawalRowSelect,
        });
        await removeTeamCredentialRecipientRowsInTx(tx, rows, { kind: 'preserve' });
    }
    if (authorityChanged) await publishNativeCredentialPolicyChangesInTx(tx, { resourceIds: [resource.id] });
    await recordTeamCredentialResourceActivityInTx(tx, {
        ...teamCredentialResourceActivityScope(resource), resourceId: resource.id, kind: "resource_updated",
        actor: { kind: "account", accountId: input.actorAccountId }, subjectDisplayName: displayName.label,
    });
    await publishTeamCredentialResourceChangedInTx(tx, {
        teamId: resource.teamId, custodianAccountId: resource.custodianAccountId,
        accountIds: resource.teamId === null ? currentAccountGrants.map(grant => grant.accountId) : [input.actorAccountId],
    });
    return { ok: true, resourceId: resource.id, revision: nextRevision };
}
