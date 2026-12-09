import type { PluginUiProjectionModel } from '../ui/projection';

function isRowOwnedByPlugin(
    id: string,
    row: unknown,
    pluginIds: string | ReadonlySet<string>,
): boolean {
    if (typeof pluginIds === 'string') {
        return id === pluginIds
            || id.startsWith(`${pluginIds}/`)
            || (row !== null && typeof row === 'object' && 'pluginId' in row && row.pluginId === pluginIds);
    }
    if (pluginIds.has(id)) return true;
    const slash = id.indexOf('/');
    if (slash > 0 && pluginIds.has(id.slice(0, slash))) return true;
    return row !== null
        && typeof row === 'object'
        && 'pluginId' in row
        && typeof row.pluginId === 'string'
        && pluginIds.has(row.pluginId);
}

/** Patch one or more producer-owned declarations while preserving every unrelated row and family. */
export function replaceAccountUiDeclarationSlice(
    previous: PluginUiProjectionModel | null,
    next: PluginUiProjectionModel | null,
    pluginId: string | ReadonlySet<string>,
): PluginUiProjectionModel | null {
    if (!previous) return next;
    const updates: Record<string, unknown> = {};
    for (const [family, value] of Object.entries(previous)) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
        const rows = value as Readonly<Record<string, unknown>>;
        const replacement = next?.[family as keyof PluginUiProjectionModel];
        const incoming = replacement && typeof replacement === 'object' && !Array.isArray(replacement)
            ? replacement as Readonly<Record<string, unknown>> : {};
        let changed: Record<string, unknown> | undefined;
        for (const [id, row] of Object.entries(rows)) {
            if (!isRowOwnedByPlugin(id, row, pluginId) || row === incoming[id]) continue;
            changed ??= { ...rows };
            delete changed[id];
        }
        for (const [id, row] of Object.entries(incoming)) {
            if (rows[id] === row) continue;
            changed ??= { ...rows };
            changed[id] = row;
        }
        if (changed) updates[family] = Object.freeze(changed);
    }
    return Object.keys(updates).length === 0 ? previous : Object.freeze({ ...previous, ...updates });
}
