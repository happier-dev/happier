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
import type { TeamCredentialSourceBindingV1 } from './sourceBindingV1.js';

/** The `workspace:` namespace follows the persisted Account mode and its conversion. */
export const TEAM_CREDENTIAL_SHARES_KV_KEY_V1 = 'workspace:team-credential-shares:v1';

const identity = lazyZodSchema(() => z.string().check(z.minLength(1)));

/** What the person shared. Home-issued incarnations and fingerprints are not part of what they agreed to. */
export const TeamCredentialShareSourceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('connected_account'), account: asProtocolZod(QualifiedConnectedAccountRefSchema),
    providerPurpose: z.optional(QualifiedConnectedAccountPurposeV1Schema) }),
  z.strictObject({ kind: z.literal('connected_pool'), pool: QualifiedConnectedAccountPurposeBindingGroupTargetV1Schema,
    accountIds: z.array(identity) }),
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
}));
export type TeamCredentialShareEntryV1 = z.infer<typeof TeamCredentialShareEntryV1Schema>;

/** Raw KV ciphertext names no domain, so the document names its own. */
export const TeamCredentialSharesV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), kind: z.literal('team_credential_shares'), shares: z.array(TeamCredentialShareEntryV1Schema),
}));
export type TeamCredentialSharesV1 = z.infer<typeof TeamCredentialSharesV1Schema>;

/** A pool is shared as the accounts the person saw in it. */
export function projectTeamCredentialShareSourceV1(source: TeamCredentialSourceBindingV1,
  poolAccountIds: readonly string[] = []): TeamCredentialShareSourceV1 {
  switch (source.kind) {
    case 'connected_account': return { kind: source.kind, account: source.target.account,
      ...(source.providerPurpose ? { providerPurpose: source.providerPurpose } : {}) };
    case 'connected_pool': return { kind: source.kind, pool: source.target, accountIds: [...new Set(poolAccountIds)] };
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
  teamId: string; resourceId: string; source: TeamCredentialSourceBindingV1; route: TeamCredentialRouteV1 | null;
}>): Readonly<{ ok: true; share: TeamCredentialShareEntryV1 }> | Readonly<{ ok: false; reason: TeamCredentialShareRefusalV1 }> {
  const share = document.shares.find(candidate => candidate.resourceId === request.resourceId
    && shareStatementNamesRecipientV1(candidate.statement, { kind: 'team', teamId: request.teamId }));
  if (!share) return { ok: false, reason: 'not_shared' };
  if (!sameSource(share.source, request.source)) return { ok: false, reason: 'source_not_shared' };
  if (request.route !== null && !share.routes.includes(request.route)) return { ok: false, reason: 'route_not_shared' };
  return { ok: true, share };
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
  teamId: string; resourceId: string; source: TeamCredentialSourceBindingV1 | null;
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

type Row = Readonly<{ value: unknown; version: number }>;

/** Edits one share and rebases on another device's write, so neither is lost. */
export function createTeamCredentialShareStoreV1(transport: Readonly<{
  read(): Promise<Row>;
  compareAndSet(value: unknown, version: number): Promise<Readonly<{ success: true; version: number }> | (Row & Readonly<{ success: false }>)>;
}>) {
  const parse = (value: unknown): TeamCredentialSharesV1 => {
    if (value === null) return { v: 1, kind: 'team_credential_shares', shares: [] };
    const parsed = TeamCredentialSharesV1Schema.safeParse(value);
    if (!parsed.success) throw new TeamCredentialSharesUnreadableError();
    return parsed.data;
  };
  /** `expected` limits the write to an entry no other device has changed since; it resolves false otherwise. */
  const edit = async (resourceId: string, next: TeamCredentialShareEntryV1 | null,
    expected?: Readonly<{ entry: TeamCredentialShareEntryV1 | null }>): Promise<boolean> => {
    let row = await transport.read();
    // Every conflict means another device's write landed.
    for (;;) {
      const current = parse(row.value);
      const existing = current.shares.find(share => share.resourceId === resourceId);
      if (next ? sameStrictJsonValue(existing, next) : !existing) return true;
      if (expected && (expected.entry ? !sameStrictJsonValue(existing, expected.entry) : existing)) return false;
      const result = await transport.compareAndSet({ ...current,
        shares: [...current.shares.filter(share => share.resourceId !== resourceId), ...(next ? [next] : [])] }, row.version);
      if (result.success) return true;
      row = result;
    }
  };
  return {
    read: async () => parse((await transport.read()).value),
    put: async (share: TeamCredentialShareEntryV1) => { await edit(share.resourceId, TeamCredentialShareEntryV1Schema.parse(share)); },
    /** Writes only over the entry the caller last saw, so it never revives a share another device ended. */
    replace: (seen: TeamCredentialShareEntryV1 | null, share: TeamCredentialShareEntryV1) =>
      edit(share.resourceId, TeamCredentialShareEntryV1Schema.parse(share), { entry: seen }),
    remove: async (resourceId: string) => { await edit(resourceId, null); },
  };
}
