import type { z } from 'zod/mini';
import {
    COMMUNITY_INDEX_PUBLISHER_CREDENTIAL_HTTP_PATH_V1,
    CommunityIndexPublisherCredentialV1Schema,
} from '@happier-dev/protocol/registries';
import {
    ACCOUNT_DIRECTORY_HOMES_HTTP_PATH_V1,
    ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1,
    ACCOUNT_DIRECTORY_PREFERRED_HOME_HTTP_PATH_V1,
    HOME_LOGIN_HTTP_PATH_V1,
    AccountDirectoryHomeDeleteResponseV1AnswerSchema,
    AccountDirectoryHomeDeleteRequestV1Schema,
    AccountDirectoryHomePutRequestV1Schema,
    AccountDirectoryHomePutResponseV1AnswerSchema,
    AccountDirectoryHomesResponseV1Schema,
    AccountDirectoryMeResponseV1Schema,
    AccountDirectoryPreferredHomePatchRequestV1Schema,
    AccountDirectoryPreferredHomePatchResponseV1Schema,
    AccountDirectoryLinkDeleteRequestV1Schema,
    AccountDirectoryLinkDeleteResponseV1Schema,
    AccountDirectoryLinkPutRequestV1Schema,
    AccountDirectoryLinkPutResponseV1Schema,
    AccountDirectoryLinkReadResponseV1Schema,
    AccountDirectoryRouteErrorResponseV1Schema,
    ACCOUNT_DIRECTORY_ERROR_CODES_V1,
    HomeConnectionDescriptorV1Schema,
    HomeLoginAssertionRequestV1Schema,
    HomeLoginAssertionResponseV1Schema,
    HomeLoginRedemptionRequestV1Schema,
    HomeLoginRedemptionResultV1Schema,
    buildAccountDirectoryHomeHttpPathV1,
    buildAccountDirectoryHomeLoginAssertionHttpPathV1,
    buildAccountDirectoryLinkHttpPathV1,
    type AccountDirectoryHomeEntryV1 as WireAccountDirectoryHomeEntryV1,
    type AccountDirectoryHomesResponseV1 as WireAccountDirectoryHomesResponseV1,
    type AccountDirectoryMeResponseV1,
    type HomeConnectionDescriptorV1,
    type HomeConnectionEndpointV1,
    type HomeLoginAssertionV1,
    type HomeLoginRedemptionResponseV1,
    type HomeLoginRedemptionResultV1,
    type AccountDirectoryLinkDeleteResponseV1,
    type AccountDirectoryLinkPutResponseV1,
    type AccountDirectoryErrorCodeV1,
} from '@happier-dev/protocol/auth/accountDirectory';
import type { OpenedAccountDirectoryHomeEntryV1 } from '@happier-dev/protocol/auth/openedAccountDirectoryHome';
import {
    ACCOUNT_DIRECTORY_PRIVATE_LABEL_RECIPIENT_CENSUS_PATH,
    ACCOUNT_DIRECTORY_PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
    PrivateLabelRecipientCensusResponseV1Schema,
} from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { homeTransportFields } from '@/sync/runtime/homeCarrier';
import { createPrivateLabelClientForAccountContext } from '@/sync/ops/privateLabels/privateLabelClient';
import { parseToken } from '@/utils/auth/parseToken';
import type { ServerFetch } from '@/sync/http/client';

export type AccountDirectoryHomeEntryV1 = OpenedAccountDirectoryHomeEntryV1;
export type ListedAccountDirectoryHomeEntryV1 = OpenedAccountDirectoryHomeEntryV1 & (
    | Readonly<{ labelUnreadable?: never }>
    | Readonly<{ label: null; labelUnreadable: true }>
);
export type AccountDirectoryHomesResponseV1 = Omit<WireAccountDirectoryHomesResponseV1, 'homes'> & Readonly<{
    homes: ListedAccountDirectoryHomeEntryV1[];
}>;

import { createServerFetchAtEndpoint } from '@/sync/http/client';
import {
    normalizeAccountDirectoryEndpoint,
} from '@/auth/accountDirectory/accountDirectoryCredentialStorage';
import type { AccountDirectoryCredentialCustody, AccountDirectoryCredentialTarget, AuthCredentials } from '@/auth/storage/tokenStorage';
import { captureAccountDirectoryCredentialCustody } from '@/auth/storage/tokenStorage';
import type { HomeAuthenticationTransport, HomeEnrollmentTransport } from '@/auth/enrollment/homeEnrollmentTransport';
import { ensureRecoveryAccountPqRecipientAtHome } from '@/auth/flows/enrollCreatedAccountPq';
import { withAccountServiceContactTransport } from '@/auth/accountDirectory/accountServiceContactTransport';
import type { AccountDirectoryAuthTransport } from '@/auth/accountDirectory/accountDirectoryAuthClient';

