import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { projectTeamCredentialBrokerPersonSource } from './sourceResolution';
import {
    teamCredentialBrokerRecipientKeySelect,
    brokerPermissionWithdrawalRowSelect, readTeamCredentialBrokerPermissionForSource, readStoredTeamCredentialBrokerPermission, readTeamCredentialBrokerRecipientKey,
    removeTeamCredentialRecipientRowsInTx, writeTeamCredentialBrokerPermissionsInTx,
} from './privateBrokerRecipient';
import {
    decodeTeamCredentialRecipientMaterial,
    encodeTeamCredentialRecipientMaterial,
    teamCredentialDirectRowSourceKey,
    readPlainTeamCredentialRecipientMaterialStorageRefusal,
} from "./recipientMaterialStorage";
import type { TeamCredentialActionOperationConsumerV1 } from '@happier-dev/protocol/teams/credentials/actionOperationV1';
import { admitTeamCredentialDirectActionDeclarationInTx } from './actionDeclarationAdmission';
import type { CurrentPluginDeclarationV1 } from '@/app/plugins/availability/currentDeclaration';
import { computeTeamCredentialSourceMemberKeyV1, matchesTeamCredentialSourceVersionBasisV1, parseTeamCredentialDirectMaterialStoredV1, parseTeamCredentialSourceVersionV1, type TeamCredentialDirectMaterialConsumerV1, type TeamCredentialDirectMaterialUseV1, type TeamCredentialDirectMaterialStoredV1, type TeamCredentialDirectMaterialMineResponseV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { readTeamCredentialSourceBinding } from './sourceBindingRead';
import { type TeamCredentialPreparationOutputV1 } from '@happier-dev/protocol/teams/credentials/actionsV1';

import { TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { storageSql } from "@/storage/storageSql";
import { acquireAccountChangePublicationLocksInTx } from "@/app/changes/markAccountChanged";
import { acquireTeamMutationAccountAdmissionInTx } from "../memberships/sessionAccessEffects";
import { admitTeamCredentialWithdrawalInTx } from "./resourceWithdrawalAdmission";
import { admitTeamCredentialAccountResourceMutationInTx } from "./resourcePublication";
import { readSessionAccountCursorAudienceInTx } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import { acquireTeamMutationLockInTx, resolveTeamActorContextInTx, type TeamOperationAuthenticationContext } from "../actorContext";
import {
    TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT,
    admitAccountCredentialResourceCustodianInTx,
    resolveTeamCredentialEntitlementInTx,
    resolveTeamCredentialEntitlementsForResourceInTx,
    resolveTeamCredentialEntitlementsInTx,
} from "./resourceAccess";
import { qualifyTeamCredentialOperationInTx } from "./resourceRead";
import {
    parsePublishedTeamCredentialSourceVersions,
    projectTeamCredentialDirectSourceCurrentnesses,
    resolveTeamCredentialSourceMemberCurrentnessInTx,
    resolveTeamCredentialSourceMembersCurrentnessInTx,
    resolveTeamCredentialResourceSourceInTx,
} from "./resourceSourceResolver";
import {
    matchesTeamCredentialRecipientBinding,
    readTeamCredentialRecipientBindingsInTx,
    type TeamDirectRecipientBinding,
} from "./recipientMaterialCurrentness";
import { recordTeamCredentialDirectDeliveryActivityInTx, teamCredentialResourceActivityScope } from "./resourceActivity";
import { readTeamCredentialResourceDisplayNameStored } from './privateLabels';
import { admitTeamCredentialOperationBindingInTx, type ExecutionRunCredentialContext } from "./sessionBinding";
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";

type RecipientMode = "plain" | "e2ee";

export type TeamCredentialRecipientMaterialReadResult =
    | Readonly<{ ok: true; resourceId: string; sourceMemberKey: string; sourceVersion: string; recipientMode: RecipientMode;
        recipientContentPublicKeyFingerprint: string | null; stored: TeamCredentialDirectMaterialStoredV1 }>
    | Readonly<{ ok: false; reason: "access_removed" | "disabled" | "preparing" | "source_changed" | "recipient_mode_mismatch" | "resource_corrupt" | "broker_operation_unavailable" | "unsupported_direct_source" }>;

export type TeamCredentialRecipientMaterialUpsertResult =
    /** `changed` is false when the same logical tuple was already stored. */
    | Readonly<{ ok: true; resourceId: string; recipientAccountId: string; sourceMemberKey: string; sourceVersion: string; changed: boolean }>
    | Readonly<{ ok: false; reason: "resource_not_found" | "source_owner_required" | "access_removed" | "disabled" | "invalid_material" | "resource_corrupt" | "resource_changed" | "source_changed" | "recipient_binding_changed" | "material_changed" | "team_authentication_required" | "team_authentication_policy_unavailable" | "team_seat_required" | "broker_operation_unavailable" }>;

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
        teamId: string | null;
        custodianAccountId: string;
        actorAccountId: string;
        authentication?: TeamOperationAuthenticationContext;
    }>,
) {
    if (input.teamId === null) {
        return await admitAccountCredentialResourceCustodianInTx(tx, input)
            ? { ok: true as const }
            : { ok: false as const, reason: "source_owner_required" as const };
    }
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
    teamId: string | null;
    resourceId: string;
    authentication?: TeamOperationAuthenticationContext;
}>;

/**
 * Only the source custodian reads or withdraws direct material. A caller
 * outside the resource's Team cannot tell it from a missing resource; a Team
 * member learns that the custodian is required.
 */
async function nonCustodianRefusalInTx(tx: Tx, input: Readonly<{ teamId: string | null; actorAccountId: string }>) {
    if (input.teamId === null) return "resource_not_found" as const;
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
    const qualification = await qualifyCurrentTeamCredentialSourceCustodianInTx(tx, { ...input, custodianAccountId: resource.custodianAccountId });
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
        .map(member => [computeTeamCredentialSourceMemberKeyV1(member.sourceMember), member] as const));
    return { ok: true as const, resource, published, sourceVersions, brokerSource: projectTeamCredentialBrokerPersonSource(resolution) };
}

