import type { z } from '../../zodRuntimePolicy.js';
import type { AutomationSessionLifecycleAuthoredTriggerInputSchema } from '../../automations/automationTriggerDefinition.js';
import type { WorkflowDefinitionV1 } from '../workflowV1.js';
import { agent, literal, result } from './definitionParts.js';

export type SessionLifecycleU2StarterTemplateV1 = Readonly<{
  key:
    | 'compact-when-context-near-limit'
    | 'notify-on-usage-limit-or-auth-failure'
    | 'notify-when-session-idle'
    | 'alert-on-cost-threshold'
    | 'review-session-pr-update'
    | 'diagnose-turn-test-failure'
    | 'review-proposed-plan';
  titleKey: string;
  descriptionKey: string;
  definition: WorkflowDefinitionV1;
  triggerSeed: Omit<z.infer<typeof AutomationSessionLifecycleAuthoredTriggerInputSchema>, 'subject'>;
}>;

const compactWhenContextNearLimit: WorkflowDefinitionV1 = {
  version: 1,
  defaults: {},
  inputs: [],
  blocks: [
    {
      kind: 'action',
      id: 'notify',
      name: 'Notify that context is near limit',
      actionId: 'notifications.notify_me',
      input: {
        title: literal('Session context near limit'),
        message: literal('A session reached your context usage threshold. Compact or hand off before context runs out.'),
      },
    },
  ],
  finalOutput: result('notify'),
};

const notifyOnUsageLimitOrAuthFailure: WorkflowDefinitionV1 = {
  version: 1,
  defaults: {},
  inputs: [],
  blocks: [
    {
      kind: 'action',
      id: 'notify',
      name: 'Alert on usage limit or auth failure',
      actionId: 'notifications.notify_me',
      input: {
        title: literal('Session hit usage limit or auth error'),
        message: literal('A session stopped due to a provider usage limit or authentication failure. Switch provider account or refresh credentials.'),
      },
    },
  ],
  finalOutput: result('notify'),
};

const notifyWhenSessionIdle: WorkflowDefinitionV1 = {
  version: 1,
  defaults: {},
  inputs: [],
  blocks: [
    {
      kind: 'action',
      id: 'notify',
      name: 'Notify when session is idle',
      actionId: 'notifications.notify_me',
      input: {
        title: literal('Session is idle'),
        message: literal('A session has been idle past your threshold and may need a follow-up or archive.'),
      },
    },
  ],
  finalOutput: result('notify'),
};

const alertOnCostThreshold: WorkflowDefinitionV1 = {
  version: 1,
  defaults: {},
  inputs: [],
  blocks: [
    {
      kind: 'action',
      id: 'notify',
      name: 'Alert on session cost threshold',
      actionId: 'notifications.notify_me',
      input: {
        title: literal('Session cost threshold reached'),
        message: literal('A session crossed your configured USD cost threshold.'),
      },
    },
  ],
  finalOutput: result('notify'),
};

const reviewSessionPrUpdate: WorkflowDefinitionV1 = {
  version: 1,
  defaults: {},
  inputs: [],
  blocks: [
    agent(
      'summarize',
      'Summarize pull request update',
      'scout',
      'Summarize the latest pull request update from this session and highlight any remaining checks or review blockers.',
      [],
      true,
    ),
    {
      kind: 'action',
      id: 'notify',
      name: 'Send PR update summary',
      actionId: 'notifications.notify_me',
      input: {
        title: literal('Session PR updated'),
        message: result('summarize'),
      },
    },
  ],
  finalOutput: result('summarize'),
};

const diagnoseTurnTestFailure: WorkflowDefinitionV1 = {
  version: 1,
  defaults: {},
  inputs: [],
  blocks: [
    agent(
      'triage',
      'Triage failing tests',
      'scout',
      'Inspect the failing test output from the latest turn and summarize the root cause without modifying files.',
      [],
      true,
    ),
    {
      kind: 'action',
      id: 'notify',
      name: 'Report test failure triage',
      actionId: 'notifications.notify_me',
      input: {
        title: literal('Session tests failed'),
        message: result('triage'),
      },
    },
  ],
  finalOutput: result('triage'),
};

