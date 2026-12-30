export function cellPosition(ref: string): { column: number; row: number } {
    let column = 0;
    let offset = 0;
    while (ref.charCodeAt(offset) >= 65 && ref.charCodeAt(offset) <= 90) {
        column = column * 26 + ref.charCodeAt(offset) - 64;
        offset++;
    }
    return { column, row: Number(ref.slice(offset)) };
}

type FormulaCell = { sheet: string; ref: string; formula?: string };
type Reference = { sheet: string; start: string; end: string };

function formulaReferences(cell: FormulaCell): Reference[] | undefined {
    if (!cell.formula) return undefined;
    const formula = cell.formula.trim().replace(/^=\s*/u, '');
    // Infer only ordinary A1 references. Unfamiliar Excel syntax stays in sheet order.
    const token = /(?:(?<sheet>'(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!)?(?<start>\$?[A-Z]{1,3}\$?[1-9]\d*)(?::(?<end>\$?[A-Z]{1,3}\$?[1-9]\d*))?(?![\w.(])|(?<fn>[A-Z]+)\s*(?=\()|[\d.]+|[\s=+*/%^(),;<>-]/giu;
    const references: Reference[] = [];
    let offset = 0;
    for (const match of formula.matchAll(token)) {
        const { sheet, start, end, fn } = match.groups ?? {};
        if (match.index !== offset || fn && /^(INDIRECT|OFFSET)$/iu.test(fn)) return undefined;
        offset += match[0].length;
        if (start) {
            // A direct link repeats the source value, so it leaves the source eligible as the lead consequence.
            if (!end && match[0] === formula) return [];
            references.push({
                sheet: (sheet?.replace(/^'|'$/gu, '').replaceAll("''", "'") ?? cell.sheet).toUpperCase(),
                start: start.replaceAll('$', '').toUpperCase(),
                end: (end ?? start).replaceAll('$', '').toUpperCase(),
            });
        }
    }
    return offset === formula.length ? references : undefined;
}

export function consequenceOrder(cells: readonly FormulaCell[]): readonly number[] {
    const order = cells.map((_, index) => index);
    const sheets = new Map<string, Map<string, number>>();
    for (const index of order) {
        const sheet = cells[index]!.sheet.toUpperCase();
        const indexes = sheets.get(sheet) ?? new Map<string, number>();
        indexes.set(cells[index]!.ref, index);
        sheets.set(sheet, indexes);
    }
    const dependencies = new Set<number>();
    for (const cell of cells) {
        const references = formulaReferences(cell);
        if (!references) return order;
        for (const { sheet, start, end } of references) {
            const indexes = sheets.get(sheet);
            if (!indexes) continue;
            if (start === end) {
                const index = indexes.get(start);
                if (index !== undefined) dependencies.add(index);
                continue;
            }
            const from = cellPosition(start);
            const to = cellPosition(end);
            for (const [ref, index] of indexes) {
                const { column, row } = cellPosition(ref);
                if (column >= Math.min(from.column, to.column) && column <= Math.max(from.column, to.column)
                    && row >= Math.min(from.row, to.row) && row <= Math.max(from.row, to.row)) dependencies.add(index);
            }
        }
    }
    return [...order.filter(index => !dependencies.has(index)), ...order.filter(index => dependencies.has(index))];
}