async function readCredentialRecipientCandidatesInTx(
    tx: Tx,
    resource: Readonly<{ id: string; teamId: string | null }>,
    cursor: string | null,
) {
    const account = { select: { id: true, publicKey: true, encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true } } as const;
    if (resource.teamId === null) {
        const grants = await tx.teamCredentialAccountGrant.findMany({
            where: { resourceId: resource.id, ...(cursor ? { accountId: { gt: cursor } } : {}) },
            orderBy: { accountId: "asc" },
            take: 101,
            select: { accountId: true, account },
        });
        return grants.map(grant => ({ ...grant, id: grant.accountId }));
    }
    return await tx.teamMembership.findMany({
        where: { teamId: resource.teamId },
        orderBy: { id: "asc" },
        take: 101,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: { id: true, accountId: true, account },
    });
}

export async function prepareTeamCredentialBrokerPermissionsInTx(tx: Tx, input: TeamCredentialCensusInput & { cursor: string | null; giveValue?: boolean }) {
    const basis = await readTeamCredentialCensusBasisInTx(tx, input);
    if (!basis.ok) return basis;
    const { resource, brokerSource } = basis;
    if (!resource.teamId || !brokerSource) return { ok: false as const, reason: 'source_changed' as const };
    const census = await readCredentialRecipientCandidatesInTx(tx, resource, input.cursor);
    const page = census.slice(0, 100);
    const nextCursor = census.length > page.length ? page.at(-1)?.id ?? null : null;
    const entitlements = await resolveTeamCredentialEntitlementsForResourceInTx(tx, { resource, accountIds: page.map(row => row.accountId) });
    const typedValueWaitsForShare = !input.giveValue && [...basis.sourceVersions.values()].some(member => member.brokerHeld);
    const directRecipients = new Set<string>();
    const accountIds = page.filter(row => row.accountId !== input.actorAccountId).flatMap(({ accountId }) => {
        const entitlement = entitlements.get(accountId);
        // Background repair continues for people who may only use it. People who get the value wait for the next Share.
        const mayDirect = entitlement?.ok && entitlement.mayReceiveDirect;
        if (input.giveValue && mayDirect) directRecipients.add(accountId);
        const waitsForShare = typedValueWaitsForShare && mayDirect;
        return entitlement?.ok && entitlement.mayBroker && !waitsForShare ? [accountId] : [];
    });
    const accounts = await tx.account.findMany({
        where: { id: { in: [resource.custodianAccountId, ...accountIds] } },
        select: { id: true, ...teamCredentialBrokerRecipientKeySelect },
    });
    const custodian = accounts.find(account => account.id === resource.custodianAccountId);
    if (!custodian || (custodian.encryptionMode !== 'plain' && !readTeamCredentialBrokerRecipientKey(custodian))) {
        return { ok: false as const, reason: 'broker_signer_unavailable' as const };
    }
    const rows = await tx.teamCredentialRecipientMaterial.findMany({
        where: { resourceId: resource.id, sourceMemberKey: brokerSource.sourceMemberKey, recipientAccountId: { in: accountIds } },
    });
    const rowsByAccountId = new Map(rows.map(row => [row.recipientAccountId, row]));
    const recipients = accounts.flatMap(account => {
        if (account.id === resource.custodianAccountId) return [];
        const key = readTeamCredentialBrokerRecipientKey(account);
        const row = rowsByAccountId.get(account.id);
        return key ? [{
            accountId: account.id, ...key,
            ...(key.recipientMode === 'e2ee' && directRecipients.has(account.id) ? { mayReceiveDirect: true as const } : {}),
            previous: row ? readStoredTeamCredentialBrokerPermission(row) : null,
            storedSourceVersion: row?.sourceVersion ?? null,
        }] : [];
    });
    const { sourceMemberKey, sourceVersion } = brokerSource;
    const ending = input.cursor === null ? (await tx.teamCredentialRecipientMaterial.findMany({
        where: { resourceId: resource.id }, select: brokerPermissionWithdrawalRowSelect,
    })).filter(row => readStoredTeamCredentialBrokerPermission(row)?.ending) : [];
    return { ok: true as const, ending, value: { resourceRevision: resource.revision, sourceMemberKey, sourceVersion, recipients, nextCursor } };
}

/**
 * People the sharer's next Share would serve: they have the key Share signs for, and
 * lack their permission, or the copy the Broker can seal for them.
 */
async function countTeamCredentialBrokerShareWaitersInTx(
    tx: Tx,
    { resource, brokerSource }: Extract<Awaited<ReturnType<typeof readTeamCredentialCensusBasisInTx>>, { ok: true }>,
    recipients: readonly Readonly<{ recipientAccountId: string; readiness: "ready" | "preparing" | "recipient_binding_changed" }>[],
) {
    if (!brokerSource || recipients.length === 0) return 0;
    const accountIds = recipients.map(({ recipientAccountId }) => recipientAccountId);
    const [accounts, rows] = await Promise.all([
        tx.account.findMany({
            where: { id: { in: accountIds } }, select: { id: true, ...teamCredentialBrokerRecipientKeySelect },
        }),
        tx.teamCredentialRecipientMaterial.findMany({
            where: { resourceId: resource.id, sourceMemberKey: brokerSource.sourceMemberKey, recipientAccountId: { in: accountIds } },
            select: { ...brokerPermissionWithdrawalRowSelect, recipientContentPublicKeyFingerprint: true },
        }),
    ]);
    const keys = new Map(accounts.map(account => [account.id, readTeamCredentialBrokerRecipientKey(account)]));
    const permitted = new Set(rows.flatMap(row => readTeamCredentialBrokerPermissionForSource(row, brokerSource).status === 'ready'
        && row.recipientContentPublicKeyFingerprint === keys.get(row.recipientAccountId)?.fingerprint ? [row.recipientAccountId] : []));
    return recipients.filter(({ recipientAccountId, readiness }) => keys.get(recipientAccountId)
        && (readiness === "preparing" || !permitted.has(recipientAccountId))).length;
}