const reviewProposedPlan: WorkflowDefinitionV1 = {
  version: 1,
  defaults: {},
  inputs: [],
  blocks: [
    {
      kind: 'action',
      id: 'notify',
      name: 'Notify that a plan was proposed',
      actionId: 'notifications.notify_me',
      input: {
        title: literal('Plan proposed for review'),
        message: literal('A session proposed an implementation plan that is ready for your review.'),
      },
    },
  ],
  finalOutput: result('notify'),
};

/**
 * Standalone U2 session lifecycle starter templates (OD-D3-3: each event arm ships with a consuming template).
 * Kept in its own module to avoid merge contention with `examples.ts`.
 */
export const SESSION_LIFECYCLE_U2_STARTER_TEMPLATES_V1: readonly SessionLifecycleU2StarterTemplateV1[] = Object.freeze([
  {
    key: 'compact-when-context-near-limit',
    titleKey: 'workflows.starters.compactWhenContextNearLimit.title',
    descriptionKey: 'workflows.starters.compactWhenContextNearLimit.description',
    definition: compactWhenContextNearLimit,
    triggerSeed: {
      kind: 'sessionLifecycle',
      enabled: true,
      events: ['contextNearLimit'],
      policy: { kind: 'everyMatch' },
      filter: { v: 1, all: [{ field: '/contextUsagePercent', op: 'gte', value: 80 }] },
    },
  },
  {
    key: 'notify-on-usage-limit-or-auth-failure',
    titleKey: 'workflows.starters.notifyOnUsageLimitOrAuthFailure.title',
    descriptionKey: 'workflows.starters.notifyOnUsageLimitOrAuthFailure.description',
    definition: notifyOnUsageLimitOrAuthFailure,
    triggerSeed: {
      kind: 'sessionLifecycle',
      enabled: true,
      events: ['usageLimitOrAuthFailed'],
      policy: { kind: 'everyMatch' },
    },
  },
  {
    key: 'notify-when-session-idle',
    titleKey: 'workflows.starters.notifyWhenSessionIdle.title',
    descriptionKey: 'workflows.starters.notifyWhenSessionIdle.description',
    definition: notifyWhenSessionIdle,
    triggerSeed: {
      kind: 'sessionLifecycle',
      enabled: true,
      events: ['sessionIdle'],
      policy: { kind: 'everyMatch' },
    },
  },
  {
    key: 'alert-on-cost-threshold',
    titleKey: 'workflows.starters.alertOnCostThreshold.title',
    descriptionKey: 'workflows.starters.alertOnCostThreshold.description',
    definition: alertOnCostThreshold,
    triggerSeed: {
      kind: 'sessionLifecycle',
      enabled: true,
      events: ['costThresholdReached'],
      policy: { kind: 'firstMatch' },
      filter: { v: 1, all: [{ field: '/costUsd', op: 'gte', value: 5 }] },
    },
  },
  {
    key: 'review-session-pr-update',
    titleKey: 'workflows.starters.reviewSessionPrUpdate.title',
    descriptionKey: 'workflows.starters.reviewSessionPrUpdate.description',
    definition: reviewSessionPrUpdate,
    triggerSeed: {
      kind: 'sessionLifecycle',
      enabled: true,
      events: ['sessionPrUpdated'],
      policy: { kind: 'everyMatch' },
    },
  },
  {
    key: 'diagnose-turn-test-failure',
    titleKey: 'workflows.starters.diagnoseTurnTestFailure.title',
    descriptionKey: 'workflows.starters.diagnoseTurnTestFailure.description',
    definition: diagnoseTurnTestFailure,
    triggerSeed: {
      kind: 'sessionLifecycle',
      enabled: true,
      events: ['turnTestsFailed'],
      policy: { kind: 'everyMatch' },
    },
  },
  {
    key: 'review-proposed-plan',
    titleKey: 'workflows.starters.reviewProposedPlan.title',
    descriptionKey: 'workflows.starters.reviewProposedPlan.description',
    definition: reviewProposedPlan,
    triggerSeed: {
      kind: 'sessionLifecycle',
      enabled: true,
      events: ['planProposed'],
      policy: { kind: 'everyMatch' },
    },
  },
]);
