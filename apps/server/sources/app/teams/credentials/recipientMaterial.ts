import { decodeTeamCredentialRecipientMaterial, encodeTeamCredentialRecipientMaterial } from "./recipientMaterialStorage";
import type { TeamCredentialActionOperationConsumerV1 } from '@happier-dev/protocol/teams/credentials/actionOperationV1';
import { admitTeamCredentialDirectActionDeclarationInTx } from './actionDeclarationAdmission';
import type { CurrentPluginDeclarationV1 } from '@/app/plugins/availability/currentDeclaration';
import { computeTeamCredentialSourceMemberKeyV1, matchesTeamCredentialSourceVersionBasisV1, parseTeamCredentialDirectMaterialStoredV1, parseTeamCredentialSourceVersionV1, type TeamCredentialDirectMaterialUseV1, type TeamCredentialDirectMaterialStoredV1, type TeamCredentialDirectMaterialMineResponseV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { readTeamCredentialSourceBinding } from './sourceBindingRead';
import { type TeamCredentialPreparationOutputV1 } from '@happier-dev/protocol/teams/credentials/actionsV1';

import { deriveAccountEncryptionCurrentnessFromRow } from "@/app/encryption/accountContentKeyAdmission";
import { TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { acquireAccountChangePublicationLocksInTx } from "@/app/changes/markAccountChanged";
import { acquireTeamMutationAccountAdmissionInTx } from "../memberships/sessionAccessEffects";
import { admitTeamCredentialWithdrawalInTx } from "./resourceWithdrawalAdmission";
import { readSessionAccountCursorAudienceInTx } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import { acquireTeamMutationLockInTx, resolveTeamActorContextInTx, type TeamOperationAuthenticationContext } from "../actorContext";
import {
    TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT,
    resolveTeamCredentialEntitlementInTx,
    resolveTeamCredentialEntitlementsForResourceInTx,
    resolveTeamCredentialEntitlementsInTx,
} from "./resourceAccess";
import { qualifyTeamCredentialOperationInTx } from "./resourceRead";
import {
    parsePublishedTeamCredentialSourceVersions,
    projectTeamCredentialDirectSourceCurrentnesses,
    resolveTeamCredentialSourceMemberCurrentnessInTx,
    resolveTeamCredentialResourceSourceInTx,
} from "./resourceSourceResolver";
import { matchesTeamCredentialRecipientBinding } from "./recipientMaterialCurrentness";
import { recordTeamCredentialDirectDeliveryActivityInTx } from "./resourceActivity";
import { readTeamCredentialResourceDisplayNameStored } from './privateLabels';
import { admitTeamCredentialOperationBindingInTx, type ExecutionRunCredentialContext } from "./sessionBinding";
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";

type RecipientMode = "plain" | "e2ee";

export type TeamCredentialRecipientMaterialReadResult =
    | Readonly<{ ok: true; resourceId: string; sourceMemberKey: string; sourceVersion: string; recipientMode: RecipientMode; stored: TeamCredentialDirectMaterialStoredV1 }>
    | Readonly<{ ok: false; reason: "access_removed" | "disabled" | "preparing" | "source_changed" | "recipient_mode_mismatch" | "resource_corrupt" }>;

export type TeamCredentialRecipientMaterialUpsertResult =
    /** `changed` is false when the same logical tuple was already stored. */
    | Readonly<{ ok: true; resourceId: string; recipientAccountId: string; sourceMemberKey: string; sourceVersion: string; changed: boolean }>
    | Readonly<{ ok: false; reason: "resource_not_found" | "source_owner_required" | "access_removed" | "disabled" | "invalid_material" | "resource_corrupt" | "resource_changed" | "source_changed" | "recipient_binding_changed" | "material_changed" | "team_authentication_required" | "team_authentication_policy_unavailable" | "team_seat_required" }>;

/**
 * Whether a stored tuple is the current one for its recipient: bound to the
 * published source version, to the source version the Home can itself derive
 * (when it can), and to the recipient's current encryption binding. The
 * readiness census and the preparation census answer with this one decision.
 */
function isStoredTeamCredentialRecipientTupleCurrent(
    row: Readonly<{ sourceVersion: string; recipientMode: string; recipientContentPublicKeyFingerprint: string | null }>,
    input: Readonly<{
        publishedSourceVersion: string | undefined;
        homeSourceVersion: string | null | undefined;
        recipient: Parameters<typeof matchesTeamCredentialRecipientBinding>[1];
    }>,
): boolean {
    return row.sourceVersion === input.publishedSourceVersion
        && (input.homeSourceVersion === null || (input.homeSourceVersion !== undefined
            && matchesTeamCredentialSourceVersionBasisV1(row.sourceVersion, input.homeSourceVersion)))
        && matchesTeamCredentialRecipientBinding(row, input.recipient);
}

async function qualifyCurrentTeamCredentialSourceCustodianInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        actorAccountId: string;
        authentication?: TeamOperationAuthenticationContext;
    }>,
) {
    const actor = await resolveTeamActorContextInTx(tx, {
        teamId: input.teamId,
        actorAccountId: input.actorAccountId,
    });
    if (!actor?.teamCapabilities.viewTeam) {
        return { ok: false as const, reason: "source_owner_required" as const };
    }
    const qualification = await qualifyTeamCredentialOperationInTx(
        tx,
        actor,
        input.authentication ?? { authenticationAuthority: "present_user" },
    );
    return qualification.ok
        ? { ok: true as const }
        : { ok: false as const, reason: qualification.error };
}

type TeamCredentialCensusInput = Readonly<{
    actorAccountId: string;
    teamId: string;
    resourceId: string;
    authentication?: TeamOperationAuthenticationContext;
}>;

/**
 * Only the source custodian reads or withdraws direct material. A caller
 * outside the resource's Team cannot tell it from a missing resource; a Team
 * member learns that the custodian is required.
 */
async function nonCustodianRefusalInTx(tx: Tx, input: Readonly<{ teamId: string; actorAccountId: string }>) {
    const membership = await tx.teamMembership.findUnique({
        where: { teamId_accountId: { teamId: input.teamId, accountId: input.actorAccountId } },
        select: { id: true },
    });
    return membership ? "source_owner_required" as const : "resource_not_found" as const;
}

async function readTeamCredentialCensusBasisInTx(tx: Tx, input: TeamCredentialCensusInput) {
    const resource = await tx.teamCredentialResource.findUnique({
        where: { id: input.resourceId },
        select: {
            ...TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT,
            sourceBindingJson: true,
            directSourceVersionsJson: true,
        },
    });
    if (!resource || resource.teamId !== input.teamId) return { ok: false as const, reason: "resource_not_found" as const };
    if (resource.custodianAccountId !== input.actorAccountId) return { ok: false as const, reason: await nonCustodianRefusalInTx(tx, input) };
    const qualification = await qualifyCurrentTeamCredentialSourceCustodianInTx(tx, input);
    if (!qualification.ok) return qualification;
    if (!resource.enabled) return { ok: false as const, reason: "disabled" as const };
    const source = parseResourceSource(resource.sourceBindingJson);
    const published = parsePublishedTeamCredentialSourceVersions(resource.directSourceVersionsJson);
    if (!source || !published) return { ok: false as const, reason: "resource_corrupt" as const };
    const resolution = await resolveTeamCredentialResourceSourceInTx(tx, {
        custodianAccountId: resource.custodianAccountId,
        source,
    });
    if (resolution.status !== "current") return { ok: false as const, reason: "source_changed" as const };
    const sourceVersions = new Map(projectTeamCredentialDirectSourceCurrentnesses(source, resolution)
        .map(member => [computeTeamCredentialSourceMemberKeyV1(member.sourceMember), member.sourceVersion] as const));
    return { ok: true as const, resource, published, sourceVersions };
}

