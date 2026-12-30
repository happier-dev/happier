import { isDeepStrictEqual } from 'node:util';
import type { Prisma } from '@prisma/client';
import { db } from '@/storage/db';
import { afterTx, inTx, TransactionReplayRequiredError, type Tx } from '@/storage/inTx';
import { isPrismaErrorCode } from '@/storage/prisma';
import { markAccountProjectionChanges } from '@/app/changes/markAccountChanged';
import { acquireAccountSessionOwnerMetadataFencesInTx } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { fetchLinkedProvidersForAccounts } from '@/app/auth/providers/linkedProviders';
import { buildUpdateAccountUpdate, eventRouter } from '@/app/events/eventRouter';
import { randomKeyNaked } from '@/utils/keys/randomKeyNaked';
import { buildAccountIdentitiesChangeV1 } from '@happier-dev/protocol/changes';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';
import type { PreparedIdentityConnection } from './identityProviders/types';
import { buildLinkedIdentityManagementProjectionInTx } from './accountLinkedIdentityManagement';
import { isAccountIdentityEligibleForGenericPresentation } from '@/app/auth/methods/registry';
import { readSignInPolicyGeneration } from '@/app/auth/signInPolicyGeneration';
import { changeUsernameInTx } from '@/app/social/usernameUpdate';
import { buildHomeLoginEligibilityEnv, readHomeConfigSnapshotInTx } from '@/app/home/settings/homeSettings';
import type { PreparedAccountAvatarBootstrap } from '@/app/account/profile/accountAvatar';
import { acceptsMtlsIdentityBinding, type MtlsIdentity } from './mtls/mtlsIdentity';

export type IdentityManagementDeniedReason = 'required_by_team' | 'last_login_method' | 'management_unavailable';

export class IdentityManagementDeniedError extends Error {
    readonly reason: IdentityManagementDeniedReason;

    constructor(reason: IdentityManagementDeniedReason) {
        super('identity-management-denied');
        this.name = 'IdentityManagementDeniedError';
        this.reason = reason;
    }
}

async function readIdentityManagementInTx(tx: Tx, input: { accountId: string; provider: string }) {
    const provider = input.provider.trim().toLowerCase();
    const generation = readSignInPolicyGeneration();
    const home = await readHomeConfigSnapshotInTx(tx);
    const projection = await buildLinkedIdentityManagementProjectionInTx(tx, {
        accountId: input.accountId,
        env: buildHomeLoginEligibilityEnv(home, generation),
        homeGovernancePolicy: home.homeGovernancePolicy,
    });
    return projection.find((item) => item.providerId === provider) ?? null;
}

export class ProviderAlreadyLinkedError extends Error {
    constructor() {
        super('provider-already-linked');
        this.name = 'ProviderAlreadyLinkedError';
    }
}

export interface IdentityLinkIntent {
    accountId: string;
    provider: string;
    providerUserId: string;
    providerLogin: string | null;
    profile: Prisma.InputJsonValue;
    token?: Uint8Array<ArrayBuffer> | null;
    scopes?: string | null;
    showOnProfile?: boolean;
    /**
     * Provider eligibility is part of the same identity-link mutation. Keeping these fields on the
     * intent prevents provider leaves from performing a second AccountIdentity write after the
     * lifecycle owner has prepared the row.
     */
    eligibility?: Pick<Prisma.AccountIdentityUncheckedCreateInput,
        'eligibilityStatus' | 'eligibilityReason' | 'eligibilityCheckedAt' | 'eligibilityNextCheckAt'>;
    /** A provider that stores refresh grants must supply a new one to recover a denied identity. */
    requireRefreshTokenToRecoverEligibility?: true;
    presentation?: {
        username?: string | null;
        name?: string | null;
    };
    /** The Account avatar owner decides whether provider bytes may bootstrap it. */
    avatarBootstrap?: PreparedAccountAvatarBootstrap;
    /** GitHub's same-subject reconnect changes nothing a person sees; it only keeps the fresh token. */
    sameSubject?: 'unchanged';
    /** Only the authenticated provider-reset composition supplies this source. */
    transferFromAccountId?: string;
    usernamePolicyEnv?: NodeJS.ProcessEnv;
}

