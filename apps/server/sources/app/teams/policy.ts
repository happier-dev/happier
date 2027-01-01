import { admitRequiredReviewPolicyAccountIdsInTx } from '@/app/reviews/reviewReviewerAdmission';
import { normalizeTeamAuthenticationPolicyV1, type TeamAuthenticationPolicyV1, type TeamRestrictedAuthenticationPolicyV1, TeamAuthenticationPolicyV1Schema } from '@happier-dev/protocol/auth/entry';
import { type TeamAuthenticationPolicyComparisonBasisV1 } from '@happier-dev/protocol/teams';
import type { TeamCapabilitiesV1 } from "@happier-dev/protocol/teams";
import { countTeamManagedDefaultsEditsV1, replaceStoredSessionDefaultsV1, type ManagedDefaultsV1, type ManagedSessionDefaultsV1, type TeamPolicySetInputV1 } from "@happier-dev/protocol/teams";
import { isLeveledSettingIdV1, LEVELED_SETTINGS_V1, readLeveledSettingChoiceV1 } from '@happier-dev/protocol/teams';
import type { TeamSummaryV1 } from '@happier-dev/protocol/teams/projections';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { changeTeamUsageBudgetsV1 } from '@happier-dev/protocol/teams/teamUsageBudgetV1';

import { captureTeamAuthenticationPolicyFactsInTx, evaluateCapturedTeamAuthenticationPolicy } from "@/app/auth/entry/resolveTeamAuthenticationPolicy";
import {
    readAccountLoginViabilityFactsAfterProviderRemovalInTx,
    resolveAvailableAccountAuthenticationMethodIdsForDecisions,
} from "@/app/auth/methods/effectiveAccountLoginMethods";
import { captureHomeAuthenticationAvailabilityForWithdrawalInTx } from "@/app/auth/methods/effectiveHomeAuthMethods";
import { resolveMtlsHomeAdmissionForDecisions } from "@/app/auth/methods/mtlsHomeAdmission";
import type { Tx } from "@/storage/inTx";
import { acquireTeamMutationAccountAdmissionInTx } from "./memberships/sessionAccessEffects";
import { isServerFeatureEnabledForHome } from "@/app/features/catalog/serverFeatureGate";
import { getActivePrismaRuntime } from "@/storage/prisma";
import {
    TeamRole,
    type SessionHistoryAccess,
    type TeamAdmissionMode,
    type TeamExternalSharingPolicy,
    type TeamSessionCreationPolicy,
} from "@/storage/enums.generated";

import { projectForActorInTx } from "./lifecycle";
import { TEAM_PROJECTION_SELECT } from "./projections";
import { publishTeamChangedInTx } from "./teamChanges";
import {
    acquireTeamMutationLockInTx,
    qualifyTeamOperationAuthenticationInTx,
    resolveTeamActorContextInTx,
    type TeamOperationAuthenticationContext,
} from "./actorContext";
import { toTeamViewer } from "./viewer";
import { applyTeamSessionAuthenticationContextEffectsInTx } from "./memberships/sessionAccessEffects";
import { resolveTeamAdmissionModeApplicabilityInTx } from "./identity/teamAdmissionModeApplicability";
import { listTeamIdentityConnectionsInTx } from "./identity/teamIdentityConnectionLifecycle";
import { canManageTeamGroups, validateTeamGroupDefaultsTargetInTx } from "./groups/groupService";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { managedPlacementsAudienceInTx, type ManagedPlacementAudienceCheck } from "./managedPlacementAudience";
import { readStoredTeamPolicyDocument, writeStoredTeamPolicyDocument } from './storedPolicyDocument';
import { parsePluginSettingsFieldQualifiedId } from '@happier-dev/protocol/plugins/contributions/ui';
import { validateLeveledPluginChoicesInTx, type LeveledPluginChoiceError } from '@/app/plugins/availability/validateLeveledPluginChoices';

