import { lazyZodSchema } from '../../lazyZodSchema.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { z } from '../../zodRuntimePolicy.js';

export const SessionWorkCapacityLimitV1Schema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative()));

export const SessionWorkCapacityAdmissionV1Schema = lazyZodSchema(() => z.strictObject({
  freePlaces: SessionWorkCapacityLimitV1Schema,
  requestedPlaces: z.optional(SessionWorkCapacityLimitV1Schema),
}));

export type SessionWorkCapacityAdmissionV1 = z.infer<typeof SessionWorkCapacityAdmissionV1Schema>;

const workCapacityShares = () => z.record(z.string().check(z.minLength(1)), SessionWorkCapacityLimitV1Schema);

export const SessionWorkCapacityV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  limit: SessionWorkCapacityLimitV1Schema,
  workflowShares: z.optional(workCapacityShares()),
  requestedWorkflowShares: z.optional(workCapacityShares()),
}));

export type SessionWorkCapacityV1 = z.infer<typeof SessionWorkCapacityV1Schema>;

export function readSessionWorkCapacityV1(metadata: unknown): SessionWorkCapacityV1 | null {
  const capacity = readRecord(metadata).workCapacityV1;
  if (capacity === undefined) return null;
  const parsed = SessionWorkCapacityV1Schema.safeParse(capacity);
  return parsed.success ? parsed.data : null;
}

export function writeSessionWorkCapacityLimitV1ToMetadata<T extends Record<string, unknown>>(
  metadata: T,
  limit: number | null,
): T {
  if (limit === null) {
    if (metadata.workCapacityV1 === undefined) return metadata;
    const updated = { ...metadata };
    delete updated.workCapacityV1;
    return updated;
  }
  const current = readSessionWorkCapacityV1(metadata);
  if (current?.limit === limit) return metadata;
  const requestedWorkflowShares: Record<string, number> = {};
  let remaining = limit;
  const shares = Object.entries(current?.workflowShares ?? {}).sort(([left], [right]) => left.localeCompare(right));
  for (const [runId, share] of shares) {
    const requested = Math.min(remaining, current?.requestedWorkflowShares?.[runId] ?? share);
    remaining -= requested;
    if (requested < share) requestedWorkflowShares[runId] = requested;
  }
  return writeWorkflowWorkCapacityV1(metadata, { v: 1, limit, workflowShares: current?.workflowShares, requestedWorkflowShares });
}

function writeWorkflowWorkCapacityV1<T extends Record<string, unknown>>(metadata: T, capacity: SessionWorkCapacityV1): T {
  const { workflowShares, requestedWorkflowShares, ...limit } = capacity;
  return { ...metadata, workCapacityV1: { ...limit,
    ...(workflowShares && Object.keys(workflowShares).length > 0 ? { workflowShares } : {}),
    ...(requestedWorkflowShares && Object.keys(requestedWorkflowShares).length > 0 ? { requestedWorkflowShares } : {}),
  } };
}

export function confirmSessionWorkflowWorkCapacityV1<T extends Record<string, unknown>>(
  metadata: T,
  { runId, workCapacityShare }: Readonly<{ runId: string; workCapacityShare: number }>,
): T {
  const capacity = readSessionWorkCapacityV1(metadata);
  if (!capacity?.workflowShares || capacity.requestedWorkflowShares?.[runId] !== workCapacityShare) return metadata;
  const requestedWorkflowShares = { ...capacity.requestedWorkflowShares };
  delete requestedWorkflowShares[runId];
  return writeWorkflowWorkCapacityV1(metadata, { ...capacity,
    workflowShares: { ...capacity.workflowShares, [runId]: workCapacityShare },
    requestedWorkflowShares,
  });
}

export function forgetSessionWorkflowWorkCapacityV1<T extends Record<string, unknown>>(
  metadata: T,
  runIds: ReadonlySet<string>,
): T {
  const capacity = readSessionWorkCapacityV1(metadata);
  if (!capacity?.workflowShares || !Object.keys(capacity.workflowShares).some(runId => runIds.has(runId))) return metadata;
  const keep = ([runId]: [string, number]) => !runIds.has(runId);
  return writeWorkflowWorkCapacityV1(metadata, { ...capacity,
    workflowShares: Object.fromEntries(Object.entries(capacity.workflowShares).filter(keep)),
    requestedWorkflowShares: Object.fromEntries(Object.entries(capacity.requestedWorkflowShares ?? {}).filter(keep)),
  });
}