async function readTeamCredentialCensusPageInTx(
    tx: Tx,
    basis: Extract<Awaited<ReturnType<typeof readTeamCredentialCensusBasisInTx>>, { ok: true }>,
    cursor: string | null,
) {
    const { resource, published, sourceVersions } = basis;
    const membershipRows = await tx.teamMembership.findMany({
        where: { teamId: resource.teamId },
        orderBy: { id: "asc" },
        take: 101,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: {
            id: true,
            accountId: true,
            account: { select: { publicKey: true, encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true } },
        },
    });
    const page = membershipRows.slice(0, 100);
    const memberKeys = Array.from(sourceVersions.keys());
    const rows = memberKeys.length === 0 ? [] : await tx.teamCredentialRecipientMaterial.findMany({
        where: {
            resourceId: resource.id,
            recipientAccountId: { in: page.map(row => row.accountId) },
            sourceMemberKey: { in: memberKeys },
        },
        select: {
            recipientAccountId: true,
            sourceMemberKey: true,
            sourceVersion: true,
            recipientMode: true,
            recipientContentPublicKeyFingerprint: true,
        },
    });
    const rowsByRecipientMember = new Map(rows.map(row => [`${row.recipientAccountId}\u0000${row.sourceMemberKey}`, row] as const));
    const entitlements = await resolveTeamCredentialEntitlementsForResourceInTx(tx, {
        resource, accountIds: page.map(membership => membership.accountId),
    });
    const recipients = [];
    for (const membership of page) {
        const entitlement = entitlements.get(membership.accountId)!;
        if (!entitlement.ok || !entitlement.mayReceiveDirect) continue;
        const encryption = deriveAccountEncryptionCurrentnessFromRow(membership.account);
        if (encryption.status !== "ready") {
            recipients.push({ recipientAccountId: membership.accountId, readiness: "recipient_binding_changed" as const });
            continue;
        }
        const ready = memberKeys.length > 0 && memberKeys.every(memberKey => {
            const row = rowsByRecipientMember.get(`${membership.accountId}\u0000${memberKey}`);
            return row !== undefined && isStoredTeamCredentialRecipientTupleCurrent(row, {
                publishedSourceVersion: published[memberKey],
                homeSourceVersion: sourceVersions.get(memberKey),
                recipient: encryption.currentness,
            });
        });
        recipients.push({
            recipientAccountId: membership.accountId,
            readiness: ready ? "ready" as const : "preparing" as const,
        });
    }
    return {
        ok: true as const,
        resourceRevision: resource.revision,
        sourceOwner: true as const,
        recipients,
        nextCursor: membershipRows.length > 100 ? page.at(-1)?.id ?? null : null,
    };
}

/**
 * Enumerates source members internally and merges their per-recipient state
 * without disclosing source keys or material to the Access surface.
 */
export async function readTeamCredentialDirectMaterialCensusInTx(
    tx: Tx,
    input: TeamCredentialCensusInput & Readonly<{ cursor: string | null }>,
) {
    const basis = await readTeamCredentialCensusBasisInTx(tx, input);
    return basis.ok ? readTeamCredentialCensusPageInTx(tx, basis, input.cursor) : basis;
}

/** Aggregate the existing census decisions without exporting recipient bindings. */
export async function readTeamCredentialPreparationInTx(
    tx: Tx,
    input: TeamCredentialCensusInput,
) {
    const basis = await readTeamCredentialCensusBasisInTx(tx, input);
    if (!basis.ok) return basis;
    let cursor: string | null = null;
    let pending = 0;
    do {
        const census = await readTeamCredentialCensusPageInTx(tx, basis, cursor);
        for (const recipient of census.recipients) {
            if (recipient.readiness !== 'ready') pending += 1;
        }
        cursor = census.nextCursor;
    } while (cursor !== null);
    const observation: TeamCredentialPreparationOutputV1 = pending === 0
        ? { status: 'ready', reason: null, counts: { pending: 0 } }
        : { status: 'not_ready', reason: 'preparation_pending', counts: { pending } };
    return { ok: true as const, ...observation };
}

/**
 * Drop the prepared direct material of every recipient this resource no longer
 * delivers to, and keep every row whose recipient still holds an effective
 * direct grant.
 *
 * Who may receive direct material is decided by one owner —
 * `resolveTeamCredentialEntitlementInTx`, the same owner the readiness census
 * above already consults per recipient. An audience edit that removes one
 * overlapping grant, or adds an unrelated member, changes that answer for the
 * affected recipients only, so erasing everyone's material re-derives the
 * answer as "nobody" and needs the source custodian online to rebuild what was
 * still valid (`06-direct-credential-delivery.md:572,:579`).
 *
 * A change to the source itself or to the disclosure ceiling invalidates every
 * row rather than a subset; those callers keep their unconditional delete and
 * clear the published versions with it.
 */
export async function retainEntitledTeamCredentialRecipientMaterialInTx(
    tx: Tx,
    input: Readonly<{ resourceId: string }>,
): Promise<void> {
    const rows = await tx.teamCredentialRecipientMaterial.findMany({
        where: { resourceId: input.resourceId },
        select: { recipientAccountId: true },
        distinct: ["recipientAccountId"],
    });
    const entitlements = await resolveTeamCredentialEntitlementsInTx(tx, {
        resourceId: input.resourceId, accountIds: rows.map(row => row.recipientAccountId),
    });
    const unentitled: string[] = [];
    for (const row of rows) {
        const entitlement = entitlements.get(row.recipientAccountId)!;
        if (!entitlement.ok || !entitlement.mayReceiveDirect) unentitled.push(row.recipientAccountId);
    }
    if (unentitled.length === 0) return;
    await tx.teamCredentialRecipientMaterial.deleteMany({
        where: { resourceId: input.resourceId, recipientAccountId: { in: unentitled } },
    });
}

function isModeCompatible(mode: RecipientMode, stored: TeamCredentialDirectMaterialStoredV1): boolean {
    return mode === "plain" ? stored.t === "plain" : stored.t === "encrypted";
}

function parseResourceSource(sourceBindingJson: string) {
    const parsed = readTeamCredentialSourceBinding(sourceBindingJson);
    return parsed.success ? parsed.data : null;
}

