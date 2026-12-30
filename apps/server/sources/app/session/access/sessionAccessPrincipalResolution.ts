import { isServerFeatureEnabledForHome } from "@/app/features/catalog/serverFeatureGate";
import type { ResolveSessionAccessPrincipalsResponseV1 } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { projectAccountDisplayProfileV1, ACCOUNT_DISPLAY_PROFILE_SELECT, type AccountDisplayProfileRow } from "@/app/account/profile/accountDisplayProfile";
import { readShareEligibleAccountIdsInTx } from "@/app/teams/shareEligibility";
import { AccountStatus } from "@/storage/prisma";
import { resolveGrantableTeamsForActorInTx } from "@/app/teams/queries";
import { resolveGrantableTeamGroupsForActorInTx } from "@/app/teams/groups/grantableGroups";
import { projectTeamGroupNameForRecipient } from "@/app/teams/groups/privateLabels";
import { resolveTeamActorContextsInTx } from "@/app/teams/actorContext";
import { qualifySessionTeamAuthenticationsInTx, type SessionAccessAuthentication } from "./sessionAccessAuthentication";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { projectTeamCreationPolicy } from "@/app/teams/creationPolicy";
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { SessionAccessCandidatesInspectResponseV1 } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { assertSessionAccessManageAccessInTx } from './sessionAccessGrantService';
import { readSessionRecipientTranscriptAccessInTx } from './sessionAccess';
import { classifySubjectsExternalToTeamInTx, enforceTeamExternalSharingPolicyInTx } from './sessionAccessExternalSharingPolicy';

/** Preview grant policy and optional recipient access after manager admission. */
export async function inspectSessionAccessCandidatesInTx(input: Readonly<{
    tx: Tx;
    actorAccountId: string;
    sessionId: string;
    subjects: readonly PrincipalRefV1[];
    includeRecipientReadAccess?: boolean;
    includeTeamSignIn?: boolean;
    authentication: SessionAccessAuthentication;
}>) {
    const error = await assertSessionAccessManageAccessInTx(input.tx, input);
    if (error) return { ok: false as const, error };
    const session = await input.tx.session.findUniqueOrThrow({
        where: { id: input.sessionId }, select: { primaryTeamId: true, primaryTeam: { select: { id: true, name: true, archivedAt: true } } },
    });
    const primaryTeamId = session.primaryTeamId;
    const externalSharingReason = primaryTeamId === null ? null : await enforceTeamExternalSharingPolicyInTx(input.tx, {
        actorAccountId: input.actorAccountId, primaryTeamId, authentication: input.authentication,
    });
    const subjects = [...new Map(input.subjects.map((subject) => [principalKey(subject), subject])).values()];
    const external = externalSharingReason !== null && primaryTeamId !== null
        ? await classifySubjectsExternalToTeamInTx(input.tx, { primaryTeamId, subjects }) : [];
    const recipientAccess = input.includeRecipientReadAccess === true
        ? await readSessionRecipientTranscriptAccessInTx(input.tx, {
            sessionId: input.sessionId,
            accountIds: subjects.flatMap(subject => subject.kind === "account" ? [subject.accountId] : []),
        })
        : undefined;
    const candidates = subjects.map((subject, index) => {
        const access = subject.kind === "account" ? recipientAccess?.get(subject.accountId) : undefined;
        return {
            subject,
            reason: external[index] ? externalSharingReason : null,
            ...(access ? {
                canReadSession: access.transcriptAccess === "conditional" ? undefined : access.transcriptAccess === "allowed",
                ...(input.includeTeamSignIn && access.canReadSessionAfterTeamSignIn
                    ? { canReadSessionAfterTeamSignIn: access.canReadSessionAfterTeamSignIn } : {}),
                canAnswerQuestion: access.canAnswerQuestion,
            } : undefined),
        };
    });
    const value: SessionAccessCandidatesInspectResponseV1 = {
        v: 1,
        context: session.primaryTeam ? { teamId: session.primaryTeam.id, name: session.primaryTeam.name,
            archived: session.primaryTeam.archivedAt !== null, externalSharingReason } : null,
        candidates,
    };
    return { ok: true as const, value };
}

