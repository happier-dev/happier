import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import type { PrincipalRefV1 } from './principal.js';

const RecipientIdSchema = lazyZodSchema(() => z.string().check(z.minLength(1)));

/**
 * Whom a person shared one item with, sealed by a holder of the item's key. A client that
 * delivers a key without a person sharing at that moment asks this statement first. The item's owner decides where the
 * statement is sealed and opens it; this file knows no item.
 */
export const ShareStatementV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  teamIds: z.array(RecipientIdSchema),
  accountIds: z.optional(z.array(RecipientIdSchema)),
}).check(z.refine(statement => statement.teamIds.length > 0 || !!statement.accountIds?.length, 'Name at least one recipient.')));
export type ShareStatementV1 = z.infer<typeof ShareStatementV1Schema>;

export type ShareStatementRecipientV1 =
  | Readonly<{ kind: 'team'; teamId: string }>
  | Readonly<{ kind: 'account'; accountId: string }>;

/** A Group is shared through its Team, whose roster the Home owns. */
export function readShareStatementRecipientV1(subject: PrincipalRefV1): ShareStatementRecipientV1 {
  return subject.kind === 'account' ? { kind: 'account', accountId: subject.accountId } : { kind: 'team', teamId: subject.teamId };
}

/** Did a person share this item with exactly this Team or Account? */
export function shareStatementNamesRecipientV1(statement: ShareStatementV1 | null | undefined, recipient: ShareStatementRecipientV1): boolean {
  if (!statement) return false;
  return recipient.kind === 'team'
    ? statement.teamIds.includes(recipient.teamId)
    : statement.accountIds?.includes(recipient.accountId) === true;
}

/**
 * May this Account be in the shared audience? Either a person named it, or a person named a Team
 * and the Home, which owns Team rosters, says the Account is in it (owner ruling 340).
 */
export function shareStatementAdmitsAudienceAccountV1(statement: ShareStatementV1 | null | undefined, accountId: string): boolean {
  return !!statement && (statement.teamIds.length > 0 || shareStatementNamesRecipientV1(statement, { kind: 'account', accountId }));
}

/** Returns the same statement when it already names every recipient, so a repeated share writes nothing. */
export function addRecipientsToShareStatementV1(
  statement: ShareStatementV1 | null | undefined, recipients: readonly ShareStatementRecipientV1[],
): ShareStatementV1 | null {
  const added = recipients.filter(recipient => !shareStatementNamesRecipientV1(statement, recipient));
  if (added.length === 0) return statement ?? null;
  const teamIds = new Set(statement?.teamIds);
  const accountIds = new Set(statement?.accountIds);
  for (const recipient of added) {
    if (recipient.kind === 'team') teamIds.add(recipient.teamId);
    else accountIds.add(recipient.accountId);
  }
  return { v: 1, teamIds: [...teamIds], ...(accountIds.size > 0 ? { accountIds: [...accountIds] } : {}) };
}

/** Withdraws one Account; null once nobody is named. */
export function removeAccountFromShareStatementV1(statement: ShareStatementV1 | null | undefined, accountId: string): ShareStatementV1 | null {
  if (!statement || !shareStatementNamesRecipientV1(statement, { kind: 'account', accountId })) return statement ?? null;
  const accountIds = statement.accountIds!.filter(named => named !== accountId);
  if (accountIds.length > 0) return { ...statement, accountIds };
  return statement.teamIds.length > 0 ? { v: 1, teamIds: statement.teamIds } : null;
}

/** Keep only named Teams that still have a direct or Group route to this item. */
export function retainShareStatementTeamsV1(
  statement: ShareStatementV1 | null | undefined, remaining: readonly PrincipalRefV1[],
): ShareStatementV1 | null {
  if (!statement?.teamIds.length) return statement ?? null;
  const activeTeams = new Set(remaining.flatMap(subject => subject.kind === 'account' ? [] : [subject.teamId]));
  const teamIds = statement.teamIds.filter(teamId => activeTeams.has(teamId));
  if (teamIds.length === statement.teamIds.length) return statement;
  return teamIds.length > 0 || statement.accountIds?.length ? { ...statement, teamIds } : null;
}
