import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import tweetnacl from 'tweetnacl';

import {
    admitPrivateLabelRecipientsV1,
    isPrivateLabelOfTeamV1,
    openPrivateLabelV1,
    sealPrivateLabelV1,
    type PrivateLabelBindingV1,
    type PrivateLabelReadV1,
    type PrivateLabelReadPolicyV1,
    type PrivateLabelStoredV1,
} from '@happier-dev/protocol/crypto/privateLabelV1';
import {
    PrivateLabelRecipientCensusRequestV1Schema,
    PrivateLabelRecipientCensusResponseV1Schema,
    PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
    type PrivateLabelRecipientCensusOwnerV1,
} from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { sealSavedSecretResourceRecipientEnvelopesV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import type { SavedSecretResourceEnvelopeCensusRecipientV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import { waitForAccountPqSelfEnrollment } from '@/auth/flows/accountPqSelfEnrollment';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { classifyAccountStorageReadFailure } from '@/sync/encryption/accountStorageReadFailure';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

/** A label reader must not turn withdrawn Account custody into an unavailable label. */
export function isPrivateLabelLifecycleFailureV1(error: unknown, signal?: AbortSignal): boolean {
    const reason = classifyAccountStorageReadFailure(error, signal);
    return reason === 'cancelled' || reason === 'scope-retired';
}

function rethrowLifecycleFailure(error: unknown, signal: AbortSignal | undefined): void {
    if (isPrivateLabelLifecycleFailureV1(error, signal)) throw error;
}

function assertLabelNotCancelled(signal?: AbortSignal): void {
    if (signal?.aborted) {
        throw signal.reason ?? new DOMException('The label operation was cancelled.', 'AbortError');
    }
}

function assertContextCurrent(context: Pick<PrivateLabelAccountContextV1, 'isCurrent'>, signal?: AbortSignal): void {
    assertLabelNotCancelled(signal);
    // A context owns its currentness decision. Convert its negative result to
    // the established lifecycle refusal so callers never render it as a
    // label-local decrypt failure; a context that already throws keeps that cause.
    if (!context.isCurrent()) {
        throw Object.assign(new Error('The Account context is no longer current.'), {
            code: 'action_account_scope_changed' as const,
        });
    }
}

export type PrivateLabelSealInputV1 = Readonly<{
    owner: PrivateLabelRecipientCensusOwnerV1;
    binding: PrivateLabelBindingV1;
    value: string;
    signal?: AbortSignal;
}>;
type PrivateLabelCensusRefusal = Readonly<{ error: 'encryption_unavailable' }>;

type PrivateLabelSealBatchInputV1 = Readonly<{
    owner: PrivateLabelRecipientCensusOwnerV1;
    labels: readonly Pick<PrivateLabelSealInputV1, 'binding' | 'value'>[];
    signal?: AbortSignal;
}>;

export type PrivateLabelOpenInputV1 = Readonly<{
    binding: PrivateLabelBindingV1;
    /** Established owner policy; never infer this from a binding or viewer Account mode. */
    readPolicy: PrivateLabelReadPolicyV1;
    /** Responses must be recipient-projected; stored Plain values remain openable locally for immediate previews. */
    label: PrivateLabelReadV1 | PrivateLabelStoredV1 | null | undefined;
    signal?: AbortSignal;
}>;

function readEncryptedRecipientEnvelope(label: PrivateLabelOpenInputV1['label']) {
    return label?.content.t === 'encrypted' && 'recipientEnvelope' in label
        ? label.recipientEnvelope
        : null;
}

/**
 * A captured Account transport plus its key opener. This lets Account Directory
 * use the same label cipher owner without borrowing the active Home scope.
 */
export type PrivateLabelAccountContextResponseV1 = Readonly<{
    ok: boolean;
    body: unknown;
}>;

export type PrivateLabelAccountContextV1 = Readonly<{
    accountId: string;
    homeId?: string | null;
    /** Directory label custody does not borrow the Home Account's enrollment. */
    enrollmentScope?: ServerAccountScope;
    accountLifetime?: ServerAccountScopeLifetime;
    invocationSignal?: AbortSignal;
    isCurrent: () => boolean;
    /** Captured Account mode is the authority for a new label; a census only names its audience. */
    resolveContentEncryptionMode: (signal?: AbortSignal) => Promise<'plain' | 'e2ee' | null>;
    request: (path: string, init: RequestInit, signal?: AbortSignal) => Promise<PrivateLabelAccountContextResponseV1 | null>;
    readXWingPublicKey?: (signal?: AbortSignal) => Promise<Uint8Array | null | undefined>;
    decryptEncryptionKey?: (encryptedDataKey: string, signal?: AbortSignal) => Promise<Uint8Array | null>;
}>;

/**
 * The bounded Action owns this context's credential watch, cached Account
 * material, and disposal. A label collection borrows it without recapturing
 * an ambient Home for every row.
 */
export type PrivateLabelActionAccountContextV1 = Pick<LazyActionAccountContext,
    'accountId' | 'assertCurrent' | 'request' | 'resolveAccountEncryption' | 'serverId'>
    & Partial<Pick<LazyActionAccountContext, 'serverIdentityId' | 'accountLifetime' | 'invocationSignal'>>;

/**
 * The only UI owner for label sealing/opening: it asks the Home for the exact current
 * Saved Secret-compatible audience and leaves envelope admission to the server mutation.
 */
export function createPrivateLabelClientForAccountContext(context: PrivateLabelAccountContextV1) {
    async function requestRecipientCensus(owner: PrivateLabelRecipientCensusOwnerV1, signal?: AbortSignal) {
        assertContextCurrent(context, signal);
        const request = PrivateLabelRecipientCensusRequestV1Schema.safeParse({ owner });
        if (!request.success || !context.accountId.trim()) return null;
        // Preserve a captured transport's typed refusal. A caller needs its original
        // status/code to distinguish a rejected census from an unavailable label.
        const response = await context.request(PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request.data), signal,
        }, signal);
        assertContextCurrent(context, signal);
        if (!response) return null;
        if (!response.ok && response.body && typeof response.body === 'object'
            && 'error' in response.body && response.body.error === 'encryption_unavailable') {
            return { error: response.body.error } satisfies PrivateLabelCensusRefusal;
        }
        const census = PrivateLabelRecipientCensusResponseV1Schema.safeParse(response.body);
        return response.ok && census.success ? census.data : null;
    }

    async function sealManyWithRefusal(input: PrivateLabelSealBatchInputV1): Promise<PrivateLabelStoredV1[] | PrivateLabelCensusRefusal | null> {
        assertContextCurrent(context, input.signal);
        if (context.enrollmentScope) {
            await waitForAccountPqSelfEnrollment(context.enrollmentScope, {
                accountLifetime: context.accountLifetime, signal: input.signal ?? context.invocationSignal,
            });
            assertContextCurrent(context, input.signal);
        }
        const census = await requestRecipientCensus(input.owner, input.signal);
        if (!census || 'error' in census) return census;
        let contentEncryptionMode: 'plain' | 'e2ee' | null;
        try {
            contentEncryptionMode = await context.resolveContentEncryptionMode(input.signal);
        } catch (error) {
            rethrowLifecycleFailure(error, input.signal);
            return null;
        }
        assertContextCurrent(context, input.signal);
        if (!contentEncryptionMode) return null;
        // The authenticated captured Account decides encryption mode. The census is
        // an audience read and must agree before any label content is created.
        if (census.contentEncryptionMode !== contentEncryptionMode) return null;
        try {
            assertContextCurrent(context, input.signal);
            const labels: PrivateLabelStoredV1[] = [];
            for (const label of input.labels) {
                if (contentEncryptionMode === 'plain') {
                    labels.push(sealPrivateLabelV1({ mode: 'plain', binding: label.binding, value: label.value }));
                    continue;
                }
                const dataKey = getRandomBytes(tweetnacl.secretbox.keyLength);
                try {
                    const prepared = await sealSavedSecretResourceRecipientEnvelopesV1({
                        recipients: census.recipients, purpose: 'private-label', homeId: context.homeId, freshKey: true,
                        actor: { accountId: context.accountId, readXWingPublicKey: async () => context.readXWingPublicKey?.(input.signal) },
                        admits: admitPrivateLabelRecipientsV1(input.owner, context.accountId),
                        resourceDataKey: dataKey,
                        randomBytes: getRandomBytes,
                    });
                    // A fresh DEK needs every exact census recipient. `prepared` belongs to a
                    // different persisted resource and cannot be borrowed for this label.
                    if (prepared.length !== census.recipients.length) return null;
                    labels.push(sealPrivateLabelV1({
                        mode: 'e2ee', binding: label.binding, value: label.value, dataKey,
                        ...(input.owner.kind === 'team' ? { teamId: input.owner.teamId } : {}),
                        recipients: prepared.map((recipient) => ({
                            accountId: recipient.recipientAccountId,
                            envelope: {
                                encryptedDataKey: recipient.encryptedDataKey,
                                recipientContentPublicKeyFingerprint: recipient.recipientContentPublicKeyFingerprint,
                            },
                        })),
                        randomBytes: getRandomBytes,
                    }));
                } finally {
                    dataKey.fill(0);
                }
            }
            assertContextCurrent(context, input.signal);
            return labels;
        } catch (error) {
            if (error instanceof AccountRecipientKeyUnavailableError) throw error;
            rethrowLifecycleFailure(error, input.signal);
            return null;
        }
    }

    async function sealMany(input: PrivateLabelSealBatchInputV1): Promise<PrivateLabelStoredV1[] | null> {
        const result = await sealManyWithRefusal(input);
        return Array.isArray(result) ? result : null;
    }

    async function sealWithRefusal(input: PrivateLabelSealInputV1): Promise<PrivateLabelStoredV1 | PrivateLabelCensusRefusal | null> {
        const result = await sealManyWithRefusal({ owner: input.owner, labels: [{ binding: input.binding, value: input.value }],
            ...(input.signal ? { signal: input.signal } : {}) });
        return Array.isArray(result) ? result[0] ?? null : result;
    }

    async function seal(input: PrivateLabelSealInputV1): Promise<PrivateLabelStoredV1 | null> {
        const result = await sealWithRefusal(input);
        return result && 'error' in result ? null : result;
    }

    async function open(input: PrivateLabelOpenInputV1): Promise<string | null> {
        assertContextCurrent(context, input.signal);
        if (!input.label) return null;
        if (input.label.content.t === 'plain') {
            return openPrivateLabelV1({ binding: input.binding, label: input.label, readPolicy: input.readPolicy });
        }
        const envelope = readEncryptedRecipientEnvelope(input.label);
        if (!envelope || !context.decryptEncryptionKey) return null;
        try {
            const dataKey = await context.decryptEncryptionKey(envelope.encryptedDataKey, input.signal);
            assertContextCurrent(context, input.signal);
            return dataKey ? openPrivateLabelV1({ ...input, dataKey }) : null;
        } catch (error) {
            rethrowLifecycleFailure(error, input.signal);
            return null;
        }
    }

    /** Gives a Team label's key to the members the Home names, without reauthoring content, when the label itself names that Team. */
    async function rewrap(input: Readonly<{
        binding: PrivateLabelBindingV1;
        label: PrivateLabelReadV1;
        teamId: string;
        recipients: readonly SavedSecretResourceEnvelopeCensusRecipientV1[];
        signal?: AbortSignal;
    }>): Promise<PrivateLabelStoredV1 | null> {
        assertContextCurrent(context, input.signal);
        if (input.label.content.t !== 'encrypted' || !input.label.recipientEnvelope || !context.decryptEncryptionKey) return null;
        try {
            const dataKey = await context.decryptEncryptionKey(input.label.recipientEnvelope.encryptedDataKey, input.signal);
            assertContextCurrent(context, input.signal);
            if (!dataKey || !isPrivateLabelOfTeamV1({ binding: input.binding, content: input.label.content, dataKey, teamId: input.teamId })) return null;
            const prepared = await sealSavedSecretResourceRecipientEnvelopesV1({ recipients: input.recipients,
                resourceDataKey: dataKey, randomBytes: getRandomBytes, purpose: 'private-label', homeId: context.homeId,
                actor: { accountId: context.accountId, readXWingPublicKey: async () => context.readXWingPublicKey?.(input.signal) },
                admits: admitPrivateLabelRecipientsV1({ kind: 'team', teamId: input.teamId }) });
            assertContextCurrent(context, input.signal);
            if (!prepared.length || prepared.length !== input.recipients.length) return null;
            return { content: input.label.content, recipients: prepared.map(recipient => ({
                accountId: recipient.recipientAccountId,
                envelope: { encryptedDataKey: recipient.encryptedDataKey,
                    recipientContentPublicKeyFingerprint: recipient.recipientContentPublicKeyFingerprint },
            })) };
        } catch (error) {
            rethrowLifecycleFailure(error, input.signal);
            return null;
        }
    }

    return { requestRecipientCensus, seal, sealWithRefusal, sealMany, open, rewrap };
}

