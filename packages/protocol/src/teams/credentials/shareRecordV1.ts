import { lazyZodSchema } from '../../lazyZodSchema.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { z } from '../../zodRuntimePolicy.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { QualifiedConnectedAccountRefSchema, type QualifiedConnectedAccountRef } from '../../connect/qualifiedConnectedAccountPersistence.js';
import { QualifiedConnectedAccountPurposeBindingGroupTargetV1Schema } from '../../connect/connectedAccountPurposeBindings.js';
import { QualifiedConnectedAccountPurposeV1Schema } from '../../connect/connectedAccountPurposes.js';
import { ProviderConnectionIdSchema, ProviderLocalIdSchema } from '../../providers/ids.js';
import { ShareStatementV1Schema, shareStatementNamesRecipientV1 } from '../shareStatementV1.js';
import { TeamCredentialAllowedRoutesV1Schema, type TeamCredentialRouteV1 } from './deliveryV1.js';
import { TeamCredentialResourceAccountGrantV1Schema } from './resourceV1.js';
import { TeamCredentialSavedSecretSourceBindingV1Schema, type TeamCredentialSourceBindingV1 } from './sourceBindingV1.js';
import { editShareRecordV1, type ShareRecordTransportV1 } from '../shareRecordStoreV1.js';

/** The `workspace:` namespace follows the persisted Account mode and its conversion. */
export const TEAM_CREDENTIAL_SHARES_KV_KEY_V1 = 'workspace:team-credential-shares:v1';

const identity = lazyZodSchema(() => z.string().check(z.minLength(1)));

/** What the person shared. Home-issued incarnations and fingerprints are not part of what they agreed to. */
export const TeamCredentialShareSourceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('connected_account'), account: asProtocolZod(QualifiedConnectedAccountRefSchema),
    providerPurpose: z.optional(QualifiedConnectedAccountPurposeV1Schema) }),
  z.strictObject({ kind: z.literal('connected_pool'), pool: QualifiedConnectedAccountPurposeBindingGroupTargetV1Schema,
    accountIds: z.array(identity) }),
  z.omit(TeamCredentialSavedSecretSourceBindingV1Schema, { v: true }),
  z.strictObject({ kind: z.literal('provider_connection'), connectionId: ProviderConnectionIdSchema,
    credentialSlotId: ProviderLocalIdSchema }),
]));
export type TeamCredentialShareSourceV1 = z.infer<typeof TeamCredentialShareSourceV1Schema>;

export const TeamCredentialShareEntryV1Schema = lazyZodSchema(() => z.strictObject({
  statement: ShareStatementV1Schema,
  resourceId: identity,
  source: TeamCredentialShareSourceV1Schema,
  routes: TeamCredentialAllowedRoutesV1Schema,
  unencryptedRecipients: z.boolean(),
  alsoLaterMembers: z.optional(z.literal(true)),
  accountGrants: z.optional(z.array(TeamCredentialResourceAccountGrantV1Schema)),
}));
export type TeamCredentialShareEntryV1 = z.infer<typeof TeamCredentialShareEntryV1Schema>;

/** Raw KV ciphertext names no domain, so the document names its own. */
export const TeamCredentialSharesV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), kind: z.literal('team_credential_shares'), shares: z.array(TeamCredentialShareEntryV1Schema),
}));
export type TeamCredentialSharesV1 = z.infer<typeof TeamCredentialSharesV1Schema>;
export const emptyTeamCredentialSharesV1 = (): TeamCredentialSharesV1 => ({ v: 1, kind: 'team_credential_shares', shares: [] });

/** A pool is shared as the accounts the person saw in it. */
export function projectTeamCredentialShareSourceV1(source: TeamCredentialSourceBindingV1,
  poolAccountIds: readonly string[] = []): TeamCredentialShareSourceV1 {
  switch (source.kind) {
    case 'connected_account': return { kind: source.kind, account: source.target.account,
      ...(source.providerPurpose ? { providerPurpose: source.providerPurpose } : {}) };
    case 'connected_pool': return { kind: source.kind, pool: source.target, accountIds: [...new Set(poolAccountIds)] };
    case 'saved_secret': return { kind: source.kind, resourceId: source.resourceId, resourceRevision: source.resourceRevision };
    case 'provider_connection': return { kind: source.kind, connectionId: source.connectionId,
      credentialSlotId: source.credentialSlotId };
  }
}