async function readTeamCredentialCensusPageInTx(
    tx: Tx,
    basis: Extract<Awaited<ReturnType<typeof readTeamCredentialCensusBasisInTx>>, { ok: true }>,
    cursor: string | null,
) {
    const { resource, published, sourceVersions, brokerSource } = basis;
    const candidateRows = await readCredentialRecipientCandidatesInTx(tx, resource, cursor);
    const page = candidateRows.slice(0, 100);
    const memberKeys = [...sourceVersions].map(([key, member]) => teamCredentialDirectRowSourceKey(key, member.brokerHeld));
    const pageAccountIds = page.map(row => row.accountId);
    const rows: Array<{
        recipientAccountId: string;
        sourceMemberKey: string;
        sourceVersion: string;
        recipientMode: string;
        recipientContentPublicKeyFingerprint: string | null;
    }> = [];
    if (memberKeys.length > 0 && pageAccountIds.length > 0) {
        for (const memberChunk of portableQueryChunks({ values: memberKeys, bindingsPerValue: 1, fixedBindings: pageAccountIds.length + 2 })) {
            rows.push(...await tx.teamCredentialRecipientMaterial.findMany({
                where: {
                    resourceId: resource.id,
                    recipientAccountId: { in: pageAccountIds },
                    sourceMemberKey: { in: [...memberChunk] },
                },
                select: {
                    recipientAccountId: true,
                    sourceMemberKey: true,
                    sourceVersion: true,
                    recipientMode: true,
                    recipientContentPublicKeyFingerprint: true,
                },
            }));
        }
    }
    const rowsByRecipientMember = new Map(rows.map(row => [`${row.recipientAccountId}\u0000${row.sourceMemberKey}`, row] as const));
    const entitlements = await resolveTeamCredentialEntitlementsForResourceInTx(tx, {
        resource, accountIds: page.map(membership => membership.accountId),
    });
    const brokerHeld = [...sourceVersions.values()].some(member => member.brokerHeld);
    const entitled = page.filter(membership => {
        // A Share of a value the Broker holds makes no copy for its own sharer.
        if (brokerHeld && membership.accountId === resource.custodianAccountId) return false;
        const entitlement = entitlements.get(membership.accountId);
        return entitlement?.ok === true && entitlement.mayReceiveDirect;
    });
    const bindings = await readTeamCredentialRecipientBindingsInTx(tx, entitled.map(membership => membership.account));
    const recipients = [];
    for (const membership of entitled) {
        const binding = bindings.get(membership.accountId);
        // The Broker seals its value only to an encryption key.
        if (!binding || (brokerHeld && binding.format === "plain")) {
            recipients.push({ recipientAccountId: membership.accountId, readiness: "recipient_binding_changed" as const });
            continue;
        }
        const ready = memberKeys.length > 0 && [...sourceVersions].every(([memberKey, source]) => {
            const rowKey = teamCredentialDirectRowSourceKey(memberKey, source.brokerHeld);
            const row = rowsByRecipientMember.get(`${membership.accountId}\u0000${rowKey}`);
            return row !== undefined && isStoredTeamCredentialRecipientTupleCurrent(row, {
                publishedSourceVersion: published[memberKey],
                homeSourceVersion: source.sourceVersion,
                recipient: binding,
            });
        });
        recipients.push({
            recipientAccountId: membership.accountId,
            readiness: ready ? "ready" as const : "preparing" as const,
        });
    }
    const directByAccount = new Map(recipients.map(recipient => [recipient.recipientAccountId, recipient.readiness]));
    const brokerRecipients = brokerSource ? page.flatMap(({ accountId }) => {
        if (accountId === resource.custodianAccountId) return [];
        const entitlement = entitlements.get(accountId);
        return entitlement?.ok && entitlement.mayBroker ? [{
            recipientAccountId: accountId, readiness: directByAccount.get(accountId) ?? "ready" as const,
        }] : [];
    }) : [];
    const pendingDirect = recipients.filter(({ recipientAccountId, readiness }) => {
        const entitlement = entitlements.get(recipientAccountId);
        if (!brokerHeld) return readiness !== "ready" && (!brokerSource || !entitlement?.ok || !entitlement.mayBroker);
        return entitlement?.ok === true && !entitlement.mayBroker && readiness === "preparing";
    }).length;
    return {
        ok: true as const,
        resourceRevision: resource.revision,
        sourceOwner: true as const,
        recipients,
        pending: pendingDirect + await countTeamCredentialBrokerShareWaitersInTx(tx, basis, brokerRecipients),
        nextCursor: candidateRows.length > 100 ? page.at(-1)?.id ?? null : null,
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
    if (!basis.ok) return basis;
    const { pending: _pending, ...census } = await readTeamCredentialCensusPageInTx(tx, basis, input.cursor);
    return census;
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
        pending += census.pending;
        cursor = census.nextCursor;
    } while (cursor !== null);
    const observation: TeamCredentialPreparationOutputV1 = pending === 0
        ? { status: 'ready', reason: null, counts: { pending: 0 } }
        : { status: 'not_ready', reason: 'preparation_pending', counts: { pending } };
    return { ok: true as const, ...observation };
}