export const HomeLoginAssertionV1Schema = HomeLoginAssertionResponseV1Schema;
export { HomeConnectionDescriptorV1Schema, HomeLoginAssertionResponseV1Schema as HomeLoginAssertionSchema };
export type {
    AccountDirectoryMeResponseV1,
    HomeConnectionDescriptorV1,
    HomeConnectionEndpointV1,
    HomeLoginAssertionV1,
    HomeLoginRedemptionResponseV1,
    HomeLoginRedemptionResultV1,
};

export class AccountDirectoryRequestError extends Error {
    readonly status: number;
    readonly code?: AccountDirectoryErrorCodeV1;
    readonly transient: boolean;

    constructor(status: number, code?: AccountDirectoryErrorCodeV1) {
        super(`Account Service request failed (${status}${code ? `: ${code}` : ''})`);
        this.name = 'AccountDirectoryRequestError';
        this.status = status;
        this.code = code;
        this.transient = status === 408 || status === 429 || status >= 500;
    }
}

export class AccountDirectoryResponseError extends Error {
    constructor(readonly operation: string) {
        super(`Invalid Account Directory response (${operation})`);
        this.name = 'AccountDirectoryResponseError';
    }
}

export function isAccountDirectoryRelinkConflict(error: unknown): boolean {
    return error instanceof AccountDirectoryRequestError
        && error.status === 409
        && error.code === ACCOUNT_DIRECTORY_ERROR_CODES_V1.invalidRequest;
}

function normalizeTarget(target: AccountDirectoryCredentialTarget): Readonly<{
    endpoint: string;
    serverIdentityId: string;
}> {
    const normalized = normalizeAccountDirectoryEndpoint(target.endpoint);
    if (!normalized) throw new Error('Invalid Account Service endpoint');
    const serverIdentityId = target.serverIdentityId.trim();
    if (!serverIdentityId) throw new Error('Account Service identity is required');
    return { endpoint: normalized, serverIdentityId };
}

async function readErrorCode(response: Response): Promise<AccountDirectoryErrorCodeV1 | undefined> {
    try {
        const payload: unknown = await response.json();
        const parsed = AccountDirectoryRouteErrorResponseV1Schema.safeParse(payload);
        return parsed.success ? parsed.data.error : undefined;
    } catch {
        return undefined;
    }
}

async function readDirectoryResponse<T>(response: Response, path: string, schema: z.ZodMiniType<T>): Promise<T> {
    if (!response.ok) throw new AccountDirectoryRequestError(response.status, await readErrorCode(response));
    const parsed = schema.safeParse(await response.json());
    if (!parsed.success) throw new Error(`Invalid Account Service response for ${path}`);
    return parsed.data;
}

/** Reads the Account projected for a newly redeemed credential before its local custody is committed. */
export async function readDirectoryAccountForSignIn(request: ServerFetch, signal?: AbortSignal): Promise<AccountDirectoryMeResponseV1> {
    const path = ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1;
    const response = await request(path, { signal }, { includeAuth: true, retry: 'none' });
    return await readDirectoryResponse(response, path, AccountDirectoryMeResponseV1Schema);
}

export type AccountDirectoryClient = ReturnType<typeof createAccountDirectoryClient>;

