import type { Prisma, SessionGrant } from '@prisma/client';
import { SESSION_TRANSCRIPT_NOT_SHAREABLE_V1 } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { isSessionTranscriptShareable, SESSION_TRANSCRIPT_PUBLICATION_SELECT } from "@/app/session/sessionTranscriptPublicationPolicy";
import { readSessionRecipientTranscriptAccessInTx, resolveStructuralSessionAccessForAccountsInTx, resolveStructuralSessionAccessForSessionsInTx } from "./sessionAccess";
import { decodeBase64 } from "privacy-kit";
import { resolveCurrentSessionRecipientAccountIdsBySessionInTx, resolveCurrentSessionRecipientAccountIdsInTx } from "./sessionRecipients";
import { admitPreparedSessionGrantEnvelope, prepareAdmittedSessionGrantRecipientInTx, readSessionGrantRecipientsInTx,
    type DirectSessionRecipientEnvelopeError } from "@/app/session/encryption/sessionDataKeyEnvelopeAdmission";
import { inTx, type Tx } from "@/storage/inTx";
import { ShareAccessLevel, TeamSessionCreationPolicy } from "@/storage/prisma";
import { EFFECTIVE_TEAM_MEMBERSHIP_WHERE } from "@/app/teams/memberships/effectiveMembership";
import { readTransactionDatabaseTime } from "@/storage/transactionDatabaseTime";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import {
    isSessionMetadataPrivacyUpgradeRequiredError,
    projectSessionMetadataForRecipient,
    readSessionMetadataOwnerAccountMode,
} from "@/app/session/metadata/sessionMetadataRecipientProjection";
import { storageSql } from "@/storage/storageSql";
import { markAccountsChanged, type AccountChangePublication } from "@/app/changes/markAccountChanged";
import {
    projectStoredSessionRecipientEnvelope,
    readStoredSessionDataKeyEnvelopeInTx,
    writeNewbornSessionDataKeyEnvelopesInTx,
    writeSessionDataKeyEnvelopeInTx,
} from "@/app/session/encryption/sessionDataKeyEnvelopePersistence";
import {
    resolveSessionAccessForOperation,
    type EffectiveSessionAccess,
} from "./sessionAccess";
import {
    qualifySessionTeamAuthenticationInTx,
    qualifySessionTeamAuthenticationsInTx,
    type SessionAccessAuthentication,
} from "./sessionAccessAuthentication";
import type { TeamAuthenticationQualificationV1 } from "@/app/auth/entry/qualifyTeamAuthentication";
import {
    resolveSubjectMemberAccountIdsInTx,
    resolveSubjectsMemberAccountIdsInTx,
    type SessionCollectiveGrantSubject,
} from "./sessionGrantSubjects";
import { acquireSessionAccessTransitionCursorLocksInTx, applySessionAccessTransitionEffectsInTx } from "./sessionAccessTransitionEffects";
import type { SessionAccountCursorLockOptions } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import { followSessionAsApproverInTx } from "@/app/session/follow/accountFollowService";
import {
    resolveShareSubjectInTx,
    resolveShareSubjectsInTx,
    validateShareAccountSubjectIdentity,
    type ShareSubject,
    type ShareSubjectError,
} from "@/app/teams/shareEligibility";
import { gainsSessionAccessDelegationCapabilityV1, type SessionAccessGrantCapabilityValueV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import type { PrepareSessionGrantRecipientResponseV1, RemoveSessionAccessGrantRequestV1, SetSessionAccessContextResponseV1 } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { type SessionInitialAccessMaterializedV1 } from '@happier-dev/protocol/sessions/access/sessionInitialAccessDraftV1';
import {
    enforceSessionContextExternalSharingPolicyInTx,
    enforceSessionGrantExternalSharingPolicyInTx,
    enforceSessionGrantIncreasesExternalSharingPolicyInTx,
    type SessionExternalSharingPolicyError,
} from "./sessionAccessExternalSharingPolicy";

/**
 * The only writer of Session access grants.
 *
 * Every Account, Team, and Group grant enters here so that one transaction makes
 * the final capability decision, the final subject-eligibility decision, and the
 * write itself.
 *
 * The service also owns the bounded before/after effective-access delta. Without
 * it, deleting one grant row looks identical to losing access, and a collaborator
 * who still reads the Session through an overlapping Team or Group grant would have
 * their draft tombstoned and their local Session deleted.
 */
export type SessionAccessGrantValue = SessionAccessGrantCapabilityValueV1;

/** Session wire codes keep their released `session_access_` prefix over the shared share-eligibility verdict. */
type SessionAccessGrantSubjectError = `session_access_${ShareSubjectError}`;

export type SessionAccessGrantErrorCode =
    | SessionAccessGrantSubjectError
    | DirectSessionRecipientEnvelopeError
    | "session_access_forbidden"
    | "session_access_session_not_found"
    | typeof SESSION_TRANSCRIPT_NOT_SHAREABLE_V1
    | "session_access_permission_delegation_forbidden"
    | "session_access_permission_delegation_requires_edit"
    | "session_access_team_policy_required"
    | "session_access_authentication_required"
    | "session_access_authentication_unavailable"
    | "team_seat_required"
    | SessionExternalSharingPolicyError;

export type SessionAccessGrantTransition = "inserted" | "replaced" | "unchanged";

export type SessionAccessDirectShareRow = Readonly<{
    id: string;
    sessionId: string;
    sharedByUserId: string;
    sharedWithUserId: string;
    accessLevel: ShareAccessLevel;
    canApprovePermissions: boolean;
    createdAt: Date;
    updatedAt: Date;
}>;

/** Released direct-share events keep their established shape over the unified Account grant. */
function projectDirectSessionGrant(row: SessionGrant): SessionAccessDirectShareRow {
    return { id: row.id, sessionId: row.sessionId, sharedByUserId: row.createdByAccountId!, sharedWithUserId: row.accountId!,
        accessLevel: row.accessLevel, canApprovePermissions: row.canApprovePermissions, createdAt: row.createdAt, updatedAt: row.updatedAt };
}

/**
 * What the outer transaction and the after-commit publisher need, and nothing more.
 *
 * `accountCursors` carries the coalesced AccountChange cursor per affected Account
 * so a released compatibility event can be built after commit without a second read.
 */
export type SessionAccessGrantEffects = Readonly<{
    changedAccountIds: readonly string[];
    /** Gained `readTranscript` where they previously had none. */
    grantedAccountIds: readonly string[];
    /** Lost `readTranscript` entirely, not merely downgraded. */
    revokedAccountIds: readonly string[];
    rosterManagerAccountIds: readonly string[];
    accountCursors: ReadonlyMap<string, AccountChangePublication>;
}>;

export type PutSessionAccessGrantResult =
    | Readonly<{
        ok: true;
        changed: boolean;
        transition: SessionAccessGrantTransition;
        subject: ShareSubject;
        value: SessionAccessGrantValue;
        requiredByTeamPolicy: boolean;
        /** Whether the grant already lets its people read the Session, or waits for the import. */
        transcriptShareable: boolean;
        canOpen?: boolean;
        alreadyHadAccess?: true;
        directShare: SessionAccessDirectShareRow | null;
        effects: SessionAccessGrantEffects;
    }>
    | Readonly<{
        ok: true;
        changed: false;
        alreadyHadAccess: true;
        subject: Extract<ShareSubject, { kind: "account" }>;
    }>
    | Readonly<{ ok: false; error: SessionAccessGrantErrorCode }>;

export type DeleteSessionAccessGrantResult =
    | Readonly<{
        ok: true;
        changed: boolean;
        subject: ShareSubject;
        removedDirectShare: SessionAccessDirectShareRow | null;
        effects: SessionAccessGrantEffects;
    }>
    | Readonly<{ ok: false; error: SessionAccessGrantErrorCode }>;

export type SetSessionAccessContextResult =
    | (Readonly<{ ok: true }> & SetSessionAccessContextResponseV1)
    | Readonly<{ ok: false; error: SessionAccessGrantErrorCode }>;

/** Grant writes and compound callers admit the same complete audience before
 * authority reads. Retained Team memberships fence policy and native membership
 * changes, including Accounts not currently eligible to read the transcript. */
export function sessionAccessGrantMutationCursorLockOptions(input: Readonly<{
    actorAccountId: string;
    sessionId: string;
    subjects: readonly ShareSubject[];
}>): SessionAccountCursorLockOptions {
    return {
        intent: "exclusive",
        readAdditionalAccountIdsInTx: async tx => {
            const session = await tx.session.findUnique({
                where: { id: input.sessionId },
                select: {
                    primaryTeamId: true,
                    grants: { where: { principalKind: { in: ['team', 'group'] } },
                        select: { teamId: true, teamGroup: { select: { teamId: true } } } },
                },
            });
            const teamIds = [...new Set([
                ...(session?.primaryTeamId ? [session.primaryTeamId] : []),
                ...(session?.grants.flatMap(grant => grant.teamId ? [grant.teamId] : grant.teamGroup ? [grant.teamGroup.teamId] : []) ?? []),
                ...input.subjects.flatMap(subject => subject.kind === "account" ? [] : [subject.teamId]),
            ])];
            const memberships: Array<{ accountId: string }> = [];
            for (const chunk of portableQueryChunks({ values: teamIds, bindingsPerValue: 1 })) {
                memberships.push(...await tx.teamMembership.findMany({
                    where: { teamId: { in: [...chunk] } }, select: { accountId: true },
                }));
            }
            return [input.actorAccountId, ...memberships.map(member => member.accountId),
                ...input.subjects.flatMap(subject => subject.kind === "account" ? [subject.accountId] : [])];
        },
    };
}

async function assertMutationCapabilityInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        sessionId: string;
        capability: "manageAccess" | "managePermissionDelegation";
        authentication: SessionAccessAuthentication;
    }>,
): Promise<"allowed" | "authentication_required" | "authentication_unavailable" | "team_seat_required" | "forbidden"> {
    const decision = await resolveSessionAccessForOperation(tx, {
        accountId: input.actorAccountId,
        sessionId: input.sessionId,
        authentication: input.authentication,
        capability: input.capability,
    });
    if (decision.status === "authentication_required") return "authentication_required";
    if (decision.status === "authentication_unavailable") return "authentication_unavailable";
    if (decision.status === "team_seat_required") return decision.status;
    return decision.status === "allowed" && decision.access.capabilities[input.capability]
        ? "allowed"
        : "forbidden";
}

