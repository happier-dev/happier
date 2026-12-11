import { useEffect, useState } from 'react';
import { Platform } from 'react-native';

import { Modal } from '@/modal';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getActiveServerSnapshot, type ActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { isServerRuntimeTransportPublished, resolveServerRuntimeOrigin } from '@/sync/runtime/nativeLoopbackTunnels/runtimeOrigin';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { t } from '@/text';

import { MCP_OAUTH_AUTHORIZE_PATH, readMcpOAuthAuthorizeReturnUrl } from './mcpOAuthAuthorizeReturnUrl';

function readBrowserHomeOrigin(home: ActiveServerSnapshot): string | undefined {
    if (!home.serverId || home.carrier === 'iroh' || !isServerRuntimeTransportPublished(home)) return;
    const endpoint = resolveServerRuntimeOrigin(home);
    try {
        const url = new URL(endpoint);
        return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === endpoint ? endpoint : undefined;
    } catch {
        return undefined;
    }
}

export function useMcpOAuthHomeContinuation(enabled: boolean, accountId: string | null, home: ActiveServerSnapshot): boolean {
    const [failedUrl, setFailedUrl] = useState<string>();
    const destination = Platform.OS === 'web' && enabled ? readMcpOAuthAuthorizeReturnUrl() : null;
    const { serverId, serverUrl, generation } = home;
    const origin = destination ? readBrowserHomeOrigin(home) : undefined;
    // The return URL names the Home. Its approved browser transport owns both hops.
    const href = destination && origin && (destination.origin === serverUrl || destination.origin === origin) ? destination.href : undefined;
    const pending = !!href && href !== failedUrl;

    useEffect(() => {
        if (!pending || !href || !origin || !accountId) return;
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (lifetime?.scope.accountId !== accountId) return;
        const isCurrent = () => {
            const current = getActiveServerSnapshot();
            return current.serverId === serverId && current.serverUrl === serverUrl
                && current.generation === generation && readBrowserHomeOrigin(current) === origin
                && lifetime.isCurrent();
        };
        if (!isCurrent()) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        const request = new URL(MCP_OAUTH_AUTHORIZE_PATH, origin);
        request.search = new URL(href).search;
        request.searchParams.set('resume', '1');
        const requestAtHome = createServerFetchAtEndpoint({
            endpointUrl: serverUrl,
            runtimeOrigin: origin,
            serverId,
            isCurrent,
            signal: controller.signal,
            superviseReachability: true,
            recoverStoredCredentials: true,
        });
        const continueToConsent = async () => {
            const consentToken = await requestAtHome(
                request.href,
                { method: 'GET', headers: { accept: 'application/json' }, redirect: 'error' },
                { retry: 'none' },
                async response => {
                    if (!response.ok) throw new Error('Home refused the MCP consent continuation');
                    const body: { consentToken?: unknown } = await response.json();
                    if (typeof body.consentToken !== 'string' || !body.consentToken) {
                        throw new Error('Home returned no MCP consent token');
                    }
                    return body.consentToken;
                },
            );
            if (controller.signal.aborted || !isCurrent()) return;
            const form = document.createElement('form');
            form.method = 'post';
            form.action = new URL(`${MCP_OAUTH_AUTHORIZE_PATH}/continue`, request).href;
            const token = document.createElement('input');
            token.type = 'hidden';
            token.name = 'consent_token';
            token.value = consentToken;
            form.append(token);
            document.body.append(form);
            try {
                form.submit();
            } finally {
                form.remove();
            }
        };
        void continueToConsent().catch(() => {
            if (controller.signal.aborted || !isCurrent()) return;
            setFailedUrl(href);
            Modal.alert(t('common.error'), t('errors.operationFailed'));
        });
        return () => {
            retirement.dispose();
            controller.abort();
        };
    }, [accountId, generation, href, origin, pending, serverId, serverUrl]);

    return pending;
}