export function createAccountDirectoryClient(
    target: AccountDirectoryCredentialTarget,
    transport: AccountDirectoryAuthTransport = {},
    credentialCustody?: AccountDirectoryCredentialCustody,
) {
    const { endpoint: baseUrl, serverIdentityId } = normalizeTarget(target);
    const credentialTarget = { endpoint: baseUrl, serverIdentityId };
    const custody = credentialCustody ?? captureAccountDirectoryCredentialCustody(credentialTarget);
    const requestResponse = async <T>(
        path: string, init: RequestInit | undefined, read: (response: Response, transport: HomeAuthenticationTransport) => Promise<T>, onIssued?: () => void,
    ): Promise<T> => {
        if (!path.startsWith('/v1/account-directory/') && !(path === '/v1/account/encryption' && init?.method === 'PATCH')) {
            throw new Error('Account Service path is not an Account Directory route');
        }
        const credentials = await custody.read();
        if (!custody.isCurrent()) throw new Error('Account Service credential custody superseded');
        const headers = new Headers(init?.headers);
        headers.set('Accept', 'application/json');
        return await withAccountServiceContactTransport(baseUrl, { ...transport, serverIdentityId, signal: init?.signal ?? undefined }, async resolved => {
            const fetchAtEndpoint = createServerFetchAtEndpoint({
                endpointUrl: baseUrl,
                ...homeTransportFields(resolved),
                serverId: serverIdentityId,
                credentials,
            });
            const response = await custody.issue(async () => await fetchAtEndpoint(
                path,
                { ...init, headers },
                { includeAuth: Boolean(credentials), retry: 'none', ...(onIssued ? { onIssued } : {}) },
            ));
            return await read(response, resolved);
        });
    };
    const request = async <T>(path: string, init: RequestInit | undefined, schema: z.ZodMiniType<T>): Promise<T> =>
        await requestResponse(path, init, response => readDirectoryResponse(response, path, schema));

    async function privateLabels(reportedMode?: AccountDirectoryMeResponseV1['encryptionMode']) {
        const credentials = await custody.read();
        if (!credentials || !custody.isCurrent()) throw new AccountDirectoryResponseError('home_label_credentials_unavailable');
        const accountId = parseToken(credentials.token);
        const contentEncryptionMode = await custody.resolveContentEncryptionMode(
            async signal => reportedMode ?? (await request(ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1,
                { signal }, AccountDirectoryMeResponseV1Schema)).encryptionMode,
        );
        return {
            accountId,
            contentEncryptionMode,
            client: createPrivateLabelClientForAccountContext({
                accountId,
                homeId: serverIdentityId,
                isCurrent: custody.isCurrent,
                resolveContentEncryptionMode: async () => contentEncryptionMode,
                request: async (_path, init) => ({
                    ok: true,
                    body: await request(contentEncryptionMode === 'e2ee'
                        ? ACCOUNT_DIRECTORY_PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH : ACCOUNT_DIRECTORY_PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, init,
                        PrivateLabelRecipientCensusResponseV1Schema),
                }),
                readXWingPublicKey: custody.readXWingPublicKey,
                decryptEncryptionKey: custody.decryptEncryptionKey,
            }),
        };
    }

    async function openHome(
        entry: WireAccountDirectoryHomeEntryV1,
        labelContext: Awaited<ReturnType<typeof privateLabels>> | undefined,
        labelPolicy: 'required' | 'allow-unreadable-encrypted' = 'required',
    ): Promise<ListedAccountDirectoryHomeEntryV1> {
        // Bootstrap can publish a descriptor before any client owns its label.
        if (entry.label === null) return { ...entry, label: null };
        const { client, contentEncryptionMode } = labelContext ?? await privateLabels();
        if (!contentEncryptionMode) throw new AccountDirectoryResponseError('home_label_unavailable');
        const label = await client.open({
            readPolicy: { kind: 'account-owned', contentEncryptionMode },
            binding: { entity: 'account_directory_home', field: 'label', id: entry.homeServerIdentityId },
            label: entry.label,
        });
        if (label !== null) return { ...entry, label };
        if (labelPolicy === 'allow-unreadable-encrypted'
            && contentEncryptionMode === 'e2ee' && entry.label.content.t === 'encrypted') {
            return { ...entry, label: null, labelUnreadable: true };
        }
        throw new AccountDirectoryResponseError('home_label_unavailable');
    }

    async function prepareHome(home: Readonly<{
        homeServerIdentityId: string;
        label: string;
        connectionDescriptor: HomeConnectionDescriptorV1;
    }>, reportedMode?: AccountDirectoryMeResponseV1['encryptionMode']): Promise<() => Promise<OpenedAccountDirectoryHomeEntryV1>> {
        const labelContext = await privateLabels(reportedMode);
        const { accountId, client } = labelContext;
        const label = await client.seal({
            owner: { kind: 'account', accountId },
            binding: { entity: 'account_directory_home', field: 'label', id: home.homeServerIdentityId },
            value: home.label,
        });
        if (!label) throw new AccountDirectoryResponseError('home_label_sealing_unavailable');
        const body = AccountDirectoryHomePutRequestV1Schema.parse({ v: 1, label, connectionDescriptor: home.connectionDescriptor });
        return async () => {
            const entry = await request(buildAccountDirectoryHomeHttpPathV1(home.homeServerIdentityId), {
                method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
            }, AccountDirectoryHomePutResponseV1AnswerSchema);
            return await openHome(entry, labelContext);
        };
    }

    async function putHome(home: Parameters<typeof prepareHome>[0]): Promise<OpenedAccountDirectoryHomeEntryV1> {
        return await (await prepareHome(home))();
    }

    async function ensureRecoveryRecipient(input: Readonly<{
        accountId: string;
        recoverySecret: Uint8Array;
        isCurrent: () => boolean;
    }>): Promise<void> {
        await ensureRecoveryAccountPqRecipientAtHome((path, init, consume) =>
            requestResponse(path, init, async response => {
                if (!response.ok && response.status !== 409) {
                    throw new AccountDirectoryRequestError(response.status, await readErrorCode(response));
                }
                return await consume(response);
            }), {
            homeId: serverIdentityId,
            accountId: input.accountId,
            recoverySecret: input.recoverySecret,
            credentialIsCurrent: async () => input.isCurrent() && custody.isCurrent(),
        });
    }

    async function listHomes(reportedMode?: AccountDirectoryMeResponseV1['encryptionMode']): Promise<AccountDirectoryHomesResponseV1> {
        const result = await request(ACCOUNT_DIRECTORY_HOMES_HTTP_PATH_V1, undefined, AccountDirectoryHomesResponseV1Schema);
        const labelContext = result.homes.some(entry => entry.label !== null) ? await privateLabels(reportedMode) : undefined;
        const homes = await Promise.all(result.homes.map(entry => openHome(entry, labelContext, 'allow-unreadable-encrypted')));
        return { ...result, homes };
    }

    return {
        endpoint: baseUrl,
        serverIdentityId,
        isCurrent: custody.isCurrent,
        logout: custody.logout,
        request,
        requestResponse,
        getMe: (signal?: AbortSignal) => request(ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1, { signal }, AccountDirectoryMeResponseV1Schema),
        listHomes,
        prepareHome,
        putHome,
        ensureRecoveryRecipient,
        publishHomeDescriptor: async (home: Readonly<{
            homeServerIdentityId: string;
            label: string;
            connectionDescriptor: HomeConnectionDescriptorV1;
        }>) => {
            if (home.connectionDescriptor.homeServerIdentityId !== home.homeServerIdentityId) {
                throw new AccountDirectoryResponseError('home_descriptor_publication');
            }
            const entry = await putHome(home);
            const expectedDescriptor = home.connectionDescriptor;
            if (entry.homeServerIdentityId !== home.homeServerIdentityId) {
                throw new AccountDirectoryResponseError('home_descriptor_publication');
            }
            if (entry.connectionDescriptor.revision > expectedDescriptor.revision) {
                return { kind: 'current' as const, entry };
            }
            if (JSON.stringify(entry.connectionDescriptor) !== JSON.stringify(expectedDescriptor)) {
                throw new AccountDirectoryResponseError('home_descriptor_publication');
            }
            return { kind: 'published' as const, entry };
        },
        readHomeDescriptor: async (homeServerIdentityId: string) => {
            const directory = await listHomes();
            return directory.homes.find((home) => home.homeServerIdentityId === homeServerIdentityId) ?? null;
        },
        deleteHome: (homeServerIdentityId: string) => request(
            buildAccountDirectoryHomeHttpPathV1(homeServerIdentityId),
            {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(AccountDirectoryHomeDeleteRequestV1Schema.parse({ v: 1 })),
            },
            AccountDirectoryHomeDeleteResponseV1AnswerSchema,
        ),
        setPreferredHome: (homeServerIdentityId: string | null) => request(
            ACCOUNT_DIRECTORY_PREFERRED_HOME_HTTP_PATH_V1,
            { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(AccountDirectoryPreferredHomePatchRequestV1Schema.parse({ v: 1, homeServerIdentityId })) },
            AccountDirectoryPreferredHomePatchResponseV1Schema,
        ),
        requestLoginAssertion: (homeServerIdentityId: string, body: Readonly<{ clientBoxPublicKeyBase64: string }>) => request(
            buildAccountDirectoryHomeLoginAssertionHttpPathV1(homeServerIdentityId),
            { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(HomeLoginAssertionRequestV1Schema.parse({ v: 1, homeServerIdentityId, ...body })) },
            HomeLoginAssertionResponseV1Schema,
        ),
        withCommunityIndexPublisherCredential: <T>(
            signal: AbortSignal | undefined,
            run: (token: string, transport: HomeAuthenticationTransport) => Promise<T>,
        ): Promise<T> => requestResponse(
            COMMUNITY_INDEX_PUBLISHER_CREDENTIAL_HTTP_PATH_V1,
            { method: 'POST', ...(signal ? { signal } : {}) },
            async (response, resolved) => {
                const { token } = await readDirectoryResponse(
                    response, COMMUNITY_INDEX_PUBLISHER_CREDENTIAL_HTTP_PATH_V1, CommunityIndexPublisherCredentialV1Schema,
                );
                return await run(token, resolved);
            },
        ),
    };
}

