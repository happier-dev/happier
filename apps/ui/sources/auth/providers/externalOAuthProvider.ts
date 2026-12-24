import {
    normalizeAccountDirectoryEndpoint,
    type AuthCredentials,
} from '@/auth/storage/tokenStorage';
import { HappyError } from '@/utils/errors/errors';
import { backoff } from '@/utils/timing/time';
import { serverFetch } from '@/sync/http/client';
import {
    NonRetryableServerResponseError,
    RetryableServerResponseError,
} from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { t } from '@/text';
import { desktopHostKind } from '@/utils/platform/desktopHost';
import { resolveAppUrlScheme } from '@/utils/url/appScheme';

import type {
    AccountDirectoryOAuthRequestContext,
    AccountDirectoryOAuthStart,
    AuthProvider,
    ExternalAuthStartInput,
    ExternalOAuthStart,
    HomeOAuthRequestContext,
    HomeOAuthSignInRequestContext,
    TeamOAuthRequestContext,
    TeamOAuthStart,
} from '@/auth/providers/types';
import { ExternalOAuthFinalizeConnectSuccessResponseSchema, ExternalOAuthParamsResponseSchema, TEAM_OAUTH_INVITATION_HEADER_V1 } from '@happier-dev/protocol/auth/externalOAuth';
import type { AuthProviderId } from '@happier-dev/protocol/auth/providers';

const OAUTH_NOT_CONFIGURED_ERROR = 'oauth_not_configured';

/**
 * Connect finalization consumes a one-shot pending grant and disconnect removes the link, so once the
 * server has answered, re-sending can only repeat or misreport the effect. Only "not processed"
 * answers stay retryable for `backoff`; transport failures keep their own classification.
 */
function answeredMutationFailure(message: string, status: number): Error {
    return status === 408 || status === 429
        ? new RetryableServerResponseError(status, message)
        : new NonRetryableServerResponseError(status, message);
}