/**
 * Bind a label client to an Action's already-captured Account. The caller owns
 * the Action lifetime and must dispose it after the enclosing operation.
 */
export function createPrivateLabelClientForActionAccountContext(account: PrivateLabelActionAccountContextV1) {
    return createPrivateLabelClientForAccountContext({
        accountId: account.accountId,
        homeId: account.serverIdentityId,
        enrollmentScope: { serverId: account.serverId, accountId: account.accountId },
        accountLifetime: account.accountLifetime,
        invocationSignal: account.invocationSignal,
        isCurrent: () => {
            account.assertCurrent();
            return true;
        },
        resolveContentEncryptionMode: async (signal) => {
            const { accountMode, encryption } = await account.resolveAccountEncryption(signal);
            // Keep the same current-key proof as the ordinary Home adapter:
            // an E2EE mode alone cannot authorize a writer.
            if (accountMode === 'e2ee' && !encryption) return null;
            account.assertCurrent();
            return accountMode;
        },
        request: async (path, init) => {
            const response = await account.request(path, init, { retry: 'none' });
            const body = await response.json().catch(() => null);
            account.assertCurrent();
            return { ok: response.ok, body };
        },
        readXWingPublicKey: async signal => {
            const { encryption } = await account.resolveAccountEncryption(signal);
            const publicKey = await encryption?.readOwnAccountXWingPublicKey();
            account.assertCurrent();
            return publicKey;
        },
        decryptEncryptionKey: async (encryptedDataKey, signal) => {
            const { encryption } = await account.resolveAccountEncryption(signal);
            const dataKey = encryption
                ? await encryption.decryptEncryptionKey(encryptedDataKey, {
                    serverId: account.serverId,
                    accountId: account.accountId,
                    dataKeyPurpose: 'private-label', workClass: 'interactive',
                    signal,
                })
                : null;
            account.assertCurrent();
            return dataKey;
        },
    });
}