function projectMutationAdmissionError(
    admission: Exclude<Awaited<ReturnType<typeof assertMutationCapabilityInTx>>, "allowed">,
): SessionAccessGrantErrorCode {
    if (admission === "authentication_required") return "session_access_authentication_required";
    if (admission === "authentication_unavailable") return "session_access_authentication_unavailable";
    if (admission === "team_seat_required") return admission;
    return "session_access_forbidden";
}

/**
 * Admission-only seam for compound writes that carry an additional resource
 * reference. It uses the same canonical capability decision as the grant
 * writer, but lets the caller avoid validating/disclosing that secondary
 * reference before the actor is known to manage this Session. The writer still
 * repeats the check in its own transaction path.
 */
export async function assertSessionAccessManageAccessInTx(
    tx: Tx,
    input: Readonly<{ actorAccountId: string; sessionId: string; authentication: SessionAccessAuthentication }>,
): Promise<SessionAccessGrantErrorCode | null> {
    const admission = await assertMutationCapabilityInTx(tx, { ...input, capability: "manageAccess" });
    return admission === "allowed" ? null : projectMutationAdmissionError(admission);
}

/** Share eligibility admits the subject. A new Team attachment also qualifies the credential. */
async function resolveSessionGrantSubjectInTx(
    tx: Tx,
    params: Parameters<typeof resolveShareSubjectInTx>[1] & Readonly<{
        authentication: SessionAccessAuthentication;
        admittedPrimaryTeamId?: string;
    }>,
): Promise<Readonly<{ ok: true; subject: ShareSubject }> | Readonly<{ ok: false; error: SessionAccessGrantErrorCode }>> {
    const resolution = await resolveShareSubjectInTx(tx, params);
    if (!resolution.ok) return { ok: false, error: `session_access_${resolution.error}` };
    const { subject } = resolution;
    if (subject.kind === "team" && !params.hasExistingGrant && !params.removingExistingGrant
        && subject.teamId !== params.admittedPrimaryTeamId) {
        const team = await tx.team.findUniqueOrThrow({
            where: { id: subject.teamId },
            select: { id: true, authenticationPolicy: true },
        });
        const error = await qualifySessionAttachmentTeamInTx(tx, {
            accountId: params.actorAccountId, team, authentication: params.authentication,
        });
        if (error) return { ok: false, error };
    }
    return resolution;
}

function projectSessionTeamQualificationError(
    qualification: TeamAuthenticationQualificationV1 | undefined,
): SessionAccessGrantErrorCode | null {
    if (qualification?.status === "satisfied") return null;
    return projectMutationAdmissionError(
        qualification?.status === "authentication_required" ? "authentication_required" : "authentication_unavailable",
    );
}

async function qualifySessionAttachmentTeamInTx(
    tx: Tx,
    input: Parameters<typeof qualifySessionTeamAuthenticationInTx>[1],
): Promise<SessionAccessGrantErrorCode | null> {
    return projectSessionTeamQualificationError(await qualifySessionTeamAuthenticationInTx(tx, input));
}

async function validateSessionContextTeamInTx(
    tx: Tx,
    params: Readonly<{
        actorAccountId: string;
        teamId: string;
        authentication: SessionAccessAuthentication;
    }>,
) {
    const team = await tx.team.findUnique({
        where: { id: params.teamId },
        select: { id: true, authenticationPolicy: true, sessionCreationPolicy: true },
    });
    if (!team) return { ok: false, error: "session_access_subject_not_found" } as const;
    const membership = await tx.teamMembership.findUnique({
        where: {
            teamId_accountId: { teamId: team.id, accountId: params.actorAccountId },
            ...EFFECTIVE_TEAM_MEMBERSHIP_WHERE,
        },
        select: { id: true },
    });
    if (!membership) return { ok: false, error: "session_access_subject_ineligible" } as const;
    const error = await qualifySessionAttachmentTeamInTx(tx, {
        accountId: params.actorAccountId, team, authentication: params.authentication,
    });
    if (error) return { ok: false, error } as const;
    return { ok: true, team } as const;
}

type InitialSessionAccessInput = Readonly<{
    creatorAccountId: string;
    sessionId: string;
    initialAccess: SessionInitialAccessMaterializedV1;
    authentication: SessionAccessAuthentication;
    /** Supplied by the Layout-1 constructor for a row it just inserted. */
    newborn?: Readonly<{
        validatedAudience?: readonly string[];
        session?: Readonly<{ accountId: string; primaryTeamId: string | null; encryptionMode: string }>;
    }>;
}>;

/** A failed initial admission must unwind the newborn Session and all publications. */
export class SessionInitialAccessError extends Error {
    constructor(
        readonly code: SessionAccessGrantErrorCode | "session_initial_access_creator_mismatch",
        readonly ineligibleSubjects?: readonly ShareSubject[],
    ) {
        super(code);
        this.name = "SessionInitialAccessError";
    }
}

type AdmittedSessionGrantEnvelope = Readonly<{
    encryptedDataKey: Uint8Array<ArrayBuffer>;
    suite: "other";
    recipientContentPublicKeyFingerprint: string;
}>;

type InitialSessionAccessRefusal = Readonly<{
    ok: false;
    error: SessionAccessGrantErrorCode | "session_initial_access_creator_mismatch";
    ineligibleSubjects?: readonly ShareSubject[];
}>;

type InitialSessionAccessAdmission = Readonly<{
    ok: true;
    session: Readonly<{ accountId: string; primaryTeamId: string | null; encryptionMode: string }>;
    primaryTeam: Readonly<{ id: string; sessionCreationPolicy: TeamSessionCreationPolicy }> | null;
    resolved: readonly Readonly<{
        subject: ShareSubject;
        grant: SessionAccessGrantValue;
        accountEnvelopeInput?: unknown;
    }>[];
    envelopeWrites: ReadonlyMap<string, AdmittedSessionGrantEnvelope>;
}> | InitialSessionAccessRefusal;

