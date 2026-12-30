import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessErrorResponseSchema, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { AccountRecipientKeyUnavailableError, requireAccountSealCurrentnessProofV1, requireOwnAccountSealRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { waitForAccountPqSelfEnrollment } from '@/auth/flows/accountPqSelfEnrollment';
import { HappyError } from '@/utils/errors/errors';
import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    readConditionalHttpCache,
    resolveHttpConditionalScope,
    runCoalescedConditionalHttpRequest,
    writeConditionalHttpCache,
} from '@/sync/api/httpConditionalCache';

const ACCOUNT_ENCRYPTION_CURRENTNESS_CACHE_NAMESPACE = 'account-encryption-currentness';

type AccountResourceSealReadInput = Readonly<{
    request: (path: string, init?: RequestInit) => Promise<Response>;
    homeId: string | null | undefined;
    accountId: string | null | undefined;
    signal?: AbortSignal;
    assertCurrent?: () => void;
}>;

/** Read the Home's signing and recipient witness for the captured Account. */
export async function readAccountResourceSealCurrentness(input: AccountResourceSealReadInput) {
    const { request, homeId, accountId, signal, assertCurrent } = input;
    if (!homeId || !accountId) throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
    assertCurrent?.();
    signal?.throwIfAborted();
    const scope = resolveHttpConditionalScope({
        namespace: ACCOUNT_ENCRYPTION_CURRENTNESS_CACHE_NAMESPACE,
        serverId: homeId,
        accountId,
        request,
    });
    const cacheKey = buildHttpConditionalCacheKey(scope, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1);
    const currentness = await runCoalescedConditionalHttpRequest(cacheKey, async (sharedSignal) => {
        sharedSignal.throwIfAborted();
        const cached = readConditionalHttpCache<ReturnType<typeof AccountEncryptionCurrentnessResponseSchema.parse>>(cacheKey);
        const response = await request(ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, {
            method: 'GET',
            ...(cached ? { headers: { 'If-None-Match': cached.etag } } : {}),
            signal: sharedSignal,
        });
        if (response.status === 304 && cached) {
            return cached.value;
        }
        if (!response.ok) {
            if (response.status === 401 || response.status === 403 || response.status === 404) {
                deleteConditionalHttpCacheEntry(cacheKey);
            }
            if (response.status === 400) {
                const refusal = AccountEncryptionCurrentnessErrorResponseSchema.safeParse(await response.json().catch(() => null));
                if (refusal.success && refusal.data.recipientEnvelopeReadiness.status === 'unavailable') {
                    throw new AccountRecipientKeyUnavailableError(refusal.data.recipientEnvelopeReadiness.reason);
                }
            }
            throw new HappyError('Account encryption currentness is unavailable', response.status >= 500, {
                code: 'account_encryption_currentness_unavailable', status: response.status,
            });
        }
        const parsed = AccountEncryptionCurrentnessResponseSchema.safeParse(await response.json().catch(() => null));
        if (!parsed.success) {
            throw new HappyError('Account encryption currentness response is invalid', false, {
                code: 'account_encryption_currentness_unavailable', status: response.status,
            });
        }
        const etag = response.headers?.get?.('etag')?.trim();
        writeConditionalHttpCache(scope, cacheKey, etag ? { etag, value: parsed.data } : null);
        return parsed.data;
    }, signal);
    assertCurrent?.();
    signal?.throwIfAborted();
    return currentness;
}

/** The caller's own Account recipient: the Home supplies the current proof, local custody decides the key. */
export async function readAccountResourceSealRecipient(input: AccountResourceSealReadInput & Readonly<{
    readLocalXWingPublicKey: () => Promise<Uint8Array | null | undefined>;
}>) {
    const { homeId, accountId, signal, assertCurrent } = input;
    if (!homeId || !accountId) throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
    await waitForAccountPqSelfEnrollment({ serverId: homeId, accountId }, { signal });
    const currentness = await readAccountResourceSealCurrentness(input);
    const signedXWingRecipient = requireAccountSealCurrentnessProofV1(currentness);
    const xWingPublicKey = await input.readLocalXWingPublicKey();
    const recipient = await requireOwnAccountSealRecipientV1({ signedXWingRecipient, homeId,
        own: xWingPublicKey ? { accountId, xWingPublicKey } : null });
    assertCurrent?.();
    signal?.throwIfAborted();
    return { ...recipient, signedXWingRecipient };
}