async function publishIdentityChanges(tx: Tx, accountIdsInput: readonly string[]): Promise<void> {
    const accountIds = [...new Set(accountIdsInput)].sort();
    if (accountIds.length === 0) return;
    const accountChunks = portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 2 });
    const accountSelect = { id: true, name: true, username: true, avatar: true } as const;
    const accounts: Array<Prisma.AccountGetPayload<{ select: typeof accountSelect }>> = [];
    for (const ids of accountChunks) {
        accounts.push(...await tx.account.findMany({
            where: { id: { in: [...ids] } },
            select: accountSelect,
            orderBy: { id: 'asc' },
        }));
    }
    if (accounts.length !== accountIds.length) throw new Error('account-not-found');
    const linkedProvidersByAccountId = await fetchLinkedProvidersForAccounts({
        tx,
        accountIds,
    });

    // Its own coalescing row: a same-transaction or later `self` write cannot replace it.
    const identitiesChange = buildAccountIdentitiesChangeV1();
    const publications = await markAccountProjectionChanges(
        tx,
        identitiesChange.kind,
        new Map([[identitiesChange.entityId, accounts.map((account) => account.id)]]),
        identitiesChange.hint,
    );
    const cursorByAccountId = new Map(publications.map((publication) => [publication.accountId, publication]));

    for (const account of accounts) {
        const { id: accountId, ...profile } = account;
        const linkedProviders = linkedProvidersByAccountId.get(accountId) ?? [];
        const cursor = cursorByAccountId.get(accountId)!;
        afterTx(tx, () => {
            eventRouter.emitUpdate({
                userId: accountId,
                payload: buildUpdateAccountUpdate(accountId, { ...profile, linkedProviders }, cursor.resolveCursor(), randomKeyNaked(12)),
                recipientFilter: { type: 'user-scoped-only' },
            });
        });
    }
}

async function publishIdentityChange(tx: Tx, accountId: string): Promise<void> {
    await publishIdentityChanges(tx, [accountId]);
}

async function checkLink(
    reader: Pick<Tx, 'accountIdentity'>,
    intent: Pick<IdentityLinkIntent, 'accountId' | 'provider' | 'providerUserId' | 'transferFromAccountId'
        | 'requireRefreshTokenToRecoverEligibility' | 'token'>,
) {
    const collision = await reader.accountIdentity.findFirst({
        where: { provider: intent.provider, providerUserId: intent.providerUserId, NOT: { accountId: intent.accountId } },
        select: { id: true, accountId: true },
    });
    if (collision && collision.accountId !== intent.transferFromAccountId) throw new ProviderAlreadyLinkedError();
    const existing = await reader.accountIdentity.findFirst({
        where: { accountId: intent.accountId, provider: intent.provider },
        select: { id: true, providerUserId: true, showOnProfile: true, eligibilityStatus: true },
    });
    if (intent.requireRefreshTokenToRecoverEligibility
        && !intent.token
        && existing?.providerUserId === intent.providerUserId
        && existing.eligibilityStatus === 'ineligible') {
        throw new Error('not-eligible');
    }
    return existing;
}

export async function preflightIdentityLink(intent: Pick<IdentityLinkIntent, 'accountId' | 'provider' | 'providerUserId' | 'transferFromAccountId'>): Promise<boolean> {
    const existing = await checkLink(db, intent);
    return existing?.providerUserId === intent.providerUserId;
}

/** Prepare outside the transaction; repeat collision checks at the actual mutation boundary. */
export async function prepareIdentityLink(intent: IdentityLinkIntent): Promise<PreparedIdentityConnection> {
    await checkLink(db, intent);
    return {
        connectInTx: (tx) => linkIdentityInTx(tx, intent),
        discardUncommitted: intent.avatarBootstrap?.discardUncommitted,
    };
}

