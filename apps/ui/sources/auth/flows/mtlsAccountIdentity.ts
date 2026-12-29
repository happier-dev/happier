import { Platform } from 'react-native';
import { AccountMtlsIdentityConnectChallengeV1Schema } from '@happier-dev/protocol/auth/accountSecurity';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { createHomeCertificateRepairAction } from '@/components/homes/add/homeCertificateRepairAction';
import { encodeBase64 } from '@/encryption/base64';
import { encodeHex } from '@/encryption/hex';
import { getRandomBytesAsync } from '@/platform/cryptoRandom';
import { digest } from '@/platform/digest';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { withApprovedHomeCertificateDispatch } from '@/sync/runtime/homeCarrierPolicy';
import {
    cancelHomeClientCertificateAttempt, commitVerifiedHomeClientCertificate, isManagedHomeClientCertificateLocked,
    readHomeClientCertificateBinding,
} from '@/sync/runtime/homeClientCertificates/runtime';
import type { HomeCertificateAttempt } from '@/sync/runtime/homeClientCertificates/selection';
import type { ServerAccountResponseRequest } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { parseToken } from '@/utils/auth/parseToken';
import { desktopHostKind } from '@/utils/platform/desktopHost';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { resolveHomeCertificateSignInSources } from './homeCertificateSignIn';
import { collectMtlsBrowserAuthorizationCode, MTLS_IDENTITY_BROWSER_RETURN_PARAM } from './mtlsBrowserHandoff';
import { resolveHomeAuthenticationTarget } from './resolveHomeAuthenticationTarget';
import { resolveMtlsBrowserStartUrl } from './resolveMtlsBrowserStartUrl';

export type MtlsIdentityConnectionOutcome = Readonly<{
    kind: 'failed';
    reason: 'destination_unavailable' | 'authentication_required' | 'certificate_required' | 'identity_unavailable'
        | 'identity_changed' | 'window_closed' | 'check_expired' | 'return_refused' | 'request_failed' | 'outcome_unknown';
    gatewayUrl?: string;
}> | Readonly<{ kind: 'cancelled' }>;

export type MtlsIdentityConnectionPreview = Readonly<{
    kind: 'confirm';
    intent: 'connect' | 'replace';
    displayName: string | null;
    confirm: (signal?: AbortSignal) =>
        Promise<{ kind: 'connected' } | MtlsIdentityConnectionOutcome>;
    cancel: () => void;
}>;

type MtlsIdentityConnectionInput = Readonly<{
    scope: ServerAccountScope;
    credentials: AuthCredentials;
    request: ServerAccountResponseRequest;
    assertCurrent: () => void;
    intent: 'connect' | 'replace';
    signal?: AbortSignal;
}>;

