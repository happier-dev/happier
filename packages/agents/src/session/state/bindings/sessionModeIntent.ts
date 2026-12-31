import type { AcpSessionModeIntentV1, SessionMetadata } from '@happier-dev/protocol';
import { AcpSessionModeOverrideV1Schema } from '@happier-dev/protocol/sessions/metadata/overrides';
import { getIntentMetadataKeysForAlias, SESSION_MODE_OVERRIDE_KEY } from './metadataKeys.js';

function asFiniteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export function readAcpSessionModeIntentFromMetadata(
  metadata: SessionMetadata,
): AcpSessionModeIntentV1 | null {
  const record = metadata as Record<string, unknown>;
  let latest: { value: string | null; updatedAt: number; resumeModeId?: string } | null = null;
  for (const overrideKey of getIntentMetadataKeysForAlias(SESSION_MODE_OVERRIDE_KEY)) {
    const parsed = AcpSessionModeOverrideV1Schema.safeParse(record[overrideKey]);
    if (!parsed.success) continue;
    const rawValue = parsed.data.modeId;
    const candidate = {
      value: typeof rawValue === 'string' && rawValue.trim() ? rawValue.trim() : null,
      updatedAt: asFiniteNumber(parsed.data.updatedAt),
      ...(parsed.data.resumeModeId ? { resumeModeId: parsed.data.resumeModeId } : {}),
    };
    if (!latest || candidate.updatedAt > latest.updatedAt) {
      latest = candidate;
    }
  }
  return latest
    ? { v: 1, modeId: latest.value, updatedAt: latest.updatedAt, ...(latest.resumeModeId ? { resumeModeId: latest.resumeModeId } : {}) }
    : null;
}