/** Final creation admission. Materialization consumes these facts without a later permission read. */
async function admitInitialSessionAccessInTx(tx: Tx, params: InitialSessionAccessInput): Promise<InitialSessionAccessAdmission> {
    const session = params.newborn?.session ?? await tx.session.findUnique({
        where: { id: params.sessionId },
        select: { accountId: true, primaryTeamId: true, encryptionMode: true },
    });
    if (!session) return { ok: false, error: "session_access_session_not_found" };
    const sessionEncryptionMode = session.encryptionMode === "plain"
        ? "plain"
        : session.encryptionMode === "e2ee"
            ? "e2ee"
            : null;
    if (sessionEncryptionMode === null) return { ok: false, error: "invalid_request" };

    let primaryTeam: Extract<InitialSessionAccessAdmission, { ok: true }>["primaryTeam"] = null;
    if (session.primaryTeamId !== null) {
        const admission = await validateSessionContextTeamInTx(tx, {
            actorAccountId: params.creatorAccountId,
            teamId: session.primaryTeamId,
            authentication: params.authentication,
        });
        if (!admission.ok) return admission;
        primaryTeam = admission.team;
    }
    if (session.accountId !== params.creatorAccountId) {
        return { ok: false, error: "session_initial_access_creator_mismatch" };
    }

    const grants = [...params.initialAccess.grants];
    const resolved: Array<{
        subject: ShareSubject;
        grant: SessionAccessGrantValue;
        accountEnvelopeInput?: unknown;
    }> = [];
    const envelopeWrites = new Map<string, AdmittedSessionGrantEnvelope>();
    const admitEnvelope = (accountId: string, input: unknown,
        recipient: Parameters<typeof admitPreparedSessionGrantEnvelope>[0],
    ): DirectSessionRecipientEnvelopeError | null => {
        if (sessionEncryptionMode === "plain") return input === undefined ? null : "data_key_not_required";
        const admission = admitPreparedSessionGrantEnvelope(recipient, input);
        if (admission.outcome === 'rejected') return admission.error;
        if (admission.outcome === 'write') {
            envelopeWrites.set(accountId, {
                encryptedDataKey: decodeBase64(admission.encryptedDataKey),
                suite: admission.suite,
                recipientContentPublicKeyFingerprint: admission.recipientContentPublicKeyFingerprint,
            });
        }
        return null;
    };
    if (grants.length > 1) {
        const batchSubjects = await resolveShareSubjectsInTx(tx, {
            actorAccountId: params.creatorAccountId,
            resourceOwnerAccountId: session.accountId,
            subjects: grants.map((grant) => grant.subject),
            hasExistingGrant: false,
        });
        const nonPrimaryTeamIds = [
            ...new Set(batchSubjects.flatMap(({ eligibility }) => (
                eligibility.ok && eligibility.subject.kind === "team" && eligibility.subject.teamId !== primaryTeam?.id
                    ? [eligibility.subject.teamId]
                    : []
            ))),
        ];
        const attachmentTeamsById = new Map<string, Readonly<{ id: string; authenticationPolicy: unknown }>>();
        for (const chunk of portableQueryChunks({ values: nonPrimaryTeamIds, bindingsPerValue: 1, fixedBindings: 1 })) {
            const rows = await tx.team.findMany({
                where: { id: { in: [...chunk] } },
                select: { id: true, authenticationPolicy: true },
            });
            for (const row of rows) attachmentTeamsById.set(row.id, row);
        }
        const attachmentTeamQualifications = attachmentTeamsById.size > 0
            ? await qualifySessionTeamAuthenticationsInTx(tx, {
                accountId: params.creatorAccountId,
                teams: [...attachmentTeamsById.values()],
                authentication: params.authentication,
            })
            : new Map<string, TeamAuthenticationQualificationV1>();
        const e2eeAccountIds = sessionEncryptionMode === "e2ee"
            ? batchSubjects.flatMap(({ eligibility }) => (
                eligibility.ok && eligibility.subject.kind === "account" ? [eligibility.subject.accountId] : []
            ))
            : [];
        const recipients = await readSessionGrantRecipientsInTx(tx, e2eeAccountIds);
        for (let index = 0; index < grants.length; index += 1) {
            const grant = grants[index]!;
            const resolution = batchSubjects[index]!.eligibility;
            if (!resolution.ok) {
                if (resolution.error !== "subject_ineligible") {
                    return { ok: false, error: `session_access_${resolution.error}` };
                }
                const ineligibleSubjects = batchSubjects.flatMap(({ eligibility }, subjectIndex) =>
                    !eligibility.ok && eligibility.error === "subject_ineligible" ? [grants[subjectIndex]!.subject] : [],
                );
                return { ok: false, error: "session_access_subject_ineligible", ineligibleSubjects };
            }
            const subject = resolution.subject;
            if (subject.kind === "team" && subject.teamId !== primaryTeam?.id) {
                const team = attachmentTeamsById.get(subject.teamId);
                if (!team) return { ok: false, error: "session_access_subject_not_found" };
                const error = projectSessionTeamQualificationError(attachmentTeamQualifications.get(team.id));
                if (error) return { ok: false, error };
            }
            const value = normalizeGrantValue(grant);
            const accountEnvelopeInput = grant.subject.kind === "account" && "accountEnvelopeInput" in grant
                ? grant.accountEnvelopeInput
                : undefined;
            if (subject.kind === "account") {
                const error = admitEnvelope(subject.accountId, accountEnvelopeInput, recipients.get(subject.accountId));
                if (error) return { ok: false, error };
            }
            resolved.push({ subject, grant: value, accountEnvelopeInput });
        }
    } else {
        for (const grant of grants) {
            const subject = await resolveSessionGrantSubjectInTx(tx, {
                actorAccountId: params.creatorAccountId,
                resourceOwnerAccountId: session.accountId,
                subject: grant.subject,
                hasExistingGrant: false,
                authentication: params.authentication,
                admittedPrimaryTeamId: primaryTeam?.id,
            });
            if (!subject.ok) {
                return {
                    ok: false,
                    error: subject.error,
                    ...(subject.error === "session_access_subject_ineligible" ? { ineligibleSubjects: [grant.subject] } : {}),
                };
            }
            const value = normalizeGrantValue(grant);
            const accountEnvelopeInput = grant.subject.kind === "account" && "accountEnvelopeInput" in grant
                ? grant.accountEnvelopeInput
                : undefined;
            if (subject.subject.kind === "account") {
                const accountId = subject.subject.accountId;
                const recipients = await readSessionGrantRecipientsInTx(tx, sessionEncryptionMode === "e2ee" ? [accountId] : []);
                const error = admitEnvelope(accountId, accountEnvelopeInput, recipients.get(accountId));
                if (error) return { ok: false, error };
            }
            resolved.push({ subject: subject.subject, grant: value, accountEnvelopeInput });
        }
    }
    const primaryTeamGrant = resolved.find(
        (item) => item.subject.kind === "team" && item.subject.teamId === session.primaryTeamId,
    );
    if (primaryTeam?.sessionCreationPolicy === TeamSessionCreationPolicy.team_required) {
        if (!primaryTeamGrant) {
            resolved.push({
                subject: { kind: "team", teamId: primaryTeam.id },
                grant: applyRequiredTeamGrantFloor(null),
            });
        } else {
            primaryTeamGrant.grant = applyRequiredTeamGrantFloor(primaryTeamGrant.grant);
        }
    }

    const policyError = await enforceSessionGrantIncreasesExternalSharingPolicyInTx(tx, {
        actorAccountId: params.creatorAccountId,
        primaryTeamId: session.primaryTeamId,
        subjects: resolved.map(item => item.subject),
        authentication: params.authentication,
        qualifiedTeamId: primaryTeam?.id,
    });
    if (policyError) return { ok: false, error: policyError };

    return { ok: true, session, primaryTeam, resolved, envelopeWrites };
}

/** Apply creation-time grants as one materialization step. */
export async function applyInitialSessionAccessInTx(
    tx: Tx,
    params: InitialSessionAccessInput,
): Promise<Readonly<{
    ok: true;
    effects: SessionAccessGrantEffects;
    directShares: readonly SessionAccessDirectShareRow[];
}> | InitialSessionAccessRefusal> {
    const admission = await admitInitialSessionAccessInTx(tx, params);
    if (!admission.ok) return admission;
    const { session, primaryTeam, resolved, envelopeWrites } = admission;
    // A Team policy change after admission applies to the next birth. If its
    // newly required floor is absent here, the owner can share this Session or
    // the next Team policy apply supplies it; do not replay admitted work.

    // A private creation with no requested grants has no access transition to
    // publish. In particular, do not invalidate the owner's roster merely
    // because the owner is implicitly readable/manageable.
    if (resolved.length === 0) return { ok: true, effects: EMPTY_EFFECTS, directShares: [] };

    const validatedAudience = params.newborn?.validatedAudience;
    const affected = new Set(validatedAudience);
    if (!validatedAudience) {
        for (const accountId of await resolveAffectedAccountIdsForSubjectsInTx(
            tx,
            resolved.map(item => item.subject),
        )) {
            affected.add(accountId);
        }
    }
    affected.delete(session.accountId);
    const previous = params.newborn ? null : await resolveStructuralSessionAccessForAccountsInTx(tx, {
        sessionId: params.sessionId, accountIds: [...affected],
    });
    const effectiveAt = resolved.some(item => item.subject.kind !== "account")
        ? await readTransactionDatabaseTime(tx) : undefined;
    const directShares: SessionAccessDirectShareRow[] = [];
    const directGrantRows: Array<Readonly<{
        accountId: string;
        data: Prisma.SessionGrantCreateManyInput;
    }>> = [];
    const directEnvelopeEntries: Array<Readonly<{ recipientAccountId: string }> & AdmittedSessionGrantEnvelope> = [];
    const collectiveGrantRows: Prisma.SessionGrantCreateManyInput[] = [];
    for (const item of resolved) {
        if (item.subject.kind === "account") {
            directGrantRows.push({
                accountId: item.subject.accountId,
                data: {
                    principalKind: 'account',
                    sessionId: params.sessionId,
                    createdByAccountId: params.creatorAccountId,
                    accountId: item.subject.accountId,
                    accessLevel: item.grant.accessLevel as ShareAccessLevel,
                    canApprovePermissions: item.grant.canApprovePermissions,
                },
            });
            const envelope = envelopeWrites.get(item.subject.accountId);
            if (envelope) {
                directEnvelopeEntries.push({ recipientAccountId: item.subject.accountId, ...envelope });
            }
        } else if (item.subject.kind === "team") {
            collectiveGrantRows.push({
                principalKind: 'team',
                createdByAccountId: params.creatorAccountId,
                sessionId: params.sessionId,
                teamId: item.subject.teamId,
                accessLevel: item.grant.accessLevel as ShareAccessLevel,
                canApprovePermissions: item.grant.canApprovePermissions,
                requiredByTeamPolicy: primaryTeam?.sessionCreationPolicy === TeamSessionCreationPolicy.team_required && item.subject.teamId === session.primaryTeamId,
                effectiveAt,
            });
        } else {
            collectiveGrantRows.push({
                principalKind: 'group',
                createdByAccountId: params.creatorAccountId,
                sessionId: params.sessionId,
                teamGroupId: item.subject.groupId,
                accessLevel: item.grant.accessLevel as ShareAccessLevel,
                canApprovePermissions: item.grant.canApprovePermissions,
                effectiveAt,
            });
        }
    }
    if (directGrantRows.length === 1) {
        const single = directGrantRows[0]!;
        directShares.push(projectDirectSessionGrant(await tx.sessionGrant.create({ data: single.data })));
    } else if (directGrantRows.length > 1) {
        for (const chunk of portableQueryChunks({ values: directGrantRows, bindingsPerValue: 10, fixedBindings: 0 })) {
            await tx.sessionGrant.createMany({ data: chunk.map((row) => row.data) });
        }
        const createdByAccountId = new Map<string, SessionGrant>();
        for (const chunk of portableQueryChunks({
            values: directGrantRows.map((row) => row.accountId),
            bindingsPerValue: 1,
            fixedBindings: 3,
        })) {
            const rows = await tx.sessionGrant.findMany({
                where: { principalKind: 'account', sessionId: params.sessionId, accountId: { in: [...chunk] } },
            });
            for (const row of rows) {
                if (row.accountId) createdByAccountId.set(row.accountId, row);
            }
        }
        for (const item of directGrantRows) {
            const created = createdByAccountId.get(item.accountId);
            if (created) directShares.push(projectDirectSessionGrant(created));
        }
    }
    if (directEnvelopeEntries.length > 1 && params.newborn) {
        const envelopeWrite = await writeNewbornSessionDataKeyEnvelopesInTx(tx, {
            sessionId: params.sessionId,
            entries: directEnvelopeEntries,
        });
        if (!envelopeWrite.ok) throw new Error("Admitted session recipient envelope failed persistence validation");
    } else {
        for (const entry of directEnvelopeEntries) {
            const envelopeWrite = await writeSessionDataKeyEnvelopeInTx(tx, {
                sessionId: params.sessionId,
                ...entry,
                markRecipientChanged: false,
            });
            if (!envelopeWrite.ok) throw new Error("Admitted session recipient envelope failed persistence validation");
        }
    }
    if (collectiveGrantRows.length > 0) {
        for (const chunk of portableQueryChunks({ values: collectiveGrantRows, bindingsPerValue: 10, fixedBindings: 0 })) {
            await tx.sessionGrant.createMany({ data: [...chunk] });
        }
    }
    if (validatedAudience) {
        // Use the existing effects fence to capture any recipients that joined
        // after the birth census. It replays before publication for new Accounts.
        const currentAudience = await acquireSessionAccessTransitionCursorLocksInTx(tx, [params.sessionId],
            [session.accountId, ...affected]);
        for (const accountId of currentAudience) {
            if (accountId !== session.accountId) affected.add(accountId);
        }
    }
    const after = await resolveStructuralSessionAccessForAccountsInTx(tx, {
        sessionId: params.sessionId,
        accountIds: params.newborn ? [...affected, session.accountId] : [...affected],
    });
    for (const row of directGrantRows) {
        if (row.data.canApprovePermissions) {
            await followSessionAsApproverInTx(tx, { accountId: row.accountId, sessionId: params.sessionId, sessionOwnerAccountId: session.accountId });
        }
    }
    const effects = await applyGrantTransitionEffectsInTx(tx, {
        sessionId: params.sessionId,
        actorAccountId: params.creatorAccountId,
        sessionOwnerAccountId: session.accountId,
        before: previous ?? new Map([...affected].map(accountId => [accountId, null] as const)),
        after,
        currentRosterAccess: params.newborn ? after : undefined,
        ...(validatedAudience ? { audienceFenced: true as const } : {}),
    });
    return { ok: true, effects, directShares };
}

