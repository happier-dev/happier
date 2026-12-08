import type { DaemonMcpServersPreviewResponse } from '@happier-dev/protocol';

import { normalizeActionOptionLimit } from './actionOptionInputNormalization';

type PreviewEntry = Extract<DaemonMcpServersPreviewResponse, { ok: true }>['builtIn'][number]
  | Extract<DaemonMcpServersPreviewResponse, { ok: true }>['managed'][number]
  | Extract<DaemonMcpServersPreviewResponse, { ok: true }>['detected'][number];

function buildPreviewOptionItems(params: Readonly<{
  preview: Extract<DaemonMcpServersPreviewResponse, { ok: true }>;
  limit?: unknown;
}>): readonly Readonly<{
  value: string;
  label: string;
  key: string;
  selected: boolean;
  selectable: boolean;
  availability: PreviewEntry['availability'];
  sourceKind: PreviewEntry['sourceKind'];
  scopeKind: PreviewEntry['scopeKind'];
  acpDelivery?: Extract<PreviewEntry, { sourceKind: 'managed' }>['acpDelivery'];
  disabled?: true;
}>[] {
  const entries: PreviewEntry[] = [
    ...params.preview.builtIn,
    ...params.preview.managed,
    ...params.preview.detected,
  ];
  const items = entries.map((entry) => ({
    value: entry.key,
    label: entry.title ?? entry.name,
    key: entry.key,
    selected: entry.selected,
    selectable: entry.selectable,
    availability: entry.availability,
    sourceKind: entry.sourceKind,
    scopeKind: entry.scopeKind,
    ...(entry.sourceKind === 'managed' && entry.acpDelivery ? { acpDelivery: entry.acpDelivery } : {}),
    ...(entry.availability === 'unavailable' ? { disabled: true as const } : {}),
  }));
  const limit = normalizeActionOptionLimit(params.limit);
  return limit ? items.slice(0, limit) : items;
}

export function withSpawnMcpServerOptions(preview: DaemonMcpServersPreviewResponse, limit?: unknown) {
  return preview.ok ? { ...preview, items: buildPreviewOptionItems({ preview, limit }) } : preview;
}
