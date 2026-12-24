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
    const aborted = createDeferredOnce<null>();
    let opened = false;
    function abort() {
        aborted.resolve(null);
        if (opened) WebBrowser.dismissAuthSession();
    }
    // Runs up to the browser's window without waiting for anything, so a press that calls it still counts.
    async function openWindow(): Promise<WebBrowser.WebBrowserAuthSessionResult | 'blocked' | null> {
        try {
            if (input.signal?.aborted || !input.isCurrent()) return null;
            opened = true;
            return await Promise.race([aborted.promise, WebBrowser.openAuthSessionAsync(input.startUrl, input.callback.href)]);
        } catch (error) {
            return error instanceof Error && 'code' in error && error.code === 'ERR_WEB_BROWSER_BLOCKED' ? 'blocked' : null;
        }
    }
    input.signal?.addEventListener('abort', abort, { once: true });
    try {
        // The press that started this usually still lets the browser open a window. Ask for one more press only when it doesn't.
        let result = await openWindow();
        if (result === 'blocked') {
            let pressed: ReturnType<typeof openWindow> = Promise.resolve(null);
            const confirmed = await Modal.confirm(t('settingsAccount.certificateOnThisDevice'), undefined, {
                confirmText: t('browserPresence.openInYourBrowser'),
                signal: input.signal,
                beforeConfirm: async () => { pressed = openWindow(); },
            });
            if (!confirmed) {
                abort();
                return { kind: 'cancelled' };
            }
            result = await pressed;
        }
        if (input.signal?.aborted) return { kind: 'cancelled' };
        if (!result || result === 'blocked') return { kind: 'failed' };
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
