type OrderMap = Readonly<Record<string, ReadonlyArray<string> | undefined>>;

function dedupeOrderKeys(keys: ReadonlyArray<string>): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const key of keys) {
        const normalized = typeof key === 'string' ? key.trim() : '';
        if (!normalized || seen.has(normalized)) continue;
        seen.add(normalized);
        out.push(normalized);
    }
    return out;
}

function insertOrderKey(params: Readonly<{
    keys: ReadonlyArray<string>;
    movedKey: string;
    beforeKey?: string | null;
    afterKey?: string | null;
}>): string[] {
    const withoutMoved = params.keys.filter((key) => key !== params.movedKey);
    if (params.beforeKey) {
        const beforeIndex = withoutMoved.indexOf(params.beforeKey);
        if (beforeIndex >= 0) {
            return [
                ...withoutMoved.slice(0, beforeIndex),
                params.movedKey,
                ...withoutMoved.slice(beforeIndex),
            ];
        }
    }
    if (params.afterKey) {
        const afterIndex = withoutMoved.indexOf(params.afterKey);
        if (afterIndex >= 0) {
            return [
                ...withoutMoved.slice(0, afterIndex + 1),
                params.movedKey,
                ...withoutMoved.slice(afterIndex + 1),
            ];
        }
    }
    return [params.movedKey, ...withoutMoved];
}

/** Order writes replace entire scopes. Send only scopes whose stored order changed. */
export function changedOrderScopes(
    currentMap: OrderMap,
    next: Record<string, string[]>,
    readImplicitOrder?: (scopeKey: string) => readonly string[] | undefined,
): Record<string, string[]> {
    return Object.fromEntries(Object.entries(next).filter(([scopeKey, keys]) => {
        const current = currentMap[scopeKey] ?? readImplicitOrder?.(scopeKey) ?? [];
        return current.length !== keys.length || keys.some((key, index) => key !== current[index]);
    }));
}

/**
 * Builds the next scoped order array after moving `movedKey`.
 *
 * The LATEST current-map order is the baseline (it carries the user's most
 * recent intent, including background reorders). `directKeys` is the set of
 * keys currently present in the (latest) tree scope; it only contributes keys
 * that are NOT already in the current map — newly visible siblings — placed
 * where the list draws them: after the current-map entries, or before them
 * (`unplacedFirst`), as a Session group does. It must never re-order keys the current map
 * already places, otherwise a stale tree snapshot could bias concurrent order.
 *
 * See `.project/plans/session-list-drag-geometry-performance-unification.md`
 * sections 1.5 and 3.5: "latest current-map order is the baseline, not stale
 * snapshot direct keys".
 */
export function buildOrderMapAfterMove(params: Readonly<{
    currentMap: OrderMap;
    scopeKey: string;
    sourceScopeKey?: string;
    movedKey: string;
    directKeys: ReadonlyArray<string>;
    unplacedFirst?: boolean;
    beforeKey?: string | null;
    afterKey?: string | null;
}>): Record<string, string[]> {
    const existingKeys = params.currentMap[params.scopeKey] ?? [];
    const existingKeySet = new Set(dedupeOrderKeys(existingKeys));
    const newlyVisibleKeys = dedupeOrderKeys(params.directKeys)
        .filter((key) => key !== params.movedKey && !existingKeySet.has(key));
    const baseKeys = dedupeOrderKeys(params.unplacedFirst
        ? [...newlyVisibleKeys, ...existingKeys, params.movedKey]
        : [...existingKeys, ...newlyVisibleKeys, params.movedKey]);
    const nextKeys = insertOrderKey({
        keys: baseKeys,
        movedKey: params.movedKey,
        beforeKey: params.beforeKey,
        afterKey: params.afterKey,
    });

    const next = { [params.scopeKey]: nextKeys };
    const sourceScopeKey = params.sourceScopeKey;
    if (sourceScopeKey !== undefined && sourceScopeKey !== params.scopeKey) {
        const sourceKeys = params.currentMap[sourceScopeKey];
        if (sourceKeys?.includes(params.movedKey)) {
            next[sourceScopeKey] = sourceKeys.filter(key => key !== params.movedKey);
        }
    }
    return next;
}
