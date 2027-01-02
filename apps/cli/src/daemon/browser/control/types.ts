import type {
  BrowserCommandDispatchResultV1,
  BrowserCommandErrorCodeV1,
  BrowserCommandV1,
  BrowserDaemonViewV1,
  BrowserSemanticAdapterKindV1,
} from '@happier-dev/protocol';
import { BrowserDaemonViewV1Schema, type BrowserNavigationFailureV1 } from '@happier-dev/protocol/browser/control/v1';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readRetainedVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { readCliActionBoundSessionId } from '@/session/actions/cliActionBoundSession';
import type { SocketRpcSessionBrowserAuthorizationContext } from '@happier-dev/protocol/socketRpc';
import type { AdmittedSessionBrowserPolicyV1 } from '@happier-dev/protocol/sessions/access/sessionBrowserAccessV1';

export type BrowserCommandScope = Readonly<{
  signal?: AbortSignal;
  /** Containing operation's absolute deadline, in Date.now() milliseconds. */
  deadlineMs?: number;
  sessionBrowserAccess?: SocketRpcSessionBrowserAuthorizationContext;
  sessionBrowserPolicy?: AdmittedSessionBrowserPolicyV1;
  /** The Session that asked. An Agent on its own computer has no policy signed by the Home. */
  callerSessionId?: string;
  /** Stamped only for direct Browser Actions of an admitted Workflow Run. */
  workflowAction?: true;
  observeOutsideServiceOrigin?: (origin: string) => void;
  sessionHome?: Readonly<{ sessionId: string; serverId: string }>;
  requester?: Readonly<{
    actorAccountId?: string;
    custodianAccountId?: string;
    role?: NonNullable<RpcActionExecutorContext['machineAdmission']>['role'];
  }>;
}>;

/** Carry admitted custody to profile selection without forwarding credentials to CDP. */
export function browserCommandScope(context?: Pick<RpcActionExecutorContext,
  'signal' | 'authorization' | 'externalActionExecutionAuthorization' | 'machineAdmission' | 'requesterSessionBootstrap'
    | 'authenticatedLocalRootCustody' | 'defaultSessionId' | 'serverIdentityId' | 'browserRequestRulesRun'>): BrowserCommandScope {
  const requester = readRequesterAccountActionContext(context?.externalActionExecutionAuthorization);
  const signedRoot = readRetainedVerifiedExternalActionRequester(context?.externalActionExecutionAuthorization)?.authorization.binding;
  const localRoot = context?.externalActionExecutionAuthorization === undefined ? context?.authenticatedLocalRootCustody : undefined;
  const admission = context?.machineAdmission
    ?? context?.requesterSessionBootstrap?.savedSecretOperationContext.machineAdmission
    ?? requester?.savedSecretOperationContext.machineAdmission;
  const sessionBrowserAccess = context?.authorization?.kind === 'session.browser' ? context.authorization : undefined;
  const sessionBrowserPolicy = sessionBrowserAccess?.sessionId ? sessionBrowserAccess : signedRoot?.browserSessionPolicy;
  const callerSessionId = context?.defaultSessionId ? readCliActionBoundSessionId(context.defaultSessionId) : null;
  const homeSessionId = signedRoot?.browserSessionPolicy?.sessionId ?? callerSessionId;
  const homeId = signedRoot?.serverIdentityId ?? context?.requesterSessionBootstrap?.homeServerIdentityId
    ?? context?.serverIdentityId ?? localRoot?.serverIdentityId;
  const observeOutsideServiceOrigin = context?.browserRequestRulesRun?.observeOutsideServiceOrigin;
  return { signal: context?.signal,
    ...(observeOutsideServiceOrigin ? { observeOutsideServiceOrigin } : {}),
    ...(sessionBrowserAccess ? { sessionBrowserAccess } : {}),
    ...(sessionBrowserPolicy ? { sessionBrowserPolicy } : {}),
    ...(callerSessionId ? { callerSessionId } : {}),
    ...(homeSessionId && homeId ? { sessionHome: { sessionId: homeSessionId, serverId: homeId } } : {}),
    ...(sessionBrowserAccess || admission || context?.requesterSessionBootstrap || requester || signedRoot || localRoot ? { requester: {
      actorAccountId: sessionBrowserAccess?.actorAccountId ?? admission?.actorAccountId
        ?? signedRoot?.accountId ?? context?.requesterSessionBootstrap?.attribution.accountId ?? localRoot?.accountId,
      custodianAccountId: sessionBrowserAccess?.custodianAccountId ?? admission?.custodianAccountId
        ?? signedRoot?.custodianAccountId ?? localRoot?.accountId,
      role: admission?.role,
    } } : {}) };
}

/** The Machine's owner, or a person the Home admitted with Manage. */
export function managesBrowserMachine(requester: NonNullable<BrowserCommandScope['requester']>): boolean {
  return requester.role === 'manage'
    || Boolean(requester.actorAccountId) && requester.actorAccountId === requester.custodianAccountId;
}

export type BrowserDaemonControlAdapterKind = BrowserDaemonViewV1['adapterKind'];

export function isBrowserDaemonControlAdapterKind(input: unknown): input is BrowserDaemonControlAdapterKind {
  return BrowserDaemonViewV1Schema.shape.adapterKind.safeParse(input).success;
}