export function createExternalOAuthProvider(params: {
    id: AuthProviderId;
    displayName: string;
    badgeIconName?: string;
    supportsProfileBadge?: boolean;
    connectButtonColor?: string;
    getRestoreRedirectNotice?: AuthProvider['getRestoreRedirectNotice'];
}): AuthProvider {
    const providerId = params.id.toString().trim().toLowerCase();
    const providerName = params.displayName;

    async function getExternalAuthUrl(input: ExternalAuthStartInput): Promise<string>;
    async function getExternalAuthUrl(
        input: ExternalAuthStartInput,
        context: HomeOAuthSignInRequestContext,
    ): Promise<ExternalOAuthStart>;
    async function getExternalAuthUrl(
        input: ExternalAuthStartInput,
        context: HomeOAuthRequestContext,
    ): Promise<string>;
    async function getExternalAuthUrl(
        input: ExternalAuthStartInput,
        context: AccountDirectoryOAuthRequestContext,
    ): Promise<AccountDirectoryOAuthStart>;
    async function getExternalAuthUrl(
        input: ExternalAuthStartInput,
        context: TeamOAuthRequestContext,
    ): Promise<TeamOAuthStart>;
    async function getExternalAuthUrl(
        input: ExternalAuthStartInput,
        context?: AccountDirectoryOAuthRequestContext | HomeOAuthSignInRequestContext | HomeOAuthRequestContext | TeamOAuthRequestContext,
    ): Promise<string | ExternalOAuthStart | AccountDirectoryOAuthStart | TeamOAuthStart> {
        const directoryContext = context && 'purpose' in context
            && context.purpose === 'account_directory'
            ? context
            : null;
        const teamContext = context && 'purpose' in context
            && context.purpose === 'team_admission'
            ? context
            : null;
        const homeSignIn = context && 'signIn' in context && context.signIn === true;
        const desktopCallbackQuery = (homeSignIn || directoryContext || teamContext) && desktopHostKind() === 'tauri'
            ? `&desktopCallbackScheme=${encodeURIComponent(resolveAppUrlScheme())}`
            : '';
        const query =
            input.mode === 'keyless'
                ? (() => {
                      const normalizedProofHash = String(input.proofHash ?? '').trim();
                      if (!normalizedProofHash) throw new Error('external-auth-unavailable');
                      return `mode=keyless&proofHash=${encodeURIComponent(normalizedProofHash)}`;
                  })()
                : (() => {
                      if ('proofHash' in input) {
                          const normalizedProofHash = String(input.proofHash ?? '').trim();
                          if (!normalizedProofHash) throw new Error('external-auth-unavailable');
                          const normalizedPublicKey =
                              typeof input.publicKey === 'string' ? String(input.publicKey).trim() : '';
                          const publicKeyPart = normalizedPublicKey
                              ? `&publicKey=${encodeURIComponent(normalizedPublicKey)}`
                              : '';
                          return `proofHash=${encodeURIComponent(normalizedProofHash)}${publicKeyPart}`;
                      }

                      const normalizedPublicKey = String(input.publicKey ?? '').trim();
                      if (!normalizedPublicKey) throw new Error('external-auth-unavailable');
                      // Legacy Home auth omits mode=keyed. The explicit Account
                      // Directory contract is versioned and requires the mode.
                      return `${directoryContext ? 'mode=keyed&' : ''}publicKey=${encodeURIComponent(normalizedPublicKey)}`;
                  })();
        const restrictedContextQuery = directoryContext
            ? [
                `purpose=${encodeURIComponent(directoryContext.purpose)}`,
                `endpointUrl=${encodeURIComponent(directoryContext.endpointUrl)}`,
                `endpointServerIdentityId=${encodeURIComponent(directoryContext.endpointServerIdentityId)}`,
                `canonicalServerUrl=${encodeURIComponent(directoryContext.canonicalServerUrl)}`,
            ].join('&')
            : teamContext
                ? [
                    `purpose=team_admission`,
                    `teamId=${encodeURIComponent(teamContext.teamId)}`,
                    `origin=${encodeURIComponent(teamContext.origin)}`,
                ].join('&')
                : '';
        const request = context?.request ?? serverFetch;
        const response = await request(
            `/v1/auth/external/${encodeURIComponent(providerId)}/params?${query}${restrictedContextQuery ? `&${restrictedContextQuery}` : ''}${desktopCallbackQuery}`,
            teamContext?.invitationToken ? {
                headers: { [TEAM_OAUTH_INVITATION_HEADER_V1]: teamContext.invitationToken },
            } : undefined,
            context
                ? { includeAuth: false, retry: 'none' }
                : { includeAuth: false },
        );
        if (!response.ok) {
            if (response.status === 400) {
                const error = await response.json().catch(() => null);
                if (error?.error === OAUTH_NOT_CONFIGURED_ERROR) {
                    throw new HappyError(`${providerName} OAuth is not configured on this server.`, false, {
                        status: 400,
                        kind: 'config',
                    });
                }
            }
            throw answeredMutationFailure('external-auth-unavailable', response.status);
        }
        const parsed = ExternalOAuthParamsResponseSchema.safeParse(
            await response.json().catch(() => null),
        );
        if (!parsed.success) throw new Error('external-auth-unavailable');
        const desktopAttemptId = desktopCallbackQuery ? parsed.data.desktopAttemptId : undefined;
        const start = { url: parsed.data.url, ...(desktopAttemptId ? { desktopAttemptId } : {}) };
        if (teamContext) {
            if (!('purpose' in parsed.data)
                || parsed.data.purpose !== 'team_admission'
                || parsed.data.teamId !== teamContext.teamId) {
                throw new Error('external-auth-unavailable');
            }
            return { ...start, purpose: parsed.data.purpose, teamId: parsed.data.teamId, admissionReference: parsed.data.admissionReference };
        }
        if (!directoryContext) return homeSignIn ? start : start.url;
        if (!('purpose' in parsed.data) || parsed.data.purpose !== 'account_directory') {
            throw new Error('external-auth-unavailable');
        }
        const row = parsed.data;

        const expectedEndpointUrl = normalizeAccountDirectoryEndpoint(directoryContext.endpointUrl);
        const endpointUrl = normalizeAccountDirectoryEndpoint(row.endpointUrl);
        const expectedCanonicalServerUrl = normalizeAccountDirectoryEndpoint(directoryContext.canonicalServerUrl);
        const canonicalServerUrl = normalizeAccountDirectoryEndpoint(row.canonicalServerUrl);
        const expectedIdentity = directoryContext.endpointServerIdentityId.trim();
        const endpointServerIdentityId = row.endpointServerIdentityId.trim();
        const expiresAt = Date.parse(row.expiresAt);
        if (
            row.credentialTarget !== 'account_directory'
            || !expectedEndpointUrl
            || endpointUrl !== expectedEndpointUrl
            || !expectedCanonicalServerUrl
            || canonicalServerUrl !== expectedCanonicalServerUrl
            || !expectedIdentity
            || endpointServerIdentityId !== expectedIdentity
            || !Number.isFinite(expiresAt)
            || expiresAt <= Date.now()
        ) {
            throw new Error('external-auth-unavailable');
        }
        return {
            ...start,
            purpose: 'account_directory',
            credentialTarget: 'account_directory',
            endpointUrl,
            endpointServerIdentityId,
            canonicalServerUrl,
            expiresAt,
        };
    }

    async function getConnectUrl(credentials: AuthCredentials): Promise<string>;
    async function getConnectUrl(
        credentials: AuthCredentials,
        context: TeamOAuthRequestContext,
    ): Promise<TeamOAuthStart>;
    async function getConnectUrl(
        credentials: AuthCredentials,
        context?: TeamOAuthRequestContext,
    ): Promise<string | TeamOAuthStart> {
        return await backoff(async () => {
            // Team admission is finalized by the authenticated connect finalizer, so
            // the server pins that finalization itself; the ordinary link start still
            // asks for it explicitly.
            const query = context
                ? [
                    'purpose=team_admission',
                    `teamId=${encodeURIComponent(context.teamId)}`,
                    `origin=${encodeURIComponent(context.origin)}`,
                ].join('&')
                : 'connectFinalization=credential_adoption_v1';
            const request = context?.request ?? serverFetch;
            const response = await request(
                `/v1/connect/external/${encodeURIComponent(providerId)}/params?${query}`,
                {
                    method: 'GET',
                    headers: {
                        Authorization: `Bearer ${credentials.token}`,
                        'Content-Type': 'application/json',
                        ...(context?.invitationToken
                            ? { [TEAM_OAUTH_INVITATION_HEADER_V1]: context.invitationToken }
                            : {}),
                    },
                },
                { includeAuth: false },
            );

            if (!response.ok) {
                if (response.status === 400) {
                    let message = `${providerName} OAuth is not configured on this server.`;
                    try {
                        const error = await response.json();
                        if (error?.error === OAUTH_NOT_CONFIGURED_ERROR) {
                            message = `${providerName} OAuth is not configured on this server.`;
                        } else if (error?.error) {
                            message = String(error.error);
                        }
                    } catch {
                        // ignore
                    }
                    throw new HappyError(message, false, { status: 400, kind: 'config' });
                }
                if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
                    let message = `Failed to get ${providerName} OAuth params`;
                    try {
                        const error = await response.json();
                        if (error?.error) message = String(error.error);
                    } catch {
                        // ignore
                    }
                    throw new HappyError(message, false, {
                        status: response.status,
                        kind: response.status === 401 || response.status === 403 ? 'auth' : 'config',
                    });
                }
                throw new RetryableServerResponseError(response.status, `Failed to get ${providerName} OAuth params: ${response.status}`);
            }

            const data = (await response.json()) as any;
            if (context) {
                const parsed = ExternalOAuthParamsResponseSchema.safeParse(data);
                if (!parsed.success
                    || !('purpose' in parsed.data)
                    || parsed.data.purpose !== 'team_admission'
                    || parsed.data.teamId !== context.teamId) {
                    throw new Error('external-auth-unavailable');
                }
                return parsed.data;
            }
            if (!data?.url) {
                throw new HappyError(`Failed to get ${providerName} OAuth params`, false, { status: 500, kind: 'config' });
            }
            return String(data.url);
        });
    }

    return Object.freeze({
        id: providerId,
        displayName: providerName,
        badgeIconName: params.badgeIconName,
        supportsProfileBadge: params.supportsProfileBadge,
        connectButtonColor: params.connectButtonColor,
        getRestoreRedirectNotice: params.getRestoreRedirectNotice
            ? params.getRestoreRedirectNotice
            : ({ reason }) => {
                if (reason !== 'provider_already_linked') return null;
                return {
                    title: t('connect.externalAuthVerifiedTitle', { provider: providerName }),
                    body: t('connect.externalAuthVerifiedBody', { provider: providerName }),
                };
            },
        getExternalAuthUrl,
        getConnectUrl,
        finalizeConnect: async (
            credentials: AuthCredentials,
            payload: { pending: string; username: string },
            context?: HomeOAuthRequestContext,
        ) => {
            return await backoff(async () => {
                const request = context?.request ?? serverFetch;
                const response = await request(
                    `/v1/connect/external/${encodeURIComponent(providerId)}/finalize`,
                    {
                        method: 'POST',
                        headers: {
                            Authorization: `Bearer ${credentials.token}`,
                            'Content-Type': 'application/json',
                        },
                        body: JSON.stringify(payload),
                    },
                    { includeAuth: false },
                );

                if (!response.ok) {
                    if (response.status === 403 || response.status === 503) {
                        // A Team-admission connect answers with the Home's typed Team
                        // outcome; carry the code so the return route presents it.
                        const json = await response.json().catch(() => ({}));
                        if (typeof json?.error === 'string' && json.error) {
                            throw new HappyError(json.error, false, { status: response.status, kind: 'auth' });
                        }
                    }
                    if (response.status === 409) {
                        const json = await response.json().catch(() => ({}));
                        if (json?.error === 'username-taken') {
                            throw new HappyError('username-taken', false, { status: 409, kind: 'auth' });
                        }
                        if (json?.error === 'provider-already-linked') {
                            throw new HappyError('provider-already-linked', false, { status: 409, kind: 'auth' });
                        }
                        throw new HappyError(`Failed to finalize ${providerName} connection`, false, { status: 409, kind: 'auth' });
                    }
                    if (response.status === 400) {
                        const json = await response.json().catch(() => ({}));
                        if (json?.error === 'invalid-username') {
                            throw new HappyError('invalid-username', false, { status: 400, kind: 'auth' });
                        }
                        if (json?.error === 'invalid-pending') {
                            throw new HappyError('invalid-pending', false, { status: 400, kind: 'auth' });
                        }
                        throw new HappyError(`Failed to finalize ${providerName} connection`, false, { status: 400, kind: 'auth' });
                    }
                    throw answeredMutationFailure(`Failed to finalize ${providerName} connect: ${response.status}`, response.status);
                }

                const result = ExternalOAuthFinalizeConnectSuccessResponseSchema.safeParse(await response.json().catch(() => null));
                if (!result.success) {
                    throw answeredMutationFailure(`Failed to finalize ${providerName} connection`, response.status);
                }
                return result.data.token ? { token: result.data.token } : {};
            });
        },
        cancelConnectPending: async (credentials: AuthCredentials, pending: string, context?: HomeOAuthRequestContext) => {
            const key = pending.trim();
            if (!key) return;

            await backoff(async () => {
                const request = context?.request ?? serverFetch;
                const response = await request(
                    `/v1/connect/external/${encodeURIComponent(providerId)}/pending/${encodeURIComponent(key)}`,
                    {
                        method: 'DELETE',
                        headers: {
                            Authorization: `Bearer ${credentials.token}`,
                        },
                    },
                    { includeAuth: false },
                );
                if (!response.ok) {
                    // Best-effort cleanup; ignore failures.
                    return;
                }
            });
        },
        disconnect: async (credentials: AuthCredentials) => {
            return await backoff(async () => {
                const response = await serverFetch(
                    `/v1/connect/external/${encodeURIComponent(providerId)}`,
                    {
                        method: 'DELETE',
                        headers: {
                            Authorization: `Bearer ${credentials.token}`,
                        },
                    },
                    { includeAuth: false },
                );

                if (!response.ok) {
                    if (response.status === 404) {
                        let message = `${providerName} account not connected`;
                        try {
                            const error = await response.json();
                            if (error?.error) message = String(error.error);
                        } catch {
                            // ignore
                        }
                        throw new HappyError(message, false, { status: 404, kind: 'config' });
                    }
                    if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
                        let message = `Failed to disconnect ${providerName}`;
                        try {
                            const error = await response.json();
                            if (error?.error) message = String(error.error);
                        } catch {
                            // ignore
                        }
                        throw new HappyError(message, false, {
                            status: response.status,
                            kind: response.status === 401 || response.status === 403 ? 'auth' : 'config',
                        });
                    }
                    throw answeredMutationFailure(`Failed to disconnect ${providerName}: ${response.status}`, response.status);
                }

                const data: unknown = await response.json().catch(() => null);
                if (!data || typeof data !== 'object' || !('success' in data) || data.success !== true) {
                    throw answeredMutationFailure(`Failed to disconnect ${providerName} account`, response.status);
                }
            });
        },
    });
}