/** Resolve only the explicitly requested, currently discoverable principals. */
export async function resolveSessionAccessPrincipalsInTx(input: Readonly<{
    tx: Tx;
    actorAccountId: string;
    subjects: readonly PrincipalRefV1[];
    creationTeamId?: string;
    authentication?: SessionAccessAuthentication;
}>): Promise<ResolveSessionAccessPrincipalsResponseV1> {
    const subjects = [...new Map(input.subjects.map((subject) => [principalKey(subject), subject])).values()];
    const accountIds = subjects.filter((subject): subject is Extract<PrincipalRefV1, { kind: "account" }> => subject.kind === "account")
        .map((subject) => subject.accountId);
    const eligibleAccountIds = await readShareEligibleAccountIdsInTx(input.tx, input.actorAccountId, {
        candidateAccountIds: accountIds,
    });
    const accounts: AccountDisplayProfileRow[] = [];
    for (const ids of portableQueryChunks({ values: eligibleAccountIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await input.tx.account.findMany({
            where: { id: { in: [...ids] }, status: AccountStatus.active },
            select: ACCOUNT_DISPLAY_PROFILE_SELECT,
        });
        for (const account of rows) accounts.push(account);
    }
    const accountsById = new Map(accounts.map((account) => [account.id, account]));

    const teamSubjects = subjects.filter((subject): subject is Extract<PrincipalRefV1, { kind: "team" }> => subject.kind === "team");
    const groupSubjects = subjects.filter((subject): subject is Extract<PrincipalRefV1, { kind: "group" }> => subject.kind === "group");
    const teamIds = [...new Set([
        ...teamSubjects.map((subject) => subject.teamId),
        ...groupSubjects.map((subject) => subject.teamId),
        ...(input.creationTeamId ? [input.creationTeamId] : []),
    ])];
    const contexts = await resolveTeamActorContextsInTx(input.tx, { teamIds, actorAccountId: input.actorAccountId });
    const memberTeamIds = await resolveGrantableTeamsForActorInTx(input.tx, {
        actorAccountId: input.actorAccountId, teamIds: [...contexts.keys()], actorContexts: contexts,
    });
    const memberTeams = [...contexts.values()].filter(context => memberTeamIds.has(context.team.id));
    // This read previews Session admission. The Team settings exception for
    // repairing a malformed policy does not qualify a Session attachment.
    const qualifications = await qualifySessionTeamAuthenticationsInTx(input.tx, {
        accountId: input.actorAccountId,
        teams: memberTeams.map(context => context.team),
        authentication: input.authentication ?? { env: process.env, authority: "present_user", authenticationEvidence: undefined },
    });
    const grantableTeamIds = new Set([...qualifications].filter(([, qualification]) => qualification.status === "satisfied")
        .map(([teamId]) => teamId));
    const grantableGroups = await resolveGrantableTeamGroupsForActorInTx(input.tx, {
        actorAccountId: input.actorAccountId,
        groups: groupSubjects.filter(subject => grantableTeamIds.has(subject.teamId)),
        grantableTeamIds,
    });
    const supporterEnabled = accounts.some((account) => account.supporterRing === true)
        && await isServerFeatureEnabledForHome("supporter", { tx: input.tx });
    const result: ResolveSessionAccessPrincipalsResponseV1["principals"] = [];
    for (const subject of subjects) {
        if (subject.kind === "account") {
            const account = accountsById.get(subject.accountId);
            if (account) result.push({ kind: "account", accountId: account.id, ...projectAccountDisplayProfileV1(account, supporterEnabled) });
            continue;
        }
        const context = contexts.get(subject.teamId);
        if (!context || !grantableTeamIds.has(subject.teamId)) continue;
        if (subject.kind === "team") {
            result.push({ kind: "team", teamId: context.team.id, name: context.team.name });
            continue;
        }
        const group = grantableGroups.get(subject.groupId);
        if (group?.teamId === subject.teamId) {
            result.push({ kind: "group", teamId: group.teamId, groupId: group.groupId,
                name: projectTeamGroupNameForRecipient({ serialized: group.name, recipientAccountId: input.actorAccountId }),
                teamName: context.team.name });
        }
    }
    let creationDecision: ResolveSessionAccessPrincipalsResponseV1["creationDecision"] = null;
    let creationRefusal: ResolveSessionAccessPrincipalsResponseV1["creationRefusal"];
    if (input.creationTeamId) {
        const context = contexts.get(input.creationTeamId);
        const qualification = qualifications.get(input.creationTeamId);
        // A member whose current sign-in this Team does not accept is told so: the same
        // qualification decides the Session write, which refuses with the same code.
        // Anyone else learns nothing about the Team.
        if (context && qualification && qualification.status !== "satisfied") {
            creationRefusal = {
                v: 1,
                teamId: context.team.id,
                teamName: context.team.name,
                code: qualification.status === "authentication_required"
                    ? "session_access_authentication_required"
                    : "session_access_authentication_unavailable",
                accepted: qualification.status === "authentication_required" ? [...qualification.accepted] : [],
            };
        }
        if (context && qualification?.status === "satisfied") {
            creationDecision = {
                v: 1,
                teamId: context.team.id,
                teamName: context.team.name,
                ...projectTeamCreationPolicy(context.team.sessionCreationPolicy),
                externalSharingPolicy: context.team.externalSharingPolicy,
            };
        }
    }
    return { v: 1, principals: result, ...(input.creationTeamId !== undefined ? { creationDecision } : {}),
        ...(creationRefusal ? { creationRefusal } : {}) };
}

function principalKey(subject: PrincipalRefV1): string {
    return subject.kind === "account" ? `account:${subject.accountId}`
        : subject.kind === "team" ? `team:${subject.teamId}`
            : `group:${subject.teamId}:${subject.groupId}`;
}
