import { isRecord } from '../../common/records.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { sameQualifiedConnectedAccountGroupRef, type QualifiedConnectedAccountGroupRef } from '../../connect/qualifiedConnectedAccountsV4.js';
import { readActionFailureEnvelope } from './actionFailureEnvelope.js';
import { isActionOutcomeUnknownErrorCodeV1, type ActionExecuteFailure } from '../actionExecutionResult.js';
import { TEAM_CREDENTIAL_GET_ACTION_ID_V1, TEAM_CREDENTIAL_UPDATE_ACTION_ID_V1 } from '../../teams/credentials/actionIdsV1.js';
import { TeamCredentialSourceResourceListOutputV1Schema, type TeamCredentialSourceResourceListInputV1, type TeamCredentialSourceResourceListOutputV1 } from '../../teams/credentials/sourceCandidatesV1.js';
import type { TeamCredentialCreateActionInputV1 } from '../../teams/credentials/actionsV1.js';
import { TeamCredentialResourceSummaryV1Schema, type TeamCredentialResourceSummaryV1, type TeamCredentialUpdateActionInputV1 } from '../../teams/credentials/resourceV1.js';
import { addRecipientsToShareStatementV1 } from '../../teams/shareStatementV1.js';
import { admitTeamCredentialShareV1, projectTeamCredentialShareSourceV1, type createTeamCredentialShareStoreV1, type TeamCredentialShareEntryV1 } from '../../teams/credentials/shareRecordV1.js';

/**
 * The person's own record of what they shared, from the host that holds their Account.
 * `needs_key`: an encrypted Account without its key here, including a guest's or requester's host.
 * `no_record`: the Home itself carries the Action out for an encrypted Account, so nobody can record it.
 */
export type TeamCredentialShareRecordHost =
  | Readonly<{ mode: 'plain' }>
  | Readonly<{ mode: 'needs_key' }>
  | Readonly<{ mode: 'no_record' }>
  | Readonly<{ mode: 'e2ee'; accountId: string; store: ReturnType<typeof createTeamCredentialShareStoreV1> }>;

type Input = Readonly<{
  openRecord(): Promise<TeamCredentialShareRecordHost>;
  readResource(resourceId: string): Promise<TeamCredentialResourceSummaryV1>;
}> & (
  | Readonly<{ kind: 'create'; input: TeamCredentialCreateActionInputV1; callHome(input: Omit<TeamCredentialCreateActionInputV1, 'share'>): Promise<unknown> }>
  | Readonly<{ kind: 'update'; input: TeamCredentialUpdateActionInputV1; callHome(input: Omit<TeamCredentialUpdateActionInputV1, 'share'>): Promise<unknown> }>
  | Readonly<{ kind: 'delete'; input: Readonly<{ resourceId: string; expectedRevision: number }>; callHome(input: unknown): Promise<unknown> }>
);

/** One share belongs to one Team. */
const statementFor = (teamId: string) => addRecipientsToShareStatementV1(null, [{ kind: 'team', teamId }])!;

const refuse = (errorCode: string, error: string, details?: Record<string, string>): ActionExecuteFailure =>
  ({ ok: false, errorCode, error, ...(details ? { details } : {}) });
const recordUnavailable = () => refuse('share_record_unavailable', 'Your record of shared accounts could not be read or saved. Nothing changed. Try again.');
const keyRequired = () => refuse('share_requires_account_key', 'This device does not have your Account key. Share from a device or computer where you are signed in with it.');
const shareAgain = (resourceId: string, where = '') => refuse('share_again_required',
  `Share this account again${where}: use ${TEAM_CREDENTIAL_UPDATE_ACTION_ID_V1} on ${resourceId} with share.teamId, its source and its delivery.`,
  { resourceId, actionId: TEAM_CREDENTIAL_UPDATE_ACTION_ID_V1 });
/** The Home did it, but the share stays unusable until the person records it on their own device. */
const unrecorded = (resourceId: string, result: unknown) => readActionFailureEnvelope(result) ? result
  : shareAgain(resourceId, ' from the Happier app or your own computer before anyone can use it');