export async function prepareTeamCredentialRecipientMaterialInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        teamId: string;
        resourceId: string;
        sourceMemberKey: string;
        cursor: string | null;
        authentication?: TeamOperationAuthenticationContext;
    }>,
) {
    const resource = await tx.teamCredentialResource.findUnique({
        where: { id: input.resourceId },
        select: {
            id: true, teamId: true, custodianAccountId: true, enabled: true, revision: true, sourceBindingJson: true,
            directSourceVersionsJson: true,
        },
    });
    if (!resource || resource.teamId !== input.teamId) return { ok: false as const, reason: "resource_not_found" as const };
    if (resource.custodianAccountId !== input.actorAccountId) return { ok: false as const, reason: await nonCustodianRefusalInTx(tx, input) };
    const qualification = await qualifyCurrentTeamCredentialSourceCustodianInTx(tx, input);
    if (!qualification.ok) return qualification;
    if (!resource.enabled) return { ok: false as const, reason: "disabled" as const };
    const source = parseResourceSource(resource.sourceBindingJson);
    if (!source) return { ok: false as const, reason: "resource_corrupt" as const };
    const sourceResolution = await resolveTeamCredentialResourceSourceInTx(tx, {
        custodianAccountId: resource.custodianAccountId,
        source,
    });
    if (sourceResolution.status !== "current") {
        return { ok: false as const, reason: sourceResolution.reason === "invalid_source_binding" ? "resource_corrupt" as const : "source_changed" as const };
    }
    const sourceCurrentness = await resolveTeamCredentialSourceMemberCurrentnessInTx(tx, {
        deliveryMode: 'direct',
        custodianAccountId: resource.custodianAccountId,
        source,
        sourceMemberKey: input.sourceMemberKey,
    });
    if (sourceCurrentness.status !== "current") {
        return { ok: false as const, reason: "source_changed" as const };
    }
    const publishedSourceVersions = parsePublishedTeamCredentialSourceVersions(resource.directSourceVersionsJson);
    if (!publishedSourceVersions) return { ok: false as const, reason: "resource_corrupt" as const };
    const storedTupleCurrent = (
        stored: Parameters<typeof isStoredTeamCredentialRecipientTupleCurrent>[0] | undefined,
        recipient: Parameters<typeof matchesTeamCredentialRecipientBinding>[1],
    ) => stored !== undefined && isStoredTeamCredentialRecipientTupleCurrent(stored, {
        publishedSourceVersion: publishedSourceVersions[input.sourceMemberKey],
        homeSourceVersion: sourceCurrentness.sourceVersion,
        recipient,
    });

    const membershipRows = await tx.teamMembership.findMany({
        where: { teamId: resource.teamId },
        orderBy: { id: "asc" },
        take: 101,
        ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
        select: {
            id: true,
            accountId: true,
            account: {
                select: { publicKey: true, encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true },
            },
        },
    });
    const page = membershipRows.slice(0, 100);
    const materials = await tx.teamCredentialRecipientMaterial.findMany({
        where: {
            resourceId: resource.id,
            sourceMemberKey: input.sourceMemberKey,
            recipientAccountId: { in: page.map(row => row.accountId) },
        },
        select: {
            recipientAccountId: true,
            sourceVersion: true,
            recipientMode: true,
            recipientContentPublicKeyFingerprint: true,
        },
    });
    const existingByRecipient = new Map(materials.map(row => [row.recipientAccountId, row]));
    const entitlements = await resolveTeamCredentialEntitlementsInTx(tx, {
        resourceId: resource.id, accountIds: page.map(row => row.accountId),
    });
    const recipients = [];
    for (const row of page) {
        const entitlement = entitlements.get(row.accountId)!;
        if (!entitlement.ok || !entitlement.mayReceiveDirect) continue;
        const encryption = deriveAccountEncryptionCurrentnessFromRow(row.account);
        if (encryption.status !== "ready") continue;
        recipients.push({
            recipientAccountId: row.accountId,
            recipientMode: encryption.currentness.encryptionMode,
            recipientContentPublicKeyFingerprint: encryption.currentness.contentPublicKeyFingerprint,
            recipientContentPublicKey: encryption.currentness.contentPublicKey === null
                ? null
                : Buffer.from(encryption.currentness.contentPublicKey).toString("base64"),
            expectedStoredSourceVersion: existingByRecipient.get(row.accountId)?.sourceVersion ?? null,
            // The missing/stale census half (child 06 L10D-R13): the source
            // daemon skips a recipient whose tuple is already current for the
            // version it would produce, instead of re-sealing the audience.
            storedTupleCurrent: storedTupleCurrent(existingByRecipient.get(row.accountId), encryption.currentness),
        });
    }
    return {
        ok: true as const,
        teamId: resource.teamId,
        resourceId: resource.id,
        resourceRevision: resource.revision,
        source,
        sourceMember: sourceCurrentness.sourceMember,
        sourceCredentialIncarnation: sourceCurrentness.sourceCredentialIncarnation,
        publishedSourceVersion: publishedSourceVersions[input.sourceMemberKey] ?? null,
        recipients,
        nextCursor: membershipRows.length > 100 ? page.at(-1)?.id ?? null : null,
    };
}

/** Withdraw a failed source snapshot without erasing a replacement or another Pool member. */
export async function withdrawTeamCredentialRecipientMaterialInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        teamId: string;
        resourceId: string;
        sourceMemberKey: string;
        expectedResourceRevision: number;
        expectedPublishedSourceVersion: string;
        authentication?: TeamOperationAuthenticationContext;
    }>,
) {
    const resource = await admitTeamCredentialWithdrawalInTx(tx, input);
    if (!resource || resource.teamId !== input.teamId) return { ok: false as const, reason: 'resource_not_found' as const };
    if (resource.custodianAccountId !== input.actorAccountId) return { ok: false as const, reason: await nonCustodianRefusalInTx(tx, input) };
    const qualification = await qualifyCurrentTeamCredentialSourceCustodianInTx(tx, input);
    if (!qualification.ok) return qualification;
    if (resource.revision !== input.expectedResourceRevision) return { ok: false as const, reason: 'resource_changed' as const };
    const published = parsePublishedTeamCredentialSourceVersions(resource.directSourceVersionsJson);
    if (!published) return { ok: false as const, reason: 'resource_corrupt' as const };
    if (published[input.sourceMemberKey] === undefined) return { ok: true as const, changed: false };
    if (published[input.sourceMemberKey] !== input.expectedPublishedSourceVersion) {
        return { ok: false as const, reason: 'source_changed' as const };
    }
    delete published[input.sourceMemberKey];
    const updated = await tx.teamCredentialResource.updateMany({
        where: { id: resource.id, revision: resource.revision, directSourceVersionsJson: resource.directSourceVersionsJson },
        data: { directSourceVersionsJson: JSON.stringify(published) },
    });
    if (updated.count !== 1) return { ok: false as const, reason: 'source_changed' as const };
    await tx.teamCredentialRecipientMaterial.deleteMany({
        where: { resourceId: resource.id, sourceMemberKey: input.sourceMemberKey, sourceVersion: input.expectedPublishedSourceVersion },
    });
    return { ok: true as const, changed: true };
}