const EMPTY_EFFECTS: SessionAccessGrantEffects = {
    changedAccountIds: [],
    grantedAccountIds: [],
    revokedAccountIds: [],
    rosterManagerAccountIds: [],
    accountCursors: new Map(),
};

/** View can never carry permission approval, so a View grant normalizes it away. */
function normalizeGrantValue(value: SessionAccessGrantValue): SessionAccessGrantValue {
    return value.accessLevel === "view"
        ? { accessLevel: "view", canApprovePermissions: false }
        : value;
}

/** One policy-floor decision shared by fresh materialization and live context changes. */
function applyRequiredTeamGrantFloor(value: SessionAccessGrantValue | null): SessionAccessGrantValue {
    return value === null || value.accessLevel === "view"
        ? { accessLevel: "edit", canApprovePermissions: false }
        : value;
}

function sameEncryptedDataKey(a: Uint8Array | null, b: Uint8Array | null): boolean {
    if (a === null || b === null) return a === b;
    if (a.length !== b.length) return false;
    for (let index = 0; index < a.length; index += 1) {
        if (a[index] !== b[index]) return false;
    }
    return true;
}

type StoredGrant = Readonly<{
    accessLevel: ShareAccessLevel;
    canApprovePermissions: boolean;
    requiredByTeamPolicy: boolean;
}>;

async function loadStoredGrantInTx(
    tx: Tx,
    sessionId: string,
    subject: ShareSubject,
): Promise<{ stored: StoredGrant | null; directShare: SessionAccessDirectShareRow | null }> {
    if (subject.kind === "account") {
        const share = await tx.sessionGrant.findUnique({
            where: { principalKind: 'account',
                sessionId_accountId: { sessionId, accountId: subject.accountId },
            },
        });
        if (!share) return { stored: null, directShare: null };
        return {
            stored: {
                accessLevel: share.accessLevel,
                canApprovePermissions: share.canApprovePermissions,
                requiredByTeamPolicy: false,
            },
            directShare: projectDirectSessionGrant(share),
        };
    }
    if (subject.kind === "team") {
        const grant = await tx.sessionGrant.findUnique({
            where: { principalKind: 'team', sessionId_teamId: { sessionId, teamId: subject.teamId } },
            select: { accessLevel: true, canApprovePermissions: true, requiredByTeamPolicy: true },
        });
        return { stored: grant ?? null, directShare: null };
    }
    const grant = await tx.sessionGrant.findUnique({
        where: { principalKind: 'group', sessionId_teamGroupId: { sessionId, teamGroupId: subject.groupId } },
        select: { accessLevel: true, canApprovePermissions: true },
    });
    return {
        stored: grant ? { ...grant, requiredByTeamPolicy: false } : null,
        directShare: null,
    };
}

/**
 * The one condition behind the required-Team floor, over a Team row the caller
 * already holds. The creation path reads the primary Team for other reasons and
 * used to restate this rule inline; both sites now ask this.
 */
function teamPolicyRequiresGrant(
    team: Readonly<{ sessionCreationPolicy: TeamSessionCreationPolicy; archivedAt: Date | null }> | null,
): boolean {
    return team !== null
        && team.archivedAt === null
        && team.sessionCreationPolicy === TeamSessionCreationPolicy.team_required;
}

/**
 * A Team policy that still requires this Session's Team grant blocks weakening or
 * removing it. When the policy has been relaxed, this explicit authorized edit is
 * also where the now-stale marker is cleared: there is no bulk relaxation job.
 */
export async function teamPolicyStillRequiresGrant(tx: Tx, teamId: string): Promise<boolean> {
    return (await teamsPolicyStillRequireGrants(tx, [teamId])).has(teamId);
}

/** Evaluate the same required-Team floor once for a complete grant roster. */
export async function teamsPolicyStillRequireGrants(tx: Tx, teamIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (teamIds.length === 0) return new Set();
    const required = new Set<string>();
    for (const ids of portableQueryChunks({ values: [...new Set(teamIds)], bindingsPerValue: 1, fixedBindings: 1 })) {
        const teams = await tx.team.findMany({
            where: { id: { in: [...ids] } },
            select: { id: true, sessionCreationPolicy: true, archivedAt: true },
        });
        for (const team of teams) {
            if (teamPolicyRequiresGrant(team)) required.add(team.id);
        }
    }
    return required;
}

async function resolveAffectedAccountIdsForSubjectsInTx(
    tx: Tx,
    subjects: readonly ShareSubject[],
    options?: Readonly<{ includeInactiveAccounts?: boolean }>,
): Promise<string[]> {
    const accounts = new Set<string>();
    const collective: SessionCollectiveGrantSubject[] = [];
    for (const subject of subjects) {
        if (subject.kind === "account") {
            accounts.add(subject.accountId);
        } else if (subject.kind === "team") {
            collective.push({ kind: "team", teamId: subject.teamId });
        } else {
            collective.push({ kind: "group", teamId: subject.teamId, groupId: subject.groupId });
        }
    }
    if (collective.length > 0) {
        for (const accountId of await resolveSubjectsMemberAccountIdsInTx(tx, collective, options)) {
            accounts.add(accountId);
        }
    }
    return [...accounts];
}

async function resolveAffectedAccountIdsInTx(
    tx: Tx,
    subject: ShareSubject,
    options?: Readonly<{ includeInactiveAccounts?: boolean }>,
): Promise<string[]> {
    if (subject.kind === "account") return [subject.accountId];
    return await resolveSubjectMemberAccountIdsInTx(
        tx,
        subject.kind === "team"
            ? { kind: "team", teamId: subject.teamId }
            : { kind: "group", teamId: subject.teamId, groupId: subject.groupId },
        options,
    );
}

/** Admit retained members before the grant exists so reactivation waits behind the same fence. */
export async function readInitialSessionAccessFenceAccountIdsInTx(tx: Tx, input: Readonly<{
    initialAccess?: SessionInitialAccessMaterializedV1;
    primaryTeamId?: string | null;
}>): Promise<readonly string[]> {
    const subjects = (input.initialAccess?.grants ?? []).map(grant => grant.subject);
    const primaryTeamId = input.primaryTeamId;
    const hasExplicitPrimaryTeam = subjects.some(subject => subject.kind === "team" && subject.teamId === primaryTeamId);
    const addRequiredPrimaryTeam = !!primaryTeamId && !hasExplicitPrimaryTeam && await teamPolicyStillRequiresGrant(tx, primaryTeamId);
    if (addRequiredPrimaryTeam) subjects.push({ kind: "team", teamId: primaryTeamId });
    return (await resolveAffectedAccountIdsForSubjectsInTx(tx, subjects, { includeInactiveAccounts: true })).sort();
}

