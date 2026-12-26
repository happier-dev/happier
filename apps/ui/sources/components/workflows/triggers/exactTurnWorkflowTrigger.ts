import type {
  AutomationSessionLifecycleTriggerInput,
  AutomationTriggerDefinitionInput,
} from '@happier-dev/protocol/automations/automationTriggerDefinition';

type AuthoredSessionLifecycleTrigger = Exclude<AutomationSessionLifecycleTriggerInput, { triggerDefinitionEnvelope: unknown }>;

export type ExactTurnWorkflowTrigger = AuthoredSessionLifecycleTrigger & {
  subject: Extract<AuthoredSessionLifecycleTrigger['subject'], { kind: 'session' }>;
  policy: Extract<AuthoredSessionLifecycleTrigger['policy'], { kind: 'currentTurn' }>;
};

export function isExactTurnWorkflowTrigger(
  trigger: AutomationTriggerDefinitionInput | undefined,
): trigger is ExactTurnWorkflowTrigger {
  return trigger?.kind === 'sessionLifecycle' && !('triggerDefinitionEnvelope' in trigger)
    && trigger.subject?.kind === 'session' && trigger.policy.kind === 'currentTurn';
}
