import { lazyZodSchema } from '../../lazyZodSchema.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { z } from '../../zodRuntimePolicy.js';

export const WORKFLOW_WORK_CAPACITY_RAISE_REFUSED_V1 = 'workflow_work_capacity_raise_refused';

export const SessionWorkCapacityLimitV1Schema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative()));

export const SessionWorkflowWorkCapacitySharesV1Schema = lazyZodSchema(() => workCapacityShares());

export const SessionWorkCapacityAdmissionV1Schema = lazyZodSchema(() => z.strictObject({
  freePlaces: SessionWorkCapacityLimitV1Schema,
  requestedPlaces: z.optional(SessionWorkCapacityLimitV1Schema),
  workflowShares: z.optional(SessionWorkflowWorkCapacitySharesV1Schema),
  /** The source Session's direct reports that could take a place in a selector Send. */
  restingHelpers: z.optional(z.strictObject({
    serverId: z.string().check(z.minLength(1)),
    sessionIds: z.array(z.string().check(z.minLength(1))).check(z.minLength(1)),
  })),
}));

export type SessionWorkCapacityAdmissionV1 = z.infer<typeof SessionWorkCapacityAdmissionV1Schema>;

const workCapacityShares = () => z.record(z.string().check(z.minLength(1)), SessionWorkCapacityLimitV1Schema);

export const SessionWorkCapacityV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  limit: z.nullable(SessionWorkCapacityLimitV1Schema),
  workflowShares: z.optional(workCapacityShares()),
  workflowApprovalArtifactIds: z.optional(z.record(z.string().check(z.minLength(1)),
    z.array(z.string().check(z.minLength(1))).check(z.minLength(1)))),
  requestedWorkflowShares: z.optional(z.record(z.string().check(z.minLength(1)), z.nullable(SessionWorkCapacityLimitV1Schema))),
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
  const current = readSessionWorkCapacityV1(metadata);
  if (current?.limit === limit) return metadata;
  if (limit === null) {
    return writeWorkflowWorkCapacityV1(metadata, { ...current, v: 1, limit,
      requestedWorkflowShares: Object.fromEntries(Object.keys(current?.workflowShares ?? {}).map(runId => [runId, null])),
    });
  }
  const requestedWorkflowShares: Record<string, number> = {};
  let remaining = limit;
  const shares = Object.entries(current?.workflowShares ?? {}).sort(([left], [right]) => left.localeCompare(right));
  for (const [runId, share] of shares) {
    const requested = Math.min(remaining, current?.requestedWorkflowShares?.[runId] ?? share);
    remaining -= requested;
    if (requested < share) requestedWorkflowShares[runId] = requested;
  }
  return writeWorkflowWorkCapacityV1(metadata, { ...current, v: 1, limit, requestedWorkflowShares });
}

function writeWorkflowWorkCapacityV1<T extends Record<string, unknown>>(metadata: T, capacity: SessionWorkCapacityV1): T {
  const { workflowShares, requestedWorkflowShares, workflowApprovalArtifactIds, ...limit } = capacity;
  const hasShares = workflowShares && Object.keys(workflowShares).length > 0;
  if (limit.limit === null && !hasShares) {
    if (metadata.workCapacityV1 === undefined) return metadata;
    const updated = { ...metadata };
    delete updated.workCapacityV1;
    return updated;
  }
  return { ...metadata, workCapacityV1: { ...limit,
    ...(hasShares ? { workflowShares } : {}),
    ...(workflowApprovalArtifactIds && Object.keys(workflowApprovalArtifactIds).length > 0 ? { workflowApprovalArtifactIds } : {}),
    ...(requestedWorkflowShares && Object.keys(requestedWorkflowShares).length > 0 ? { requestedWorkflowShares } : {}),
  } };
}

export function requestSessionWorkflowWorkCapacityV1<T extends Record<string, unknown>>(
  metadata: T,
  { runId, workCapacityShare }: Readonly<{ runId: string; workCapacityShare: number }>,
): T {
  const capacity = readSessionWorkCapacityV1(metadata);
  const held = capacity?.workflowShares?.[runId];
  const pending = capacity?.requestedWorkflowShares?.[runId];
  if (!capacity || typeof capacity.limit !== 'number' || held === undefined
    || workCapacityShare >= (pending ?? held)) return metadata;
  return writeWorkflowWorkCapacityV1(metadata, { ...capacity,
    requestedWorkflowShares: { ...capacity.requestedWorkflowShares, [runId]: workCapacityShare },
  });
}

export function confirmSessionWorkflowWorkCapacityV1<T extends Record<string, unknown>>(
  metadata: T,
  { runId, workCapacityShare }: Readonly<{ runId: string; workCapacityShare: number | null }>,
): T {
  const capacity = readSessionWorkCapacityV1(metadata);
  const held = capacity?.workflowShares?.[runId];
  if (!capacity || held === undefined) return metadata;
  if (workCapacityShare === null) {
    return capacity.limit === null ? forgetSessionWorkflowWorkCapacityV1(metadata, new Set([runId])) : metadata;
  }
  const pending = capacity.requestedWorkflowShares?.[runId];
  if (workCapacityShare > held || (workCapacityShare === held && pending !== held)) return metadata;
  const requestedWorkflowShares = { ...capacity.requestedWorkflowShares };
  if (typeof pending === 'number' && workCapacityShare <= pending) delete requestedWorkflowShares[runId];
  return writeWorkflowWorkCapacityV1(metadata, { ...capacity,
    workflowShares: { ...capacity.workflowShares, [runId]: workCapacityShare },
    requestedWorkflowShares,
  });
}

export function retainSessionWorkflowWorkCapacityApprovalV1<T extends Record<string, unknown>>(
  metadata: T,
  { runId, artifactId }: Readonly<{ runId: string; artifactId: string }>,
): T {
  const capacity = readSessionWorkCapacityV1(metadata);
  const retained = capacity?.workflowApprovalArtifactIds?.[runId] ?? [];
  if (!capacity || capacity.workflowShares?.[runId] === undefined || retained.includes(artifactId)) return metadata;
  return writeWorkflowWorkCapacityV1(metadata, { ...capacity,
    workflowApprovalArtifactIds: { ...capacity.workflowApprovalArtifactIds, [runId]: [...retained, artifactId] },
  });
}

export function forgetSessionWorkflowWorkCapacityV1<T extends Record<string, unknown>>(
  metadata: T,
  runIds: ReadonlySet<string>,
): T {
  const capacity = readSessionWorkCapacityV1(metadata);
  if (!capacity?.workflowShares || !Object.keys(capacity.workflowShares).some(runId => runIds.has(runId))) return metadata;
  return writeWorkflowWorkCapacityV1(metadata, { ...capacity,
    workflowShares: Object.fromEntries(Object.entries(capacity.workflowShares).filter(([runId]) => !runIds.has(runId))),
    workflowApprovalArtifactIds: Object.fromEntries(Object.entries(capacity.workflowApprovalArtifactIds ?? {})
      .filter(([runId]) => !runIds.has(runId))),
    requestedWorkflowShares: Object.fromEntries(Object.entries(capacity.requestedWorkflowShares ?? {}).filter(([runId]) => !runIds.has(runId))),
  });
}
