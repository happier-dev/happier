import { isServerFeatureEnabledForHome } from "@/app/features/catalog/serverFeatureGate";
import { TEAM_PRINCIPAL_ROLES_V1 } from "@happier-dev/protocol/teams";
import { ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG,
    readEncryptedDataKeyEnvelopeV1Tag } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1";
import type { VerifiedOtherResourceRecipientV1 } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import { readAccountResourceRecipientAdmissionsInTx, type AccountResourceRecipientRefusal, type CurrentAccountResourceRecipient } from "./accountContentKeyAdmission";
import { readResourceRecipientEnvelopeBindingRejectionV1 } from "./resourceRecipientEnvelopeBinding";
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

export type ResourceRecipientAccountRow = AccountDisplayProfileRow & AccountRecipientEnvelopeReadinessRow & Readonly<{
    currentRecipient?: CurrentAccountResourceRecipient;
    sealRecipientRefusal?: AccountResourceRecipientRefusal;
}>;

/** Attach signed keys only after the caller has resolved its authorized audience. */
export async function attachResourceRecipientPqBindingsInTx<Row extends ResourceRecipientAccountRow>(
    tx: Tx, accounts: readonly Row[],
): Promise<readonly (Row & ResourceRecipientAccountRow)[]> {
    const recipientIds = accounts.filter(isResourceEnvelopeRecipientCandidate).map(account => account.id);
    if (!recipientIds.length) return accounts;
    const recipients = await readAccountResourceRecipientAdmissionsInTx(tx, recipientIds);
    return accounts.map(account => {
        const admission = recipients.get(account.id);
        if (!admission) return account;
        return admission.status === "available" ? { ...account, currentRecipient: admission.value }
            : { ...account, sealRecipientRefusal: admission };
    });
}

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
    | "key_unavailable"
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
    const uniqueTeamIds = [...new Set(teamIds)];
    const byTeam = new Map(uniqueTeamIds.map(teamId => [teamId, [] as string[]]));
    if (uniqueTeamIds.length === 0) return byTeam;
    for (const chunk of portableQueryChunks({ values: uniqueTeamIds, bindingsPerValue: 1, fixedBindings: 16 })) {
        const members = await tx.teamMembership.findMany({
            where: teamAudienceMembershipWhere(chunk),
            select: { teamId: true, accountId: true },
        });
        for (const member of members) byTeam.get(member.teamId)?.push(member.accountId);
    }
    return byTeam;
}

async function readTeamAudienceAccountsInTx(tx: Tx, teamIds: readonly string[]) {
    const uniqueTeamIds = [...new Set(teamIds)];
    if (uniqueTeamIds.length === 0) return [];
    const chunks = portableQueryChunks({ values: uniqueTeamIds, bindingsPerValue: 1, fixedBindings: 16 });
    if (chunks.length === 1) {
        return tx.account.findMany({
            where: { teamMemberships: { some: teamAudienceMembershipWhere(chunks[0]!) } },
            select: RESOURCE_RECIPIENT_ACCOUNT_SELECT,
            orderBy: { id: "asc" },
        });
    }
    const byId = new Map<string, ResourceRecipientAccountRow>();
    for (const chunk of chunks) {
        const rows = await tx.account.findMany({
            where: { teamMemberships: { some: teamAudienceMembershipWhere(chunk) } },
            select: RESOURCE_RECIPIENT_ACCOUNT_SELECT,
        });
        for (const row of rows) byId.set(row.id, row);
    }
    return [...byId.values()].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
}