const teamChanged = () => refuse('resource_changed', 'This share belongs to another Team than the one you chose. Nothing changed. Open it again and check the Team.');
const poolAccountsRequired = () => refuse('share_pool_accounts_required', 'Name every account of the pool in share.poolAccountIds.');

/** Adding an account to a shared Pool renews the recorded agreement for that account alone. */
export async function renewTeamCredentialPoolSharesForAccountV1(input: Readonly<{
  openRecord(): Promise<TeamCredentialShareRecordHost>;
  readSharePage(input: Omit<TeamCredentialSourceResourceListInputV1, 'limit'>): Promise<unknown>;
  pool: QualifiedConnectedAccountGroupRef;
  accountId: string;
}>): Promise<ActionExecuteFailure | null> {
  const host = await input.openRecord().catch(() => null);
  if (!host) return recordUnavailable();
  if (host.mode !== 'e2ee') return null;
  try {
    const active = new Set<string>();
    const source = { v: 1, kind: 'connected_pool', target: { kind: 'group', ...input.pool } } as const;
    let cursor: string | null = null;
    do {
      const raw = await input.readSharePage({ source, ...(cursor ? { cursor } : {}) });
      const failure = readActionFailureEnvelope(raw);
      if (failure) return failure;
      const page = TeamCredentialSourceResourceListOutputV1Schema.parse(raw);
      for (const resource of page.resources) {
        if (resource.enabled) active.add(resource.id);
      }
      cursor = page.nextCursor;
    } while (cursor);
    if (!active.size) return null;
    const { shares } = await host.store.read();
    const replacements = shares.flatMap(seen => {
      const { source } = seen;
      if (!active.has(seen.resourceId) || source.kind !== 'connected_pool'
        || !sameQualifiedConnectedAccountGroupRef(source.pool, input.pool)
        || source.accountIds.includes(input.accountId)) return [];
      return [{ seen, next: { ...seen, source: { ...source, accountIds: [...source.accountIds, input.accountId] } } }];
    });
    if (!replacements.length) return null;
    return await host.store.replaceMany(replacements) ? null : recordUnavailable();
  } catch {
    return recordUnavailable();
  }
}

/**
 * The Home shows a share's source only to the person who shared it, so only their own shares move.
 * Their own record must already cover the share as it is.
 */
export async function carryOwnTeamSharesV1(moved: Readonly<{ connectionId: string; fingerprints: ReadonlyMap<string, string> }>,
  host: TeamCredentialShareRecordHost,
  execute: (actionId: 'teams.credentials.sourceResources.list' | typeof TEAM_CREDENTIAL_GET_ACTION_ID_V1 | typeof TEAM_CREDENTIAL_UPDATE_ACTION_ID_V1,
    input: unknown) => Promise<unknown>): Promise<void> {
  if (host.mode !== 'plain' && host.mode !== 'e2ee') return;
  const record = host.mode === 'e2ee' ? await host.store.read() : null;
  let cursor: string | null = null;
  do {
    const page: TeamCredentialSourceResourceListOutputV1 = TeamCredentialSourceResourceListOutputV1Schema.parse(await execute('teams.credentials.sourceResources.list',
      { source: { v: 1, kind: 'provider_connection', connectionId: moved.connectionId }, ...(cursor ? { cursor } : {}) }));
    for (const { id: resourceId } of page.resources) {
      try {
        const { teamId, source, revision, deliveryPolicy, brokerPlacement } = TeamCredentialResourceSummaryV1Schema.parse(
          await execute(TEAM_CREDENTIAL_GET_ACTION_ID_V1, { resourceId }));
        const next = source?.kind === 'provider_connection' && source.connectionId === moved.connectionId
          ? moved.fingerprints.get(source.connectionSecurityFingerprint) : undefined;
        if (!source || !next || record && !deliveryPolicy.preferredAllowedModes.every(route =>
          admitTeamCredentialShareV1(record, { teamId, resourceId, source, route }).ok)) continue;
        await execute(TEAM_CREDENTIAL_UPDATE_ACTION_ID_V1, { resourceId, expectedRevision: revision,
          replacement: { custodian: { source: { ...source, connectionSecurityFingerprint: next }, deliveryPolicy, brokerPlacement } } });
      } catch { /* One share that stays behind doesn't hold the others back. */ }
    }
    cursor = page.nextCursor;
  } while (cursor);
}