/** Assemble stored material from the caller's admitted source and recipient binding. */
async function readAdmittedTeamCredentialRecipientTupleInTx(
    tx: Tx,
    input: Readonly<{
        resourceId: string;
        recipientAccountId: string;
        sourceMemberKey: string;
        expectedSourceVersion: string | null;
        recipientMode: RecipientMode;
        expectedRecipientContentPublicKeyFingerprint: string | null;
    }>,
): Promise<TeamCredentialRecipientMaterialReadResult> {
    const row = await tx.teamCredentialRecipientMaterial.findUnique({
        where: {
            resourceId_recipientAccountId_sourceMemberKey: {
                resourceId: input.resourceId,
                recipientAccountId: input.recipientAccountId,
                sourceMemberKey: input.sourceMemberKey,
            },
        },
        select: {
            resourceId: true,
            sourceMemberKey: true,
            sourceVersion: true,
            recipientMode: true,
            recipientContentPublicKeyFingerprint: true,
            storedMaterial: true,
        },
    });
    if (!row) return { ok: false, reason: "preparing" };
    if (row.sourceVersion !== input.expectedSourceVersion) {
        return { ok: false, reason: "source_changed" };
    }
    if (row.recipientMode !== input.recipientMode) return { ok: false, reason: "recipient_mode_mismatch" };
    if (row.recipientContentPublicKeyFingerprint !== input.expectedRecipientContentPublicKeyFingerprint) {
        return { ok: false, reason: "recipient_mode_mismatch" };
    }
    const stored = decodeTeamCredentialRecipientMaterial(input, row.storedMaterial);
    if (!stored || !isModeCompatible(input.recipientMode, stored)) return { ok: false, reason: "resource_corrupt" };
    return {
        ok: true,
        resourceId: row.resourceId,
        sourceMemberKey: row.sourceMemberKey,
        sourceVersion: row.sourceVersion,
        recipientMode: input.recipientMode,
        stored,
    };
}

export type CurrentTeamCredentialRecipientMaterialResult =
    | Readonly<{
        ok: true;
        admittedResource: NonNullable<Extract<TeamCredentialDirectMaterialMineResponseV1, { status: "ready" }>["admittedResource"]>;
        resourceId: string;
        resourceRevision: number;
        sourceMemberKey: string;
        sourceVersion: string;
        recipientMode: RecipientMode;
        stored: TeamCredentialDirectMaterialStoredV1;
        recipientContentPublicKeyFingerprint: string | null;
    }>
    | Readonly<{ ok: false; outcome: "unavailable"; reason: "access_removed" | "disabled" | "preparing" | "source_changed" | "recipient_binding_changed" | "resource_corrupt" | "team_seat_required" }>
    | Readonly<{ ok: false; outcome: "operation_error"; error: "team_authentication_required" | "team_authentication_policy_unavailable"
        | "plugin_declaration_not_found" | "team_context_required" | "team_visibility_required" }>;

export async function readCurrentTeamCredentialRecipientMaterialInTx(
    tx: Tx,
    input: TeamCredentialDirectMaterialUseV1 & Readonly<{
        teamId: string;
        recipientAccountId: string;
        consumer: Readonly<
            | { kind: "session"; sessionId: string }
            | (ExecutionRunCredentialContext & { kind: "execution_run"; parentSessionId: string | null })
            | { kind: "platform_operation"; operationId: string }
            | TeamCredentialActionOperationConsumerV1
        >;
        /** The verified executing installation; its owning Account's declaration admits the Action. */
        actionAdmission?: Readonly<{ rootActionId: string; machineId: string; installationId: string; declarationAccountId: string;
            admittedReviewedChildActionId?: string;
            /** From `readTeamCredentialActionDeclaration`, read before this transaction's Account lock. */
            preparedDeclaration: CurrentPluginDeclarationV1 | null }>;
        sessionAuthentication: SessionAccessAuthentication;
        authentication: TeamOperationAuthenticationContext;
    }>,
): Promise<CurrentTeamCredentialRecipientMaterialResult> {
    const resourceIdentity = await tx.teamCredentialResource.findUnique({
        where: { id: input.resourceId }, select: { custodianAccountId: true },
    });
    const admissionSessionId = input.consumer.kind === "session" ? input.consumer.sessionId
        : input.consumer.kind === "execution_run" ? input.consumer.parentSessionId : null;
    const declarationAccountId = input.consumer.kind === "action_operation" ? input.actionAdmission?.declarationAccountId : undefined;
    const admissionAudience = await readSessionAccountCursorAudienceInTx(tx, admissionSessionId ? [admissionSessionId] : [],
        [input.recipientAccountId, ...(resourceIdentity ? [resourceIdentity.custodianAccountId] : []),
            ...(declarationAccountId ? [declarationAccountId] : [])]);
    await acquireAccountChangePublicationLocksInTx(tx, admissionAudience.accountIds, { includeSingleAccount: true });
    const resource = await tx.teamCredentialResource.findUnique({
        where: { id: input.resourceId },
        select: { teamId: true, custodianAccountId: true, displayName: true, enabled: true, revision: true, sourceBindingJson: true, directSourceVersionsJson: true },
    });
    if (!resource || resource.teamId !== input.teamId) return { ok: false as const, outcome: "unavailable" as const, reason: "access_removed" as const };
    if (resource.custodianAccountId !== resourceIdentity?.custodianAccountId) {
        throw new TransactionReplayRequiredError("transaction-account-audience-changed");
    }
    const actor = await resolveTeamActorContextInTx(tx, {
        teamId: resource.teamId,
        actorAccountId: input.recipientAccountId,
    });
    // Only a current Team member can be entitled; nobody else learns resource state.
    if (!actor?.teamCapabilities.viewTeam) {
        return { ok: false as const, outcome: "unavailable" as const, reason: "access_removed" as const };
    }
    // Qualify the Team operation before evaluating Session-derived access. A
    // restricted Team credential that is otherwise Session-visible must return
    // the canonical authentication result, rather than collapsing missing
    // credential evidence into a generic access-removal projection.
    const qualification = await qualifyTeamCredentialOperationInTx(tx, actor, input.authentication);
    if (!qualification.ok) return { ok: false as const, outcome: "operation_error" as const, error: qualification.error };
    if (!resource.enabled) return { ok: false as const, outcome: "unavailable" as const, reason: "disabled" as const };
    // A Session reads through its accepted witness. A Run uses its attested
    // selection with the Session context supplied by the currentness resolver.
    // This request's credential qualified for this Team above, in this
    // transaction, so the binding admission does not qualify it again.
    const admitted = await admitTeamCredentialOperationBindingInTx(tx, {
        qualifiedAtAdmission: true,
        consumer: input.consumer.kind === "session"
            ? input.consumer
            : input.consumer.kind !== "execution_run"
                ? { kind: input.consumer.kind, resourceId: input.resourceId }
                : { ...input.consumer, resourceId: input.resourceId },
        accountId: input.recipientAccountId,
        slot: input.slot,
        deliveryMode: "direct",
        authentication: input.sessionAuthentication,
    });
    if (!admitted.ok) {
        if (admitted.reason === "team_context_required" || admitted.reason === "team_visibility_required") {
            return { ok: false, outcome: "operation_error", error: admitted.reason };
        }
        return { ok: false, outcome: "unavailable", reason: "access_removed" };
    }
    if (admitted.binding.resourceId !== input.resourceId) {
        return { ok: false as const, outcome: "unavailable" as const, reason: "access_removed" as const };
    }
    if (input.consumer.kind === 'action_operation') {
        if (!input.actionAdmission) return { ok: false, outcome: 'unavailable', reason: 'access_removed' };
        // The requester was admitted above; the declaration is the executing installation owner's.
        const declared = await admitTeamCredentialDirectActionDeclarationInTx(tx, {
            accountId: input.actionAdmission.declarationAccountId, machineId: input.actionAdmission.machineId,
            machineInstallationId: input.actionAdmission.installationId,
            rootActionId: input.actionAdmission.rootActionId, pluginVersion: input.consumer.pluginVersion,
            consumer: input.consumer, source: admitted.sourceBinding,
            admittedReviewedChildActionId: input.actionAdmission.admittedReviewedChildActionId,
            preparedDeclaration: input.actionAdmission.preparedDeclaration,
        });
        if (!declared.ok) {
            return declared.reason === 'plugin_declaration_not_found'
                ? { ok: false, outcome: 'operation_error', error: declared.reason }
                : { ok: false, outcome: 'unavailable', reason: 'access_removed' };
        }
    }
    if (admitted.binding.resourceRevision !== resource.revision) {
        return { ok: false as const, outcome: "unavailable" as const, reason: "source_changed" as const };
    }
    const sourceMemberKey = "sourceMemberKey" in input
        ? input.sourceMemberKey
        : computeTeamCredentialSourceMemberKeyV1({
            kind: "connected_account",
            service: input.disclosedMember.service,
            connectedAccountId: input.disclosedMember.accountId,
        });
    const sourceCurrentness = projectTeamCredentialDirectSourceCurrentnesses(admitted.sourceBinding, admitted.source)
        .find(member => computeTeamCredentialSourceMemberKeyV1(member.sourceMember) === sourceMemberKey);
    if (!sourceCurrentness) {
        return { ok: false as const, outcome: "unavailable" as const, reason: "source_changed" as const };
    }
    const publishedSourceVersions = parsePublishedTeamCredentialSourceVersions(resource.directSourceVersionsJson);
    if (!publishedSourceVersions) return { ok: false as const, outcome: "unavailable" as const, reason: "resource_corrupt" as const };
    const publishedSourceVersion = publishedSourceVersions[sourceMemberKey] ?? null;
    if (sourceCurrentness.sourceVersion !== null
        && (publishedSourceVersion === null || !matchesTeamCredentialSourceVersionBasisV1(publishedSourceVersion, sourceCurrentness.sourceVersion))) {
        return { ok: false as const, outcome: "unavailable" as const, reason: "source_changed" as const };
    }
    const recipient = await tx.account.findUnique({
        where: { id: input.recipientAccountId },
        select: { publicKey: true, encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true },
    });
    if (!recipient) return { ok: false as const, outcome: "unavailable" as const, reason: "resource_corrupt" as const };
    const currentness = deriveAccountEncryptionCurrentnessFromRow(recipient);
    if (currentness.status !== "ready") return { ok: false as const, outcome: "unavailable" as const, reason: "recipient_binding_changed" as const };
    const material = await readAdmittedTeamCredentialRecipientTupleInTx(tx, {
        resourceId: input.resourceId,
        recipientAccountId: input.recipientAccountId,
        sourceMemberKey,
        expectedSourceVersion: publishedSourceVersion,
        recipientMode: currentness.currentness.encryptionMode,
        expectedRecipientContentPublicKeyFingerprint: currentness.currentness.contentPublicKeyFingerprint,
    });
    if (!material.ok) {
        // Stored recipient binding mismatches share this boundary's vocabulary.
        return {
            ok: false as const,
            outcome: "unavailable" as const,
            reason: material.reason === "recipient_mode_mismatch" ? "recipient_binding_changed" as const : material.reason,
        };
    }
    const displayName = readTeamCredentialResourceDisplayNameStored(resource.displayName);
    if (!displayName) return { ok: false as const, outcome: "unavailable" as const, reason: "resource_corrupt" as const };
    await recordTeamCredentialDirectDeliveryActivityInTx(tx, {
        teamId: resource.teamId,
        resourceId: input.resourceId,
        recipientAccountId: input.recipientAccountId,
        subjectDisplayName: displayName,
    });
    return {
        ok: true as const,
        admittedResource: { teamId: resource.teamId },
        resourceId: material.resourceId,
        resourceRevision: resource.revision,
        sourceMemberKey: material.sourceMemberKey,
        sourceVersion: material.sourceVersion,
        recipientMode: material.recipientMode,
        stored: material.stored,
        recipientContentPublicKeyFingerprint: currentness.currentness.contentPublicKeyFingerprint,
    };
}