function sameSource(shared: TeamCredentialShareSourceV1, requested: TeamCredentialSourceBindingV1): boolean {
  return sameStrictJsonValue(shared, projectTeamCredentialShareSourceV1(requested,
    shared.kind === 'connected_pool' ? shared.accountIds : undefined));
}

export type TeamCredentialShareRefusalV1 =
  'not_shared' | 'source_not_shared' | 'route_not_shared';

/** The one decision whether the Home may use what the person shared. A null route asks for the share itself, over any route. */
export function admitTeamCredentialShareV1(document: TeamCredentialSharesV1, request: Readonly<{
  teamId: string | null; resourceId: string; source: TeamCredentialSourceBindingV1; route: TeamCredentialRouteV1 | null;
  recipientAccountId?: string;
}>): Readonly<{ ok: true; share: TeamCredentialShareEntryV1 }> | Readonly<{ ok: false; reason: TeamCredentialShareRefusalV1 }> {
  const share = document.shares.find(candidate => candidate.resourceId === request.resourceId
    && (request.teamId === null
      ? candidate.statement.teamIds.length === 0 && Boolean(candidate.statement.accountIds?.length)
      : shareStatementNamesRecipientV1(candidate.statement, { kind: 'team', teamId: request.teamId })));
  if (!share) return { ok: false, reason: 'not_shared' };
  if (!sameSource(share.source, request.source)) return { ok: false, reason: 'source_not_shared' };
  if (request.route !== null && !share.routes.includes(request.route)) return { ok: false, reason: 'route_not_shared' };
  if (request.teamId === null && request.recipientAccountId !== undefined
    && !teamCredentialShareAllowsAccountRecipientV1(share, request.recipientAccountId, request.route)) {
    return { ok: false, reason: 'route_not_shared' };
  }
  return { ok: true, share };
}

/** Private Account consent for the exact route to the exact recipient. */
export function teamCredentialShareAllowsAccountRecipientV1(share: TeamCredentialShareEntryV1, accountId: string, route: TeamCredentialRouteV1 | null): boolean {
  return shareStatementNamesRecipientV1(share.statement, { kind: 'account', accountId })
    && Boolean(share.accountGrants?.some(grant => grant.accountId === accountId && (route === null || grant.allowedRoutes.includes(route))));
}

/** Applied to the account chosen for one use, because a pool can gain accounts after it was shared. */
export function teamCredentialShareNamesAccountV1(share: TeamCredentialShareEntryV1, account: QualifiedConnectedAccountRef): boolean {
  const { source } = share;
  if (source.kind === 'connected_account') return sameStrictJsonValue(source.account, account);
  return source.kind === 'connected_pool' && sameStrictJsonValue(source.pool.service, account.service)
    && source.accountIds.includes(account.accountId);
}

/** How the sharer sees one of their shares. `recorded` is null without an entry and for a Plain Account. */
export type TeamCredentialRecordedShareV1 = Readonly<{
  routes: readonly TeamCredentialRouteV1[]; unencryptedRecipients: boolean; poolAccountIds?: readonly string[] }>;
export type TeamCredentialShareStateV1 =
  | Readonly<{ kind: 'shared'; recorded: TeamCredentialRecordedShareV1 | null }>
  /** `usable` while the use of an account in the record would be admitted; an account added since is refused even then. */
  | Readonly<{ kind: 'share_again'; usable: boolean; recorded: TeamCredentialRecordedShareV1 | null; newPoolAccountIds: readonly string[] }>;

/** Compares a share the Home lists with the person's record, using the same decision its use would meet. */
export function readTeamCredentialShareStateV1(input: Readonly<{
  /** Null for a Plain Account, which has no record. */
  document: TeamCredentialSharesV1 | null;
  teamId: string | null; resourceId: string; source: TeamCredentialSourceBindingV1 | null;
  routes: readonly TeamCredentialRouteV1[]; poolAccountIds: readonly string[];
}>): TeamCredentialShareStateV1 {
  if (!input.document) return { kind: 'shared', recorded: null };
  const entry = input.document.shares.find(share => share.resourceId === input.resourceId);
  const poolAccountIds = entry?.source.kind === 'connected_pool' ? entry.source.accountIds : undefined;
  const recorded = entry ? { routes: entry.routes, unencryptedRecipients: entry.unencryptedRecipients,
    ...(poolAccountIds ? { poolAccountIds } : {}) } : null;
  const newPoolAccountIds = input.source?.kind === 'connected_pool' ? input.poolAccountIds.filter(id => !poolAccountIds?.includes(id)) : [];
  const { document, source } = input;
  const admitted = source !== null && input.routes.every(route => admitTeamCredentialShareV1(document,
    { teamId: input.teamId, resourceId: input.resourceId, source, route }).ok);
  return admitted && !newPoolAccountIds.length ? { kind: 'shared', recorded } : { kind: 'share_again', usable: admitted && (!poolAccountIds || input.poolAccountIds.some(id => poolAccountIds.includes(id))), recorded, newPoolAccountIds };
}

