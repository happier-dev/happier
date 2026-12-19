import type { AuthCredentials } from "@/auth/storage/tokenStorage";
import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    invalidateConditionalHttpCacheForScope,
    readConditionalHttpCache,
    resolveHttpConditionalScope,
    runCoalescedConditionalHttpRequest,
    writeConditionalHttpCache,
} from "@/sync/api/httpConditionalCache";
import { serverFetch, type ServerFetch } from "@/sync/http/client";
import { AccountPetCreateResponseV1Schema, AccountPetDeleteResponseV1Schema, AccountPetAssetReadResponseV1Schema,
    PetAssetMediaTypeV1Schema, type AccountPetCreateRequestV1,
    type AccountPetLibraryEntryV1, type PetAssetMediaTypeV1 } from '@happier-dev/protocol/pets/accountLibrary';
import { validateAccountPetCreateRequestV1 } from '@happier-dev/protocol/pets/accountPetCreateValidation';
import { createAccountPetLibraryReaderV1, sealAccountPetPackageV1 } from '@happier-dev/protocol/pets/accountPetEncryptionV1';
import { findMatchingAccountPetV1 } from '@happier-dev/protocol/pets/portablePetV1';
import { getRandomBytes } from '@/platform/cryptoRandom';
import type { AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { inspectPetAtlasImage } from '@/sync/domains/pets/inspectPetAtlasImage';
import { resolveAccountPetReadAdmission, type AccountPetReadOptions } from '@/sync/domains/pets/resolveAccountPetReadAdmission';

import {
    AccountPetsListResponseSchema,
    type AccountPetsListResponse,
} from "@/sync/domains/pets/accountPetLibraryTypes";

/** The library as this client reads it: E2EE entries arrive opened; failed opens are omitted. */
export type OpenedAccountPetsListResponse =
    | Readonly<{ ok: true; pets: AccountPetLibraryEntryV1[] }>
    | Extract<AccountPetsListResponse, { ok: false }>;

export type AccountPetCreateResult =
    | Readonly<{ ok: true; pet: AccountPetLibraryEntryV1; reused?: true }>
    | Readonly<{ ok: false; errorCode: string; error: string; details?: unknown }>;

const ACCOUNT_PETS_CACHE_NAMESPACE = 'account-pets-v1';
const ACCOUNT_PETS_ROUTE = '/v1/account/pets';
const UNAVAILABLE = { ok: false, errorCode: 'custom_pet_sync_unavailable', error: 'custom_pet_sync_unavailable' } as const;

function resolveAccountPetsConditionalScope(
    credentials: AuthCredentials,
    options: Readonly<{ request?: object; serverId?: string; serverUrl?: string }> = {},
) {
    return resolveHttpConditionalScope({
        namespace: ACCOUNT_PETS_CACHE_NAMESPACE,
        token: credentials.token,
        credentials,
        ...(options.serverId ? { serverId: options.serverId } : {}),
        ...(options.serverUrl ? { endpointUrl: options.serverUrl } : {}),
        ...(options.request ? { request: options.request } : {}),
    });
}

export async function listAccountPets(
    credentials: AuthCredentials,
    options: AccountPetReadOptions = {},
): Promise<OpenedAccountPetsListResponse> {
    const request = options.request ?? serverFetch;
    const admission = await resolveAccountPetReadAdmission(credentials, options);
    if (admission.status === 'unavailable') return UNAVAILABLE;
    return readOpenedAccountPets(credentials, admission.account, request, options.signal, options);
}

async function readOpenedAccountPets(
    credentials: AuthCredentials,
    account: AccountScopedStorageContext,
    request: ServerFetch,
    signal?: AbortSignal,
    scopeOptions: Readonly<{ serverId?: string; serverUrl?: string }> = {},
): Promise<OpenedAccountPetsListResponse> {
    const scope = resolveAccountPetsConditionalScope(credentials, {
        request,
        serverId: scopeOptions.serverId,
        serverUrl: scopeOptions.serverUrl,
    });
    const cacheKey = buildHttpConditionalCacheKey(scope, ACCOUNT_PETS_ROUTE);
    const parsed = await runCoalescedConditionalHttpRequest(cacheKey, async (sharedSignal, isCurrent) => {
        const cached = readConditionalHttpCache<AccountPetsListResponse>(cacheKey);
        const response = await request(ACCOUNT_PETS_ROUTE, {
            headers: {
                Authorization: `Bearer ${credentials.token}`,
                ...(cached ? { 'If-None-Match': cached.etag } : {}),
            },
            signal: sharedSignal,
        }, { includeAuth: false, retry: "none" });

        if (response.status === 304) {
            if (cached) {
                const nextEtag = response.headers?.get?.('etag')?.trim() || cached.etag;
                if (isCurrent() && nextEtag !== cached.etag) {
                    writeConditionalHttpCache(scope, cacheKey, { etag: nextEtag, value: cached.value });
                }
                return cached.value;
            }
            deleteConditionalHttpCacheEntry(cacheKey);
            throw new Error('Account pets request failed: 304');
        }
        if (!response.ok) {
            if (response.status === 401 || response.status === 403) {
                invalidateConditionalHttpCacheForScope(scope);
            } else if (isCurrent() && response.status === 404) {
                writeConditionalHttpCache(scope, cacheKey, null);
            }
        }

        const raw = await response.json();
        const nextParsed = AccountPetsListResponseSchema.parse(raw);
        if (!response.ok && nextParsed.ok) {
            throw new Error(`Account pets request failed: ${response.status}`);
        }
        if (response.ok && nextParsed.ok && isCurrent()) {
            const etag = response.headers?.get?.('etag')?.trim();
            writeConditionalHttpCache(scope, cacheKey, etag ? { etag, value: nextParsed } : null);
        }
        return nextParsed;
    }, signal);
    if (!parsed.ok) return parsed;
    // A mode mismatch or an entry that fails to open settles missing, so faces keep their seeded fallback.
    const reader = createAccountPetLibraryReaderV1(account, account.readPredecessorHistory);
    try {
        const opened = await Promise.all(parsed.pets.map(entry => reader.openEntry(entry)));
        signal?.throwIfAborted();
        return { ok: true, pets: opened.filter(pet => pet !== null) };
    } finally { reader.dispose(); }
}

/**
 * The Account create owner for UI writers. Plain Accounts send the package for Home
 * validation; E2EE Accounts validate here with the protocol owner, then seal it under
 * the Account envelope, because the Home sees only ciphertext.
 */
export async function createAccountPet(credentials: AuthCredentials, input: AccountPetCreateRequestV1,
    options: AccountPetReadOptions & Readonly<{ request: ServerFetch }>): Promise<AccountPetCreateResult> {
    const admission = await resolveAccountPetReadAdmission(credentials, { ...options, usage: 'fresh-authority' });
    options.signal?.throwIfAborted();
    if (admission.status === 'unavailable') return UNAVAILABLE;
    let body: unknown = input;
    if (admission.account.mode === 'e2ee') {
        const validated = await validateAccountPetCreateRequestV1(input, { inspectAtlas: inspectPetAtlasImage });
        options.signal?.throwIfAborted();
        if (!validated.ok) return { ok: false, errorCode: validated.errorCode, error: validated.error, details: { reason: validated.reason } };
        // Registry imports already looked up the origin before acquiring package bytes.
        if (validated.request.origin.kind !== 'registry') {
            const library = await readOpenedAccountPets(credentials, admission.account, options.request, options.signal, options);
            options.signal?.throwIfAborted();
            if (!library.ok) return library;
            const existing = findMatchingAccountPetV1(library.pets, { kind: 'digest', digest: validated.packageDigest });
            if (existing) return { ok: true, pet: existing, reused: true };
        }
        const sealed = sealAccountPetPackageV1({ validated, material: admission.account.material, writePolicy: admission.account.writePolicy, randomBytes: getRandomBytes });
        if (!sealed.ok) return { ok: false, errorCode: sealed.errorCode, error: sealed.error, details: { reason: sealed.reason } };
        body = sealed.request;
    }
    const cacheScope = resolveAccountPetsConditionalScope(credentials, options);
    invalidateConditionalHttpCacheForScope(cacheScope);
    let response: Response;
    try {
        response = await options.request('/v1/account/pets', {
            method: 'POST', headers: { Authorization: `Bearer ${credentials.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(body), signal: options.signal,
        }, { includeAuth: false, retry: 'none' });
    } finally {
        invalidateConditionalHttpCacheForScope(cacheScope);
    }
    const result = AccountPetCreateResponseV1Schema.parse(await response.json());
    if (!result.ok) return result;
    const reader = createAccountPetLibraryReaderV1(admission.account, admission.account.readPredecessorHistory);
    try {
        const pet = await reader.openEntry(result.pet);
        options.signal?.throwIfAborted();
        if (!pet) return { ok: false, errorCode: 'internal_error', error: 'account_pet_unopenable' };
        return { ok: true, pet, ...(result.reused ? { reused: true as const } : {}) };
    } finally { reader.dispose(); }
}

/** Renderer and template authoring read the same authenticated Account asset. */
export async function readAccountPetSpritesheet(credentials: AuthCredentials, accountPetId: string,
    options: AccountPetReadOptions & Readonly<{
        request: ServerFetch;
        /** The opened entry's spritesheet; E2EE Accounts bind the decrypted bytes to it. */
        expected?: Readonly<{ mediaType: PetAssetMediaTypeV1; digest: string }>;
    }>): Promise<
        | Readonly<{ ok: true; mediaType: PetAssetMediaTypeV1; bytes: Uint8Array }>
        | Readonly<{ ok: false; errorCode: string; error: string }>
    > {
    const request: ServerFetch = (path, init, requestOptions) => options.request(path, { ...init, signal: options.signal }, requestOptions);
    const admission = await resolveAccountPetReadAdmission(credentials, { ...options, request });
    options.signal?.throwIfAborted();
    if (admission.status === 'unavailable') return { ok: false, errorCode: admission.reason, error: admission.reason };
    if (admission.account.mode === 'e2ee' && !options.expected) return UNAVAILABLE;
    const response = await request(`/v1/account/pets/${encodeURIComponent(accountPetId)}/spritesheet`, {
        headers: { Authorization: `Bearer ${credentials.token}` },
    }, { includeAuth: false, retry: 'none' });
    if (!response.ok) {
        const parsed = AccountPetAssetReadResponseV1Schema.safeParse(await response.json());
        if (parsed.success && !parsed.data.ok) return parsed.data;
        return { ok: false, errorCode: 'invalid_result', error: 'invalid_result' };
    }
    if (admission.account.mode === 'e2ee' && options.expected) {
        const reader = createAccountPetLibraryReaderV1(admission.account, admission.account.readPredecessorHistory);
        try {
            const bytes = await reader.openSpritesheet({ ciphertext: new Uint8Array(await response.arrayBuffer()), expected: options.expected });
            options.signal?.throwIfAborted();
            return bytes ? { ok: true, mediaType: options.expected.mediaType, bytes } : UNAVAILABLE;
        } finally { reader.dispose(); }
    }
    const mediaType = PetAssetMediaTypeV1Schema.safeParse(response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase());
    if (!mediaType.success) return { ok: false, errorCode: 'invalid_result', error: 'invalid_result' };
    return { ok: true, mediaType: mediaType.data, bytes: new Uint8Array(await response.arrayBuffer()) };
}

export async function deleteAccountPet(credentials: AuthCredentials, accountPetId: string,
    options: Readonly<{ request: ServerFetch; signal?: AbortSignal; serverId?: string; serverUrl?: string }>) {
    const cacheScope = resolveAccountPetsConditionalScope(credentials, options);
    invalidateConditionalHttpCacheForScope(cacheScope);
    let response: Response;
    try {
        response = await options.request(`/v1/account/pets/${encodeURIComponent(accountPetId)}`, {
            method: 'DELETE', headers: { Authorization: `Bearer ${credentials.token}` }, signal: options.signal,
        }, { includeAuth: false, retry: 'none' });
    } finally {
        invalidateConditionalHttpCacheForScope(cacheScope);
    }
    return AccountPetDeleteResponseV1Schema.parse(await response.json());
}
