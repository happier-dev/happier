import { isSavedDeploymentShareDelivery, projectTeamCredentialBrokerPersonSource } from './sourceResolution';
import { isDeepStrictEqual } from "node:util";
import { readTeamCredentialSourceBinding } from './sourceBindingRead';
import { readTeamCredentialAudience, readTeamCredentialDeliveryConfiguration, serializeTeamCredentialAudience } from './resourceDeliveryRead';
import { TeamCredentialResourceCreateInputV1Schema, type TeamCredentialResourceCreateInputV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { acquireTeamMembershipAccountAdmissionInTx } from "../memberships/membershipService";
import { resolveTeamActorContextInTx, type TeamOperationAuthenticationContext } from "../actorContext";
import { resolveTeamCredentialCapabilities } from "../capabilities";
import { admitAccountCredentialResourceCustodianInTx } from "./resourceAccess";
import {
    readTeamCredentialAccountGrantsInTx,
    validateTeamCredentialAudienceDraftInTx,
    writeTeamCredentialAccountGrantsInTx,
} from "./resourceAudience";
import { recordTeamCredentialResourceActivityInTx, teamCredentialResourceActivityScope } from "./resourceActivity";
import { admitTeamCredentialAccountResourceMutationInTx, publishTeamCredentialResourceChangedInTx } from "./resourcePublication";
import {
    readTeamCredentialUsageLimitSubjectsInTx,
    validateTeamCredentialUsageLimitDraftInTx,
} from "./resourceLimits";
import { canonicalUsageLimitMaximum } from "./teamCredentialUsageLimits";
import { resolveCurrentTeamCredentialUsageCapabilitiesForResource } from "./usageCapabilities";
import { qualifyTeamCredentialOperationInTx } from "./resourceRead";
import { resolveTeamCredentialResourceSourceInTx } from "./resourceSourceResolver";
import { readTeamCredentialBrokerPlacement, validateTeamCredentialBrokerPlacementForSaveInTx } from "./brokerPlacementResolver";
import {
    isTeamCredentialRequestPolicySupportEvidenceCurrent,
    normalizeTeamCredentialRequestPolicyForPersistence,
    type TeamCredentialRequestPolicySupportEvidence,
} from "./resourceRequestPolicySupport";
import { prepareTeamCredentialResourceDisplayNameForWriteInTx } from './privateLabels';

export interface CreateTeamCredentialResourceInput extends TeamCredentialResourceCreateInputV1 {
    actorAccountId: string;
    authentication: TeamOperationAuthenticationContext;
    requestPolicySupport?: TeamCredentialRequestPolicySupportEvidence;
}

export type CreateTeamCredentialResourceResult =
    | Readonly<{ ok: true; resourceId: string; revision: number }>
    | Readonly<{ ok: false; error: "forbidden" | "resource_changed" | "not_found_or_not_visible" | "invalid_resource_input" | "invalid_audience" | "disclosure_not_allowed" | "broker_unavailable" | "update_required" | "invalid_limit" | "subject_not_in_team" | "token_limit_unavailable" | "cost_limit_unavailable" | "source_owner_required" | "source_replaced_or_missing" | "team_authentication_required" | "team_authentication_policy_unavailable" }>;

async function existingMatchesDraft(tx: Tx, existing: NonNullable<Awaited<ReturnType<Tx['teamCredentialResource']['findUnique']>>>, body: TeamCredentialResourceCreateInputV1, serializedDisplayName: string) {
    const storedSourceRead = readTeamCredentialSourceBinding(existing.sourceBindingJson);
    if (!storedSourceRead.success) return false;
    const storedSource = storedSourceRead.data;
    const groups = await tx.teamCredentialGroupGrant.findMany({ where: { resourceId: existing.id }, select: { teamGroupId: true, deliveryMode: true } });
    const members = await tx.teamCredentialMemberGrant.findMany({ where: { resourceId: existing.id }, select: { teamMembershipId: true, deliveryMode: true } });
    const limits = await tx.teamCredentialUsageLimit.findMany({ where: { resourceId: existing.id }, select: { subjectKind: true, subjectId: true, period: true, metric: true, maximum: true, enabled: true } });
    const placement = readTeamCredentialBrokerPlacement(existing);
    if (!placement.ok) return false;
    const storedAudience = readTeamCredentialAudience({ allMembersDeliveryMode: existing.allMembersDeliveryMode,
        groupGrants: groups, memberGrants: members, accountGrants: await readTeamCredentialAccountGrantsInTx(tx, existing) });
    const configuration = readTeamCredentialDeliveryConfiguration(existing.disclosureCeiling);
    if (!storedAudience.success || !configuration.success) return false;
    const canonicalStoredAudience = serializeTeamCredentialAudience(storedAudience.data);
    const requestedAudience = serializeTeamCredentialAudience(body);
    const groupTuples = canonicalStoredAudience.groupGrants.map(row => [row.teamGroupId, row.deliveryMode]).sort();
    const requestedGroupTuples = requestedAudience.groupGrants.map(row => [row.teamGroupId, row.deliveryMode]).sort();
    const memberTuples = canonicalStoredAudience.memberGrants.map(row => [row.teamMembershipId, row.deliveryMode]).sort();
    const requestedMemberTuples = requestedAudience.memberGrants.map(row => [row.teamMembershipId, row.deliveryMode]).sort();
    const accountTuples = canonicalStoredAudience.accountGrants.map(row => [row.accountId, row.deliveryMode]).sort();
    const requestedAccountTuples = requestedAudience.accountGrants.map(row => [row.accountId, row.deliveryMode]).sort();
    const limitTuples = limits.map(row => [row.subjectKind, row.subjectId, row.period, row.metric, row.maximum, row.enabled]).sort();
    const requestedLimitTuples = body.usageLimits.map(row => [row.subjectKind, row.subjectId, row.period, row.metric, canonicalUsageLimitMaximum(row.maximum, row.metric), row.enabled]).sort();
    return existing.teamId === body.teamId && existing.displayName === serializedDisplayName
        && existing.quotaVisible === (body.quotaVisible ?? true)
        && isDeepStrictEqual(configuration.data.policy, body.deliveryPolicy) && existing.sessionUsePolicy === body.sessionUsePolicy
        && canonicalStoredAudience.allMembersDeliveryMode === requestedAudience.allMembersDeliveryMode && JSON.stringify(storedSource) === JSON.stringify(body.source)
        && isDeepStrictEqual(placement.placement, body.brokerPlacement)
        && existing.requestPolicyJson === (body.requestPolicy === null ? null : JSON.stringify(body.requestPolicy))
        && isDeepStrictEqual(groupTuples, requestedGroupTuples)
        && isDeepStrictEqual(memberTuples, requestedMemberTuples)
        && isDeepStrictEqual(accountTuples, requestedAccountTuples)
        && isDeepStrictEqual(limitTuples, requestedLimitTuples);
}

/** Creates the complete usable resource draft at one transaction boundary. */
export async function createTeamCredentialResourceInTx(tx: Tx, input: CreateTeamCredentialResourceInput): Promise<CreateTeamCredentialResourceResult> {
    const {
        actorAccountId: _actorAccountId,
        authentication: _authentication,
        requestPolicySupport: _requestPolicySupport,
        ...draft
    } = input;
    const parsed = TeamCredentialResourceCreateInputV1Schema.safeParse(draft);
    if (!parsed.success) return { ok: false, error: "invalid_resource_input" };
    const body = parsed.data;
    if (body.source.kind === 'saved_secret' && !isSavedDeploymentShareDelivery(body)) {
        return { ok: false, error: 'invalid_resource_input' };
    }
    const recipientAccountIds = body.accountGrants?.map(grant => grant.accountId) ?? [];
    if (body.teamId === null) {
        await admitTeamCredentialAccountResourceMutationInTx(tx, {
            custodianAccountId: input.actorAccountId, accountIds: recipientAccountIds,
        });
        const admitted = await admitAccountCredentialResourceCustodianInTx(tx, {
            custodianAccountId: input.actorAccountId, actorAccountId: input.actorAccountId,
        });
        if (!admitted) return { ok: false, error: "forbidden" };
    } else {
        await acquireTeamMembershipAccountAdmissionInTx(tx, {
            teamId: body.teamId,
            intent: "exclusive",
            discussions: 'unchanged',
            accountIds: [input.actorAccountId, ...body.usageLimits.flatMap(limit => limit.subjectKind === 'team_member' ? [limit.subjectId] : [])],
            membershipIds: body.memberGrants.map(grant => grant.teamMembershipId),
        });
        const actor = await resolveTeamActorContextInTx(tx, { teamId: body.teamId, actorAccountId: input.actorAccountId });
        if (!actor) return { ok: false, error: "not_found_or_not_visible" };
        const capabilities = resolveTeamCredentialCapabilities({ ...actor, teamArchivedAt: actor.team.archivedAt });
        if (!capabilities.offerOwnCredential) return { ok: false, error: "forbidden" };
        const configuresTeamPolicy = body.allMembersAllowedRoutes !== null || body.groupGrants.length > 0
            || body.memberGrants.length > 0 || body.sessionUsePolicy !== 'personal_allowed'
            || body.requestPolicy !== null || body.usageLimits.length > 0;
        if (configuresTeamPolicy && !capabilities.manageCredentials) return { ok: false, error: 'forbidden' };
        const qualification = await qualifyTeamCredentialOperationInTx(tx, actor, input.authentication);
        if (!qualification.ok) return qualification;
    }
    const existing = await tx.teamCredentialResource.findUnique({ where: { id: body.resourceId } });
    if (existing && (existing.teamId !== body.teamId || existing.custodianAccountId !== input.actorAccountId)) {
        return { ok: false, error: "not_found_or_not_visible" };
    }
    const validateAudience = (hostedBroker = false) => validateTeamCredentialAudienceDraftInTx(tx, {
        teamId: body.teamId, custodianAccountId: input.actorAccountId, deliveryPolicy: body.deliveryPolicy,
        brokerPlacement: body.brokerPlacement, hostedBroker, sessionUsePolicy: body.sessionUsePolicy, audience: body,
    });
    if (!existing && body.teamId === null) {
        const audience = await validateAudience();
        if (!audience.ok) return audience;
    }
    const displayName = await prepareTeamCredentialResourceDisplayNameForWriteInTx({
        tx,
        ownerAccountId: input.actorAccountId,
        teamId: body.teamId,
        recipientAccountIds,
        label: body.displayName,
    });
    if (displayName.kind !== 'ready') return { ok: false, error: 'invalid_resource_input' };
    if (existing) {
        return await existingMatchesDraft(tx, existing, body, displayName.serialized)
            ? { ok: true, resourceId: existing.id, revision: existing.revision }
            : { ok: false, error: "resource_changed" };
    }
    // Coverage reads retained activity and usage by resource ID after deletion.
    // Apps keep naming the share, so its ID returns to the person who lent it in this Team, and to nobody else.
    const history = { subjectKind: 'team_credential', resourceId: body.resourceId };
    const lentBefore = body.teamId !== null && await tx.teamCredentialActivityEvent.findFirst({
        where: { ...history, teamId: body.teamId, kind: 'resource_created', actorAccountId: input.actorAccountId }, select: { id: true },
    }) !== null;
    if (!lentBefore && (await tx.teamCredentialActivityEvent.findFirst({ where: history, select: { id: true } })
        || await tx.usageEvent.findFirst({ where: { teamCredentialResourceId: body.resourceId }, select: { id: true } }))) {
        return { ok: false, error: "not_found_or_not_visible" };
    }
    const source = await resolveTeamCredentialResourceSourceInTx(tx, { custodianAccountId: input.actorAccountId, source: body.source });
    if (source.status !== "current") return { ok: false, error: "source_replaced_or_missing" };
    const requestsDirect = (body.source.kind === 'connected_account' && body.source.providerPurpose !== undefined
        && body.deliveryPolicy.preferredAllowedModes.includes('direct')) || [
        body.allMembersAllowedRoutes,
        ...body.groupGrants.map(grant => grant.allowedRoutes),
        ...body.memberGrants.map(grant => grant.allowedRoutes),
        ...(body.accountGrants ?? []).map(grant => grant.allowedRoutes),
    ].some(routes => routes?.includes('direct'));
    if (requestsDirect && (source.directExportSupport === "unsupported" || (body.teamId === null && source.brokerHeldDirect))) {
        return { ok: false, error: "disclosure_not_allowed" };
    }
    if (body.teamId !== null) {
        const audience = await validateAudience(projectTeamCredentialBrokerPersonSource(source) !== null);
        if (!audience.ok) return audience;
    }
    const placement = await validateTeamCredentialBrokerPlacementForSaveInTx(tx, {
        custodianAccountId: input.actorAccountId,
        placement: body.brokerPlacement,
    });
    if (!placement.ok) return placement;
    const storedAudience = serializeTeamCredentialAudience(body);
    const limitRows: { subjectKind: string; subjectId: string; period: string; metric: string; maximum: string; enabled: boolean }[] = [];
    const identities = new Set<string>();
    const usageCapabilities = body.usageLimits.length > 0
        ? resolveCurrentTeamCredentialUsageCapabilitiesForResource({
            ...storedAudience,
            teamId: body.teamId,
            sessionUsePolicy: body.sessionUsePolicy,
        })
        : undefined;
    const usageLimitScope = body.teamId ?? { teamId: null, accountGrants: storedAudience.accountGrants };
    const usageLimitSubjects = body.usageLimits.some(
        limit => limit.subjectKind === 'team_group' || limit.subjectKind === 'team_member',
    )
        ? await readTeamCredentialUsageLimitSubjectsInTx(tx, usageLimitScope, body.usageLimits)
        : undefined;
    for (const limit of body.usageLimits) {
        const identity = JSON.stringify([limit.subjectKind, limit.subjectId, limit.period, limit.metric]);
        if (identities.has(identity)) return { ok: false, error: 'invalid_limit' };
        identities.add(identity);
        const validated = await validateTeamCredentialUsageLimitDraftInTx(tx, {
            teamId: body.teamId,
            limit,
            usageCapabilities,
            subjects: usageLimitSubjects,
        });
        if (!validated.ok) {
            const error = validated.error === 'subject_not_in_team'
                || validated.error === 'token_limit_unavailable'
                || validated.error === 'cost_limit_unavailable'
                ? validated.error : 'invalid_limit';
            return { ok: false, error };
        }
        limitRows.push({ ...limit, maximum: validated.maximum });
    }
    const requestPolicy = body.requestPolicy === null
        ? null
        : input.requestPolicySupport
            && isTeamCredentialRequestPolicySupportEvidenceCurrent({
                evidence: input.requestPolicySupport,
                source: body.source,
                sourceCurrentness: source.requestPolicyCurrentness,
            })
            ? normalizeTeamCredentialRequestPolicyForPersistence({
                policy: body.requestPolicy,
                models: input.requestPolicySupport.models,
            })
            : null;
    if (body.requestPolicy !== null && requestPolicy === null) {
        return { ok: false, error: "update_required" };
    }
    const resource = await tx.teamCredentialResource.create({ data: {
        id: body.resourceId, teamId: body.teamId, custodianAccountId: input.actorAccountId,
        displayName: displayName.serialized, sourceBindingJson: JSON.stringify(body.source),
        disclosureCeiling: JSON.stringify({ policy: body.deliveryPolicy }),
        sessionUsePolicy: body.sessionUsePolicy, requestPolicyJson: requestPolicy === null ? null : JSON.stringify(requestPolicy),
        brokerMachineId: body.brokerPlacement?.kind === 'machine' ? body.brokerPlacement.machineId : null,
        brokerPoolId: body.brokerPlacement?.kind === 'machine_pool' ? body.brokerPlacement.poolId : null,
        allMembersDeliveryMode: storedAudience.allMembersDeliveryMode,
        quotaVisible: body.quotaVisible,
    }, select: { id: true, revision: true } });
    if (storedAudience.groupGrants.length > 0) {
        const groupGrantRows = storedAudience.groupGrants.map(grant => ({ resourceId: resource.id, ...grant }));
        for (const batch of portableQueryChunks({ values: groupGrantRows, bindingsPerValue: 6, fixedBindings: 1 })) {
            await tx.teamCredentialGroupGrant.createMany({ data: [...batch] });
        }
    }
    if (storedAudience.memberGrants.length > 0) {
        const memberGrantRows = storedAudience.memberGrants.map(grant => ({ resourceId: resource.id, ...grant }));
        for (const batch of portableQueryChunks({ values: memberGrantRows, bindingsPerValue: 6, fixedBindings: 1 })) {
            await tx.teamCredentialMemberGrant.createMany({ data: [...batch] });
        }
    }
    if (storedAudience.accountGrants.length > 0) {
        await writeTeamCredentialAccountGrantsInTx(tx, { resourceId: resource.id, grants: storedAudience.accountGrants });
    }
    if (limitRows.length > 0) {
        const createdLimitRows = limitRows.map(limit => ({ resourceId: resource.id, ...limit }));
        for (const batch of portableQueryChunks({ values: createdLimitRows, bindingsPerValue: 10, fixedBindings: 1 })) {
            await tx.teamCredentialUsageLimit.createMany({ data: [...batch] });
        }
    }
    await recordTeamCredentialResourceActivityInTx(tx, {
        ...teamCredentialResourceActivityScope({ teamId: body.teamId, custodianAccountId: input.actorAccountId }),
        resourceId: resource.id,
        kind: "resource_created",
        actor: { kind: "account", accountId: input.actorAccountId },
        subjectDisplayName: displayName.label,
    });
    await publishTeamCredentialResourceChangedInTx(tx, {
        teamId: body.teamId, custodianAccountId: input.actorAccountId, accountIds: recipientAccountIds,
    });
    return { ok: true, resourceId: resource.id, revision: resource.revision };
}