/** Grant changes also invalidate the explicit roster for its current managers. */
async function applyGrantTransitionEffectsInTx(
    tx: Tx,
    params: Readonly<{
        sessionId: string;
        actorAccountId: string;
        sessionOwnerAccountId: string;
        before: ReadonlyMap<string, EffectiveSessionAccess | null>;
        after: ReadonlyMap<string, EffectiveSessionAccess | null>;
        directGrantChangedAccountId?: string;
        currentRosterAccess?: ReadonlyMap<string, EffectiveSessionAccess | null>;
        audienceFenced?: true;
    }>,
): Promise<SessionAccessGrantEffects> {
    const rosterManagerAccountIds = new Set<string>();
    const currentAccess = params.currentRosterAccess ?? await resolveStructuralSessionAccessForAccountsInTx(tx, {
        sessionId: params.sessionId,
        accountIds: await resolveCurrentSessionRecipientAccountIdsInTx(tx, { sessionId: params.sessionId }),
    });
    for (const [accountId, access] of currentAccess) {
        if (access?.capabilities.manageAccess) rosterManagerAccountIds.add(accountId);
    }
    const effects = await applySessionAccessTransitionEffectsInTx(tx, { ...params, additionalPublicationAccountIds: [...rosterManagerAccountIds] });
    const accountCursors = new Map(effects.accountCursors);
    for (const publication of await markAccountsChanged(tx, { accountIds: [...rosterManagerAccountIds], kind: "share", entityId: params.sessionId })) {
        // Roster publication follows the access projection for this Account,
        // so its terminal cursor is the newest one without eager resolution.
        accountCursors.set(publication.accountId, publication);
    }
    return { ...effects, rosterManagerAccountIds: [...rosterManagerAccountIds], accountCursors };
}

export async function prepareInitialSessionGrantRecipientInTx(tx: Tx, params: Readonly<{
    actorAccountId: string;
    recipientAccountId: string;
    primaryTeamId?: string | null;
    authentication: SessionAccessAuthentication;
}>): Promise<
    | Readonly<{ ok: true; value: PrepareSessionGrantRecipientResponseV1 }>
    | Readonly<{ ok: false; error: SessionAccessGrantErrorCode }>
> {
    const { authentication, actorAccountId, recipientAccountId, primaryTeamId } = params;
    if (authentication.apiTokenGrant || authentication.sessionRuntimePrincipal || authentication.contentDisclosureSessionId) {
        return { ok: false, error: 'session_access_forbidden' };
    }
    if (primaryTeamId != null) {
        const admission = await validateSessionContextTeamInTx(tx, { actorAccountId, teamId: primaryTeamId, authentication });
        if (!admission.ok) return admission;
    }
    const resolution = await resolveSessionGrantSubjectInTx(tx, {
        actorAccountId, resourceOwnerAccountId: actorAccountId,
        subject: { kind: 'account', accountId: recipientAccountId }, hasExistingGrant: false, authentication,
        admittedPrimaryTeamId: primaryTeamId ?? undefined,
    });
    if (!resolution.ok) return resolution;
    const policyError = await enforceSessionGrantIncreasesExternalSharingPolicyInTx(tx, {
        actorAccountId, primaryTeamId: primaryTeamId ?? null, subjects: [resolution.subject], authentication,
        qualifiedTeamId: primaryTeamId ?? undefined,
    });
    if (policyError) return { ok: false, error: policyError };
    return { ok: true, value: await prepareAdmittedSessionGrantRecipientInTx(tx, recipientAccountId) };
}

export async function prepareSessionGrantRecipientInTx(tx: Tx, params: Readonly<{
    actorAccountId: string;
    sessionId: string;
    recipientAccountId: string;
    authentication: SessionAccessAuthentication;
}>): Promise<
    | Readonly<{ ok: true; value: PrepareSessionGrantRecipientResponseV1 }>
    | Readonly<{ ok: false; error: SessionAccessGrantErrorCode }>
> {
    const accessError = await assertSessionAccessManageAccessInTx(tx, params);
    if (accessError) return { ok: false, error: accessError };
    const session = await tx.session.findUnique({
        where: { id: params.sessionId },
        select: { accountId: true, primaryTeamId: true, encryptionMode: true },
    });
    if (!session) return { ok: false, error: "session_access_session_not_found" };
    if (session.encryptionMode !== "e2ee") return { ok: false, error: "recipient_key_unavailable" };

    const subject = { kind: "account", accountId: params.recipientAccountId } as const;
    const { stored } = await loadStoredGrantInTx(tx, params.sessionId, subject);
    const resolution = await resolveSessionGrantSubjectInTx(tx, {
        ...params, subject, resourceOwnerAccountId: session.accountId, hasExistingGrant: stored !== null,
    });
    if (!resolution.ok) return resolution;
    if (!stored) {
        const policyError = await enforceSessionGrantIncreasesExternalSharingPolicyInTx(tx, {
            ...params, primaryTeamId: session.primaryTeamId, subjects: [resolution.subject],
        });
        if (policyError) return { ok: false, error: policyError };
    }
    return { ok: true, value: await prepareAdmittedSessionGrantRecipientInTx(tx, params.recipientAccountId) };
}

async function hasProjectableSharedSessionMetadataInTx(tx: Tx, sessionId: string, accountId: string): Promise<boolean> {
    const session = await tx.session.findUnique({
        where: { id: sessionId },
        select: {
            id: true, accountId: true, runtimeMachineTarget: true,
            metadataLayoutVersion: true, metadata: true, metadataVersion: true, ownerMetadata: true,
            agentState: true, agentStateVersion: true, encryptionMode: true, originKind: true, originRunId: true,
        },
    });
    if (!session) return false;
    try {
        const ownerAccountMode = await readSessionMetadataOwnerAccountMode(tx, session.accountId);
        projectSessionMetadataForRecipient({ session, recipient: { type: "shared", accountId, ownerAccountMode } });
        return true;
    } catch (error) {
        if (isSessionMetadataPrivacyUpgradeRequiredError(error)) return false;
        throw error;
    }
}

