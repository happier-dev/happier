import type { ConversationCommandClassification } from './commands.js';
import {
  CONVERSATION_NON_ADMISSION_REASONS_V1 as CONVERSATION_NON_ADMISSION_REASONS,
  type ConversationEndpointAudienceV1,
} from '@happier-dev/channels-protocol/v1';
export { CONVERSATION_NON_ADMISSION_REASONS };

export type ConversationNonAdmissionReason =
  (typeof CONVERSATION_NON_ADMISSION_REASONS)[number];

const SENDER_VISIBLE_REFUSALS = new Set<ConversationNonAdmissionReason>([
  'messageTooLarge',
  'unsupportedContent',
  'notAddressed',
  'malformedCommand',
]);

export function isConversationSenderFeedbackEligible(input: Readonly<{
  senderFeedback: 'off' | 'eligibleRefusals';
  audience: ConversationEndpointAudienceV1;
  actorPrincipalId: string | null;
  actorAllowed: boolean;
  reason: ConversationNonAdmissionReason;
}>): boolean {
  if (input.senderFeedback !== 'eligibleRefusals' || input.actorPrincipalId === null) return false;
  // Alone with the bot, a person who isn't let in is told so. A shared room never answers strangers.
  if (input.reason === 'actorNotAllowed') return input.audience === 'direct';
  return input.actorAllowed && SENDER_VISIBLE_REFUSALS.has(input.reason);
}

/**
 * The closed privacy-safe presentation vocabulary a terminal refusal projects
 * from its frozen nonAdmission fact. Availability refusals recover when the
 * named environment is reachable again; every other refusal is informational
 * history. `actionable` is not reason-derived: a row earns it only from its
 * own live retry or owner-exit affordance, never from this mapping.
 */
const RECOVERABLE_NON_ADMISSION_REASONS = new Set<ConversationNonAdmissionReason>([
  'targetUnavailable',
]);

export function projectConversationNonAdmissionPresentationCategory(
  reason: ConversationNonAdmissionReason,
): 'informational' | 'recoverable' {
  return RECOVERABLE_NON_ADMISSION_REASONS.has(reason) ? 'recoverable' : 'informational';
}

export type ConversationCommandPolicyInput = Readonly<{
  command: ConversationCommandClassification;
  actor: Readonly<{
    principalId: string | null;
    kind: 'human' | 'integration' | 'bot' | 'unknown';
    isIntegrationSelf: boolean;
  }>;
  contentProvenance: 'original' | 'forwarded' | 'viaBot';
  actorAllowed: boolean;
  allowBotSenders: boolean;
  targetKind: 'session' | 'automation' | 'discussion';
  approvalCommandsEnabled: boolean;
  /** Approvals are on for this conversation, so this sender saw the question even if only others may decide it. */
  approvalsOfferedToOthers?: boolean;
  newSessionEnabled: boolean;
  senderFeedback: 'off' | 'eligibleRefusals';
  audience: ConversationEndpointAudienceV1;
}>;

export type ConversationCommandPolicyResult =
  | Readonly<{ kind: 'ordinaryText' }>
  | Extract<ConversationCommandClassification, Readonly<{
    kind: 'approve' | 'userActionAnswer' | 'newSession' | 'stop' | 'resume';
  }>>
  | Readonly<{
    kind: 'terminal';
    disposition: 'rejected';
    reason: ConversationNonAdmissionReason;
    senderFeedbackEligible: boolean;
  }>;

function terminal(
  input: ConversationCommandPolicyInput,
  reason: ConversationNonAdmissionReason,
  commandEligible = true,
): Extract<ConversationCommandPolicyResult, { kind: 'terminal' }> {
  return {
    kind: 'terminal',
    disposition: 'rejected',
    reason,
    senderFeedbackEligible: commandEligible && isConversationSenderFeedbackEligible({
      senderFeedback: input.senderFeedback,
      audience: input.audience,
      actorPrincipalId: input.actor.principalId,
      actorAllowed: input.actorAllowed,
      reason,
    }),
  };
}

