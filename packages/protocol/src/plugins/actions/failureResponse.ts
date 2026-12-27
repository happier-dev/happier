import { ActionExecuteFailureSchema } from '../../actions/actionExecutionResult.js';
import { StrictJsonValueSchema } from '../../json/strictJsonValue.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { PluginDiagnosticRemediationV1Schema } from '../../daemon/pluginContributionIntrospection.js';

/** The dispatch owner refused the Action before handler entry. */
export const PluginActionHandlerInvocationV1Schema = z.optional(z.literal('notStarted'));

/** The existing public contributed Action refusal, shared by RPCs and finite receipts. */
export const PluginActionFailureResponseV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(false),
  code: z.string().check(z.trim(), z.minLength(1)),
  retryable: z.optional(z.boolean()),
  details: z.optional(StrictJsonValueSchema),
  failureCause: ActionExecuteFailureSchema.shape.failureCause,
  requestId: ActionExecuteFailureSchema.shape.requestId,
  effectAttempted: ActionExecuteFailureSchema.shape.effectAttempted,
  actionHandlerInvocation: PluginActionHandlerInvocationV1Schema,
  message: z.optional(z.string().check(z.trim(), z.minLength(1))),
  remediation: z.optional(PluginDiagnosticRemediationV1Schema),
}));
