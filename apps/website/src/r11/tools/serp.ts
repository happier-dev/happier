/**
 * /tools/serp-preview: the parts of a search or share preview that can be computed, not just drawn.
 * Google cuts titles and descriptions by rendered width, not by character count, so the page measures text with a
 * canvas and hands the measure in here; tests hand in a per-character measure.
 */

export type Measure = (text: string) => number;

export function truncateToWidth(text: string, maxWidth: number, measure: Measure): { text: string; truncated: boolean } {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (measure(clean) <= maxWidth) return { text: clean, truncated: false };
    const ellipsis = '…';
    // Longest prefix that fits with the ellipsis (binary search on characters).
    let lo = 0;
    let hi = clean.length;
    while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (measure(clean.slice(0, mid) + ellipsis) <= maxWidth) lo = mid;
        else hi = mid - 1;
    }
    const prefix = clean.slice(0, lo);
    // Back off to the last whole word when there is one, as Google does.
    const space = prefix.lastIndexOf(' ');
    const cut = space > 0 && clean[lo] !== ' ' ? prefix.slice(0, space + 1) : prefix;
    return { text: `${cut}${ellipsis}`, truncated: true };
}

function absoluteUrl(raw: string): string {
    const value = raw.trim();
    return !value || /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`;
}

export function displayUrl(raw: string): { host: string; crumbs: string[] } {
    const value = absoluteUrl(raw);
    if (!value) return { host: 'example.com', crumbs: [] };
    try {
        const url = new URL(value);
        return {
            host: url.hostname.replace(/^www\./, ''),
            crumbs: url.pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part)),
        };
    } catch {
        return { host: raw.trim(), crumbs: [] };
    }
}

export type MetaInput = { title: string; description: string; url: string; siteName: string; image: string };

const escapeHtml = (value: string) =>
    value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function buildMetaTags({ title, description, url, siteName, image }: MetaInput): string {
    const t = title.trim();
    const d = description.trim();
    const u = absoluteUrl(url);
    const s = siteName.trim();
    const i = image.trim();
    const meta = (attr: 'name' | 'property', key: string, value: string) =>
        value ? [`<meta ${attr}="${key}" content="${escapeHtml(value)}" />`] : [];
    return [
        ...(t ? [`<title>${escapeHtml(t)}</title>`] : []),
        ...meta('name', 'description', d),
        ...(u ? [`<link rel="canonical" href="${escapeHtml(u)}" />`] : []),
        ...meta('property', 'og:type', 'website'),
        ...meta('property', 'og:title', t),
        ...meta('property', 'og:description', d),
        ...meta('property', 'og:url', u),
        ...meta('property', 'og:site_name', s),
        ...meta('property', 'og:image', i),
        ...meta('name', 'twitter:card', i ? 'summary_large_image' : 'summary'),
        ...meta('name', 'twitter:title', t),
        ...meta('name', 'twitter:description', d),
        ...meta('name', 'twitter:image', i),
    ].join('\n');
}