export async function withPreparedIdentityConnection<T>(
    prepared: PreparedIdentityConnection,
    link: () => Promise<T>,
): Promise<T> {
    try {
        return await link();
    } finally {
        await prepared.discardUncommitted?.();
    }
}

export async function linkIdentityInTx(tx: Tx, intent: IdentityLinkIntent): Promise<void> {
    await acquireAccountSessionOwnerMetadataFencesInTx(tx,
        [intent.accountId, ...(intent.transferFromAccountId ? [intent.transferFromAccountId] : [])], "exclusive");
    const existing = await checkLink(tx, intent);
    if (existing?.providerUserId === intent.providerUserId && intent.sameSubject === 'unchanged') {
        if (intent.token) {
            // The stored token may be missing or no longer accepted, so a refusal that rested on it is due for a check
            // with this one. Until the provider answers it stays a refusal, also for keys that only read this row.
            await tx.accountIdentity.update({ where: { id: existing.id }, data: { token: intent.token,
                ...(existing.eligibilityStatus === 'ineligible' ? { eligibilityCheckedAt: null, eligibilityNextCheckAt: null } : {}) } });
        }
        return;
    }
    const account = await tx.account.findUnique({
        where: { id: intent.accountId },
        select: { username: true, name: true },
    });
    if (!account) throw new Error('account-not-found');
    let transferredVisibility = existing?.showOnProfile;
    if (intent.transferFromAccountId) {
        const source = await tx.accountIdentity.findFirst({
            where: { accountId: intent.transferFromAccountId, provider: intent.provider, providerUserId: intent.providerUserId },
            select: { showOnProfile: true },
        });
        if (!source) throw new ProviderAlreadyLinkedError();
        transferredVisibility = source.showOnProfile;
        const removed = await tx.accountIdentity.deleteMany({
            where: { accountId: intent.transferFromAccountId, provider: intent.provider, providerUserId: intent.providerUserId },
        });
        if (removed.count !== 1) throw new ProviderAlreadyLinkedError();
        await publishIdentityChange(tx, intent.transferFromAccountId);
    }
    if (existing && existing.providerUserId !== intent.providerUserId) {
        // A new external subject is a new identity lifetime. Outstanding refreshes
        // name the old row and cannot overwrite the explicitly relinked identity.
        await tx.accountIdentity.delete({ where: { id: existing.id } });
    }
    const requestedVisibility = intent.showOnProfile ?? transferredVisibility;
    const data = {
        providerUserId: intent.providerUserId,
        providerLogin: intent.providerLogin,
        profile: intent.profile,
        ...(intent.token !== undefined ? { token: intent.token } : {}),
        ...(intent.scopes !== undefined ? { scopes: intent.scopes } : {}),
        ...(isAccountIdentityEligibleForGenericPresentation(process.env, intent.provider)
            ? (requestedVisibility !== undefined ? { showOnProfile: requestedVisibility } : {})
            : { showOnProfile: false }),
        ...(intent.eligibility ?? {}),
    };
    // The account/provider slot may be explicitly relinked, but the external subject
    // is never looked up by email or moved to a different provider namespace.
    try {
        await tx.accountIdentity.upsert({
            where: { accountId_provider: { accountId: intent.accountId, provider: intent.provider } },
            create: { accountId: intent.accountId, provider: intent.provider, ...data },
            update: data,
        });
    } catch (error) {
        if (isPrismaErrorCode(error, 'P2002')) throw new ProviderAlreadyLinkedError();
        throw error;
    }
    const proposal = intent.presentation;
    if (proposal) {
        if (proposal.username) {
            await changeUsernameInTx(tx, intent.accountId, { kind: 'identity_fill', suggestion: proposal.username }, intent.usernamePolicyEnv);
        }
        await tx.account.update({ where: { id: intent.accountId }, data: {
            ...(!account.name?.trim() && proposal.name?.trim() ? { name: proposal.name.trim() } : {}),
        }, select: { id: true } });
    }
    await intent.avatarBootstrap?.persistIfMissingInTx(tx);
    await publishIdentityChange(tx, intent.accountId);
}

