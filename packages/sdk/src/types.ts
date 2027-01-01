import type { ActionApprovalRequestCreatedResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ExternalActionRequestEnvelope } from '@happier-dev/protocol/actions/externalActionApi';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type {
  PublicActionId,
  PublicActionInputById,
  PublicActionResultById,
} from './actions/generated.js';

export type ActionTarget =
  | Readonly<{ kind: 'machine'; machineId: string; project?: WorkflowProjectTargetV1 }>
  | Readonly<{ kind: 'session'; sessionId: string }>;

export type ActionExecutionOptions = Readonly<{
  target?: ActionTarget;
  signal?: AbortSignal;
  requestId?: string;
  /** Send a contributed Action and its input to the Home for hosted execution. */
  hosted?: true;
  /** The calling surface for this PAT Action. Omit for ordinary API calls. */
  surface?: ExternalActionRequestEnvelope['surface'];
}>;

export type ActionExecute = <K extends PublicActionId>(
  actionId: K,
  input: PublicActionInputById[K],
  options?: ActionExecutionOptions,
) => Promise<PublicActionResultById[K]>;

/** Raw public execution truthfully includes policy deferral as admitted domain data. */
export type PublicActionExecutionResult<K extends PublicActionId> =
  | PublicActionResultById[K]
  | ActionApprovalRequestCreatedResult;

export type RawActionExecute = <K extends PublicActionId>(
  actionId: K,
  input: PublicActionInputById[K],
  options?: ActionExecutionOptions,
) => Promise<PublicActionExecutionResult<K>>;

export type HappierConnectOptions = Readonly<{
  endpoint: string | URL;
  token: string;
  transport?: Readonly<{
    /** Issues a request for this client. Honor the supplied signal and redirect policy. */
    fetch?: (url: URL, init: RequestInit) => Promise<Response>;
    /** Supplies the runtime transports scoped to the given endpoint. */
    socketOptions?: (endpoint: URL) => Readonly<{
      /** Runtime agent used for WebSocket and default Node polling. */
      agent?: unknown;
      /** Explicit Engine.IO polling transport. Honor its abort signal and reject redirects. */
      pollingFetch?: (url: string, init: RequestInit) => Promise<Response>;
    }>;
    /** Releases caller-supplied transport resources when this client closes. */
    dispose?: () => void | Promise<void>;
  }>;
}>;

/** A structured contributed-Action identity or its canonical qualified discovery id. */
export type ContributedActionId =
  | PublicActionInputById['action.invoke']['action']
  | string;