/**
 * Retain each recipient's material while an effective grant still authorizes
 * its delivery mode. Group lifecycle changes can restrict pruning to Broker permissions.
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
    input: Readonly<{ resourceId: string; actorAccountId?: string; brokerPermissionsOnly?: true }>,
): Promise<void> {
    const materials = await tx.teamCredentialRecipientMaterial.findMany({
        where: { resourceId: input.resourceId }, select: brokerPermissionWithdrawalRowSelect,
    });
    const rows = input.brokerPermissionsOnly ? materials.filter(readStoredTeamCredentialBrokerPermission) : materials;
    if (rows.length === 0) return;
    const entitlements = await resolveTeamCredentialEntitlementsInTx(tx, {
        resourceId: input.resourceId, accountIds: [...new Set(rows.map(row => row.recipientAccountId))],
    });
    const ended = rows.filter(row => {
        const entitlement = entitlements.get(row.recipientAccountId);
        return !entitlement?.ok || (readStoredTeamCredentialBrokerPermission(row) ? !entitlement.mayBroker : !entitlement.mayReceiveDirect);
    });
    await removeTeamCredentialRecipientRowsInTx(tx, ended, { kind: 'end', actorAccountId: input.actorAccountId });
}


function parseResourceSource(sourceBindingJson: string) {
    const parsed = readTeamCredentialSourceBinding(sourceBindingJson);
    return parsed.success ? parsed.data : null;
}

export async function prepareTeamCredentialRecipientMaterialInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        teamId: string | null;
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
    const qualification = await qualifyCurrentTeamCredentialSourceCustodianInTx(tx, { ...input, custodianAccountId: resource.custodianAccountId });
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

    const candidateRows = await readCredentialRecipientCandidatesInTx(tx, resource, input.cursor ?? null);
    const page = candidateRows.slice(0, 100);
    const materials = await tx.teamCredentialRecipientMaterial.findMany({
        where: {
            resourceId: resource.id,
            sourceMemberKey: teamCredentialDirectRowSourceKey(input.sourceMemberKey, sourceCurrentness.brokerHeld),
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
    const entitled = page.filter(row => {
        const entitlement = entitlements.get(row.accountId);
        return entitlement?.ok === true && entitlement.mayReceiveDirect;
    });
    const bindings = await readTeamCredentialRecipientBindingsInTx(tx, entitled.map(row => row.account));
    const recipients = [];
    for (const row of entitled) {
        if (sourceCurrentness.brokerHeld && row.accountId === resource.custodianAccountId) continue;
        const binding = bindings.get(row.accountId);
        if (!binding) continue;
        const entitlement = entitlements.get(row.accountId);
        recipients.push({
            recipientAccountId: row.accountId,
            recipientMode: binding.mode,
            recipientContentPublicKeyFingerprint: binding.fingerprint,
            ...(sourceCurrentness.brokerHeld && entitlement?.ok && !entitlement.mayBroker
                ? { brokerValueOnly: true as const } : {}),
            ...(binding.format === "encrypted-other" ? {
                signedXWingRecipient: binding.current.signedXWingRecipient,
                recipientEd25519Pk: binding.current.recipientEd25519Pk,
            } : {}),
            expectedStoredSourceVersion: existingByRecipient.get(row.accountId)?.sourceVersion ?? null,
            // The missing/stale census half (child 06 L10D-R13): the source
            // daemon skips a recipient whose tuple is already current for the
            // version it would produce, instead of re-sealing the audience.
            storedTupleCurrent: storedTupleCurrent(existingByRecipient.get(row.accountId), binding),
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
        ...(sourceCurrentness.brokerHeld ? { brokerSourceVersion: sourceCurrentness.sourceVersion } : {}),
        publishedSourceVersion: publishedSourceVersions[input.sourceMemberKey] ?? null,
        recipients,
        nextCursor: candidateRows.length > 100 ? page.at(-1)?.id ?? null : null,
    };
}

/** Withdraw a failed source snapshot without erasing a replacement or another Pool member. */
export async function withdrawTeamCredentialRecipientMaterialInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        teamId: string | null;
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
    const qualification = await qualifyCurrentTeamCredentialSourceCustodianInTx(tx, { ...input, custodianAccountId: resource.custodianAccountId });
    if (!qualification.ok) return qualification;
    if (resource.revision !== input.expectedResourceRevision) return { ok: false as const, reason: 'resource_changed' as const };
    const published = parsePublishedTeamCredentialSourceVersions(resource.directSourceVersionsJson);
    if (!published) return { ok: false as const, reason: 'resource_corrupt' as const };
    if (published[input.sourceMemberKey] === undefined) return { ok: true as const, changed: false as const };
    if (published[input.sourceMemberKey] !== input.expectedPublishedSourceVersion) {
        return { ok: false as const, reason: 'source_changed' as const };
    }
    delete published[input.sourceMemberKey];
    const updated = await tx.teamCredentialResource.updateMany({
        where: { id: resource.id, revision: resource.revision, directSourceVersionsJson: resource.directSourceVersionsJson },
        data: { directSourceVersionsJson: JSON.stringify(published) },
    });
    if (updated.count !== 1) return { ok: false as const, reason: 'source_changed' as const };
    const rows = await tx.teamCredentialRecipientMaterial.findMany({
        where: { resourceId: resource.id, sourceMemberKey: { in: [input.sourceMemberKey,
            teamCredentialDirectRowSourceKey(input.sourceMemberKey, true)] } }, select: brokerPermissionWithdrawalRowSelect,
    });
    await removeTeamCredentialRecipientRowsInTx(tx, rows, { kind: 'preserve' });
    const accountRecipientIds = resource.teamId === null
        ? (await tx.teamCredentialAccountGrant.findMany({ where: { resourceId: resource.id }, select: { accountId: true } }))
            .map(grant => grant.accountId)
        : [];
    return { ok: true as const, changed: true as const, accountRecipientIds };
}

