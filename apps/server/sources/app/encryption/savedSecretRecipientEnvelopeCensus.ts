import { TEAM_PRINCIPAL_ROLES_V1 } from "@happier-dev/protocol/teams";
import { parseEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import type { SavedSecretResourceEnvelopeCensusRecipientV1 } from "@happier-dev/protocol/account/settings/savedSecretCatalogV1";
import * as privacyKit from "privacy-kit";

import {
    deriveAccountRecipientEnvelopeReadinessFromRow,
    type AccountRecipientEnvelopeReadinessRow,
} from "@/app/encryption/accountRecipientEnvelopeReadiness";
import {
    ACCOUNT_DISPLAY_PROFILE_SELECT,
    projectAccountDisplayProfileV1,
    type AccountDisplayProfileRow,
} from "@/app/account/profile/accountDisplayProfile";
import type { Prisma } from "@prisma/client";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

/** The current recipient rows every Team-readable resource seals to. */
export const RESOURCE_RECIPIENT_ACCOUNT_SELECT = {
    ...ACCOUNT_DISPLAY_PROFILE_SELECT,
    publicKey: true,
    encryptionMode: true,
    contentPublicKey: true,
    contentPublicKeySig: true,
} as const;

export type ResourceRecipientAccountRow = AccountDisplayProfileRow & AccountRecipientEnvelopeReadinessRow;

/** A caller-normalized data-key envelope. Storage adapters own serialization. */
export type ResourceRecipientEnvelopeRow = Readonly<{
    accountId: string;
    encryptedDataKey: Uint8Array;
    recipientContentPublicKeyFingerprint: string;
}>;

export type ResourceRecipientEnvelopeRejectionV1 =
    | "duplicate_recipient"
    | "unknown_recipient"
    | "key_unavailable"
    | "fingerprint_mismatch"
    | "malformed_envelope";

export type RequiredResourceRecipientEnvelopeRejectionV1 =
    | ResourceRecipientEnvelopeRejectionV1
    | "recipient_set_mismatch";

export type TargetOwnerRecipientEnvelopeRejectionV1 =
    | "recipient_set_mismatch"
    | "owner_recipient_mismatch"
    | "fingerprint_mismatch"
    | "malformed_envelope";

/** Saved Secret Team-wide grants admit active non-guest members; explicit Groups may admit guests. */
const ACTIVE_SAVED_SECRET_MEMBERSHIP_WHERE = {
    status: "active", account: { status: "active" },
} as const;

function teamAudienceMembershipWhere(teamIds: readonly string[]) {
    return {
        ...ACTIVE_SAVED_SECRET_MEMBERSHIP_WHERE,
        teamId: { in: [...teamIds] },
        role: { in: [...TEAM_PRINCIPAL_ROLES_V1] },
        team: { archivedAt: null },
    };
}

function groupAudienceMembershipWhere(groupIds: readonly string[]) {
    return {
        teamGroupId: { in: [...groupIds] },
        group: { archivedAt: null, team: { archivedAt: null } },
    };
}

async function readTeamAudienceAccountIdsInTx(tx: Tx, teamIds: readonly string[]) {
    const members = teamIds.length === 0 ? [] : await tx.teamMembership.findMany({
        where: teamAudienceMembershipWhere(teamIds),
        select: { teamId: true, accountId: true },
    });
    const byTeam = new Map(teamIds.map(teamId => [teamId, [] as string[]]));
    for (const member of members) byTeam.get(member.teamId)?.push(member.accountId);
    return byTeam;
}

async function readTeamAudienceAccountsInTx(tx: Tx, teamIds: readonly string[]) {
    return teamIds.length === 0 ? [] : tx.account.findMany({
        where: { teamMemberships: { some: teamAudienceMembershipWhere(teamIds) } },
        select: RESOURCE_RECIPIENT_ACCOUNT_SELECT,
        orderBy: { id: "asc" },
    });
}

/** Explicit Account grants and submitted envelope IDs have no membership relation to query. */
export async function readExplicitResourceRecipientAccountsInTx(
    tx: Tx,
    accountIds: readonly string[],
    where: Prisma.AccountWhereInput = {},
) {
    const accounts: ResourceRecipientAccountRow[] = [];
    for (const ids of portableQueryChunks({ values: [...new Set(accountIds)], bindingsPerValue: 1 })) {
        accounts.push(...await tx.account.findMany({
            where: { ...where, id: { in: [...ids] } }, select: RESOURCE_RECIPIENT_ACCOUNT_SELECT,
        }));
    }
    return accounts;
}

/** Capture Team membership attribution and current keys without rebinding the member IDs. */
export async function readTeamResourceRecipientAccountsInTx(
    tx: Tx,
    teamIds: readonly string[],
    additionalAccountIds: readonly string[] = [],
): Promise<Readonly<{
    memberIdsByTeam: ReadonlyMap<string, readonly string[]>;
    accountsById: ReadonlyMap<string, ResourceRecipientAccountRow>;
}>> {
    const memberIdsByTeam = await readTeamAudienceAccountIdsInTx(tx, teamIds);
    const accounts = await readTeamAudienceAccountsInTx(tx, teamIds);
    const accountsById = new Map(accounts.map(account => [account.id, account]));
    const additionalAccounts = await readExplicitResourceRecipientAccountsInTx(
        tx, additionalAccountIds.filter(id => !accountsById.has(id)),
    );
    for (const account of additionalAccounts) accountsById.set(account.id, account);
    return { memberIdsByTeam, accountsById };
}

type SavedSecretAudience = Readonly<{
    /** Human-authored resources include their author; Team automation does not invent one. */
    ownerAccountId?: string;
    accountIds?: readonly string[];
    teamIds?: readonly string[];
    groupIds?: readonly string[];
}>;

function explicitAudienceAccountIds(input: SavedSecretAudience) {
    return [
        ...(input.ownerAccountId === undefined ? [] : [input.ownerAccountId]),
        ...(input.accountIds ?? []),
    ];
}

/** Resolve authoritative grants for callers that only need Account identities. */
export async function resolveSavedSecretAudienceAccountIdsInTx(
    tx: Tx,
    input: SavedSecretAudience,
): Promise<readonly string[]> {
    const groupIds = input.groupIds ?? [];
    const teamMembers = await readTeamAudienceAccountIdsInTx(tx, input.teamIds ?? []);
    const groupMembers = groupIds.length === 0 ? [] : await tx.teamGroupMembership.findMany({
        where: {
            ...groupAudienceMembershipWhere(groupIds),
            teamMembership: ACTIVE_SAVED_SECRET_MEMBERSHIP_WHERE,
        },
        select: { teamMembership: { select: { accountId: true } } },
    });
    return [...new Set([
        ...explicitAudienceAccountIds(input),
        ...[...teamMembers.values()].flat(),
        ...groupMembers.map(member => member.teamMembership.accountId),
    ])];
}

/** Read the exact current audience and its Account keys through the grant relations. */
export async function readSavedSecretAudienceRecipientAccountsInTx(tx: Tx, input: SavedSecretAudience) {
    const explicitIds = explicitAudienceAccountIds(input);
    const groupIds = input.groupIds ?? [];
    const teamAccounts = await readTeamAudienceAccountsInTx(tx, input.teamIds ?? []);
    const groupAccounts = groupIds.length === 0 ? [] : await tx.account.findMany({
        where: { teamMemberships: { some: {
            ...ACTIVE_SAVED_SECRET_MEMBERSHIP_WHERE,
            groupMemberships: { some: groupAudienceMembershipWhere(groupIds) },
        } } },
        select: RESOURCE_RECIPIENT_ACCOUNT_SELECT,
    });
    const accountsById = new Map([...teamAccounts, ...groupAccounts].map(account => [account.id, account]));
    const explicitAccounts = await readExplicitResourceRecipientAccountsInTx(
        tx, explicitIds.filter(id => !accountsById.has(id)),
    );
    for (const account of explicitAccounts) accountsById.set(account.id, account);
    return { recipientAccountIds: [...new Set([...explicitIds, ...accountsById.keys()])], accountsById };
}

/** Current recipient rows and canonical readiness wire projection for a fresh or repaired resource revision. */
export async function readSavedSecretAudienceRecipientEnvelopeCensusInTx(
    tx: Tx,
    input: SavedSecretAudience & Readonly<{ envelopes?: readonly ResourceRecipientEnvelopeRow[] }>,
) {
    const { recipientAccountIds, accountsById } = await readSavedSecretAudienceRecipientAccountsInTx(tx, input);
    return {
        recipientAccountIds,
        accountsById,
        recipients: projectSavedSecretRecipientEnvelopeCensusRecipientsV1({
            accounts: recipientAccountIds.flatMap((accountId) => {
                const account = accountsById.get(accountId);
                return account ? [account] : [];
            }),
            envelopes: input.envelopes ?? [],
        }),
    };
}

/** Plain Accounts participate in the audience without receiving a private-label data key. */
export function isPrivateLabelEnvelopeRecipient(account: ResourceRecipientAccountRow | undefined): boolean {
    return account?.encryptionMode !== "plain";
}

export async function readPrivateLabelRecipientEnvelopeCensusInTx(tx: Tx, input: SavedSecretAudience) {
    const { accountsById, recipients } = await readSavedSecretAudienceRecipientEnvelopeCensusInTx(tx, input);
    return recipients.filter(recipient => isPrivateLabelEnvelopeRecipient(accountsById.get(recipient.account.accountId)));
}

/** One owner-level answer to whether one submitted envelope is current and structurally valid. */
export function readResourceRecipientEnvelopeRejectionV1(
    input: Readonly<{
        envelopes: readonly ResourceRecipientEnvelopeRow[];
        recipientsById: ReadonlyMap<string, ResourceRecipientAccountRow>;
    }>,
): ResourceRecipientEnvelopeRejectionV1 | null {
    const recipientIds = input.envelopes.map((envelope) => envelope.accountId);
    if (new Set(recipientIds).size !== recipientIds.length) return "duplicate_recipient";
    for (const envelope of input.envelopes) {
        const recipient = input.recipientsById.get(envelope.accountId);
        if (!recipient) return "unknown_recipient";
        const readiness = deriveAccountRecipientEnvelopeReadinessFromRow(recipient);
        if (readiness.status !== "available") return "key_unavailable";
        if (readiness.binding.contentPublicKeyFingerprint !== envelope.recipientContentPublicKeyFingerprint) {
            return "fingerprint_mismatch";
        }
        if (parseEncryptedDataKeyEnvelopeV1(envelope.encryptedDataKey) === null) return "malformed_envelope";
    }
    return null;
}

/**
 * An Account-mode transition has exactly one verified target recipient: the
 * owner under the transition's target content-key fingerprint. It cannot use
 * the current Account row because that row still carries source key material.
 */
export function readTargetOwnerRecipientEnvelopeRejectionV1(
    input: Readonly<{
        ownerAccountId: string;
        ownerContentPublicKeyFingerprint: string;
        envelopes: readonly ResourceRecipientEnvelopeRow[];
    }>,
): TargetOwnerRecipientEnvelopeRejectionV1 | null {
    if (input.envelopes.length !== 1) return "recipient_set_mismatch";
    const [ownerEnvelope] = input.envelopes;
    if (!ownerEnvelope || ownerEnvelope.accountId !== input.ownerAccountId) return "owner_recipient_mismatch";
    if (ownerEnvelope.recipientContentPublicKeyFingerprint !== input.ownerContentPublicKeyFingerprint) {
        return "fingerprint_mismatch";
    }
    return parseEncryptedDataKeyEnvelopeV1(ownerEnvelope.encryptedDataKey) === null ? "malformed_envelope" : null;
}

/** A Team-authored E2EE revision must cover its complete current recipient audience. */
export function readRequiredResourceRecipientEnvelopeRejectionV1(
    input: Readonly<{
        expectedRecipientAccountIds: readonly string[];
        envelopes: readonly ResourceRecipientEnvelopeRow[];
        recipientsById: ReadonlyMap<string, ResourceRecipientAccountRow>;
    }>,
): RequiredResourceRecipientEnvelopeRejectionV1 | null {
    const expected = new Set(input.expectedRecipientAccountIds);
    if (expected.size !== input.expectedRecipientAccountIds.length) return "recipient_set_mismatch";
    const rejection = readResourceRecipientEnvelopeRejectionV1(input);
    if (rejection !== null) return rejection;
    const submitted = input.envelopes.map((envelope) => envelope.accountId);
    return submitted.length === expected.size && submitted.every((accountId) => expected.has(accountId))
        ? null
        : "recipient_set_mismatch";
}

export function readRequiredPrivateLabelRecipientEnvelopeRejectionV1(
    input: Parameters<typeof readRequiredResourceRecipientEnvelopeRejectionV1>[0],
): RequiredResourceRecipientEnvelopeRejectionV1 | null {
    return readRequiredResourceRecipientEnvelopeRejectionV1({
        ...input,
        expectedRecipientAccountIds: input.expectedRecipientAccountIds.filter(accountId =>
            isPrivateLabelEnvelopeRecipient(input.recipientsById.get(accountId))),
    });
}

/** Project one captured Account binding, before expanding it across any resource audience. */
export function projectResourceRecipientReadinessV1(
    account: ResourceRecipientAccountRow,
): Omit<SavedSecretResourceEnvelopeCensusRecipientV1, "envelopeStatus"> {
    const readiness = deriveAccountRecipientEnvelopeReadinessFromRow(account);
    return {
        account: { kind: "account", accountId: account.id, ...projectAccountDisplayProfileV1(account) },
        readiness: readiness.status === "available"
            ? {
                status: "available",
                contentPublicKey: privacyKit.encodeBase64(readiness.binding.contentPublicKey),
                contentPublicKeyFingerprint: readiness.binding.contentPublicKeyFingerprint,
            }
            : readiness,
    };
}

/** A stored envelope's bytes were admitted by its writer. This census only needs its binding. */
export function projectStoredResourceRecipientEnvelopeCensusV1(
    account: ResourceRecipientAccountRow,
    fingerprint: string | null,
): SavedSecretResourceEnvelopeCensusRecipientV1 {
    const recipient = projectResourceRecipientReadinessV1(account);
    return {
        ...recipient,
        envelopeStatus: fingerprint === null
            ? "missing"
            : recipient.readiness.status === "available" && fingerprint === recipient.readiness.contentPublicKeyFingerprint
                ? "prepared"
                : "stale",
    };
}

/**
 * Other resource adapters still own normalization of their persisted envelopes;
 * do not infer that their stored bytes passed Saved Secret's write admission.
 */
export function projectSavedSecretRecipientEnvelopeCensusRecipientsV1(
    input: Readonly<{
        accounts: readonly ResourceRecipientAccountRow[];
        envelopes: readonly ResourceRecipientEnvelopeRow[];
    }>,
): readonly SavedSecretResourceEnvelopeCensusRecipientV1[] {
    const envelopesByAccountId = new Map(input.envelopes.map((envelope) => [envelope.accountId, envelope]));
    return input.accounts.map((account): SavedSecretResourceEnvelopeCensusRecipientV1 => {
        const envelope = envelopesByAccountId.get(account.id);
        const recipient = projectStoredResourceRecipientEnvelopeCensusV1(
            account, envelope?.recipientContentPublicKeyFingerprint ?? null,
        );
        return envelope && parseEncryptedDataKeyEnvelopeV1(envelope.encryptedDataKey) === null
            ? { ...recipient, envelopeStatus: "invalid" }
            : recipient;
    });
}