export async function putSessionAccessGrantInTx(
    tx: Tx,
    params: Readonly<{
        actorAccountId: string;
        sessionId: string;
        subject: ShareSubject;
        grant: SessionAccessGrantValue;
        accountEnvelopeInput?: unknown;
        atLeastView?: true;
        /** Verified request/runtime credential context supplied by the entry point. */
        authentication: SessionAccessAuthentication;
    }>,
): Promise<PutSessionAccessGrantResult> {
    await acquireSessionAccessTransitionCursorLocksInTx(tx, [params.sessionId], [],
        sessionAccessGrantMutationCursorLockOptions({ ...params, subjects: [params.subject] }));
    const admission = await assertMutationCapabilityInTx(tx, { ...params, capability: "manageAccess" });
    if (admission !== "allowed") return {
        ok: false,
        error: projectMutationAdmissionError(admission),
    };

    const session = await tx.session.findUnique({
        where: { id: params.sessionId },
        select: {
            id: true,
            primaryTeamId: true,
            encryptionMode: true,
            ...SESSION_TRANSCRIPT_PUBLICATION_SELECT,
        },
    });
    if (!session) return { ok: false, error: "session_access_session_not_found" };
    const sessionEncryptionMode = session.encryptionMode === "plain"
        ? "plain"
        : session.encryptionMode === "e2ee"
            ? "e2ee"
            : null;
    if (sessionEncryptionMode === null) return { ok: false, error: "invalid_request" };
    const transcriptShareable = isSessionTranscriptShareable(session);

    // Ordinary grants can authorize access that takes effect after import.
    // Minimum View refuses while the transcript is still unpublished.
    if (params.grant.canApprovePermissions && params.grant.accessLevel === "view") {
        return { ok: false, error: "session_access_permission_delegation_requires_edit" };
    }
    if (params.atLeastView) {
        if (params.subject.kind !== "account" || params.grant.accessLevel !== "view") {
            return { ok: false, error: "invalid_request" };
        }
        if (!transcriptShareable) return { ok: false, error: SESSION_TRANSCRIPT_NOT_SHAREABLE_V1 };
    }

    const { stored, directShare: storedDirectShare } = await loadStoredGrantInTx(
        tx,
        params.sessionId,
        params.subject,
    );

    // A structural entitlement can require Team sign-in. A direct grant here
    // would bypass that condition and survive withdrawal of the collective grant.
    const minimumSubject = params.atLeastView && params.subject.kind === "account" ? params.subject : null;
    const minimumAccess = minimumSubject && (await readSessionRecipientTranscriptAccessInTx(tx, {
        sessionId: params.sessionId, accountIds: [minimumSubject.accountId],
    })).get(minimumSubject.accountId)?.transcriptAccess;
    if (minimumAccess === undefined) return { ok: false, error: "session_access_session_not_found" };
    const alreadyHadAccess = minimumAccess === "allowed" || minimumAccess === "conditional";
    if (minimumSubject && alreadyHadAccess && stored === null) {
        return { ok: true, changed: false, alreadyHadAccess: true, subject: minimumSubject };
    }

    const retain = params.atLeastView && stored !== null;
    const value = normalizeGrantValue(retain
        ? { accessLevel: stored.accessLevel, canApprovePermissions: stored.canApprovePermissions }
        : params.grant);
    const resolution = await resolveSessionGrantSubjectInTx(tx, {
        actorAccountId: params.actorAccountId,
        resourceOwnerAccountId: session.accountId,
        subject: params.subject,
        hasExistingGrant: stored !== null,
        authentication: params.authentication,
    });
    if (!resolution.ok) return { ok: false, error: resolution.error };
    const subject = resolution.subject;

    const externalPolicyError = await enforceSessionGrantExternalSharingPolicyInTx(tx, {
        actorAccountId: params.actorAccountId,
        primaryTeamId: session.primaryTeamId,
        subject,
        previous: stored,
        next: value,
        authentication: params.authentication,
    });
    if (externalPolicyError) return { ok: false, error: externalPolicyError };

    // Require delegation authority only when this row newly creates the effective
    // permission-manager capability. Retaining or reducing it is not escalation;
    // an Admin upgrade that combines with a retained flag is.
    if (gainsSessionAccessDelegationCapabilityV1(stored, value)) {
        const delegation = await assertMutationCapabilityInTx(tx, {
            ...params,
            capability: "managePermissionDelegation",
        });
        if (delegation !== "allowed") {
            return {
                ok: false,
                error: delegation === "forbidden"
                    ? "session_access_permission_delegation_forbidden"
                    : projectMutationAdmissionError(delegation),
            };
        }
    }

    // A required Team grant cannot be weakened while the policy still requires it.
    // Once the policy is relaxed, this explicit authorized edit is also where the
    // now-stale marker is cleared; there is no bulk relaxation job.
    let requiredByTeamPolicy = stored?.requiredByTeamPolicy ?? false;
    if (subject.kind === "team" && requiredByTeamPolicy) {
        const stillRequired = await teamPolicyStillRequiresGrant(tx, subject.teamId);
        const weakening = value.accessLevel === "view" && stored?.accessLevel !== "view";
        if (stillRequired && weakening) {
            return { ok: false, error: "session_access_team_policy_required" };
        }
        requiredByTeamPolicy = stillRequired;
    }

    let hasUsableEnvelope = false;
    let envelopeToWrite: AdmittedSessionGrantEnvelope | null = null;
    if (subject.kind !== "account") {
        if (params.accountEnvelopeInput !== undefined) {
            return { ok: false, error: "invalid_request" };
        }
    } else if (sessionEncryptionMode === "plain") {
        // Persisted Session mode is the authority. Plain grants neither inspect
        // recipient crypto readiness nor touch the envelope table; supplied
        // material is rejected.
        if (params.accountEnvelopeInput !== undefined) {
            return { ok: false, error: "data_key_not_required" };
        }
    } else {
        const recipient = (await readSessionGrantRecipientsInTx(tx, [subject.accountId])).get(subject.accountId);
        if (retain) {
            const tuple = await readStoredSessionDataKeyEnvelopeInTx(tx, {
                sessionId: params.sessionId, recipientAccountId: subject.accountId,
            });
            hasUsableEnvelope = recipient?.status === "available"
                && projectStoredSessionRecipientEnvelope(tuple, recipient.value.recipient.bindingFingerprint) === "prepared";
        } else {
            const envelopeAdmission = admitPreparedSessionGrantEnvelope(recipient, params.accountEnvelopeInput);
            if (envelopeAdmission.outcome === "rejected") return { ok: false, error: envelopeAdmission.error };
            if (envelopeAdmission.outcome === "write") {
                hasUsableEnvelope = true;
                const encryptedDataKey = decodeBase64(envelopeAdmission.encryptedDataKey);
                const storedTuple = await readStoredSessionDataKeyEnvelopeInTx(tx, {
                    sessionId: params.sessionId,
                    recipientAccountId: subject.accountId,
                });
                if (!sameEncryptedDataKey(storedTuple?.encryptedDataKey ?? null, encryptedDataKey)
                    || storedTuple?.recipientContentPublicKeyFingerprint !== envelopeAdmission.recipientContentPublicKeyFingerprint) {
                    envelopeToWrite = {
                        encryptedDataKey,
                        suite: envelopeAdmission.suite,
                        recipientContentPublicKeyFingerprint: envelopeAdmission.recipientContentPublicKeyFingerprint,
                    };
                }
            }
        }
    }
    const opening = params.atLeastView ? {
        canOpen: subject.kind === "account" && transcriptShareable && (sessionEncryptionMode === "plain" || hasUsableEnvelope)
            && await hasProjectableSharedSessionMetadataInTx(tx, params.sessionId, subject.accountId),
    } : {};
    const valueChanges = stored === null
        || stored.accessLevel !== value.accessLevel
        || stored.canApprovePermissions !== value.canApprovePermissions
        || stored.requiredByTeamPolicy !== requiredByTeamPolicy;

    if (!valueChanges && envelopeToWrite === null) {
        return {
            ok: true,
            changed: false,
            transition: "unchanged",
            subject,
            value,
            requiredByTeamPolicy,
            transcriptShareable,
            ...opening,
            ...(alreadyHadAccess ? { alreadyHadAccess: true as const } : {}),
            directShare: storedDirectShare,
            effects: EMPTY_EFFECTS,
        };
    }

    const affectedAccountIds = await resolveAffectedAccountIdsInTx(tx, subject);
    const before = minimumSubject && minimumAccess === "denied"
        ? new Map([[minimumSubject.accountId, null]])
        : await resolveStructuralSessionAccessForAccountsInTx(tx, { sessionId: params.sessionId, accountIds: affectedAccountIds });

    let directShare: SessionAccessDirectShareRow | null = null;
    if (subject.kind === "account") {
        directShare = projectDirectSessionGrant(await tx.sessionGrant.upsert({
            where: { principalKind: 'account',
                sessionId_accountId: {
                    sessionId: params.sessionId,
                    accountId: subject.accountId,
                },
            },
            create: { principalKind: 'account',
                sessionId: params.sessionId,
                createdByAccountId: params.actorAccountId,
                accountId: subject.accountId,
                accessLevel: value.accessLevel as ShareAccessLevel,
                canApprovePermissions: value.canApprovePermissions,
            },
            update: {
                accessLevel: value.accessLevel as ShareAccessLevel,
                canApprovePermissions: value.canApprovePermissions,
            },
        }));
        if (value.canApprovePermissions && !stored?.canApprovePermissions) {
            await followSessionAsApproverInTx(tx, {
                accountId: subject.accountId, sessionId: params.sessionId, sessionOwnerAccountId: session.accountId,
            });
        }
        // A supplied current key commits with the grant. An eligible recipient
        // awaiting setup can have a grant without a new key.
        if (envelopeToWrite !== null) {
            const envelopeWrite = await writeSessionDataKeyEnvelopeInTx(tx, {
                sessionId: params.sessionId,
                recipientAccountId: subject.accountId,
                ...envelopeToWrite,
                // The transition effects below publish this recipient's change,
                // including when only the envelope moved.
                markRecipientChanged: false,
            });
            if (!envelopeWrite.ok) throw new Error("Admitted session recipient envelope failed persistence validation");
        }
    } else if (subject.kind === "team") {
        // `effectiveAt` is minted once from the database clock and is never rewritten
        // by a later replacement: it is the only fact that decides a `from_membership`
        // member's historical access, so it is not a last-modified timestamp. Insert
        // and update are separate statements precisely so no update path can touch it.
        if (stored === null) {
            await tx.sessionGrant.create({
                data: { principalKind: 'team', createdByAccountId: params.actorAccountId,
                    sessionId: params.sessionId,
                    teamId: subject.teamId,
                    accessLevel: value.accessLevel as ShareAccessLevel,
                    canApprovePermissions: value.canApprovePermissions,
                    requiredByTeamPolicy,
                    effectiveAt: await readTransactionDatabaseTime(tx),
                },
            });
        } else {
            await tx.sessionGrant.update({
                where: { principalKind: 'team', sessionId_teamId: { sessionId: params.sessionId, teamId: subject.teamId } },
                data: {
                    accessLevel: value.accessLevel as ShareAccessLevel,
                    canApprovePermissions: value.canApprovePermissions,
                    requiredByTeamPolicy,
                },
            });
        }
    } else if (stored === null) {
        await tx.sessionGrant.create({
            data: { principalKind: 'group', createdByAccountId: params.actorAccountId,
                sessionId: params.sessionId,
                teamGroupId: subject.groupId,
                accessLevel: value.accessLevel as ShareAccessLevel,
                canApprovePermissions: value.canApprovePermissions,
                effectiveAt: await readTransactionDatabaseTime(tx),
            },
        });
    } else {
        await tx.sessionGrant.update({
            where: { principalKind: 'group',
                sessionId_teamGroupId: {
                    sessionId: params.sessionId,
                    teamGroupId: subject.groupId,
                },
            },
            data: {
                accessLevel: value.accessLevel as ShareAccessLevel,
                canApprovePermissions: value.canApprovePermissions,
            },
        });
    }

    const after = await resolveStructuralSessionAccessForAccountsInTx(tx, {
        sessionId: params.sessionId,
        accountIds: affectedAccountIds,
    });
    const effects = await applyGrantTransitionEffectsInTx(tx, {
        sessionId: params.sessionId,
        actorAccountId: params.actorAccountId,
        sessionOwnerAccountId: session.accountId,
        before,
        after,
        ...(subject.kind === "account" ? { directGrantChangedAccountId: subject.accountId } : {}),
    });


    return {
        ok: true,
        changed: true,
        transition: stored === null ? "inserted" : "replaced",
        subject,
        value,
        requiredByTeamPolicy,
        transcriptShareable,
        ...opening,
        directShare,
        effects,
    };
}