/** Explicit Account grants and submitted envelope IDs have no membership relation to query. */
async function readExplicitResourceRecipientRowsInTx(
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

export async function readExplicitResourceRecipientAccountsInTx(
    tx: Tx, accountIds: readonly string[], where: Prisma.AccountWhereInput = {},
) {
    const accounts = await readExplicitResourceRecipientRowsInTx(tx, accountIds, where);
    return attachResourceRecipientPqBindingsInTx(tx, accounts);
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
    // A nested Account select can rebind every member ID on SQLite. Both
    // projections here stay scoped by Team IDs.
    const memberIdsByTeam = await readTeamAudienceAccountIdsInTx(tx, teamIds);
    const teamAccounts = await readTeamAudienceAccountsInTx(tx, teamIds);
    const accountsById = new Map(teamAccounts.map(account => [account.id, account]));
    const additionalAccounts = await readExplicitResourceRecipientRowsInTx(
        tx, additionalAccountIds.filter(id => !accountsById.has(id)),
    );
    for (const account of additionalAccounts) accountsById.set(account.id, account);
    const admitted = await attachResourceRecipientPqBindingsInTx(tx, [...accountsById.values()]);
    return { memberIdsByTeam, accountsById: new Map(admitted.map(account => [account.id, account])) };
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
async function readGroupAudienceAccountIdsInTx(tx: Tx, groupIds: readonly string[]): Promise<readonly string[]> {
    const uniqueGroupIds = [...new Set(groupIds)];
    if (uniqueGroupIds.length === 0) return [];
    const accountIds: string[] = [];
    for (const chunk of portableQueryChunks({ values: uniqueGroupIds, bindingsPerValue: 1, fixedBindings: 16 })) {
        const groupMembers = await tx.teamGroupMembership.findMany({
            where: {
                ...groupAudienceMembershipWhere(chunk),
                teamMembership: ACTIVE_SAVED_SECRET_MEMBERSHIP_WHERE,
            },
            select: { teamMembership: { select: { accountId: true } } },
        });
        for (const member of groupMembers) accountIds.push(member.teamMembership.accountId);
    }
    return accountIds;
}

async function readGroupAudienceAccountsInTx(tx: Tx, groupIds: readonly string[]): Promise<readonly ResourceRecipientAccountRow[]> {
    const uniqueGroupIds = [...new Set(groupIds)];
    if (uniqueGroupIds.length === 0) return [];
    const accounts: ResourceRecipientAccountRow[] = [];
    for (const chunk of portableQueryChunks({ values: uniqueGroupIds, bindingsPerValue: 1, fixedBindings: 16 })) {
        accounts.push(...await tx.account.findMany({
            where: { teamMemberships: { some: {
                ...ACTIVE_SAVED_SECRET_MEMBERSHIP_WHERE,
                groupMemberships: { some: groupAudienceMembershipWhere(chunk) },
            } } },
            select: RESOURCE_RECIPIENT_ACCOUNT_SELECT,
        }));
    }
    return accounts;
}

export async function resolveSavedSecretAudienceAccountIdsInTx(
    tx: Tx,
    input: SavedSecretAudience,
): Promise<readonly string[]> {
    const teamMembers = await readTeamAudienceAccountIdsInTx(tx, input.teamIds ?? []);
    const groupAccountIds = await readGroupAudienceAccountIdsInTx(tx, input.groupIds ?? []);
    return [...new Set([
        ...explicitAudienceAccountIds(input),
        ...[...teamMembers.values()].flat(),
        ...groupAccountIds,
    ])];
}

/** Read the exact current audience and its Account keys through the grant relations. */
export async function readSavedSecretAudienceRecipientAccountsInTx(tx: Tx, input: SavedSecretAudience) {
    const explicitIds = explicitAudienceAccountIds(input);
    const teamAccounts = await readTeamAudienceAccountsInTx(tx, input.teamIds ?? []);
    const groupAccounts = await readGroupAudienceAccountsInTx(tx, input.groupIds ?? []);
    const accountsById = new Map([...teamAccounts, ...groupAccounts].map(account => [account.id, account]));
    const explicitAccounts = await readExplicitResourceRecipientRowsInTx(
        tx, explicitIds.filter(id => !accountsById.has(id)),
    );
    for (const account of explicitAccounts) accountsById.set(account.id, account);
    const admitted = await attachResourceRecipientPqBindingsInTx(tx, [...accountsById.values()]);
    return {
        recipientAccountIds: [...new Set([...explicitIds, ...accountsById.keys()])],
        accountsById: new Map(admitted.map(account => [account.id, account])),
    };
}

/** Current recipient rows and canonical readiness wire projection for a fresh or repaired resource revision. */
export async function readSavedSecretAudienceRecipientEnvelopeCensusInTx(
    tx: Tx,
    input: SavedSecretAudience & Readonly<{ envelopes?: readonly ResourceRecipientEnvelopeRow[] }>,
    purpose: ResourceRecipientReadinessPurpose = 'seal',
) {
    const { recipientAccountIds, accountsById } = await readSavedSecretAudienceRecipientAccountsInTx(tx, input);
    const accounts = recipientAccountIds.flatMap((accountId) => {
        const account = accountsById.get(accountId);
        return account ? [account] : [];
    });
    const supporterEnabled = accounts.some((account) => account.supporterRing === true)
        && await isServerFeatureEnabledForHome("supporter", { tx });
    return {
        recipientAccountIds,
        accountsById,
        recipients: projectSavedSecretRecipientEnvelopeCensusRecipientsV1({
            accounts,
            envelopes: input.envelopes ?? [],
            supporterEnabled,
            purpose,
        }),
    };
}

/** Plain Accounts stay in the audience without receiving a resource data key. */
function isResourceEnvelopeRecipientCandidate(account: ResourceRecipientAccountRow | undefined): boolean {
    return account?.encryptionMode !== "plain";
}

function requiresTeamResourceRecipientEnvelope(
    account: ResourceRecipientAccountRow | undefined,
    required: boolean,
): boolean {
    return required || isResourceEnvelopeRecipientCandidate(account) && account?.sealRecipientRefusal?.reason !== 'encryption_setup_required';
}

type ResourceRecipientReadinessPurpose = 'classical' | 'seal';
export type PrivateLabelRecipientCensusPurpose = ResourceRecipientReadinessPurpose | 'team-seal';

export async function readPrivateLabelRecipientEnvelopeCensusInTx(
    tx: Tx,
    input: SavedSecretAudience & Readonly<{ purpose: PrivateLabelRecipientCensusPurpose }>,
): Promise<SavedSecretResourceEnvelopeCensusRecipientV1[]> {
    return (await projectPrivateLabelRecipientCensusInTx(tx, input)).recipients;
}

export async function projectPrivateLabelRecipientCensusInTx(
    tx: Tx,
    input: SavedSecretAudience & Readonly<{ purpose: PrivateLabelRecipientCensusPurpose; includeUnencryptedAccountIds?: true }>,
) {
    const readinessPurpose = input.purpose === 'classical' ? 'classical' : 'seal';
    const { accountsById, recipients } = await readSavedSecretAudienceRecipientEnvelopeCensusInTx(tx, input, readinessPurpose);
    return {
        recipients: recipients.filter(({ account: { accountId } }) => {
            const account = accountsById.get(accountId);
            return isResourceEnvelopeRecipientCandidate(account)
                && (input.purpose !== 'team-seal' || requiresTeamResourceRecipientEnvelope(account, accountId === input.ownerAccountId));
        }),
        ...(input.includeUnencryptedAccountIds ? {
            unencryptedAccountIds: [...new Set(input.accountIds ?? [])].filter(accountId =>
                accountId !== input.ownerAccountId && accountsById.get(accountId)?.encryptionMode === 'plain'),
        } : {}),
    };
}

export function readResourceRecipientEnvelopeBinding(account: ResourceRecipientAccountRow) {
    const recipient = account.currentRecipient?.recipient;
    if (!recipient || account.encryptionMode !== "e2ee" || recipient.recipientAccountId !== account.id) return null;
    return { tag: ENCRYPTED_DATA_KEY_OTHER_TAG, fingerprint: recipient.bindingFingerprint } as const;
}

/** One owner-level answer to whether one submitted envelope is current and structurally valid. */
export function readResourceRecipientEnvelopeRejectionV1(
    input: Readonly<{
        envelopes: readonly ResourceRecipientEnvelopeRow[];
        recipientsById: ReadonlyMap<string, ResourceRecipientAccountRow>;
        selfRecipientAccountId?: string;
    }>,
): ResourceRecipientEnvelopeRejectionV1 | null {
    const recipientIds = input.envelopes.map((envelope) => envelope.accountId);
    if (new Set(recipientIds).size !== recipientIds.length) return "duplicate_recipient";
    for (const envelope of input.envelopes) {
        const recipient = input.recipientsById.get(envelope.accountId);
        if (!recipient) return "unknown_recipient";
        const exactBinding = readResourceRecipientEnvelopeBinding(recipient);
        if (!exactBinding) return "key_unavailable";
        const acceptsSelf = envelope.accountId === input.selfRecipientAccountId
            && readEncryptedDataKeyEnvelopeV1Tag(envelope.encryptedDataKey) === ENCRYPTED_DATA_KEY_SELF_TAG;
        const rejection = readResourceRecipientEnvelopeBindingRejectionV1(envelope, acceptsSelf
            ? { tag: ENCRYPTED_DATA_KEY_SELF_TAG, fingerprint: exactBinding.fingerprint } : exactBinding);
        if (rejection) return rejection;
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
        targetRecipient?: VerifiedOtherResourceRecipientV1;
        envelopes: readonly ResourceRecipientEnvelopeRow[];
        /** The owner's device may seal its own copy with the Account's secret. */
        acceptsSelf?: true;
    }>,
): TargetOwnerRecipientEnvelopeRejectionV1 | null {
    if (input.envelopes.length !== 1) return "recipient_set_mismatch";
    const [ownerEnvelope] = input.envelopes;
    if (!ownerEnvelope || ownerEnvelope.accountId !== input.ownerAccountId) return "owner_recipient_mismatch";
    const target = input.targetRecipient;
    if (!target) return "key_unavailable";
    if (target.recipientAccountId !== input.ownerAccountId) return "owner_recipient_mismatch";
    const self = input.acceptsSelf && readEncryptedDataKeyEnvelopeV1Tag(ownerEnvelope.encryptedDataKey) === ENCRYPTED_DATA_KEY_SELF_TAG;
    return readResourceRecipientEnvelopeBindingRejectionV1(
        ownerEnvelope, { tag: self ? ENCRYPTED_DATA_KEY_SELF_TAG : ENCRYPTED_DATA_KEY_OTHER_TAG, fingerprint: target.bindingFingerprint });
}

/** A Team-authored E2EE revision must cover its complete current recipient audience. */
export function readRequiredResourceRecipientEnvelopeRejectionV1(
    input: Readonly<{
        expectedRecipientAccountIds: readonly string[];
        envelopes: readonly ResourceRecipientEnvelopeRow[];
        recipientsById: ReadonlyMap<string, ResourceRecipientAccountRow>;
        selfRecipientAccountId?: string;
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
    input: Parameters<typeof readRequiredResourceRecipientEnvelopeRejectionV1>[0] & Readonly<{
        authorAccountId: string;
    }>,
): RequiredResourceRecipientEnvelopeRejectionV1 | null {
    return readTeamResourceRecipientEnvelopeRejectionV1({
        ...input,
        requiredAccountIds: [input.authorAccountId],
        expectedRecipientAccountIds: input.expectedRecipientAccountIds.filter(accountId =>
            isResourceEnvelopeRecipientCandidate(input.recipientsById.get(accountId))),
    });
}

/** An unenrolled Team peer can wait, and a plain one gets no envelope. Ready peers and custodians still need their current envelopes. */
export function readTeamResourceRecipientEnvelopeRejectionV1(
    input: Parameters<typeof validateTeamResourceRecipientEnvelopeCoverageV1>[0],
): RequiredResourceRecipientEnvelopeRejectionV1 | null {
    const coverage = validateTeamResourceRecipientEnvelopeCoverageV1(input);
    return coverage.kind === 'rejected' ? coverage.reason : null;
}

export function validateTeamResourceRecipientEnvelopeCoverageV1(
    input: Parameters<typeof readRequiredResourceRecipientEnvelopeRejectionV1>[0] & Readonly<{
        requiredAccountIds: readonly string[];
    }>,
): Readonly<{ kind: 'accepted'; skippedRecipientAccountIds: string[] }>
    | Readonly<{ kind: 'rejected'; reason: RequiredResourceRecipientEnvelopeRejectionV1 }> {
    const required = new Set(input.requiredAccountIds);
    if (input.requiredAccountIds.some(id => !input.recipientsById.has(id))) {
        return { kind: 'rejected', reason: 'recipient_set_mismatch' };
    }
    const expectedRecipientAccountIds: string[] = [];
    const skippedRecipientAccountIds: string[] = [];
    for (const accountId of input.expectedRecipientAccountIds) {
        if (requiresTeamResourceRecipientEnvelope(input.recipientsById.get(accountId), required.has(accountId))) {
            expectedRecipientAccountIds.push(accountId);
        } else {
            skippedRecipientAccountIds.push(accountId);
        }
    }
    const reason = readRequiredResourceRecipientEnvelopeRejectionV1({ ...input, expectedRecipientAccountIds });
    return reason === null ? { kind: 'accepted', skippedRecipientAccountIds } : { kind: 'rejected', reason };
}

/** Project one captured Account binding, before expanding it across any resource audience. */
export function projectResourceRecipientReadinessV1(
    account: ResourceRecipientAccountRow,
    supporterEnabled: boolean,
    purpose: ResourceRecipientReadinessPurpose = 'seal',
): Omit<SavedSecretResourceEnvelopeCensusRecipientV1, "envelopeStatus"> {
    const sealRefusal = purpose === 'seal' ? account.sealRecipientRefusal : undefined;
    const readiness = sealRefusal ?? deriveAccountRecipientEnvelopeReadinessFromRow(account);
    return {
        account: { kind: "account", accountId: account.id, ...projectAccountDisplayProfileV1(account, supporterEnabled) },
        readiness: readiness.status === "available"
            ? {
                status: "available",
                contentPublicKey: privacyKit.encodeBase64(readiness.binding.contentPublicKey),
                contentPublicKeyFingerprint: readiness.binding.contentPublicKeyFingerprint,
            }
            : readiness,
        ...(account.currentRecipient ? { signedXWingRecipient: account.currentRecipient.signedXWingRecipient,
            recipientEd25519Pk: account.currentRecipient.recipientEd25519Pk } : {}),
    };
}

/** A stored envelope's bytes were admitted by its writer. This census only needs its binding. */
export function projectStoredResourceRecipientEnvelopeCensusV1(
    account: ResourceRecipientAccountRow,
    fingerprint: string | null,
    supporterEnabled: boolean,
    purpose: ResourceRecipientReadinessPurpose = 'seal',
): SavedSecretResourceEnvelopeCensusRecipientV1 {
    const recipient = projectResourceRecipientReadinessV1(account, supporterEnabled, purpose);
    const exactBinding = readResourceRecipientEnvelopeBinding(account);
    return {
        ...recipient,
        envelopeStatus: fingerprint === null
            ? "missing"
            : fingerprint === exactBinding?.fingerprint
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
        supporterEnabled: boolean;
        purpose?: ResourceRecipientReadinessPurpose;
    }>,
): readonly SavedSecretResourceEnvelopeCensusRecipientV1[] {
    const envelopesByAccountId = new Map(input.envelopes.map((envelope) => [envelope.accountId, envelope]));
    return input.accounts.map((account): SavedSecretResourceEnvelopeCensusRecipientV1 => {
        const envelope = envelopesByAccountId.get(account.id);
        const recipient = projectStoredResourceRecipientEnvelopeCensusV1(
            account, envelope?.recipientContentPublicKeyFingerprint ?? null, input.supporterEnabled, input.purpose,
        );
        return envelope && readEncryptedDataKeyEnvelopeV1Tag(envelope.encryptedDataKey) === null
            ? { ...recipient, envelopeStatus: "invalid" }
            : recipient;
    });
}
