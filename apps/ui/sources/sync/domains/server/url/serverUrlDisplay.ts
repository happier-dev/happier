import { canonicalizeServerUrl } from './serverUrlCanonical';
import { redactPublicShareCapabilityUrl } from '@happier-dev/protocol/crypto/publicShareCapabilityUrl';

export function toServerUrlDisplay(raw: string): string {
    const canonical = canonicalizeServerUrl(raw);
    if (!canonical) return '';
    try {
        const parsed = new URL(canonical);
        const port = parsed.port ? `:${parsed.port}` : '';
        const path = redactPublicShareCapabilityUrl(parsed.pathname).replace(/\/+$/, '');
        return `${parsed.protocol}//${parsed.hostname}${port}${path}`;
    } catch {
        return canonical;
    }
}

/** The host a Home address names ("studio.example.test"), for a sentence about an unnamed Home; '' when it has none. */
export function toServerHostDisplay(raw: string): string {
    const canonical = canonicalizeServerUrl(raw);
    if (!canonical) return '';
    try {
        return new URL(canonical).hostname;
    } catch {
        return '';
    }
}
