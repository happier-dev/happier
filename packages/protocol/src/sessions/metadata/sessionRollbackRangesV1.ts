import { z } from '../../zodRuntimePolicy.js';
import { createStoredReadSchema, defineStoredReadProjection } from '../../json/storedReadSchema.js';

import { SessionRollbackTargetSchema } from '../rollback.js';

export function createSessionRollbackRangeV1Schema(zod: typeof z) {
  const schema = (<T extends z.ZodMiniObject>(schema: T) => zod.core.clone(schema, { ...schema._zod.def, catchall: zod.unknown() }) as z.ZodMiniObject<T['shape'], z.core.$loose>)(zod
    .object({
      target: SessionRollbackTargetSchema,
      startSeqInclusive: zod.number().check(zod.int(), zod.nonnegative()),
      endSeqInclusive: zod.number().check(zod.int(), zod.nonnegative()),
      rolledBackAt: zod.number(),
    }).check(zod.refine((value) => value.endSeqInclusive >= value.startSeqInclusive, {
      message: 'endSeqInclusive must be greater than or equal to startSeqInclusive',
      path: ['endSeqInclusive'],
    })));
  return defineStoredReadProjection(schema, () => zod.safeExtend(schema, {
    target: createStoredReadSchema(SessionRollbackTargetSchema),
  }));
}

export const SessionRollbackRangeV1Schema = createSessionRollbackRangeV1Schema(z);
export type SessionRollbackRangeV1 = z.infer<typeof SessionRollbackRangeV1Schema>;

export function createSessionRollbackRangesV1Schema(zod: typeof z) {
  const rangeSchema = createSessionRollbackRangeV1Schema(zod);
  const schema = zod.looseObject({
    v: zod.literal(1),
    updatedAt: zod.number(),
    ranges: zod.array(rangeSchema),
  });
  return defineStoredReadProjection(schema, () => zod.extend(schema, {
    ranges: zod.array(createStoredReadSchema(rangeSchema)),
  }));
}

export const SessionRollbackRangesV1Schema = createSessionRollbackRangesV1Schema(z);
export type SessionRollbackRangesV1 = z.infer<typeof SessionRollbackRangesV1Schema>;

export function buildSessionRollbackRangesV1(params: Readonly<{
  updatedAt: number;
  ranges: ReadonlyArray<SessionRollbackRangeV1>;
}>): SessionRollbackRangesV1 {
  return {
    v: 1,
    updatedAt: params.updatedAt,
    ranges: [...params.ranges],
  };
}

export function findSessionRollbackRange<Range extends Pick<SessionRollbackRangeV1, 'startSeqInclusive' | 'endSeqInclusive'>>(
  seq: unknown,
  ranges: readonly Range[],
): Range | null {
  if (typeof seq !== 'number') return null;
  return ranges.find(range => seq >= range.startSeqInclusive && seq <= range.endSeqInclusive) ?? null;
}

/**
 * The rewinds a fork inherited from its parent. A fork starts from the parent's conversation as it was
 * when the fork was created, so messages rewound later are still part of the fork's history.
 */
export function selectRollbackRangesInheritedByFork<Range extends Pick<SessionRollbackRangeV1, 'rolledBackAt'>>(
  ranges: readonly Range[],
  forkCreatedAt: unknown,
): readonly Range[] {
  return typeof forkCreatedAt === 'number' && Number.isFinite(forkCreatedAt)
    ? ranges.filter(range => range.rolledBackAt <= forkCreatedAt)
    : ranges;
}

export function readSessionRollbackRangesV1FromMetadata(metadata: unknown): SessionRollbackRangesV1 | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const raw = (metadata as Record<string, unknown>).sessionRollbackRangesV1;
  const parsed = createStoredReadSchema(SessionRollbackRangesV1Schema).safeParse(raw);
  return parsed.success ? parsed.data : null;
}