/** Review the approved gateway's identity and confirm through the originating Account's ordinary carrier. */
export async function beginMtlsIdentityConnection(input: MtlsIdentityConnectionInput): Promise<MtlsIdentityConnectionPreview | MtlsIdentityConnectionOutcome> {
    const homeTarget = { kind: 'saved_profile', profileRef: input.scope.serverId } as const;
    const target = resolveHomeAuthenticationTarget(homeTarget);
    const gateway = target?.certificateTarget;
    if (!target || gateway?.status !== 'ready') {
        return { kind: 'failed', reason: 'destination_unavailable',
            ...(gateway?.status === 'confirmation_required' ? { gatewayUrl: gateway.applicationUrl } : {}) };
    }
    const desktopHost = desktopHostKind();
    const isWebBrowser = Platform.OS === 'web' && desktopHost !== 'tauri';
    const webOrigin = isWebBrowser ? globalThis.location?.origin : undefined;
    if (isWebBrowser && !webOrigin) return { kind: 'failed', reason: 'destination_unavailable' };
    const browserOrigin = webOrigin && webOrigin !== new URL(gateway.applicationUrl).origin ? webOrigin : null;
    if (browserOrigin && desktopHost !== null) return { kind: 'failed', reason: 'destination_unavailable' };
    const currentTarget = () => {
        input.assertCurrent();
        const current = resolveHomeAuthenticationTarget(homeTarget);
        return current?.serverIdentityId === target.serverIdentityId
            && current.canonicalServerUrl === target.canonicalServerUrl
            && current.endpointUrl === target.endpointUrl
            && current.certificateTarget.status === 'ready'
            && current.certificateTarget.applicationUrl === gateway.applicationUrl;
    };
    const postBody = (body: object, signal?: AbortSignal): RequestInit => ({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal,
    });
    const failure = (status: number, body: unknown): MtlsIdentityConnectionOutcome => {
        const error = body !== null && typeof body === 'object' && 'error' in body ? body.error : null;
        if (error === 'mtls-required') return { kind: 'failed', reason: 'certificate_required' };
        if (error === 'identity-changed') return { kind: 'failed', reason: 'identity_changed' };
        if (error === 'identity-unavailable') return { kind: 'failed', reason: 'identity_unavailable' };
        if (error === 'invalid-code') return { kind: 'failed', reason: 'check_expired' };
        if (error === 'invalid-returnTo') return { kind: 'failed', reason: 'return_refused' };
        if (error === 'method-off') return { kind: 'failed', reason: 'destination_unavailable' };
        if (status === 401) return { kind: 'failed', reason: 'authentication_required' };
        return { kind: 'failed', reason: 'request_failed' };
    };
    const cancelled = { kind: 'cancelled' } as const;
    if (input.signal?.aborted) return cancelled;
    if (parseToken(input.credentials.token) !== input.scope.accountId) return { kind: 'failed', reason: 'authentication_required' };
    const readPreview = async (response: Response) => {
        const body: unknown = await response.json().catch(() => null);
        if (!response.ok) return failure(response.status, body);
        const parsed = AccountMtlsIdentityConnectChallengeV1Schema.safeParse(body);
        if (!parsed.success) return { kind: 'failed', reason: 'request_failed' } as const;
        if (parsed.data.intent !== input.intent) return { kind: 'failed', reason: 'identity_changed' } as const;
        return { kind: 'prepared', details: parsed.data } as const;
    };
    try {
        const proof = encodeBase64(await getRandomBytesAsync(32), 'base64url');
        const proofHash = encodeHex(await digest('SHA-256', new TextEncoder().encode(proof))).toLowerCase();
        const purpose = `account_identity_${input.intent}` as const;
        input.signal?.throwIfAborted();
        if (!currentTarget()) return { kind: 'failed', reason: 'destination_unavailable' };
        const readBrowserPreview = async (origin: string) => {
            const callback = new URL('/mtls', origin);
            callback.searchParams.set(MTLS_IDENTITY_BROWSER_RETURN_PARAM, '1');
            const start = await input.request('/v1/auth/mtls/start',
                postBody({ purpose, proofHash, returnTo: callback.href }, input.signal), { retry: 'none' }, async response => {
                    const body: unknown = await response.json().catch(() => null);
                    if (!response.ok) return failure(response.status, body);
                    const startUrl = body && typeof body === 'object' && 'startUrl' in body && typeof body.startUrl === 'string'
                        ? resolveMtlsBrowserStartUrl(body.startUrl, gateway.applicationUrl) : null;
                    return startUrl
                        ? { kind: 'started', startUrl } as const
                        : { kind: 'failed', reason: 'destination_unavailable' } as const;
                });
            if (start.kind !== 'started') return start;
            const returned = await collectMtlsBrowserAuthorizationCode({
                startUrl: start.startUrl, callback, isCurrent: currentTarget, signal: input.signal,
            });
            if (returned.kind === 'cancelled') return cancelled;
            if (returned.kind === 'closed') return { kind: 'failed', reason: 'window_closed' } as const;
            if (!currentTarget()) return { kind: 'failed', reason: 'destination_unavailable' } as const;
            if (returned.kind !== 'returned') return failure(403, { error: returned.error });
            return await input.request('/v1/auth/mtls',
                postBody({ purpose, code: returned.code, proof }, input.signal), { retry: 'none' }, readPreview);
        };
        const requestPreview = (certificateAttempt?: HomeCertificateAttempt) => withApprovedHomeCertificateDispatch({
            target: gateway,
            canonicalAuthUrl: target.canonicalServerUrl,
            expectedHome: {
                serverIdentityId: target.serverIdentityId,
                verification: { kind: 'authenticated', token: input.credentials.token },
            },
            credentials: input.credentials,
            certificateAttempt,
            signal: input.signal,
        }, request => request('/v1/auth/mtls', postBody({ purpose, proofHash }, input.signal), readPreview));
        /** A device without a usable certificate for this address asks for one first, then goes on with it. */
        const readDevicePreview = async () => {
            const address = gateway.applicationUrl;
            const locked = isManagedHomeClientCertificateLocked(address);
            const binding = await readHomeClientCertificateBinding(new URL(address).origin);
            if (locked || resolveHomeCertificateSignInSources(binding, locked).device) return await requestPreview();
            const code = binding?.status === 'failed' ? binding.code
                : binding?.status === 'expired' ? 'client_certificate_expired' : 'client_certificate_required';
            let preview: Awaited<ReturnType<typeof requestPreview>> | typeof cancelled = cancelled;
            const choice = createHomeCertificateRepairAction({
                address, failure: { code }, signal: input.signal,
                retryWithCertificate: async attempt => {
                    try {
                        preview = await requestPreview(attempt);
                        // Saving is for the next time. If it fails, this check still counts and the device asks again.
                        if (preview.kind === 'prepared') await commitVerifiedHomeClientCertificate(address, attempt);
                    } finally {
                        await cancelHomeClientCertificateAttempt(address, attempt).catch(() => {});
                    }
                },
            }, 'settings-account-identity-mtls-choose');
            if (!choice) return await requestPreview();
            await choice.onPress();
            return preview;
        };
        const preview = browserOrigin ? await readBrowserPreview(browserOrigin) : await readDevicePreview();
        if (input.signal?.aborted) return cancelled;
        if (!currentTarget()) return { kind: 'failed', reason: 'destination_unavailable' };
        if (preview.kind !== 'prepared') return preview;
        let pending: string | null = preview.details.pending;
        const confirmation = new AbortController();
        return {
            kind: 'confirm', intent: preview.details.intent, displayName: preview.details.identity.displayName,
            cancel: () => {
                pending = null;
                confirmation.abort();
            },
            confirm: async signal => {
                const code = pending;
                pending = null;
                if (!code) return cancelled;
                const cancellation = mergeAbortSignals([confirmation.signal, input.signal, signal]);
                let issued = false;
                try {
                    cancellation.signal.throwIfAborted();
                    if (!currentTarget()) return { kind: 'failed', reason: 'destination_unavailable' };
                    return await input.request('/v1/auth/mtls/claim', postBody({ purpose, code, proof }, cancellation.signal),
                        { retry: 'none', onIssued: () => { issued = true; } }, async finalized => {
                            const result = await finalized.json();
                            if (finalized.ok && result?.success === true && result.connected === true) return { kind: 'connected' } as const;
                            if (finalized.ok || finalized.status >= 500) return { kind: 'failed', reason: 'outcome_unknown' } as const;
                            return failure(finalized.status, result);
                        });
                } catch {
                    if (issued) return { kind: 'failed', reason: 'outcome_unknown' };
                    return cancellation.signal.aborted ? cancelled : { kind: 'failed', reason: 'request_failed' };
                } finally {
                    cancellation.dispose();
                }
            },
        };
    } catch {
        return input.signal?.aborted ? cancelled : { kind: 'failed', reason: 'request_failed' };
    }
}
