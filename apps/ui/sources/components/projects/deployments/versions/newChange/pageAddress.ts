import type { DeploymentPage } from '../useDeploymentPages';

/** What somebody typed, as a path of this website. Null when it is plain words or an address elsewhere. */
export function typedPagePath(typed: string, siteAddress: string | null): string | null {
    const words = typed.trim();
    if (!words || /\s/.test(words)) return null;
    if (words.startsWith('/') && !words.startsWith('//')) return words;
    const site = siteAddress === null ? null : new URL(siteAddress);
    const candidate = /^https?:\/\//i.test(words) ? words : site && words.toLowerCase().startsWith(site.host.toLowerCase()) ? `${site.protocol}//${words}` : null;
    if (candidate === null || site === null || !URL.canParse(candidate)) return null;
    const address = new URL(candidate);
    return address.host === site.host ? `${address.pathname}${address.search}` : null;
}

export function searchPages(pages: readonly DeploymentPage[], typed: string): readonly DeploymentPage[] {
    const words = typed.trim().toLowerCase();
    if (!words) return pages;
    return pages.filter((page) => page.path.toLowerCase().includes(words) || page.title?.toLowerCase().includes(words));
}

/** The last part of an address says best which page it is. */
export function pathHeadline(path: string): string {
    const part = path.split(/[?#]/)[0]!.split('/').filter(Boolean).at(-1);
    if (!part) return '/';
    try { return decodeURIComponent(part).replace(/[-_]+/g, ' '); } catch { return part; }
}
