import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import type { ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import {
    MCP_OAUTH_APPROVAL_PROFILE_ELIGIBILITY_PATH,
    MCP_OAUTH_AUTHORIZE_PATH,
    McpOAuthApprovalProfileEligibilityReplyV1Schema,
    McpOAuthWebConsentRedirectV1Schema,
    type McpOAuthWebConsentEncryptedContentV1,
    type McpOAuthApprovalProfileEligibilityReplyV1,
    McpOAuthWebConsentRefusalV1Schema,
    McpOAuthWebConsentRefusalReasonV1Schema,
    McpOAuthWebConsentResumeV1Schema,
    type McpOAuthWebConsentInfoV1,
    type McpOAuthWebConsentRefusalV1,
} from '@happier-dev/protocol/mcp/mcpOAuthWebConsentV1';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isLoopbackHostname } from '@happier-dev/protocol/server/urls/loopbackHostname';

import { randomUUID } from '@/platform/randomUUID';
import { prepareCurrentAccountRemoteAssistantGrant } from '@/sync/api/account/apiTokens';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { classifyAccountStorageReadFailure } from '@/sync/encryption/accountStorageReadFailure';
import { invalidateApprovalProfileCatalog } from '@/sync/engine/settings/approvalProfileCatalog';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot, type ActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { createServerFetchAtEndpoint, readHomeTransportFailure } from '@/sync/http/client';
import { isServerRuntimeTransportPublished, resolveServerRuntimeOrigin } from '@/sync/runtime/nativeLoopbackTunnels/runtimeOrigin';

import { readMcpOAuthAuthorizeReturnUrl } from './mcpOAuthAuthorizeReturnUrl';

export type McpOAuthConsentChoice =
    | Readonly<{ decision: 'deny' }>
    | Readonly<{ decision: 'approve'; grant: ApiTokenGrantV1; encryptedContent?: true }>;

export type McpOAuthConsentProblem =
    | Readonly<{ kind: 'framed' | 'other_home' | 'invalid_redirect' | 'invalid_response' }>
    | Readonly<{ kind: 'home_unreachable'; reason?: ReturnType<typeof readHomeTransportFailure> }>
    /** `clientName`: the app's own name, once Home has given it. */
    | (Readonly<{ kind: 'oauth'; clientName?: string }> & McpOAuthWebConsentRefusalV1);

export type McpOAuthConsentState =
    | Readonly<{ kind: 'idle' | 'sign_in' | 'loading' }>
    | Readonly<{ kind: 'problem'; cause: McpOAuthConsentProblem; retry: () => void }>
    | Readonly<{
        kind: 'review';
        info: McpOAuthWebConsentInfoV1;
        submitting: boolean;
        refusal?: McpOAuthWebConsentRefusalV1;
        submit: (choice: McpOAuthConsentChoice) => Promise<void>;
        readProfileEligibility: (signal: AbortSignal) => Promise<McpOAuthApprovalProfileEligibilityReplyV1 | null>;
    }>;

function readHomeAuthorizeEndpoint(value: string): string | undefined {
    try {
        const url = new URL(value);
        const isHttp = url.protocol === 'https:' || url.protocol === 'http:';
        if (isHttp && !url.username && !url.password && !url.search && !url.hash) {
            url.pathname = `${url.pathname.replace(/\/+$/u, '')}${MCP_OAUTH_AUTHORIZE_PATH}`;
            return url.href;
        }
    } catch {
        return;
    }
}

function readBoundCallback(rawRedirect: string, requestedRedirect: string | null): URL | null {
    if (!requestedRedirect) return null;
    try {
        const redirect = new URL(rawRedirect);
        const requested = new URL(requestedRedirect);
        const allowed = redirect.protocol === 'https:'
            || (redirect.protocol === 'http:' && isLoopbackHostname(redirect.hostname));
        if (allowed && !redirect.username && !redirect.password && !redirect.hash
            && redirect.origin === requested.origin && redirect.pathname === requested.pathname) return redirect;
    } catch {
        return null;
    }
    return null;
}

async function readReply(response: Response) {
    const body: unknown = await response.json().catch(() => undefined);
    if (response.ok) return { kind: 'ok', body } as const;
    const refusal = McpOAuthWebConsentRefusalV1Schema.safeParse(body);
    return refusal.success
        ? { kind: 'refusal', refusal: refusal.data } as const
        : { kind: 'invalid' } as const;
}

