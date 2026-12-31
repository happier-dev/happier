import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { ExternalSessionSourceDatesV1 } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import { asServerProtocolZod } from '@/app/api/utils/protocolComposableZodAdapter';
import type { UsageSessionTimingV1 } from '@happier-dev/protocol/usage/usageWorkEvidence';
import * as z from 'zod/mini';
import { SESSION_RECORD_ASSOCIATION_CONFLICT, sessionRecordAssociationKeyMatchesAccountModeV1 } from '@happier-dev/protocol/sessions/listing/recordHistory';
import { SessionIdSchema } from '@happier-dev/protocol/sessions/idsV1';
import { isSessionEncryptionModeAllowedByStoragePolicy, resolveEffectiveDefaultAccountEncryptionMode } from '@happier-dev/protocol/encryption/storagePolicyDecisions';
import { resolveSessionOwnerMetadataModeV1, SessionSharedMetadataV1Schema, validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1, type SessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { SessionDisplayProjectionV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { type SessionInitialAccessMaterializedV1 } from '@happier-dev/protocol/sessions/access/sessionInitialAccessDraftV1';
import { SessionCreateOriginFieldsV1Schema, type SessionCreateOriginFieldsV1 } from '@happier-dev/protocol/sessions/creation/sessionCreateOriginV1';
import { SessionManagerV1Schema, type SessionManagerV1, type SessionManagerSetResultV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { SessionInitialTriggerAdmissionV1Schema, type SessionInitialTriggerAdmissionV1 } from '@happier-dev/protocol/sessions/creation/sessionInitialTriggerAdmissionV1';
import type { SessionAccessGrantErrorCode } from "@/app/session/access/sessionAccessGrantService";
import type { SessionTeamCredentialBindingIntentListV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import type { SessionTeamCredentialBindingRejection } from "@/app/teams/credentials/sessionBinding";
import type { ManagedSessionBirthProofV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { SessionManagedCreationRequestSchema } from './sessionCreateRequest';
import { decodeEncryptedDataKeyEnvelopeV1Base64 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';

import {
    resolveRequestedSessionModeRejectionCode,
    type EncryptionPolicyRejectionCode,
} from "@/app/session/encryptionRejectionCodes";

/**
 * Canonical Layout-1 Session creation preparation.
 *
 * This owner holds every pure Layout-1 admission decision shared by ordinary
 * create-or-rejoin and fresh bound creation: storage-policy admission, the
 * effective Session encryption mode, owner-envelope/Account-mode agreement,
 * strict plain stored content, and the fact that a plain Session never carries
 * a data key. Current database facts stay in the transaction entries, which
 * re-run `validateLayout1SessionStoredContentForMode` against the fenced
 * Account row before writing.
 */

/**
 * Mirrors the protocol's encryption vocabulary. The protocol package does not
 * re-export those type aliases from its root today, and widening its public
 * surface is not this owner's call.
 */
export type AccountEncryptionMode = "plain" | "e2ee";
export type EncryptionStoragePolicy = "optional" | "plaintext_only" | "required_e2ee";

export type SessionOrganizationPlacementInput = Readonly<{
    folderId: string | null;
    tagIds: readonly string[];
}>;

export type Layout1SessionCreateRejection =
    | Readonly<{ reason: "invalid-params" }>
    | Readonly<{ reason: "session-origin-forbidden" }>
    | Readonly<{ reason: "discussion_participant_launch_unavailable" }>
    | Readonly<{ reason: "credential_scope_denied" }>
    | Readonly<{ reason: "session-manager-invalid"; result: Extract<SessionManagerSetResultV1, { ok: false }> }>
    | Readonly<{ reason: "account-disabled" }>
    | Readonly<{ reason: "encryption_material_unavailable" }>
    | Readonly<{ reason: "encryption-mode-not-allowed"; code: EncryptionPolicyRejectionCode }>
    | Readonly<{ reason: "privacy-upgrade-required" }>
    | Readonly<{ reason: "session-content-root-upgrade-pending" }>
    | Readonly<{ reason: "session-managed-target-busy" }>
    | Readonly<{ reason: typeof SESSION_RECORD_ASSOCIATION_CONFLICT }>
    | Readonly<{ reason: "invalid-organization-placement" }>
    | Readonly<{ reason: "session-initial-trigger-invalid"; code: "invalid_input" | "target_unavailable" | "feature_disabled" }>
    | Readonly<{
        reason: "session-initial-access-invalid";
        code: SessionAccessGrantErrorCode | "session_initial_access_creator_mismatch";
        ineligibleSubjects?: readonly PrincipalRefV1[];
    }>
    | Readonly<{
        reason: "team-credential-binding-invalid";
        code: SessionTeamCredentialBindingRejection;
    }>;

/** Refusals only a reserved-identity creation can produce. */
export type FreshBoundLayout1SessionCreateRejection =
    | Layout1SessionCreateRejection
    | Readonly<{ reason: "session-id-taken" }>
    | Readonly<{ reason: "session-tag-taken" }>;

export type Layout1SessionCreateRequest = Readonly<SessionCreateOriginFieldsV1 & {
    managedCreation?: z.infer<typeof SessionManagedCreationRequestSchema>;
    enrolledManagedBirth?: ManagedSessionBirthProofV1 & { body: unknown };
    launch?: import('@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1').SessionLaunchHeaderV1;
    manager?: SessionManagerV1;
    accountId: string;
    tag: string;
    recordAssociationKey?: string;
    /** Shared metadata as stored: canonical JSON for plain, ciphertext for E2EE. */
    metadata: string;
    ownerMetadata: SessionOwnerMetadataEnvelopeV1;
    initialProjectKey?: string | null;
    displayProjectionV1?: SessionDisplayProjectionV1 | null;
    agentState: string | null;
    usageTimingV1?: UsageSessionTimingV1;
    /** Base64 Session data key; only an E2EE Session may carry one. */
    dataEncryptionKey: string | null;
    ownerRecipientContentPublicKeyFingerprint?: string;
    requestedEncryptionMode: "e2ee" | "plain" | undefined;
    requestedStorageState: "machine_only" | undefined;
    externalSourceDates?: ExternalSessionSourceDatesV1;
    organizationPlacement: SessionOrganizationPlacementInput | undefined;
    initialAccess?: SessionInitialAccessMaterializedV1;
    initialTriggers?: readonly SessionInitialTriggerAdmissionV1[];
    preparedFinalSessionId?: string;
    primaryTeamId?: string | null;
    teamCredentialBindings?: SessionTeamCredentialBindingIntentListV1;
    accountEncryptionMode: AccountEncryptionMode;
    storagePolicy: EncryptionStoragePolicy;
    defaultAccountMode: AccountEncryptionMode;
}>;

export type PreparedLayout1SessionCreate = Readonly<SessionCreateOriginFieldsV1 & {
    restrictedSpawnBirth?: true;
    /** Home admitted this Cloud birth before entering the shared layout writer. */
    hostedCloudHomeId?: string;
    managedCreation?: Layout1SessionCreateRequest['managedCreation'];
    enrolledManagedBirth?: Layout1SessionCreateRequest['enrolledManagedBirth'];
    launch?: Layout1SessionCreateRequest['launch'];
    manager?: SessionManagerV1;
    accountId: string;
    tag: string;
    recordAssociationKey?: string;
    metadata: string;
    ownerMetadata: SessionOwnerMetadataEnvelopeV1;
    initialProjectKey?: string | null;
    displayProjectionV1?: SessionDisplayProjectionV1 | null;
    agentState: string | null;
    usageTimingV1?: UsageSessionTimingV1;
    dataEncryptionKey: Uint8Array<ArrayBuffer> | null;
    ownerRecipientContentPublicKeyFingerprint?: string;
    /** Resolved from the Account row observed before the fence; the transaction re-resolves it. */
    effectiveEncryptionMode: "e2ee" | "plain";
    requestedEncryptionMode: "e2ee" | "plain" | undefined;
    requestedStorageState: "machine_only" | undefined;
    externalSourceDates?: ExternalSessionSourceDatesV1;
    organizationPlacement: SessionOrganizationPlacementInput | undefined;
    initialAccess?: SessionInitialAccessMaterializedV1;
    initialTriggers?: readonly SessionInitialTriggerAdmissionV1[];
    preparedFinalSessionId?: string;
    primaryTeamId?: string | null;
    teamCredentialBindings?: SessionTeamCredentialBindingIntentListV1;
    storagePolicy: EncryptionStoragePolicy;
    defaultAccountMode: AccountEncryptionMode;
}>;

export type PrepareLayout1SessionCreateResult =
    | Readonly<{ ok: true; prepared: PreparedLayout1SessionCreate }>
    | Readonly<{ ok: false; rejection: Layout1SessionCreateRejection }>;

export function resolveEffectiveLayout1SessionEncryptionMode(params: Readonly<{
    storagePolicy: EncryptionStoragePolicy;
    defaultAccountMode: AccountEncryptionMode;
    requestedEncryptionMode: "e2ee" | "plain" | undefined;
    accountEncryptionMode: AccountEncryptionMode | null;
}>): "e2ee" | "plain" {
    if (params.storagePolicy === "required_e2ee") return "e2ee";
    if (params.storagePolicy === "plaintext_only") return "plain";
    return params.requestedEncryptionMode
        ?? params.accountEncryptionMode
        ?? resolveEffectiveDefaultAccountEncryptionMode(
            params.storagePolicy,
            params.defaultAccountMode,
        );
}

function isCanonicalPlainAgentState(agentState: string | null): boolean {
    if (agentState === null) return true;
    try {
        const parsed = JSON.parse(agentState);
        return typeof parsed === "object"
            && parsed !== null
            && !Array.isArray(parsed);
    } catch {
        return false;
    }
}

function isCanonicalPlainSharedMetadata(metadata: string): boolean {
    try {
        return SessionSharedMetadataV1Schema.safeParse(JSON.parse(metadata)).success;
    } catch {
        return false;
    }
}

/**
 * Owner-envelope/Account-mode agreement plus strict plain stored content.
 * Callers pass the Account mode they are authoritative for: the request-time
 * read before the transaction, and the fenced row inside it.
 */
export function validateLayout1SessionStoredContentForMode(params: Readonly<{
    accountEncryptionMode: AccountEncryptionMode;
    recordAssociationKey?: string;
    effectiveEncryptionMode: "e2ee" | "plain";
    hostedCloudHomeId?: string;
    ownerMetadata: SessionOwnerMetadataEnvelopeV1;
    metadata: string;
    agentState: string | null;
    usageTimingV1?: UsageSessionTimingV1;
}>): boolean {
    if (params.recordAssociationKey !== undefined
        && !sessionRecordAssociationKeyMatchesAccountModeV1(params.recordAssociationKey, params.accountEncryptionMode)) return false;
    if (!validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1({
        accountMode: resolveSessionOwnerMetadataModeV1({ accountMode: params.accountEncryptionMode,
            sessionMode: params.effectiveEncryptionMode,
            runtimePlacement: params.hostedCloudHomeId === undefined ? undefined : { kind: 'home' } }),
        envelope: params.ownerMetadata,
    }).ok) {
        return false;
    }
    if (params.effectiveEncryptionMode !== "plain") return true;
    return isCanonicalPlainSharedMetadata(params.metadata)
        && isCanonicalPlainAgentState(params.agentState);
}

/**
 * Storage-policy admission for an explicitly requested Session mode. Session
 * creation applies it to every request shape, including released layouts that
 * carry no owner envelope, before any Account read.
 */
export function admitRequestedSessionEncryptionMode(params: Readonly<{
    storagePolicy: EncryptionStoragePolicy;
    requestedEncryptionMode: "e2ee" | "plain" | undefined;
}>): Layout1SessionCreateRejection | null {
    if (
        (params.requestedEncryptionMode === "plain"
            || params.requestedEncryptionMode === "e2ee")
        && !isSessionEncryptionModeAllowedByStoragePolicy(
            params.storagePolicy,
            params.requestedEncryptionMode,
        )
    ) {
        return {
            reason: "encryption-mode-not-allowed",
            code: resolveRequestedSessionModeRejectionCode({
                storagePolicy: params.storagePolicy,
            }),
        };
    }
    return null;
}

export function prepareLayout1SessionCreate(
    request: Layout1SessionCreateRequest,
    homePlacement?: Pick<PreparedLayout1SessionCreate, 'hostedCloudHomeId'>,
): PrepareLayout1SessionCreateResult {
    const managedCreation = z.optional(SessionManagedCreationRequestSchema).safeParse(request.managedCreation);
    if (!managedCreation.success) return { ok: false, rejection: { reason: "invalid-params" } };
    const origin = SessionCreateOriginFieldsV1Schema.safeParse({
        originKind: request.originKind,
        originSessionId: request.originSessionId,
        originRunId: request.originRunId,
        discussionParticipant: request.discussionParticipant,
        discussionParticipantLaunch: request.discussionParticipantLaunch,
        workDepth: request.workDepth,
    });
    if (!origin.success) return { ok: false, rejection: { reason: "invalid-params" } };
    const manager = z.optional(SessionManagerV1Schema).safeParse(request.manager);
    if (!manager.success) return { ok: false, rejection: { reason: "invalid-params" } };
    const preparedFinalSessionId = z.optional(asServerProtocolZod(SessionIdSchema)).safeParse(request.preparedFinalSessionId);
    if (!preparedFinalSessionId.success) return { ok: false, rejection: { reason: "invalid-params" } };
    const initialTriggers = z.optional(z.array(SessionInitialTriggerAdmissionV1Schema)).safeParse(request.initialTriggers);
    if (!initialTriggers.success) {
        return { ok: false, rejection: { reason: "session-initial-trigger-invalid", code: "invalid_input" } };
    }
    if (origin.data.discussionParticipant && initialTriggers.data?.length) {
        return { ok: false, rejection: { reason: "invalid-params" } };
    }
    const modeRejection = admitRequestedSessionEncryptionMode({
        storagePolicy: request.storagePolicy,
        requestedEncryptionMode: request.requestedEncryptionMode,
    });
    if (modeRejection) {
        return { ok: false, rejection: modeRejection };
    }

    const effectiveEncryptionMode = resolveEffectiveLayout1SessionEncryptionMode({
        storagePolicy: request.storagePolicy,
        defaultAccountMode: request.defaultAccountMode,
        requestedEncryptionMode: request.requestedEncryptionMode,
        accountEncryptionMode: request.accountEncryptionMode,
    });

    if (!validateLayout1SessionStoredContentForMode({
        accountEncryptionMode: request.accountEncryptionMode,
        recordAssociationKey: request.recordAssociationKey,
        effectiveEncryptionMode,
        hostedCloudHomeId: homePlacement?.hostedCloudHomeId,
        ownerMetadata: request.ownerMetadata,
        metadata: request.metadata,
        agentState: request.agentState ?? null,
    })) {
        return { ok: false, rejection: { reason: "invalid-params" } };
    }

    if (request.ownerRecipientContentPublicKeyFingerprint !== undefined
        && ((!managedCreation.data && origin.data.originKind !== "run_step") || !request.dataEncryptionKey || effectiveEncryptionMode !== "e2ee")) {
        return { ok: false, rejection: { reason: "invalid-params" } };
    }
    if (effectiveEncryptionMode === "plain" && request.dataEncryptionKey != null) {
        return { ok: false, rejection: { reason: "invalid-params" } };
    }

    const dataEncryptionKey = request.dataEncryptionKey
        ? new Uint8Array(Buffer.from(request.dataEncryptionKey, "base64"))
        : null;
    if (request.dataEncryptionKey && dataEncryptionKey?.[0] === ENCRYPTED_DATA_KEY_SELF_TAG
        && !decodeEncryptedDataKeyEnvelopeV1Base64(request.dataEncryptionKey)) {
        return { ok: false, rejection: { reason: "invalid-params" } };
    }

    return {
        ok: true,
        prepared: {
            ...(homePlacement?.hostedCloudHomeId !== undefined ? { hostedCloudHomeId: homePlacement.hostedCloudHomeId } : {}),
            ...(managedCreation.data ? { managedCreation: managedCreation.data } : {}),
            ...(request.enrolledManagedBirth ? { enrolledManagedBirth: request.enrolledManagedBirth } : {}),
            ...(request.launch ? { launch: request.launch } : {}),
            ...origin.data,
            ...(manager.data ? { manager: manager.data } : {}),
            accountId: request.accountId,
            tag: request.tag,
            ...(request.recordAssociationKey === undefined ? {} : { recordAssociationKey: request.recordAssociationKey }),
            metadata: request.metadata,
            ownerMetadata: request.ownerMetadata,
            initialProjectKey: request.initialProjectKey,
            displayProjectionV1: request.displayProjectionV1,
            agentState: request.agentState ?? null,
            dataEncryptionKey,
            ownerRecipientContentPublicKeyFingerprint: request.ownerRecipientContentPublicKeyFingerprint,
            effectiveEncryptionMode,
            requestedEncryptionMode: request.requestedEncryptionMode,
            requestedStorageState: request.requestedStorageState,
            ...(request.requestedStorageState === "machine_only" && request.externalSourceDates
                ? { externalSourceDates: request.externalSourceDates } : {}),
            organizationPlacement: request.organizationPlacement,
            initialAccess: request.initialAccess,
            ...(initialTriggers.data !== undefined ? { initialTriggers: initialTriggers.data } : {}),
            ...(preparedFinalSessionId.data !== undefined ? { preparedFinalSessionId: preparedFinalSessionId.data } : {}),
            primaryTeamId: request.primaryTeamId,
            ...(request.teamCredentialBindings !== undefined ? { teamCredentialBindings: request.teamCredentialBindings } : {}),
            storagePolicy: request.storagePolicy,
            defaultAccountMode: request.defaultAccountMode,
        },
    };
}
