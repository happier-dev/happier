import {
  isSignedWorkspaceSyncRequesterPhaseV1,
  WorkspaceSyncSourceRoutingV1Schema,
  type WorkspaceSyncSourceRoutingV1,
  type WorkspaceSyncTargetRoutingV1,
} from '@happier-dev/protocol/socketRpc';
import { isWorkspaceSyncRelationshipWriteActionId } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import type { RpcHandlerContext } from '@/api/rpc/types';
import {
  buildActionExecutorContextForRpc,
  projectWorkspaceSyncPhysicalContextFromActionContext,
} from '@/rpc/handlers/_actionDispatchAdapter';
import type { WorkspaceSyncSourceStandingAdmission } from '@/daemon/sessionEncryption/requesterSessionCustody';

/**
 * The one builder for the context a requester SOURCE presents to its TARGET.
 * Creation projects it from the live Home-admitted ingress. After a daemon
 * restart, recovery rebuilds it from the standing admission that creation
 * retained, with the existing Home grant check as its currentness at use.
 * The standing form carries only what creation signed: the same request,
 * SOURCE Machine, requester Account and TARGET folder.
 */
export function buildRequesterTargetPhaseContext(
  input:
    | Readonly<{
        kind: 'admitted';
        ingress: RpcHandlerContext;
        routing: WorkspaceSyncSourceRoutingV1;
      }>
    | Readonly<{
        kind: 'standing';
        admission: WorkspaceSyncSourceStandingAdmission;
        verifyMachineAdmissionCurrent: () => Promise<boolean>;
      }>,
): RpcHandlerContext {
  if (input.kind === 'admitted') {
    return {
      ...input.ingress,
      workspaceSyncSourceRouting: WorkspaceSyncSourceRoutingV1Schema.parse(
        input.routing,
      ),
    };
  }
  const { authorization, routing } = input.admission;
  const source = routing.sourceContext;
  if (!source)
    throw Object.assign(
      new Error('The admitted Sync source context is unavailable'),
      { code: 'project_requester_authority_unavailable' },
    );
  return {
    signal: new AbortController().signal,
    machineAdmission: source.machineAdmission,
    verifyMachineAdmissionCurrent: input.verifyMachineAdmissionCurrent,
    callerAuthority: source.callerAuthority,
    ...(source.sessionActionOrigin
      ? { sessionActionOrigin: source.sessionActionOrigin }
      : {}),
    ...(source.callerInputConstraints
      ? { callerInputConstraints: source.callerInputConstraints }
      : {}),
    callerInputAuthorization: authorization,
    ...(routing.originalActionEnvelope
      ? { originalActionEnvelope: routing.originalActionEnvelope }
      : {}),
    workspaceSyncSourceRouting: routing,
  };
}

/** The signed request of the person whose own name this TARGET phase travels in, if it is one. */
export function readSignedCopyRequest(
  context: RpcHandlerContext | undefined,
  target: Pick<WorkspaceSyncTargetRoutingV1, 'phase'>,
) {
  const signed =
    context?.callerInputAuthorization ??
    context?.localActionContext?.externalActionExecutionAuthorization;
  return isSignedWorkspaceSyncRequesterPhaseV1(target, signed) ? signed : undefined;
}

/**
 * A person's own signed review or retirement of their linked copy, as it reaches the TARGET: in their name and for
 * this link only. Undefined for the SOURCE owner's own request, which the installed writer already carries.
 */
export function buildSignedCopyTargetPhaseContext(
  context: RpcHandlerContext | undefined,
  input: Readonly<{
    target: Omit<WorkspaceSyncTargetRoutingV1, 'targetContext'>;
    sourceRootPath: string;
  }>,
): RpcHandlerContext | undefined {
  const signed = readSignedCopyRequest(context, input.target);
  if (!context || !signed) return undefined;
  // The signed request travels, never its in-process Account executor or the sign-in sealed for the SOURCE alone.
  const { requesterAccountContext: _sealedForSource, ...authorization } =
    ExternalActionExecutionAuthorizationV1Schema.parse(signed);
  const originalActionEnvelope =
    context.originalActionEnvelope ?? context.localActionContext?.originalActionEnvelope;
  return buildRequesterTargetPhaseContext({
    kind: 'admitted',
    ingress: { ...context, callerInputAuthorization: authorization },
    routing: {
      v: 1,
      phase: 'prepare',
      operationId: authorization.binding.requestId,
      accountServerId: input.target.accountServerId,
      sourceMachineId: authorization.binding.machineId,
      sourceRootPath: input.sourceRootPath,
      ...(originalActionEnvelope ? { originalActionEnvelope } : {}),
      sourceContext: projectWorkspaceSyncPhysicalContextFromActionContext(
        buildActionExecutorContextForRpc(context),
      ),
    },
  });
}

/** What a link's creation retains for its later TARGET calls: a relationship write, or a handoff that carries its original request. */
export function projectRequesterStandingAdmission(
  context: RpcHandlerContext | undefined,
): WorkspaceSyncSourceStandingAdmission | undefined {
  const authorization = context?.callerInputAuthorization;
  const routing = context?.workspaceSyncSourceRouting;
  if (
    !authorization ||
    !routing?.sourceContext ||
    !(
      isWorkspaceSyncRelationshipWriteActionId(authorization.binding.actionId) ||
      (authorization.binding.actionId === 'session.handoff' &&
        routing.originalActionEnvelope)
    )
  )
    return undefined;
  return {
    authorization: {
      v: 1,
      token: authorization.token,
      binding: authorization.binding,
    },
    routing,
  };
}
