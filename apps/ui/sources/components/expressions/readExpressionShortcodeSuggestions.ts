import type { AutocompleteSuggestion } from '@/components/autocomplete/autocompleteTypes';
import { readInstalledAssetPacks } from '@/components/store/catalog/storeAssetsInstalled';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { isExpressionShortcodeQuery, resolveExpressionShortcodeSuggestions } from './expressionShortcodeSuggestions';

export const EXPRESSION_SHORTCODE_RESULT_LIMIT = 12;

/** Share the composer demand and ordering with mounted comment composers. */
export async function readExpressionShortcodeSuggestions(
    query: string,
    limit: number,
    signal?: AbortSignal,
    publish?: (rows: readonly AutocompleteSuggestion[]) => void,
    lifetime?: ServerAccountScopeLifetime | null,
): Promise<readonly AutocompleteSuggestion[]> {
    if (!isExpressionShortcodeQuery(query)) return [];
    const packs = await readInstalledAssetPacks(signal, publish && (held => {
        publish(resolveExpressionShortcodeSuggestions(query, limit, held));
    }), undefined, lifetime);
    return resolveExpressionShortcodeSuggestions(query, limit, packs);
}
