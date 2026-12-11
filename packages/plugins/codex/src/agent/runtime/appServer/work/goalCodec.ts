import { enum as zEnum, int as zInt, looseObject as zLooseObject, maxLength as zMaxLength, minLength as zMinLength, nonnegative as zNonnegative, nullable as zNullable, number as zNumber, optional as zOptional, positive as zPositive, refine as zRefine, string as zString, trim as zTrim, union as zUnion } from 'zod/mini';
import type {
  SessionWorkStateItemV1,
  SessionWorkStateStatusV1,
} from '@happier-dev/plugin-sdk/sessions/work-state';

import { readExactCodexProviderSessionId } from '../../../../protocol/runtimeDescriptorV1.js';

export const CODEX_APP_SERVER_GOAL_STATUSES = [
  'active',
  'paused',
  'blocked',
  'usageLimited',
  'budgetLimited',
  'complete',
] as const;

export type CodexAppServerGoalStatus = (typeof CODEX_APP_SERVER_GOAL_STATUSES)[number];
export type CodexAppServerWritableGoalStatus = 'active' | 'paused' | 'complete';
type SessionWorkStateStatusReason = NonNullable<SessionWorkStateItemV1['statusReason']>;
type DecodedCodexGoal = SessionWorkStateItemV1 & Readonly<{ vendorRef: string }>;

const CodexAppServerGoalSchema = zLooseObject({
  // Codex minted this thread id and it is the vendor reference Happier sends
  // back for goal control, so presence is checked without rewriting its bytes.
  threadId: zString().check(zRefine((value) => readExactCodexProviderSessionId(value) !== null)),
  objective: zString().check(zTrim(), zMinLength(1), zMaxLength(4000)),
  status: zEnum(CODEX_APP_SERVER_GOAL_STATUSES),
  tokenBudget: zOptional(zNullable(zNumber().check(zPositive()))),
  tokensUsed: zOptional(zNumber().check(zInt(), zNonnegative())),
  timeUsedSeconds: zOptional(zNumber().check(zNonnegative())),
  createdAt: zOptional(zUnion([zString(), zNumber()])),
  updatedAt: zUnion([zString(), zNumber()]),
});

export function normalizeCodexGoalTimestampMs(value: unknown): number | null {
  // App-server goal numbers are Unix seconds. ISO strings remain accepted for
  // deployed read compatibility and Date.parse already returns milliseconds.
  if (
    typeof value === 'number'
    && Number.isSafeInteger(value)
    && value >= 0
    && value <= 8_640_000_000_000
  ) {
    const milliseconds = value * 1000;
    return Number.isSafeInteger(milliseconds) ? milliseconds : null;
  }
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function normalizeReadableStatus(status: CodexAppServerGoalStatus): SessionWorkStateStatusV1 {
  if (status === 'complete') return 'complete';
  if (status === 'active' || status === 'paused') return status;
  return 'blocked';
}

function normalizeReadableStatusReason(
  status: CodexAppServerGoalStatus,
): SessionWorkStateStatusReason | undefined {
  if (status === 'blocked' || status === 'usageLimited' || status === 'budgetLimited') return status;
  return undefined;
}

export function normalizeCodexGoalWritableStatus(
  status: SessionWorkStateItemV1['status'] | undefined,
): CodexAppServerWritableGoalStatus | undefined | null {
  if (status === undefined) return undefined;
  if (status === 'active' || status === 'paused' || status === 'complete') return status;
  return null;
}

export function decodeCodexAppServerGoal(params: Readonly<{
  backendId: string;
  agentId?: string;
  goal: unknown;
}>): DecodedCodexGoal | null {
  const parsed = CodexAppServerGoalSchema.safeParse(params.goal);
  if (!parsed.success) return null;
  const updatedAt = normalizeCodexGoalTimestampMs(parsed.data.updatedAt);
  if (updatedAt === null) return null;
  const createdAt = normalizeCodexGoalTimestampMs(parsed.data.createdAt);
  if (parsed.data.createdAt !== undefined && createdAt === null) return null;
  const statusReason = normalizeReadableStatusReason(parsed.data.status);

  return {
    id: `goal:${parsed.data.threadId}`,
    kind: 'goal',
    origin: 'vendor',
    status: normalizeReadableStatus(parsed.data.status),
    ...(statusReason ? { statusReason } : {}),
    title: parsed.data.objective,
    backendId: params.backendId,
    ...(params.agentId ? { agentId: params.agentId } : {}),
    vendorRef: parsed.data.threadId,
    ...(Object.prototype.hasOwnProperty.call(parsed.data, 'tokenBudget')
      ? { tokenBudget: parsed.data.tokenBudget }
      : {}),
    ...(typeof parsed.data.tokensUsed === 'number' ? { tokensUsed: parsed.data.tokensUsed } : {}),
    ...(typeof parsed.data.timeUsedSeconds === 'number'
      ? { timeUsedSeconds: parsed.data.timeUsedSeconds }
      : {}),
    ...(createdAt !== null ? { createdAt } : {}),
    updatedAt,
  };
}
