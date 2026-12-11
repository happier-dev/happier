import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { AccountRecipientKeyUnavailableError, requireOwnAccountSealRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    readConditionalHttpCache,
    resolveHttpConditionalScope,
    runCoalescedConditionalHttpRequest,
    writeConditionalHttpCache,
} from '@/sync/api/httpConditionalCache';

const ACCOUNT_ENCRYPTION_CURRENTNESS_CACHE_NAMESPACE = 'account-encryption-currentness';

/** The caller's own Account recipient: the Home supplies the current proof, local custody decides the key. */
export async function readAccountResourceSealRecipient(input: Readonly<{
    request: (path: string, init?: RequestInit) => Promise<Response>;
    homeId: string | null | undefined;
    accountId: string | null | undefined;
    readLocalXWingPublicKey: () => Promise<Uint8Array | null | undefined>;
    signal?: AbortSignal;
    assertCurrent?: () => void;
}>) {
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
    const cacheKey = buildHttpConditionalCacheKey(scope, ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1);
    const currentness = await runCoalescedConditionalHttpRequest(cacheKey, async (sharedSignal) => {
        sharedSignal.throwIfAborted();
        const cached = readConditionalHttpCache<ReturnType<typeof AccountEncryptionCurrentnessResponseSchema.parse>>(cacheKey);
        const response = await request(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, {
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
            throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
        }
        const parsed = AccountEncryptionCurrentnessResponseSchema.safeParse(await response.json());
        if (!parsed.success) {
            throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
        }
        const etag = response.headers?.get?.('etag')?.trim();
        writeConditionalHttpCache(scope, cacheKey, etag ? { etag, value: parsed.data } : null);
        return parsed.data;
    }, signal);
    assertCurrent?.();
    signal?.throwIfAborted();
    if (currentness.mode !== 'e2ee' || !currentness.signedXWingRecipient) {
        throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
    }
    const { signedXWingRecipient } = currentness;
    const xWingPublicKey = await input.readLocalXWingPublicKey();
    const recipient = await requireOwnAccountSealRecipientV1({ signedXWingRecipient, homeId,
        own: xWingPublicKey ? { accountId, xWingPublicKey } : null });
    assertCurrent?.();
    signal?.throwIfAborted();
    return { ...recipient, signedXWingRecipient };
}
