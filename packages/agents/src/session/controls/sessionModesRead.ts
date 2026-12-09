import { z } from 'zod/mini';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import type { SessionOwnerModeCatalogV2 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

const BoundedIdentifierSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(256)));
const TimestampSchema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)));
const SessionOwnerModeCatalogItemV1Schema = lazyZodSchema(() => z.strictObject({
  id: BoundedIdentifierSchema,
  name: z.string().check(z.trim(), z.minLength(1), z.maxLength(2_000)),
  description: z.optional(z.string().check(z.maxLength(20_000))),
}));
const SessionOwnerModeCatalogV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  agentId: BoundedIdentifierSchema,
  updatedAt: TimestampSchema,
  currentModeId: BoundedIdentifierSchema,
  availableModes: z.array(SessionOwnerModeCatalogItemV1Schema).check(z.maxLength(2_048)),
}));
const SessionOwnerModeCatalogV2Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(2),
  agentId: BoundedIdentifierSchema,
  updatedAt: TimestampSchema,
  currentModeId: z.nullable(BoundedIdentifierSchema),
  availableModes: z.array(SessionOwnerModeCatalogItemV1Schema).check(z.maxLength(2_048)),
}));
const SessionOwnerModeCatalogV1ReadSchema = lazyZodSchema(() => createStoredReadSchema(SessionOwnerModeCatalogV1Schema));
const SessionOwnerModeCatalogV2ReadSchema = lazyZodSchema(() => createStoredReadSchema(SessionOwnerModeCatalogV2Schema));

function normalizeLegacySessionModesV1Record(input: unknown): Record<string, unknown> | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const record = input as Record<string, unknown>;
  const canonicalAgentId = typeof record.agentId === 'string' ? record.agentId.trim() : '';
  const legacyAgentId = typeof record.provider === 'string' ? record.provider.trim() : '';
  if ((!canonicalAgentId && !legacyAgentId) || (canonicalAgentId && legacyAgentId && canonicalAgentId !== legacyAgentId)) {
    return null;
  }
  const { provider: _legacyAgentId, ...rest } = record;
  return { ...rest, agentId: canonicalAgentId || legacyAgentId };
}

/** Single local reader matching protocol readSessionModesMetadata without loading sessionMetadataSchemasV1. */
export function readSessionModesMetadataLocal(
  metadata: Readonly<Record<string, unknown>> | null | undefined,
): SessionOwnerModeCatalogV2 | null {
  if (!metadata) return null;
  if ('sessionModesV2' in metadata) {
    const parsed = SessionOwnerModeCatalogV2ReadSchema.safeParse(metadata.sessionModesV2);
    return parsed.success ? parsed.data : null;
  }
  const rawLegacy = metadata.sessionModesV1 ?? metadata.acpSessionModesV1;
  if (rawLegacy === undefined || rawLegacy === null) return null;
  const parsed = SessionOwnerModeCatalogV1ReadSchema.safeParse(normalizeLegacySessionModesV1Record(rawLegacy));
  return parsed.success ? { ...parsed.data, v: 2 } : null;
}