export async function deleteSessionAccessGrantInTx(
    tx: Tx,
    params: Readonly<{
        actorAccountId: string;
        sessionId: string;
        subject: ShareSubject;
        authentication: SessionAccessAuthentication;
        onlyUnapprovedView?: RemoveSessionAccessGrantRequestV1["onlyUnapprovedView"];
    }>,
): Promise<DeleteSessionAccessGrantResult> {
    await acquireSessionAccessTransitionCursorLocksInTx(tx, [params.sessionId], [],
        sessionAccessGrantMutationCursorLockOptions({ ...params, subjects: [params.subject] }));
    // Authorize before revealing whether the grant exists, so removal cannot be
    // used to probe another Session's roster.
    const admission = await assertMutationCapabilityInTx(tx, { ...params, capability: "manageAccess" });
    if (admission !== "allowed") return {
        ok: false,
        error: projectMutationAdmissionError(admission),
    };

    const session = await tx.session.findUnique({
        where: { id: params.sessionId },
        select: { id: true, accountId: true },
    });
    if (!session) return { ok: false, error: "session_access_session_not_found" };

    if (params.subject.kind === "account") {
        const identityError = validateShareAccountSubjectIdentity({
            actorAccountId: params.actorAccountId,
            resourceOwnerAccountId: session.accountId,
            subjectAccountId: params.subject.accountId,
        });
        if (identityError) return { ok: false, error: `session_access_${identityError}` };
    }

    const { stored, directShare } = await loadStoredGrantInTx(tx, params.sessionId, params.subject);
    const unchanged = {
        ok: true,
        changed: false,
        subject: params.subject,
        removedDirectShare: null,
        effects: EMPTY_EFFECTS,
    } as const;
    // Missing rows and rows outside a guarded withdrawal leave access and effects intact.
    if (!stored || (params.onlyUnapprovedView && (stored.accessLevel !== "view" || stored.canApprovePermissions))) {
        return unchanged;
    }

    // An existing row makes deletion independent of current discovery
    // eligibility, but it does not make the caller's subject claim authoritative.
    // Reuse the canonical subject resolver so owner/self direct grants and a
    // mismatched Group parent Team cannot bypass the sole grant writer.
    const resolution = await resolveSessionGrantSubjectInTx(tx, {
        actorAccountId: params.actorAccountId,
        resourceOwnerAccountId: session.accountId,
        subject: params.subject,
        hasExistingGrant: true,
        removingExistingGrant: true,
        authentication: params.authentication,
    });
    if (!resolution.ok) return { ok: false, error: resolution.error };
    const subject = resolution.subject;

    if (subject.kind === "team"
        && stored.requiredByTeamPolicy
        && await teamPolicyStillRequiresGrant(tx, subject.teamId)) {
        if (params.onlyUnapprovedView) return unchanged;
        return { ok: false, error: "session_access_team_policy_required" };
    }

    const affectedAccountIds = await resolveAffectedAccountIdsInTx(tx, subject);
    const before = await resolveStructuralSessionAccessForAccountsInTx(tx, {
        sessionId: params.sessionId,
        accountIds: affectedAccountIds,
    });

    if (subject.kind === "account") {
        await tx.sessionGrant.delete({
            where: { principalKind: 'account',
                sessionId_accountId: {
                    sessionId: params.sessionId,
                    accountId: subject.accountId,
                },
            },
        });
    } else if (subject.kind === "team") {
        await tx.sessionGrant.delete({
            where: { principalKind: 'team', sessionId_teamId: { sessionId: params.sessionId, teamId: subject.teamId } },
        });
    } else {
        await tx.sessionGrant.delete({
            where: { principalKind: 'group',
                sessionId_teamGroupId: {
                    sessionId: params.sessionId,
                    teamGroupId: subject.groupId,
                },
            },
        });
    }

    const after = await resolveStructuralSessionAccessForAccountsInTx(tx, {
        sessionId: params.sessionId,
        accountIds: affectedAccountIds,
    });
    const effects = await applyGrantTransitionEffectsInTx(tx, {
        sessionId: params.sessionId,
        actorAccountId: params.actorAccountId,
        sessionOwnerAccountId: session.accountId,
        before,
        after,
        ...(subject.kind === "account"
            ? { directGrantChangedAccountId: subject.accountId }
            : {}),
    });

    return {
        ok: true,
        changed: true,
        subject,
        removedDirectShare: directShare,
        effects,
    };
}

/**
 * The only writer of the authored Session Team context. Context remains a
 * descriptive fact, while the Team-required creation policy is composed here
 * through the same grant tables and transition owners as every other access
 * change. This keeps the context, its required marker, and the minimum Team
 * grant atomic without introducing a second grant service. While that marker's
 * active Team still requires the context, clearing or replacing it is rejected;
 * governance may relax/archive the Team first, after which the ordinary
 * manageAccess actor performs the explicit context edit.
 */
export async function setSessionAccessContextInTx(
    tx: Tx,
    params: Readonly<{
        actorAccountId: string;
        sessionId: string;
        primaryTeamId: string | null;
        authentication: SessionAccessAuthentication;
    }>,
): Promise<SetSessionAccessContextResult> {
    await acquireSessionAccessTransitionCursorLocksInTx(tx, [params.sessionId], [],
        sessionAccessGrantMutationCursorLockOptions({ ...params,
            subjects: params.primaryTeamId === null ? [] : [{ kind: "team", teamId: params.primaryTeamId }],
        }));
    const admission = await assertMutationCapabilityInTx(tx, { ...params, capability: "manageAccess" });
    if (admission !== "allowed") return {
        ok: false,
        error: projectMutationAdmissionError(admission),
    };

    const session = await tx.session.findUnique({
        where: { id: params.sessionId },
        select: { accountId: true, primaryTeamId: true },
    });
    if (!session) return { ok: false, error: "session_access_session_not_found" };

    const markerState = await tx.sessionGrant.findMany({
        where: { principalKind: 'team', sessionId: params.sessionId, requiredByTeamPolicy: true },
        select: { teamId: true },
    });
    if (session.primaryTeamId !== params.primaryTeamId
        && session.primaryTeamId !== null
        && markerState.some(marker => marker.teamId === session.primaryTeamId)
        && await teamPolicyStillRequiresGrant(tx, session.primaryTeamId)) {
        return { ok: false, error: "session_access_team_policy_required" };
    }

    let targetTeamRequired = false;
    let targetTeamGrant: Readonly<{
        accessLevel: ShareAccessLevel;
        canApprovePermissions: boolean;
    }> | null = null;
    if (params.primaryTeamId !== null) {
        const admission = await validateSessionContextTeamInTx(tx, {
            actorAccountId: params.actorAccountId,
            teamId: params.primaryTeamId,
            authentication: params.authentication,
        });
        if (!admission.ok) return admission;

        targetTeamRequired = admission.team.sessionCreationPolicy === TeamSessionCreationPolicy.team_required;
        if (targetTeamRequired) {
            targetTeamGrant = await tx.sessionGrant.findUnique({
                where: { principalKind: 'team', sessionId_teamId: { sessionId: params.sessionId, teamId: params.primaryTeamId } },
                select: { accessLevel: true, canApprovePermissions: true },
            });
        }
    }

    if (session.primaryTeamId !== params.primaryTeamId) {
        const externalPolicyError = await enforceSessionContextExternalSharingPolicyInTx(tx, {
            actorAccountId: params.actorAccountId,
            sessionId: params.sessionId,
            primaryTeamId: params.primaryTeamId,
            authentication: params.authentication,
            qualifiedTeamId: params.primaryTeamId ?? undefined,
        });
        if (externalPolicyError) return { ok: false, error: externalPolicyError };
    }

    const markerAlreadyCorrect = markerState.length === (targetTeamRequired ? 1 : 0)
        && (targetTeamRequired ? markerState[0]?.teamId === params.primaryTeamId : true);
    const requiredGrantNeedsFloor = targetTeamRequired
        && (targetTeamGrant === null || targetTeamGrant.accessLevel === ShareAccessLevel.view);
    const changed = session.primaryTeamId !== params.primaryTeamId
        || !markerAlreadyCorrect
        || requiredGrantNeedsFloor;
    const readResult = async (): Promise<SetSessionAccessContextResult> => {
        const rows = await tx.sessionGrant.findMany({
            where: { sessionId: params.sessionId, principalKind: "team" },
            select: { team: { select: { id: true, name: true } }, accessLevel: true },
            orderBy: { teamId: "asc" },
        });
        return {
            ok: true,
            changed,
            primaryTeamId: params.primaryTeamId,
            teamGrants: rows.flatMap(({ team, accessLevel }) => team
                ? [{ teamId: team.id, name: team.name, accessLevel }]
                : []),
        };
    };
    if (!changed) return await readResult();

    const affectedAccountIds = new Set(
        await resolveCurrentSessionRecipientAccountIdsInTx(tx, { sessionId: params.sessionId }),
    );
    affectedAccountIds.add(session.accountId);
    if (targetTeamRequired && params.primaryTeamId !== null) {
        for (const accountId of await resolveAffectedAccountIdsInTx(tx, {
            kind: "team",
            teamId: params.primaryTeamId,
        })) {
            affectedAccountIds.add(accountId);
        }
    }
    const before = await resolveStructuralSessionAccessForAccountsInTx(tx, {
        sessionId: params.sessionId,
        accountIds: [...affectedAccountIds],
    });

    if (session.primaryTeamId !== params.primaryTeamId) {
        await tx.session.update({
            where: { id: params.sessionId },
            data: { primaryTeamId: params.primaryTeamId },
            select: { id: true },
        });
    }
    await tx.sessionGrant.updateMany({
        where: { principalKind: 'team',
            sessionId: params.sessionId,
            requiredByTeamPolicy: true,
            ...(targetTeamRequired && params.primaryTeamId !== null
                ? { teamId: { not: params.primaryTeamId } }
                : {}),
        },
        data: { requiredByTeamPolicy: false },
    });
    if (targetTeamRequired && params.primaryTeamId !== null) {
        const key = { sessionId: params.sessionId, teamId: params.primaryTeamId };
        const requiredGrant = applyRequiredTeamGrantFloor(targetTeamGrant);
        if (targetTeamGrant === null) {
            await tx.sessionGrant.create({
                data: { principalKind: 'team', createdByAccountId: params.actorAccountId,
                    ...key,
                    accessLevel: requiredGrant.accessLevel as ShareAccessLevel,
                    canApprovePermissions: requiredGrant.canApprovePermissions,
                    requiredByTeamPolicy: true,
                    effectiveAt: await readTransactionDatabaseTime(tx),
                },
                select: { id: true },
            });
        } else {
            await tx.sessionGrant.update({
                where: { principalKind: 'team', sessionId_teamId: key },
                data: {
                    ...(targetTeamGrant.accessLevel === ShareAccessLevel.view
                        ? {
                            accessLevel: requiredGrant.accessLevel as ShareAccessLevel,
                            canApprovePermissions: requiredGrant.canApprovePermissions,
                        }
                        : {}),
                    requiredByTeamPolicy: true,
                },
                select: { id: true },
            });
        }
    }

    const after = await resolveStructuralSessionAccessForAccountsInTx(tx, {
        sessionId: params.sessionId,
        accountIds: [...affectedAccountIds],
    });
    const effects = await applyGrantTransitionEffectsInTx(tx, {
        sessionId: params.sessionId,
        actorAccountId: params.actorAccountId,
        sessionOwnerAccountId: session.accountId,
        before,
        after,
    });
    return await readResult();
}

