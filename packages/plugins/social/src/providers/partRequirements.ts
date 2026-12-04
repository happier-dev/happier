import type { Article } from './contract.js';
import { nativeProvider } from '../providerRegistry.js';

export function missingPostRequirement(
    provider: string, part: { media?: readonly unknown[]; article?: Article },
) {
    const descriptor = nativeProvider(provider);
    if (descriptor?.requiresMedia && !part.media?.length) return 'media_required';
    if (descriptor?.requiresArticleTitle && !part.article?.title.trim()) return 'article_title_required';
    return null;
}
