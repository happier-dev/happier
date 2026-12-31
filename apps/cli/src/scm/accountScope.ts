import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { readHostReviewedChildOriginalAuthorizationV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';

const requesterAccount = new AsyncLocalStorage<Readonly<{ accountId: string;
  executionAuthorization?: ExternalActionExecutionAuthorizationV1; workflowOriginSessionId?: string }>>();

/**
 * Private host binding from admitted Action/Run custody, never an SCM input field.
 * `workflowOriginSessionId` is a detached Workflow Run's admitted origin Session;
 * it is never inherited, so a nested direct SCM Action keeps its own selector.
 */
export function runWithScmAccountScope<T>(accountId: string | undefined, effect: () => T,
  executionAuthorization?: ExternalActionExecutionAuthorizationV1, workflowOriginSessionId?: string): T {
  if (!accountId) throw new PluginError({ code: 'DIFF_UNAVAILABLE', message: 'SCM requester Account is unavailable' });
  const current = requesterAccount.getStore();
  const authorization = executionAuthorization ?? (current?.accountId === accountId ? current.executionAuthorization : undefined);
  if (authorization && authorization.binding.accountId !== accountId) {
    throw new PluginError({ code: 'DIFF_UNAVAILABLE', message: 'SCM requester Account does not match its admission' });
  }
  return requesterAccount.run({ accountId, ...(authorization ? { executionAuthorization: authorization } : {}),
    ...(workflowOriginSessionId ? { workflowOriginSessionId } : {}) }, effect);
}

export function runWithoutScmAccountScope<T>(effect: () => T): T {
  return requesterAccount.exit(effect);
}

export function readScmAccountScope(): string | undefined {
  return requesterAccount.getStore()?.accountId;
}

/** The admitted Workflow origin Session bound to this detached Run's requester scope. */
export function readScmWorkflowOriginSessionId(): string | undefined {
  return requesterAccount.getStore()?.workflowOriginSessionId;
}

export function readScmExecutionAuthorization(): ExternalActionExecutionAuthorizationV1 | undefined {
  return requesterAccount.getStore()?.executionAuthorization;
}

/** Unattributed development shelves remain untouched; they cannot be assigned by pathname. */
export function resolveScmAccountStorageKey(accountId = readScmAccountScope()): string {
  if (!accountId) throw new PluginError({ code: 'DIFF_UNAVAILABLE', message: 'SCM requester Account is unavailable' });
  return createHash('sha256').update(accountId).digest('hex');
}

export function resolveScmAccountStorageDirectory(directory: string, accountId = readScmAccountScope()): string {
  return join(directory, 'accounts', resolveScmAccountStorageKey(accountId));
}

type ScmRequesterAccountContext = import('@/daemon/sessionEncryption/requesterAccountActionContext').RequesterAccountActionContext;
export type ScmRequesterConnectedAccounts = Pick<import('@/plugins/runtime/invocation/services/connectedAccounts').StablePluginConnectedAccountsOwner,
  'getBinding' | 'listAccounts' | 'listConfiguredAccounts' | 'materialize' | 'materializeScmHostingAccount' | 'resolveCurrentSessionPurposeBindingSnapshot'>;
export type ScmRequesterOperationSelection = import('@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner')
  .ConnectedAccountPurposeBindingOwner['prepareOperationSelection'];
/** The existing finite requester material (`prepareRequesterOperationMaterial`), as the daemon wires it. */
export type ScmRequesterCredentialMaterial = Readonly<{
  connectedAccounts: ScmRequesterConnectedAccounts;
  prepareConnectedAccountOperationSelection?: ScmRequesterOperationSelection;
  dispose(): Promise<void>;
}>;
export type ScmRequesterCredentials = Readonly<{
  /** Admitted requester custody; a member child prepares its own material from it. */
  account: ScmRequesterAccountContext | null;
  /** Null: this request has no candidate at all, so every credential use settles as authentication required. */
  connectedAccounts: ScmRequesterConnectedAccounts | null;
  prepareOperationSelection?: ScmRequesterOperationSelection;
  publicRepositoryRead?: true;
  repositoryRelay?: true;
}>;

/**
 * The one SCM custody decision for a Machine RPC, read by Git identity and credential selection alike.
 * Custody arrives on either verified carrier: the raw Machine admission receipt, or an Action's
 * retained root (`callerInputAuthorization`, or the local Action context, e.g. an approval replay).
 * Either carrier naming another Account makes the request that Account's; `unattributed` is an
 * ingress with neither carrier, which keeps this Machine's credentials but never its native identity.
 */
export type ScmRequesterCustody = Readonly<{
  kind: 'custodian' | 'another_account' | 'unattributed';
  authorization?: ExternalActionExecutionAuthorizationV1;
}>;
type ScmCustodyIngress = Pick<import('@/api/rpc/types').RpcHandlerContext, 'callerInputAuthorization' | 'localActionContext'> & Readonly<{
  machineAdmission?: Pick<NonNullable<import('@/api/rpc/types').RpcHandlerContext['machineAdmission']>, 'actorAccountId' | 'custodianAccountId'>;
}>;
export function selectScmRequesterCustody(context: ScmCustodyIngress | undefined, closedHostCall: boolean): ScmRequesterCustody {
  if (!context) return { kind: closedHostCall ? 'custodian' : 'unattributed' };
  const admission = context.machineAdmission;
  const authorization = context.callerInputAuthorization ?? context.localActionContext?.externalActionExecutionAuthorization;
  const binding = authorization?.binding;
  const kind = admission && admission.actorAccountId !== admission.custodianAccountId
    || binding && binding.accountId !== binding.custodianAccountId ? 'another_account'
    : admission || binding ? 'custodian' : 'unattributed';
  return { kind, ...(authorization ? { authorization } : {}) };
}

/** The same decision for an Action this Machine runs (a Deploy's source read and its build): the Machine admission,
 * or the Action's own authorization, where a reviewed child carries its parent's original one. */
export function selectActionRequesterCustody(context: ActionExecutorContext): ScmRequesterCustody {
  return selectScmRequesterCustody({ machineAdmission: context.machineAdmission,
    callerInputAuthorization: readHostReviewedChildOriginalAuthorizationV1(context) ?? context.externalActionExecutionAuthorization }, true);
}

const requesterCredentials = new AsyncLocalStorage<ScmRequesterCredentials>();

/** Another person's Machine receives an encrypted requester's sign-in, never their Account key. */
export function isScmRequesterAccountWithheld(account = requesterCredentials.getStore()?.account): boolean {
  return account?.savedSecretOperationContext?.accountMaterialWithheld === true;
}

/**
 * Binds another person's own credential candidates for one SCM request (owner ruling 2026-11-26: a guest
 * uses their own hosting account, never this Machine's logins or connected accounts). The SCM ingress
 * decides once whether the request is another person's; every credential consumer reads this binding.
 * The material opens on first use only and is disposed with the request.
 */
export async function runWithScmRequesterCredentials<T>(input: Readonly<{
  account: ScmRequesterAccountContext | null;
  prepare?: (account: ScmRequesterAccountContext, signal: AbortSignal) => Promise<ScmRequesterCredentialMaterial>;
  signal: AbortSignal;
}>, effect: () => Promise<T>): Promise<T> {
  const { account, prepare } = input;
  let opened: Promise<ScmRequesterCredentialMaterial> | undefined;
  const open = account && prepare ? () => opened ??= prepare(account, input.signal) : undefined;
  const connectedAccounts: ScmRequesterConnectedAccounts | null = open ? {
    // An encrypted Account's choice of hosting account can't be read here. Its owner uses this Machine
    // without one: a public repository opens, a private one asks for a sign-in.
    getBinding: async request => isScmRequesterAccountWithheld(account) ? null
      : await (await open()).connectedAccounts.getBinding(request),
    listAccounts: async request => await (await open()).connectedAccounts.listAccounts(request),
    listConfiguredAccounts: async request => {
      const owner = (await open()).connectedAccounts;
      return await owner.listConfiguredAccounts?.(request) ?? { bases: [], status: 'complete' };
    },
    materialize: async request => await (await open()).connectedAccounts.materialize(request),
    materializeScmHostingAccount: async request => isScmRequesterAccountWithheld(account) ? { kind: 'unbound' }
      : await (await open()).connectedAccounts.materializeScmHostingAccount?.(request) ?? { kind: 'unavailable' },
    resolveCurrentSessionPurposeBindingSnapshot: async request => {
      const readSnapshot = (await open()).connectedAccounts.resolveCurrentSessionPurposeBindingSnapshot;
      if (!readSnapshot) throw Object.assign(new Error('Requester Account selection is unavailable'), { code: 'credential_unavailable' });
      return readSnapshot(request);
    },
  } : null;
  const prepareOperationSelection: ScmRequesterOperationSelection | undefined = open ? async request => {
    const select = (await open()).prepareConnectedAccountOperationSelection;
    if (!select) throw Object.assign(new Error('Requester Account selection is unavailable'), { code: 'credential_unavailable' });
    return await select(request);
  } : undefined;
  try {
    return await requesterCredentials.run({ account, connectedAccounts,
      ...(prepareOperationSelection ? { prepareOperationSelection } : {}) }, effect);
  } finally {
    // Cleanup is reported beside the result by the material owner; it never replaces it.
    if (opened) await opened.then(material => material.dispose(), () => undefined).catch(() => undefined);
  }
}

/** Member child side: the parent already selected this requester; the child binds the same candidates. */
export function runWithAdmittedScmRequesterCredentials<T>(connectedAccounts: ScmRequesterConnectedAccounts | null, effect: () => T,
  prepareOperationSelection?: ScmRequesterOperationSelection): T {
  return requesterCredentials.run({ account: null, connectedAccounts,
    ...(prepareOperationSelection ? { prepareOperationSelection } : {}) }, effect);
}

/** An explicit public read has no connected or ambient credential candidates. */
export function runWithPublicScmRepositoryRead<T>(effect: () => T): T {
  return requesterCredentials.run({ account: null, connectedAccounts: null, publicRepositoryRead: true }, effect);
}

/** Only the host-owned repository relay may enable Git HTTP for a requester command. */
export function runWithScmRequesterRepositoryRelay<T>(effect: () => T): T {
  const credentials = requesterCredentials.getStore();
  return credentials ? requesterCredentials.run({ ...credentials, repositoryRelay: true }, effect) : effect();
}

export function readScmRequesterCredentials(): ScmRequesterCredentials | undefined {
  return requesterCredentials.getStore();
}