/** Classifies transport text without deciding whether its sender may act. */
export function conversationCommandForProvenance(
  input: Pick<ConversationCommandPolicyInput, 'command' | 'actor' | 'contentProvenance' | 'targetKind'>,
): ConversationCommandClassification {
  const command = input.command;
  if ((command.kind === 'stop' || command.kind === 'resume'
    || (command.kind === 'malformedCommand' && (command.command === 'stop' || command.command === 'resume')))
    && (input.contentProvenance !== 'original' || input.actor.kind === 'bot')) {
    return { kind: 'ordinaryText' };
  }
  if (input.contentProvenance !== 'original'
    && (command.kind === 'pair' || command.kind === 'approve' || command.kind === 'userActionAnswer'
      || (command.kind === 'malformedCommand' && command.command !== 'newSession'))) {
    return { kind: 'ordinaryText' };
  }
  return command.kind === 'newSession' && input.targetKind !== 'session' ? { kind: 'ordinaryText' } : command;
}

/** Applies authority/provenance to evidence from the one canonical text classifier. */
export function decideConversationCommandPolicy(
  input: ConversationCommandPolicyInput,
): ConversationCommandPolicyResult {
  if (input.actor.isIntegrationSelf) return terminal(input, 'integrationSelf');
  if (input.actor.principalId === null || input.actor.kind === 'unknown' || input.actor.kind === 'integration') {
    return terminal(input, 'actorUnattributable');
  }
  if (!input.actorAllowed) return terminal(input, 'actorNotAllowed', input.actor.kind === 'human');
  if (input.actor.kind === 'bot' && !input.allowBotSenders) return terminal(input, 'botSenderDisabled');
  return decideAdmittedConversationCommandPolicy(input);
}

/** Command permissions still apply when the router already admitted this birth's sender. */
export function decideAdmittedConversationCommandPolicy(input: ConversationCommandPolicyInput): ConversationCommandPolicyResult {
  const command = conversationCommandForProvenance(input);
  if (input.actor.kind === 'bot'
    && (command.kind === 'pair'
      || command.kind === 'approve'
      || command.kind === 'userActionAnswer'
      || (command.kind === 'malformedCommand' && command.command !== 'newSession'))) {
    return terminal(input, 'commandNotAuthorized');
  }
  if (command.kind === 'ordinaryText') return command;
  if (command.kind === 'malformedCommand') {
    const commandEligible = command.command === 'approve'
      ? input.approvalCommandsEnabled
      : command.command === 'answer'
        ? input.targetKind === 'session'
        : command.command === 'stop' || command.command === 'resume'
          ? input.targetKind === 'session'
          : command.command === 'newSession'
            ? input.targetKind === 'session' && input.newSessionEnabled
            : false;
    return terminal(input, 'malformedCommand', commandEligible);
  }
  if (command.kind === 'pair') return terminal(input, 'commandNotAuthorized');
  if (command.kind === 'stop' || command.kind === 'resume') {
    return input.targetKind === 'session' ? command : terminal(input, 'commandNotAuthorized');
  }
  if (command.kind === 'approve') {
    if (input.approvalCommandsEnabled) return command;
    return { ...terminal(input, 'commandNotAuthorized'),
      senderFeedbackEligible: input.approvalsOfferedToOthers === true && input.senderFeedback === 'eligibleRefusals' };
  }
  if (command.kind === 'userActionAnswer') {
    // This authorizes the binding-scoped external mediator only. It does not
    // consult a permission scope because a user action creates no grant.
    return input.targetKind === 'session'
      ? command
      : terminal(input, 'commandNotAuthorized');
  }
  if (!input.newSessionEnabled) return terminal(input, 'commandNotAuthorized');
  return command;
}