export type TeamCredentialRecipientMaterialBatchItemInput = Readonly<{
    recipientAccountId: string;
    sourceMemberKey: string;
    sourceVersion: string;
    recipientMode: RecipientMode;
    recipientContentPublicKeyFingerprint: string | null;
    stored: unknown;
    expectedResourceRevision: number;
    expectedStoredSourceVersion: string | null;
    expectedPublishedSourceVersion: string | null;
}>;

export type TeamCredentialRecipientMaterialBatchUpsertResult =
    | Readonly<{ ok: true; results: readonly TeamCredentialRecipientMaterialUpsertResult[]; changedAnyTuple: boolean }>
    | Readonly<{ ok: false; error: "resource_not_found" | "team_authentication_required" | "team_authentication_policy_unavailable" }>;

/**
 * Batch form of {@link upsertTeamCredentialRecipientMaterialInTx}. Acquires
 * complete Account admission, Team lock, custodian qualification, recipient
 * entitlements, Account encryption bindings, source-member currentness, and
 * existing material tuples once per batch instead of repeating them per item.
 */
export async function upsertTeamCredentialRecipientMaterialsBatchInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        teamId: string;
        resourceId: string;
        items: readonly TeamCredentialRecipientMaterialBatchItemInput[];
        authentication?: TeamOperationAuthenticationContext;
    }>,
): Promise<TeamCredentialRecipientMaterialBatchUpsertResult> {
    const identity = await tx.teamCredentialResource.findUnique({
        where: { id: input.resourceId },
        select: { teamId: true },
    });
    if (!identity || identity.teamId !== input.teamId) {
        return { ok: false, error: "resource_not_found" };
    }
    const distinctRecipientIds = [...new Set(input.items.map(item => item.recipientAccountId))];
    const recheckAdmission = await acquireTeamMutationAccountAdmissionInTx(tx, {
        teamId: identity.teamId,
        accountIds: [input.actorAccountId, ...distinctRecipientIds],
    });
    if (input.items.length === 0) {
        return { ok: true, results: [], changedAnyTuple: false };
    }
    await acquireTeamMutationLockInTx(tx, identity.teamId);
    await recheckAdmission();

    const resource = await tx.teamCredentialResource.findUnique({
        where: { id: input.resourceId },
        select: {
            ...TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT,
            sourceBindingJson: true,
            directSourceVersionsJson: true,
        },
    });
    if (!resource) return { ok: false, error: "resource_not_found" };
    if (resource.teamId !== identity.teamId) {
        throw new TransactionReplayRequiredError("transaction-account-audience-changed");
    }
    if (resource.custodianAccountId !== input.actorAccountId) {
        return {
            ok: true,
            results: input.items.map(() => ({ ok: false as const, reason: "source_owner_required" as const })),
            changedAnyTuple: false,
        };
    }
    const qualification = await qualifyCurrentTeamCredentialSourceCustodianInTx(tx, {
        teamId: resource.teamId,
        actorAccountId: input.actorAccountId,
        authentication: input.authentication,
    });
    if (!qualification.ok) {
        if (qualification.reason === "team_authentication_required"
            || qualification.reason === "team_authentication_policy_unavailable") {
            return { ok: false, error: qualification.reason };
        }
        return {
            ok: true,
            results: input.items.map(() => ({ ok: false as const, reason: qualification.reason })),
            changedAnyTuple: false,
        };
    }
    if (!resource.enabled) {
        return {
            ok: true,
            results: input.items.map(() => ({ ok: false as const, reason: "disabled" as const })),
            changedAnyTuple: false,
        };
    }

    const matchingRevisionRecipientIds = [...new Set(
        input.items.filter(item => item.expectedResourceRevision === resource.revision).map(item => item.recipientAccountId),
    )];
    const entitlements = matchingRevisionRecipientIds.length === 0
        ? new Map<string, Awaited<ReturnType<typeof resolveTeamCredentialEntitlementInTx>>>()
        : await resolveTeamCredentialEntitlementsForResourceInTx(tx, {
            resource,
            accountIds: matchingRevisionRecipientIds,
        });
    const entitledRecipientIds = matchingRevisionRecipientIds.filter(accountId => {
        const entitlement = entitlements.get(accountId);
        return entitlement?.ok === true && entitlement.mayReceiveDirect;
    });
    const recipientAccountsById = new Map<string, Readonly<{
        id: string;
        publicKey: string | null;
        encryptionMode: string;
        contentPublicKey: Uint8Array | null;
        contentPublicKeySig: Uint8Array | null;
    }>>();
    for (const chunk of portableQueryChunks({ values: entitledRecipientIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const accounts = await tx.account.findMany({
            where: { id: { in: [...chunk] } },
            select: { id: true, publicKey: true, encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true },
        });
        for (const account of accounts) recipientAccountsById.set(account.id, account);
    }

    const source = parseResourceSource(resource.sourceBindingJson);
    const parsedPublishedSourceVersions = parsePublishedTeamCredentialSourceVersions(resource.directSourceVersionsJson);
    const currentPublishedSourceVersions = parsedPublishedSourceVersions ? { ...parsedPublishedSourceVersions } : null;
    let currentDirectSourceVersionsJson = resource.directSourceVersionsJson;

    const distinctSourceMemberKeys = [...new Set(
        input.items
            .filter(item => item.expectedResourceRevision === resource.revision && recipientAccountsById.has(item.recipientAccountId))
            .map(item => item.sourceMemberKey),
    )];
    const sourceCurrentnessByKey = new Map<string, Awaited<ReturnType<typeof resolveTeamCredentialSourceMemberCurrentnessInTx>>>();
    if (source !== null) {
        for (const sourceMemberKey of distinctSourceMemberKeys) {
            sourceCurrentnessByKey.set(sourceMemberKey, await resolveTeamCredentialSourceMemberCurrentnessInTx(tx, {
                deliveryMode: "direct",
                custodianAccountId: resource.custodianAccountId,
                source,
                sourceMemberKey,
            }));
        }
    }

    type ExistingMaterialRow = {
        sourceVersion: string;
        recipientMode: string;
        recipientContentPublicKeyFingerprint: string | null;
    };
    const existingByTupleKey = new Map<string, ExistingMaterialRow>();
    if (entitledRecipientIds.length > 0 && distinctSourceMemberKeys.length > 0) {
        const fixedBindings = distinctSourceMemberKeys.length + 2;
        for (const chunk of portableQueryChunks({ values: entitledRecipientIds, bindingsPerValue: 1, fixedBindings })) {
            const existingRows = await tx.teamCredentialRecipientMaterial.findMany({
                where: {
                    resourceId: resource.id,
                    recipientAccountId: { in: [...chunk] },
                    sourceMemberKey: { in: distinctSourceMemberKeys },
                },
                select: {
                    recipientAccountId: true,
                    sourceMemberKey: true,
                    sourceVersion: true,
                    recipientMode: true,
                    recipientContentPublicKeyFingerprint: true,
                },
            });
            for (const row of existingRows) {
                existingByTupleKey.set(`${row.recipientAccountId}\u0000${row.sourceMemberKey}`, {
                    sourceVersion: row.sourceVersion,
                    recipientMode: row.recipientMode,
                    recipientContentPublicKeyFingerprint: row.recipientContentPublicKeyFingerprint,
                });
            }
        }
    }

    type PendingCreate = {
        resourceId: string;
        recipientAccountId: string;
        sourceMemberKey: string;
        sourceVersion: string;
        recipientMode: RecipientMode;
        recipientContentPublicKeyFingerprint: string | null;
        storedMaterial: Uint8Array<ArrayBuffer>;
    };
    const pendingCreates: PendingCreate[] = [];
    const pendingCreateKeys = new Set<string>();
    const flushPendingCreates = async () => {
        if (pendingCreates.length === 0) return;
        const batch = pendingCreates.splice(0, pendingCreates.length);
        pendingCreateKeys.clear();
        for (const chunk of portableQueryChunks({ values: batch, bindingsPerValue: 7 })) {
            await tx.teamCredentialRecipientMaterial.createMany({ data: [...chunk] });
        }
    };

    const results: TeamCredentialRecipientMaterialUpsertResult[] = [];
    let changedAnyTuple = false;

    for (const item of input.items) {
        if (resource.revision !== item.expectedResourceRevision) {
            results.push({ ok: false, reason: "resource_changed" });
            continue;
        }
        const entitlement = entitlements.get(item.recipientAccountId);
        if (!entitlement?.ok || !entitlement.mayReceiveDirect) {
            results.push({
                ok: false,
                reason: entitlement && !entitlement.ok && entitlement.reason === "team_seat_required"
                    ? entitlement.reason
                    : "access_removed",
            });
            continue;
        }
        const recipient = recipientAccountsById.get(item.recipientAccountId);
        if (!recipient) {
            results.push({ ok: false, reason: "resource_corrupt" });
            continue;
        }
        const recipientCurrentness = deriveAccountEncryptionCurrentnessFromRow(recipient);
        if (recipientCurrentness.status !== "ready"
            || recipientCurrentness.currentness.encryptionMode !== item.recipientMode) {
            results.push({ ok: false, reason: "recipient_binding_changed" });
            continue;
        }
        let stored: TeamCredentialDirectMaterialStoredV1;
        try {
            parseTeamCredentialSourceVersionV1(item.sourceVersion);
            stored = parseTeamCredentialDirectMaterialStoredV1(item.stored);
        } catch {
            results.push({ ok: false, reason: "invalid_material" });
            continue;
        }
        if (!isModeCompatible(item.recipientMode, stored)) {
            results.push({ ok: false, reason: "invalid_material" });
            continue;
        }
        if (!source) {
            results.push({ ok: false, reason: "resource_corrupt" });
            continue;
        }
        const sourceCurrentness = sourceCurrentnessByKey.get(item.sourceMemberKey);
        if (!sourceCurrentness
            || sourceCurrentness.status !== "current"
            || (stored.t === "plain"
                && computeTeamCredentialSourceMemberKeyV1(stored.v.sourceMember) !== item.sourceMemberKey)) {
            results.push({ ok: false, reason: "source_changed" });
            continue;
        }
        if (sourceCurrentness.sourceVersion !== null
            && !matchesTeamCredentialSourceVersionBasisV1(item.sourceVersion, sourceCurrentness.sourceVersion)) {
            results.push({ ok: false, reason: "source_changed" });
            continue;
        }
        if (!currentPublishedSourceVersions) {
            results.push({ ok: false, reason: "resource_corrupt" });
            continue;
        }
        const publishedSourceVersion = currentPublishedSourceVersions[item.sourceMemberKey] ?? null;
        const advancesPublication = publishedSourceVersion !== item.sourceVersion;
        if (advancesPublication && publishedSourceVersion !== item.expectedPublishedSourceVersion) {
            results.push({ ok: false, reason: "source_changed" });
            continue;
        }
        if (item.recipientMode === "plain" && item.recipientContentPublicKeyFingerprint !== null) {
            results.push({ ok: false, reason: "invalid_material" });
            continue;
        }
        if (item.recipientMode === "e2ee" && (
            !item.recipientContentPublicKeyFingerprint
            || item.recipientContentPublicKeyFingerprint !== recipientCurrentness.currentness.contentPublicKeyFingerprint
        )) {
            results.push({ ok: false, reason: "recipient_binding_changed" });
            continue;
        }
        if (stored.t === "plain" && (
            stored.v.homeServerIdentityId.length === 0
            || stored.v.teamId !== resource.teamId
            || stored.v.resourceId !== input.resourceId
            || stored.v.resourceRevision !== resource.revision
            || stored.v.recipientAccountId !== item.recipientAccountId
            || stored.v.sourceVersion !== item.sourceVersion
            || computeTeamCredentialSourceMemberKeyV1(stored.v.sourceMember) !== item.sourceMemberKey
        )) {
            results.push({ ok: false, reason: "invalid_material" });
            continue;
        }
        const tupleKey = `${item.recipientAccountId}\u0000${item.sourceMemberKey}`;
        const existing = existingByTupleKey.get(tupleKey);
        if ((existing?.sourceVersion ?? null) !== item.expectedStoredSourceVersion) {
            results.push({ ok: false, reason: "source_changed" });
            continue;
        }
        if (existing
            && !advancesPublication
            && existing.sourceVersion === item.sourceVersion
            && existing.recipientMode === item.recipientMode
            && existing.recipientContentPublicKeyFingerprint === item.recipientContentPublicKeyFingerprint) {
            results.push({
                ok: true,
                resourceId: input.resourceId,
                recipientAccountId: item.recipientAccountId,
                sourceMemberKey: item.sourceMemberKey,
                sourceVersion: item.sourceVersion,
                changed: false,
            });
            continue;
        }
        if (advancesPublication) {
            const nextPublished = {
                ...currentPublishedSourceVersions,
                [item.sourceMemberKey]: item.sourceVersion,
            };
            const nextPublishedSourceVersions = JSON.stringify(nextPublished);
            const published = await tx.teamCredentialResource.updateMany({
                where: {
                    id: resource.id,
                    revision: resource.revision,
                    directSourceVersionsJson: currentDirectSourceVersionsJson,
                },
                data: { directSourceVersionsJson: nextPublishedSourceVersions },
            });
            if (published.count !== 1) {
                results.push({ ok: false, reason: "source_changed" });
                continue;
            }
            currentPublishedSourceVersions[item.sourceMemberKey] = item.sourceVersion;
            currentDirectSourceVersionsJson = nextPublishedSourceVersions;
        }
        const storedMaterial = encodeTeamCredentialRecipientMaterial({
            resourceId: input.resourceId,
            recipientAccountId: item.recipientAccountId,
            sourceMemberKey: item.sourceMemberKey,
        }, stored);
        if (existing) {
            if (pendingCreateKeys.has(tupleKey)) {
                await flushPendingCreates();
            }
            const updated = await tx.teamCredentialRecipientMaterial.updateMany({
                where: {
                    resourceId: input.resourceId,
                    recipientAccountId: item.recipientAccountId,
                    sourceMemberKey: item.sourceMemberKey,
                    sourceVersion: item.expectedStoredSourceVersion!,
                },
                data: {
                    sourceVersion: item.sourceVersion,
                    recipientMode: item.recipientMode,
                    recipientContentPublicKeyFingerprint: item.recipientContentPublicKeyFingerprint,
                    storedMaterial,
                },
            });
            if (updated.count !== 1) {
                results.push({ ok: false, reason: "source_changed" });
                continue;
            }
        } else {
            pendingCreates.push({
                resourceId: input.resourceId,
                recipientAccountId: item.recipientAccountId,
                sourceMemberKey: item.sourceMemberKey,
                sourceVersion: item.sourceVersion,
                recipientMode: item.recipientMode,
                recipientContentPublicKeyFingerprint: item.recipientContentPublicKeyFingerprint,
                storedMaterial,
            });
            pendingCreateKeys.add(tupleKey);
        }
        existingByTupleKey.set(tupleKey, {
            sourceVersion: item.sourceVersion,
            recipientMode: item.recipientMode,
            recipientContentPublicKeyFingerprint: item.recipientContentPublicKeyFingerprint,
        });
        changedAnyTuple = true;
        results.push({
            ok: true,
            resourceId: input.resourceId,
            recipientAccountId: item.recipientAccountId,
            sourceMemberKey: item.sourceMemberKey,
            sourceVersion: item.sourceVersion,
            changed: true,
        });
    }
    await flushPendingCreates();
    return { ok: true, results, changedAnyTuple };
}

/**
 * The source custodian is the only writer. The recipient grant is checked in
 * the same transaction, so a final revoke cannot race an upload into a usable
 * row. This is a projection upsert; it never creates source-owned credential,
 * Pool, Provider Connection, or Saved Secret records.
 */
export async function upsertTeamCredentialRecipientMaterialInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        resourceId: string;
        recipientAccountId: string;
        sourceMemberKey: string;
        sourceVersion: string;
        recipientMode: RecipientMode;
        recipientContentPublicKeyFingerprint: string | null;
        stored: unknown;
        expectedResourceRevision: number;
        expectedStoredSourceVersion: string | null;
        expectedPublishedSourceVersion: string | null;
        authentication?: TeamOperationAuthenticationContext;
    }>,
): Promise<TeamCredentialRecipientMaterialUpsertResult> {
    const identity = await tx.teamCredentialResource.findUnique({
        where: { id: input.resourceId },
        select: { teamId: true },
    });
    if (!identity) return { ok: false, reason: "resource_not_found" };
    const recheckAdmission = await acquireTeamMutationAccountAdmissionInTx(tx, { teamId: identity.teamId, accountIds: [input.actorAccountId, input.recipientAccountId] });
    await acquireTeamMutationLockInTx(tx, identity.teamId);
    await recheckAdmission();
    const resource = await tx.teamCredentialResource.findUnique({
        where: { id: input.resourceId },
        select: { id: true, teamId: true, custodianAccountId: true, enabled: true, revision: true, sourceBindingJson: true, directSourceVersionsJson: true },
    });
    if (!resource) return { ok: false, reason: "resource_not_found" };
    if (resource.teamId !== identity.teamId) throw new TransactionReplayRequiredError("transaction-account-audience-changed");
    if (resource.custodianAccountId !== input.actorAccountId) return { ok: false, reason: "source_owner_required" };
    const qualification = await qualifyCurrentTeamCredentialSourceCustodianInTx(tx, {
        teamId: resource.teamId,
        actorAccountId: input.actorAccountId,
        authentication: input.authentication,
    });
    if (!qualification.ok) return qualification;
    if (!resource.enabled) return { ok: false, reason: "disabled" };
    if (resource.revision !== input.expectedResourceRevision) return { ok: false, reason: "resource_changed" };
    const entitlement = await resolveTeamCredentialEntitlementInTx(tx, {
        resourceId: input.resourceId,
        accountId: input.recipientAccountId,
    });
    if (!entitlement.ok || !entitlement.mayReceiveDirect) return { ok: false,
        reason: !entitlement.ok && entitlement.reason === 'team_seat_required' ? entitlement.reason : 'access_removed' };
    const recipient = await tx.account.findUnique({
        where: { id: input.recipientAccountId },
        select: { publicKey: true, encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true },
    });
    if (!recipient) return { ok: false, reason: "resource_corrupt" };
    const recipientCurrentness = deriveAccountEncryptionCurrentnessFromRow(recipient);
    if (recipientCurrentness.status !== "ready") return { ok: false, reason: "recipient_binding_changed" };
    if (recipientCurrentness.currentness.encryptionMode !== input.recipientMode) {
        return { ok: false, reason: "recipient_binding_changed" };
    }
    let stored: TeamCredentialDirectMaterialStoredV1;
    try {
        parseTeamCredentialSourceVersionV1(input.sourceVersion);
        stored = parseTeamCredentialDirectMaterialStoredV1(input.stored);
    } catch {
        return { ok: false, reason: "invalid_material" };
    }
    if (!isModeCompatible(input.recipientMode, stored)) return { ok: false, reason: "invalid_material" };
    const source = parseResourceSource(resource.sourceBindingJson);
    if (!source) return { ok: false, reason: "resource_corrupt" };
    const sourceCurrentness = await resolveTeamCredentialSourceMemberCurrentnessInTx(tx, {
        deliveryMode: 'direct',
        custodianAccountId: resource.custodianAccountId,
        source,
        sourceMemberKey: input.sourceMemberKey,
    });
    if (sourceCurrentness.status !== "current"
        || (stored.t === "plain"
        && computeTeamCredentialSourceMemberKeyV1(stored.v.sourceMember) !== input.sourceMemberKey)) {
        return { ok: false, reason: "source_changed" };
    }
    if (sourceCurrentness.sourceVersion !== null
        && !matchesTeamCredentialSourceVersionBasisV1(input.sourceVersion, sourceCurrentness.sourceVersion)) {
        return { ok: false, reason: "source_changed" };
    }
    const publishedSourceVersions = parsePublishedTeamCredentialSourceVersions(resource.directSourceVersionsJson);
    if (!publishedSourceVersions) return { ok: false, reason: "resource_corrupt" };
    const publishedSourceVersion = publishedSourceVersions[input.sourceMemberKey] ?? null;
    const advancesPublication = publishedSourceVersion !== input.sourceVersion;
    if (advancesPublication && publishedSourceVersion !== input.expectedPublishedSourceVersion) {
        return { ok: false, reason: "source_changed" };
    }
    if (input.recipientMode === "plain" && input.recipientContentPublicKeyFingerprint !== null) {
        return { ok: false, reason: "invalid_material" };
    }
    if (input.recipientMode === "e2ee" && (
        !input.recipientContentPublicKeyFingerprint
        || input.recipientContentPublicKeyFingerprint !== recipientCurrentness.currentness.contentPublicKeyFingerprint
    )) {
        return { ok: false, reason: "recipient_binding_changed" };
    }
    // Plain bytes are inspectable by the Home, so reject a tuple whose inner
    // binding disagrees with the authenticated resource/recipient/upload key.
    // E2EE bytes remain opaque to the Home and are checked again by the
    // recipient opener before disclosure.
    if (stored.t === "plain" && (
        stored.v.homeServerIdentityId.length === 0
        || stored.v.teamId !== resource.teamId
        || stored.v.resourceId !== input.resourceId
        || stored.v.resourceRevision !== resource.revision
        || stored.v.recipientAccountId !== input.recipientAccountId
        || stored.v.sourceVersion !== input.sourceVersion
        || computeTeamCredentialSourceMemberKeyV1(stored.v.sourceMember) !== input.sourceMemberKey
    )) {
        return { ok: false, reason: "invalid_material" };
    }
    const existing = await tx.teamCredentialRecipientMaterial.findUnique({
        where: { resourceId_recipientAccountId_sourceMemberKey: {
            resourceId: input.resourceId,
            recipientAccountId: input.recipientAccountId,
            sourceMemberKey: input.sourceMemberKey,
        } },
        select: { sourceVersion: true, recipientMode: true, recipientContentPublicKeyFingerprint: true },
    });
    if ((existing?.sourceVersion ?? null) !== input.expectedStoredSourceVersion) {
        return { ok: false, reason: "source_changed" };
    }
    // Child 06 row invariant (:372): an upsert of the same logical tuple is
    // idempotent. E2EE sealing makes fresh bytes for an unchanged tuple, so
    // the tuple — source member, source version and recipient binding — is
    // what is compared, and an unchanged one is neither rewritten nor
    // reported as a change the Team must be woken for.
    if (existing
        && !advancesPublication
        && existing.sourceVersion === input.sourceVersion
        && existing.recipientMode === input.recipientMode
        && existing.recipientContentPublicKeyFingerprint === input.recipientContentPublicKeyFingerprint) {
        return {
            ok: true,
            resourceId: input.resourceId,
            recipientAccountId: input.recipientAccountId,
            sourceMemberKey: input.sourceMemberKey,
            sourceVersion: input.sourceVersion,
            changed: false,
        };
    }
    // The published version is the resource-level half of this one accepted
    // tuple, so it is written only once every precondition of that tuple has
    // passed. A rejected upload that had already advanced publication would
    // strand every recipient still holding the previous version: their rows
    // stop matching the published one and the census reports them unavailable.
    if (advancesPublication) {
        const nextPublishedSourceVersions = JSON.stringify({
            ...publishedSourceVersions,
            [input.sourceMemberKey]: input.sourceVersion,
        });
        const published = await tx.teamCredentialResource.updateMany({
            where: {
                id: resource.id,
                revision: resource.revision,
                directSourceVersionsJson: resource.directSourceVersionsJson,
            },
            data: { directSourceVersionsJson: nextPublishedSourceVersions },
        });
        if (published.count !== 1) return { ok: false, reason: "source_changed" };
    }
    const storedMaterial = encodeTeamCredentialRecipientMaterial(input, stored);
    if (existing) {
        const updated = await tx.teamCredentialRecipientMaterial.updateMany({
            where: {
                resourceId: input.resourceId,
                recipientAccountId: input.recipientAccountId,
                sourceMemberKey: input.sourceMemberKey,
                sourceVersion: input.expectedStoredSourceVersion!,
            },
            data: {
                sourceVersion: input.sourceVersion,
                recipientMode: input.recipientMode,
                recipientContentPublicKeyFingerprint: input.recipientContentPublicKeyFingerprint,
                storedMaterial,
            },
        });
        if (updated.count !== 1) return { ok: false, reason: "source_changed" };
    } else {
        await tx.teamCredentialRecipientMaterial.create({ data: {
            resourceId: input.resourceId,
            recipientAccountId: input.recipientAccountId,
            sourceMemberKey: input.sourceMemberKey,
            sourceVersion: input.sourceVersion,
            recipientMode: input.recipientMode,
            recipientContentPublicKeyFingerprint: input.recipientContentPublicKeyFingerprint,
            storedMaterial,
        } });
    }
    return {
        ok: true,
        resourceId: input.resourceId,
        recipientAccountId: input.recipientAccountId,
        sourceMemberKey: input.sourceMemberKey,
        sourceVersion: input.sourceVersion,
        changed: true,
    };
}