export async function redeemHomeLoginAssertion(
    target: HomeEnrollmentTransport,
    assertion: HomeLoginAssertionV1,
    options: Readonly<{ approvalId?: string }> = {},
): Promise<HomeLoginRedemptionResultV1> {
    const request = HomeLoginRedemptionRequestV1Schema.parse({
        v: 1,
        assertion,
        ...(options.approvalId ? { approvalId: options.approvalId } : null),
    });
    const response = await target.createRequest({
        serverId: target.homeServerIdentityId,
        credentials: null,
    })(HOME_LOGIN_HTTP_PATH_V1, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
    }, { includeAuth: false, retry: 'none' });
    if (!response.ok) throw new AccountDirectoryRequestError(response.status, await readErrorCode(response));
    const parsed = HomeLoginRedemptionResultV1Schema.safeParse(await response.json());
    if (!parsed.success) throw new AccountDirectoryResponseError('home_login_redemption');
    return parsed.data;
}

/** Read the matching issuer subject through the requester's captured Home transport. */
export async function readHomeDirectoryLinkSubject(
    request: ServerFetch,
    issuerServerIdentityId: string,
    signal?: AbortSignal,
): Promise<string | null> {
    const response = await request(buildAccountDirectoryLinkHttpPathV1(issuerServerIdentityId), {
        method: 'GET', headers: { Accept: 'application/json' }, signal,
    }, { includeAuth: true, retry: 'none' });
    if (response.status === 404) return null;
    if (!response.ok) throw new AccountDirectoryRequestError(response.status, await readErrorCode(response));
    const parsed = AccountDirectoryLinkReadResponseV1Schema.safeParse(await response.json());
    if (!parsed.success) throw new AccountDirectoryResponseError('home_directory_link_read');
    return parsed.data.issuerSubjectId;
}

