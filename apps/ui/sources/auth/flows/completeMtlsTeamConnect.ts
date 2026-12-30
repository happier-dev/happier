import { AccountMtlsIdentityConnectChallengeV1Schema } from '@happier-dev/protocol/auth/accountSecurity';

import { areCredentialsEqual, TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { readTokenAccountId } from '@/utils/auth/parseToken';

type CertificateReply = Readonly<{ response: Response; payload: unknown }>;

/** The incoming certificate preview is bound to the Account, Team and proof by the Home. */
export async function completeMtlsTeamConnect(input: Readonly<{
    preview: CertificateReply;
    credentials: AuthCredentials;
    target: { serverId: string; serverUrl: string };
    teamId: string;
    claim: (code: string) => Promise<Response>;
    isCurrent: () => boolean | Promise<boolean>;
    signal?: AbortSignal;
}>) {
    if (input.signal?.aborted || !await input.isCurrent()) return { kind: 'stale' } as const;
    if (!input.preview.response.ok) return { kind: 'refused', previewVerified: false, ...input.preview } as const;
    const preview = AccountMtlsIdentityConnectChallengeV1Schema.safeParse(input.preview.payload);
    const accountId = readTokenAccountId(input.credentials);
    if (!accountId || !preview.success || preview.data.intent !== 'connect') return { kind: 'invalid', previewVerified: false } as const;
    const { confirmAccountCertificateConnection } = await import('@/components/account/AccountCertificateConnectReview');
    const accepted = await confirmAccountCertificateConnection({
        review: { kind: 'account_certificate_identity', intent: 'connect', displayName: preview.data.identity.displayName },
        serverId: input.target.serverId,
        accountId,
        signal: input.signal,
    });
    if (input.signal?.aborted || !await input.isCurrent()) return { kind: 'stale' } as const;
    if (!accepted) return { kind: 'declined' } as const;
    const { serverUrl, serverId } = input.target;
    const current = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
    if (input.signal?.aborted || !await input.isCurrent()) return { kind: 'stale' } as const;
    if (!areCredentialsEqual(current, input.credentials)) return { kind: 'invalid', previewVerified: true } as const;
    const response = await input.claim(preview.data.pending);
    const payload: unknown = await response.json().catch(() => null);
    if (input.signal?.aborted || !await input.isCurrent()) return { kind: 'stale' } as const;
    if (!response.ok) return { kind: 'refused', previewVerified: true, response, payload } as const;
    if (!payload || typeof payload !== 'object' || !('success' in payload) || payload.success !== true
        || !('teamId' in payload) || payload.teamId !== input.teamId
        || !('token' in payload) || typeof payload.token !== 'string'
        || readTokenAccountId({ token: payload.token }) !== accountId) return { kind: 'invalid', previewVerified: true } as const;
    return { kind: 'connected', teamId: input.teamId, credentials: { ...input.credentials, token: payload.token } } as const;
}