/** Open one Home batch with one captured Account and one key resolution. */
export async function openPrivateLabelBatch(
    scope: ServerAccountScope,
    inputs: readonly Omit<PrivateLabelOpenInputV1, 'signal'>[],
    signal?: AbortSignal,
): Promise<readonly (string | null)[]> {
    assertLabelNotCancelled(signal);
    if (inputs.some(input => readEncryptedRecipientEnvelope(input.label))) {
        let account: LazyActionAccountContext | undefined;
        try {
            const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
            account = await captureLazyActionAccountContext(scope.serverId, signal);
            const matchesAccount = account.accountId === scope.accountId;
            assertContextCurrent({ isCurrent: () => matchesAccount }, signal);

            // The resolved material belongs to this batch only. Every envelope borrows
            // the same resolution and still passes the Account's currentness check.
            const encryption = await account.resolveAccountEncryption(signal);
            const client = createPrivateLabelClientForActionAccountContext({
                ...account,
                resolveAccountEncryption: async () => encryption,
            });
            return await Promise.all(inputs.map(input => client.open({ ...input, signal })));
        } catch (error) {
            rethrowLifecycleFailure(error, signal);
        } finally {
            account?.dispose();
        }
    }

    // No recipient key is available or needed. The codec still decides which
    // Plain projections the owner policy admits.
    return inputs.map(input => openPrivateLabelV1(input));
}

