import type { Article } from './contract.js';

export function missingPostRequirement(
    provider: string, part: { media?: readonly unknown[]; article?: Article },
) {
    if (provider === 'instagram' && !part.media?.length) return 'media_required';
    if (provider === 'devto' && !part.article?.title.trim()) return 'article_title_required';
    return null;
}