export type MtlsIdentityChange = Readonly<{
    current: Readonly<{
        id: string;
        accountId: string;
        providerUserId: string;
        providerLogin: string | null;
        profile: unknown;
    }>;
    next: Readonly<{
        providerUserId: string;
        providerLogin: string | null;
        profile: Prisma.InputJsonValue;
    }>;
}>;

export class MtlsIdentitySnapshotStaleError extends Error {
    constructor() {
        super('mtls-identity-snapshot-stale');
        this.name = 'MtlsIdentitySnapshotStaleError';
    }
}

const mtlsIdentitySnapshotSelect = {
    id: true, accountId: true, providerUserId: true, providerLogin: true, profile: true,
} as const;

const mtlsMappingIdentitySelect = {
    ...mtlsIdentitySnapshotSelect,
    eligibilityStatus: true,
    eligibilityReason: true,
    eligibilityCheckedAt: true,
    eligibilityNextCheckAt: true,
} as const;

type MtlsMappingIdentity = Prisma.AccountIdentityGetPayload<{ select: typeof mtlsMappingIdentitySelect }>;
type VerifiedMtlsIdentityChange = MtlsIdentityChange & Readonly<{ current: MtlsMappingIdentity }>;

function findMtlsSubjectCollisions(
    changes: readonly MtlsIdentityChange[], occupied: readonly Pick<MtlsMappingIdentity, 'accountId' | 'providerUserId'>[],
): ReadonlySet<string> {
    const occupants = new Map(occupied.map(({ accountId, providerUserId }) => [providerUserId, accountId]));
    const destinations = new Map<string, string>();
    const collisions = new Set<string>();
    for (const { current: { accountId }, next: { providerUserId } } of changes) {
        const occupant = occupants.get(providerUserId);
        if (occupant !== undefined && occupant !== accountId) collisions.add(accountId);
        const otherDestination = destinations.get(providerUserId);
        if (otherDestination !== undefined) {
            collisions.add(otherDestination);
            collisions.add(accountId);
        }
        destinations.set(providerUserId, accountId);
    }
    return collisions;
}

/** Read the complete certificate cohort after the enclosing Home write admits it exclusively. */
export async function readMtlsMappingIdentitiesInTx(tx: Tx, admittedAccountIds: readonly string[]) {
    const rows = await tx.accountIdentity.findMany({
        where: { provider: 'mtls' },
        select: { ...mtlsMappingIdentitySelect, updatedAt: true },
        orderBy: { accountId: 'asc' },
    });
    const admitted = new Set(admittedAccountIds);
    if (admitted.size !== rows.length || rows.some(row => !admitted.has(row.accountId))) {
        throw new TransactionReplayRequiredError('transaction-account-audience-changed');
    }

    return {
        rows,
        prepareChanges(resolveNext: (accountId: string) => MtlsIdentityChange['next'] | null) {
            const changes = rows.flatMap(current => {
                const next = resolveNext(current.accountId);
                return next ? [{ current, next }] : [];
            });
            const collisions = findMtlsSubjectCollisions(changes, rows);
            if (collisions.size > 0) return { status: 'collision', accountIds: collisions } as const;

            return {
                status: 'ready',
                // Reuse the same admitted rows and checked destinations on this transaction only.
                async apply() {
                    const changedMappings = changes.filter(({ current, next }) =>
                        current.providerUserId !== next.providerUserId || current.providerLogin !== next.providerLogin);
                    await writeVerifiedMtlsIdentityChangesInTx(tx, changedMappings);
                },
            } as const;
        },
    };
}

// Includes the generated ID and timestamps, and all four authoritative eligibility fields.
export const MTLS_IDENTITY_REBIND_BINDINGS_PER_ROW = 13;

