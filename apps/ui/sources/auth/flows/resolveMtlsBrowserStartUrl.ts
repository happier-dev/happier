import { isSafeExternalAuthUrl } from '@/auth/providers/externalAuthUrl';

export function resolveMtlsBrowserStartUrl(raw: string, exactServerUrl: string): string | null {
    try {
        const base = new URL(`${exactServerUrl.replace(/\/+$/, '')}/`);
        const value = raw.trim();
        const resolved = /^[a-z][a-z\d+.-]*:/i.test(value)
            ? new URL(value)
            : new URL(value.replace(/^\/+/, ''), base);
        if (resolved.origin !== base.origin || !resolved.pathname.startsWith(base.pathname)) return null;
        const url = resolved.toString();
        return isSafeExternalAuthUrl(url) ? url : null;
    } catch {
        return null;
    }
}
