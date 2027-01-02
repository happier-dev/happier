import { readCurrentArmedWorkflowGrantForRunInTx } from '@/app/automations/automationArmingGrant';
import type { RestrictedArmingDelegationContextV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { MACHINE_INSTALLATION_BINDING_STALE, MACHINE_REGISTRATION_SIGN_IN_REQUIRED, MACHINE_SIGN_IN_RE_PAIR_UNAVAILABLE } from "@happier-dev/protocol/machines/identity/installationIdentity";
import { isPersistentMachine } from "@happier-dev/protocol/machines/machineKind";
import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { decodeMachineStoredContent } from '@/storage/sessionMachineStoredContent';
import { changesMachineInstallationKey, resolveInstallationIdentityUpdate, updateMachineInstallationIdentityInTx } from "@/app/machines/installationIdentityUpdate";
import { canRePairPastEndedSignIn, readKeyReplacementRePairFingerprint } from "@/app/machines/keyReplacementRePair";
import { Fastify } from "../../types";
import { withManagedWakeAvailabilityInTx } from '@/app/machines/managed/managedWakeAvailability';
import { z } from "zod/mini";
import { readDeploymentAppEnrollmentsForMachinesInTx } from '@/app/deployments/deploymentAppEnrollment';
import { readTeamOperationAuthenticationFromRequest } from '@/app/teams/actorContext';
import { db, isPrismaErrorCode } from "@/storage/db";
import { log } from "@/utils/logging/log";
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { auth } from "@/app/auth/auth";
import { isMachineCliSignIn } from "@/app/auth/accountSignIns";
import { MACHINE_PAIRING_STATUS_QUERY_V1, MACHINE_RENTAL_WAKE_OWNER_QUERY_V1 } from "@happier-dev/protocol/machines/machineContentKeyTransitionV1";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { createHash, timingSafeEqual } from "node:crypto";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { applyHttpEntityTagPolicy } from "@/app/api/utils/httpEntityTag";
import { createScopedHttpEntityTagOnSend } from "@/app/api/utils/httpEntityTagOnSend";
import { ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER } from "@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1";
import { refuseOtherComputerSignIn, requireNonMachinePresentUserSignIn, PresentUserRequiredResponseSchema } from '@/app/api/utils/requirePresentUser';
import tweetnacl from "tweetnacl";
import * as privacyKit from "privacy-kit";
import { parseBooleanEnv } from "@/config/env";
import { admitAccountContentKey, readInstallationCustodianProofInTx } from "@/app/encryption/accountContentKeyAdmission";
import {
    applyVerifiedMachineRegistrationReplacement,
    MachineRegistrationReplacementError,
    type MachineRegistrationReplacementResult,
} from "@/app/machines/applyVerifiedMachineRegistrationReplacement";
import {
    computeContentPublicKeyFingerprint,
    normalizeContentPublicKeyFingerprint,
    validateMachineInstallationProof,
    matchesMachineInstallationIdentity,
    projectMachineInstallationRecipient,
    projectOwnMachineInstallationKeySelfBinding,
    readStoredMachineInstallationBinding,
    verifyMachineInstallationBindingForRegistration,
    canDiscardStaleMachineRegistrationBinding,
} from "@/app/machines/installationProof";
import {
    acquireMachineRegistrationAccountsInTx,
    assertLegacyMachineRegistrationAllowed,
    assertMachineInstallationSignInBoundInTx,
    assertMachineRegistrationUsesBoundSignIn,
    requireCurrentMachineInstallationSignInInTx,
    bindMachineRegistrationCredentialInTx,
    createMachineWithInstallationIdentityInTx,
    MachineRegistrationLimitError,
    MachineStorageModeMismatchError,
    readMachineRegistrationCredentialToBind,
    revokeMachineInTx,
    recheckMachineStoredContentMutationAdmissionInTx,
} from "@/app/machines/machineMutations";
import {
    serializeExternalActionMachineBootstrapRow,
    serializeMachineRow,
    serializeAccessibleMachineRow,
    MACHINE_HOST_FACTS_HTTP_PROJECTION,
    serializeMachineHostFacts,
    serializeManagedRentalWakeOwner,
    type MachineSerializationRow,
} from "@/app/machines/machineSerialization";
import { classifyMachineAvailabilityState } from '@/app/machines/machineStateGuards';
import type { FastifyRequest } from "fastify";
import { MACHINE_DETAIL_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { projectMachineDetail } from '@happier-dev/protocol/actions/specs/machine/discovery';
import { StoredMachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { decodePlainMachineStoredContent, isPlainMachineDataKeyMarker, machineStoredContentMatchesAccountMode, machineUpdateMatchesStoredMode } from '@happier-dev/protocol/machines/machineStoredContent';
import { decodeEncryptedDataKeyEnvelopeV1Base64, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import {
    deriveAccountEncryptionCurrentnessFromRow,
} from "@/app/encryption/accountContentKeyAdmission";
import {
    enforceCurrentAccountStoredContentCompatibilityForHttpRequest,
    readAccountStoredContentCompatibilityForHttpRequest,
} from "@/app/clientCompatibility/accountStoredContentCompatibility";
import { registerMachineContentRootUpgradeRoutes } from "./registerMachineContentRootUpgradeRoutes";
import { registerMachineReplacementRoutes } from "./registerMachineReplacementRoutes";
import { registerMachineAdmissionRoutes } from "./registerMachineAdmissionRoutes";
import { registerMachineInstallationDataKeyRoutes } from "./registerMachineInstallationDataKeyRoutes";
import { registerAlwaysOnServerEnrollmentRoutes } from './registerAlwaysOnServerEnrollmentRoutes';
import { registerMachineMaintenanceRoutes } from './registerMachineMaintenanceRoutes';
import { registerManagedRepairActions } from './registerManagedRepairActions';
import { registerMachineSessionMessageReplyRoutes } from './registerMachineSessionMessageReplyRoutes';
import { registerMachinePoolRoutes } from "./pools/registerMachinePoolRoutes";
import { prepareMachineRunsEndPoolSelections } from '@/app/automations/automationRunLifecycleAdmission';
import { MachineInstallationBindingV2Schema, MachineInstallationKeySelfBindingV1Schema } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { ManagedEnrollmentCorrelationV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { confirmHostedRestrictedEnrollmentInTx, installationRequiresRestrictedHomeComputerEnrollmentInTx,
    requiresRestrictedHomeComputerEnrollment } from '@/app/machines/managed/restrictedControllerEnrollment';
import { registerMachinePresetRoutes } from "./managed/registerMachinePresetRoutes";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { MachineEnrollmentCorrelationV1Schema } from '@happier-dev/protocol/machines/enrollmentV1';
import { registerManagedMachineRoutes } from "@/app/machines/managed/managedRoutes";
import { requireMachineEnrollmentInTx, linkMachineEnrollmentInTx } from "@/app/machines/machineEnrollment";
import { revokeUnboundManagedPairingSignInInTx } from '@/app/machines/managed/managedRead';
import { listMachinePairingRequiredIdsInTx, requiresLegacyMachineRegistrationRePairInTx } from "@/app/machines/machineContentRootReadiness";
import { ManagedMachineError, projectMachineDevcontainerChildrenInTx, readManagedEnrollmentAccountId,
    type StoredManagedMachine } from "@/app/machines/managed/managedRows";
import { MachineContentKeyTransitionInputV1Schema, MachineContentKeyTransitionResultV1Schema, MachineContentKeyTransitionSnapshotV1Schema, MachinePublishedRowV1Schema } from "@happier-dev/protocol/machines/machineContentKeyTransitionV1";
import { MachineInstallationMlDsa65PublicKeySchema, MachineInstallationXWingPublicKeySchema } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1, MACHINE_PREPARED_BIRTH_PROJECTION_V1, MachineReadBatchRequestV1Schema, MachineReadBatchResponseV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { isDeploymentDomainAddActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { MACHINE_PRESET_ARCHIVE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/machinePresetActionIdsV1';
import { transitionMachineContentKeyInTx, readMachineContentKeySnapshotInTx } from "@/app/machines/transitionMachineContentKeyInTx";
import { readCurrentManagedGuestActivityInTx } from '@/app/auth/externalActionExecutionAuthorization';
import { MACHINE_ACCESS_CLASS_HTTP_HEADER_V1, type SocketRpcMachineAdmissionContextV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { registerCloudMachineDefaultAccessRoutes } from './registerCloudMachineDefaultAccessRoutes';
import { registerMachineAccessRoutes } from './machineAccessRoutes';
import { registerMachineDriveReachRoutes } from './registerMachineDriveReachRoutes';
import { MACHINE_CARETAKING_OBSERVATION_PROJECTION_V1, MACHINE_PRESENCE_EVENTS_PROJECTION_V1 } from '@happier-dev/protocol/machines/machinePresenceTransitionsV1';
import { readMachineCaretakingEnrollment, readMachineCaretakingObservation } from '@/app/presence/machineCaretaking';
import { parseStoredMachinePresenceTransitions } from '@/app/presence/machinePresenceTransitions';
import {
    isPostQuantumAccount,
    listMachineCandidatesInTx,
    listScopedTeamMachineCandidatesInTx,
    postQuantumAccountSelect,
    readAccessibleMachineOpeningsInTx,
    readMachineIdsMadeForOneRunInTx,
    readSessionStartOnMachine,
    resolveEffectiveMachineAccessClassesInTx,
} from '@/app/machines/machineAccess';

// Accept is presentation demand only. An admitted Archive reads host facts even
// when its installed signer omits that unsigned header.
function readMachineProjection(request: FastifyRequest): 'hostFacts' | undefined {
    const binding = request.externalActionExecutionAuthorizationBinding;
    if (request.externalActionExecutionAuthorized === true
        && binding?.actionId === MACHINE_PRESET_ARCHIVE_ACTION_ID_V1
        && binding.presetPreparationAdmission) return 'hostFacts';
    return request.headers.accept === MACHINE_HOST_FACTS_HTTP_PROJECTION ? 'hostFacts' : undefined;
}

type MachineReadProjection = 'hostFacts' | 'hostFactsWithInstallation' | 'actionBootstrap' | 'preparedBirth';

/** Read the activation-signed Session binding of each owned runner in the discovery snapshot. */
async function readRunnerClaimsInTx(tx: Tx, creatorAccountId: string,
    accessible: readonly { machine: Pick<MachineSerializationRow, 'id' | 'kind'>; owned: boolean }[]) {
    const runnerIds = accessible.filter(({ machine, owned }) => owned && machine.kind === 'ephemeral_session_runner')
        .map(({ machine }) => machine.id);
    // Creator Account and Prisma's OFFSET each use a fixed binding.
    const claims = new Map<string, unknown>();
    for (const ids of portableQueryChunks({ values: runnerIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const activations = await tx.ephemeralRunnerActivation.findMany({
            where: { creatorAccountId, machineId: { in: [...ids] } },
            select: { machineId: true, claim: true },
        });
        for (const activation of activations) claims.set(activation.machineId, activation.claim);
    }
    return claims;
}

const machineReadProjectionQuery = { [MACHINE_PAIRING_STATUS_QUERY_V1]: z.optional(z.literal('1')),
    [MACHINE_RENTAL_WAKE_OWNER_QUERY_V1]: z.optional(z.literal('1')) };

async function readAccessibleMachineProjectionsInTx(
    tx: Tx,
    input: Readonly<{ actorAccountId: string; machineIds: readonly string[]; request: FastifyRequest; projection?: MachineReadProjection;
        compactRevoked?: boolean;
        daemonStateScope?: 'active';
        includeOwnInstallationProof?: true;
        /** One computer named by its id, not a list. */
        exactRead?: true;
        discovery?: Readonly<{ includeRevoked: boolean; persistentOnly: boolean }>;
        admission?: SocketRpcMachineAdmissionContextV1 }>,
) {
    const { authAuthority, authTokenKind, externalActionExecutionAuthorized } = input.request;
    // The UI repairs through present-user Manage access. Paired terminals use
    // exact snapshots to schedule repair for their own Account's Machines.
    const schedulesAccountRepair = authAuthority === 'present_user' && authTokenKind === 'account';
    const schedulesTerminalRepair = isMachineCliSignIn(input.request) && input.discovery === undefined;
    const schedulesRecipientRepair = input.projection !== 'hostFacts' && input.projection !== 'hostFactsWithInstallation'
        && externalActionExecutionAuthorized !== true && (schedulesAccountRepair || schedulesTerminalRepair);
    const preparedBirth = input.projection === 'preparedBirth';
    // Whoever may read one computer by its id may send it work, which is sealed to its X-Wing key.
    const namesRecipient = preparedBirth || input.exactRead === true;
    const includePresenceHistory = preparedBirth || input.request.headers.accept === MACHINE_PRESENCE_EVENTS_PROJECTION_V1;
    if (input.projection === 'hostFacts' || input.projection === 'hostFactsWithInstallation') {
        const openings = await readAccessibleMachineOpeningsInTx(tx, {
            actorAccountId: input.actorAccountId,
            machineIds: input.machineIds,
            discovery: input.discovery,
            contentProjection: 'hostFacts',
            ...(input.admission ? { admission: input.admission } : {}),
        });
        return input.machineIds.flatMap(machineId => {
            const opening = openings.get(machineId);
            if (!opening) return [];
            return [{ ...opening, projection: {
                ...serializeMachineHostFacts(opening.machine, opening.access),
                ...(input.projection === 'hostFactsWithInstallation' ? { installationId: opening.machine.installationId } : {}),
            } }];
        });
    }
    const wantAccessClass = input.request.headers[MACHINE_ACCESS_CLASS_HTTP_HEADER_V1] === '1';
    const openings = await readAccessibleMachineOpeningsInTx(tx, { actorAccountId: input.actorAccountId, machineIds: input.machineIds,
        discovery: input.discovery,
        contentProjection: input.projection === 'actionBootstrap' ? 'actionBootstrap' : 'full',
        includePresenceTransitions: includePresenceHistory,
        ...(wantAccessClass && !input.admission ? { includeAccessClass: true } : {}),
        ...(input.compactRevoked ? { compactRevoked: true } : {}),
        ...(input.daemonStateScope ? { daemonStateScope: input.daemonStateScope } : {}),
        ...(namesRecipient || input.includeOwnInstallationProof ? { includeInstallationRecipient: true as const } : {}),
        ...(input.includeOwnInstallationProof ? { includeInstallationKeySelfBinding: true as const } : {}),
        ...(input.admission ? { admission: input.admission } : {}),
        ...(schedulesRecipientRepair ? { includeRecipientWork: schedulesTerminalRepair ? 'owned' : true } : {}) });
    const includeRentalWakeOwner = input.request.query != null && typeof input.request.query === 'object'
        && MACHINE_RENTAL_WAKE_OWNER_QUERY_V1 in input.request.query && input.request.query[MACHINE_RENTAL_WAKE_OWNER_QUERY_V1] === '1';
    const wantsPairingStatus = input.projection === undefined && schedulesAccountRepair && !externalActionExecutionAuthorized
        && input.request.query != null && typeof input.request.query === 'object'
        && MACHINE_PAIRING_STATUS_QUERY_V1 in input.request.query
        && input.request.query[MACHINE_PAIRING_STATUS_QUERY_V1] === '1';
    const pairingCandidates = wantsPairingStatus ? [...openings.values()].filter(({ owned, machine }) =>
        owned && isPersistentMachine(machine)
        && !machine.managedResource && !machine.deploymentAppDeploymentId && machine.accessClass !== 'restricted'
        && classifyMachineAvailabilityState(machine) === 'available') : [];
    const pairingRequiredIds = await listMachinePairingRequiredIdsInTx(tx, input.actorAccountId,
        pairingCandidates.map(({ machine }) => ({ id: machine.id, signInId: machine.signInId,
            legacySignInsRevoked: machine.account.legacySignInsRevoked,
            encryptionMode: machine.account.encryptionMode })));
    const accessClasses = wantAccessClass
        ? input.admission
            ? await resolveEffectiveMachineAccessClassesInTx(tx, [...openings.keys()], input.actorAccountId)
            : new Map([...openings].flatMap(([id, opening]) => opening.accessClass ? [[id, opening.accessClass] as const] : []))
        : undefined;
    // One requester read serves every foreign Machine whose class alone does not decide the start.
    const postQuantumRequester = accessClasses !== undefined && [...openings].some(([id, opening]) => !opening.owned
        && accessClasses.get(id) !== 'restricted' && opening.machine.accessClass !== 'restricted')
        && isPostQuantumAccount(await tx.account.findUniqueOrThrow({ where: { id: input.actorAccountId }, select: postQuantumAccountSelect }));
    const madeForOneRun = accessClasses ? await readMachineIdsMadeForOneRunInTx(tx, [...openings].flatMap(([id, opening]) =>
        opening.owned && opening.machine.accessClass === 'restricted' ? [id] : [])) : undefined;
    const openingRows = [...openings.values()].map(opening => opening.machine);
    const includeOrdinaryBodies = input.projection === undefined || preparedBirth;
    const children = includeOrdinaryBodies ? await projectMachineDevcontainerChildrenInTx(tx, openingRows) : null;
    const apps = includeOrdinaryBodies ? await readDeploymentAppEnrollmentsForMachinesInTx(tx, {
        machines: openingRows.map(machine => ({
            id: machine.id,
            deploymentAppDeploymentId: machine.deploymentAppDeploymentId ?? null,
            revokedAt: machine.revokedAt,
            replacedByMachineId: machine.replacedByMachineId,
        })),
        reader: { accountId: input.request.userId, authentication: readTeamOperationAuthenticationFromRequest(input.request) },
    }) : null;
    const recipientProtocolVersion = readAccountStoredContentCompatibilityForHttpRequest(input.request).declaration?.protocolVersion;
    return input.machineIds.flatMap(machineId => {
        const opening = openings.get(machineId);
        if (!opening) return [];
        const { machine } = opening;
        const accessClass = accessClasses?.get(machineId) ?? (accessClasses && machine.accessClass === 'restricted' ? 'restricted' : undefined);
        const sessionStart = accessClasses && readSessionStartOnMachine({ requesterAccountId: input.actorAccountId,
            custodianAccountId: machine.accountId, effectiveAccessClass: accessClasses.get(machineId) ?? null,
            installationAccessClass: machine.accessClass, postQuantumRequester, madeForOneRun: madeForOneRun?.has(machineId) === true });
        const ownInstallation = input.includeOwnInstallationProof && opening.owned;
        const currentOwnInstallation = ownInstallation && machine.accessClass !== 'restricted'
            && classifyMachineAvailabilityState(machine) === 'available';
        const installationRecipient = (namesRecipient || currentOwnInstallation) && opening.access.accessState === 'ready'
            && machine.installationId && machine.installationMlDsa65PublicKey ? projectMachineInstallationRecipient({
                installationXWingPublicKey: machine.installationXWingPublicKey,
                installationBinding: preparedBirth ? machine.installationBinding : undefined,
            }) : undefined;
        const serialized = serializeAccessibleMachineRow(machine, {
            ...opening,
            ...(sessionStart === 'scoped' || sessionStart === 'run_only' ? { access: { ...opening.access, sessionStart } } : {}),
            devcontainerChild: children?.get(machine.id) ?? null,
            deploymentApp: apps?.get(machine.id) ?? null,
            omitBodies: input.projection === 'actionBootstrap',
            recipientAccountStoredContentProtocolVersion: recipientProtocolVersion,
        });
        const row = {
            ...serialized,
            ...(includeRentalWakeOwner ? { rentalWakeOwnerAccountId: serializeManagedRentalWakeOwner(machine, serialized.managedInputRuntime) } : {}),
            ...(accessClass ? { accessClass } : {}),
            ...(pairingRequiredIds.has(machineId) ? { pairingRequired: true as const } : {}),
            ...installationRecipient,
            ...(ownInstallation && (input.projection === undefined || installationRecipient)
                && opening.access.resourceMode === 'e2ee'
                ? projectOwnMachineInstallationKeySelfBinding(machine.installationKeySelfBindingV1) : {}),
            ...(includePresenceHistory ? { presenceTransitions: parseStoredMachinePresenceTransitions(machine.presenceTransitions) } : {}),
        };
        let projection;
        if (input.compactRevoked && machine.revokedAt !== null && !opening.recipientWorkPending) {
            // Keep the replacement identity and retained Event facts. The
            // full projection carries the content and wrapping for exact readers.
            const { metadata, daemonState, dataEncryptionKey, keyBasis, ...facts } = row;
            projection = facts;
        } else {
            projection = row;
        }
        return [{ ...opening, projection }];
    });
}

/** Exact Machine reads share one admission path, whether transported singly or in a batch. */
async function readRequestedMachineProjectionsInTx(
    tx: Tx,
    request: FastifyRequest,
    machineIds: readonly string[],
    projection?: MachineReadProjection,
    exactRead?: true,
) {
    let actorAccountId = request.userId;
    let admittedIds = machineIds;
    const guestProof = request.externalActionManagedGuestActivity;
    const deploymentProof = request.externalActionDeploymentChildMachineRead;
    if (deploymentProof) {
        if (guestProof || request.externalActionExecutionAuthorized !== true) return [];
        admittedIds = machineIds.filter(id => id === deploymentProof.machineId);
        if (!admittedIds.length) return [];
        actorAccountId = deploymentProof.actorAccountId;
    }
    if (guestProof) {
        const binding = request.externalActionExecutionAuthorizationBinding;
        if (!binding || request.externalActionExecutionAuthorized !== true) return [];
        admittedIds = machineIds.filter(id => id === guestProof.machineId);
        if (!admittedIds.length) return [];
        const current = await readCurrentManagedGuestActivityInTx(tx, binding, guestProof.machineId);
        if (!current || current.installationId !== guestProof.installationId) return [];
        // Only this verified controller's exact guest can borrow its custody.
        actorAccountId = binding.custodianAccountId;
    }
    const includeOwnInstallationProof = !guestProof && !deploymentProof && !request.authRestrictedMachine
        && (projection === 'actionBootstrap' || projection === 'preparedBirth' || (exactRead && projection === undefined));
    const projections = await readAccessibleMachineProjectionsInTx(tx, { actorAccountId, machineIds: admittedIds, request, projection,
        ...(exactRead ? { exactRead } : {}),
        ...(includeOwnInstallationProof ? { includeOwnInstallationProof: true as const } : {}),
        ...(deploymentProof ? { admission: deploymentProof.codecAdmission } : {}) });
    return projections;
}

function bytesEqual(a: Uint8Array | null, b: Uint8Array | null) {
    if (a === b) return true;
    if (!a || !b) return false;
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
}

function isMachineRevokedError(value: unknown): value is { error: 'machine_revoked' } {
    if (typeof value !== 'object' || value === null) return false;
    if (!('error' in value)) return false;
    return (value as { error?: unknown }).error === 'machine_revoked';
}

type SerializableMachineRequestRow = Omit<MachineSerializationRow, 'managedResource'> & Readonly<{
    accountId: string;
    managedResource?: StoredManagedMachine | null;
    deploymentAppDeploymentId?: string | null;
}>;

async function serializeMachineRowForRequestInTx(
    tx: Tx,
    row: SerializableMachineRequestRow,
    request: FastifyRequest,
    storageMode?: "plain" | "e2ee",
) {
    if (storageMode === "e2ee" && request.authLegacySignIn
        && await requiresLegacyMachineRegistrationRePairInTx(tx, row.accountId, row.id)) {
        throw new MachineRegistrationReplacementError(409, MACHINE_REGISTRATION_SIGN_IN_REQUIRED);
    }
    const machine = row.managedResource !== undefined
        ? {
            id: row.id,
            accountId: row.accountId,
            managedResource: row.managedResource,
            deploymentAppDeploymentId: row.deploymentAppDeploymentId ?? null,
            revokedAt: row.revokedAt ?? null,
            replacedByMachineId: row.replacedByMachineId ?? null,
        }
        : await tx.machine.findUniqueOrThrow({ where: { id: row.id }, select: {
            id: true, accountId: true, managedResource: true, deploymentAppDeploymentId: true, revokedAt: true, replacedByMachineId: true,
        } });
    const [projectedMachine] = await withManagedWakeAvailabilityInTx(tx, [machine]);
    const apps = await readDeploymentAppEnrollmentsForMachinesInTx(tx, { machines: [machine],
        reader: { accountId: request.userId, authentication: readTeamOperationAuthenticationFromRequest(request) },
    });
    return serializeMachineRow({ ...row, ...projectedMachine }, {
        devcontainerChild: (await projectMachineDevcontainerChildrenInTx(tx, [machine])).get(row.id) ?? null,
        deploymentApp: apps.get(row.id) ?? null,
        ...(storageMode ? { storageMode } : {}),
        recipientAccountStoredContentProtocolVersion:
            readAccountStoredContentCompatibilityForHttpRequest(request)
                .declaration?.protocolVersion,
    });
}

function describeUnknownError(error: unknown): { code?: string; message: string } {
    if (error instanceof Error) {
        const codeCandidate = (error as Error & { code?: unknown }).code;
        const code = typeof codeCandidate === 'string' ? codeCandidate : undefined;
        return {
            ...(code ? { code } : {}),
            message: error.message,
        };
    }
    if (typeof error === 'string') {
        return { message: error };
    }
    return { message: String(error) };
}

export function machinesRoutes(app: Fastify, options?: Parameters<typeof registerManagedMachineRoutes>[1]) {
    registerMachineAdmissionRoutes(app);
    registerMachineInstallationDataKeyRoutes(app);
    registerAlwaysOnServerEnrollmentRoutes(app);
    registerMachineMaintenanceRoutes(app);
    registerManagedRepairActions(app);
    registerMachineSessionMessageReplyRoutes(app);
    registerMachineAccessRoutes(app);
    registerMachineDriveReachRoutes(app);
    registerMachineReplacementRoutes(app);
    registerCloudMachineDefaultAccessRoutes(app);
    registerMachineContentRootUpgradeRoutes(app);
    registerMachinePoolRoutes(app, { io: app.machineDaemonPresence });
    registerMachinePresetRoutes(app);
    registerManagedMachineRoutes(app, options);

    app.get('/v1/machines/:id/content-key/transition', {
        preHandler: app.authenticate,
        schema: {
            params: z.strictObject({ id: z.string().check(z.minLength(1)) }),
            response: { 200: MachineContentKeyTransitionSnapshotV1Schema,
                404: z.strictObject({ error: z.literal("machine_unavailable") }) },
        },
    }, async (request, reply) => {
        const snapshot = await inReadSnapshot(tx => readMachineContentKeySnapshotInTx({
            tx, accountId: request.userId, machineId: request.params.id,
        }));
        return snapshot ? reply.send(snapshot) : reply.code(404).send({ error: "machine_unavailable" });
    });

    app.post('/v1/machines/:id/content-key/transition', {
        preHandler: [app.authenticate, refuseOtherComputerSignIn],
        schema: {
            params: z.strictObject({ id: z.string().check(z.minLength(1)) }),
            body: z.unknown(),
            response: { 200: MachineContentKeyTransitionResultV1Schema, 400: z.object({ error: z.literal("invalid-params") }),
                403: PresentUserRequiredResponseSchema },
        },
    }, async (request, reply) => {
        const parsed = MachineContentKeyTransitionInputV1Schema.safeParse(request.body);
        if (!parsed.success || parsed.data.machineId !== request.params.id) {
            return reply.code(400).send({ error: "invalid-params" });
        }
        return reply.send(await inTx((tx) => transitionMachineContentKeyInTx({
            tx, accountId: request.userId, input: parsed.data,
        })));
    });

    app.post('/v1/machines', {
        // A sign-in made for another person's computer never makes that computer one of this Account's.
        preHandler: [app.authenticate, refuseOtherComputerSignIn],
        config: { allowRestrictedMachineRegistration: true },
        schema: {
            body: z.union([z.object({
                id: z.string(),
                metadata: z.string(), // Encrypted metadata
                daemonState: z.optional(z.string()), // Encrypted daemon state
                dataEncryptionKey: z.nullish(z.string()),
                installationDataEncryptionKey: z.optional(z.string()),
                /**
                 * When an E2EE `dataEncryptionKey` is provided, the client must also provide its account content public key.
                 * This allows the server to reject token/key mismatches that would otherwise create "poisoned" machine rows.
                 */
                contentPublicKey: z.optional(z.string()),
                // Optional signature binding `contentPublicKey` to the account's signing key (recommended).
                // When the account has not yet stored its `contentPublicKey`, providing this signature allows the
                // server to persist the key safely without requiring a full /v1/auth key-proof flow.
                contentPublicKeySig: z.optional(z.string()),
                installationId: z.optional(z.string()),
                /** The Ed25519 key that names a computer from 0.2. It registers the ML-DSA-65 key once and proves nothing else. */
                installationPublicKey: z.optional(z.string()),
                installationMlDsa65PublicKey: z.optional(MachineInstallationMlDsa65PublicKeySchema),
                installationXWingPublicKey: z.optional(MachineInstallationXWingPublicKeySchema),
                installationProof: z.optional(z.unknown()),
                /** Account-signed binding of these installation keys from pairing (machineInstallationBindingV1). */
                installationBinding: z.optional(z.unknown()),
                installationKeySelfBindingV1: z.optional(MachineInstallationKeySelfBindingV1Schema),
                replacesMachineId: z.optional(z.string()),
                replacementReason: z.optional(z.string()),
                rePairSignIn: z.optional(z.literal(true)),
                contentPublicKeyFingerprint: z.optional(z.string()),
                managedEnrollment: z.optional(MachineEnrollmentCorrelationV1Schema),
            }), z.strictObject({
                id: z.string(),
                installationId: z.string(),
                installationBinding: MachineInstallationBindingV2Schema,
                installationProof: z.unknown(),
                managedEnrollment: ManagedEnrollmentCorrelationV1Schema,
            })])
        }
    }, async (request, reply) => {
        const requestHomeEnv = await readRequestHomeEnv(request);
        const userId = request.userId;
        const terminalCredential = request.authTerminalCredential;
        const pendingManagedEnrollment = terminalCredential?.pendingManagedEnrollment;
        const pendingManagedSignInId = pendingManagedEnrollment ? terminalCredential?.signInId : undefined;
        const rejectPendingManagedRegistration = async (statusCode: 403 | 409) => {
            if (pendingManagedEnrollment && pendingManagedSignInId) {
                await inTx(async tx => {
                    await acquireMachineRegistrationAccountsInTx(tx, { accountId: userId, machineId: pendingManagedEnrollment.machineId });
                    await revokeUnboundManagedPairingSignInInTx(tx, { accountId: userId, signInId: pendingManagedSignInId });
                });
            }
            return reply.code(statusCode).send({ error: statusCode === 403 ? 'credential_scope_denied' : 'enrollment_retired' });
        };
        if (!('metadata' in request.body)) {
            if (pendingManagedEnrollment) return rejectPendingManagedRegistration(403);
            const { id, installationId, installationBinding, installationProof, managedEnrollment } = request.body;
            const scope = request.authRestrictedMachine;
            if (!scope || scope.machineId !== id || scope.installationId !== installationId) {
                return reply.code(403).send({ error: 'credential_scope_denied' });
            }
            const possession = validateMachineInstallationProof({
                accountId: userId, machineId: id, machine: null, installationId,
                installationMlDsa65PublicKey: installationBinding.installationMlDsa65Pk,
                installationXWingPublicKey: installationBinding.installationXWingPk, installationProof,
                replacesMachineId: null, replacementReason: null, contentPublicKeyFingerprint: null,
            });
            if (!possession.ok || !possession.identity) return reply.code(403).send({ error: 'credential_scope_denied' });
            const result = await inTx(async tx => {
                // The same Account lock as every registration, so a revoke or replacement comes before or after this.
                await acquireMachineRegistrationAccountsInTx(tx, { accountId: userId, machineId: id });
                return confirmHostedRestrictedEnrollmentInTx(tx, {
                    accountId: userId, scope, signInId: request.authSignInId, tokenEpoch: request.authTokenEpoch,
                    enrollment: managedEnrollment, binding: installationBinding,
                });
            });
            return result === 'confirmed' ? reply.send({ machine: { id } })
                : reply.code(result === 'credential_scope_denied' ? 403 : 409).send({ error: result });
        }
        const {
            id,
            metadata,
            daemonState,
            dataEncryptionKey,
            installationDataEncryptionKey,
            contentPublicKey: contentPublicKeyB64,
            contentPublicKeySig: contentPublicKeySigB64,
            installationId,
            installationPublicKey,
            installationMlDsa65PublicKey,
            installationXWingPublicKey,
            installationProof,
            installationBinding,
            installationKeySelfBindingV1,
            replacesMachineId,
            replacementReason,
            rePairSignIn,
            contentPublicKeyFingerprint,
            managedEnrollment,
        } = request.body;
        if (pendingManagedEnrollment) {
            if (!managedEnrollment) return rejectPendingManagedRegistration(409);
            if (!('managedId' in managedEnrollment)
                || managedEnrollment.homeId !== pendingManagedEnrollment.homeId
                || managedEnrollment.managedId !== pendingManagedEnrollment.managedId
                || managedEnrollment.requestId !== pendingManagedEnrollment.requestId
                || id !== pendingManagedEnrollment.machineId
                || installationId !== pendingManagedEnrollment.installationId) {
                return rejectPendingManagedRegistration(403);
            }
        }
        const restricted = request.authRestrictedMachine;
        if (restricted?.managedEnrollment && (!managedEnrollment || !('managedId' in managedEnrollment)
            || restricted.homeId !== managedEnrollment.homeId
            || restricted.managedEnrollment.managedId !== managedEnrollment.managedId
            || restricted.managedEnrollment.requestId !== managedEnrollment.requestId)) {
            return reply.code(403).send({ error: 'credential_scope_denied' });
        }
        if ((!restricted && installationDataEncryptionKey !== undefined)
            || (restricted && (replacesMachineId !== undefined || rePairSignIn || installationKeySelfBindingV1 !== undefined))) {
            return reply.code(403).send({ error: 'credential_scope_denied' });
        }
        const [accountStorageState, machine] = await Promise.all([
            db.account.findUnique({
                where: { id: userId },
                select: {
                    publicKey: true,
                    encryptionMode: true,
                    contentPublicKey: true,
                    contentPublicKeySig: true,
                    pqSigningPublicKey: true,
                    pqRecoveryRotationProofV1: true,
                    legacySignInsRevoked: true,
                    xWingContentPublicKey: true,
                },
            }),
            db.machine.findFirst({
                where: {
                    accountId: userId,
                    id,
                },
                include: { managedResource: true },
            }).then(decodeMachineStoredContent),
        ]);
        if (!accountStorageState) {
            return reply.code(500).send({ error: "internal" });
        }
        const accountCurrentness =
            deriveAccountEncryptionCurrentnessFromRow(
            accountStorageState,
        );
        if (accountCurrentness.status === "inconsistent") {
            return reply.code(400).send({
                error: "invalid-params",
                reason: "machine_storage_mode_mismatch",
            });
        }
        const accountMode =
            accountCurrentness.currentness.encryptionMode;
        const proposedDataEncryptionKey = machine && dataEncryptionKey === undefined
            ? machine.dataEncryptionKey
            : dataEncryptionKey;
        const machineContentMatchesMode = machine
            ? (
                machineStoredContentMatchesAccountMode({
                    mode: accountMode, storedRead: true,
                    metadata: machine.metadata,
                    ...(machine.daemonState === null ? {} : { daemonState: machine.daemonState }),
                    dataEncryptionKey: machine.dataEncryptionKey,
                })
                && machineUpdateMatchesStoredMode({
                    dataEncryptionKey: machine.dataEncryptionKey,
                    metadata,
                    ...(typeof daemonState === "string" ? { daemonState } : {}),
                })
                && machineUpdateMatchesStoredMode({
                    dataEncryptionKey: proposedDataEncryptionKey,
                    metadata,
                    ...(typeof daemonState === "string" ? { daemonState } : {}),
                })
            )
            : machineStoredContentMatchesAccountMode({
                mode: accountMode,
                metadata,
                ...(typeof daemonState === "string" ? { daemonState } : {}),
                dataEncryptionKey,
            });
        if (!machineContentMatchesMode) {
            return reply.code(400).send({
                error: "invalid-params",
                reason: "machine_storage_mode_mismatch",
            });
        }
        const machineStorageMode = accountMode;
        const storedContentCompatibility =
            readAccountStoredContentCompatibilityForHttpRequest(request);
        if (
            machineStorageMode === "plain"
            && !storedContentCompatibility.supportsCurrentProtocol
        ) {
            await enforceCurrentAccountStoredContentCompatibilityForHttpRequest(
                request,
                reply,
            );
            return;
        }
        let resolvedContentPublicKeyFingerprint =
            typeof contentPublicKeyFingerprint === "string" && contentPublicKeyFingerprint.trim()
                ? contentPublicKeyFingerprint.trim()
                : null;
        if (resolvedContentPublicKeyFingerprint) {
            const normalizedFingerprint = normalizeContentPublicKeyFingerprint(resolvedContentPublicKeyFingerprint);
            if (!normalizedFingerprint) {
                return reply.code(400).send({ error: "invalid-params", reason: "content_public_key_fingerprint_invalid" });
            }
            resolvedContentPublicKeyFingerprint = normalizedFingerprint;
        }

        // Guardrail: for E2EE accounts, reject machine writes that include a DEK envelope but whose
        // claimed content public key does not match the account. Without this, a token/key mismatch
        // can create machine rows that permanently fail DEK decryption for the actual account key.
        const proposedEnvelope = machineStorageMode === "e2ee" && typeof dataEncryptionKey === "string"
            ? decodeEncryptedDataKeyEnvelopeV1Base64(dataEncryptionKey) : null;
        const proposedTag = proposedEnvelope && readEncryptedDataKeyEnvelopeV1Tag(proposedEnvelope);
        const proposedHybridEnvelope = proposedTag === ENCRYPTED_DATA_KEY_SELF_TAG || proposedTag === ENCRYPTED_DATA_KEY_OTHER_TAG;
        // Hybrid creation admits the Account recipient under the registration fence.
        if (machineStorageMode === "e2ee" && typeof dataEncryptionKey === "string" && !proposedHybridEnvelope && !restricted) {
            const requireContentPublicKeyForDek = parseBooleanEnv(
                requestHomeEnv.HAPPIER_MACHINES_REQUIRE_CONTENT_PUBLIC_KEY_FOR_DEK,
                false,
            );

            const contentPublicKeyTrimmed = typeof contentPublicKeyB64 === "string" ? contentPublicKeyB64.trim() : "";
            const contentPublicKeySigTrimmed = typeof contentPublicKeySigB64 === "string" ? contentPublicKeySigB64.trim() : "";

            if (!contentPublicKeyTrimmed) {
                if (requireContentPublicKeyForDek) {
                    log(
                        { module: "machines", machineId: id, userId, reason: "content_public_key_required" },
                        "Machine registration rejected (missing contentPublicKey)",
                    );
                    return reply.code(400).send({ error: "invalid-params", reason: "content_public_key_required" });
                }

                // Backward compatibility: older clients may not send `contentPublicKey`. Accept the write,
                // but skip the token/key mismatch guardrail (we cannot validate without a claimed key).
                log(
                    { module: "machines", machineId: id, userId, reason: "content_public_key_missing" },
                    "Machine registration accepted without contentPublicKey (compat mode)",
                );
            } else {
                let decoded: Uint8Array;
                try {
                    decoded = privacyKit.decodeBase64(contentPublicKeyTrimmed);
                } catch {
                    log(
                        { module: "machines", machineId: id, userId, reason: "content_public_key_invalid" },
                        "Machine registration rejected (invalid contentPublicKey)",
                    );
                    return reply.code(400).send({ error: "invalid-params", reason: "content_public_key_invalid" });
                }

                if (decoded.length !== tweetnacl.box.publicKeyLength) {
                    log(
                        { module: "machines", machineId: id, userId, reason: "content_public_key_invalid" },
                        "Machine registration rejected (invalid contentPublicKey length)",
                    );
                    return reply.code(400).send({ error: "invalid-params", reason: "content_public_key_invalid" });
                }

                const derivedContentPublicKeyFingerprint = computeContentPublicKeyFingerprint(decoded);
                if (
                    resolvedContentPublicKeyFingerprint
                    && resolvedContentPublicKeyFingerprint !== derivedContentPublicKeyFingerprint
                ) {
                    log(
                        { module: "machines", machineId: id, userId, reason: "content_public_key_fingerprint_mismatch" },
                        "Machine registration rejected (contentPublicKeyFingerprint mismatch)",
                    );
                    return reply.code(400).send({ error: "invalid-params", reason: "content_public_key_fingerprint_mismatch" });
                }
                resolvedContentPublicKeyFingerprint = derivedContentPublicKeyFingerprint;

                let accountContentPublicKey: Uint8Array | null = null;
                if (contentPublicKeySigTrimmed) {
                    let decodedSignature: Uint8Array;
                    try {
                        decodedSignature = privacyKit.decodeBase64(
                            contentPublicKeySigTrimmed,
                        );
                    } catch {
                        log(
                            { module: "machines", machineId: id, userId, reason: "content_public_key_invalid" },
                            "Machine registration rejected (invalid contentPublicKeySig)",
                        );
                        return reply.code(400).send({ error: "invalid-params", reason: "content_public_key_invalid" });
                    }
                    const admission = await inTx(tx => admitAccountContentKey(tx, {
                        accountId: userId,
                        contentPublicKey: decoded,
                        contentPublicKeySignature: decodedSignature,
                    }));
                    if (admission.status === "key_mismatch") {
                        log(
                            { module: "machines", machineId: id, userId, reason: "content_public_key_mismatch" },
                            "Machine registration rejected (contentPublicKey mismatch)",
                        );
                        return reply.code(400).send({ error: "invalid-params", reason: "content_public_key_mismatch" });
                    }
                    if (admission.status === "invalid_binding") {
                        log(
                            { module: "machines", machineId: id, userId, reason: "content_public_key_invalid" },
                            "Machine registration rejected (invalid contentPublicKeySig binding)",
                        );
                        return reply.code(400).send({ error: "invalid-params", reason: "content_public_key_invalid" });
                    }
                    if (admission.status === "account_not_found") {
                        log(
                            { module: "machines", machineId: id, userId, reason: "account_missing" },
                            "Machine registration rejected (account missing)",
                        );
                        return reply.code(500).send({ error: "internal" });
                    }
                    if (!("binding" in admission)) {
                        return reply.code(500).send({
                            error: "internal",
                        });
                    }
                    accountContentPublicKey =
                        admission.binding.contentPublicKey;
                } else {
                    accountContentPublicKey =
                        accountStorageState.contentPublicKey ?? null;
                }

                if (!accountContentPublicKey) {
                    if (requireContentPublicKeyForDek) {
                        log(
                            { module: "machines", machineId: id, userId, reason: "account_missing_content_public_key" },
                            "Machine registration rejected (account missing contentPublicKey)",
                        );
                        return reply.code(400).send({ error: "invalid-params", reason: "account_missing_content_public_key" });
                    }

                    log(
                        { module: "machines", machineId: id, userId, reason: "account_missing_content_public_key" },
                        "Machine registration accepted without account contentPublicKey (compat mode)",
                    );
                    // Backward compatibility: some older accounts may not have stored their content public key yet.
                    // Without it, we cannot validate token/key mismatches for DEK-bearing machine registrations.
                }

                if (accountContentPublicKey && !bytesEqual(accountContentPublicKey, decoded)) {
                    log(
                        { module: "machines", machineId: id, userId, reason: "content_public_key_mismatch" },
                        "Machine registration rejected (contentPublicKey mismatch)",
                    );
                    return reply.code(400).send({ error: "invalid-params", reason: "content_public_key_mismatch" });
                }
            }
        }

        const automaticReplacementReason = typeof replacementReason === "string" && replacementReason.trim()
            ? replacementReason.trim()
            : "machine_rotation";

        const rePairSignInId = rePairSignIn ? request.authSignInId : undefined;
        if (rePairSignIn && (!machine || !rePairSignInId || replacesMachineId || managedEnrollment)) {
            return reply.code(409).send({ error: "invalid-params", reason: MACHINE_SIGN_IN_RE_PAIR_UNAVAILABLE });
        }
        const installationRegistration = validateMachineInstallationProof({
            accountId: userId,
            machineId: id,
            machine,
            installationId,
            installationPublicKey: installationPublicKey ?? null,
            installationMlDsa65PublicKey,
            installationXWingPublicKey,
            installationProof,
            ...(installationKeySelfBindingV1 && accountMode === 'e2ee'
                ? { installationKeySelfBindingV1: Uint8Array.from(Buffer.from(installationKeySelfBindingV1, 'base64')) } : {}),
            replacesMachineId,
            replacementReason: automaticReplacementReason,
            rePairSignInId,
            contentPublicKeyFingerprint: resolvedContentPublicKeyFingerprint,
        });
        if (!installationRegistration.ok) {
            return reply.code(400).send({ error: "invalid-params", reason: installationRegistration.reason });
        }
        if ((managedEnrollment || rePairSignIn) && !installationRegistration.identity) {
            return reply.code(400).send({ error: "invalid-params", reason: "installation_identity_required" });
        }
        const bindingHomeId = installationBinding === undefined ? undefined : await getOrCreateServerIdentityId(process.env);
        let delegated: RestrictedArmingDelegationContextV1 | undefined;
        const delegatedBinding = MachineInstallationBindingV2Schema.safeParse(installationBinding);
        if (delegatedBinding.success && restricted?.managedEnrollment && managedEnrollment
            && 'managedId' in managedEnrollment && managedEnrollment.controller && bindingHomeId) {
            const installationBinding = delegatedBinding.data;
            const { delegation } = installationBinding;
            const current = await inReadSnapshot(tx => readCurrentArmedWorkflowGrantForRunInTx(tx, {
                homeId: bindingHomeId, accountId: userId, automationId: delegation.automationId,
                templateVersion: delegation.templateVersion, presetId: delegation.presetId,
                runId: managedEnrollment.requestId, automationRunId: managedEnrollment.requestId,
                controllerMachineId: managedEnrollment.controller!.machineId,
                controllerInstallationId: managedEnrollment.controller!.installationId,
            }));
            if (current.status === 'available' && current.teamController) {
                const controller = current.teamController.installation;
                delegated = { currentArm: current.grant, presetId: current.teamController.presetId,
                    delegate: { kind: 'teamController', accountId: controller.accountId,
                        machineId: controller.machineId, installationId: controller.installationId },
                    scope: { homeId: bindingHomeId, accountId: userId, machineId: id,
                        installationId: installationBinding.installationId,
                        installationMlDsa65Pk: installationBinding.installationMlDsa65Pk,
                        installationXWingPk: installationBinding.installationXWingPk,
                        automationId: current.grant.automationId, templateVersion: current.grant.templateVersion,
                        armingGrantId: current.grant.armingGrantId, managedId: managedEnrollment.managedId,
                        runId: managedEnrollment.requestId, automationRunId: managedEnrollment.requestId } };
            }
        }
        const verifiedInstallationBinding = bindingHomeId === undefined ? undefined : await verifyMachineInstallationBindingForRegistration({
            binding: installationBinding,
            identity: installationRegistration.identity,
            homeId: bindingHomeId,
            accountId: userId,
            machineId: id,
            accountSigningPublicKey: accountStorageState.pqSigningPublicKey,
            delegated,
        });
        const mayDiscardStaleBinding = (current: NonNullable<typeof machine>): boolean => {
            const identity = installationRegistration.identity;
            return !!bindingHomeId && !!identity && !!accountStorageState.pqSigningPublicKey
                && isMachineCliSignIn(request, { registering: true }) && !!request.authSignInId && !request.authLegacySignIn
                && !terminalCredential?.pendingDeploymentAppEnrollment && !managedEnrollment && !identity.replacesMachineId
                && isPersistentMachine(current) && !current.managedResource && !current.deploymentAppDeploymentId
                && !current.revokedAt && !current.replacedByMachineId
                && canDiscardStaleMachineRegistrationBinding({ binding: installationBinding, current, identity, homeId: bindingHomeId });
        };
        const staleInstallationBinding = verifiedInstallationBinding === null;
        if (staleInstallationBinding && (!machine || !mayDiscardStaleBinding(machine))) {
            return reply.code(400).send({ error: "invalid-params", reason: "machine_installation_binding_invalid" });
        }
        const verifiedInstallationIdentity = installationRegistration.identity && verifiedInstallationBinding !== undefined
            ? { ...installationRegistration.identity, installationBinding: verifiedInstallationBinding }
            : installationRegistration.identity;
        if (!restricted && accountMode === 'e2ee') {
            // This Machine already holds the installation, and its own managed row is checked here. Another row of the same
            // installation needs no question: turning encryption on deletes the Home's own computers first.
            const holdsInstallation = !!machine && !!verifiedInstallationIdentity
                && matchesMachineInstallationIdentity(machine, verifiedInstallationIdentity);
            const requiresRestricted = machine?.managedResource && requiresRestrictedHomeComputerEnrollment(machine.managedResource, accountMode)
                || (managedEnrollment || verifiedInstallationIdentity && !holdsInstallation) && await inReadSnapshot(async tx => {
                    if (managedEnrollment && 'managedId' in managedEnrollment) {
                        const managed = await tx.managedMachine.findUnique({ where: { id: managedEnrollment.managedId } });
                        if (managed?.homeId === managedEnrollment.homeId && readManagedEnrollmentAccountId(managed) === userId
                            && requiresRestrictedHomeComputerEnrollment(managed, accountMode)) return true;
                    }
                    return verifiedInstallationIdentity && await installationRequiresRestrictedHomeComputerEnrollmentInTx(tx, {
                        accountId: userId, accountMode, installationId: verifiedInstallationIdentity.installationId,
                        installationMlDsa65PublicKey: verifiedInstallationIdentity.installationMlDsa65PublicKey,
                    });
                });
            if (requiresRestricted) return reply.code(403).send({ error: 'credential_scope_denied' });
        }
        if (pendingManagedEnrollment
            && verifiedInstallationIdentity?.installationId !== pendingManagedEnrollment.installationId) {
            return rejectPendingManagedRegistration(403);
        }
        // An encrypted Account signs for its Restricted computer; a plain one has no key to sign with.
        if (restricted && (verifiedInstallationIdentity?.installationId !== restricted.installationId
            || (accountMode === 'plain' ? installationBinding !== undefined || installationDataEncryptionKey !== undefined
                : verifiedInstallationIdentity.installationBinding?.homeId !== restricted.homeId))) {
            return reply.code(403).send({ error: 'credential_scope_denied' });
        }
        const readRestrictedRegistrationReplayInTx = async (tx: Tx) => {
            const current = await auth.isSignedCredentialCurrent(tx, {
                accountId: userId, tokenEpoch: request.authTokenEpoch, signInId: request.authSignInId,
            });
            const installed = await tx.machine.findUnique({
                where: { accountId_id: { accountId: userId, id } }, include: { managedResource: true },
            }).then(decodeMachineStoredContent);
            if (!installed || !restricted || installed.accessClass !== 'restricted' || installed.revokedAt
                || installed.replacedByMachineId || (accountMode === 'e2ee' && !installed.installationDataEncryptionKey) || !installed.signInId
                || current?.signIn?.id !== installed.signInId || current.signIn.machineId !== id
                || installed.installationId !== restricted.installationId) {
                throw new MachineRegistrationReplacementError(403, 'credential_scope_denied');
            }
            const update = resolveInstallationIdentityUpdate(installed, verifiedInstallationIdentity);
            if (!update.ok || Object.keys(update.data).length > 0) {
                throw new MachineRegistrationReplacementError(403, 'credential_scope_denied');
            }
            return serializeMachineRowForRequestInTx(tx, installed, request, accountMode);
        };
        const sendRestrictedRegistrationReplay = async () => {
            try {
                return reply.send({ machine: await inTx(readRestrictedRegistrationReplayInTx, { readOnly: true }) });
            } catch (error) {
                if (error instanceof MachineRegistrationReplacementError) {
                    return reply.code(error.statusCode).send({ error: error.reason });
                }
                throw error;
            }
        };
        const keyReplacementRePairFingerprint = rePairSignIn && machine ? readKeyReplacementRePairFingerprint({
            account: accountStorageState, machine, rePairInstallation: verifiedInstallationIdentity ?? undefined,
        }) : null;
        const registrationCredential = {
            managedEnrollment,
            ...(restricted ? { restrictedMachine: restricted, installationDataEncryptionKey } : {}),
            legacySignIn: request.authLegacySignIn,
            legacyPairingId: request.authLegacySignIn ? terminalCredential?.signInId : undefined,
            tokenEpoch: request.authTokenEpoch,
            currentSignInId: request.authSignInId,
            signInId: pendingManagedEnrollment ? pendingManagedSignInId
                : request.authLegacySignIn || (terminalCredential?.pendingDeploymentAppEnrollment && !managedEnrollment)
                    ? undefined : request.authSignInId ?? terminalCredential?.signInId,
            ...(rePairSignIn && verifiedInstallationIdentity ? { rePairInstallation: verifiedInstallationIdentity } : {}),
            ...(rePairSignIn && canRePairPastEndedSignIn(accountStorageState, keyReplacementRePairFingerprint)
                ? { rePairsPastEndedSignIn: true as const } : {}),
        };

        try {
            assertLegacyMachineRegistrationAllowed(machine, verifiedInstallationIdentity, registrationCredential);
            if (machine && !restricted && !machine.revokedAt) assertMachineRegistrationUsesBoundSignIn(machine, registrationCredential);
        } catch (error) {
            if (error instanceof MachineRegistrationReplacementError) {
                return reply.code(error.statusCode).send({ error: "invalid-params", reason: error.reason });
            }
            throw error;
        }

        if (machine) {
            if (restricted) return sendRestrictedRegistrationReplay();
            if (machine.revokedAt) {
                return reply.code(410).send({ error: 'machine_revoked' });
            }

            const installationIdentityUpdate = resolveInstallationIdentityUpdate(machine, verifiedInstallationIdentity,
                keyReplacementRePairFingerprint, !restricted);
            if (!installationIdentityUpdate.ok) {
                return reply.code(400).send({ error: "invalid-params", reason: installationIdentityUpdate.reason });
            }
            const wantsInstallationUpdate = Object.keys(installationIdentityUpdate.data).length > 0;
            const wantsAutomaticReplacement = Boolean(verifiedInstallationIdentity?.replacesMachineId);
            const wantsCredentialBinding = rePairSignIn || Boolean(registrationCredential.legacyPairingId)
                || Boolean(readMachineRegistrationCredentialToBind(machine, registrationCredential));

            if (
                !wantsInstallationUpdate
                && !wantsAutomaticReplacement
                && !wantsCredentialBinding
                && !staleInstallationBinding
                && !managedEnrollment
            ) {
                try {
                    const registered = await inTx(async tx => {
                        await requireMachineEnrollmentInTx(tx, { accountId: userId, machineId: id });
                        // Registration content is create-only: adopt the winning content basis.
                        return serializeMachineRowForRequestInTx(tx, machine, request, accountMode);
                    }, { readOnly: true });
                    log({ module: 'machines', machineId: id, userId }, 'Found existing machine');
                    return reply.send({ machine: registered });
                } catch (error) {
                    if (error instanceof ManagedMachineError) return reply.code(409).send({ error: "invalid-params", reason: error.code });
                    if (error instanceof MachineRegistrationReplacementError) {
                        return reply.code(error.statusCode).send({ error: "invalid-params", reason: error.reason });
                    }
                    throw error;
                }
            }

            log({ module: 'machines', machineId: id, userId }, 'Updating existing machine');

            type UpdatedMachineResponse =
                | Awaited<ReturnType<typeof serializeMachineRowForRequestInTx>>
                | null
                | { error: 'machine_revoked' }
                | { error: 'invalid_installation_identity'; reason: string }
                | { error: 'machine_storage_mode_mismatch' };
            let machineReplacement: MachineRegistrationReplacementResult | null = null;
            let updated: UpdatedMachineResponse;
            try {
                updated = await inTx(async (tx) => {
                    const declarationBodies = await acquireMachineRegistrationAccountsInTx(tx, {
                        accountId: userId, machineId: id, managedEnrollment, installationIdentity: verifiedInstallationIdentity,
                    });
                    await requireMachineEnrollmentInTx(tx, { accountId: userId, machineId: id, enrollment: managedEnrollment, declarationBodies });
                    const current = await tx.machine.findFirst({
                        where: {
                            accountId: userId,
                            id,
                        },
                        include: { managedResource: true },
                    }).then(decodeMachineStoredContent);
                    if (!current) return null;
                    if (current.revokedAt) return { error: 'machine_revoked' as const };
                    if (staleInstallationBinding) {
                        if (!mayDiscardStaleBinding(current)) {
                            return { error: 'invalid_installation_identity' as const, reason: 'machine_installation_binding_invalid' };
                        }
                        await requireCurrentMachineInstallationSignInInTx(tx, userId, registrationCredential);
                    }

                    const currentProposedDataEncryptionKey = dataEncryptionKey === undefined
                        ? current.dataEncryptionKey
                        : dataEncryptionKey;
                    if (
                        !machineUpdateMatchesStoredMode({
                            dataEncryptionKey: current.dataEncryptionKey,
                            metadata,
                            ...(typeof daemonState === "string" ? { daemonState } : {}),
                        })
                        || !machineUpdateMatchesStoredMode({
                            dataEncryptionKey: currentProposedDataEncryptionKey,
                            metadata,
                            ...(typeof daemonState === "string" ? { daemonState } : {}),
                        })
                    ) {
                        return { error: 'machine_storage_mode_mismatch' as const };
                    }

                    assertLegacyMachineRegistrationAllowed(current, verifiedInstallationIdentity, registrationCredential);
                    const currentInstallationIdentityUpdate = resolveInstallationIdentityUpdate(current, verifiedInstallationIdentity,
                        keyReplacementRePairFingerprint, !restricted);
                    if (!currentInstallationIdentityUpdate.ok) {
                        return { error: 'invalid_installation_identity' as const, reason: currentInstallationIdentityUpdate.reason };
                    }
                    const requiredSignInId = changesMachineInstallationKey(current, currentInstallationIdentityUpdate.data)
                        ? await requireCurrentMachineInstallationSignInInTx(tx, userId, registrationCredential)
                        : undefined;
                    const reboundSignIn = await bindMachineRegistrationCredentialInTx(tx, current, registrationCredential);
                    const currentWantsInstallationUpdate = Object.keys(currentInstallationIdentityUpdate.data).length > 0;

                    // Registration metadata/state/envelope are create-only. Existing metadata also contains
                    // user-owned fields such as displayName, and the server cannot merge its
                    // encrypted value. Daemons refresh their owned fields through the versioned
                    // machine-update-metadata socket after registration.
                    const updatedMachine = currentWantsInstallationUpdate
                        ? await updateMachineInstallationIdentityInTx(tx, current, currentInstallationIdentityUpdate.data)
                        : current;

                    if (currentWantsInstallationUpdate || (reboundSignIn && registrationCredential.rePairInstallation)) {
                        await markAccountChanged(tx, {
                            accountId: userId, kind: 'machine', entityId: updatedMachine.id,
                            ...(currentInstallationIdentityUpdate.data.installationKeySelfBindingV1
                                && updatedMachine.installationBinding === null && updatedMachine.accessClass === 'full'
                                ? { hint: { installationBindingStep: 'pending' } } : {}),
                        });
                    }

                    if (verifiedInstallationIdentity?.replacesMachineId) {
                        const replacement = await applyVerifiedMachineRegistrationReplacement({
                            tx,
                            accountId: userId,
                            replacementMachineId: updatedMachine.id,
                            replacesMachineId: verifiedInstallationIdentity.replacesMachineId,
                            reason: automaticReplacementReason,
                            signInId: readMachineRegistrationCredentialToBind(updatedMachine, registrationCredential),
                        });
                        machineReplacement = replacement?.result ?? null;
                    }

                    if (managedEnrollment) await linkMachineEnrollmentInTx(tx, managedEnrollment, userId, updatedMachine.id, declarationBodies, registrationCredential.signInId);
                    await assertMachineInstallationSignInBoundInTx(tx, updatedMachine.id, requiredSignInId);
                    const rowForSerialization: SerializableMachineRequestRow = managedEnrollment
                        ? { ...updatedMachine, managedResource: undefined }
                        : { ...updatedMachine, managedResource: current.managedResource };
                    return serializeMachineRowForRequestInTx(tx, rowForSerialization, request, accountMode);
                }, {
                    // Exclusive Account admission protects installation and managed lifecycle predicates.
                    isolationLevel: "ReadCommitted",
                });
            } catch (error) {
                if (error instanceof ManagedMachineError) return reply.code(409).send({ error: "invalid-params", reason: error.code });
                if (error instanceof MachineRegistrationReplacementError) {
                    return reply.code(error.statusCode).send({ error: "invalid-params", reason: error.reason });
                }
                if ((managedEnrollment || wantsCredentialBinding || staleInstallationBinding
                    // Without its first key stored the computer isn't registered: its socket would be refused.
                    || installationIdentityUpdate.data.installationMlDsa65PublicKey) && (isPrismaErrorCode(error, 'P2028') || isPrismaErrorCode(error, 'P1008'))) {
                    throw error;
                }

                // Control-plane guardrail: when SQLite is under heavy contention, starting an interactive transaction
                // can fail (P2028/P1008) which would brick daemon startup/session spawning. Degrade only for
                // best-effort installation refreshes. Content/key replacement is never a registration write.
                if (isPrismaErrorCode(error, 'P2028') || isPrismaErrorCode(error, 'P1008')) {
                    let registered;
                    try {
                        registered = await inTx(async tx => {
                            await requireMachineEnrollmentInTx(tx, { accountId: userId, machineId: id });
                            return serializeMachineRowForRequestInTx(tx, machine, request, accountMode);
                        }, { readOnly: true });
                    } catch (currentnessError) {
                        if (currentnessError instanceof ManagedMachineError) return reply.code(409).send({ error: "invalid-params", reason: currentnessError.code });
                        if (currentnessError instanceof MachineRegistrationReplacementError) {
                            return reply.code(currentnessError.statusCode).send({ error: "invalid-params", reason: currentnessError.reason });
                        }
                        throw currentnessError;
                    }
                    log(
                        {
                            module: 'machines',
                            level: 'warn',
                            machineId: id,
                            userId,
                            reason: 'tx_busy',
                            error: describeUnknownError(error),
                        },
                        'Machine update skipped due to transaction contention',
                    );
                    return reply.send({ machine: registered });
                }
                throw error;
            }

            if (!updated) {
                // Machine disappeared between the initial lookup and the transaction.
                return reply.code(404).send({ error: "machine_not_found" });
            }

            if (isMachineRevokedError(updated)) {
                return reply.code(410).send({ error: 'machine_revoked' });
            }

            if (typeof updated === 'object' && updated && 'error' in updated && updated.error === 'invalid_installation_identity') {
                return reply.code(400).send({ error: "invalid-params", reason: updated.reason });
            }

            if (typeof updated === 'object' && updated && 'error' in updated && updated.error === 'machine_storage_mode_mismatch') {
                return reply.code(400).send({
                    error: "invalid-params",
                    reason: "machine_storage_mode_mismatch",
                });
            }

            return reply.send({
                machine: updated,
                ...(staleInstallationBinding ? { installationBindingStatus: MACHINE_INSTALLATION_BINDING_STALE } : {}),
                ...(rePairSignIn ? { machineSignInRePair: true } : {}),
                ...(machineReplacement ? { machineReplacement } : {}),
            });
        } else {
            // Create new machine
            log({ module: 'machines', machineId: id, userId }, 'Creating new machine');

            let newMachine;
            let machineReplacement: MachineRegistrationReplacementResult | null = null;
            try {
                const created = await inTx(async (tx) => {
                    const declarationBodies = await acquireMachineRegistrationAccountsInTx(tx, {
                        accountId: userId, machineId: id, managedEnrollment, installationIdentity: verifiedInstallationIdentity,
                    });
                    await requireMachineEnrollmentInTx(tx, { accountId: userId, machineId: id, enrollment: managedEnrollment, declarationBodies });
                    const registered = await createMachineWithInstallationIdentityInTx(tx, {
                    accountId: userId,
                    machineId: id,
                    metadata,
                    daemonState,
                    dataEncryptionKey,
                    installationIdentity: verifiedInstallationIdentity,
                    contentPublicKeyFingerprint: resolvedContentPublicKeyFingerprint,
                    replacementReason: automaticReplacementReason,
                    declarationBodies,
                    registrationAccountsAcquired: true,
                    ...registrationCredential,
                    });
                    return { ...registered, machine: await serializeMachineRowForRequestInTx(tx, registered.machine, request, accountMode) };
                }, {
                    // Registration's Account fence protects replacement and enrollment without stale snapshots.
                    isolationLevel: "ReadCommitted",
                });
                newMachine = created.machine;
                machineReplacement = created.machineReplacement;
            } catch (e) {
                if (e instanceof AccountRecipientKeyUnavailableError) {
                    return reply.code(409).send({ error: e.code, reason: e.reason });
                }
                if (e instanceof MachineStorageModeMismatchError) {
                    return reply.code(400).send({ error: "invalid-params", reason: e.code });
                }
                if (e instanceof MachineRegistrationLimitError) {
                    return reply.code(e.statusCode).send({
                        error: e.code,
                        ...(e.limit !== undefined ? { limit: e.limit } : {}),
                        ...(e.current !== undefined ? { current: e.current } : {}),
                    });
                }
                if (e instanceof ManagedMachineError) return reply.code(409).send({ error: "invalid-params", reason: e.code });
                if (e instanceof MachineRegistrationReplacementError) {
                    return reply.code(e.statusCode).send({ error: "invalid-params", reason: e.reason });
                }
                // Concurrency safety: multiple clients may race to create the same machine (e.g. daemon + session spawns).
                // If we lost the race, fetch the winner row and return it instead of surfacing a 500.
                if (isPrismaErrorCode(e, 'P2002')) {
                    if (restricted) return sendRestrictedRegistrationReplay();
                    const existingSameAccount = await db.machine.findFirst({ where: { accountId: userId, id } }).then(decodeMachineStoredContent);
                    if (existingSameAccount) {
                        if (existingSameAccount.revokedAt) {
                            return reply.code(410).send({ error: 'machine_revoked' });
                        }
                        if (
                            isPlainMachineDataKeyMarker(existingSameAccount.dataEncryptionKey)
                            && !storedContentCompatibility.supportsCurrentProtocol
                        ) {
                            await enforceCurrentAccountStoredContentCompatibilityForHttpRequest(
                                request,
                                reply,
                            );
                            return;
                        }
                        let rejoinedMachine;
                        {
                            try {
                                rejoinedMachine = await inTx(async tx => {
                                    const declarationBodies = await acquireMachineRegistrationAccountsInTx(tx, {
                                        accountId: userId, machineId: id, managedEnrollment, installationIdentity: verifiedInstallationIdentity,
                                    });
                                    await requireMachineEnrollmentInTx(tx, { accountId: userId, machineId: id, enrollment: managedEnrollment, declarationBodies });
                                    const current = await tx.machine.findUnique({
                                        where: { accountId_id: { accountId: userId, id } },
                                        include: { managedResource: true },
                                    }).then(decodeMachineStoredContent);
                                    if (!current || current.revokedAt) throw new ManagedMachineError("enrollment_retired");
                                    let winningMachine: Omit<typeof current, 'managedResource'> = current;
                                    assertLegacyMachineRegistrationAllowed(current, verifiedInstallationIdentity, registrationCredential);
                                    const identityUpdate = resolveInstallationIdentityUpdate(current, verifiedInstallationIdentity,
                                        keyReplacementRePairFingerprint, !restricted);
                                    if (!identityUpdate.ok) throw new MachineRegistrationReplacementError(400, identityUpdate.reason);
                                    const requiredSignInId = changesMachineInstallationKey(current, identityUpdate.data)
                                        ? await requireCurrentMachineInstallationSignInInTx(tx, userId, registrationCredential)
                                        : undefined;
                                    if (Object.keys(identityUpdate.data).length > 0) {
                                        winningMachine = await updateMachineInstallationIdentityInTx(tx, current, identityUpdate.data);
                                        await markAccountChanged(tx, {
                                            accountId: userId, kind: 'machine', entityId: current.id,
                                            ...(identityUpdate.data.installationKeySelfBindingV1
                                                && winningMachine.installationBinding === null && winningMachine.accessClass === 'full'
                                                ? { hint: { installationBindingStep: 'pending' } } : {}),
                                        });
                                    }
                                    if (managedEnrollment) await linkMachineEnrollmentInTx(tx, managedEnrollment, userId, existingSameAccount.id, declarationBodies, registrationCredential.signInId);
                                    await bindMachineRegistrationCredentialInTx(tx, winningMachine, registrationCredential);
                                    if (verifiedInstallationIdentity?.replacesMachineId) {
                                        const replacement = await applyVerifiedMachineRegistrationReplacement({ tx, accountId: userId,
                                            replacementMachineId: existingSameAccount.id,
                                            replacesMachineId: verifiedInstallationIdentity.replacesMachineId, reason: automaticReplacementReason,
                                            signInId: readMachineRegistrationCredentialToBind(winningMachine, registrationCredential) });
                                        machineReplacement = replacement?.result ?? null;
                                    }
                                    await assertMachineInstallationSignInBoundInTx(tx, winningMachine.id, requiredSignInId);
                                    const rowForSerialization: SerializableMachineRequestRow = managedEnrollment
                                        ? { ...winningMachine, managedResource: undefined }
                                        : { ...winningMachine, managedResource: current.managedResource };
                                    return serializeMachineRowForRequestInTx(tx, rowForSerialization, request, accountMode);
                                }, {
                                    // Rejoin uses the same exclusive registration admission as create/update.
                                    isolationLevel: "ReadCommitted",
                                });
                            } catch (error) {
                                if (error instanceof ManagedMachineError) return reply.code(409).send({ error: "invalid-params", reason: error.code });
                                if (error instanceof MachineRegistrationReplacementError) return reply.code(error.statusCode).send({ error: "invalid-params", reason: error.reason });
                                throw error;
                            }
                        }
                        log({ module: 'machines', machineId: id, userId }, 'Machine created concurrently; returning existing machine');
                        return reply.send({
                            machine: rejoinedMachine,
                            ...(machineReplacement ? { machineReplacement } : {}),
                        });
                    }

                    // Unique violation but no row for this account: id is owned elsewhere.
                    log({ module: 'machines', machineId: id, userId }, 'Machine id conflict: machine id belongs to another account');
                    return reply
                        .code(409)
                        .send({ error: 'machine_id_conflict', message: 'This machine id is already registered to another account' });
                }
                throw e;
            }

            return reply.send({
                machine: newMachine,
                ...(machineReplacement ? { machineReplacement } : {}),
            });
        }
    });

    // POST /v1/machines/:id/revoke - revoke/forget a machine and invalidate its access.
    app.post<{ Params: { id: string }; Reply: {
        200: { machine: Awaited<ReturnType<typeof serializeMachineRowForRequestInTx>> };
        403: z.infer<typeof PresentUserRequiredResponseSchema>;
        404: { error: 'machine_not_found' };
    } }>('/v1/machines/:id/revoke', {
        preHandler: [app.authenticate, requireNonMachinePresentUserSignIn],
        schema: {
            response: { 403: PresentUserRequiredResponseSchema },
            params: z.object({
                id: z.string(),
            }),
        },
    }, async (request, reply) => {
        const userId = request.userId;
        const { id } = request.params;
        const supportsCurrentStoredContentProtocol =
            readAccountStoredContentCompatibilityForHttpRequest(request)
                .supportsCurrentProtocol;

        const lifecyclePoolSelections = app.machineDaemonPresence
            ? await prepareMachineRunsEndPoolSelections({ machineId: id, io: app.machineDaemonPresence }) : undefined;
        const result = await inTx(async (tx) => {
            if (!supportsCurrentStoredContentProtocol) {
                const machine = await tx.machine.findFirst({
                    where: { accountId: userId, id },
                    select: { dataEncryptionKey: true },
                });
                if (!machine) return { kind: 'not_found' as const };
                if (isPlainMachineDataKeyMarker(machine.dataEncryptionKey)) {
                    return { kind: 'upgrade_required' as const };
                }
                recheckMachineStoredContentMutationAdmissionInTx(tx, {
                    accountId: userId, machineId: id, supportsCurrentStoredContentProtocol,
                });
            }
            const revoked = await revokeMachineInTx(tx, {
                accountId: userId,
                machineId: id,
                lifecyclePoolSelections,
            });
            return revoked.ok
                ? { kind: 'ok' as const, machine: await serializeMachineRowForRequestInTx(tx, revoked.machine, request) }
                : { kind: 'not_found' as const };
        });

        if (result.kind === 'not_found') {
            return reply.code(404).send({ error: 'machine_not_found' });
        }
        if (result.kind === 'upgrade_required') {
            await enforceCurrentAccountStoredContentCompatibilityForHttpRequest(request, reply);
            return;
        }

        return reply.code(200).send({ machine: result.machine });
    });


    // Machines API
    app.get('/v1/machines', {
        preHandler: app.authenticate,
        schema: {
            querystring: z.object({ ...machineReadProjectionQuery, includeRevoked: z.optional(z.enum(['true', 'false'])),
                revokedProjection: z.optional(z.literal('compact')),
                daemonStateScope: z.optional(z.literal('active')),
                sharedWithTeamId: z.optional(z.string().check(z.minLength(1))) }),
        },
        config: {
            allowApiToken: true,
            // Scoped SDK callers need the same content-free target bootstrap for their own computers;
            // this never admits them to ordinary Machine detail or execution. A token limited to Sessions gets
            // an empty list, because the SDK reads it before it sends to a Session.
            allowScopedApiToken: true,
            rateLimit: resolveApiHotEndpointRateLimit(process.env, "machines"),
        },
    }, async (request, reply) => {
        const userId = request.userId;
        // Retained Session replacement identity needs predecessor rows; ordinary
        // discovery must not return them merely because the caller owns them.
        const includeRevokedOwned = request.query.includeRevoked === 'true';

        // Ordinary discovery stays persistent-only. Restricted Runner bootstrap
        // is still owner-only; persistent shared targets use current access.
        const isApiTokenCaller = request.authTokenKind === "api_token";
        const projection = readMachineProjection(request);
        const discovery = { includeRevoked: includeRevokedOwned, persistentOnly: !isApiTokenCaller };
        // A token limited to chosen targets sees exactly the computers it was given, itself or through an Action.
        const grantedMachineIds = request.apiTokenPrincipal?.grant.targets?.machines;
        const byLastActive = (left: { machine: { lastActiveAt: Date } }, right: { machine: { lastActiveAt: Date } }) =>
            right.machine.lastActiveAt.getTime() - left.machine.lastActiveAt.getTime();
        const result = await inReadSnapshot(async (tx) => {
            const sharedWithTeamScopes = request.query.sharedWithTeamId
                ? await listScopedTeamMachineCandidatesInTx(tx, userId, request.query.sharedWithTeamId) : undefined;
            const candidates = sharedWithTeamScopes ? [...sharedWithTeamScopes.keys()]
                : await listMachineCandidatesInTx(tx, userId, { includeRevokedOwned });
            const ids = grantedMachineIds ? candidates.filter(id => grantedMachineIds.includes(id)) : candidates;
            if (isApiTokenCaller && projection !== 'hostFacts') {
                const openings = await readAccessibleMachineOpeningsInTx(tx, {
                    actorAccountId: userId,
                    machineIds: ids,
                    discovery,
                    contentProjection: 'apiTokenBootstrap',
                    includeManagedWakeAvailability: false,
                });
                const accessible = ids.flatMap(id => {
                    const opening = openings.get(id);
                    return opening ? [opening] : [];
                }).sort(byLastActive);
                const claimByMachineId = await readRunnerClaimsInTx(tx, userId, accessible);
                return { kind: 'bootstrap', accessible, sharedWithTeamScopes, claimByMachineId } as const;
            }
            const accessible = await readAccessibleMachineProjectionsInTx(tx, {
                actorAccountId: userId,
                machineIds: ids,
                request,
                projection,
                discovery,
                compactRevoked: request.query.revokedProjection === 'compact',
                daemonStateScope: request.query.daemonStateScope,
            });
            return { kind: 'standard', accessible: accessible.sort(byLastActive), sharedWithTeamScopes } as const;
        });
        const { kind, accessible, sharedWithTeamScopes } = result;
        if (kind === 'bootstrap') {
            const { claimByMachineId } = result;
            return accessible.map(({ machine, owned, access, callerDataEncryptionKey }) => {
                return { ...serializeExternalActionMachineBootstrapRow({
                    ...machine,
                    activationClaim: claimByMachineId.get(machine.id) ?? null,
                    access,
                    ...(!owned ? {
                        dataEncryptionKey: access.accessState === 'ready' ? callerDataEncryptionKey : null,
                    } : {}),
                }), ...(sharedWithTeamScopes?.has(machine.id) ? { sharedWithTeamScope: sharedWithTeamScopes.get(machine.id) } : {}) };
            });
        }
        if (
            !isApiTokenCaller && accessible.some(({ access }) => access.resourceMode === 'plain')
            && !readAccountStoredContentCompatibilityForHttpRequest(request)
                .supportsCurrentProtocol
        ) {
            await enforceCurrentAccountStoredContentCompatibilityForHttpRequest(
                request,
                reply,
            );
            return;
        }

        const daemonStateScope = request.query.daemonStateScope;
        const rows = accessible.map(({ machine, projection, recipientWorkPending }) => ({ ...projection,
            ...(daemonStateScope === 'active' && !machine.active && !recipientWorkPending && 'daemonState' in projection
                ? { daemonState: null } : {}),
            ...(sharedWithTeamScopes?.has(machine.id) ? { sharedWithTeamScope: sharedWithTeamScopes.get(machine.id) } : {}),
        }));
        // The present-user census also drives retries of pending key repair.
        // Deliver the rows to that owner while repair still needs attention.
        const hasPendingKeyRepair = rows.some(row => 'recipientWorkPending' in row && row.recipientWorkPending === true);
        if (!isApiTokenCaller && projection !== 'hostFacts' && !hasPendingKeyRepair
            && request.headers.accept === MACHINE_PRESENCE_EVENTS_PROJECTION_V1) {
            const hash = createHash('sha256').update(JSON.stringify([userId, includeRevokedOwned, request.query.sharedWithTeamId]));
            if (daemonStateScope) hash.update(JSON.stringify({ daemonStateScope }));
            // The ordinary heartbeat only moves activeAt and census order. Keep
            // presence transitions and the admitted access projection in the validator.
            const sortedRows = rows.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
            for (const row of sortedRows) {
                const activeAt = row.activeAt;
                (row as { activeAt?: number }).activeAt = undefined;
                hash.update(JSON.stringify(row));
                row.activeAt = activeAt;
            }
            const etag = `W/"machine-census-v1-${hash.digest('hex')}"`;
            reply.header('Cache-Control', 'private, no-store');
            if (applyHttpEntityTagPolicy(request, reply, { etag }).notModified) {
                return reply.code(304).send();
            }
        }
        return rows;
    });

    app.post('/v1/machines/read-batch', {
        preHandler: app.authenticate,
        config: { rateLimit: resolveApiHotEndpointRateLimit(process.env, "machines") },
        schema: { body: MachineReadBatchRequestV1Schema, querystring: z.object(machineReadProjectionQuery) },
    }, async (request, reply) => {
        const ids = [...new Set(request.body.machineIds)];
        const mediaType = request.headers.accept;
        const projection = mediaType === MACHINE_PREPARED_BIRTH_PROJECTION_V1 ? 'preparedBirth'
            : mediaType === MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 ? 'actionBootstrap' : undefined;
        const accessible = await inReadSnapshot(tx => readRequestedMachineProjectionsInTx(tx, request, ids, projection));
        if (accessible.some(result => result.access.resourceMode === 'plain')
            && !readAccountStoredContentCompatibilityForHttpRequest(request).supportsCurrentProtocol) {
            await enforceCurrentAccountStoredContentCompatibilityForHttpRequest(request, reply);
            return;
        }
        const byId = new Map(accessible.map(result => [result.machine.id, result.projection]));
        return MachineReadBatchResponseV1Schema.parse({ results: ids.map(machineId => {
            const machine = byId.get(machineId);
            return machine ? { machineId, status: 'found', machine } : { machineId, status: 'not_found' };
        }) });
    });

    // GET /v1/machines/:id - Get single machine by ID
    app.get('/v1/machines/:id', {
        preHandler: app.authenticate,
        onSend: createScopedHttpEntityTagOnSend<Pick<FastifyRequest, 'headers'>>({
            varyHeaders: [
                'Authorization',
                'Accept',
                MACHINE_ACCESS_CLASS_HTTP_HEADER_V1,
                ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER,
            ],
            resolveScopeKey: (request) => {
                const authRequest = request as {
                    url?: string;
                    userId?: string;
                    authTokenKind?: string;
                    authAuthority?: string;
                    authMachineId?: string | null;
                    apiTokenPrincipal?: { principalId?: string; credentialId?: string };
                    sessionRuntimePrincipal?: { sessionId?: string; machineId?: string };
                    externalActionExecutionAuthorized?: boolean;
                    externalActionExecutionAuthorizationBinding?: { actionId?: string };
                    externalActionEffectActionId?: string;
                };
                if (!authRequest.userId) return null;
                return JSON.stringify([
                    'machine-detail:v1',
                    authRequest.url ?? null,
                    authRequest.userId,
                    authRequest.authTokenKind ?? null,
                    authRequest.authAuthority ?? null,
                    authRequest.authMachineId ?? null,
                    authRequest.apiTokenPrincipal?.principalId ?? null,
                    authRequest.apiTokenPrincipal?.credentialId ?? null,
                    authRequest.sessionRuntimePrincipal?.sessionId ?? null,
                    authRequest.sessionRuntimePrincipal?.machineId ?? null,
                    typeof request.headers.accept === 'string' ? request.headers.accept : null,
                    typeof request.headers[MACHINE_ACCESS_CLASS_HTTP_HEADER_V1] === 'string'
                        ? request.headers[MACHINE_ACCESS_CLASS_HTTP_HEADER_V1]
                        : null,
                    typeof request.headers[ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER] === 'string'
                        ? request.headers[ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER]
                        : null,
                    authRequest.externalActionExecutionAuthorized === true,
                    authRequest.externalActionExecutionAuthorizationBinding?.actionId ?? null,
                    authRequest.externalActionEffectActionId ?? null,
                ]);
            },
        }),
        config: {
            rateLimit: resolveApiHotEndpointRateLimit(process.env, "machines"),
        },
        schema: {
            params: z.object({
                id: z.string()
            }),
            querystring: z.object(machineReadProjectionQuery),
        }
    }, async (request, reply) => {
        const { id } = request.params;
        const binding = request.externalActionExecutionAuthorizationBinding;
        if (request.externalActionExecutionAuthorized === true && binding?.actionId === WORKFLOW_RUN_START_ACTION_ID_V1
            && 'grant' in binding && request.externalActionEffectActionId === MACHINE_DETAIL_ACTION_ID_V1) {
            const opening = await inReadSnapshot(async tx => (await readAccessibleMachineOpeningsInTx(tx, {
                actorAccountId: request.userId, machineIds: [id], includePresenceTransitions: false, includeManagedWakeAvailability: false,
            })).get(id));
            if (!opening) return reply.code(404).send({ error: 'machine_not_found' });
            const { access, machine } = opening;
            if (access.accessState !== 'ready' || access.resourceMode !== 'plain'
                || !machineStoredContentMatchesAccountMode({ mode: 'plain', metadata: machine.metadata,
                    dataEncryptionKey: machine.dataEncryptionKey, storedRead: true })) {
                return reply.code(409).send({ error: 'machine_content_key_unavailable' });
            }
            if (!readAccountStoredContentCompatibilityForHttpRequest(request).supportsCurrentProtocol) {
                await enforceCurrentAccountStoredContentCompatibilityForHttpRequest(request, reply);
                return;
            }
            const metadata = StoredMachinePublishedMetadataV1Schema.safeParse(decodePlainMachineStoredContent(machine.metadata));
            if (!metadata.success) return reply.code(409).send({ error: 'machine_content_key_unavailable' });
            return { result: projectMachineDetail({ id: machine.id, activeAt: machine.lastActiveAt.getTime(),
                metadataVersion: machine.metadataVersion, metadata: metadata.data }) };
        }
        const effect = request.externalActionEffectActionId;
        const domainHostRead = request.externalActionExecutionAuthorized === true && !request.externalActionDeploymentChildMachineRead
            && effect && isDeploymentDomainAddActionIdV1(effect);
        const projection = request.externalActionHandoffDestinationHostFacts ? 'hostFacts'
            : readMachineProjection(request) ?? (domainHostRead ? 'hostFactsWithInstallation'
                : request.headers.accept === MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 ? 'actionBootstrap' : undefined);
        const wantsCaretaking = request.headers.accept === MACHINE_CARETAKING_OBSERVATION_PROJECTION_V1
            && request.authAuthority === 'present_user' && request.authTokenKind === 'account'
            && request.externalActionExecutionAuthorized !== true;
        const result = await inReadSnapshot(async tx => {
            const opening = (await readRequestedMachineProjectionsInTx(tx, request, [id], projection, true))[0];
            if (!opening) return null;
            const enrollment = wantsCaretaking && opening.owned && classifyMachineAvailabilityState(opening.machine) === 'available'
                ? await readMachineCaretakingEnrollment(tx, opening.machine) : null;
            const recipient = !opening.owned && opening.access.accessState === 'ready'
                && 'accessClass' in opening.projection && opening.projection.accessClass === 'full'
                && 'installationXWingPublicKey' in opening.projection && opening.projection.installationXWingPublicKey
                && 'installationBinding' in opening.machine
                ? readStoredMachineInstallationBinding(opening.machine.installationBinding) : {};
            const proof = recipient.installationBinding
                ? await readInstallationCustodianProofInTx(tx, opening.machine.accountId) : {};
            return {
                ...opening,
                projection: { ...opening.projection, ...recipient, ...proof },
                ...(enrollment ? { caretakingObservation: readMachineCaretakingObservation(opening.machine, enrollment.value) } : {}),
            };
        });

        if (!result) {
            return reply.code(404).send({ error: 'Machine not found' });
        }
        if (
            result.access.resourceMode === 'plain'
            && !readAccountStoredContentCompatibilityForHttpRequest(request)
                .supportsCurrentProtocol
        ) {
            await enforceCurrentAccountStoredContentCompatibilityForHttpRequest(
                request,
                reply,
            );
            return;
        }

        return {
            machine: result.projection,
            ...(result.caretakingObservation ? { caretakingObservation: result.caretakingObservation } : {}),
        };
    });

}
