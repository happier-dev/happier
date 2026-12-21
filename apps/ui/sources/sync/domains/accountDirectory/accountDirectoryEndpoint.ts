import { normalizeAccountServiceEndpoint } from '@happier-dev/protocol/auth/accountServiceEndpoint';

/** Normalize a URL that is safe to use as an Account Service endpoint identity. */
export function normalizeAccountDirectoryEndpoint(value: string): string | null {
    return normalizeAccountServiceEndpoint(String(value ?? ''));
}

/** How a sign-in service without a presented name is shown: its host, never its full URL. */
export function formatAccountServiceHost(value: string): string {
    const normalized = normalizeAccountDirectoryEndpoint(value);
    if (!normalized) return String(value ?? '').trim();
    return new URL(normalized).host;
}