/**
 * Team policy and managed Session defaults, with named downstream consumers.
 *
 * Each field records intent that its own canonical owner enforces. Nothing here
 * evaluates Session access, rewrites existing grants, or touches membership
 * horizons — a policy edit is prospective by construction, because it only
 * changes the default a future decision reads.
 *
 * Accepted authentication consumes the Lane 03 codec and is independently
 * authorized from the other Team policy fields.
 */

export type TeamPolicyError =
    | "team_not_found"
    | "team_forbidden"
    | "team_archived"
    | "group_not_found"
    | "group_archived"
    | "invalid_team_input"
    | "invalid_team_authentication_policy"
    | "team_authentication_policy_conflict"
    | "team_conflict"
    | "team_authentication_policy_unavailable"
    | "team_authentication_unavailable"
    | "team_authentication_required"
    | "teams_unavailable"
    | "managed_default_machine_not_member_usable"
    | LeveledPluginChoiceError;

export type TeamPolicyResult =
    | Readonly<{ ok: true; team: TeamSummaryV1 }>
    | Readonly<{ ok: false; error: TeamPolicyError }>;

export type SetTeamPolicyInput = Readonly<Pick<TeamPolicySetInputV1, 'userBrowserExtension' | 'autoApproveSeats' | 'usageBudgets' | 'requiredReviewerAccountIds' | 'managedTeamDefaults' | 'managedSettings' | 'managedFixedSetting'> & {
    actorAccountId: string;
    teamId: string;
    env?: NodeJS.ProcessEnv;
    sessionCreationPolicy?: TeamSessionCreationPolicy;
    reviewCreationPolicy?: TeamSessionCreationPolicy;
    externalSharingPolicy?: TeamExternalSharingPolicy;
    defaultSessionHistoryAccess?: SessionHistoryAccess;
    admissionMode?: TeamAdmissionMode;
    previousAuthenticationPolicy?: TeamAuthenticationPolicyComparisonBasisV1;
    authenticationPolicy?: TeamAuthenticationPolicyV1 | null;
    managedDefaults?: ManagedDefaultsV1 | null;
    managedGroupDefaults?: Readonly<{ teamGroupId: string; defaults: ManagedSessionDefaultsV1 | null }>;
    authentication?: TeamOperationAuthenticationContext;
}>;

type StoredAuthenticationPolicy =
    | Readonly<{ status: "available"; policy: TeamRestrictedAuthenticationPolicyV1 | null }>
    | Readonly<{ status: "repair_required" }>;

function readCanonicalAuthenticationPolicy(value: unknown): StoredAuthenticationPolicy {
    if (value === null) return { status: "available", policy: null };
    const parsed = TeamAuthenticationPolicyV1Schema.safeParse(value);
    return parsed.success
        ? { status: "available", policy: normalizeTeamAuthenticationPolicyV1(parsed.data) }
        : { status: "repair_required" };
}

function sameAuthenticationPolicy(
    left: StoredAuthenticationPolicy,
    right: TeamAuthenticationPolicyComparisonBasisV1,
): boolean {
    if (left.status === "repair_required") {
        return right !== null && "status" in right && right.status === "repair_required";
    }
    if (right !== null && "status" in right) return false;
    const normalizedRight = right === null ? null : normalizeTeamAuthenticationPolicyV1(right);
    return JSON.stringify(left.policy) === JSON.stringify(normalizedRight);
}

type TeamPolicyPatch = Pick<SetTeamPolicyInput,
    | "sessionCreationPolicy"
    | "reviewCreationPolicy"
    | "requiredReviewerAccountIds"
    | "externalSharingPolicy"
    | "defaultSessionHistoryAccess"
    | "admissionMode"
    | "authenticationPolicy"
    | "managedDefaults"
    | "managedTeamDefaults"
    | "managedSettings"
    | "managedFixedSetting"
    | "userBrowserExtension"
    | "autoApproveSeats"
    | "usageBudgets"
