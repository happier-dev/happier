import { PluginContributionLocalIdSchema } from '@happier-dev/protocol/plugins/contribution-identity';
import { PluginIdSchema } from '@happier-dev/protocol/plugins/plugin-id';
import { PluginSessionInputRequestV1Schema, SessionInputAdmissionResultV1Schema, derivePluginSessionInputLocalIdV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { ActionCaller, ActionExecuteResult, ActionExecutorContext, PluginMachineMaterializationRefV1, PluginSourceCustodyV1, SessionInputAdmissionResultV1 } from '@happier-dev/protocol';
import { sessionInputEnqueue } from '@happier-dev/protocol/actions/executor/session/inputHandoff';
import type { ActionPluginCaller } from '@happier-dev/protocol/actions';

import { resolvePluginActionCaller } from '@/plugins/runtime/invocation/services/actionCaller';
import { isPluginError, PluginError } from '@happier-dev/cli-common/plugins/errors';
import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

type SessionMessageActionExecutor = (
  actionId: 'session.message.send',
  input: unknown,
  context: ActionExecutorContext & Readonly<{ actionCaller: ActionPluginCaller; signal: AbortSignal }>,
) => Promise<ActionExecuteResult>;

/** Canonical SessionHandle.send -> Action adapter. It owns no writer or identity. */
export async function executePluginSessionMessageAction(params: Readonly<{
  execute: SessionMessageActionExecutor;
  pluginId: string;
  contributionLocalId: string;
  /** Exact host-stamped process-local occurrence; never accepted from plugin input. */
  occurrenceId: string;
  /** Exact durable source custody; never accepted from plugin input. */
  sourceCustody: PluginSourceCustodyV1;
  /** Existing immediate invocation provenance from the host service seed, never SDK input. */
  initiatingActionCaller?: ActionCaller;
  /**
   * The runtime-owned registry callback is read at dispatch time. A plugin
   * session handle must never recreate this authority from its plugin id.
   */
  resolveCallerMaterialization?(): PluginMachineMaterializationRefV1 | null;
  /**
   * The invocation's admitted requester authority (signed root, Machine
   * admission) from the host service seed, never SDK input. The Session writer
   * signs as that requester; without it the write is this runtime's own work.
   */
  admittedAuthority?: Omit<ActionExecutorContext, 'surface' | 'authority' | 'actionCaller' | 'signal'>;
  deliverToolAnswer?: (input: Readonly<{
    requestId: string;
    localId: string;
    text: string;
    signal: AbortSignal;
  }>) => Promise<SessionInputAdmissionResultV1>;
  sessionId: string;
  /** Public SDK input is validated and narrowed at this host boundary. */
  request: unknown;
  signal: AbortSignal;
}>): Promise<SessionInputAdmissionResultV1> {
  const request = PluginSessionInputRequestV1Schema.safeParse(params.request);
  // A call outside the published contract is the plugin's mistake, not the Session's answer: fail the call,
  // so the plugin's own Action and an approval of it cannot end as if the message had been sent.
  if (!request.success) throw new PluginError({
    code: 'session_input_invalid',
    message: 'The message does not match the SessionHandle.send contract: it needs its kind, its content and an idempotencyKey.',
    effectAttempted: false,
  });
  const pluginId = PluginIdSchema.safeParse(params.pluginId);
  const contributionLocalId = PluginContributionLocalIdSchema.safeParse(params.contributionLocalId);
  if (!pluginId.success || !contributionLocalId.success) {
    return { status: 'rejected', code: 'session_input_untrusted_assertion' };
  }
  const actionCaller = resolvePluginActionCaller({
    plugin: { id: pluginId.data },
    contribution: { id: contributionLocalId.data },
    occurrenceId: params.occurrenceId,
    sourceCustody: params.sourceCustody,
    ...(params.initiatingActionCaller ? { initiatingActionCaller: params.initiatingActionCaller } : {}),
    ...(params.resolveCallerMaterialization
      ? { resolveCurrentPluginMaterializationRef: params.resolveCallerMaterialization }
      : {}),
  });
  if (!actionCaller) {
    return { status: 'rejected', code: 'session_input_untrusted_assertion' };
  }
  const localId = derivePluginSessionInputLocalIdV1({
    caller: actionCaller,
    sessionId: params.sessionId,
    idempotencyKey: request.data.idempotencyKey,
  });
  if (params.deliverToolAnswer && request.data.kind === 'userText' && request.data.toolAnswerDelivery) {
    const { requestId } = request.data.toolAnswerDelivery;
    if (!requestId) return { status: 'rejected', code: 'session_input_invalid' };
    return params.deliverToolAnswer({ requestId, localId, text: request.data.text, signal: params.signal });
  }
  let result: ActionExecuteResult;
  try {
    result = await params.execute(
      'session.message.send',
      request.data.kind === 'sessionSubagentLaunch'
        ? {
            sessionId: params.sessionId,
            kind: request.data.kind,
            launch: request.data.launch,
            idempotencyKey: request.data.idempotencyKey,
          }
        : request.data.kind === 'sessionSubagentCommand'
          ? {
              sessionId: params.sessionId,
              kind: request.data.kind,
              command: request.data.command,
              idempotencyKey: request.data.idempotencyKey,
            }
          : {
              sessionId: params.sessionId,
              message: request.data.text,
              idempotencyKey: request.data.idempotencyKey,
              ...(request.data.recipient ? { recipient: request.data.recipient } : {}),
              ...(request.data.source ? { source: request.data.source } : {}),
              ...(request.data.attachments ? { attachments: request.data.attachments } : {}),
              ...(request.data.forgeEvidence ? { forgeEvidence: request.data.forgeEvidence } : {}),
              ...(request.data.toolAnswerDelivery
                ? { toolAnswerDelivery: { toolCallId: request.data.toolAnswerDelivery.toolCallId } }
                : {}),
            },
      {
        ...params.admittedAuthority,
        ...(request.data.kind === 'userText' && request.data.needsOwnTurn ? { [sessionInputEnqueue]: true } : {}),
        surface: 'plugin',
        authority: 'account_automation',
        actionCaller,
        signal: params.signal,
      },
    );
  } catch (error) {
    if (isPluginError(error) && !isActionOutcomeUnknownErrorCodeV1(error.code)) throw error;
    const rawCode = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && error.code.trim()
      ? error.code.trim()
      : null;
    if (rawCode && !isActionOutcomeUnknownErrorCodeV1(rawCode)) {
      throw new PluginError({
        code: rawCode,
        message: error instanceof Error ? error.message : rawCode,
      });
    }
    return {
      status: 'outcomeUnknown',
      localId,
      code: 'session_input_action_execution_failed',
    };
  }
  if (!result.ok) {
    if (!isActionOutcomeUnknownErrorCodeV1(result.errorCode)) {
      throw new PluginError({
        code: result.errorCode,
        message: result.error,
        ...(result.errorCode === 'machine_admission_transport_unavailable' ? { retryable: true } : {}),
        ...(result.requestId === undefined ? {} : { details: { requestId: result.requestId } }),
        ...(result.failureCause === undefined ? {} : { failureCause: result.failureCause }),
        ...(result.effectAttempted === undefined ? {} : { effectAttempted: result.effectAttempted }),
      });
    }
    return {
      status: 'outcomeUnknown',
      localId,
      code: 'session_input_action_execution_failed',
    };
  }
  const parsed = SessionInputAdmissionResultV1Schema.safeParse(result.result);
  return parsed.success
    ? parsed.data
    : {
        status: 'outcomeUnknown',
        localId,
        code: 'session_input_admission_result_malformed',
      };
}