export class TeamCredentialSharesUnreadableError extends Error {
  readonly code = 'team_credential_shares_unreadable';
  constructor() {
    super('The record of shared accounts could not be read');
    this.name = 'TeamCredentialSharesUnreadableError';
  }
}

/** Edits shares in the person's record. */
export function createTeamCredentialShareStoreV1(transport: ShareRecordTransportV1) {
  const parse = (value: unknown): TeamCredentialSharesV1 => {
    if (value === null) return emptyTeamCredentialSharesV1();
    const parsed = TeamCredentialSharesV1Schema.safeParse(value);
    if (!parsed.success) throw new TeamCredentialSharesUnreadableError();
    return parsed.data;
  };
  /** `expected` limits the write to an entry no other device has changed since. */
  const change = (current: TeamCredentialSharesV1, resourceId: string, next: TeamCredentialShareEntryV1 | null,
    expected?: Readonly<{ entry: TeamCredentialShareEntryV1 | null }>): TeamCredentialSharesV1 | boolean => {
    const existing = current.shares.find(share => share.resourceId === resourceId);
    if (expected && (expected.entry ? !sameStrictJsonValue(existing, expected.entry) : existing)) return false;
    if (next ? sameStrictJsonValue(existing, next) : !existing) return true;
    return { ...current, shares: [...current.shares.filter(share => share.resourceId !== resourceId), ...(next ? [next] : [])] };
  };
  const edit = (resourceId: string, next: TeamCredentialShareEntryV1 | null,
    expected?: Readonly<{ entry: TeamCredentialShareEntryV1 | null }>) =>
    editShareRecordV1(transport, parse, current => change(current, resourceId, next, expected));
  const replaceMany = (entries: readonly Readonly<{ seen: TeamCredentialShareEntryV1; next: TeamCredentialShareEntryV1 }>[]) => {
    const replacements = entries.map(({ seen, next }) => ({ seen, next: TeamCredentialShareEntryV1Schema.parse(next) }));
    return editShareRecordV1(transport, parse, current => {
      let document = current;
      for (const { seen, next } of replacements) {
        const updated = change(document, next.resourceId, next, { entry: seen });
        // An ended share stays gone. Changed terms on a living share require a fresh Add.
        if (updated === false && document.shares.some(share => share.resourceId === next.resourceId)) return false;
        if (typeof updated !== 'boolean') document = updated;
      }
      return document === current ? true : document;
    });
  };
  return {
    read: async () => parse((await transport.read()).value),
    put: async (share: TeamCredentialShareEntryV1) => { await edit(share.resourceId, TeamCredentialShareEntryV1Schema.parse(share)); },
    /** Writes only over the entry the caller last saw, so it never revives a share another device ended. */
    replace: (seen: TeamCredentialShareEntryV1 | null, share: TeamCredentialShareEntryV1) =>
      edit(share.resourceId, TeamCredentialShareEntryV1Schema.parse(share), { entry: seen }),
    /** A stale editor cannot remove consent it did not read. */
    removeIfCurrent: (seen: TeamCredentialShareEntryV1) =>
      edit(seen.resourceId, null, { entry: seen }),
    /** A single record write that skips ended shares and refuses changed terms. */
    replaceMany,
    /** Returns the entry removed by the successful write, including after a rebase. */
    remove: async (resourceId: string): Promise<TeamCredentialShareEntryV1 | null> => {
      let removed: TeamCredentialShareEntryV1 | null = null;
      await editShareRecordV1(transport, parse, current => {
        removed = current.shares.find(share => share.resourceId === resourceId) ?? null;
        return change(current, resourceId, null);
      });
      return removed;
    },
  };
}