export type BrowserDaemonControlViewIdentity = Readonly<{
  browserSessionId: string;
  viewId: string;
}>;

/** A control adapter owns the complete lifecycle fact for one logical Browser view. */
export type BrowserDaemonViewLifecycleEvent = BrowserDaemonControlViewIdentity & Readonly<{
  type: 'bound' | 'unbound';
  /** Present only after the producer acknowledged destruction of this exact bound target. */
  sourceDestroyed?: boolean;
  /** The old binding retired after a different adapter accepted this view. */
  transferred?: true;
  captureScoped?: true;
}>;

/** Session-owned Actions need profile custody without manufacturing a control command. */
export type BrowserExistingProfile = Readonly<{
  profileId?: string;
  adapterKind: BrowserSemanticAdapterKindV1;
}>;

export type BrowserCommandAccessTarget = BrowserCommandV1 | Readonly<{
  commandId: string;
  browserSessionId: string;
  /** Captured provenance, distinct from selecting a profile for a new view. */
  existingProfile?: BrowserExistingProfile;
}>;

export type BrowserDaemonViewWatch = Readonly<{
  browserSessionId: string;
  knownViewIds: readonly string[];
  signal?: AbortSignal;
  scope?: BrowserCommandScope;
}>;

export type BrowserDaemonControlAdapter = Readonly<{
  adapterKind: BrowserDaemonControlAdapterKind;
  ownsView(input: BrowserDaemonControlViewIdentity): boolean;
  listViews?(browserSessionId: string, scope?: BrowserCommandScope): readonly BrowserDaemonViewV1[];
  /** Capture-only views are excluded from restart recovery. */
  isCaptureView?(view: BrowserDaemonControlViewIdentity): boolean;
  /** Terminal discovery facts, separate from executable/capturable view inventory. */
  listTerminalViews?(browserSessionId: string, scope?: BrowserCommandScope): readonly BrowserDaemonViewV1[];
  /** Release the previous binding after another adapter has opened the view. */
  releaseView?(view: BrowserDaemonControlViewIdentity): void | Promise<void>;
  /** Profile custody also governs controller effects executed outside native dispatch. */
  getCommandAccessFailure?(command: BrowserCommandAccessTarget, scope?: BrowserCommandScope): Extract<BrowserCommandDispatchResultV1, { status: 'failed' }> | undefined;
  subscribeViewLifecycle?(listener: (event: BrowserDaemonViewLifecycleEvent) => void): () => void;
  supportsOpenView(command: Extract<BrowserCommandV1, { kind: 'openView' }>): boolean;
  /** Replace the physical profile while retaining the selected logical view. */
  replaceProfile?(command: Extract<BrowserCommandV1, { kind: 'openView' }>, scope?: BrowserCommandScope): Promise<BrowserCommandDispatchResultV1>;
  dispatchCommand(command: BrowserCommandV1, scope?: BrowserCommandScope): Promise<BrowserCommandDispatchResultV1> | BrowserCommandDispatchResultV1;
}>;

export type BrowserDaemonControlBroker = Readonly<{
  registerAdapter(adapter: BrowserDaemonControlAdapter): () => void;
  ownsView(input: BrowserDaemonControlViewIdentity): boolean;
  dispatchCommand(command: BrowserCommandV1, scope?: BrowserCommandScope): Promise<BrowserCommandDispatchResultV1>;
  replaceProfile(command: Extract<BrowserCommandV1, { kind: 'openView' }>, scope?: BrowserCommandScope): Promise<BrowserCommandDispatchResultV1>;
  hasExecutableAdapters(): boolean;
  listViews(browserSessionId: string, scope?: BrowserCommandScope): readonly BrowserDaemonViewV1[];
  getCommandAccessFailure(command: BrowserCommandAccessTarget, scope?: BrowserCommandScope): Extract<BrowserCommandDispatchResultV1, { status: 'failed' }> | undefined;
  watchViews(input: BrowserDaemonViewWatch): Promise<void>;
}>;

export const BROWSER_ADAPTER_UNAVAILABLE_MESSAGE = 'The browser wasn’t available for this step.';

export function browserCommandDispatchFailure(
  input: Readonly<{
    commandId: string;
    code: BrowserCommandErrorCodeV1;
    message: string;
    adapterKind?: BrowserDaemonControlAdapterKind;
    retryable?: boolean;
    completion?: 'known' | 'unknown';
    navigationFailure?: BrowserNavigationFailureV1;
  }>,
): Extract<BrowserCommandDispatchResultV1, { status: 'failed' }> {
  return {
    v: 1,
    commandId: input.commandId,
    status: 'failed',
    ...(input.adapterKind ? { adapterKind: input.adapterKind } : {}),
    ...(input.completion ? { completion: input.completion } : {}),
    error: {
      code: input.code,
      message: input.message,
      ...(typeof input.retryable === 'boolean' ? { retryable: input.retryable } : {}),
      ...(input.navigationFailure ? { navigationFailure: input.navigationFailure } : {}),
    },
  };
}

/** Missing transport provenance cannot establish that Chromium did not apply an effect. */
export function classifyBrowserCommandCompletion(result: BrowserCommandDispatchResultV1): 'known' | 'unknown' {
  if (result.status === 'dispatched') return 'known';
  if (result.completion) return result.completion;
  return result.error.code === 'view_not_found' || result.error.code === 'unsupported_command' ? 'known' : 'unknown';
}
