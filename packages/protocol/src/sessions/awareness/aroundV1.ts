import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { ActionExecuteFailureSchema } from '../../actions/actionExecutionResult.js';
import { SessionAwarenessProjectionV1Schema } from './projectionV1.js';

export const SessionAroundOptionsV1Schema = lazyZodSchema(() => z.strictObject({
  includeFinished: z.optional(z.boolean()),
  includeDeeper: z.optional(z.boolean()),
  includeRuns: z.optional(z.boolean()),
}));
export type SessionAroundOptionsV1 = z.infer<typeof SessionAroundOptionsV1Schema>;

const relation = lazyZodSchema(() => z.enum(['lead', 'peer', 'helper', 'descendant']));
export type SessionAroundRelationV1 = z.infer<typeof relation>;
const address = lazyZodSchema(() => z.strictObject({
  serverId: z.string(),
  sessionId: z.nullable(z.string()),
  runId: z.optional(z.string()),
  machineId: z.optional(z.string()),
}));
const entry = lazyZodSchema(() => z.strictObject({
  name: z.string(),
  relation,
  state: z.string(),
  currentWork: z.nullable(z.string()),
}));
export const SessionAroundRunEntryV1Schema = lazyZodSchema(() => z.union([
  z.safeExtend(entry, { address }),
  z.safeExtend(entry, { unavailable: z.string() }),
]));
const sessionEntry = lazyZodSchema(() => {
  const folderHint = z.optional(z.literal('works in the same folder as you'));
  return z.union([
    z.safeExtend(entry, { address, folderHint }),
    z.safeExtend(entry, { unavailable: z.string(), folderHint }),
  ]);
});

export const SessionAroundRunsV1Schema = lazyZodSchema(() => z.strictObject({
  working: z.number().check(z.int(), z.nonnegative()),
  entries: z.optional(z.array(SessionAroundRunEntryV1Schema)),
}));
export const ExecutionRunAroundProjectionV1Schema = lazyZodSchema(() => z.safeExtend(SessionAroundRunsV1Schema, {
  sessionIsLead: z.optional(z.literal(true)),
}));

export type SessionAroundRunEntryV1 = z.infer<typeof SessionAroundRunEntryV1Schema>;
export type ExecutionRunAroundProjectionV1 = z.infer<typeof ExecutionRunAroundProjectionV1Schema>;

export const SessionAroundResultV1Schema = lazyZodSchema(() => z.strictObject({
  view: z.literal('around'),
  sessions: z.array(sessionEntry),
  backgroundRuns: SessionAroundRunsV1Schema,
  refusal: z.optional(ActionExecuteFailureSchema),
}));

/** Host list facts from the same admitted rows, before identifiers and workspace details are removed. */
export const SessionAroundListRowsV1Schema = lazyZodSchema(() => z.strictObject({
  aroundRows: z.array(z.strictObject({
    awareness: SessionAwarenessProjectionV1Schema,
    manager: z.nullable(z.strictObject({ sessionId: z.string() })),
    writable: z.boolean(),
    sameFolder: z.boolean(),
  })),
}));