function sameMtlsIdentityEvidence(current: MtlsIdentityChange['current'], next: MtlsIdentityChange['next']): boolean {
    return current.providerUserId === next.providerUserId && current.providerLogin === next.providerLogin
        && isDeepStrictEqual(current.profile, next.profile);
}

async function updateMtlsIdentityEvidenceInTx(tx: Tx, changes: readonly MtlsIdentityChange[]): Promise<void> {
    if (changes.length === 0) return;
    const { sql, identifier, dialect } = storageSql();
    const id = identifier('id');
    const login = identifier('providerLogin');
    const profile = identifier('profile');
    const updatedAt = new Date();
    for (const chunk of portableQueryChunks({ values: changes, bindingsPerValue: 5, fixedBindings: 2 })) {
        const logins = chunk.map(({ current, next }) => sql.sql`WHEN ${current.id} THEN ${next.providerLogin}`);
        const profiles = chunk.map(({ current, next }) => {
            const encoded = JSON.stringify(next.profile);
            const value = dialect === 'postgres' ? sql.sql`CAST(${encoded} AS jsonb)`
                : dialect === 'mysql' ? sql.sql`CAST(${encoded} AS JSON)` : sql.sql`${encoded}`;
            return sql.sql`WHEN ${current.id} THEN ${value}`;
        });
        const written = await tx.$executeRaw(sql.sql`
            UPDATE ${identifier('AccountIdentity')}
            SET ${login} = CASE ${id} ${sql.join(logins, ' ')} ELSE ${login} END,
                ${profile} = CASE ${id} ${sql.join(profiles, ' ')} ELSE ${profile} END,
                ${identifier('updatedAt')} = ${updatedAt}
            WHERE ${identifier('provider')} = ${'mtls'}
                AND ${id} IN (${sql.join(chunk.map(({ current }) => current.id))})
        `);
        if (written !== chunk.length) throw new MtlsIdentitySnapshotStaleError();
    }
}

