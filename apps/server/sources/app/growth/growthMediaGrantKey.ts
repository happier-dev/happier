export const GROWTH_MEDIA_GRANT_KEY_PREFIX = 'growth-media-grant:v1:';

export function growthMediaGrantKey(digest: string): string {
    return `${GROWTH_MEDIA_GRANT_KEY_PREFIX}${digest}`;
}
