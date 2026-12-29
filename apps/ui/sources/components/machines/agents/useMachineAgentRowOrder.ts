import { useState } from 'react';

const EMPTY: readonly never[] = [];

/** A mounted list keeps its layout from the first row whose position is known. Until then every row waits in the tail; later arrivals use it too. */
export function useMachineAgentRowOrder<Row>(
    scope: string | null,
    rows: readonly Row[],
    keyOf: (row: Row) => string,
    isUnplaced?: (row: Row) => boolean,
): Readonly<{ primary: readonly Row[]; trailing: readonly Row[] }> {
    const [order, setOrder] = useState<Readonly<{ scope: string; primary: readonly string[]; trailing: readonly string[] }> | null>(null);
    if (scope === null) return { primary: rows, trailing: EMPTY };

    const byKey = new Map(rows.map(row => [keyOf(row), row]));
    const retained = order?.scope === scope && order.primary.length > 0 ? order : null;
    const primary = retained?.primary.filter(key => byKey.has(key)) ?? [];
    const trailing = retained?.trailing.filter(key => byKey.has(key)) ?? [];
    const seen = new Set([...primary, ...trailing]);
    for (const [key, row] of byKey) {
        if (seen.has(key)) continue;
        if (retained || isUnplaced?.(row)) trailing.push(key);
        else primary.push(key);
    }
    if (order?.scope !== scope || primary.length !== order.primary.length || trailing.length !== order.trailing.length
        || primary.some((key, index) => key !== order.primary[index]) || trailing.some((key, index) => key !== order.trailing[index])) {
        setOrder({ scope, primary, trailing });
    }
    return { primary: primary.map(key => byKey.get(key)!), trailing: trailing.map(key => byKey.get(key)!) };
}
