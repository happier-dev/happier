import type { z } from '../../zodRuntimePolicy.js';
import type { ActionExecuteFailure } from '../../actions/actionExecutionResult.js';
import { isPrivateSessionSpawnRpcMethodV1 } from '../../machines/peer/mediation/rpc/governanceV1.js';
import { RPC_METHODS } from '../../rpc/methods.js';
import type {
  SessionRequesterBootstrapRpcRequestV1,
  SessionRequesterHandoffBootstrapRpcRequestV1,
  SessionRequesterHandoffPreflightBootstrapRpcRequestV1Schema,
  SessionRequesterHandoffWorkspaceCaptureRpcRequestV1Schema,
} from './sessionRequesterBootstrapV1.js';

export const PQ_ACCOUNT_FOREIGN_MACHINE = 'pq_account_foreign_machine' as const;
export const PQ_ACCOUNT_FOREIGN_MACHINE_MESSAGE = "This Machine belongs to another person and can't open this Account's post-quantum encrypted data. Start on one of your own Machines.";
/** The App says the same through errors.machineKeyPending; CLI and agents read this text with the typed recipient_key_pending code. */
export const RECIPIENT_KEY_PENDING_MESSAGE = "This Machine doesn't have your Account's key yet. If your Account still uses its original encryption key, open Happier where you signed in with your recovery key, or sign in with it again, so it upgrades. The Machine owner's Happier then delivers your key the next time it's online. Start again after that.";
const PAIRED_TERMINAL_SESSION_START_MESSAGE = "A CLI sign-in made by pairing can't start an encrypted Session on another person's Machine. Sign this CLI in with your recovery key (happier auth recovery-key login) or your email and password (happier auth email login), or start it from the Happier app.";

type RequesterCustodyRpcRequestUnionV1 =
  | SessionRequesterBootstrapRpcRequestV1
  | SessionRequesterHandoffBootstrapRpcRequestV1
  | z.infer<typeof SessionRequesterHandoffPreflightBootstrapRpcRequestV1Schema>
  | z.infer<typeof SessionRequesterHandoffWorkspaceCaptureRpcRequestV1Schema>;

export type RequesterCustodyMachineRpcRequestDescriptorV1 =
  | Pick<SessionRequesterBootstrapRpcRequestV1, 'kind' | 'scope'>
  | Pick<Exclude<RequesterCustodyRpcRequestUnionV1, SessionRequesterBootstrapRpcRequestV1>, 'kind'>;

const REQUESTER_CUSTODY_BOOTSTRAP_SCOPE_RPC_METHOD_V1 = {
  session: RPC_METHODS.SESSION_SPAWN_NEW,
  workflow_trigger: RPC_METHODS.DAEMON_WORKFLOW_REQUESTER_CUSTODY,
} as const satisfies Record<NonNullable<SessionRequesterBootstrapRpcRequestV1['scope']>, string>;

const REQUESTER_CUSTODY_NON_BOOTSTRAP_KIND_RPC_METHOD_V1 = {
  requester_session_handoff_bootstrap_v1: RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_V3,
  requester_session_handoff_preflight_bootstrap_v1: RPC_METHODS.DAEMON_SESSION_HANDOFF_EXISTING_STATE_CHECK_V3,
  requester_session_handoff_workspace_capture_v1: RPC_METHODS.DAEMON_SESSION_HANDOFF_WORKSPACE_CAPTURE_V3,
} as const satisfies Record<
  Exclude<RequesterCustodyRpcRequestUnionV1['kind'], 'requester_session_bootstrap_v1'>,
  string
>;

export function resolveRequesterCustodyMachineRpcMethodV1(
  request: RequesterCustodyMachineRpcRequestDescriptorV1,
): string {
  if (request.kind === 'requester_session_bootstrap_v1') {
    return REQUESTER_CUSTODY_BOOTSTRAP_SCOPE_RPC_METHOD_V1[request.scope ?? 'session'];
  }
  return REQUESTER_CUSTODY_NON_BOOTSTRAP_KIND_RPC_METHOD_V1[request.kind];
}

export const REQUESTER_CUSTODY_MACHINE_RPC_METHODS_V1: ReadonlySet<string> = new Set([
  ...Object.values(REQUESTER_CUSTODY_BOOTSTRAP_SCOPE_RPC_METHOD_V1),
  ...Object.values(REQUESTER_CUSTODY_NON_BOOTSTRAP_KIND_RPC_METHOD_V1),
]);

export function isRequesterCustodyMachineRpcMethodV1(method: string): boolean {
  return REQUESTER_CUSTODY_MACHINE_RPC_METHODS_V1.has(method) || isPrivateSessionSpawnRpcMethodV1(method);
}

export function createPqAccountForeignMachineFailure(): ActionExecuteFailure & Readonly<{ errorCode: typeof PQ_ACCOUNT_FOREIGN_MACHINE }> {
  return {
    ok: false,
    errorCode: PQ_ACCOUNT_FOREIGN_MACHINE,
    error: PQ_ACCOUNT_FOREIGN_MACHINE_MESSAGE,
    effectAttempted: false,
    failureCause: {
      phase: 'execution_authorization',
      errorClass: 'Error',
      httpStatus: null,
      errorCode: PQ_ACCOUNT_FOREIGN_MACHINE,
    },
  };
}

/** A paired terminal signs in below the person's own Account sign-in, so it can't publish a scoped start's key and grants. */
export function createPairedTerminalSessionStartFailure(): ActionExecuteFailure & Readonly<{ errorCode: typeof PQ_ACCOUNT_FOREIGN_MACHINE }> {
  return {
    ...createPqAccountForeignMachineFailure(),
    error: PAIRED_TERMINAL_SESSION_START_MESSAGE,
    failureCause: {
      phase: 'execution_authorization',
      errorClass: 'Error',
      httpStatus: null,
      errorCode: PQ_ACCOUNT_FOREIGN_MACHINE,
      nativeErrorReason: 'paired_terminal_session_start',
    },
  };
}

/** Session custody cannot lend a PQ Account root to another person's installation. */
export function readSessionMachineEncryptionRefusal(input: Readonly<{
  actorAccountId: string;
  custodianAccountId: string | undefined;
  postQuantum: boolean;
}>): (ActionExecuteFailure & Readonly<{ errorCode: typeof PQ_ACCOUNT_FOREIGN_MACHINE }>) | null {
  if (!input.postQuantum || !input.custodianAccountId || input.actorAccountId === input.custodianAccountId) return null;
  return createPqAccountForeignMachineFailure();
}
