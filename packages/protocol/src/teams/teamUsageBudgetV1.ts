import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

/**
 * Amounts a Team's owners and admins set against the usage its members share. They only inform: nothing that starts,
 * sends or runs work reads them. The limits of shared AI accounts (`credentials/usageV1.ts`) are the ones that refuse.
 */
const IdSchema = z.string().check(z.minLength(1));

/** A Project has no name here, only the keys members' usage carries. Any one of them finds it again. */
export const TeamUsageBudgetProjectKeyV1Schema = lazyZodSchema(() => z.strictObject({ accountId: IdSchema, key: IdSchema }));

export const TeamUsageBudgetSubjectV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('team') }),
  z.strictObject({ kind: z.literal('member'), accountId: IdSchema }),
  z.strictObject({ kind: z.literal('project'), keys: z.array(TeamUsageBudgetProjectKeyV1Schema).check(z.minLength(1)) }),
]));
export type TeamUsageBudgetSubjectV1 = z.infer<typeof TeamUsageBudgetSubjectV1Schema>;

/** US dollars for each calendar month (UTC). */
export const TeamUsageBudgetV1Schema = lazyZodSchema(() => z.strictObject({
  subject: TeamUsageBudgetSubjectV1Schema,
  monthlyUsd: z.number().check(z.positive()),
}));
export type TeamUsageBudgetV1 = z.infer<typeof TeamUsageBudgetV1Schema>;

/** One changed amount; null removes it. Amounts that are not named stay. */
export const TeamUsageBudgetChangeV1Schema = lazyZodSchema(() => z.strictObject({
  subject: TeamUsageBudgetSubjectV1Schema,
  monthlyUsd: z.nullable(z.number().check(z.positive())),
}));
export type TeamUsageBudgetChangeV1 = z.infer<typeof TeamUsageBudgetChangeV1Schema>;

export function sameTeamUsageBudgetSubjectV1(left: TeamUsageBudgetSubjectV1, right: TeamUsageBudgetSubjectV1): boolean {
  if (left.kind === 'member' && right.kind === 'member') return left.accountId === right.accountId;
  if (left.kind === 'project' && right.kind === 'project') {
    return left.keys.some(({ accountId, key }) => right.keys.some((other) => other.accountId === accountId && other.key === key));
  }
  return left.kind === 'team' && right.kind === 'team';
}

export function changeTeamUsageBudgetsV1(
  budgets: readonly TeamUsageBudgetV1[], changes: readonly TeamUsageBudgetChangeV1[],
): readonly TeamUsageBudgetV1[] {
  return changes.reduce<readonly TeamUsageBudgetV1[]>((current, { subject, monthlyUsd }) => [
    ...current.filter((budget) => !sameTeamUsageBudgetSubjectV1(budget.subject, subject)),
    ...(monthlyUsd === null ? [] : [{ subject, monthlyUsd }]),
  ], budgets);
}
