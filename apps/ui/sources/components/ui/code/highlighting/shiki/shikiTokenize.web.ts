import { resolveShikiLanguageId } from '@/components/ui/code/highlighting/resolveShikiLanguageId';
import {
    clearHappierTextMateThemeRegistrationCacheForKey,
    resolveHappierTextMateThemeId,
} from '@/components/ui/code/highlighting/shiki/happierTextMateTheme';
import type { ShikiScopeToken } from './shikiTokenTypes';
import {
    clearShikiWorkerTheme,
    readShikiWorkerDiagnostics,
    resetShikiWorkerDiagnosticsForTests,
    retainShikiWorker,
    SHIKI_WORKER_FAILURE_REASON,
    tokenizeLinesInShikiWorker,
    tokenizeScopeLinesInShikiWorker,
    type ShikiWorkerDiagnostics,
    type ShikiWorkerFailureReason,
} from './shikiWorkerClient.web';

export {
    readShikiWorkerDiagnostics,
    resetShikiWorkerDiagnosticsForTests,
    retainShikiWorker,
    SHIKI_WORKER_FAILURE_REASON,
};
export type { ShikiWorkerDiagnostics, ShikiWorkerFailureReason };

export type ShikiInlineToken = Readonly<{ text: string; color: string }>;

type ShikiTokenizeLinesParams = Readonly<{
    isDark: boolean;
    language: string;
    lines: readonly string[];
    colors?: Record<string, unknown> | null;
}>;
type ShikiTokenizedLines = Readonly<{ tokensByLine: readonly (readonly ShikiInlineToken[])[]; fg: string }>;

// Bounded LRU cache keyed by (themeId, languageId, code) with entry and total-character ceilings
// so unchanged blocks and recycled transcript rows hit synchronously in O(1) with 0 worker calls.
const SHIKI_TOKENIZATION_CACHE_MAX_ENTRIES = 256;
const SHIKI_TOKENIZATION_CACHE_MAX_CHARS = 2_000_000;
type TokenizationCacheEntry = Readonly<{ value: ShikiTokenizedLines; chars: number }>;
const shikiTokenizationCache = new Map<string, TokenizationCacheEntry>();
let shikiTokenizationCacheTotalChars = 0;
let shikiTokenizationCacheGeneration = 0;

// In-flight deduplication so concurrent identical blocks collapse to one worker request.
const tokenizationInflight = new Map<string, Promise<ShikiTokenizedLines>>();

function getCachedTokenization(cacheKey: string): ShikiTokenizedLines | null {
    const entry = shikiTokenizationCache.get(cacheKey);
    if (!entry) return null;
    shikiTokenizationCache.delete(cacheKey);
    shikiTokenizationCache.set(cacheKey, entry);
    return entry.value;
}

function setCachedTokenization(cacheKey: string, value: ShikiTokenizedLines, chars: number): void {
    const existing = shikiTokenizationCache.get(cacheKey);
    if (existing) {
        shikiTokenizationCacheTotalChars -= existing.chars;
        shikiTokenizationCache.delete(cacheKey);
    }
    if (chars > SHIKI_TOKENIZATION_CACHE_MAX_CHARS) return;
    shikiTokenizationCache.set(cacheKey, { value, chars });
    shikiTokenizationCacheTotalChars += chars;
    while (
        shikiTokenizationCache.size > SHIKI_TOKENIZATION_CACHE_MAX_ENTRIES
        || shikiTokenizationCacheTotalChars > SHIKI_TOKENIZATION_CACHE_MAX_CHARS
    ) {
        const oldestKey = shikiTokenizationCache.keys().next().value as string | undefined;
        if (oldestKey === undefined || oldestKey === cacheKey) break;
        const oldest = shikiTokenizationCache.get(oldestKey);
        shikiTokenizationCache.delete(oldestKey);
        if (oldest) shikiTokenizationCacheTotalChars -= oldest.chars;
    }
}

export function resolveHappierShikiThemeId(params: Readonly<{ isDark: boolean; colors?: Record<string, unknown> | null }>): string {
    return resolveHappierTextMateThemeId(params);
}

function buildShikiTokenizationCacheKey(params: Readonly<{
    code: string;
    languageId: string;
    themeId: string;
}>): string {
    return [params.themeId, params.languageId, params.code].join('\u0000');
}

function resolveTokenizationInput(params: ShikiTokenizeLinesParams) {
    const languageId = resolveShikiLanguageId(params.language) as unknown as string;
    const themeId = resolveHappierShikiThemeId({ isDark: params.isDark, colors: params.colors });
    const code = params.lines.join('\n');
    return { languageId, themeId, code, cacheKey: buildShikiTokenizationCacheKey({ code, languageId, themeId }) };
}

export function clearShikiCacheForKey(oldKey: string): void {
    shikiTokenizationCache.clear();
    shikiTokenizationCacheTotalChars = 0;
    shikiTokenizationCacheGeneration += 1;
    tokenizationInflight.clear();
    clearHappierTextMateThemeRegistrationCacheForKey(oldKey);
    clearShikiWorkerTheme(oldKey);
}

export async function shikiTokenizeScopeLines(params: Readonly<{
    isDark: boolean;
    language: string;
    lines: readonly string[];
    colors?: Record<string, unknown> | null;
}>): Promise<readonly (readonly ShikiScopeToken[])[]> {
    const languageId = resolveShikiLanguageId(params.language) as unknown as string;
    if (languageId === 'text') return params.lines.map((text) => [{ text, column: 0, scopes: [] }]);
    const themeId = resolveHappierShikiThemeId(params);
    return await tokenizeScopeLinesInShikiWorker({
        isDark: params.isDark,
        languageId,
        themeId,
        lines: params.lines,
        colors: params.colors,
    });
}

/**
 * Synchronous O(1) LRU cache read for web code blocks.
 * Uncached blocks return null so first paint stays non-blocking at 0 ms while the worker highlights off-thread.
 */
export function readShikiTokenizedLines(params: ShikiTokenizeLinesParams): ShikiTokenizedLines | null {
    const input = resolveTokenizationInput(params);
    return getCachedTokenization(input.cacheKey);
}

export async function shikiTokenizeLines(params: ShikiTokenizeLinesParams): Promise<ShikiTokenizedLines> {
    const input = resolveTokenizationInput(params);
    const cachedTokens = getCachedTokenization(input.cacheKey);
    if (cachedTokens) return cachedTokens;

    const inflight = tokenizationInflight.get(input.cacheKey);
    if (inflight) return await inflight;

    const cacheGeneration = shikiTokenizationCacheGeneration;
    const promise: Promise<ShikiTokenizedLines> = (async () => {
        const result = await tokenizeLinesInShikiWorker({
            isDark: params.isDark,
            languageId: input.languageId,
            themeId: input.themeId,
            code: input.code,
            lineCount: params.lines.length,
            colors: params.colors,
        });
        if (cacheGeneration === shikiTokenizationCacheGeneration) {
            setCachedTokenization(input.cacheKey, result, input.code.length);
        }
        return result;
    })().finally(() => {
        if (tokenizationInflight.get(input.cacheKey) === promise) {
            tokenizationInflight.delete(input.cacheKey);
        }
    });

    tokenizationInflight.set(input.cacheKey, promise);
    return await promise;
}