/** The ordinary Home adapter is one account context; Directory supplies its own captured context. */
export function createPrivateLabelClient(scope: ServerAccountScope) {
    return createPrivateLabelClientForAccountContext({
        accountId: scope.accountId,
        homeId: getServerProfileById(scope.serverId)?.serverIdentityId,
        enrollmentScope: scope,
        isCurrent: () => true,
        resolveContentEncryptionMode: async (signal) => {
            const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
            const account = await captureLazyActionAccountContext(scope.serverId, signal);
            try {
                if (account.accountId !== scope.accountId) return null;
                const { accountMode, encryption } = await account.resolveAccountEncryption(signal);
                // A captured E2EE identity must prove the normal key guard too;
                // mode alone never authorizes a ciphertext writer.
                if (accountMode === 'e2ee' && !encryption) return null;
                account.assertCurrent();
                return accountMode;
            } catch (error) {
                rethrowLifecycleFailure(error, signal);
                return null;
            } finally {
                account.dispose();
            }
        },
        request: async (path, init, signal) => {
            const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
            const account = await captureLazyActionAccountContext(scope.serverId, signal);
            try {
                if (account.accountId !== scope.accountId) return null;
                const response = await account.request(path, init, { retry: 'none' });
                const body = await response.json().catch(() => null);
                account.assertCurrent();
                return { ok: response.ok, body };
            } catch (error) {
                rethrowLifecycleFailure(error, signal);
                return null;
            } finally {
                account.dispose();
            }
        },
        readXWingPublicKey: async signal => {
            const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
            const account = await captureLazyActionAccountContext(scope.serverId, signal);
            try {
                if (account.accountId !== scope.accountId) return null;
                const { encryption } = await account.resolveAccountEncryption(signal);
                const publicKey = await encryption?.readOwnAccountXWingPublicKey();
                account.assertCurrent();
                return publicKey;
            } finally {
                account.dispose();
            }
        },
        decryptEncryptionKey: async (encryptedDataKey, signal) => {
            const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
            const account = await captureLazyActionAccountContext(scope.serverId, signal);
            try {
                if (account.accountId !== scope.accountId) return null;
                const { encryption } = await account.resolveAccountEncryption(signal);
                const dataKey = encryption
                    ? await encryption.decryptEncryptionKey(encryptedDataKey, {
                        serverId: scope.serverId, accountId: scope.accountId, signal,
                        dataKeyPurpose: 'private-label', workClass: 'interactive',
                    })
                    : null;
                account.assertCurrent();
                return dataKey;
            } catch (error) {
                rethrowLifecycleFailure(error, signal);
                return null;
            } finally {
                account.dispose();
            }
        },
    });
}


/** Semantic Action consumers borrow the enclosing Action's Account; no ambient recapture. */
export function createPrivateLabelActionOpener(
    account: PrivateLabelActionAccountContextV1,
): NonNullable<ActionExecutorDeps['privateLabelOpen']> {
    const labels = createPrivateLabelClientForActionAccountContext(account);
    return async (request, context) => await labels.open({ ...request,
        ...((request.signal ?? context.signal) ? { signal: request.signal ?? context.signal } : {}),
    });
}

/** Semantic effects use the same captured client, mode and census as ordinary label authors. */
export function createPrivateLabelActionPreparer(
    account: PrivateLabelActionAccountContextV1,
): NonNullable<ActionExecutorDeps['privateLabelPrepare']> {
    const labels = createPrivateLabelClientForActionAccountContext(account);
    return async (request, context) => {
        const prepared = await labels.sealMany({ ...request,
            ...((request.signal ?? context.signal) ? { signal: request.signal ?? context.signal } : {}),
        });
        if (!prepared) throw Object.assign(new Error('The private label is unavailable.'), { code: 'private_label_unavailable' });
        return prepared;
    };
}