/** What both the old and the new share allow; nothing when they differ in what is shared. */
function narrow(recorded: TeamCredentialShareEntryV1, next: TeamCredentialShareEntryV1): TeamCredentialShareEntryV1 | null {
  const routes = recorded.routes.filter(route => next.routes.includes(route));
  const { source } = recorded;
  const pool = source.kind === 'connected_pool' && next.source.kind === 'connected_pool'
    && sameStrictJsonValue(source.pool, next.source.pool) ? next.source.accountIds : null;
  if (!routes.length || !sameStrictJsonValue(recorded.statement, next.statement) || !(pool || sameStrictJsonValue(source, next.source))) return null;
  return { ...recorded, routes, unencryptedRecipients: recorded.unencryptedRecipients && next.unencryptedRecipients,
    source: pool && source.kind === 'connected_pool' ? { ...source, accountIds: source.accountIds.filter(id => pool.includes(id)) } : source };
}

/**
 * Changes a Team share and the sharer's own record of it. Permission is added after the Home
 * accepted and removed before the Home is asked, so an interruption never leaves permission behind.
 * A clear refusal changed nothing, so the entry the person had agreed to comes back.
 * What is recorded comes from the person's input or their record, never from the Home's answer.
 */
export async function executeTeamCredentialShareAction(input: Input): Promise<unknown> {
  try { return await execute(input); }
  catch (error) {
    if (error instanceof RecordHostUnavailable) return recordUnavailable();
    throw error;
  }
}

class RecordHostUnavailable extends Error {}
const openHost = (request: Input) => request.openRecord().catch(() => { throw new RecordHostUnavailable(); });

