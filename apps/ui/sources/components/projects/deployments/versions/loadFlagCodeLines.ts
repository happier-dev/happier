import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { searchWorkspaceFileContents } from '@/sync/domains/workspaces/files/workspaceFileContentSearch';
import { listReachableFlagCheckouts } from './flagCheckout';

type FlagCodeLine = Readonly<{ path: string; line: number; text: string }>;

export async function loadFlagCodeLines(
    lifetime: ServerAccountScopeLifetime,
    { projectSourceId, keys }: Readonly<{ projectSourceId: string; keys: readonly string[] }>,
): Promise<Record<string, readonly FlagCodeLine[]> | null> {
    const checkouts = listReachableFlagCheckouts(lifetime, projectSourceId);
    if (!checkouts.length) return null;
    const hits = new Map([...new Set(keys)].filter(key => key.length > 0).map(key => [key, [] as FlagCodeLine[]]));
    if (hits.size === 0) return {};
    const query = [...hits.keys()].map(key => key.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('|');
    for (const { scope } of checkouts) {
        const page = await searchWorkspaceFileContents({ scope, accountLifetime: lifetime, query, regex: true, matchCase: true })
            .catch((error: unknown) => {
                if (!lifetime.isCurrent()) return null;
                throw error;
            });
        if (!page || !lifetime.isCurrent()) return null;
        if (page.coverage === 'unavailable') continue;
        for (const { path, matches } of page.items) {
            const seen = new Set<number>();
            for (const { line, text } of matches) {
                if (seen.has(line)) continue;
                seen.add(line);
                for (const [key, lines] of hits) {
                    if (text.includes(key)) lines.push({ path, line, text });
                }
            }
        }
        return Object.fromEntries(hits);
    }
    return null;
}
