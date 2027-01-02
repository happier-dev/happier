import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { decodeSessionStoredContent } from '@/storage/sessionMachineStoredContent';
import { readRetainedCommittedSessionInputMachineTarget } from "@/app/session/messages/sessionInputAdmission";
import { SESSION_RECORD_ASSOCIATION_CONFLICT } from '@happier-dev/protocol/sessions/listing/recordHistory';
import { SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { acquireAccountSessionOwnerMetadataFenceInTx } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { publishSessionArchiveTransition } from "@/app/session/archive/publishSessionArchiveTransition";
import {
    isSessionMetadataPrivacyUpgradeRequiredError,
    projectSessionMetadataForRecipient,
} from "@/app/session/metadata/sessionMetadataRecipientProjection";
import { readSessionOrganizationPlacementInTx } from "@/app/session/organization/organizationMutations";
import { inReadSnapshot, inTx, transactionResult, type TransactionResult, type Tx } from "@/storage/inTx";
import { db, isPrismaErrorCode } from "@/storage/db";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { acquireLayout1SessionCreatePublicationAdmissionInTx, prepareLayout1SessionCreatePublicationAdmission } from "./sessionCreationPublicationAudience";

import {
    ensureLayout1SessionCreateInvariantsInTx,
    readSessionCreatorCurrentness,
    type Layout1SessionCreateInvariants,
} from "./layout1SessionCreateInvariants";
import {
    applyRequestedSessionPlacementInTx,
    insertLayout1SessionRowInTx,
    type CreatedSessionRow,
    type Layout1SessionCreateOutcome,
    SessionCreationOriginError,
} from "./layout1SessionRowWrite";
import { validateDiscussionParticipantBirthInTx, bindDiscussionParticipantSessionInTx } from "@/app/discussions/accessService";
import { classifyLayout1SessionCreateThrow } from "./createFreshBoundLayout1Session";
import type { PreparedLayout1SessionCreate } from "./prepareLayout1SessionCreate";
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import { restoreSessionTagRejoinInTx } from "./restoreSessionTagRejoinInTx";
import type { SessionCreationExecutionAuthorization } from './apiTokenSessionCreationAuthorization';
import { readSessionCreationApiTokenIdInTx } from './apiTokenSessionCreationAuthorization';
import { retainWorkflowRunProducedSessionInTx } from '@/app/automations/automationRunService';
import { prepareNewbornSessionLifecyclePoolSelections, type SessionLifecyclePoolSelections,
    type SessionLifecyclePoolTransport } from '@/app/automations/automationSessionLifecycleAdmission';
import { readLayout1SessionCreatePublicationAudienceInTx, readNewbornSessionCreationLifecycleAudienceInTx } from './sessionCreationPublicationAudience';

/**
 * Ordinary released create-or-rejoin identity: `(accountId, tag)` owns
 * idempotent Session creation for every existing client. A rejoin never
 * rewrites stored content, placement or mode; its ordinary lifecycle restores
 * archived rows and refreshes recency for a stopped Session.
 */

function readSignedSessionBirthPlacement(
    prepared: PreparedLayout1SessionCreate,
    authorization: SessionCreationExecutionAuthorization | undefined,
): PreparedLayout1SessionCreate | null {
    if (!prepared.restrictedSpawnBirth || !authorization || 'binding' in authorization
        || authorization.actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1
        || authorization.accountId === authorization.custodianAccountId || authorization.enrolledWorkflowRunStep) return prepared;

    const lead = authorization.sessionBirthLead;
    if (prepared.manager && prepared.manager.sessionId !== lead?.sessionId) return null;
    return lead ? { ...prepared, workDepth: lead.workDepth } : prepared;
}

function isExistingSessionStorageCompatibleWithCreateRequest(params: Readonly<{
    requestedStorageState: "machine_only" | undefined;
    existingStorageState: string;
}>): boolean {
    if (params.requestedStorageState !== "machine_only") {
        return params.existingStorageState === "hosted";
    }

    // `machine_only` declares external storage authority at creation time. A
    // concurrent materializer may advance that same authority before this
    // create-or-load request observes the row, so its successor states remain
    // valid loads. Hosted and legacy/unknown rows are not admitted here.
    return params.existingStorageState === "machine_only"
        || params.existingStorageState === "server_partial"
        || params.existingStorageState === "snapshot_complete";
}
async function resolveExistingLayout1SessionInTx(
    tx: Tx,
    prepared: PreparedLayout1SessionCreate,
    accountEncryptionMode: "e2ee" | "plain",
    authentication?: SessionAccessAuthentication,
    options?: Readonly<{ preloadedExisting?: CreatedSessionRow | null; requireReadOnlyRejoin?: boolean }>,
): Promise<Layout1SessionCreateOutcome | TransactionResult<Layout1SessionCreateOutcome> | null> {
    const existing = options?.preloadedExisting !== undefined
        ? options.preloadedExisting
        : await tx.session.findUnique({
            where: {
                accountId_tag: {
                    accountId: prepared.accountId,
                    tag: prepared.tag,
                },
            },
        }).then(decodeSessionStoredContent);
    if (!existing) return null;
    if (prepared.hostedCloudHomeId !== undefined) {
        const placement = readRetainedCommittedSessionInputMachineTarget(existing);
        if (existing.encryptionMode !== "plain") {
            return { kind: "rejected", rejection: { reason: "encryption_material_unavailable" } };
        }
        if (!placement || !("kind" in placement) || placement.homeId !== prepared.hostedCloudHomeId) {
            return { kind: "rejected", rejection: { reason: "credential_scope_denied" } };
        }
    }
    if (prepared.restrictedSpawnBirth && existing.archivedAt) {
        return { kind: "rejected", rejection: { reason: "credential_scope_denied" } };
    }
    if (prepared.recordAssociationKey !== undefined && prepared.recordAssociationKey !== existing.recordAssociationKey) {
        return { kind: "rejected", rejection: { reason: SESSION_RECORD_ASSOCIATION_CONFLICT } };
    }
    // A retry may omit the additive field, but cannot rewrite a recorded birth.
    // Retained rows without the relation keep their original encrypted provenance.
    if (prepared.managedCreation && (existing.managedCreationId || prepared.managedCreation.inPlace)
        && (existing.managedCreationId !== prepared.managedCreation.managedId
            || existing.managedCreationInPlace !== (prepared.managedCreation.inPlace === true))) throw new SessionCreationOriginError();
    if (existing.originKind === "discussion" || prepared.discussionParticipant) {
        if (!authentication || !prepared.discussionParticipant || !prepared.discussionParticipantLaunch
            || existing.originKind !== "discussion"
            || existing.originDiscussionId !== prepared.discussionParticipant.discussionId
            || existing.originDiscussionParticipantSlotId !== prepared.discussionParticipant.participantSlotId) {
            throw new SessionCreationOriginError();
        }
        const admission = await validateDiscussionParticipantBirthInTx(tx, {
            accountId: prepared.accountId, discussionParticipant: prepared.discussionParticipant,
            launch: prepared.discussionParticipantLaunch, authentication,
        });
        if (!admission.ok) throw new SessionCreationOriginError(
            admission.error === "discussion_participant_launch_unavailable" ? admission.error : undefined);
        if (admission.value.sessionId !== existing.id) throw new SessionCreationOriginError();
    }

    if (
        (existing.metadataLayoutVersion ?? 0) !== SESSION_METADATA_LAYOUT_VERSION_V1
        || existing.encryptionMode !== prepared.effectiveEncryptionMode
        || !isExistingSessionStorageCompatibleWithCreateRequest({
            requestedStorageState: prepared.requestedStorageState,
            existingStorageState: existing.currentStorageState,
        })
    ) {
        return { kind: "rejected", rejection: { reason: "privacy-upgrade-required" } };
    }

    try {
        projectSessionMetadataForRecipient({
            session: existing,
            recipient: {
                type: "owner",
                accountId: prepared.accountId,
                accountMode: accountEncryptionMode,
            },
        });
    } catch (error) {
        if (isSessionMetadataPrivacyUpgradeRequiredError(error)) {
            return { kind: "rejected", rejection: { reason: "privacy-upgrade-required" } };
        }
        throw error;
    }

    const needsRestoreMutation = !prepared.restrictedSpawnBirth
        && prepared.externalSourceDates === undefined
        && (!existing.active || existing.archivedAt !== null);
    if (options?.requireReadOnlyRejoin && needsRestoreMutation) {
        return null;
    }
    // The first link carries source dates. An explicit rejoin omits them.
    const restored = !needsRestoreMutation ? null
        : await restoreSessionTagRejoinInTx(tx, existing, false);
    if (prepared.discussionParticipant && prepared.discussionParticipantLaunch && authentication) {
        const bound = await bindDiscussionParticipantSessionInTx(tx, {
            accountId: prepared.accountId, discussionParticipant: prepared.discussionParticipant,
            launch: prepared.discussionParticipantLaunch, sessionId: existing.id, authentication,
        });
        if (!bound.ok) throw new SessionCreationOriginError(
            bound.error === "discussion_participant_launch_unavailable" ? bound.error : undefined);
    }
    const organizationPlacement = await readSessionOrganizationPlacementInTx(tx, {
        accountId: prepared.accountId,
        sessionId: existing.id,
    });
    return transactionResult<Layout1SessionCreateOutcome>(() => ({
        kind: "rejoined",
        session: restored?.session ?? existing,
        ownerAccountMode: accountEncryptionMode,
        organizationPlacement,
        publication: restored?.resolveResult().publication ?? null,
    }));
}

/**
 * Canonical ordinary Layout-1 entry: create the `(accountId, tag)` Session or
 * rejoin the existing one. Throws `SessionCreationPlacementError` so an invalid
 * requested placement rolls back the Session row with it.
 */
export async function createOrRejoinLayout1SessionByTagInTx(
    tx: Tx,
    prepared: PreparedLayout1SessionCreate,
    authentication: SessionAccessAuthentication,
    sessionCreationAuthorization?: SessionCreationExecutionAuthorization,
): Promise<Layout1SessionCreateOutcome | TransactionResult<Layout1SessionCreateOutcome>> {
    const audience = await acquireLayout1SessionCreatePublicationAdmissionInTx(tx, { ...prepared, sessionCreationAuthorization });
    return createOrRejoinAdmittedLayout1SessionInTx(tx, prepared, authentication, sessionCreationAuthorization, audience);
}

async function createOrRejoinAdmittedLayout1SessionInTx(
    tx: Tx,
    prepared: PreparedLayout1SessionCreate,
    authentication: SessionAccessAuthentication,
    sessionCreationAuthorization?: SessionCreationExecutionAuthorization,
    validatedInitialAccessAudience?: readonly string[],
    presetPoolSelections?: SessionLifecyclePoolSelections,
): Promise<Layout1SessionCreateOutcome | TransactionResult<Layout1SessionCreateOutcome>> {
    // Both fresh creation and the released tag-rejoin mutation consume the
    // same already-verified invocation inside this transaction.
    await readSessionCreationApiTokenIdInTx(tx, prepared.accountId, sessionCreationAuthorization);
    const invariants = await ensureLayout1SessionCreateInvariantsInTx(tx, prepared);
    if (!invariants.ok) {
        return { kind: "rejected", rejection: invariants.rejection };
    }

    const existing = await resolveExistingLayout1SessionInTx(
        tx,
        prepared,
        invariants.accountEncryptionMode,
        authentication,
    );
    if (existing) {
        return existing;
    }

    return await insertAdmittedLayout1SessionInTx(tx, prepared, authentication, invariants, sessionCreationAuthorization,
        validatedInitialAccessAudience, presetPoolSelections);
}

/** Both transactional entries share the same admitted row, placement and publication producer. */
async function insertAdmittedLayout1SessionInTx(
    tx: Tx,
    prepared: PreparedLayout1SessionCreate,
    authentication: SessionAccessAuthentication,
    invariants: Extract<Layout1SessionCreateInvariants, { ok: true }>,
    sessionCreationAuthorization?: SessionCreationExecutionAuthorization,
    validatedInitialAccessAudience?: readonly string[],
    presetPoolSelections?: SessionLifecyclePoolSelections,
): Promise<Extract<Layout1SessionCreateOutcome, { kind: "created" }>> {
    const { session: created, ownerDataEncryptionKey, machineAccessBindingCommittedFor } = await insertLayout1SessionRowInTx(tx, {
        prepared,
        ...(prepared.preparedFinalSessionId ? { sessionId: prepared.preparedFinalSessionId } : {}),
        effectiveEncryptionMode: invariants.effectiveEncryptionMode,
        ownerAccountMode: invariants.accountEncryptionMode,
        ownerAccount: invariants.ownerAccount,
        authentication,
        sessionCreationAuthorization,
        validatedInitialAccessAudience,
        presetPoolSelections,
    });
    if (created.originKind === "run_step" && created.originRunId !== null) {
        await retainWorkflowRunProducedSessionInTx({
            tx,
            child: { id: created.id, accountId: created.accountId, originKind: created.originKind, originRunId: created.originRunId },
        });
    }
    return {
        kind: "created",
        session: created,
        ownerDataEncryptionKey,
        ...(machineAccessBindingCommittedFor ? { machineAccessBindingCommittedFor } : {}),
        ownerAccountMode: invariants.accountEncryptionMode,
        organizationPlacement: await applyRequestedSessionPlacementInTx(tx, {
            prepared,
            sessionId: created.id,
        }),
    };
}

/**
 * Only a fresh private row with Account-local admission is protected completely
 * by the existing owner-metadata fence. Workflow birth retains a produced
 * Session through the Run's publication audience. Referenced resources and
 * composed admission use the prepared audience path below rather than this
 * private-birth shortcut.
 */
function hasOnlyAccountLocalCreationAdmission(
    prepared: PreparedLayout1SessionCreate,
    authentication: SessionAccessAuthentication,
    authorization: SessionCreationExecutionAuthorization | undefined,
): boolean {
    return (prepared.initialTriggers?.length ?? 0) === 0
        && (prepared.initialAccess?.grants.length ?? 0) === 0
        && prepared.primaryTeamId == null
        && prepared.discussionParticipant === undefined
        && (prepared.teamCredentialBindings?.length ?? 0) === 0
        && authorization === undefined
        && authentication.sessionRuntimePrincipal === undefined
        && authentication.apiTokenGrant === undefined
        && authentication.callerInputConstraints === undefined
        && (prepared.originKind ?? "none") === "none" && prepared.originRunId === undefined
        && prepared.originSessionId === undefined
        && prepared.manager === undefined;
}

/** Active read-only tag rejoins and rejections complete inside the private TX; mutating restores fall through to the publication-fenced TX. */
async function tryCreateAccountLocalSessionInTx(
    tx: Tx,
    prepared: PreparedLayout1SessionCreate,
    authentication: SessionAccessAuthentication,
    presetPoolSelections?: SessionLifecyclePoolSelections,
): Promise<Layout1SessionCreateOutcome | TransactionResult<Layout1SessionCreateOutcome> | null> {
    // A tag rejoin admits no newborn lifecycle Run. Where newborns are censused, detect it before
    // the census. Its content is read once, under the ordinary Account fence below.
    const censusesNewborns = getDbProviderFromEnv(process.env, "postgres") !== "sqlite";
    const existingTag = censusesNewborns ? await tx.session.findUnique({
        where: { accountId_tag: { accountId: prepared.accountId, tag: prepared.tag } },
        select: { id: true },
    }) : undefined;
    // A newborn lifecycle Run needs the complete existing publication admission.
    // Compose that owner before taking content admission, in this same transaction.
    if (censusesNewborns && !existingTag
        && (await readNewbornSessionCreationLifecycleAudienceInTx(tx, prepared)).hasAdmissionCandidates) {
        const audience = await acquireLayout1SessionCreatePublicationAdmissionInTx(tx, prepared);
        return createOrRejoinAdmittedLayout1SessionInTx(tx, prepared, authentication,
            undefined, audience, presetPoolSelections);
    }
    const invariants = await ensureLayout1SessionCreateInvariantsInTx(tx, prepared);
    if (!invariants.ok) return { kind: "rejected", rejection: invariants.rejection };
    const existing = existingTag !== null ? await tx.session.findUnique({
        where: { accountId_tag: { accountId: prepared.accountId, tag: prepared.tag } },
    }).then(decodeSessionStoredContent) : null;
    if (existing) {
        return await resolveExistingLayout1SessionInTx(tx, prepared, invariants.accountEncryptionMode, authentication, {
            preloadedExisting: existing,
            requireReadOnlyRejoin: true,
        });
    }
    return await insertAdmittedLayout1SessionInTx(tx, prepared, authentication, invariants,
        undefined, undefined, presetPoolSelections);
}

/**
 * Rejoin-only entry for the unique-insert loser. It must not re-apply creation
 * input: the winner's row, placement and stored content are authoritative.
 * Returns `null` when the winner is no longer visible.
 */
export async function rejoinLayout1SessionByTagInTx(
    tx: Tx,
    prepared: PreparedLayout1SessionCreate,
    sessionCreationAuthorization?: SessionCreationExecutionAuthorization,
    authentication?: SessionAccessAuthentication,
): Promise<Layout1SessionCreateOutcome | TransactionResult<Layout1SessionCreateOutcome> | null> {
    await acquireLayout1SessionCreatePublicationAdmissionInTx(tx, { ...prepared, sessionCreationAuthorization });
    return rejoinAdmittedLayout1SessionByTagInTx(tx, prepared, sessionCreationAuthorization, authentication);
}

async function rejoinAdmittedLayout1SessionByTagInTx(
    tx: Tx,
    prepared: PreparedLayout1SessionCreate,
    sessionCreationAuthorization?: SessionCreationExecutionAuthorization,
    authentication?: SessionAccessAuthentication,
): Promise<Layout1SessionCreateOutcome | TransactionResult<Layout1SessionCreateOutcome> | null> {
    // The unique-insert loser starts a fresh transaction: its original
    // invocation must still be current before restoring the winner's row.
    await readSessionCreationApiTokenIdInTx(tx, prepared.accountId, sessionCreationAuthorization);
    await acquireAccountSessionOwnerMetadataFenceInTx(tx, prepared.accountId, "content");
    const currentness = await readSessionCreatorCurrentness(tx, prepared.accountId);
    if (currentness?.status === "inactive") {
        return { kind: "rejected", rejection: { reason: "account-disabled" } };
    }
    if (prepared.hostedCloudHomeId !== undefined && currentness?.status === "inconsistent") {
        return { kind: "rejected", rejection: { reason: "encryption_material_unavailable" } };
    }
    if (currentness === null || currentness.status !== "ready") {
        return { kind: "rejected", rejection: { reason: "invalid-params" } };
    }
    const existing = await resolveExistingLayout1SessionInTx(
        tx,
        prepared,
        currentness.currentness.encryptionMode,
        authentication,
    );
    return existing;
}

/**
 * Owner-level orchestration for callers that do not compose a wider
 * transaction. Fresh Account-local creation consumes the existing Account
 * fence without certifying unrelated cursor writes. A tag hit or composed
 * admission prepares the complete existing Session audience before its reads;
 * unique-insert losers rejoin its winner through the same preparation.
 */
export async function createOrRejoinLayout1SessionByTag(
    requested: PreparedLayout1SessionCreate,
    authentication: SessionAccessAuthentication,
    sessionCreationAuthorization?: SessionCreationExecutionAuthorization,
    poolTransport?: SessionLifecyclePoolTransport,
): Promise<Layout1SessionCreateOutcome> {
    const prepared = readSignedSessionBirthPlacement(requested, sessionCreationAuthorization);
    if (!prepared) return { kind: 'rejected', rejection: { reason: 'credential_scope_denied' } };
    const accountLocal = hasOnlyAccountLocalCreationAdmission(prepared, authentication, sessionCreationAuthorization);
    const audience = poolTransport && !accountLocal ? await inReadSnapshot(tx =>
        readLayout1SessionCreatePublicationAudienceInTx(tx, { ...prepared, sessionCreationAuthorization })) : undefined;
    const presetPoolSelections = poolTransport && (accountLocal || audience)
        ? await prepareNewbornSessionLifecyclePoolSelections({ accountId: prepared.accountId,
            audienceAccountIds: audience ? audience.accountIds : [prepared.accountId], initialTriggers: prepared.initialTriggers ?? [],
            requestKey: `${prepared.accountId}:${prepared.preparedFinalSessionId ?? prepared.tag}:sessionStarted`,
            transport: poolTransport }) : undefined;
    // Each composed owner rechecks mutable admission during terminal
    // publication, including both sides of the Machine assignment/removal race.
    // Placement deletion holds its existing exclusive Account admission.
    const isolationLevel = "ReadCommitted";
    try {
        const fresh = accountLocal
            ? await inTx(tx => tryCreateAccountLocalSessionInTx(tx, prepared, authentication, presetPoolSelections), {
                isolationLevel: "ReadCommitted",
                transactionClass: "session.private-create",
            })
            : null;
        let validatedInitialAccessAudience: readonly string[] | undefined;
        let preloadedAudience = audience;
        const outcome = fresh ?? await inTx((tx) => createOrRejoinAdmittedLayout1SessionInTx(
            tx, prepared, authentication, sessionCreationAuthorization, validatedInitialAccessAudience,
            presetPoolSelections), {
            isolationLevel,
            transactionClass: "session.create-or-rejoin",
            prepare: () => {
                const initial = preloadedAudience;
                preloadedAudience = undefined;
                return prepareLayout1SessionCreatePublicationAdmission({ ...prepared, sessionCreationAuthorization },
                    validated => { validatedInitialAccessAudience = validated; }, initial);
            },
        });
        if (outcome.kind === "rejoined" && outcome.publication) {
            await publishSessionArchiveTransition(outcome.publication);
        }
        return outcome;
    } catch (error) {
        const rejection = classifyLayout1SessionCreateThrow(error);
        // The reserved-identity refusals cannot reach a tag create.
        if (rejection && rejection.reason !== "session-id-taken" && rejection.reason !== "session-tag-taken") {
            return { kind: "rejected", rejection };
        }
        if (!isPrismaErrorCode(error, "P2002")) {
            throw error;
        }

        // A competing Layout-1 create can pass the initial lookup and lose the
        // unique `(accountId, tag)` insert. It must rejoin the winner's atomic
        // placement rather than retrying a placement write of its own.
        const rejoined = await inTx((tx) => rejoinAdmittedLayout1SessionByTagInTx(tx, prepared, sessionCreationAuthorization, authentication), {
            isolationLevel,
            transactionClass: "session.rejoin-after-create-race",
            prepare: () => prepareLayout1SessionCreatePublicationAdmission({ ...prepared, sessionCreationAuthorization }),
        });
        if (rejoined === null) {
            // A final id never changes ordinary tag-rejoin semantics. A holder
            // under another tag/Account is a conflicting birth, not its winner.
            if (prepared.preparedFinalSessionId && await db.session.findUnique({
                where: { id: prepared.preparedFinalSessionId }, select: { id: true },
            })) return { kind: "rejected", rejection: { reason: "invalid-params" } };
            throw error;
        }
        if (rejoined.kind === "rejoined" && rejoined.publication) {
            await publishSessionArchiveTransition(rejoined.publication);
        }
        return rejoined;
    }
}
