import { z } from 'zod';
import { lazySchema } from './lazySchema.js';

export const SessionHandoffEntrySourceV1Schema = lazySchema(() => z.enum(['user', 'agent']));
export type SessionHandoffEntrySourceV1 = z.infer<typeof SessionHandoffEntrySourceV1Schema>;

export const SessionHandoffContextEntryV1Schema = lazySchema(() => z
  .object({
    text: z.string().trim().min(1).max(4000),
    source: SessionHandoffEntrySourceV1Schema,
    confirmed: z.boolean().optional(),
  })
  .strict());
export type SessionHandoffContextEntryV1 = z.infer<typeof SessionHandoffContextEntryV1Schema>;

const HANDOFF_ENTRY_LISTS = ['goals', 'constraints', 'nextSteps', 'decisions', 'openQuestions'] as const;
const MAX_HANDOFF_ENTRIES_TOTAL = 100;

export const SessionHandoffContextV1Schema = lazySchema(() => z
  .object({
    v: z.literal(1),
    goals: z.array(SessionHandoffContextEntryV1Schema).max(50).optional(),
    constraints: z.array(SessionHandoffContextEntryV1Schema).max(50).optional(),
    nextSteps: z.array(SessionHandoffContextEntryV1Schema).max(50).optional(),
    decisions: z.array(SessionHandoffContextEntryV1Schema).max(50).optional(),
    openQuestions: z.array(SessionHandoffContextEntryV1Schema).max(50).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const total = HANDOFF_ENTRY_LISTS.reduce((sum, key) => sum + (value[key]?.length ?? 0), 0);
    if (total > MAX_HANDOFF_ENTRIES_TOTAL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [],
        message: `Handoff context exceeds ${MAX_HANDOFF_ENTRIES_TOTAL} entries.`,
      });
    }
  }));
export type SessionHandoffContextV1 = z.infer<typeof SessionHandoffContextV1Schema>;

export const WorkspaceGitBaselineV1Schema = lazySchema(() => z
  .object({
    v: z.literal(1),
    head: z.string().min(1).max(200).nullable(),
    staged: z.array(z.string().min(1).max(4000)).max(500),
    unstaged: z.array(z.string().min(1).max(4000)).max(500),
    untracked: z.array(z.string().min(1).max(4000)).max(500),
  })
  .strict());
export type WorkspaceGitBaselineV1 = z.infer<typeof WorkspaceGitBaselineV1Schema>;

const WorkspaceFileSummaryV1Schema = z
  .object({
    count: z.number().int().nonnegative(),
    files: z.array(z.string().max(4000)).max(200),
  })
  .strict();

const WorkspaceAttributionBucketV1Schema = z
  .object({
    staged: WorkspaceFileSummaryV1Schema,
    unstaged: WorkspaceFileSummaryV1Schema,
    untracked: WorkspaceFileSummaryV1Schema,
  })
  .strict();

const WorkspaceBaselineComparisonV1Schema = z
  .object({
    available: z.boolean(),
    headBefore: z.string().min(1).max(200).nullable().optional(),
    headChanged: z.boolean().optional(),
    preExisting: WorkspaceAttributionBucketV1Schema.optional(),
    changedSinceBaseline: WorkspaceAttributionBucketV1Schema.optional(),
  })
  .strict();

export const WorkspaceHandoffFactsV1Schema = lazySchema(() => z.discriminatedUnion('status', [
  z
    .object({
      v: z.literal(1),
      status: z.literal('ok'),
      head: z.string().min(1).max(200).nullable(),
      staged: WorkspaceFileSummaryV1Schema,
      unstaged: WorkspaceFileSummaryV1Schema,
      untracked: WorkspaceFileSummaryV1Schema,
      truncated: z.boolean(),
      baseline: WorkspaceBaselineComparisonV1Schema,
    })
    .strict(),
  z
    .object({
      v: z.literal(1),
      status: z.enum(['not_git', 'timeout', 'unavailable']),
    })
    .strict(),
]));
export type WorkspaceHandoffFactsV1 = z.infer<typeof WorkspaceHandoffFactsV1Schema>;