/** Continue a Home's OAuth request through its signed-in Account transport. */
export function useMcpOAuthConsent(params: Readonly<{
    enabled: boolean;
    accountId: string | null;
    home: ActiveServerSnapshot;
}>): McpOAuthConsentState {
    const { enabled, accountId, home } = params;
    const { serverId, serverUrl, generation, carrier } = home;
    const destination = Platform.OS === 'web' && enabled ? readMcpOAuthAuthorizeReturnUrl() : null;
    const href = destination?.href;
    const framed = !!href && window.top !== window.self;
    const runtimeOrigin = resolveServerRuntimeOrigin(home);
    const homeEndpoint = readHomeAuthorizeEndpoint(serverUrl);
    const transportEndpoint = readHomeAuthorizeEndpoint(runtimeOrigin);
    const destinationEndpoint = destination ? `${destination.origin}${destination.pathname}` : undefined;
    const belongsToHome = !!destinationEndpoint && (destinationEndpoint === homeEndpoint || destinationEndpoint === transportEndpoint);
    const reachable = !!serverId && !!transportEndpoint && carrier !== 'iroh' && isServerRuntimeTransportPublished(home);
    const [attempt, setAttempt] = useState(0);
    const [loaded, setLoaded] = useState<Readonly<{ key: string; state: McpOAuthConsentState }>>();
    const key = JSON.stringify([href, serverId, serverUrl, generation, accountId, runtimeOrigin, attempt]);
    const retry = () => setAttempt((current) => current + 1);

    useEffect(() => {
        if (!href || framed || !belongsToHome || !reachable || !accountId || !transportEndpoint) return;
        const activeLifetime = captureActiveServerAccountScopeLifetime();
        if (!activeLifetime || activeLifetime.scope.accountId !== accountId || !areServerProfileIdentifiersEquivalent(activeLifetime.scope.serverId, serverId)) return;
        const lifetime = activeLifetime;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        const isCurrent = () => {
            const current = getActiveServerSnapshot();
            return !controller.signal.aborted && lifetime.isCurrent()
                && current.serverId === serverId && current.serverUrl === serverUrl && current.generation === generation
                && current.carrier !== 'iroh' && isServerRuntimeTransportPublished(current)
                && resolveServerRuntimeOrigin(current) === runtimeOrigin;
        };
        const publish = (state: McpOAuthConsentState) => {
            if (isCurrent()) setLoaded({ key, state });
        };
        const showProblem = (cause: McpOAuthConsentProblem) => publish({
            kind: 'problem', cause, retry: () => setAttempt((current) => current + 1),
        });
        const showUnreachable = (error: unknown) => {
            const reason = readHomeTransportFailure(error);
            showProblem(reason ? { kind: 'home_unreachable', reason } : { kind: 'home_unreachable' });
        };
        const original = new URL(href);
        const authorizeEndpoint = transportEndpoint;
        const resume = new URL(authorizeEndpoint);
        resume.search = original.search;
        resume.searchParams.set('resume', '1');
        const request = createServerFetchAtEndpoint({
            endpointUrl: serverUrl, runtimeOrigin, serverId, isCurrent, signal: controller.signal,
            superviseReachability: true, recoverStoredCredentials: true,
        });
        let deciding = false;
        let settled = false;

        const open = async () => {
            if (!isCurrent()) return;
            const reply = await request(
                resume.href,
                { method: 'GET', headers: { accept: 'application/json' }, redirect: 'error' },
                { retry: 'none' },
                readReply,
            );
            if (reply.kind === 'refusal') {
                showProblem({ kind: 'oauth', ...reply.refusal });
                return;
            }
            const parsed = McpOAuthWebConsentResumeV1Schema.safeParse(reply.kind === 'ok' ? reply.body : undefined);
            if (!parsed.success) {
                showProblem({ kind: 'invalid_response' });
                return;
            }
            const { consentToken, ...info } = parsed.data;
            let eligibilityReader = readProfileEligibility;
            const review = (submitting: boolean, refusal?: McpOAuthWebConsentRefusalV1) => publish({
                kind: 'review', info, submit, submitting, readProfileEligibility: eligibilityReader, ...(refusal ? { refusal } : {}),
            });
            async function reviewRefusal(refusal: McpOAuthWebConsentRefusalV1) {
                if (!isCurrent()) return;
                if (refusal.reason?.startsWith('approval_profile_')) {
                    // The catalog owns its load and error state. The original refusal still belongs to this review.
                    await invalidateApprovalProfileCatalog(lifetime.scope, controller.signal).catch(() => undefined);
                    eligibilityReader = signal => readProfileEligibility(signal);
                }
                review(false, refusal);
            }
            async function readProfileEligibility(signal: AbortSignal): Promise<McpOAuthApprovalProfileEligibilityReplyV1 | null> {
                if (settled || !isCurrent()) return null;
                try {
                    const reply = await request(
                        MCP_OAUTH_APPROVAL_PROFILE_ELIGIBILITY_PATH,
                        { method: 'GET', headers: { accept: 'application/json' }, redirect: 'error', signal },
                        { retry: 'none' },
                        readReply,
                    );
                    if (settled || !isCurrent() || reply.kind !== 'ok') return null;
                    const parsed = McpOAuthApprovalProfileEligibilityReplyV1Schema.safeParse(reply.body);
                    return parsed.success ? parsed.data : null;
                } catch {
                    return null;
                }
            }
            async function submit(choice: McpOAuthConsentChoice) {
                if (settled || deciding || !isCurrent()) return;
                deciding = true;
                review(true);
                try {
                    let contentConsent: McpOAuthWebConsentEncryptedContentV1 | undefined;
                    let chosenGrant: ApiTokenGrantV1 | undefined;
                    if (choice.decision === 'approve') {
                        try {
                            const tokenId = randomUUID();
                            const grant: ApiTokenGrantV1 = info.scope === undefined ? choice.grant : {
                                ...choice.grant,
                                oauth: { resource: info.resource, scope: info.scope,
                                    ...(choice.encryptedContent ? { encryptedContent: 'via_home' } : {}) },
                            };
                            const { grant: { oauth: _oauth, ...resolved }, proof } = await prepareCurrentAccountRemoteAssistantGrant(
                                tokenId, grant, { lifetime, signal: controller.signal },
                            );
                            chosenGrant = resolved;
                            if (proof !== null) contentConsent = {
                                ...(choice.encryptedContent ? { encrypted_content: 'via_home' } : {}),
                                encrypted_content_proof: proof,
                                token_id: tokenId,
                            };
                        } catch (error) {
                            const code = readActionErrorCodeV1(error);
                            const reason = McpOAuthWebConsentRefusalReasonV1Schema.safeParse(code);
                            const storageFailure = classifyAccountStorageReadFailure(error, controller.signal);
                            await reviewRefusal({
                                error: code ?? storageFailure,
                                ...(reason.success ? { reason: reason.data }
                                    : code === 'api_token_encryption_not_ready' || storageFailure === 'encryption-material-unavailable'
                                        ? { reason: 'encrypted_content_unavailable' } : {}),
                            });
                            return;
                        }
                    }
                    if (!isCurrent()) return;
                    const decision = await request(
                        authorizeEndpoint,
                        {
                            method: 'POST',
                            headers: { accept: 'application/json', 'content-type': 'application/json' },
                            body: JSON.stringify({
                                decision: choice.decision,
                                ...(chosenGrant ? { grant: chosenGrant } : {}),
                                ...contentConsent,
                                consent_token: consentToken,
                            }),
                            redirect: 'error',
                        },
                        { retry: 'none' },
                        readReply,
                    );
                    if (!isCurrent()) return;
                    if (decision.kind === 'refusal' && decision.refusal.reason
                        && decision.refusal.reason !== 'consent_expired') {
                        await reviewRefusal(decision.refusal);
                        return;
                    }
                    settled = true;
                    if (decision.kind === 'refusal') {
                        showProblem({ kind: 'oauth', ...decision.refusal, clientName: info.clientName });
                        return;
                    }
                    const result = McpOAuthWebConsentRedirectV1Schema.safeParse(decision.kind === 'ok' ? decision.body : undefined);
                    if (!result.success) {
                        showProblem({ kind: 'invalid_response' });
                        return;
                    }
                    const redirect = readBoundCallback(result.data.redirectUrl, original.searchParams.get('redirect_uri'));
                    if (!redirect) {
                        showProblem({ kind: 'invalid_redirect' });
                        return;
                    }
                    window.location.replace(redirect.href);
                } catch (error) {
                    settled = true;
                    showUnreachable(error);
                } finally {
                    deciding = false;
                }
            }
            review(false);
        };
        void open().catch(showUnreachable);
        return () => {
            retirement.dispose();
            controller.abort();
        };
    }, [accountId, belongsToHome, framed, generation, href, key, reachable, runtimeOrigin, serverId, serverUrl, transportEndpoint]);

    if (!href) return { kind: 'idle' };
    if (framed) return { kind: 'problem', cause: { kind: 'framed' }, retry };
    if (!belongsToHome) return { kind: 'problem', cause: { kind: 'other_home' }, retry };
    if (!accountId) return { kind: 'sign_in' };
    if (!reachable) return { kind: 'problem', cause: { kind: 'home_unreachable' }, retry };
    return loaded?.key === key ? loaded.state : { kind: 'loading' };
}
