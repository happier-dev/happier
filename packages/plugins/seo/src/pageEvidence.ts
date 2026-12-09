import { httpUrl } from './sites.js';

export const normalizedText = (value: string | undefined) => value?.replace(/\s+/gu, ' ').trim() || null;
export const evidence = (value: string | undefined) => normalizedText(value)?.slice(0, 200) ?? null;

export function canonicalTargets(hrefs: readonly string[], documentUrl: string): string[] {
    return [...new Set(hrefs.flatMap(href => {
        const target = href.trim() ? httpUrl(href, documentUrl) : null;
        return target ? [target.href] : [];
    }))];
}