/**
 * Home-targeted Account Directory link PUT. The request always targets the exact Home through
 * the canonical enrollment transport and authenticates with that Home's own full credential —
 * never an Account Service credential. Callers must opt into `relink`: a changed issuer key is a
 * trust change that automatic provisioning must not apply silently.
 */
export async function putHomeDirectoryLink(
    target: HomeEnrollmentTransport,
    link: Readonly<{
        issuerServerIdentityId: string;
        issuerSubjectId: string;
        issuerSigningKeyId: string;
        issuerSigningPublicKeyBase64Url: string;
    }>,
    options: Readonly<{ credentials: AuthCredentials; relink?: boolean }>,
): Promise<AccountDirectoryLinkPutResponseV1> {
    const request = AccountDirectoryLinkPutRequestV1Schema.parse({
        v: 1,
        ...link,
        relink: options.relink ?? false,
    });
    const path = buildAccountDirectoryLinkHttpPathV1(request.issuerServerIdentityId);
    const response = await target.createRequest({
        serverId: target.homeServerIdentityId,
        credentials: options.credentials,
    })(path, {
        method: 'PUT',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
    }, { includeAuth: true, retry: 'none' });
    if (!response.ok) throw new AccountDirectoryRequestError(response.status, await readErrorCode(response));
    const parsed = AccountDirectoryLinkPutResponseV1Schema.safeParse(await response.json());
    if (!parsed.success) throw new AccountDirectoryResponseError('home_directory_link_put');
    return parsed.data;
}

/**
 * Home-targeted Account Directory link DELETE. Removes the Home's pinned trust in the issuer so
 * future delegated sign-in assertions from that Account Service are refused; Home credentials the
 * Home already issued stay valid until revoked on the Home. Authenticates with that Home's own
 * full credential through the canonical enrollment transport, never an Account Service credential.
 */
export async function deleteHomeDirectoryLink(
    target: HomeEnrollmentTransport,
    issuerServerIdentityId: string,
    options: Readonly<{ credentials: AuthCredentials }>,
): Promise<AccountDirectoryLinkDeleteResponseV1> {
    const response = await target.createRequest({
        serverId: target.homeServerIdentityId,
        credentials: options.credentials,
    })(buildAccountDirectoryLinkHttpPathV1(issuerServerIdentityId), {
        method: 'DELETE',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(AccountDirectoryLinkDeleteRequestV1Schema.parse({ v: 1 })),
    }, { includeAuth: true, retry: 'none' });
    if (!response.ok) throw new AccountDirectoryRequestError(response.status, await readErrorCode(response));
    const parsed = AccountDirectoryLinkDeleteResponseV1Schema.safeParse(await response.json());
    if (!parsed.success) throw new AccountDirectoryResponseError('home_directory_link_delete');
    return parsed.data;
}
