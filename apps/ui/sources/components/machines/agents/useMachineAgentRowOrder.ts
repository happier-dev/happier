import { useState } from 'react';

const EMPTY: readonly never[] = [];

/** A mounted list keeps its first layout. Rows without a position, and later arrivals, use the tail. */
export function useMachineAgentRowOrder<Row>(
    scope: string | null,
    rows: readonly Row[],
    keyOf: (row: Row) => string,
    isUnplaced?: (row: Row) => boolean,
): Readonly<{ primary: readonly Row[]; trailing: readonly Row[] }> {
    const [order, setOrder] = useState<Readonly<{ scope: string; primary: readonly string[]; trailing: readonly string[] }> | null>(null);
    if (scope === null) return { primary: rows, trailing: EMPTY };

    const byKey = new Map(rows.map(row => [keyOf(row), row]));
    const retained = order?.scope === scope ? order : null;
    const primary = retained?.primary.filter(key => byKey.has(key)) ?? [];
    const trailing = retained?.trailing.filter(key => byKey.has(key)) ?? [];
    const seen = new Set([...primary, ...trailing]);
    for (const [key, row] of byKey) {
        if (seen.has(key)) continue;
        if ((retained && (retained.primary.length > 0 || retained.trailing.length > 0)) || isUnplaced?.(row)) trailing.push(key);
        else primary.push(key);
    }
    if (!retained || primary.length !== retained.primary.length || trailing.length !== retained.trailing.length
        || primary.some((key, index) => key !== retained.primary[index]) || trailing.some((key, index) => key !== retained.trailing[index])) {
        setOrder({ scope, primary, trailing });
    }
    return { primary: primary.map(key => byKey.get(key)!), trailing: trailing.map(key => byKey.get(key)!) };
}