>;

async function managedDefaultsAreMemberUsableInTx(tx: Tx, teamId: string, defaults: ManagedDefaultsV1, previous: ManagedDefaultsV1 | null): ReturnType<typeof managedPlacementsAudienceInTx> {
    const checks: ManagedPlacementAudienceCheck[] = [];
    if (!sameStrictJsonValue(previous?.team.placement, defaults.team.placement)) {
        checks.push({ audience: { kind: "team", teamId }, placement: defaults.team.placement });
    }
    for (const [groupId, groupDefaults] of Object.entries(defaults.groups)) {
        if (sameStrictJsonValue(previous?.groups[groupId]?.placement, groupDefaults.placement)) continue;
        checks.push({ audience: { kind: "group", groupId }, placement: groupDefaults.placement });
    }
    return managedPlacementsAudienceInTx(tx, checks);
}

type LeveledSettingChoices = NonNullable<ManagedSessionDefaultsV1['settings']>;

/** What the Team fixed follows its newer choice, and ends when the choice is taken out. Settings of a newer release stay. */
function followTeamChoices(fixed: LeveledSettingChoices, settings: LeveledSettingChoices, editedId?: string): LeveledSettingChoices {
    return Object.fromEntries(Object.entries(fixed).flatMap(([id, value]) => {
        if (editedId !== undefined ? editedId !== id : !isLeveledSettingIdV1(id)) return [[id, value]];
        return Object.hasOwn(settings, id) ? [[id, settings[id]!]] : [];
    }));
}

/** Policy fields owned by the Team. Scoped Group edits use Group management. */
export function authorizeTeamPolicyPatch(
    capabilities: TeamCapabilitiesV1,
    patch: TeamPolicyPatch,
): boolean {
    const changesResourcePolicy = patch.sessionCreationPolicy !== undefined
        || patch.reviewCreationPolicy !== undefined
        || patch.requiredReviewerAccountIds !== undefined
        || patch.externalSharingPolicy !== undefined
        || patch.defaultSessionHistoryAccess !== undefined
        || patch.userBrowserExtension !== undefined
        || patch.usageBudgets !== undefined;
    const changesAuthentication = patch.admissionMode !== undefined
        || patch.authenticationPolicy !== undefined;
    const changesTeamDefaults = patch.managedDefaults !== undefined || patch.managedTeamDefaults !== undefined
        || patch.managedSettings?.target.kind === "team" || patch.managedFixedSetting !== undefined;
    return (!changesResourcePolicy || capabilities.managePolicy)
        && (!changesAuthentication || capabilities.manageAuthentication)
        && (!changesTeamDefaults || capabilities.manageSettings)
        // It agrees to pay for later seats, so it takes who approves a seat.
        && (patch.autoApproveSeats === undefined || capabilities.manageOwners);
}