/** Apply one admitted mapping or evidence refresh without transferring a subject between Accounts. */
export async function applyMtlsIdentityChangesInTx(
    tx: Tx, changes: readonly MtlsIdentityChange[],
): Promise<readonly string[]> {
    if (changes.every(({ current, next }) => sameMtlsIdentityEvidence(current, next))) return [];
    const accountIds = [...new Set(changes.map(({ current }) => current.accountId))].sort();
    if (accountIds.length !== changes.length) throw new MtlsIdentitySnapshotStaleError();
    await acquireAccountSessionOwnerMetadataFencesInTx(tx, accountIds, 'exclusive');

    const byId = new Map<string, MtlsMappingIdentity>();
    for (const ids of portableQueryChunks({ values: changes.map(({ current }) => current.id), bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.accountIdentity.findMany({
            where: { provider: 'mtls', id: { in: [...ids] } },
            select: mtlsMappingIdentitySelect,
        });
        for (const row of rows) byId.set(row.id, row);
    }
    const verified: VerifiedMtlsIdentityChange[] = [];
    for (const { current, next } of changes) {
        const actual = byId.get(current.id);
        if (!actual || actual.accountId !== current.accountId
            || actual.providerUserId !== current.providerUserId || actual.providerLogin !== current.providerLogin
            || !isDeepStrictEqual(actual.profile, current.profile)) {
            throw new MtlsIdentitySnapshotStaleError();
        }
        verified.push({ current: actual, next });
    }

    const rebinding = verified.filter(({ current, next }) => current.providerUserId !== next.providerUserId);
    const destinations = new Set(rebinding.map(({ next }) => next.providerUserId));
    const occupied: Array<Pick<MtlsMappingIdentity, 'providerUserId' | 'accountId'>> = [];
    for (const subjects of portableQueryChunks({
        values: [...destinations],
        bindingsPerValue: 1,
        fixedBindings: 1,
    })) {
        const rows = await tx.accountIdentity.findMany({
            where: { provider: 'mtls', providerUserId: { in: [...subjects] } },
            select: { providerUserId: true, accountId: true },
        });
        occupied.push(...rows);
    }
    if (occupied.some(({ providerUserId }) => !destinations.has(providerUserId))
        || findMtlsSubjectCollisions(rebinding, occupied).size > 0) {
        throw new ProviderAlreadyLinkedError();
    }
    return writeVerifiedMtlsIdentityChangesInTx(tx, verified);
}

async function writeVerifiedMtlsIdentityChangesInTx(
    tx: Tx, changes: readonly VerifiedMtlsIdentityChange[],
): Promise<readonly string[]> {
    const changed = changes.filter(({ current, next }) => !sameMtlsIdentityEvidence(current, next));
    const rebinding = changed.filter(({ current, next }) => current.providerUserId !== next.providerUserId);
    await updateMtlsIdentityEvidenceInTx(tx, changed.filter(({ current, next }) => current.providerUserId === next.providerUserId));
    // Replace the row lifetime so a delayed refresh of the old subject cannot update the new binding.
    for (const ids of portableQueryChunks({ values: rebinding.map(({ current }) => current.id), bindingsPerValue: 1, fixedBindings: 1 })) {
        const { count } = await tx.accountIdentity.deleteMany({ where: { provider: 'mtls', id: { in: [...ids] } } });
        if (count !== ids.length) throw new MtlsIdentitySnapshotStaleError();
    }
    try {
        for (const chunk of portableQueryChunks({ values: rebinding, bindingsPerValue: MTLS_IDENTITY_REBIND_BINDINGS_PER_ROW })) {
            await tx.accountIdentity.createMany({ data: chunk.map(({ current, next }) => ({
                accountId: current.accountId, provider: 'mtls', ...next, showOnProfile: false,
                eligibilityStatus: current.eligibilityStatus, eligibilityReason: current.eligibilityReason,
                eligibilityCheckedAt: current.eligibilityCheckedAt, eligibilityNextCheckAt: current.eligibilityNextCheckAt,
            })) });
        }
    } catch (error) {
        if (isPrismaErrorCode(error, 'P2002')) throw new ProviderAlreadyLinkedError();
        throw error;
    }
    // The projected certificate status is still connected for every affected Account.
    return changed.map(({ current }) => current.accountId).sort();
}

export async function readMtlsIdentityForAccountInTx(tx: Tx, accountId: string) {
    return await tx.accountIdentity.findUnique({
        where: { accountId_provider: { accountId, provider: 'mtls' } },
        select: { ...mtlsIdentitySnapshotSelect, eligibilityStatus: true },
    });
}

export async function applySignedInMtlsIdentityInTx(tx: Tx, input: Readonly<{
    accountId: string;
    expectedIdentityId: string | null;
    identity: MtlsIdentity;
    teamConnectEnv?: NodeJS.ProcessEnv;
}>): Promise<boolean> {
    await acquireAccountSessionOwnerMetadataFencesInTx(tx, [input.accountId], 'exclusive');
    const current = await readMtlsIdentityForAccountInTx(tx, input.accountId);
    if ((current?.id ?? null) !== input.expectedIdentityId) throw new MtlsIdentitySnapshotStaleError();
    if (current && input.teamConnectEnv) {
        if (current.providerUserId !== input.identity.providerUserId) throw new ProviderAlreadyLinkedError();
        if (!acceptsMtlsIdentityBinding(input.teamConnectEnv, current, input.identity)) return false;
    }
    if (current?.providerUserId === input.identity.providerUserId) {
        if (!sameMtlsIdentityEvidence(current, input.identity)) {
            await updateMtlsIdentityEvidenceInTx(tx, [{ current, next: input.identity }]);
        }
        return true;
    }
    await linkIdentityInTx(tx, {
        accountId: input.accountId,
        provider: 'mtls',
        ...input.identity,
        showOnProfile: false,
    });
    return true;
}

export async function unlinkIdentityInTx(tx: Tx, input: { accountId: string; provider: string; clearMatchingUsername?: string | null }): Promise<void> {
    await acquireAccountSessionOwnerMetadataFencesInTx(tx, [input.accountId], "exclusive");
    const management = await readIdentityManagementInTx(tx, input);
    if (management && !management.canDisconnect) {
        throw new IdentityManagementDeniedError(management.disconnectReason ?? 'management_unavailable');
    }
    const { count } = await tx.accountIdentity.deleteMany({ where: { accountId: input.accountId, provider: input.provider } });
    if (!count) return;
    if (input.clearMatchingUsername) {
        await changeUsernameInTx(tx, input.accountId, { kind: 'identity_unlink', matchingUsername: input.clearMatchingUsername });
    }
    await publishIdentityChange(tx, input.accountId);
}

export async function unlinkIdentity(input: Parameters<typeof unlinkIdentityInTx>[1]): Promise<void> {
    await inTx((tx) => unlinkIdentityInTx(tx, input), { isolationLevel: "Serializable" /* Final-login viability spans identity, password, provider policy and Home-owner rows. */ });
}

export async function readProviderLinkedAccountIdsInTx(tx: Tx, provider: string): Promise<readonly string[]> {
    const identities = await tx.accountIdentity.findMany({
        where: { provider },
        select: { accountId: true },
        orderBy: { accountId: 'asc' },
    });
    return [...new Set(identities.map(({ accountId }) => accountId))];
}

/**
 * Removes every identity in one managed provider namespace after the provider
 * owner has completed its own login-stranding preflight.
 */
export async function removeIdentitiesForProviderInTx(
    tx: Tx,
    provider: string,
): Promise<readonly string[]> {
    const accountIds = await readProviderLinkedAccountIdsInTx(tx, provider);
    if (accountIds.length === 0) return [];
    await acquireAccountSessionOwnerMetadataFencesInTx(tx, accountIds, "exclusive");
    await tx.accountIdentity.deleteMany({ where: { provider } });
    await publishIdentityChanges(tx, accountIds);
    return accountIds;
}

/**
 * Republishes the linked-provider projection for one provider namespace after the provider
 * instance itself changed presentation or currentness. The identity rows are untouched, but what
 * they project to a member — display name, and whether the provider can still be used — has
 * changed. Resolution stays set-based so a provider edit costs one publication pass, not one
 * catalog resolution per linked Account.
 */
export async function publishProviderLinkedIdentityChangesInTx(
    tx: Tx,
    provider: string,
): Promise<readonly string[]> {
    const accountIds = await readProviderLinkedAccountIdsInTx(tx, provider);
    if (accountIds.length === 0) return [];
    await publishIdentityChanges(tx, accountIds);
    return accountIds;
}

/**
 * GitHub's stored answers belong to the organizations it was asked about and to how it was asked. After a change, each
 * linked Account is asked about again at its next request; one refused before stays refused until then,
 * unless no organization is required any more.
 */
export async function reopenGitHubOrganizationChecksInTx(tx: Tx, required: boolean): Promise<void> {
    await tx.accountIdentity.updateMany({
        where: { provider: 'github', ...(required ? { eligibilityStatus: 'eligible' } : {}) },
        data: { eligibilityStatus: 'unknown', eligibilityReason: null },
    });
    await tx.accountIdentity.updateMany({
        where: { provider: 'github' }, data: { eligibilityCheckedAt: null, eligibilityNextCheckAt: null },
    });
}

export type IdentityRefresh = Pick<Prisma.AccountIdentityUncheckedUpdateInput,
    'providerLogin' | 'profile' | 'token' | 'scopes' | 'eligibilityStatus' | 'eligibilityReason' | 'eligibilityCheckedAt' | 'eligibilityNextCheckAt'>;

export async function refreshIdentity(input: { accountId: string; provider: string; identityId: string; data: IdentityRefresh }): Promise<void> {
    await inTx(async (tx) => {
        // Identity replacement/removal uses the same exclusive Account fence.
        // ReadCommitted observes its committed lifetime after waiting; the exact
        // identity id prevents a delayed refresh from updating a replacement.
        await acquireAccountSessionOwnerMetadataFencesInTx(tx, [input.accountId], "exclusive");
        const where = { id: input.identityId, accountId: input.accountId, provider: input.provider };
        const before = await tx.accountIdentity.findFirst({ where,
            select: { providerLogin: true, profile: true, scopes: true, eligibilityStatus: true } });
        const { count } = await tx.accountIdentity.updateMany({ where, data: input.data });
        // An open App reads again after an announcement, which can check again: the same answer isn't announced twice.
        const changed = before !== null && (['providerLogin', 'profile', 'scopes', 'eligibilityStatus'] as const).some(field =>
            input.data[field] !== undefined && !isDeepStrictEqual(before[field], JSON.parse(JSON.stringify(input.data[field]))));
        if (count && changed) await publishIdentityChange(tx, input.accountId);
        // An offboarding verdict revokes sign-in like every other credential revocation: other API
        // nodes may have admitted (and cached) this Account from the stored result while this check ran.
        if (count && input.data.eligibilityStatus === "ineligible") {
            afterTx(tx, () => eventRouter.revokeAccountSignIn(input.accountId));
        }
    });
}

/**
 * Claims one due provider eligibility check before its refresh token is presented: moves the
 * identity's next-check time from the value the caller read, only while the stored token is still
 * the one it read. Exactly one concurrent checker (on any API node) wins, so an issuer that rotates
 * refresh tokens (RFC 6749 §6) never sees the same token twice; a loser keeps the stored result.
 */
export async function claimIdentityEligibilityCheck(input: {
    accountId: string;
    provider: string;
    identityId: string;
    readNextCheckAt: Date | null;
    readToken: Uint8Array<ArrayBuffer>;
    nextCheckAt: Date;
}): Promise<boolean> {
    const { count } = await inTx(tx => tx.accountIdentity.updateMany({
        where: {
            id: input.identityId, accountId: input.accountId, provider: input.provider,
            eligibilityNextCheckAt: input.readNextCheckAt, token: { equals: input.readToken },
        },
        data: { eligibilityNextCheckAt: input.nextCheckAt },
    }));
    return count === 1;
}

/** The stored eligibility verdict of one identity (a lost claim answers from it). */
export async function readIdentityEligibilityStatus(identityId: string): Promise<string | null> {
    const row = await db.accountIdentity.findUnique({ where: { id: identityId }, select: { eligibilityStatus: true } });
    return row?.eligibilityStatus ?? null;
}

export async function setIdentityVisibilityInTx(tx: Tx, input: { accountId: string; provider: string; showOnProfile: boolean }): Promise<"ok" | "not-connected" | "unsupported-provider"> {
    if (!isAccountIdentityEligibleForGenericPresentation(process.env, input.provider)) return 'unsupported-provider';
    if (input.provider === 'mtls') return 'not-connected';
    await acquireAccountSessionOwnerMetadataFencesInTx(tx, [input.accountId], "content");
    const management = await readIdentityManagementInTx(tx, input);
    if (management && !management.canPublishProfile) {
        throw new IdentityManagementDeniedError(management.publishProfileReason ?? 'management_unavailable');
    }
    const identity = { accountId: input.accountId, provider: input.provider };
    const { count } = await tx.accountIdentity.updateMany({
        where: { ...identity, showOnProfile: !input.showOnProfile }, data: { showOnProfile: input.showOnProfile },
    });
    if (count > 0) {
        await publishIdentityChange(tx, input.accountId);
        return 'ok';
    }
    return await tx.accountIdentity.findFirst({ where: identity, select: { id: true } }) ? 'ok' : 'not-connected';
}

/** Called inside the provider instance's revision-checked delete transaction. */
export async function findIdentityProviderBlockers(tx: Tx, provider: string) {
    return tx.accountIdentity.findMany({ where: { provider }, select: { id: true, accountId: true } });
}
