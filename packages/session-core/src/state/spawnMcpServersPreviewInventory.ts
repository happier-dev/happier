import { DaemonMcpServersPreviewResponseSchema, readPendingProjectMcpPreviewFailureV1 } from '@happier-dev/protocol/mcp/servers/previewV1';

/** Nothing was asked: a preview needs a computer and an Agent, and must not look like an empty list. */
export function refuseSpawnMcpServersPreview(missing: 'machine' | 'agent') {
  const errorCode = missing === 'machine' ? 'machine_not_selected' : 'invalid_selection';
  return { ok: false, errorCode, error: errorCode, items: [], preview: null } as const;
}

/** Released Action presentation is a projection of the canonical machine producer. */
export function projectSpawnMcpServersPreviewInventory(raw: unknown, limit?: number) {
  const preview = DaemonMcpServersPreviewResponseSchema.parse(raw);
  if (!preview.ok) {
    const pending = readPendingProjectMcpPreviewFailureV1(preview);
    return { ...(pending ?? { ok: preview.ok, errorCode: preview.errorCode, error: preview.error }), items: [], preview };
  }
  const entries = [...preview.builtIn, ...preview.managed, ...preview.detected];
  const items = entries.map(entry => ({ value: entry.key, label: entry.title ?? entry.name,
    selected: entry.selected, selectable: entry.selectable, sourceKind: entry.sourceKind,
    authMode: entry.authMode, availability: entry.availability }));
  // This is the released options-list bound, not a limit on generic capabilities.
  const bounded = typeof limit === 'number' && Number.isFinite(limit) && Math.floor(limit) > 0 ? Math.min(Math.floor(limit), 200) : null;
  return { ok: preview.ok, items: bounded ? items.slice(0, bounded) : items, preview };
}