/** Assemble stored material from the caller's admitted source and recipient binding. */
async function readAdmittedTeamCredentialRecipientTupleInTx(
    tx: Tx,
    input: Readonly<{
        resourceId: string;
        recipientAccountId: string;
        sourceMemberKey: string;
        brokerHeld?: true;
        expectedSourceVersion: string | null;
        binding: TeamDirectRecipientBinding;
    }>,
): Promise<TeamCredentialRecipientMaterialReadResult> {
    const row = await tx.teamCredentialRecipientMaterial.findUnique({
        where: {
            resourceId_recipientAccountId_sourceMemberKey: {
                resourceId: input.resourceId,
                recipientAccountId: input.recipientAccountId,
                sourceMemberKey: teamCredentialDirectRowSourceKey(input.sourceMemberKey, input.brokerHeld),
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
    const { binding } = input;
    if (!matchesTeamCredentialRecipientBinding(row, binding)) return { ok: false, reason: "recipient_mode_mismatch" };
    const decoded = decodeTeamCredentialRecipientMaterial({
        ...input, sourceMemberKey: row.sourceMemberKey, recipientMode: binding.mode,
    }, row.storedMaterial);
    if (!decoded.ok) return decoded;
    const { stored } = decoded;
    if (stored.t === "broker_permission") return { ok: false, reason: "unsupported_direct_source" };
    if (stored.t !== binding.format) return { ok: false, reason: "resource_corrupt" };
    return {
        ok: true,
        resourceId: row.resourceId,
        sourceMemberKey: input.sourceMemberKey,
        sourceVersion: row.sourceVersion,
        recipientMode: binding.mode,
        recipientContentPublicKeyFingerprint: binding.fingerprint,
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
    | Readonly<{ ok: false; outcome: "unavailable"; reason: "access_removed" | "disabled" | "preparing" | "source_changed" | "recipient_binding_changed" | "resource_corrupt" | "team_seat_required" | "unsupported_direct_source" }>
    | Readonly<{ ok: false; outcome: "operation_error"; error: "team_authentication_required" | "team_authentication_policy_unavailable"
        | "plugin_declaration_not_found" | "team_context_required" | "team_visibility_required" | "broker_operation_unavailable"
        | typeof CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired }>;

export async function readCurrentTeamCredentialRecipientMaterialInTx(
    tx: Tx,
    input: TeamCredentialDirectMaterialUseV1 & Readonly<{
        teamId: string | null;
        recipientAccountId: string;
        consumer: Readonly<
            | { kind: "session"; sessionId: string }
            | (ExecutionRunCredentialContext & { kind: "execution_run"; parentSessionId: string | null })
            | { kind: "platform_operation"; operationId: string }
            | Extract<TeamCredentialDirectMaterialConsumerV1, { kind: "provider_model_catalog" }>
            | TeamCredentialActionOperationConsumerV1
        >;
        /** The verified executing installation; its owning Account's declaration admits the Action. */
        actionAdmission?: Readonly<{ rootActionId: string; machineId: string; installationId: string; declarationAccountId: string;
            admittedReviewedChildActionId?: string;
            /** From `readTeamCredentialActionDeclaration`, read before this transaction's Account lock. */
            preparedDeclaration: CurrentPluginDeclarationV1 | null }>;
        expectedResourceRevision?: number;
        admittedDirectModelChange?: Parameters<typeof admitTeamCredentialOperationBindingInTx>[1]['admittedDirectModelChange'];
        sessionAuthentication: SessionAccessAuthentication;
        authentication: TeamOperationAuthenticationContext;
    }>,
): Promise<CurrentTeamCredentialRecipientMaterialResult> {
    const resourceIdentity = await tx.teamCredentialResource.findUnique({
        where: { id: input.resourceId }, select: { custodianAccountId: true },
    });
    const consumer = input.consumer;
    const sessionId = consumer.kind === "session" || consumer.kind === "provider_model_catalog" ? consumer.sessionId : undefined;
    const admissionSessionId = sessionId ?? (consumer.kind === "execution_run" ? consumer.parentSessionId : null);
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
    if (resource.teamId !== null) {
        const actor = await resolveTeamActorContextInTx(tx, {
            teamId: resource.teamId,
            actorAccountId: input.recipientAccountId,
        });
        if (!actor?.teamCapabilities.viewTeam) {
            return { ok: false as const, outcome: "unavailable" as const, reason: "access_removed" as const };
        }
        // Keep the Team sign-in refusal visible before Session-derived policy.
        const qualification = await qualifyTeamCredentialOperationInTx(tx, actor, input.authentication);
        if (!qualification.ok) return { ok: false as const, outcome: "operation_error" as const, error: qualification.error };
        if (!resource.enabled) return { ok: false as const, outcome: "unavailable" as const, reason: "disabled" as const };
    }
    // A Session reads through its accepted witness. A Run uses its attested
    // selection with the Session context supplied by the currentness resolver.
    // This request's credential qualified for this Team above, in this
    // transaction, so the binding admission does not qualify it again.
    const admitted = await admitTeamCredentialOperationBindingInTx(tx, {
        ...(resource.teamId === null ? {} : { qualifiedAtAdmission: true as const }),
        consumer: sessionId ? { kind: "session", sessionId, resourceId: input.resourceId }
            : { ...consumer, resourceId: input.resourceId },
        accountId: input.recipientAccountId,
        expectedResourceRevision: input.expectedResourceRevision,
        admittedDirectModelChange: input.admittedDirectModelChange,
        slot: input.slot,
        deliveryMode: "direct",
        authentication: input.sessionAuthentication,
        deferSourceAuthenticationFailure: true,
    });
    if (!admitted.ok) {
        if (admitted.reason === "team_context_required" || admitted.reason === "team_visibility_required") {
            return { ok: false, outcome: "operation_error", error: admitted.reason };
        }
        return { ok: false, outcome: "unavailable",
            reason: admitted.reason === "team_seat_required" || admitted.reason === "disabled" ? admitted.reason : "access_removed" };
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
    const publishedSourceVersions = parsePublishedTeamCredentialSourceVersions(resource.directSourceVersionsJson);
    if (!publishedSourceVersions) return { ok: false as const, outcome: "unavailable" as const, reason: "resource_corrupt" as const };
    const namedMemberKey = "disclosedMember" in input
        ? computeTeamCredentialSourceMemberKeyV1({
            kind: "connected_account",
            service: input.disclosedMember.service,
            connectedAccountId: input.disclosedMember.accountId,
        })
        : input.sourceMemberKey;
    // A pinned Connected Account can explain a refusal even after its publication
    // is withdrawn. Pool members still need their published source basis.
    const pinnedAccount = admitted.sourceBinding.kind === "connected_account";
    const sources = projectTeamCredentialDirectSourceCurrentnesses(admitted.sourceBinding, admitted.source)
        .map(member => ({ ...member, key: computeTeamCredentialSourceMemberKeyV1(member.sourceMember) }))
        .filter(({ key, authenticationFailure }) => namedMemberKey === undefined
            ? publishedSourceVersions[key] !== undefined || (pinnedAccount && authenticationFailure !== undefined)
            : key === namedMemberKey);
    const sourceCurrentness = sources[0];
    if (!sourceCurrentness || sources.length !== 1) {
        return { ok: false as const, outcome: "unavailable" as const, reason: "source_changed" as const };
    }
    if (input.consumer.kind === "provider_model_catalog" && sourceCurrentness.sourceMember.kind !== "provider_credential_slot") {
        return { ok: false, outcome: "unavailable", reason: "access_removed" };
    }
    const { key: sourceMemberKey, authenticationFailure, sourceVersion } = sourceCurrentness;
    const publishedSourceVersion = publishedSourceVersions[sourceMemberKey] ?? null;
    if (sourceVersion !== null && !(pinnedAccount && authenticationFailure !== undefined)
        && (publishedSourceVersion === null || !matchesTeamCredentialSourceVersionBasisV1(publishedSourceVersion, sourceVersion))) {
        return { ok: false as const, outcome: "unavailable" as const, reason: "source_changed" as const };
    }
    if (authenticationFailure) {
        return { ok: false, outcome: "operation_error", error: authenticationFailure };
    }
    const recipient = await tx.account.findUnique({
        where: { id: input.recipientAccountId },
        select: { id: true, publicKey: true, encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true },
    });
    if (!recipient) return { ok: false as const, outcome: "unavailable" as const, reason: "resource_corrupt" as const };
    const binding = (await readTeamCredentialRecipientBindingsInTx(tx, [recipient])).get(recipient.id);
    if (!binding) return { ok: false as const, outcome: "unavailable" as const, reason: "recipient_binding_changed" as const };
    const material = await readAdmittedTeamCredentialRecipientTupleInTx(tx, {
        resourceId: input.resourceId,
        recipientAccountId: input.recipientAccountId,
        sourceMemberKey,
        brokerHeld: sourceCurrentness.brokerHeld,
        expectedSourceVersion: publishedSourceVersion,
        binding,
    });
    if (!material.ok) {
        if (material.reason === "broker_operation_unavailable") {
            return { ok: false, outcome: "operation_error", error: material.reason };
        }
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
        ...teamCredentialResourceActivityScope(resource),
        resourceId: input.resourceId,
        recipientAccountId: input.recipientAccountId,
        subjectDisplayName: displayName,
    });
    return {
        ok: true as const,
        admittedResource: { teamId: resource.teamId, ...(admitted.directAdmission ? { directAdmission: admitted.directAdmission } : {}) },
        resourceId: material.resourceId,
        resourceRevision: resource.revision,
        sourceMemberKey: material.sourceMemberKey,
        sourceVersion: material.sourceVersion,
        recipientMode: material.recipientMode,
        stored: material.stored,
        recipientContentPublicKeyFingerprint: material.recipientContentPublicKeyFingerprint,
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
    | Readonly<{ ok: true; results: readonly TeamCredentialRecipientMaterialUpsertResult[]; changedAnyTuple: boolean; accountRecipientIds?: readonly string[] }>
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
        teamId: string | null;
        resourceId: string;
        items: readonly TeamCredentialRecipientMaterialBatchItemInput[];
        homeId?: string;
        authentication?: TeamOperationAuthenticationContext;
    }>,
): Promise<TeamCredentialRecipientMaterialBatchUpsertResult> {
    const identity = await tx.teamCredentialResource.findUnique({
        where: { id: input.resourceId },
        select: { teamId: true, custodianAccountId: true },
    });
    if (!identity || identity.teamId !== input.teamId
        || (identity.teamId === null && identity.custodianAccountId !== input.actorAccountId)) {
        return { ok: false, error: "resource_not_found" };
    }
    if (input.items.length === 0) {
        return { ok: true, results: [], changedAnyTuple: false };
    }
    const distinctRecipientIds = [...new Set(input.items.map(item => item.recipientAccountId))];
    const accountGrantAudience = identity.teamId === null
        ? await tx.teamCredentialAccountGrant.findMany({ where: { resourceId: input.resourceId }, select: { accountId: true } })
        : [];
    if (identity.teamId === null) {
        await admitTeamCredentialAccountResourceMutationInTx(tx, {
            custodianAccountId: input.actorAccountId,
            accountIds: [...distinctRecipientIds, ...accountGrantAudience.map(grant => grant.accountId)],
        });
    } else {
        const recheckAdmission = await acquireTeamMutationAccountAdmissionInTx(tx, {
            teamId: identity.teamId,
            accountIds: [input.actorAccountId, ...distinctRecipientIds],
        });
        await acquireTeamMutationLockInTx(tx, identity.teamId);
        await recheckAdmission();
    }

    const resource = await tx.teamCredentialResource.findUnique({
        where: { id: input.resourceId },
        select: {
            ...TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT,
            sourceBindingJson: true,
            directSourceVersionsJson: true,
        },
    });
    if (!resource) return { ok: false, error: "resource_not_found" };
    if (resource.teamId !== identity.teamId || resource.custodianAccountId !== identity.custodianAccountId) {
        throw new TransactionReplayRequiredError("transaction-account-audience-changed");
    }
    if (resource.teamId === null) {
        const admittedAccountIds = new Set(accountGrantAudience.map(grant => grant.accountId));
        if (resource.accountGrants.some(grant => !admittedAccountIds.has(grant.accountId))) {
            throw new TransactionReplayRequiredError("transaction-account-audience-changed");
        }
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
        custodianAccountId: resource.custodianAccountId,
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
    if (input.items.some(item => item.stored !== null && typeof item.stored === 'object'
        && 't' in item.stored && item.stored.t === 'broker_permission')) {
        const source = parseResourceSource(resource.sourceBindingJson);
        const resolution = source ? await resolveTeamCredentialResourceSourceInTx(tx, {
            custodianAccountId: resource.custodianAccountId, source,
        }) : null;
        const brokerSource = resolution && projectTeamCredentialBrokerPersonSource(resolution);
        if ((source?.kind !== 'connected_account' && source?.kind !== 'saved_secret') || !resource.teamId || !brokerSource || !input.homeId) return {
            ok: true, changedAnyTuple: false, results: input.items.map(() => ({ ok: false, reason: 'source_changed' })),
        };
        const results = await writeTeamCredentialBrokerPermissionsInTx(tx, {
            homeId: input.homeId, resource: { ...resource, teamId: resource.teamId },
            source: brokerSource, binding: source, items: input.items, entitlements,
        });
        return { ok: true, results, changedAnyTuple: results.some(result => result.ok && result.changed) };
    }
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

    const recipientBindings = await readTeamCredentialRecipientBindingsInTx(tx, [...recipientAccountsById.values()]);
    const source = parseResourceSource(resource.sourceBindingJson);
    const parsedPublishedSourceVersions = parsePublishedTeamCredentialSourceVersions(resource.directSourceVersionsJson);
    const currentPublishedSourceVersions = parsedPublishedSourceVersions ? { ...parsedPublishedSourceVersions } : null;
    let currentDirectSourceVersionsJson = resource.directSourceVersionsJson;

    const distinctSourceMemberKeys = [...new Set(
        input.items
            .filter(item => item.expectedResourceRevision === resource.revision && recipientAccountsById.has(item.recipientAccountId))
            .map(item => item.sourceMemberKey),
    )];
    const sourceCurrentnessByKey = source !== null && distinctSourceMemberKeys.length > 0
        ? await resolveTeamCredentialSourceMembersCurrentnessInTx(tx, {
            deliveryMode: "direct",
            custodianAccountId: resource.custodianAccountId,
            source,
            sourceMemberKeys: distinctSourceMemberKeys,
        })
        : new Map<string, Awaited<ReturnType<typeof resolveTeamCredentialSourceMemberCurrentnessInTx>>>();

    const storedSourceKey = (key: string) => {
        const source = sourceCurrentnessByKey.get(key);
        return teamCredentialDirectRowSourceKey(key, source?.status === 'current' && source.brokerHeld === true);
    };

    type ExistingMaterialRow = {
        id?: string;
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
                    sourceMemberKey: { in: distinctSourceMemberKeys.map(storedSourceKey) },
                },
                select: {
                    id: true,
                    recipientAccountId: true,
                    sourceMemberKey: true,
                    sourceVersion: true,
                    recipientMode: true,
                    recipientContentPublicKeyFingerprint: true,
                },
            });
            for (const row of existingRows) {
                existingByTupleKey.set(`${row.recipientAccountId}\u0000${row.sourceMemberKey}`, {
                    id: row.id,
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
    type PendingUpdate = Readonly<{
        resultIndex: number;
        id: string;
        tupleKey: string;
        previous: ExistingMaterialRow;
        recipientAccountId: string;
        sourceMemberKey: string;
        expectedStoredSourceVersion: string;
        sourceVersion: string;
        recipientMode: RecipientMode;
        recipientContentPublicKeyFingerprint: string | null;
        storedMaterial: Uint8Array<ArrayBuffer>;
    }>;
    const pendingCreates: PendingCreate[] = [];
    const pendingCreateKeys = new Set<string>();
    const pendingUpdates: PendingUpdate[] = [];
    const pendingUpdateKeys = new Set<string>();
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
    let changedPublishedVersion = false;

    const flushPendingUpdates = async () => {
        if (pendingUpdates.length === 0) return;
        const batch = pendingUpdates.splice(0, pendingUpdates.length);
        pendingUpdateKeys.clear();
        const rawTx = tx as Partial<Pick<Tx, "$executeRaw">>;
        if (batch.length === 1 || typeof rawTx.$executeRaw !== "function") {
            for (const entry of batch) {
                const updated = await tx.teamCredentialRecipientMaterial.updateMany({
                    where: {
                        resourceId: input.resourceId,
                        recipientAccountId: entry.recipientAccountId,
                        sourceMemberKey: entry.sourceMemberKey,
                        sourceVersion: entry.expectedStoredSourceVersion,
                    },
                    data: {
                        sourceVersion: entry.sourceVersion,
                        recipientMode: entry.recipientMode,
                        recipientContentPublicKeyFingerprint: entry.recipientContentPublicKeyFingerprint,
                        storedMaterial: entry.storedMaterial,
                    },
                });
                if (updated.count !== 1) {
                    results[entry.resultIndex] = { ok: false, reason: "source_changed" };
                    existingByTupleKey.set(entry.tupleKey, entry.previous);
                } else {
                    changedAnyTuple = true;
                }
            }
            return;
        }
        const { sql, identifier } = storageSql();
        const table = identifier("TeamCredentialRecipientMaterial");
        const idCol = identifier("id");
        const resourceIdCol = identifier("resourceId");
        const sourceVersionCol = identifier("sourceVersion");
        const recipientModeCol = identifier("recipientMode");
        const fingerprintCol = identifier("recipientContentPublicKeyFingerprint");
        const storedMaterialCol = identifier("storedMaterial");
        const updatedAtCol = identifier("updatedAt");
        const now = new Date();
        // Up to 4 CASE columns (2 binds/row each) + 2 WHERE CAS binds/row = 10 binds/row; 2 fixed binds (resourceId, updatedAt).
        for (const chunk of portableQueryChunks({ values: batch, bindingsPerValue: 10, fixedBindings: 2 })) {
            const sourceVersionCases = sql.join(
                chunk.map(entry => sql.sql`WHEN ${entry.id} THEN ${entry.sourceVersion}`),
                " ",
            );
            const recipientModeCases = sql.join(
                chunk.map(entry => sql.sql`WHEN ${entry.id} THEN ${entry.recipientMode}`),
                " ",
            );
            const hasNonNullFingerprint = chunk.some(entry => entry.recipientContentPublicKeyFingerprint !== null);
            const fingerprintExpr = hasNonNullFingerprint
                ? sql.sql`CASE ${idCol} ${sql.join(
                    chunk.map(entry => sql.sql`WHEN ${entry.id} THEN ${entry.recipientContentPublicKeyFingerprint}`),
                    " ",
                )} ELSE ${fingerprintCol} END`
                : sql.sql`NULL`;
            const storedMaterialCases = sql.join(
                chunk.map(entry => sql.sql`WHEN ${entry.id} THEN ${entry.storedMaterial}`),
                " ",
            );
            const predicates = sql.join(
                chunk.map(entry => sql.sql`(${idCol} = ${entry.id} AND ${sourceVersionCol} = ${entry.expectedStoredSourceVersion})`),
                " OR ",
            );
            const affected = Number(await rawTx.$executeRaw(sql.sql`
                UPDATE ${table}
                SET ${sourceVersionCol} = CASE ${idCol} ${sourceVersionCases} ELSE ${sourceVersionCol} END,
                    ${recipientModeCol} = CASE ${idCol} ${recipientModeCases} ELSE ${recipientModeCol} END,
                    ${fingerprintCol} = ${fingerprintExpr},
                    ${storedMaterialCol} = CASE ${idCol} ${storedMaterialCases} ELSE ${storedMaterialCol} END,
                    ${updatedAtCol} = ${now}
                WHERE ${resourceIdCol} = ${input.resourceId} AND (${predicates})
            `));
            if (affected === chunk.length) {
                changedAnyTuple = true;
                continue;
            }
            if (affected > 0) changedAnyTuple = true;
            const currentRows = await tx.teamCredentialRecipientMaterial.findMany({
                where: { id: { in: chunk.map(entry => entry.id) } },
                select: { id: true, sourceVersion: true, recipientMode: true, recipientContentPublicKeyFingerprint: true },
            });
            const byId = new Map(currentRows.map(row => [row.id, row]));
            for (const entry of chunk) {
                const current = byId.get(entry.id);
                if (
                    !current
                    || current.sourceVersion !== entry.sourceVersion
                    || current.recipientMode !== entry.recipientMode
                    || current.recipientContentPublicKeyFingerprint !== entry.recipientContentPublicKeyFingerprint
                ) {
                    results[entry.resultIndex] = { ok: false, reason: "source_changed" };
                    if (current) {
                        existingByTupleKey.set(entry.tupleKey, {
                            id: current.id,
                            sourceVersion: current.sourceVersion,
                            recipientMode: current.recipientMode,
                            recipientContentPublicKeyFingerprint: current.recipientContentPublicKeyFingerprint,
                        });
                    } else {
                        existingByTupleKey.delete(entry.tupleKey);
                    }
                }
            }
        }
    };

    const plainStorageRefusal = readPlainTeamCredentialRecipientMaterialStorageRefusal();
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
        if (item.recipientMode === "plain" && item.recipientContentPublicKeyFingerprint !== null) {
            results.push({ ok: false, reason: "invalid_material" });
            continue;
        }
        const recipientBinding = recipientBindings.get(item.recipientAccountId);
        if (!recipientBinding || !matchesTeamCredentialRecipientBinding(item, recipientBinding)) {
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
        if (stored.t !== recipientBinding.format) {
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
        if (sourceCurrentness.brokerHeld && stored.t !== 'encrypted-other') {
            results.push({ ok: false, reason: 'invalid_material' });
            continue;
        }
        if (sourceCurrentness.sourceVersion !== null
            && (sourceCurrentness.brokerHeld
                ? item.sourceVersion !== sourceCurrentness.sourceVersion
                : !matchesTeamCredentialSourceVersionBasisV1(item.sourceVersion, sourceCurrentness.sourceVersion))) {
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
        const storedKey = storedSourceKey(item.sourceMemberKey);
        const tupleKey = `${item.recipientAccountId}\u0000${storedKey}`;
        const existing = existingByTupleKey.get(tupleKey);
        if ((existing?.sourceVersion ?? null) !== item.expectedStoredSourceVersion) {
            results.push({ ok: false, reason: "source_changed" });
            continue;
        }
        if (plainStorageRefusal && stored.t === "plain") {
            results.push({ ok: false, reason: plainStorageRefusal });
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
            changedPublishedVersion = true;
        }
        const storedMaterial = encodeTeamCredentialRecipientMaterial({
            resourceId: input.resourceId,
            recipientAccountId: item.recipientAccountId,
            sourceMemberKey: storedKey,
        }, stored);
        if (existing) {
            if (pendingCreateKeys.has(tupleKey)) {
                await flushPendingCreates();
            }
            if (existing.id) {
                if (pendingUpdateKeys.has(tupleKey)) {
                    await flushPendingUpdates();
                }
                const resultIndex = results.length;
                pendingUpdates.push({
                    resultIndex,
                    id: existing.id,
                    tupleKey,
                    previous: existing,
                    recipientAccountId: item.recipientAccountId,
                    sourceMemberKey: item.sourceMemberKey,
                    expectedStoredSourceVersion: item.expectedStoredSourceVersion!,
                    sourceVersion: item.sourceVersion,
                    recipientMode: item.recipientMode,
                    recipientContentPublicKeyFingerprint: item.recipientContentPublicKeyFingerprint,
                    storedMaterial,
                });
                pendingUpdateKeys.add(tupleKey);
                existingByTupleKey.set(tupleKey, {
                    id: existing.id,
                    sourceVersion: item.sourceVersion,
                    recipientMode: item.recipientMode,
                    recipientContentPublicKeyFingerprint: item.recipientContentPublicKeyFingerprint,
                });
                results.push({
                    ok: true,
                    resourceId: input.resourceId,
                    recipientAccountId: item.recipientAccountId,
                    sourceMemberKey: item.sourceMemberKey,
                    sourceVersion: item.sourceVersion,
                    changed: true,
                });
                continue;
            }
            const updated = await tx.teamCredentialRecipientMaterial.updateMany({
                where: {
                    resourceId: input.resourceId,
                    recipientAccountId: item.recipientAccountId,
                    sourceMemberKey: storedKey,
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
                sourceMemberKey: storedKey,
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
    await flushPendingUpdates();
    const accountRecipientIds = resource.teamId === null
        ? changedPublishedVersion
            ? resource.accountGrants.map(grant => grant.accountId)
            : results.flatMap(result => result.ok && result.changed ? [result.recipientAccountId] : [])
        : undefined;
    return {
        ok: true,
        results,
        changedAnyTuple: changedAnyTuple || (resource.teamId === null && changedPublishedVersion),
        accountRecipientIds,
    };
}

/**
 * The source custodian is the only writer. The recipient grant is checked in
 * the same transaction, so a final revoke cannot race an upload into a usable
 * row. This is a projection upsert; it never creates source-owned credential,
 * Pool, Provider Connection, or Saved Secret records. One tuple goes through
 * the batch owner, so both paths share every admission and refusal.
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
    const { actorAccountId, resourceId, authentication, ...item } = input;
    const batch = await upsertTeamCredentialRecipientMaterialsBatchInTx(tx, {
        actorAccountId,
        teamId: identity.teamId,
        resourceId,
        items: [item],
        ...(authentication ? { authentication } : {}),
    });
    if (!batch.ok) return { ok: false, reason: batch.error };
    const [result] = batch.results;
    if (!result) throw new Error("Recipient material batch returned no result for its single tuple");
    return result;
}