export async function setTeamPolicyInTx(tx: Tx, input: SetTeamPolicyInput): Promise<TeamPolicyResult> {
    const recheckAdmission = await acquireTeamMutationAccountAdmissionInTx(tx, { teamId: input.teamId, accountIds: [input.actorAccountId],
        ...(input.authenticationPolicy !== undefined ? { intent: "exclusive" as const,
            membershipChange: { kind: "teamMembership" as const, teamId: input.teamId } } : {}) });
    await acquireTeamMutationLockInTx(tx, input.teamId);
    await recheckAdmission();
    if (!await isServerFeatureEnabledForHome("teams", { tx, env: input.env })) {
        return { ok: false, error: "teams_unavailable" };
    }
    const context = await resolveTeamActorContextInTx(tx, {
        teamId: input.teamId,
        actorAccountId: input.actorAccountId,
    });
    const viewer = toTeamViewer(context);
    if (viewer === null) return { ok: false, error: "team_not_found" };

    const changesAuthenticationPolicy = input.authenticationPolicy !== undefined;
    const scopedTeamDefaults = input.managedTeamDefaults;
    const scopedGroupDefaults = input.managedGroupDefaults;
    const sparseEdit = input.managedSettings;
    const fixedEdit = input.managedFixedSetting;
    const groupId = sparseEdit?.target.kind === "group" ? sparseEdit.target.groupId : scopedGroupDefaults?.teamGroupId;
    if (!authorizeTeamPolicyPatch(context!.capabilities, input) || (groupId !== undefined && !canManageTeamGroups(context!))) {
        // "Archived" is only the honest reason for someone who would otherwise
        // hold the capability. Home administration never confers `managePolicy`,
        // so an administrator is refused as forbidden on an archived Team too.
        const administersTeam = viewer.viewerRole === TeamRole.owner || viewer.viewerRole === TeamRole.admin;
        const archived = viewer.team.archivedAt !== null;
        return { ok: false, error: archived && administersTeam ? "team_archived" : "team_forbidden" };
    }

    const defaultsEdits = countTeamManagedDefaultsEditsV1(input);
    if (defaultsEdits > 1) {
        return { ok: false, error: "invalid_team_input" };
    }
    const current = readCanonicalAuthenticationPolicy(viewer.team.authenticationPolicy);
    if (changesAuthenticationPolicy) {
        if (input.previousAuthenticationPolicy === undefined
            || !sameAuthenticationPolicy(current, input.previousAuthenticationPolicy)) {
            return { ok: false, error: "team_authentication_policy_conflict" };
        }
    }

    // Every direct policy mutation qualifies against the policy already
    // protecting the Team. Malformed persisted policy has no credential a user
    // could prove, so this bounded policy-administration surface remains the one
    // explicit repair exception; it still requires the normal policy capability,
    // and authentication-policy replacement additionally requires the observed
    // repair comparison basis checked above.
    const isAuthenticationPolicyRepairOnly = current.status === "repair_required"
        && changesAuthenticationPolicy
        && input.sessionCreationPolicy === undefined
        && input.reviewCreationPolicy === undefined
        && input.requiredReviewerAccountIds === undefined
        && input.externalSharingPolicy === undefined
        && input.defaultSessionHistoryAccess === undefined
        && defaultsEdits === 0
        && input.userBrowserExtension === undefined
        && input.usageBudgets === undefined
        && input.autoApproveSeats === undefined
        && input.admissionMode === undefined;
    const qualification = await qualifyTeamOperationAuthenticationInTx(tx, {
        context: context!,
        env: input.env,
        ...input.authentication,
        ...(isAuthenticationPolicyRepairOnly
            ? { allowMalformedAuthenticationPolicyRepair: true }
            : {}),
    });
    if (!qualification.ok) return qualification;

    let managedDefaults = input.managedDefaults;
    const changesOtherPolicy = input.userBrowserExtension !== undefined || input.usageBudgets !== undefined
        || input.requiredReviewerAccountIds !== undefined;
    const storedPolicy = defaultsEdits > 0 || changesOtherPolicy
        ? readStoredTeamPolicyDocument(viewer.team.managedDefaults,
            sparseEdit === undefined && fixedEdit === undefined ? { forPreservingReplacement: true } : undefined)
        : null;
    const stored = storedPolicy?.managedDefaults;
    if (changesOtherPolicy && managedDefaults === undefined && stored?.status === 'repair_required') {
        return { ok: false, error: 'invalid_team_input' };
    }
    const requiredReviewerAccountIds = input.requiredReviewerAccountIds === undefined ? undefined
        : await admitRequiredReviewPolicyAccountIdsInTx(tx, input.requiredReviewerAccountIds,
            storedPolicy?.requiredReviewerAccountIds);
    if (requiredReviewerAccountIds === null) return { ok: false, error: 'invalid_team_input' };
    if (groupId !== undefined) {
        const error = await validateTeamGroupDefaultsTargetInTx(tx, { teamId: input.teamId, groupId });
        if (error) return { ok: false, error };
    }
    // A scoped edit preserves the other layers. An unreadable document needs a full replacement.
    if ((scopedTeamDefaults !== undefined || scopedGroupDefaults !== undefined || sparseEdit !== undefined || fixedEdit !== undefined)
        && stored?.status === "repair_required") {
        return { ok: false, error: "invalid_team_input" };
    }
    if (fixedEdit !== undefined) {
        if (fixedEdit.expectedRevision !== storedPolicy?.managedDefaultsRevision) {
            return { ok: false, error: "team_conflict" };
        }
        const { settingId } = fixedEdit;
        const bundled = isLeveledSettingIdV1(settingId);
        if (bundled ? !LEVELED_SETTINGS_V1[settingId].settingsTargets.includes('team') : !parsePluginSettingsFieldQualifiedId(settingId)) {
            return { ok: false, error: "invalid_team_input" };
        }
        const current: ManagedDefaultsV1 = stored?.defaults ?? { team: {}, groups: {} };
        const fixedSettings = { ...current.team.fixedSettings };
        if (fixedEdit.mode === 'fixed') {
            if (isLeveledSettingIdV1(settingId) && !readLeveledSettingChoiceV1({ [settingId]: fixedEdit.value }, settingId)?.ok) {
                return { ok: false, error: "invalid_team_input" };
            }
            fixedSettings[settingId] = fixedEdit.value;
        } else {
            delete fixedSettings[settingId];
        }
        // One value per setting: fixing also suggests it, so freeing it later leaves the same value standing.
        const settings = fixedEdit.mode === 'fixed'
            ? { ...current.team.settings, [settingId]: fixedEdit.value } : current.team.settings;
        if (!sameStrictJsonValue(current.team.fixedSettings ?? {}, fixedSettings)
            || !sameStrictJsonValue(current.team.settings ?? {}, settings ?? {})) {
            managedDefaults = { ...current, team: { ...current.team, ...(settings === undefined ? {} : { settings }), fixedSettings } };
        }
    } else if (sparseEdit !== undefined) {
        if (sparseEdit.expectedRevision !== storedPolicy?.managedDefaultsRevision) {
            return { ok: false, error: "team_conflict" };
        }
        const currentDefaults: ManagedDefaultsV1 = stored?.defaults ?? { team: {}, groups: {} };
        const target = sparseEdit.target;
        const selected = target.kind === "team" ? currentDefaults.team : currentDefaults.groups[target.groupId];
        const { settingId } = sparseEdit;
        const settings = settingId === undefined ? sparseEdit.settings : { ...selected?.settings };
        if (settingId !== undefined) {
            if (Object.hasOwn(sparseEdit.settings, settingId)) settings[settingId] = sparseEdit.settings[settingId]!;
            else delete settings[settingId];
        }
        const fixed = currentDefaults.team.fixedSettings;
        const fixedSettings = target.kind === "team" && fixed !== undefined ? followTeamChoices(fixed, settings, settingId) : undefined;
        if (!sameStrictJsonValue(selected?.settings ?? {}, settings)
            || fixedSettings !== undefined && !sameStrictJsonValue(fixed, fixedSettings)) {
            const edited = { ...selected, settings, ...(fixedSettings === undefined ? {} : { fixedSettings }) };
            managedDefaults = target.kind === "team"
                ? { ...currentDefaults, team: edited }
                : { ...currentDefaults, groups: { ...currentDefaults.groups, [target.groupId]: edited } };
        }
    } else if (scopedTeamDefaults !== undefined) {
        managedDefaults = { team: scopedTeamDefaults, groups: stored?.defaults?.groups ?? {} };
    } else if (scopedGroupDefaults !== undefined) {
        const groups = { ...stored?.defaults?.groups };
        if (scopedGroupDefaults.defaults === null) delete groups[scopedGroupDefaults.teamGroupId];
        else groups[scopedGroupDefaults.teamGroupId] = scopedGroupDefaults.defaults;
        managedDefaults = { team: stored?.defaults?.team ?? {}, groups };
    } else if (managedDefaults !== undefined && managedDefaults !== null) {
        const groupIds = Object.keys(managedDefaults.groups);
        const groups: Array<{ id: string; archivedAt: Date | null }> = [];
        for (const ids of portableQueryChunks({ values: groupIds, bindingsPerValue: 1, fixedBindings: 2 })) {
            groups.push(...await tx.teamGroup.findMany({
                where: { id: { in: [...ids] }, teamId: input.teamId }, select: { id: true, archivedAt: true },
            }));
        }
        if (groups.length !== groupIds.length) return { ok: false, error: "group_not_found" };
        for (const group of groups) {
            // A full Team save may carry a retained preference for restoration;
            // an archived Group still cannot receive a changed preference.
            if (group.archivedAt === null) continue;
            const previous = stored?.defaults?.groups[group.id];
            const replacement = replaceStoredSessionDefaultsV1(previous, managedDefaults.groups[group.id]!);
            if (!sameStrictJsonValue(previous, replacement)) return { ok: false, error: "group_archived" };
        }
    }
    if (managedDefaults !== undefined && managedDefaults !== null) {
        const previous = stored?.defaults;
        const error = await validateLeveledPluginChoicesInTx(tx, input.actorAccountId, [
            { place: 'team', previous: previous?.team.settings, next: managedDefaults.team.settings },
            { place: 'team', previous: previous?.team.fixedSettings, next: managedDefaults.team.fixedSettings },
            ...Object.entries(managedDefaults.groups).map(([id, defaults]) => ({
                place: 'group' as const, previous: previous?.groups[id]?.settings, next: defaults.settings,
            })),
        ]);
        if (error) return { ok: false, error };
        const audience = await managedDefaultsAreMemberUsableInTx(tx, input.teamId, managedDefaults, previous ?? null);
        if (!audience.ok) return audience;
    }

    if (input.admissionMode !== undefined) {
        const applicability = await resolveTeamAdmissionModeApplicabilityInTx({
            tx,
            env: input.env ?? process.env,
            teamId: input.teamId,
        });
        if (applicability.modes[input.admissionMode].status !== "available") {
            return { ok: false, error: "team_authentication_policy_unavailable" };
        }
    }

    if (input.authenticationPolicy?.mode === "restricted") {
        const env = input.env ?? process.env;
        const homeAvailability = await captureHomeAuthenticationAvailabilityForWithdrawalInTx(tx, { env });
        const policyFacts = await captureTeamAuthenticationPolicyFactsInTx(tx, {
            env,
            teamId: input.teamId,
            policy: input.authenticationPolicy,
            homeAvailability,
        });
        const resolved = evaluateCapturedTeamAuthenticationPolicy(policyFacts);
        if (
            resolved.resolution.status !== "restricted"
            || resolved.resolution.choices.some((choice) => choice.availability === "unavailable")
        ) {
            return { ok: false, error: "team_authentication_policy_unavailable" };
        }
        const afterRestart = homeAvailability.loginDecisions?.afterRestart;
        if (afterRestart && !resolveMtlsHomeAdmissionForDecisions(afterRestart).teamProof.available
            && resolved.resolution.choices.some(({ reference }) =>
                reference.kind === "home_method" && reference.methodId === "mtls")) {
            const facts = await readAccountLoginViabilityFactsAfterProviderRemovalInTx(tx, {
                accountId: input.actorAccountId,
                env,
                excludedProviderId: null,
                identityEligibility: "current",
            });
            const connections = facts && resolved.resolution.choices.some(({ reference }) => reference.kind === "team_connection")
                ? await listTeamIdentityConnectionsInTx(tx, { teamId: input.teamId })
                : [];
            const usableConnections = facts?.accountActive
                ? connections.filter(({ providerInstanceId }) => facts.providerIdentities.some(
                    ({ providerId, blocked }) => providerId === providerInstanceId && !blocked,
                ))
                : [];
            const { resolution } = evaluateCapturedTeamAuthenticationPolicy(policyFacts, {
                usableHomeMethodIds: facts ? resolveAvailableAccountAuthenticationMethodIdsForDecisions(afterRestart, facts) : [],
                usableTeamConnectionIds: usableConnections.map(({ id }) => id),
            });
            if (resolution.status !== "restricted"
                || !resolution.choices.some((choice) => choice.availability === "usable")) {
                return { ok: false, error: "team_authentication_policy_unavailable" };
            }
        }
        // The editor's current credential must prove one accepted reference,
        // otherwise this mutation could strand every administrator. Having signed
        // in with it also shows that it works, so no separate test is asked for.
        const prospectiveQualification = await qualifyTeamOperationAuthenticationInTx(tx, {
            context: {
                ...context!,
                team: { ...context!.team, authenticationPolicy: input.authenticationPolicy },
            },
            env: input.env,
            ...input.authentication,
        });
        if (!prospectiveQualification.ok) return prospectiveQualification;
    }

    const next = {
        managedDefaults: storedPolicy === null ? undefined : writeStoredTeamPolicyDocument(
            viewer.team.managedDefaults,
            managedDefaults,
            {
                userBrowserExtension: input.userBrowserExtension ?? storedPolicy.userBrowserExtension,
                usageBudgets: changeTeamUsageBudgetsV1(storedPolicy.usageBudgets, input.usageBudgets ?? []),
                computeMemberLimit: storedPolicy.computeMemberLimit,
                managedDefaultsRevision: storedPolicy.managedDefaultsRevision,
                requiredReviewerAccountIds,
            },
        ),
        sessionCreationPolicy: input.sessionCreationPolicy,
        reviewCreationPolicy: input.reviewCreationPolicy,
        externalSharingPolicy: input.externalSharingPolicy,
        defaultSessionHistoryAccess: input.defaultSessionHistoryAccess,
        admissionMode: input.admissionMode,
        autoApproveSeats: input.autoApproveSeats,
        authenticationPolicy: input.authenticationPolicy == null
            ? input.authenticationPolicy : normalizeTeamAuthenticationPolicyV1(input.authenticationPolicy),
    };
    const includeManagedDefaultsRevision = sparseEdit !== undefined || fixedEdit !== undefined ? true : undefined;
    const supplied = (Object.keys(next) as (keyof typeof next)[]).filter(key => next[key] !== undefined);
    if (supplied.length === 0) return { ok: false, error: "invalid_team_input" };
    const changed = supplied.filter(key => !sameStrictJsonValue(viewer.team[key], next[key]));
    if (changed.length === 0) {
        return { ok: true, team: await projectForActorInTx(tx, viewer.team, input.actorAccountId, input.authentication, includeManagedDefaultsRevision) };
    }
    const data = {
        ...next,
        managedDefaults: next.managedDefaults === null ? getActivePrismaRuntime().DbNull : next.managedDefaults,
        authenticationPolicy: next.authenticationPolicy === null ? getActivePrismaRuntime().DbNull : next.authenticationPolicy,
    };

    const updated = await tx.team.update({
        where: { id: input.teamId },
        data,
        select: TEAM_PROJECTION_SELECT,
    });
    await publishTeamChangedInTx(tx, { teamId: input.teamId });
    if (changed.includes('authenticationPolicy')) {
        await applyTeamSessionAuthenticationContextEffectsInTx(tx, { teamIds: [input.teamId] });
    }

    return { ok: true, team: await projectForActorInTx(tx, updated, input.actorAccountId, input.authentication, includeManagedDefaultsRevision) };
}
