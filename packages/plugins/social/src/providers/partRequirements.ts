import type { Article } from './contract.js';
import { nativeProvider } from '../providerRegistry.js';

export function hasPostContent(part: { text: string; media?: readonly unknown[] }): boolean {
    return part.text.trim().length > 0 || (part.media?.length ?? 0) > 0;
}

export function missingPostRequirement(
    provider: string, part: { media?: readonly unknown[]; article?: Article },
) {
    const descriptor = nativeProvider(provider);
    if (descriptor?.requiresMedia && !part.media?.length) return 'media_required';
    if (descriptor?.requiresArticleTitle && !part.article?.title.trim()) return 'article_title_required';
    return null;
}
