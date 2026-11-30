import { readCount, usePublicStat } from './publicStats';

function parseGitHubStars(data: unknown): string | null {
    const count = readCount(data, 'stars');
    if (count === null) return null;
    return count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count);
}

export function useGitHubStars(): string | null {
    return usePublicStat('/api/github/stars', parseGitHubStars, null);
}
