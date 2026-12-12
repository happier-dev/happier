import { z } from '../zodRuntimePolicy.js';

export const SESSION_RETENTION_SUMMARY_PATH_V1 = '/v2/sessions/retention-summary';

export const SessionRetentionNoticeRuleV1Schema = z.object({
  retentionDays: z.int().check(z.positive()),
  noticeDays: z.int().check(z.positive()),
  floorAt: z.int().check(z.nonnegative()),
});

export const SessionRetentionSummaryV1Schema = z.object({
  rule: z.nullable(SessionRetentionNoticeRuleV1Schema),
  windowDays: z.int().check(z.nonnegative()),
  sessions: z.int().check(z.nonnegative()),
  ticks: z.array(z.object({
    atMs: z.int().check(z.nonnegative()),
    messages: z.int().check(z.nonnegative()),
    pinned: z.boolean(),
    leaving: z.boolean(),
  })),
  pinnedOlderThanCutoff: z.int().check(z.nonnegative()),
});

export type SessionRetentionSummaryV1 = z.infer<typeof SessionRetentionSummaryV1Schema>;
