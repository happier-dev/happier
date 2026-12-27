import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { PluginContributionIdentityV1Schema } from '../contributionIdentity.js';
import { PluginUiRuntimeOccurrenceIdV1Schema } from '../ui/targetedContributions.js';
import { ApprovalExecutionOriginV1Schema } from '../../approvals/approvalRequestV1.js';
import { ActionAutomationNoticesV1Schema } from '../../actions/actionExecutionResult.js';
import { AgentStartSessionCallerV1Schema } from '../../account/settings/admitAgentStartV1.js';
import { AgentRuntimeJsonValueV1Schema } from '../../runtime/agentSessionV1.js';
import { asProtocolZod } from './internalProtocolZodAdapter.js';
import { PluginActionHandlerInvocationV1Schema } from './failureResponse.js';
import { MessageActionReferenceV1Schema } from '../../sessions/messages/messageActionReferenceV1.js';

/** Host-origin reverse RPC; the answering UI retains Action admission and execution. */
export const UiContributedActionExecuteRequestV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  action: asProtocolZod(PluginContributionIdentityV1Schema),
  input: AgentRuntimeJsonValueV1Schema,
  /** Existing invoking host identity; never an admission or authority token. */
  actionRequestId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  messageActionReference: z.optional(MessageActionReferenceV1Schema),
  surface: z.enum(['agent', 'mcp', 'cli']),
  expectedContributorOccurrenceId: asProtocolZod(PluginUiRuntimeOccurrenceIdV1Schema),
  defaultSessionId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  requiredDangerLevel: z.optional(z.literal('safe')),
  /** Authenticated daemon's original Session caller for Account UI authoring. */
  invokingAccountAction: z.optional(z.strictObject({
    accountId: z.string().check(z.minLength(1)),
    caller: AgentStartSessionCallerV1Schema,
    callerPermissionMode: ApprovalExecutionOriginV1Schema.shape.callerPermissionMode,
    causalPermissionAuthority: ApprovalExecutionOriginV1Schema.shape.causalPermissionAuthority,
  })),
}));
export type UiContributedActionExecuteRequestV1 = z.infer<
  typeof UiContributedActionExecuteRequestV1Schema
>;

export const UiContributedActionExecuteResponseV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ok: z.literal(true), result: AgentRuntimeJsonValueV1Schema,
    /** Automations that did not follow this Action; they never change its result. */
    automationNotices: z.optional(ActionAutomationNoticesV1Schema) }),
  z.strictObject({
    ok: z.literal(false), errorCode: z.string().check(z.trim(), z.minLength(1)), error: z.string(),
    retryable: z.optional(z.boolean()), data: z.optional(AgentRuntimeJsonValueV1Schema),
    actionHandlerInvocation: PluginActionHandlerInvocationV1Schema,
    automationNotices: z.optional(ActionAutomationNoticesV1Schema),
  }),
]));
export type UiContributedActionExecuteResponseV1 = z.infer<
  typeof UiContributedActionExecuteResponseV1Schema
>;
