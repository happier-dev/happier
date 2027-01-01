import { areAccountScopedWritesAllowedForFencedRow } from '@/app/encryption/accountScopedWritePolicy';
import { readSessionOwnerContentWrites } from '@/app/session/metadata/sessionOwnerContentWrites';
import { ACCOUNT_SCOPED_BLOB_V2_PREFIX } from '@happier-dev/protocol/crypto/accountScopedCipherEnvelope';
import { decodeSessionStoredContent, encodeSessionStoredContent } from '@/storage/sessionMachineStoredContent';
import { initializeSessionOwnerReadStateInTx } from "@/app/session/personal/readState";
import { resolveSessionAccessForOperation } from "@/app/session/access/sessionAccess";
import { attachCreatedSessionManagerInTx, type SessionManagerSetResult } from "@/app/session/follow/sessionManagerService";
import { workflowRunIdentityWhere } from "@/app/workflows/workflowRunService";
import { workflowResultRecipient, workflowResultRecipientSelect } from "@/app/workflows/workflowResultRecipient";
import { readSessionDirectoryKind } from '@happier-dev/protocol/sessions/metadata/directory';
import { SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { validateSessionDisplayProjectionV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { AutomationDefinitionCreateRequestSchema } from '@happier-dev/protocol/automations/automationApiV3';
import type { RunnerBirthRecipientAdmission } from '@/app/ephemeralRunner/materializeEphemeralRunner';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';

import { applySessionCreationPlacementInTx } from "@/app/session/organization/organizationMutations";
import { writeSessionDataKeyEnvelopeInTx } from "@/app/session/encryption/sessionDataKeyEnvelopePersistence";
import { readCurrentServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { writeSessionRuntimeMachineTargetInTx } from "@/app/session/messages/sessionInputAdmission";
import { ApiTokenOperationError } from "@/app/auth/auth";
import type { SessionArchiveTransitionPublication } from "@/app/session/archive/publishSessionArchiveTransition";
import type { Tx } from "@/storage/inTx";
import { isPrismaErrorCode } from "@/storage/prisma";
import { createAutomationInTx } from "@/app/automations/automationCrudService";
import { AutomationValidationError } from "@/app/automations/automationValidation";
import { AutomationStoredContentReadError } from "@/app/automations/automationStoredContentRead";
import { admitSessionLifecycleAutomationRunsTx, type SessionLifecyclePoolSelections } from "@/app/automations/automationSessionLifecycleAdmission";
import { resolveAutomationRecipeFeaturePolicy } from "@/app/automations/automationRecipeFeaturePolicy";
import type { AutomationTriggerCreateRequest } from '@happier-dev/protocol/automations/automationApiV3';
import { teamOperationAuthenticationFromSessionAccess, type SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import { publishSessionCreationInTx } from "./publishSessionCreationInTx";
import type { SessionCreationExecutionAuthorization } from './apiTokenSessionCreationAuthorization';
import { lockMachinePublicationInTx, resolveMachineAdmissionInTx } from "@/app/machines/machineAccess";
import { readSessionCreationApiTokenIdInTx, projectSessionCreationAuthorizationMachineId } from "./apiTokenSessionCreationAuthorization";
import { beforeAccountChangePublication } from "@/app/changes/markAccountChanged";
import {
    applyInitialSessionAccessInTx,
    SessionInitialAccessError,
} from "@/app/session/access/sessionAccessGrantService";
export { SessionInitialAccessError } from "@/app/session/access/sessionAccessGrantService";
import {
    projectReleasedDirectShareEvent,
    scheduleReleasedDirectShareEvent,
} from "@/app/session/access/publishSessionAccessChange";
import { ACCOUNT_DISPLAY_PROFILE_SELECT } from "@/app/account/profile/accountDisplayProfile";
import { randomUUID } from "node:crypto";
import { createSessionMachineAccessKeyInTx } from "@/app/accessKeys/sessionMachineAccessKeyMutations";
import { bindManagedCreationScopeRetentionInTx, recordManagedPresetSessionBirthInTx, readSignedSessionBirthInTx, validateManagedCreationBirthInTx } from "@/app/machines/managed/managedCreationBirth";
import { validateDiscussionParticipantBirthInTx, bindDiscussionParticipantSessionInTx } from "@/app/discussions/accessService";
import {
    validateSessionTeamCredentialBindingIntentsInTx,
    writeSessionTeamCredentialBindingsInTx,
    type SessionTeamCredentialBindingRejection,
} from "@/app/teams/credentials/sessionBinding";

import type { SessionCreatorOwnerAccountRow } from "./layout1SessionCreateInvariants";
import type {
    Layout1SessionCreateRejection,
    PreparedLayout1SessionCreate,
} from "./prepareLayout1SessionCreate";
import { projectResourceBirthRecipientState, readAccountResourceRecipientAdmissionsInTx, readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { resolveResourceBirthEnvelopeV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { readResourceRecipientEnvelopeBindingRejectionV1 } from '@/app/encryption/resourceRecipientEnvelopeBinding';
import { readOwnSessionContentRootTargetInTx } from './readOwnSessionContentRootTargetInTx';

export type CreatedSessionRow = Awaited<ReturnType<Tx["session"]["create"]>>;

export type SessionOrganizationPlacement = Readonly<{
    folderId: string | null;
    tagIds: string[];
}>;

export type Layout1SessionCreateOutcome<
    TRejection = Layout1SessionCreateRejection,
> =
    | Readonly<{
        kind: "created";
        session: CreatedSessionRow;
        ownerDataEncryptionKey: string | null;
        machineAccessBindingCommittedFor?: string;
        ownerAccountMode: "e2ee" | "plain";
        organizationPlacement: SessionOrganizationPlacement;
    }>
    | Readonly<{
        kind: "rejoined";
        session: CreatedSessionRow;
        ownerAccountMode: "e2ee" | "plain";
        organizationPlacement: SessionOrganizationPlacement;
        publication: SessionArchiveTransitionPublication | null;
    }>
    | Readonly<{ kind: "rejected"; rejection: TRejection }>;

/**
 * Requested organization placement is invalid input, but it is discovered after
 * the Session row insert. It is raised so the enclosing transaction rolls the
 * Session and its placement writes back together.
 */
export class SessionCreationPlacementError extends Error {
    constructor(readonly code: "invalid-folder" | "invalid-session-tags") {
        super(code);
        this.name = "SessionCreationPlacementError";
    }
}

export function isSessionCreationPlacementError(
    error: unknown,
): error is SessionCreationPlacementError {
    return error instanceof SessionCreationPlacementError;
}

/**
 * The submitted owner envelope is not a structurally valid data-key envelope.
 *
 * Like an invalid placement, this is invalid input discovered after the Session
 * row insert, so it is raised to roll the whole materialization back rather than
 * leaving a Session whose owner can never open it.
 */
export class SessionOwnerEnvelopeError extends Error {
    constructor() {
        super("invalid-owner-envelope");
        this.name = "SessionOwnerEnvelopeError";
    }
}

/** Fresh Sessions use the Account's admitted formats, for the Session key and for its owner's own content. A rejoin keeps what it stored. */
export class SessionOwnerKeyRetiredError extends Error {
    constructor() {
        super("session-owner-key-retired");
        this.name = "SessionOwnerKeyRetiredError";
    }
}

export async function assertSessionOwnerKeyNotRetired(
    tx: Tx,
    accountId: string,
    accountMode: "e2ee" | "plain",
    sessionMode: "e2ee" | "plain",
    dataEncryptionKey: Uint8Array | null,
): Promise<void> {
    if (accountMode === "plain" || sessionMode === "plain") return;
    const tag = dataEncryptionKey && readEncryptedDataKeyEnvelopeV1Tag(dataEncryptionKey);
    if (tag !== null && tag !== ENCRYPTED_DATA_KEY_LEGACY_TAG) return;
    const owner = (await readAccountResourceRecipientAdmissionsInTx(tx, [accountId])).get(accountId);
    const format = resolveResourceBirthEnvelopeV1({
        mode: sessionMode, accountRecipient: projectResourceBirthRecipientState(owner), custody: "local-root",
    });
    if (format.kind !== "legacy") {
        throw new SessionOwnerKeyRetiredError();
    }
}

export class SessionContentRootUpgradePendingError extends Error {
    constructor() {
        super('session-content-root-upgrade-pending');
        this.name = 'SessionContentRootUpgradePendingError';
    }
}

/** Initial trigger admission is part of Session birth; a refusal rolls all writes back. */
export class SessionInitialTriggerAdmissionError extends Error {
    constructor(readonly code: "invalid_input" | "target_unavailable" | "feature_disabled") {
        super(code);
        this.name = "SessionInitialTriggerAdmissionError";
    }
}

/**
 * A Team credential selection is part of the same Session-create commit. A
 * failed resource/revision preflight must roll the Session row back rather
 * than leave a visible Session without its enforcement witness.
 */
export class SessionTeamCredentialBindingError extends Error {
    constructor(readonly reason: SessionTeamCredentialBindingRejection) {
        super(reason);
        this.name = "SessionTeamCredentialBindingError";
    }
}

export class SessionCreationOriginError extends Error {
    constructor(readonly reason: "session-origin-forbidden" | "discussion_participant_launch_unavailable" = "session-origin-forbidden") {
        super(reason);
        this.name = "SessionCreationOriginError";
    }
}

export class SessionCreationManagerError extends Error {
    constructor(readonly result: Extract<SessionManagerSetResult, { ok: false }>) {
        super(result.error);
        this.name = "SessionCreationManagerError";
    }
}

export function isSessionTeamCredentialBindingError(
    error: unknown,
): error is SessionTeamCredentialBindingError {
    return error instanceof SessionTeamCredentialBindingError;
}

export function isSessionOwnerEnvelopeError(
    error: unknown,
): error is SessionOwnerEnvelopeError {
    return error instanceof SessionOwnerEnvelopeError;
}

export const UNPLACED_SESSION_ORGANIZATION: SessionOrganizationPlacement = {
    folderId: null,
    tagIds: [],
};

/**
 * Writes the canonical Layout-1 Session row. `sessionId` is supplied only by
 * fresh bound creation, which reserves its final Session identity before the
 * transaction; ordinary creation lets the database mint it.
 */
export async function insertLayout1SessionRowInTx(
    tx: Tx,
    params: Readonly<{
        prepared: PreparedLayout1SessionCreate;
        effectiveEncryptionMode: "e2ee" | "plain";
        ownerAccountMode: "e2ee" | "plain";
        ownerAccount: SessionCreatorOwnerAccountRow;
        authentication: SessionAccessAuthentication;
        sessionId?: string;
        validatedInitialAccessAudience?: readonly string[];
        sessionCreationAuthorization?: SessionCreationExecutionAuthorization;
        presetPoolSelections?: SessionLifecyclePoolSelections;
        runnerBirthAdmission?: RunnerBirthRecipientAdmission;
    }>,
): Promise<Readonly<{ session: CreatedSessionRow; ownerDataEncryptionKey: string | null; machineAccessBindingCommittedFor?: string }>> {
    const { prepared, effectiveEncryptionMode } = params;
    await assertSessionOwnerKeyNotRetired(
        tx, prepared.accountId, params.ownerAccountMode, effectiveEncryptionMode, prepared.dataEncryptionKey,
    );
    const display = prepared.displayProjectionV1 == null ? null
        : validateSessionDisplayProjectionV1({ projection: prepared.displayProjectionV1,
            sessionMode: effectiveEncryptionMode, accountMode: params.ownerAccountMode,
            metadataVersion: 0, metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1 });
    if (prepared.displayProjectionV1 != null && !display?.ok) throw new SessionOwnerEnvelopeError();
    const scopedStepBirth = prepared.restrictedSpawnBirth === true && prepared.originKind === "run_step";
    const runSealedOwnerMetadata = scopedStepBirth && prepared.ownerRecipientContentPublicKeyFingerprint !== undefined;
    // This metadata was sealed with the Run's step key. Its admitted metadata envelope
    // uses v2 even while the Account itself still writes the predecessor format.
    if (runSealedOwnerMetadata && (prepared.ownerMetadata.t !== 'encrypted'
        || !prepared.ownerMetadata.c.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX))) throw new SessionOwnerEnvelopeError();
    if (!areAccountScopedWritesAllowedForFencedRow(params.ownerAccount, readSessionOwnerContentWrites(
        runSealedOwnerMetadata ? undefined : prepared.ownerMetadata, display?.ok ? display.projection.owner : undefined,
    ))) {
        // The Account's own content already uses the current format: its creator may prepare this Session again.
        if (params.ownerAccount.accountScopedWriteV2At !== null) throw new SessionOwnerKeyRetiredError();
        throw new SessionOwnerEnvelopeError();
    }
    if (prepared.originSessionId !== undefined) {
        const originAccess = await resolveSessionAccessForOperation(tx, {
            accountId: prepared.accountId,
            sessionId: prepared.originSessionId,
            authentication: params.authentication,
            capability: "readTranscript",
        });
        if (originAccess.status !== "allowed") throw new SessionCreationOriginError();
    }
    let originSessionId = prepared.originSessionId;
    let workflowManagerSessionId: string | undefined;
    if (prepared.originRunId !== undefined) {
        const run = await tx.automationRun.findFirst({
            where: workflowRunIdentityWhere({ accountId: prepared.accountId, runId: prepared.originRunId }),
            select: workflowResultRecipientSelect,
        });
        if (!run) throw new SessionCreationOriginError();
        if (scopedStepBirth && prepared.manager) {
            if (prepared.manager.sessionId !== run.originSessionId) throw new SessionCreationOriginError();
            originSessionId = run.originSessionId;
        }
        if (prepared.originKind === "run_step" && prepared.manager?.sessionId === run.originSessionId) {
            // A step born during handover may keep the old manager and can be handed over from its chat.
            workflowManagerSessionId = workflowResultRecipient(run) ?? undefined;
        }
    }
    if (prepared.discussionParticipant) {
        if (!prepared.discussionParticipantLaunch) throw new SessionCreationOriginError();
        const admission = await validateDiscussionParticipantBirthInTx(tx, {
            accountId: prepared.accountId, discussionParticipant: prepared.discussionParticipant,
            launch: prepared.discussionParticipantLaunch, authentication: params.authentication,
        });
        if (!admission.ok) throw new SessionCreationOriginError(
            admission.error === "discussion_participant_launch_unavailable" ? admission.error : undefined);
        if (admission.value.sessionId !== null) throw new SessionCreationOriginError();
    }
    const now = new Date();
    const sourceDates = prepared.externalSourceDates;
    const activityMs = Math.min(now.getTime(), sourceDates?.updatedAtMs ?? sourceDates?.createdAtMs ?? now.getTime());
    const createdAt = sourceDates ? new Date(Math.min(activityMs, sourceDates.createdAtMs ?? activityMs)) : now;
    const authorization = params.sessionCreationAuthorization;
    // The verified spawn binding already names the admitted Machine. An ordinary
    // Account request can name a target only through Home's Machine admission.
    const authorizedMachineId = projectSessionCreationAuthorizationMachineId(authorization);
    const inPlace = prepared.managedCreation?.inPlace === true;
    const ownerRecipientFingerprint = prepared.ownerRecipientContentPublicKeyFingerprint;
    const signedBirth = prepared.enrolledManagedBirth && (!prepared.managedCreation || inPlace || ownerRecipientFingerprint !== undefined)
        ? await readSignedSessionBirthInTx(tx, prepared.accountId, prepared.enrolledManagedBirth)
        : null;
    if (ownerRecipientFingerprint !== undefined && !signedBirth && !scopedStepBirth) throw new SessionCreationOriginError();
    const restrictedBirthInstallation = prepared.restrictedSpawnBirth && authorization && !("binding" in authorization)
        ? authorization : undefined;
    const managedBirth = prepared.managedCreation ? await validateManagedCreationBirthInTx(tx, {
        accountId: prepared.accountId,
        birth: prepared.managedCreation,
        ...(inPlace ? { inPlace: signedBirth, executionMachineId: authorizedMachineId } : {}),
        ...(restrictedBirthInstallation
            ? { executionMachineId: restrictedBirthInstallation.machineId, signedCommitter: restrictedBirthInstallation }
            : ownerRecipientFingerprint !== undefined && signedBirth ? { signedCommitter: signedBirth } : {}),
    }) : undefined;
    if (managedBirth === false) throw new SessionCreationOriginError();
    const createdByApiTokenId = await readSessionCreationApiTokenIdInTx(tx, prepared.accountId, authorization);
    let birthMachineId = managedBirth?.enrolledMachineId ?? authorizedMachineId ?? signedBirth?.machineId;
    const launch = prepared.launch;
    let preparedFirstPlacement: { homeId: string; machineId: string; installationId: string } | undefined;
    if (launch?.preparedFirstMessage && (!params.authentication.verifiedPresentAccountCredential
        || authorization || prepared.enrolledManagedBirth || prepared.managedCreation || prepared.restrictedSpawnBirth
        || prepared.hostedCloudHomeId !== undefined || !launch.machineId || !launch.installationId || birthMachineId)) {
        throw new SessionCreationOriginError();
    }
    if (!birthMachineId && launch?.machineId && !authorization && !prepared.enrolledManagedBirth) {
        if (launch.preparedFirstMessage) await lockMachinePublicationInTx(tx, launch.machineId);
        const admission = await resolveMachineAdmissionInTx(tx, { actorAccountId: prepared.accountId,
            machineId: launch.machineId, requiredRole: 'use' });
        if (admission.kind === 'admitted') birthMachineId = admission.machineId;
        if (launch.preparedFirstMessage) {
            if (admission.kind !== 'admitted' || admission.custodianAccountId !== prepared.accountId
                || admission.machineId !== launch.machineId || admission.installationId !== launch.installationId) {
                throw new SessionCreationOriginError();
            }
            const homeId = await readCurrentServerIdentityId(process.env, tx);
            if (!homeId) throw new SessionCreationOriginError();
            preparedFirstPlacement = { homeId, machineId: admission.machineId, installationId: admission.installationId };
        }
    }
    const runnerBirth = params.runnerBirthAdmission;
    if (runnerBirth && (effectiveEncryptionMode !== 'e2ee' || params.ownerAccountMode !== 'e2ee'
        || runnerBirth.tx !== tx || runnerBirth.sessionId !== params.sessionId || runnerBirth.accountId !== prepared.accountId
        || !prepared.dataEncryptionKey || Buffer.from(prepared.dataEncryptionKey).toString('base64') !== runnerBirth.sessionDataKey)) throw new SessionOwnerEnvelopeError();
    if (ownerRecipientFingerprint !== undefined) {
        if ((!managedBirth && !scopedStepBirth) || runnerBirth || effectiveEncryptionMode !== 'e2ee' || params.ownerAccountMode !== 'e2ee'
            || !prepared.dataEncryptionKey) throw new SessionOwnerEnvelopeError();
        const currentRecipients = await readCurrentAccountResourceRecipientsInTx(tx, [prepared.accountId]);
        const recipient = currentRecipients.get(prepared.accountId)?.recipient;
        if (!recipient) throw new SessionInitialAccessError('recipient_key_unavailable');
        const rejection = readResourceRecipientEnvelopeBindingRejectionV1({
            encryptedDataKey: prepared.dataEncryptionKey,
            recipientContentPublicKeyFingerprint: ownerRecipientFingerprint,
        }, { tag: ENCRYPTED_DATA_KEY_OTHER_TAG, fingerprint: recipient.bindingFingerprint });
        if (rejection === 'fingerprint_mismatch') throw new SessionInitialAccessError('recipient_changed');
        if (rejection) throw new SessionOwnerEnvelopeError();
    }
    const writesSelfEnvelope = prepared.dataEncryptionKey !== null
        && readEncryptedDataKeyEnvelopeV1Tag(prepared.dataEncryptionKey) === ENCRYPTED_DATA_KEY_SELF_TAG;
    // A Session that names no computer is sealed for its owner's enrolled devices.
    // A named computer keeps the exact installation admission below.
    const namesComputer = Boolean(birthMachineId || prepared.launch || authorization || prepared.managedCreation
        || prepared.enrolledManagedBirth || prepared.restrictedSpawnBirth || runnerBirth || prepared.discussionParticipantLaunch);
    if (writesSelfEnvelope && (params.ownerAccountMode !== 'e2ee' || effectiveEncryptionMode !== 'e2ee')) {
        throw new SessionOwnerEnvelopeError();
    }
    if (writesSelfEnvelope && !namesComputer) {
        const owner = (await readAccountResourceRecipientAdmissionsInTx(tx, [prepared.accountId])).get(prepared.accountId);
        const format = resolveResourceBirthEnvelopeV1({
            mode: effectiveEncryptionMode, accountRecipient: projectResourceBirthRecipientState(owner), custody: "local-root",
        });
        if (format.kind !== "self") throw new SessionOwnerEnvelopeError();
    }
    if (writesSelfEnvelope && namesComputer) {
        // Beside managed files the committing controller runs the Agent's Session, whichever computer the files name.
        const readerMachineId = inPlace ? signedBirth?.machineId : birthMachineId;
        if (!readerMachineId || launch?.machineId !== readerMachineId || !launch.installationId) throw new SessionOwnerEnvelopeError();
        // A scoped start seals the Machine its own copy of the Session key, so that Machine never opens this one.
        if (!prepared.restrictedSpawnBirth) {
            if (!preparedFirstPlacement) await lockMachinePublicationInTx(tx, readerMachineId);
            const target = await readOwnSessionContentRootTargetInTx(tx, {
                accountId: prepared.accountId, machineId: readerMachineId, installationId: launch.installationId,
            });
            if (target === 'upgrade-pending') throw new SessionContentRootUpgradePendingError();
            if (target !== 'ready') throw new SessionOwnerEnvelopeError();
        }
    }
    const plainManagedDirectory = effectiveEncryptionMode === 'plain' && prepared.ownerMetadata.t === 'plain'
        && readSessionDirectoryKind(prepared.ownerMetadata.v.workspace) === 'managed';
    const projectKey = plainManagedDirectory ? null : prepared.initialProjectKey;
    const session = await tx.session.create({
        data: encodeSessionStoredContent({
            ...(params.sessionId ? { id: params.sessionId } : {}),
            accountId: prepared.accountId,
            managedCreationId: prepared.managedCreation?.managedId ?? null,
            ...(inPlace ? { managedCreationInPlace: true } : {}),
            createdByApiTokenId,
            launchProfileDigest: birthMachineId ? prepared.launch?.profileDigest : undefined,
            originKind: prepared.originKind ?? "none",
            originSessionId: originSessionId ?? null,
            originRunId: prepared.originRunId ?? null,
            originDiscussionId: prepared.discussionParticipant?.discussionId ?? null,
            originDiscussionParticipantSlotId: prepared.discussionParticipant?.participantSlotId ?? null,
            workDepth: prepared.workDepth ?? 0,
            tag: prepared.tag,
            encryptionMode: effectiveEncryptionMode,
            metadata: prepared.metadata,
            projectKey,
            projectKeyNone: projectKey === null,
            metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
            ownerMetadata: JSON.stringify(prepared.ownerMetadata),
            ...(prepared.recordAssociationKey === undefined ? {} : { recordAssociationKey: prepared.recordAssociationKey }),
            displayProjectionV1: display?.ok ? JSON.stringify(display.projection) : null,
            agentState: prepared.agentState,
            ...(prepared.usageTimingV1 ? { usageTimingV1: prepared.usageTimingV1 } : {}),
            createdAt,
            lastActiveAt: now,
            meaningfulActivityAt: sourceDates ? new Date(activityMs) : now,
            ...(prepared.requestedStorageState
                ? { currentStorageState: prepared.requestedStorageState }
                : {}),
            ...(prepared.primaryTeamId !== undefined ? { primaryTeamId: prepared.primaryTeamId } : {}),
        }),
    }).then(decodeSessionStoredContent);
    if (prepared.hostedCloudHomeId !== undefined) {
        const runtimeMachineTarget = {
            kind: 'home', homeId: prepared.hostedCloudHomeId, accountId: session.accountId, sessionId: session.id,
        } as const;
        const placed = await writeSessionRuntimeMachineTargetInTx(tx, { id: session.id }, runtimeMachineTarget);
        if (!placed) throw new Error('Could not commit the Home Session birth placement');
        session.runtimeMachineTarget = runtimeMachineTarget;
    } else if (prepared.restrictedSpawnBirth) {
        // The native birth ingress admitted this exact installation under the signed spawn.
        if (!authorization || 'binding' in authorization) throw new ApiTokenOperationError('invalid_token');
        const runtimeMachineTarget = {
            homeId: authorization.serverIdentityId,
            accountId: session.accountId,
            sessionId: session.id,
            machineId: authorization.machineId,
            installationId: authorization.installationId,
        };
        const placed = await writeSessionRuntimeMachineTargetInTx(tx, { id: session.id }, runtimeMachineTarget);
        if (!placed) throw new Error('Could not commit the Restricted Session birth placement');
        session.runtimeMachineTarget = runtimeMachineTarget;
    } else if (preparedFirstPlacement) {
        const runtimeMachineTarget = { ...preparedFirstPlacement, accountId: session.accountId, sessionId: session.id };
        const placed = await writeSessionRuntimeMachineTargetInTx(tx, { id: session.id }, runtimeMachineTarget);
        if (!placed) throw new Error('Could not commit the prepared Session birth placement');
        session.runtimeMachineTarget = runtimeMachineTarget;
    }
    // The Account-local birth fence already covers binding an owned installation.
    // Shared or unproven targets keep the independently admitted binding request.
    const signedOwnedMachineId = authorization && !('binding' in authorization)
        && authorization.actionId === 'session.spawn_new' && authorization.custodianAccountId === prepared.accountId
        ? authorization.machineId
        : !authorization && signedBirth?.custodianAccountId === prepared.accountId ? signedBirth.machineId : undefined;
    // Unattended starts have no device to bind the new Session. Plain Run steps need only the machine association.
    const startedByApiToken = authorization && !('binding' in authorization) && authorization.startedByApiTokenId !== undefined;
    const plainRestrictedStep = scopedStepBirth && effectiveEncryptionMode === 'plain'
        && restrictedBirthInstallation?.enrolledWorkflowRunStep?.pressed === true;
    const boundMachineId = signedOwnedMachineId ?? (startedByApiToken || plainRestrictedStep ? restrictedBirthInstallation?.machineId : undefined);
    let machineAccessBindingCommittedFor: string | undefined;
    if (boundMachineId && (!managedBirth || restrictedBirthInstallation)) {
        const binding = await createSessionMachineAccessKeyInTx(tx, {
            newbornSession: session, machineId: boundMachineId, data: randomUUID(),
        });
        if (binding.ok || binding.reason === 'already-exists') machineAccessBindingCommittedFor = boundMachineId;
    }
    if (managedBirth && !inPlace) {
        await bindManagedCreationScopeRetentionInTx(tx, managedBirth, { kind: 'session', sessionId: session.id });
    }
    const presetBirth = managedBirth ?? signedBirth?.preset;
    if (presetBirth) await recordManagedPresetSessionBirthInTx(tx, presetBirth, now);
    // The owner is an ordinary recipient of their own Session key, so their
    // envelope lands in the one canonical tuple inside this same transaction. A
    // plain Session is genuinely keyless and writes nothing; a legacy-credential
    // Session that carries no per-Session key also writes nothing, and stays
    // readable through the historical owner-only path.
    if (effectiveEncryptionMode !== "plain" && prepared.dataEncryptionKey) {
        const owner = await writeSessionDataKeyEnvelopeInTx(tx, {
            sessionId: session.id,
            recipientAccountId: session.accountId,
            encryptedDataKey: prepared.dataEncryptionKey,
            ...(runnerBirth || ownerRecipientFingerprint !== undefined
                ? { suite: 'other' as const, recipientContentPublicKeyFingerprint: ownerRecipientFingerprint }
                : writesSelfEnvelope ? { suite: 'self' as const } : {}),
            markRecipientChanged: false,
        });
        if (!owner.ok) throw new SessionOwnerEnvelopeError();
    }
    await initializeSessionOwnerReadStateInTx(tx, { accountId: session.accountId, sessionId: session.id });
    const initialAccess = prepared.initialAccess ?? { grants: [] };
    const accessResult = await applyInitialSessionAccessInTx(tx, {
        creatorAccountId: prepared.accountId,
        sessionId: session.id,
        initialAccess,
        authentication: params.authentication,
        newborn: {
            validatedAudience: params.validatedInitialAccessAudience,
            session: {
                accountId: session.accountId,
                primaryTeamId: session.primaryTeamId,
                encryptionMode: session.encryptionMode,
            },
        },
    });
    if (!accessResult.ok) throw new SessionInitialAccessError(accessResult.error, accessResult.ineligibleSubjects);
    if (prepared.discussionParticipant && prepared.discussionParticipantLaunch) {
        const bound = await bindDiscussionParticipantSessionInTx(tx, {
            accountId: prepared.accountId, discussionParticipant: prepared.discussionParticipant,
            launch: prepared.discussionParticipantLaunch, sessionId: session.id, authentication: params.authentication,
        });
        if (!bound.ok) throw new SessionCreationOriginError(
            bound.error === "discussion_participant_launch_unavailable" ? bound.error : undefined);
    }
    if (prepared.manager) {
        const relation = await attachCreatedSessionManagerInTx(tx, {
            accountId: prepared.accountId, sessionId: session.id,
            managerSessionId: prepared.manager.sessionId, setByAnotherPerson: prepared.manager.setByAnotherPerson,
            policy: prepared.manager.policy,
            authentication: params.authentication,
        }, workflowManagerSessionId);
        // People who read the lead but not this Session keep it from reporting there; it still starts, without the lead.
        const startsWithoutLead = !relation.ok && relation.error === "manager_forbidden" && relation.reason === "pairwise";
        if (!relation.ok && !startsWithoutLead) throw new SessionCreationManagerError(relation);
    }
    if (accessResult.directShares.length > 0) {
        const sharedByUser = await tx.account.findUnique({
            where: { id: prepared.accountId },
            select: ACCOUNT_DISPLAY_PROFILE_SELECT,
        });
        for (const directShare of accessResult.directShares) {
            const recipientAccountId = directShare.sharedWithUserId;
            scheduleReleasedDirectShareEvent(tx, {
                recipientAccountId,
                publication: accessResult.effects.accountCursors.get(recipientAccountId),
                event: projectReleasedDirectShareEvent({
                    recipientAccountId,
                    effects: accessResult.effects,
                    directShare,
                    directShareRemoved: false,
                }),
                sharedByUser,
            });
        }
    }
    const teamCredentialBindings = prepared.teamCredentialBindings;
    if (teamCredentialBindings !== undefined) {
        const bindingResult = await writeSessionTeamCredentialBindingsInTx(tx, {
            sessionId: session.id,
            accountId: prepared.accountId,
            intents: teamCredentialBindings,
            authentication: params.authentication,
            ...(params.sessionCreationAuthorization && !('modelBirth' in params.sessionCreationAuthorization)
                ? { creationAuthorization: 'binding' in params.sessionCreationAuthorization
                    ? params.sessionCreationAuthorization.binding : params.sessionCreationAuthorization } : {}),
        });
        if (!bindingResult.ok) throw new SessionTeamCredentialBindingError(bindingResult.reason);
        if (teamCredentialBindings.length > 0) {
            // Access must still be current at publication. The accepted row owns the model decision.
            const resourceIntents = teamCredentialBindings.map(intent => intent.resourceId !== null && intent.deliveryMode === 'direct'
                ? { ...intent, providerModelSelection: undefined } : intent);
            beforeAccountChangePublication(tx, [prepared.accountId], async client => {
                const current = await validateSessionTeamCredentialBindingIntentsInTx(client, {
                    sessionId: session.id, accountId: prepared.accountId, intents: resourceIntents,
                    authentication: params.authentication,
                });
                if (!current.ok) throw new SessionTeamCredentialBindingError(current.reason);
            });
        }
    }
    const initialLifecycleTriggerIds = new Set<string>(prepared.initialTriggers?.flatMap(admission => admission.triggers
        .flatMap(({ triggerId, trigger }) => trigger.kind === 'sessionLifecycle' ? [triggerId] : [])) ?? []);
    if (prepared.initialTriggers?.length) {
        const featurePolicy = await resolveAutomationRecipeFeaturePolicy({ tx });
        if (!featurePolicy.workflowsEnabled) throw new SessionInitialTriggerAdmissionError("feature_disabled");
        try {
            for (const admission of prepared.initialTriggers) {
                const triggers: AutomationTriggerCreateRequest[] = [];
                for (const { triggerId, trigger } of admission.triggers) {
                    if (trigger.kind === "sessionLifecycle" || trigger.kind === "schedule") {
                        triggers.push({ triggerId, trigger });
                    } else {
                        // PR triggers need their Session's Channel binding; plugin/run
                        // sources likewise require their existing post-birth setup owner.
                        throw new SessionInitialTriggerAdmissionError("target_unavailable");
                    }
                }
                const boundInput = AutomationDefinitionCreateRequestSchema.safeParse({
                    ...admission, scopeSessionId: session.id, triggers,
                });
                if (!boundInput.success) throw new SessionInitialTriggerAdmissionError("invalid_input");
                await createAutomationInTx(tx, {
                    accountId: prepared.accountId,
                    input: boundInput.data,
                    newbornSession: session,
                    authentication: teamOperationAuthenticationFromSessionAccess(params.authentication),
                    presetPoolSelections: params.presetPoolSelections?.get(prepared.accountId),
                });
            }
        } catch (error) {
            if (error instanceof AutomationValidationError || error instanceof AutomationStoredContentReadError
                || isPrismaErrorCode(error, "P2002")) {
                throw new SessionInitialTriggerAdmissionError("invalid_input");
            }
            throw error;
        }
    }
    const birthRecipientAccountIds = [prepared.accountId, ...accessResult.effects.accountCursors.keys()];
    const lifecycleAdmissions = await admitSessionLifecycleAutomationRunsTx({
        tx, accountId: prepared.accountId,
        presetPoolSelections: params.presetPoolSelections,
        sourceSession: { ...session, birthMachineId, knownRecipientAccountIds: birthRecipientAccountIds },
        recipientAccountIds: birthRecipientAccountIds,
        occurrence: { v: 1, kind: "sessionLifecycle", event: "sessionStarted",
            sourceSessionId: session.id, occurredAt: session.createdAt.getTime() },
    });
    for (const admission of lifecycleAdmissions) {
        if (initialLifecycleTriggerIds.has(admission.triggerId) && admission.result.kind === 'ineligible') {
            throw new SessionInitialTriggerAdmissionError(
                admission.result.reason === 'featureDisabled' ? 'feature_disabled' : 'invalid_input',
            );
        }
    }
    const ownerDataEncryptionKey = await publishSessionCreationInTx(tx, {
        session,
        ownerAccountMode: params.ownerAccountMode,
        newborn: {
            ownerAccount: params.ownerAccount,
            ownerDataEncryptionKeyBytes: effectiveEncryptionMode !== "plain" ? prepared.dataEncryptionKey : null,
        },
    });
    return { session, ownerDataEncryptionKey, ...(machineAccessBindingCommittedFor ? { machineAccessBindingCommittedFor } : {}) };
}

/** Applies the submitted organization placement to a freshly created Session. */
export async function applyRequestedSessionPlacementInTx(
    tx: Tx,
    params: Readonly<{
        prepared: PreparedLayout1SessionCreate;
        sessionId: string;
    }>,
): Promise<SessionOrganizationPlacement> {
    const requested = params.prepared.organizationPlacement;
    if (
        !requested
        || (requested.folderId === null && requested.tagIds.length === 0)
    ) {
        return { ...UNPLACED_SESSION_ORGANIZATION };
    }
    const applied = await applySessionCreationPlacementInTx(tx, {
        accountId: params.prepared.accountId,
        sessionId: params.sessionId,
        folderId: requested.folderId,
        tagIds: [...requested.tagIds],
    });
    if ("error" in applied) {
        throw new SessionCreationPlacementError(applied.error);
    }
    return applied;
}
