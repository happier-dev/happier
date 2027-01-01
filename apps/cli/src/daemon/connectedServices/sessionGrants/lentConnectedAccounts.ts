import { assertPersonalConnectedAccountMachinePlacement } from '../connectedAccountMachinePlacement';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import type { RequesterSessionRuntimeRefusalCode } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { WorkflowRunSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';

import { readSessionAccountId } from '@/daemon/sessionEncryption/requesterSessionAccountContextCustody';
import type { RestrictedDaemonSessionConnectedServiceGrant } from '@/daemon/spawn/readRestrictedDaemonSessionEnvironment';
import type { TrackedSession } from '@/daemon/types';

import { ConnectedServicesBindingsIngressSchema, parseConnectedServiceBindingSelections } from '../parseConnectedServicesBindings';
import { createSessionGrantConnectedAccounts } from './sessionGrantConnectedAccounts';

/** The accounts a person lent to one piece of their work on this Machine, each by its service. */
export type LentConnectedAccounts = ReadonlyMap<string, RestrictedDaemonSessionConnectedServiceGrant>;

/**
 * Work that runs for a person whose sign-in isn't here answers with exactly the lent accounts it was asked for, or says
 * why it can't. The accounts of this Machine's owner are never a substitute.
 */
type RunTeamConnectedAccount = NonNullable<WorkflowRunSignInsV1['teamConnectedAccount']>;
type LentTeamCredentials = NonNullable<Parameters<typeof createSessionGrantConnectedAccounts>[0]['teamCredentials']>;
export type LentConnectedAccountsReadResult =
  | Readonly<{ ok: true; accounts: LentConnectedAccounts; runTeamCredentials?: LentTeamCredentials }>
  | Readonly<{ ok: false; code: string; message: string }>;
export type ReadLentConnectedAccounts = (connectedServices: ConnectedServiceBindingsV2) =>
  LentConnectedAccountsReadResult | Promise<LentConnectedAccountsReadResult>;

export class LentConnectedAccountsRefusedError extends Error {
  /** Names the refusal to every reader of a failure cause: a cause made from any other error drops an unknown code. */
  readonly failureCause: ActionFailureCauseV1;
  constructor(readonly code: string, message: string, readonly poolName?: string) {
    super(message);
    this.name = 'LentConnectedAccountsRefusedError';
    this.failureCause = { phase: 'dispatch', errorClass: 'Error', errorCode: code, httpStatus: null };
  }
}

/** What was lent to this Session went with a restart of this daemon; continuing the Session brings it again. */
export const SESSION_RESTART_REFUSAL = refuse('lent_accounts_session_restart_required', 'Happier restarted on this computer. Stop this Session and send a message to continue it; then its Runs work again.');

function refuse(code: RequesterSessionRuntimeRefusalCode, message: string) {
  return { ok: false as const, code, message };
}

/** Exactly the requested accounts whose material was lent to this work. */
export function selectLentConnectedAccounts(lent: LentConnectedAccounts, connectedServices: ConnectedServiceBindingsV2,
  lentTo: 'Session' | 'Run' = 'Session', teamAccount?: RunTeamConnectedAccount): LentConnectedAccountsReadResult {
  const accounts = new Map<string, RestrictedDaemonSessionConnectedServiceGrant>();
  const runTeamCredentials: LentTeamCredentials[number][] = [];
  for (const selection of parseConnectedServiceBindingSelections(connectedServices)) {
    if (lentTo === 'Run' && selection.kind === 'team_resource' && selection.deliveryMode === 'direct' && teamAccount) {
      const { resourceId, slot, disclosedMember } = teamAccount.selection.use;
      if (selection.resourceId === resourceId && sameQualifiedConnectedAccountRef(selection.disclosedMember, disclosedMember)) {
        runTeamCredentials.push({ pick: { resourceId, slot }, disclosedMember,
          content: { kind: 'teamCredential', payload: teamAccount.payload } });
        continue;
      }
    }
    const grant = lent.get(selection.serviceId);
    if (selection.kind !== 'profile' || grant?.account.accountId !== selection.profileId) {
      const unlent = lentTo === 'Run' ? "wasn't lent to this Run" : "wasn't lent to this Session, so its Runs can't use it";
      const cause = selection.kind === 'profile' ? `The AI account "${selection.profileId}" (${selection.serviceId}) ${unlent}`
        : selection.kind === 'group' ? `The account pool "${selection.groupId}" (${selection.serviceId}) ${unlent}`
          : `${lentTo === 'Run' ? 'This Run' : 'Runs of this Session'} can't use the Team credential "${selection.resourceId}" (${selection.serviceId}) here yet`;
      return refuse('connected_account_not_lent', `${cause}. ${lentTo === 'Run' ? 'Start a new Run and choose an account for it.' : 'Choose an account the Session was started with.'}`);
    }
    accounts.set(selection.serviceId, grant);
  }
  return { ok: true, accounts, ...(runTeamCredentials.length ? { runTeamCredentials } : {}) };
}

/**
 * The lent accounts of a running Session: what its start opened, kept in memory while it runs. They open only with the
 * Session's key, which this Machine doesn't keep. After a restart of this daemon the person stops the Session and
 * continues it, unless the work asks for no account or only for those that came with the start of a Run.
 */
export function createSessionLentConnectedAccountsReader(tracked: TrackedSession): (connectedServices: ConnectedServiceBindingsV2) => LentConnectedAccountsReadResult {
  return connectedServices => {
    const brought = selectBroughtAccounts(tracked.lentRunAccounts, connectedServices);
    return tracked.lentConnectedAccounts || parseConnectedServiceBindingSelections(connectedServices).every(({ serviceId }) => brought.has(serviceId))
      ? selectLentConnectedAccounts(new Map([...tracked.lentConnectedAccounts ?? [], ...brought]), connectedServices)
      : SESSION_RESTART_REFUSAL;
  };
}

/** What a guest's device sends with a Run start is for that guest's own Session; nobody else's Session gets it. */
export function keepSignInsForSessionRuns(tracked: TrackedSession | null, requesterAccountId: string,
  { accounts: sent, ownAgents = [] }: Pick<WorkflowRunSignInsV1, 'accounts' | 'ownAgents'>): void {
  if (!tracked || readSessionAccountId(tracked) !== requesterAccountId) return;
  const accounts = sent.flatMap(({ account, content }) => 'refusal' in content ? [] : [{ account, content }]);
  tracked.lentRunAccounts = [...accounts, ...(tracked.lentRunAccounts ?? []).filter(held =>
    !accounts.some(({ account }) => sameQualifiedConnectedAccountRef(account, held.account)))];
  tracked.lentRunOwnAgents = [...ownAgents, ...(tracked.lentRunOwnAgents ?? []).filter(held =>
    !ownAgents.some(({ definition }) => definition.id === held.definition.id))];
}

/** Of the accounts that came along, exactly the asked ones. */
function selectBroughtAccounts(accounts: Readonly<WorkflowRunSignInsV1['accounts']> | undefined, connectedServices: ConnectedServiceBindingsV2) {
  const lent = new Map<string, RestrictedDaemonSessionConnectedServiceGrant>();
  for (const selection of parseConnectedServiceBindingSelections(connectedServices)) {
    const held = accounts?.find(({ account }) => selection.kind === 'profile' && account.accountId === selection.profileId
      && buildQualifiedPluginContributionKey(account.service) === selection.serviceId);
    if (held && !('refusal' in held.content)) lent.set(selection.serviceId, { account: held.account, content: held.content });
  }
  return lent;
}

/** The accounts an encrypted person's device lent one Run. A background Run holds them in memory only, so a restart of this daemon ends them. */
export function createRunLentConnectedAccountsReader(signIns: WorkflowRunSignInsV1 | undefined): (connectedServices: ConnectedServiceBindingsV2) => LentConnectedAccountsReadResult {
  return connectedServices => {
    if (!signIns && parseConnectedServiceBindingSelections(connectedServices).length > 0) {
      return refuse('connected_account_not_lent', 'This computer has no AI account of yours for this Run any more. Start a new Run.');
    }
    return selectLentConnectedAccounts(selectBroughtAccounts(signIns?.accounts, connectedServices), connectedServices, 'Run', signIns?.teamConnectedAccount);
  };
}

/** A Run in somebody else's Session has none: no account comes along with it, and the Session's belong to its own person. */
export const readConnectedAccountsInOthersSession: ReadLentConnectedAccounts = connectedServices =>
  parseConnectedServiceBindingSelections(connectedServices).length === 0 ? { ok: true, accounts: new Map() }
    : refuse('connected_account_not_lent', "This Session belongs to somebody else, so your Run here can't use the chosen AI account. Start your own Session with your account.");

/** The incumbent account owners on top of the lent accounts. Throws the typed refusal. */
export async function openLentConnectedAccounts(input: Readonly<{
  read: ReadLentConnectedAccounts;
  ownMachine?: boolean;
  requesterAccountId?: string;
  connectedServices: unknown;
  reloadController: Parameters<typeof createSessionGrantConnectedAccounts>[0]['reloadController'];
}>) {
  const connectedServices = ConnectedServicesBindingsIngressSchema.parse(input.connectedServices) ?? { v: 2, bindingsByServiceId: {} };
  const lent = await input.read(connectedServices);
  if (!lent.ok) throw new LentConnectedAccountsRefusedError(lent.code, lent.message);
  if (input.ownMachine === false) {
    for (const { account, content } of lent.accounts.values()) {
      assertPersonalConnectedAccountMachinePlacement(account, content.authenticationModeId, input.ownMachine);
    }
  }
  return createSessionGrantConnectedAccounts({ grants: lent.accounts, registry: {}, reloadController: input.reloadController,
    requesterAccountId: input.requesterAccountId,
    ...(lent.runTeamCredentials ? { teamCredentials: lent.runTeamCredentials, teamCredentialConsumer: 'execution_run' } : {}) });
}
