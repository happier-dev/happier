import * as WebBrowser from 'expo-web-browser';

import { Modal } from '@/modal';
import { createDeferredOnce } from '@/modal/async/createDeferredOnce';
import { t } from '@/text';

export const MTLS_IDENTITY_BROWSER_RETURN_PARAM = 'accountIdentity';

export function completeMtlsIdentityBrowserReturn(): boolean {
    try { return WebBrowser.maybeCompleteAuthSession().type === 'success'; }
    catch { return false; }
}

/** Hold the Action in its originating renderer while the approved gateway asks the browser for a certificate. */
export async function collectMtlsBrowserAuthorizationCode(input: Readonly<{
    startUrl: string;
    callback: URL;
    isCurrent: () => boolean;
    signal?: AbortSignal;
}>): Promise<Readonly<{ kind: 'returned'; code: string } | { kind: 'cancelled' } | { kind: 'closed' } | { kind: 'failed'; error?: string }>> {
    const session = createDeferredOnce<WebBrowser.WebBrowserAuthSessionResult | null>();
    let opened = false;
    function abort() {
        session.resolve(null);
        if (opened) WebBrowser.dismissAuthSession();
    }
    input.signal?.addEventListener('abort', abort, { once: true });
    try {
        const confirmed = await Modal.confirm(t('settingsAccount.certificateOnThisDevice'), undefined, {
            confirmText: t('browserPresence.openInYourBrowser'),
            signal: input.signal,
            beforeConfirm: async () => {
                try {
                    if (input.signal?.aborted || !input.isCurrent()) {
                        session.resolve(null);
                        return;
                    }
                    // Expo must open the window from this button press, after the authenticated start request.
                    opened = true;
                    void WebBrowser.openAuthSessionAsync(input.startUrl, input.callback.href).then(session.resolve, () => session.resolve(null));
                } catch {
                    session.resolve(null);
                }
            },
        });
        if (!confirmed || input.signal?.aborted) {
            abort();
            return { kind: 'cancelled' };
        }
        const result = await session.promise;
        if (input.signal?.aborted) return { kind: 'cancelled' };
        if (!result) return { kind: 'failed' };
        if (result.type !== 'success') return { kind: 'closed' };
        const returned = new URL(result.url);
        const error = returned.searchParams.get('error');
        if (error) return { kind: 'failed', error };
        const codes = returned.searchParams.getAll('code');
        returned.searchParams.delete('code');
        return returned.href === input.callback.href && codes.length === 1 && codes[0]
            ? { kind: 'returned', code: codes[0] }
            : { kind: 'failed' };
    } finally {
        input.signal?.removeEventListener('abort', abort);
    }
}