/**
 * Entry discovery and cleanup share the retained-share predicate: direct grants
 * this Account received, and grants of every principal kind it authored.
 */
export async function readSessionAccessGrantsForAccountErasureInTx(tx: Tx, accountId: string) {
    const shares = await tx.sessionGrant.findMany({
        where: {
            OR: [{ createdByAccountId: accountId }, { principalKind: 'account', accountId: accountId }],
        },
        select: {
            id: true,
            sessionId: true,
            principalKind: true,
            accountId: true,
            session: { select: { accountId: true } },
        },
        orderBy: [{ sessionId: "asc" }, { id: "asc" }],
    });
    // Filter only this Account's grant results: a relational owner inequality
    // lets PostgreSQL drive the join from unrelated Home Sessions instead.
    return shares.filter(share => share.session.accountId !== accountId);
}

/**
 * Removes an erased Account's received grants and preserves the grants it merely
 * authored on surviving Sessions. The physical Account-erasure owner supplies the
 * admission and transaction; this is not a manager-authorized grant API.
 *
 * The creator column is provenance with a RESTRICT Account FK, so each retained
 * grant (direct, Team or Group) moves to its own Session owner without changing
 * access or key material.
 * Owned Sessions retain their grants until the Session-deletion lifecycle gathers
 * its recipients and cascades them. Access logs keep their existing cascade and
 * Account-erasure policies.
 */
export async function eraseSessionAccessGrantsForAccountInTx(
    tx: Tx,
    params: Readonly<{ accountId: string }>,
): Promise<void> {
    const readShares = () => readSessionAccessGrantsForAccountErasureInTx(tx, params.accountId);
    const capturedShares = await readShares();
    if (capturedShares.length === 0) return;
    // Retirement has closed new grants received or authored by this Account.
    // Surviving Session owners can still remove a captured share, so use the
    // ordinary grant-transition fence before reading access or changing rows.
    // Reread after the fence: a share removed during discovery is already gone.
    const capturedSessionIds = new Set(capturedShares.map(share => share.sessionId));
    await acquireSessionAccessTransitionCursorLocksInTx(tx, [...capturedSessionIds], [params.accountId]);
    const shares = await readShares();
    const nonAccountByOwner = new Map<string, string[]>();
    const accountShares: typeof shares = [];
    for (const share of shares) {
        if (share.principalKind !== 'account') {
            const list = nonAccountByOwner.get(share.session.accountId);
            if (list) list.push(share.id);
            else nonAccountByOwner.set(share.session.accountId, [share.id]);
        } else {
            accountShares.push(share);
        }
    }
    const reassignGrantCreators = async (
        byOwner: ReadonlyMap<string, readonly string[]>,
        principalKind?: "account",
    ): Promise<void> => {
        if (byOwner.size === 0) return;
        if (byOwner.size > 1 && typeof (tx as Partial<Pick<Tx, "$executeRaw">>).$executeRaw === "function") {
            const entries: Array<Readonly<{ id: string; ownerAccountId: string }>> = [];
            for (const [ownerAccountId, grantIds] of byOwner) {
                for (const id of grantIds) entries.push({ id, ownerAccountId });
            }
            const { sql, identifier } = storageSql();
            const table = identifier("SessionShare");
            const idCol = identifier("id");
            const createdByCol = identifier("sharedByUserId");
            const principalKindCol = identifier("principalKind");
            const updatedAtCol = identifier("updatedAt");
            const now = new Date();
            const principalFilter = principalKind !== undefined
                ? sql.sql` AND ${principalKindCol} = ${principalKind}`
                : sql.empty;
            for (const chunk of portableQueryChunks({ values: entries, bindingsPerValue: 3, fixedBindings: 3 })) {
                const cases = sql.join(chunk.map((item) => sql.sql`WHEN ${item.id} THEN ${item.ownerAccountId}`), " ");
                const idList = sql.join(chunk.map((item) => sql.sql`${item.id}`));
                await tx.$executeRaw(sql.sql`
                    UPDATE ${table}
                    SET ${createdByCol} = CASE ${idCol} ${cases} ELSE ${createdByCol} END,
                        ${updatedAtCol} = ${now}
                    WHERE ${idCol} IN (${idList})${principalFilter}
                `);
            }
            return;
        }
        for (const [ownerAccountId, grantIds] of byOwner) {
            for (const chunk of portableQueryChunks({ values: grantIds, bindingsPerValue: 1, fixedBindings: 2 })) {
                await tx.sessionGrant.updateMany({
                    where: {
                        ...(principalKind !== undefined ? { principalKind } : {}),
                        id: { in: [...chunk] },
                    },
                    data: { createdByAccountId: ownerAccountId },
                });
            }
        }
    };
    // Reassigning Team or Group grant creators changes no one's access.
    await reassignGrantCreators(nonAccountByOwner);
    if (accountShares.length === 0) return;

    const accountSessionIds = [...new Set(accountShares.map(share => share.sessionId))];
    const affectedAccountIds = [...new Set(accountShares.map(share => share.accountId!))];
    const beforeBySession = await resolveStructuralSessionAccessForSessionsInTx(tx, {
        sessionIds: accountSessionIds,
        accountIds: affectedAccountIds,
    });

    const receivedDirectGrantIds: string[] = [];
    const authoredDirectByOwner = new Map<string, string[]>();
    for (const share of accountShares) {
        if (share.accountId === params.accountId) {
            receivedDirectGrantIds.push(share.id);
        } else {
            const list = authoredDirectByOwner.get(share.session.accountId);
            if (list) list.push(share.id);
            else authoredDirectByOwner.set(share.session.accountId, [share.id]);
        }
    }
    for (const chunk of portableQueryChunks({ values: receivedDirectGrantIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        await tx.sessionGrant.deleteMany({ where: { principalKind: 'account', id: { in: [...chunk] } } });
    }
    await reassignGrantCreators(authoredDirectByOwner, 'account');

    const recipientsBySession = await resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, {
        sessionIds: accountSessionIds,
    });
    const postAccountIds = [
        ...new Set([
            ...affectedAccountIds,
            ...[...recipientsBySession.values()].flat(),
        ]),
    ];
    const afterBySession = await resolveStructuralSessionAccessForSessionsInTx(tx, {
        sessionIds: accountSessionIds,
        accountIds: postAccountIds,
    });

    for (const share of accountShares) {
        const sharedWithUserId = share.accountId!;
        const before = new Map<string, EffectiveSessionAccess | null>([
            [sharedWithUserId, beforeBySession.get(share.sessionId)?.get(sharedWithUserId) ?? null],
        ]);
        const sessionAfter = afterBySession.get(share.sessionId);
        const after = new Map<string, EffectiveSessionAccess | null>([
            [sharedWithUserId, sessionAfter?.get(sharedWithUserId) ?? null],
        ]);
        const currentRosterAccess = new Map<string, EffectiveSessionAccess | null>();
        for (const recipientId of recipientsBySession.get(share.sessionId) ?? []) {
            currentRosterAccess.set(recipientId, sessionAfter?.get(recipientId) ?? null);
        }
        await applyGrantTransitionEffectsInTx(tx, {
            sessionId: share.sessionId,
            actorAccountId: params.accountId,
            sessionOwnerAccountId: share.session.accountId,
            before,
            after,
            directGrantChangedAccountId: sharedWithUserId,
            currentRosterAccess,
            ...(capturedSessionIds.has(share.sessionId) ? { audienceFenced: true as const } : {}),
        });
    }
}