async function execute(request: Input): Promise<unknown> {
  if (request.kind === 'delete') {
    const { resourceId } = request.input;
    const host = await openHost(request);
    if (host.mode !== 'e2ee') return await request.callHome(request.input);
    let removed: TeamCredentialShareEntryV1 | null = null;
    try { removed = await host.store.remove(resourceId); }
    catch {
      // A Team manager ending somebody else's share has no entry of their own to remove.
      const resource = await request.readResource(resourceId);
      if (resource.custodianAccountId === host.accountId) return recordUnavailable();
    }
    const result = await request.callHome(request.input);
    const failure = readActionFailureEnvelope(result);
    if (removed && failure && !isActionOutcomeUnknownErrorCodeV1(failure.errorCode)) {
      await host.store.replace(null, removed).catch(() => undefined);
    }
    return result;
  }

  let next: TeamCredentialShareEntryV1;
  let host: TeamCredentialShareRecordHost;
  if (request.kind === 'create') {
    const { share, ...home } = request.input;
    host = await openHost(request);
    if (host.mode === 'plain') return await request.callHome(home);
    if (host.mode === 'needs_key') return keyRequired();
    if (host.mode === 'no_record') return unrecorded(home.resourceId, await request.callHome(home));
    if (home.source.kind === 'connected_pool' && !share?.poolAccountIds?.length) return poolAccountsRequired();
    try { await host.store.read(); } catch { return recordUnavailable(); }
    next = { statement: statementFor(home.teamId), resourceId: home.resourceId,
      source: projectTeamCredentialShareSourceV1(home.source, share?.poolAccountIds),
      routes: home.deliveryPolicy.preferredAllowedModes, unencryptedRecipients: share?.unencryptedRecipients ?? false };
    const result = await request.callHome(home);
    const settled = await settle(host.store, { previous: null, seen: null, next }, result);
    if (!next.unencryptedRecipients && next.routes.includes('direct') && isRecord(settled) && !readActionFailureEnvelope(settled)) {
      return { ...settled, readableCopiesNotice: 'Members without encryption can use this share via Direct only while your computer is online unless you allow a readable copy by setting share.unencryptedRecipients to true.' };
    }
    return settled;
  }

  const { share, ...home } = request.input;
  const { resourceId } = home;
  const custodian = home.replacement?.custodian;
  const requestedRoutes = (custodian?.deliveryPolicy ?? home.deliveryPolicy)?.preferredAllowedModes;
  if (!share && !requestedRoutes) return await request.callHome(home);
  const resource = await request.readResource(resourceId);
  // The recorded share already covers an unchanged one.
  if (!share && sameStrictJsonValue(requestedRoutes, resource.deliveryPolicy.preferredAllowedModes)
    && (!custodian || sameStrictJsonValue(custodian.source, resource.source))) return await request.callHome(home);
  host = await openHost(request);
  if (host.mode === 'plain') return await request.callHome(home);
  if (host.mode === 'needs_key') return keyRequired();
  if (host.mode === 'no_record') {
    const result = await request.callHome(home);
    const wider = share || custodian && !sameStrictJsonValue(custodian.source, resource.source)
      || requestedRoutes?.some(route => !resource.deliveryPolicy.preferredAllowedModes.includes(route));
    return wider ? unrecorded(resourceId, result) : result;
  }
  const recorded = await host.store.read().then(record => record.shares.find(entry => entry.resourceId === resourceId) ?? null, () => undefined);
  if (recorded === undefined) return recordUnavailable();
  const recordedPool = recorded?.source.kind === 'connected_pool' ? recorded.source : null;
  const keptAccounts = recordedPool && (!custodian || custodian.source.kind === 'connected_pool'
    && sameStrictJsonValue(custodian.source.target, recordedPool.pool)) ? recordedPool.accountIds : undefined;
  const poolAccountIds = share?.poolAccountIds ?? keptAccounts;
  if ((custodian?.source.kind === 'connected_pool' || !custodian && recordedPool) && !poolAccountIds?.length) return poolAccountsRequired();
  // The Team is the one the person chose or recorded; the Home's answer can only disagree with it.
  if (share?.teamId && share.teamId !== resource.teamId) return teamChanged();
  const statement = share?.teamId ? statementFor(share.teamId) : recorded?.statement;
  const source = custodian ? projectTeamCredentialShareSourceV1(custodian.source, poolAccountIds)
    : recordedPool ? { ...recordedPool, accountIds: [...poolAccountIds!] } : recorded?.source;
  const routes = requestedRoutes ?? recorded?.routes;
  if (!statement || !source || !routes) return shareAgain(resourceId);
  next = { statement, resourceId, source, routes,
    unencryptedRecipients: share?.unencryptedRecipients ?? recorded?.unencryptedRecipients ?? false };
  const kept = recorded && narrow(recorded, next);
  if (recorded) {
    try { await (kept ? host.store.put(kept) : host.store.remove(resourceId)); } catch { return recordUnavailable(); }
  }
  return await settle(host.store, { previous: recorded, seen: kept, next }, await request.callHome(home));
}

async function settle(store: ReturnType<typeof createTeamCredentialShareStoreV1>, entry: Readonly<{
  previous: TeamCredentialShareEntryV1 | null; seen: TeamCredentialShareEntryV1 | null; next: TeamCredentialShareEntryV1;
}>, result: unknown) {
  const failure = readActionFailureEnvelope(result);
  if (failure) {
    // An unknown outcome may have changed the share, so only what both versions allow stays.
    if (entry.previous && !isActionOutcomeUnknownErrorCodeV1(failure.errorCode)) {
      // The Home's refusal is the answer; an entry that cannot come back shows as "share again".
      await store.replace(entry.seen, entry.previous).catch(() => undefined);
    }
    return result;
  }
  const written = await store.replace(entry.seen, entry.next).catch(() => false);
  return written ? result : shareAgain(entry.next.resourceId);
}
