import { useEffect, useState } from 'react';
import { Platform } from 'react-native';

import { Modal } from '@/modal';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { serverFetch } from '@/sync/http/client';
import { t } from '@/text';

import { MCP_OAUTH_AUTHORIZE_PATH, readMcpOAuthAuthorizeReturnUrl } from './mcpOAuthAuthorizeReturnUrl';

export function useMcpOAuthHomeContinuation(enabled: boolean, accountReady: boolean, homeUrl: string): boolean {
    const [failedUrl, setFailedUrl] = useState<string>();
    const destination = Platform.OS === 'web' && enabled ? readMcpOAuthAuthorizeReturnUrl() : null;
    const href = destination?.origin === homeUrl ? destination.href : undefined;
    const pending = !!href && href !== failedUrl;

    useEffect(() => {
        if (!pending || !href || !accountReady) return;
        const home = getActiveServerSnapshot();
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) return;
        const controller = new AbortController();
        const request = new URL(href);
        request.searchParams.set('resume', '1');
        const continueToConsent = async () => {
            const consentToken = await serverFetch(
                `${request.pathname}${request.search}`,
                { method: 'GET', headers: { accept: 'application/json' }, redirect: 'error', signal: controller.signal },
                { expectedActiveServer: home, retry: 'none' },
                async response => {
                    if (!response.ok) throw new Error('Home refused the MCP consent continuation');
                    const body: { consentToken?: unknown } = await response.json();
                    if (typeof body.consentToken !== 'string' || !body.consentToken) {
                        throw new Error('Home returned no MCP consent token');
                    }
                    return body.consentToken;
                },
            );
            if (controller.signal.aborted || !lifetime.isCurrent() || getActiveServerSnapshot().generation !== home.generation) return;
            const form = document.createElement('form');
            form.method = 'post';
            form.action = new URL(`${MCP_OAUTH_AUTHORIZE_PATH}/continue`, request.origin).href;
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
            if (controller.signal.aborted || !lifetime.isCurrent()) return;
            setFailedUrl(href);
            Modal.alert(t('common.error'), t('errors.operationFailed'));
        });
        return () => controller.abort();
    }, [accountReady, href, pending]);

    return pending;
}
