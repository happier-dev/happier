import { describe, expect, it } from 'vitest';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES } from '../crypto/accountMlDsa65.js';
import { projectAutomationSessionLifecycleStructuralTrigger } from './automationTriggerDefinition.js';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from './automationTriggerDefinitionStoredContent.js';
import { AutomationTriggerIdSchema } from './automationTriggerIdentity.js';

import * as Api from './automationApiV3.js';
import * as Arms from './automationArmedWorkflowMaterialV1.js';
import { createHealthCheckSourceInstanceIdV1 } from '../deployments/healthCheckSubjectV1.js';
import { HEALTH_CHECK_EVENT_REFS_V1 } from '../deployments/healthCheckV1.js';
import type { HealthCheckDefinitionV1 } from '../deployments/healthCheckSourceV1.js';
import { AutomationRunReplyHandoffStateV1Schema } from './automationEventV1.js';
import { MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES } from './automationStoredContentEnvelopeV1.js';

import { AutomationSchedulePreviewRequestSchema, AutomationSchedulePreviewResultSchema, AutomationSchedulePreviewResultV2Schema } from './automationSchedule.js';

it('reads schedule previews without accepting unknown result states or request fields', () => {
  const ready = { status: 'ready', nextRunAt: 1000 };
  const invalid = { status: 'invalid_schedule' };
  const proposedSchedule = { kind: 'once', scheduledAt: 1000 };
  for (const [schema, result] of [
    [AutomationSchedulePreviewResultSchema, ready],
    [AutomationSchedulePreviewResultV2Schema, { ...ready, nextRunAts: [1000, 2000] }],
  ] as const) {
    expect(schema.parse({ ...result, displayHint: 'tomorrow' })).toEqual(result);
    expect(schema.parse({ ...invalid, displayHint: 'tomorrow' })).toEqual(invalid);
    expect(schema.safeParse({ ...result, status: 'unknown' }).success).toBe(false);
  }
  expect(AutomationSchedulePreviewRequestSchema.safeParse({ proposedSchedule: { ...proposedSchedule, displayHint: 'tomorrow' } }).success).toBe(false);
});

const timestamp = 1_786_257_600_000;
const occurrenceKey = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const templateCiphertext = '{"kind":"happier_automation_template_plain_v1"}';

it.each([1_000, 3_600_000])('accepts the requested positive worker lease without a local duration policy (%i)', leaseDurationMs => {
  expect(Api.AutomationV3WorkerClaimRequestSchema.parse({ machineId: 'machine-1', leaseDurationMs }))
    .toEqual({ machineId: 'machine-1', leaseDurationMs });
  expect(Api.AutomationV3WorkerHeartbeatRequestSchema.parse({ machineId: 'machine-1', attempt: 1, leaseDurationMs }))
    .toEqual({ machineId: 'machine-1', attempt: 1, leaseDurationMs });
});

it('admits a reading-only press without accepting a mixed Run now request', () => {
  const schema = Api.AutomationRunNowBodyV1Schema;
  const press = { checkTriggerId: 'schedule' };
  expect(schema.parse(press)).toEqual(press);
  expect(schema.safeParse({ ...press, scheduledSocialPostId: 'post' }).success).toBe(false);
  expect(schema.safeParse({}).success).toBe(false);
});

it('accepts a revision-pinned Home delivery arm without a fixed expiry', () => {
  const arm = {
    v: 1, homeId: 'srv_home', automationId: 'automation', templateVersion: 1,
    armingGrantId: '39a83d13-855f-48ae-be88-d67404f2f47d',
    issuerMode: 'hosted_escrow', resources: [],
    hostedDelivery: { dataViewId: 'view', dataViewRevision: 1, connectionId: 'connection', connectionRevision: 1,
      destinationDigest: 'a'.repeat(64) },
    hostedMaterial: { condition: { kind: 'fixture' } },
  };
  const schema = Api.AutomationArmingGrantV1Schema;
  expect(schema.parse(arm)).toEqual(arm);
  expect(schema.safeParse({ ...arm, hostedDelivery: { ...arm.hostedDelivery, expiresAtMs: timestamp } }).success).toBe(false);
  expect(schema.safeParse({ ...arm, sealedContent: 'client-side-box' }).success).toBe(false);
  expect(schema.safeParse({ ...arm, hostedEscrowKeys: { recipientSeed: 'client-seed' } }).success).toBe(false);
  expect(schema.safeParse({ ...arm, armingDelegation: { accountSignature: 'arm-signature' } }).success).toBe(false);
  expect(schema.safeParse({ ...arm, recipientBindingDigest: 'A'.repeat(43) }).success).toBe(false);
});

it('retains the exact signed Broker rental input and binds the permission to the armed Workflow', () => {
  const accountKey = Buffer.alloc(ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, 7).toString('base64url');
  const armingGrantId = '39a83d13-855f-48ae-be88-d67404f2f47d';
  const descriptor = { v: 1, homeServerIdentityId: 'srv_home', canonicalServerUrl: 'https://home.example',
    revision: 1, endpoints: [{ kind: 'https', url: 'https://home.example' }] };
  const brokerRental = {
    brokerId: 'broker-1', permission: { permissionId: armingGrantId, permissionDigest: 'A'.repeat(43) },
    permissionReceiptPublicKey: accountKey,
    triggerId: 'schedule', triggerRevision: 0, presetId: 'preset', intervalStartsAt: timestamp,
    input: { kind: 'rental-start', entries: [{ entryDigest: 'B'.repeat(42) + 'A', providerId: 'provider' }],
      renterSigningPublicKey: accountKey, funding: { kind: 'home', size: 'small' }, retention: { kind: 'scheduled-run', durationMs: 60_000 },
      home: descriptor, sealedOperand: { keyId: 'key-1', ciphertext: 'sealed' } },
  };
  const request = { v: 1, homeId: 'srv_home', automationId: 'automation', templateVersion: 1,
    issuerMode: 'private_provision_broker', armingGrantId, resources: [], brokerRental };
  expect(Api.AutomationArmingGrantV1Schema.parse(request)).toEqual(request);
  expect(Api.AccountArmedWorkflowGrantV1Schema.parse({ ...request, accountId: 'account', tokenEpoch: 0,
    recipientBindingDigest: 'A'.repeat(43) })).toMatchObject({ brokerRental });
  expect(Api.AutomationArmingGrantV1Schema.safeParse({ ...request,
    armingGrantId: '291cc497-790c-48af-a22f-b4f3bc7692c0' }).success).toBe(false);
  expect(Api.AutomationArmingGrantV1Schema.safeParse({ ...request, homeId: 'srv_other' }).success).toBe(false);
});

it('prepares the hosted Channels arm without generating client cryptographic material', async () => {
  const scope = { homeId: 'srv_home', automationId: 'automation', templateVersion: 1,
    armingGrantId: '39a83d13-855f-48ae-be88-d67404f2f47d' };
  const delivery = { dataViewId: 'view', dataViewRevision: 1, connectionId: 'connection', connectionRevision: 1,
    destinationDigest: 'a'.repeat(64) };
  const material = { condition: { kind: 'fixture' } };
  expect(typeof Arms.prepareAutomationArmingGrantV1).toBe('function');
  await expect(Arms.prepareAutomationArmingGrantV1({ kind: 'hosted-channels', scope,
    delivery, material, resources: [] })).resolves.toEqual({
    v: 1, ...scope, issuerMode: 'hosted_escrow', resources: [], hostedDelivery: delivery, hostedMaterial: material,
  });
});

it('admits the closed session-scoped claim selector without accepting arbitrary capacity bypasses', () => {
  expect(Api.AutomationV3WorkerClaimRequestSchema.parse({ machineId: 'machine-1', scope: 'session_scoped' }))
    .toEqual({ machineId: 'machine-1', scope: 'session_scoped' });
  expect(Api.AutomationV3WorkerClaimRequestSchema.safeParse({ machineId: 'machine-1', scope: 'all' }).success).toBe(false);
});

it('carries an exact Restricted grant only on a Workflow claim for its recipient', () => {
  const restrictedRunGrant = {
    v: 1,
    homeId: 'home',
    accountId: 'arming-account',
    automationId: 'automation',
    templateVersion: 4,
    armingGrantId: 'current-arming-grant',
    runId: 'workflow-run',
    automationRunId: 'workflow-run',
    managedId: 'managed-machine',
    machineId: 'machine-1',
    installationId: 'installation-1',
    sealedContent: 'installation-sealed-content',
    originProof: { v: 1, accountSignature: 'account-origin' },
  };
  const request = { machineId: 'machine-1', scope: 'workflow', restrictedRunGrant };
  const schema = Api.AutomationV3WorkerClaimRequestSchema;
  expect(schema.parse(request)).toEqual(request);
  expect(schema.safeParse({ ...request, machineId: 'sibling-machine' }).success).toBe(false);
  expect(schema.safeParse({ ...request, restrictedRunGrant: { ...restrictedRunGrant, automationRunId: 'sibling' } }).success).toBe(false);
  expect(schema.safeParse({ ...request, restrictedRunGrant: { ...restrictedRunGrant, originProof: undefined } }).success).toBe(false);
  expect(schema.safeParse({ ...request, scope: 'execution' }).success).toBe(false);
  expect(schema.safeParse({ ...request, scope: undefined }).success).toBe(false);
  expect(schema.safeParse({ ...request, restrictedRunGrant: { ...restrictedRunGrant, templateVersion: undefined } }).success)
    .toBe(false);
});

const recipe = {
  v: 1 as const,
  templateVersion: 3,
  template: { t: 'plain' as const, v: { v: 1 as const, prompt: 'Run the current task.' } },
  triggerEvidence: null,
  target: {
    kind: 'existingSession' as const,
    sessionId: 'session-1',
  },
};
const workflowRecipe = { v: 2 as const, templateVersion: 3, triggerEvidence: null,
  workflow: { t: 'plain' as const, v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' as const } } } };

it('admits only Workflow recipes at current definition mutation boundaries while retaining classic history reads', () => {
  const create = { automationId: 'workflow-only', name: 'Workflow only', enabled: true,
    assignments: [{ machineId: 'machine-1' }], triggers: [] };
  const reconcile = { expectedTemplateVersion: 2, name: 'Workflow only', description: null, enabled: true,
    assignments: [{ machineId: 'machine-1' }], triggers: [], removedTriggers: [] };
  for (const [schema, input] of [
    [Api.AutomationDefinitionCreateRequestSchema, create],
    [Api.AutomationDefinitionPatchRequestSchema, { expectedTemplateVersion: 2 }],
    [Api.AutomationDefinitionReconcileRequestSchema, reconcile],
  ] as const) {
    expect(schema.safeParse({ ...input, executionRecipe: workflowRecipe }).success).toBe(true);
    expect(schema.safeParse({ ...input, executionRecipe: recipe }).success).toBe(false);
  }
  expect(Api.AutomationDefinitionDetailSchema.safeParse({ ...listDefinition, executionRecipe: recipe, triggers: [] }).success).toBe(true);
});

it.each([
  { cloudGrowth: { siteId: 'site', jobKind: 'seo_crawl', baseUrl: 'https://example.test' } },
  { cloudDataView: { dataViewId: 'view', revision: 1 } },
])('accepts a cloud target only through reconciliation, not PATCH (%j)', target => {
  const update = { expectedTemplateVersion: 2, ...target };
  expect(Api.AutomationDefinitionReconcileRequestSchema.safeParse({
    ...update, name: 'Cloud schedule', description: null, enabled: true,
    assignments: [], triggers: [], removedTriggers: [],
  }).success).toBe(true);
  expect(Api.AutomationDefinitionPatchRequestSchema.safeParse(update).success).toBe(false);
});

const scheduleInput = {
  kind: 'schedule' as const,
  enabled: true,
  schedule: {
    kind: 'interval' as const,
    scheduleExpr: null,
    everyMs: 60_000,
    timezone: null,
  },
};

const eventInput = {
  kind: 'pluginEvent' as const,
  enabled: true,
  eventRef: { pluginId: 'happier.scm.github', localId: 'issue-opened-v1' },
  sourceInstanceId: 'github:repository:1234',
  sourceContractVersion: 1,
  sourceConfig: { credentialRef: 'github:account:1', repository: 'happier-dev/happier' },
  displayLabel: 'happier-dev/happier',
  observationTransport: {
    kind: 'checkpointedPull' as const,
    watcherMaterializationRef: {
      machineId: 'machine-1',
      materializationId: 'materialization-1',
      pluginId: 'happier.scm.github',
    },
  },
  filter: null,
  maximumObservationAgeMs: 60_000,
};

describe('buildHealthCheckMonitorPlacementInputV1', () => {
  const identity = { automationId: 'deploy-checks', triggerId: 'http-check', expectedRevision: 7 };
  const check = {
    checkId: 'health', kind: { pluginId: HEALTH_CHECK_EVENT_REFS_V1.status.pluginId, localId: 'http' },
    binding: { kind: 'healthCheck' }, config: { endpoint: 'https://service.example/ready', expectStatus: 204 },
    periodMs: 120_000, consecutiveFailuresBeforeAlerting: 3,
  } satisfies HealthCheckDefinitionV1;

  it('projects a status-only saved check to the Home wire arm', () => {
    const request = Api.buildHealthCheckMonitorPlacementInputV1({ ...identity, check, timeoutMs: 4_000 });
    expect(Api.HomeMonitorPlacementSetInputV1Schema.parse(request)).toEqual({
      ...identity, placement: 'server', definition: {
        kind: 'http', target: check.config, intervalSeconds: 120, timeoutMs: 4_000, consecutiveFailuresBeforeAlerting: 3,
      },
    });
  });

  it('defaults the Home probe deadline to the worker ceiling, bounded by the check cadence', () => {
    const build = (periodMs: number) => Api.buildHealthCheckMonitorPlacementInputV1({
      ...identity, check: { ...check, periodMs },
    });
    expect(build(120_000)).toMatchObject({ definition: { timeoutMs: 30_000 } });
    expect(build(5_000)).toMatchObject({ definition: { timeoutMs: 5_000 } });
  });

  it('refuses a saved HTTP keyword check instead of dropping its body assertion', () => {
    expect(Api.buildHealthCheckMonitorPlacementInputV1({ ...identity, timeoutMs: 4_000,
      check: { ...check, config: { ...check.config, keyword: 'ready' } },
    })).toBeNull();
  });

  it('sends the name the person gave the check, and none when there is none', () => {
    const named = Api.buildHealthCheckMonitorPlacementInputV1({ ...identity, check: { ...check, name: 'Checkout' } });
    expect(named?.definition).toMatchObject({ name: 'Checkout' });
    expect(Api.buildHealthCheckMonitorPlacementInputV1({ ...identity, check })?.definition).not.toHaveProperty('name');
  });
});

it('admits observation-only Event enrollment without executable context and rejects mixed definition arms', () => {
  const input = { automationId: 'deployment-monitor', name: 'Deployment monitoring', enabled: true,
    observationOnly: { kind: 'observationOnly' as const, templateVersion: 1 },
    assignments: [], triggers: [{ triggerId: 'deployment-trigger', trigger: eventInput }] };
  expect(Api.AutomationDefinitionCreateRequestSchema.parse(input)).toEqual(input);
  for (const invalid of [
    { ...input, executionRecipe: workflowRecipe },
    { ...input, assignments: [{ machineId: 'machine-1' }] },
    { ...input, workflowDefinitionId: 'builtin:review' },
    { ...input, triggers: [{ triggerId: 'schedule-trigger', trigger: scheduleInput }] },
  ]) expect(Api.AutomationDefinitionCreateRequestSchema.safeParse(invalid).success).toBe(false);
});

const lifecycleInput = {
  kind: 'sessionLifecycle' as const,
  enabled: false,
  subject: { kind: 'session' as const, serverId: 'portable-home', sessionId: 'session-source' },
  events: ['parentTurnCompleted'] as const,
  policy: { kind: 'currentTurn' as const, sourceTurnId: 'turn-42' },
};

const schedule = {
  id: 'trigger-schedule',
  revision: 4,
  createdAt: timestamp,
  updatedAt: timestamp,
  ...scheduleInput,
  nextRunAt: timestamp,
};

const event = {
  id: 'trigger-event',
  revision: 7,
  enabled: true,
  kind: 'pluginEvent' as const,
  eventRef: { pluginId: 'com.example.github', localId: 'issue/opened' },
  sourceSelectorId: '9d5af559-2c82-4c22-b6a0-ecabce38a631',
  sourceContractVersion: 2,
  observation: {
    kind: 'durablePush' as const,
    webhookEndpointId: 'endpoint-1',
    endpointMaterializationRef: {
      machineId: 'observation-machine-1',
      materializationId: 'observation-materialization-1',
      pluginId: 'com.example.github',
    },
    observationStartsAt: timestamp,
  },
  sourceStatus: null,
  sourceCatalogStatus: null,
  createdAt: timestamp,
  updatedAt: timestamp,
};

const lifecycle = {
  id: 'trigger-turn',
  revision: 2,
  createdAt: timestamp,
  updatedAt: timestamp,
  ...projectAutomationSessionLifecycleStructuralTrigger(lifecycleInput),
  enabled: lifecycleInput.enabled,
  remainingOccurrences: 1,
  status: { state: 'waiting' as const, runId: null },
};

const listDefinition = {
  id: 'automation-current',
  name: 'Current task',
  description: null,
  enabled: true,
  targetType: 'executionRun' as const,
  existingSessionId: null,
  templateVersion: 3,
  lastRunAt: null,
  createdAt: timestamp,
  updatedAt: timestamp,
  assignments: [{ machineId: 'machine-1', enabled: true, priority: 0, updatedAt: timestamp }],
  triggers: [schedule, event, lifecycle],
};

it('round-trips rule dispatch settings and accepts an explicit clear alongside omitted updates', () => {
  const dispatch = { priority: 'high', maxConcurrentRuns: 2 };
  const patch = { expectedTemplateVersion: 3 };
  expect(Api.AutomationDefinitionPatchRequestSchema.parse({ ...patch, ...dispatch })).toEqual({ ...patch, ...dispatch });
  expect(Api.AutomationDefinitionPatchRequestSchema.parse({ ...patch, maxConcurrentRuns: null })).toEqual({ ...patch, maxConcurrentRuns: null });
  expect(Api.AutomationDefinitionPatchRequestSchema.parse(patch)).toEqual(patch);
  expect(Api.AutomationDefinitionPatchRequestSchema.safeParse({ ...patch, maxConcurrentRuns: 0 }).success).toBe(false);
  expect(Api.AutomationDefinitionPatchRequestSchema.safeParse({ ...patch, maxConcurrentRuns: 0.5 }).success).toBe(false);
  expect(Api.AutomationDefinitionListItemSchema.parse({ ...listDefinition, ...dispatch })).toMatchObject(dispatch);
});

const eventCause = {
  kind: 'trigger' as const,
  triggerId: event.id,
  triggerRevision: event.revision,
  triggerKind: 'pluginEvent' as const,
  occurrenceKey,
  occurredAt: timestamp,
  evidence: { eventRef: event.eventRef, sourceSelectorId: event.sourceSelectorId },
};

const run = {
  id: 'run-event',
  automationId: listDefinition.id,
  revision: 1,
  triggerId: event.id,
  triggerRetired: false,
  state: 'queued' as const,
  cause: eventCause,
  dueAt: timestamp,
  claimedAt: null,
  startedAt: null,
  finishedAt: null,
  claimedByMachineId: null,
  leaseExpiresAt: null,
  attempt: 0,
  errorCode: 'source_waiting',
  producedSessionId: null,
  executionDispatchState: null,
  executionAttempt: 0,
  replyHandoffState: 'none' as const,
  replyHandoffAttempt: 0,
  replyHandoffDueAt: null,
  createdAt: timestamp,
  updatedAt: timestamp,
};

describe('Automation versioned API schemas', () => {
  it('keeps one reply-handoff owner and no singular definition aliases', () => {
    expect(Api.AutomationReplyHandoffStateV3Schema.def.entries)
      .toEqual(AutomationRunReplyHandoffStateV1Schema.def.entries);
    expect(Api).not.toHaveProperty('AutomationV3DefinitionSchema');
    expect(Api).not.toHaveProperty('AutomationManualDefinitionCreateRequestSchema');
    expect(Api).not.toHaveProperty('AutomationScheduleDefinitionCreateRequestSchema');
    expect(Api).not.toHaveProperty('AutomationPluginEventDefinitionCreateRequestSchema');
  });

  it('accepts zero or many independently enabled automatic triggers', () => {
    const base = {
      automationId: 'automation-create-1',
      name: 'On demand task',
      enabled: true,
      executionRecipe: workflowRecipe,
      assignments: [{ machineId: 'machine-1' }],
    };
    expect(Api.AutomationDefinitionCreateRequestSchema.parse({ ...base, triggers: [] }).triggers)
      .toEqual([]);
    const { automationId: _automationId, ...unboundBase } = base;
    expect(Api.AutomationDefinitionCreateRequestSchema.safeParse({
      ...unboundBase,
      triggers: [],
    }).success).toBe(false);
    expect(Api.AutomationDefinitionCreateRequestSchema.parse({
      ...base,
      triggers: [
        { triggerId: 'trigger-create-schedule', trigger: scheduleInput },
        { triggerId: 'trigger-create-event', trigger: eventInput },
        { triggerId: 'trigger-create-lifecycle', trigger: lifecycleInput },
      ],
    }).triggers).toHaveLength(3);
    expect(Api.AutomationDefinitionCreateRequestSchema.safeParse({
      ...base,
      trigger: { kind: 'manual' },
      triggers: [],
    }).success).toBe(false);
    expect(Api.AutomationDefinitionCreateRequestSchema.safeParse({
      ...base,
      triggers: [
        { triggerId: 'duplicate-trigger', trigger: scheduleInput },
        { triggerId: 'duplicate-trigger', trigger: lifecycleInput },
      ],
    }).success).toBe(false);
  });

  it('uses strict trigger CRUD with stable identity and revision', () => {
    expect(Api.AutomationTriggerCreateRequestSchema.parse({
      triggerId: 'trigger-create-event',
      trigger: eventInput,
    })).toEqual({ triggerId: 'trigger-create-event', trigger: eventInput });
    expect(Api.AutomationTriggerCreateRequestSchema.safeParse({ trigger: eventInput }).success)
      .toBe(false);
    expect(Api.AutomationTriggerPatchRequestSchema.parse({
      triggerId: event.id,
      expectedRevision: event.revision,
      enabled: false,
    })).toEqual({ triggerId: event.id, expectedRevision: event.revision, enabled: false });
    const { enabled: _eventEnabled, ...eventDefinition } = eventInput;
    expect(Api.AutomationTriggerPatchRequestSchema.parse({
      triggerId: event.id,
      expectedRevision: event.revision,
      trigger: eventDefinition,
    }).trigger).toEqual(eventDefinition);
    expect(Api.AutomationTriggerPatchRequestSchema.safeParse({
      triggerId: event.id,
      expectedRevision: event.revision,
      enabled: false,
      trigger: eventInput,
    }).success).toBe(false);
    expect(Api.AutomationTriggerDeleteRequestSchema.parse({
      triggerId: event.id,
      expectedRevision: event.revision,
    })).toEqual({ triggerId: event.id, expectedRevision: event.revision });
    expect(Api.AutomationTriggerPatchRequestSchema.safeParse({
      triggerId: event.id,
      expectedRevision: event.revision,
    }).success).toBe(false);
    for (const field of ['sourceSelectorId', 'triggerDefinitionEnvelope', 'providerPayload']) {
      expect(Api.AutomationTriggerCreateRequestSchema.safeParse({
        triggerId: 'trigger-create-event',
        trigger: { ...eventInput, [field]: 'caller-controlled' },
      }).success).toBe(false);
    }
  });

  it('accepts one exact full-editor reconciliation census without forcing a recipe write', () => {
    const request = {
      expectedTemplateVersion: 3,
      name: 'Renamed without resealing',
      description: null,
      enabled: true,
      assignments: [{ machineId: 'machine-1', enabled: true, priority: 0 }],
      triggers: [
        { kind: 'existing' as const, triggerId: schedule.id, expectedRevision: schedule.revision },
        { kind: 'new' as const, triggerId: 'trigger-new', trigger: lifecycleInput },
      ],
      removedTriggers: [{ triggerId: event.id, expectedRevision: event.revision }],
    };
    expect(Api.AutomationDefinitionReconcileRequestSchema.parse(request)).toEqual(request);
    expect(Api.AutomationDefinitionReconcileRequestSchema.safeParse({
      ...request,
      triggers: [
        ...request.triggers,
        { kind: 'existing', triggerId: event.id, expectedRevision: event.revision },
      ],
    }).success).toBe(false);
    expect(Api.AutomationDefinitionReconcileRequestSchema.parse({
      ...request,
      executionRecipe: { ...workflowRecipe, templateVersion: 4 },
    }).executionRecipe?.templateVersion).toBe(4);
  });

  it('preserves a plain Event definition envelope in reconcile and revisioned enablement requests', () => {
    const triggerDefinitionEnvelope = {
      t: 'plain' as const,
      v: {
        binding: {
          v: 1,
          automationId: 'automation-observation-1',
          triggerId: 'trigger-event-1',
          triggerRevision: 2,
          triggerKind: 'pluginEvent',
          eventRef: eventInput.eventRef,
          sourceSelectorId: '9d5af559-2c82-4c22-b6a0-ecabce38a631',
        },
        definition: {
          v: 1,
          automationDisplay: { name: 'Repository updates', description: null },
          sourceInstanceId: eventInput.sourceInstanceId,
          sourceConfig: eventInput.sourceConfig,
          displayLabel: eventInput.displayLabel,
          filter: null,
          maximumObservationAgeMs: eventInput.maximumObservationAgeMs,
        },
      },
    };
    const request = {
      expectedTemplateVersion: 1,
      name: 'Automation',
      description: null,
      enabled: true,
      assignments: [],
      triggers: [{
        kind: 'existing' as const,
        triggerId: 'trigger-event-1',
        expectedRevision: 1,
        enabled: false,
        triggerDefinitionEnvelope,
      }],
      removedTriggers: [],
    };
    expect(Api.AutomationDefinitionReconcileRequestSchema.parse(request)).toEqual(request);
    const patch = {
      triggerId: 'trigger-event-1',
      expectedRevision: 1,
      enabled: false,
      triggerDefinitionEnvelope,
    };
    expect(Api.AutomationTriggerPatchRequestSchema.parse(patch)).toEqual(patch);
  });

  it('accepts one strict ciphertext-blind Event authoring arm bound by client-stable ids', () => {
    const encrypted = {
      kind: 'pluginEvent' as const,
      enabled: true,
      eventRef: eventInput.eventRef,
      sourceSelectorId: '9d5af559-2c82-4c22-b6a0-ecabce38a631',
      sourceContractVersion: eventInput.sourceContractVersion,
      observationTransport: eventInput.observationTransport,
      triggerDefinitionEnvelope: { t: 'encrypted' as const, c: 'opaque-trigger-definition' },
    };
    const request = {
      automationId: 'automation-encrypted-1',
      name: 'Encrypted Event task',
      enabled: true,
      executionRecipe: {
        ...workflowRecipe,
        workflow: { t: 'encrypted' as const, c: 'opaque-template' },
      },
      triggers: [{ triggerId: 'trigger-encrypted-1', trigger: encrypted }],
    };
    expect(Api.AutomationDefinitionCreateRequestSchema.parse(request)).toEqual(request);
    expect(Api.AutomationTriggerCreateRequestSchema.parse(request.triggers[0])).toEqual(request.triggers[0]);
    expect(Api.AutomationTriggerCreateRequestSchema.safeParse({
      ...request.triggers[0],
      trigger: { ...encrypted, sourceConfig: { secret: true } },
    }).success).toBe(false);
    expect(Api.AutomationTriggerCreateRequestSchema.safeParse({
      ...request.triggers[0],
      trigger: {
        ...encrypted,
        triggerDefinitionEnvelope: { t: 'plain', v: { private: true } },
      },
    }).success).toBe(false);
    expect(Api.AutomationTriggerPatchRequestSchema.parse({
      triggerId: 'trigger-encrypted-1',
      expectedRevision: 0,
      trigger: (({ enabled: _enabled, ...definition }) => definition)(encrypted),
    }).trigger).not.toHaveProperty('enabled');

    const enableOnlyReseal = {
      triggerId: 'trigger-encrypted-1',
      expectedRevision: 0,
      enabled: false,
      triggerDefinitionEnvelope: { t: 'encrypted' as const, c: 'opaque-next-revision-definition' },
    };
    expect(Api.AutomationTriggerPatchRequestSchema.parse(enableOnlyReseal))
      .toEqual(enableOnlyReseal);
    expect(Api.AutomationTriggerPatchRequestSchema.safeParse({
      ...enableOnlyReseal,
      enabled: undefined,
    }).success).toBe(false);
    expect(Api.AutomationTriggerPatchRequestSchema.safeParse({
      ...enableOnlyReseal,
      trigger: (({ enabled: _enabled, ...definition }) => definition)(encrypted),
    }).success).toBe(false);
  });

  it('accepts durable push without server-owned observation facts', () => {
    const push = {
      ...eventInput,
      observationTransport: {
        kind: 'durablePush' as const,
        webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        endpointMaterializationRef: {
          machineId: 'machine-1',
          materializationId: 'materialization-1',
          pluginId: 'happier.scm.github',
        },
        webhookRoutingSourceInstanceId: 'github:installation:2200',
        setup: { kind: 'accountEndpointV1' as const, credential: 'serverGenerated' as const },
      },
    };
    expect(Api.AutomationTriggerCreateRequestSchema.parse({
      triggerId: 'trigger-create-push',
      trigger: push,
    }).trigger)
      .toEqual(push);
    expect(Api.AutomationTriggerCreateRequestSchema.safeParse({
      triggerId: 'trigger-create-push',
      trigger: {
        ...push,
        observationTransport: { ...push.observationTransport, observationStartsAt: timestamp },
      },
    }).success).toBe(false);
    expect(Api.AutomationTriggerCreateRequestSchema.safeParse({
      triggerId: 'trigger-create-push',
      trigger: {
        ...push,
        observationTransport: { ...push.observationTransport, webhookEndpointId: 'endpoint-1' },
      },
    }).success).toBe(false);
    expect(Api.AutomationTriggerCreateRequestSchema.safeParse({
      triggerId: 'trigger-create-push',
      trigger: {
        ...push,
        observationTransport: {
          ...push.observationTransport,
          setup: {
            ...push.observationTransport.setup,
            telegramStatusNoticeBinding: { resourceId: 'telegram-token', resourceRevision: 1, botId: '123' },
          },
        },
      },
    }).success).toBe(false);
  });

  it('selects only explicit managed targets or unknown rows without widening invalid demand', () => {
    const managedTarget = { homeId: 'home-1', managedId: 'managed-1' };
    for (const selection of [{ managedTarget }, { managedTarget, includeUnindexedManagedTargets: true }, { managedTargetUnindexed: true }]) {
      expect(Api.AutomationDefinitionListRequestSchema.safeParse(selection).success).toBe(true);
    }
    for (const selection of [
      { includeUnindexedManagedTargets: true }, { managedTargetUnindexed: false },
      { managedTarget, managedTargetUnindexed: true }, { managedTarget, scopeSessionId: 'session-1' },
      { managedTarget, scope: 'account_inline' }, { managedTarget, workflowDefinitionIds: [] },
      { managedTarget: { ...managedTarget, prompt: 'private' } }, { managedTarget: { homeId: 'home-1' } },
    ]) expect(Api.AutomationDefinitionListRequestSchema.safeParse(selection).success).toBe(false);
    expect(Api.AutomationDefinitionListItemSchema.parse({ ...listDefinition, managedTarget })).toMatchObject({ managedTarget });
    expect(Api.AutomationDefinitionListItemSchema.parse({ ...listDefinition, managedTarget: null })).toHaveProperty('managedTarget', null);
    expect(Api.AutomationDefinitionListItemSchema.parse(listDefinition)).not.toHaveProperty('managedTarget');
    const create = {
      automationId: 'automation-managed', name: 'Managed', enabled: false, assignments: [], triggers: [],
      executionRecipe: { ...workflowRecipe, managedTarget },
    };
    expect(Api.AutomationDefinitionCreateRequestSchema.safeParse(create).success).toBe(true);
    expect(Api.AutomationDefinitionCreateRequestSchema.safeParse({ ...create, managedTarget }).success).toBe(false);
  });
  it('narrows saved Account demand by source without admitting a Session or inline scope combination', () => {
    expect(Api.AutomationDefinitionListRequestSchema.safeParse({ scope: 'account_saved', workflowDefinitionIds: ['builtin:keep-going'] }).success).toBe(true);
    expect(Api.AutomationDefinitionListRequestSchema.safeParse({ scope: 'account_saved', scopeSessionId: 'session-one' }).success).toBe(false);
    expect(Api.AutomationDefinitionListRequestSchema.safeParse({ scope: 'account_inline', workflowDefinitionIds: ['builtin:keep-going'] }).success).toBe(false);
  });

  it('allows exact automationIds selection for summary and detail queries without combining unrelated filters', () => {
    expect(Api.AutomationDefinitionListRequestSchema.safeParse({ automationIds: ['automation-1'] }).success).toBe(true);
    expect(Api.AutomationDefinitionDetailsRequestSchema.safeParse({ automationIds: ['automation-1'], details: true }).success).toBe(true);
    expect(Api.AutomationDefinitionListRequestSchema.safeParse({ automationIds: ['automation-1'], details: true }).success).toBe(false);
    expect(Api.AutomationDefinitionListRequestSchema.safeParse({ automationIds: ['automation-1'], scope: 'account_inline' }).success).toBe(false);
    expect(Api.AutomationDefinitionDetailsRequestSchema.safeParse({ automationIds: ['automation-1'], workflowDefinitionId: 'builtin:keep-going', details: true }).success).toBe(false);
  });

  it('allows compact workflowSummaries projection only with workflowDefinitionIds or workflowDefinitionId and never with details', () => {
    expect(Api.AutomationDefinitionListRequestSchema.safeParse({ workflowDefinitionIds: ['builtin:keep-going'], workflowSummaries: true }).success).toBe(true);
    expect(Api.AutomationDefinitionListRequestSchema.safeParse({ workflowDefinitionId: 'builtin:keep-going', workflowSummaries: true }).success).toBe(true);
    for (const invalid of [
      { workflowSummaries: true },
      { workflowDefinitionIds: ['builtin:keep-going'], workflowSummaries: false },
      { workflowDefinitionIds: ['builtin:keep-going'], workflowSummaries: true, scope: 'account_saved' },
      { workflowDefinitionIds: ['builtin:keep-going'], workflowSummaries: true, scopeSessionId: 'session-1' },
      { automationIds: ['automation-1'], workflowSummaries: true },
    ]) {
      expect(Api.AutomationDefinitionListRequestSchema.safeParse(invalid).success).toBe(false);
    }
    expect(Api.AutomationDefinitionDetailsRequestSchema.safeParse({
      workflowDefinitionIds: ['builtin:keep-going'], workflowSummaries: true, details: true,
    }).success).toBe(false);
    expect(Api.AutomationDefinitionListResponseSchema.safeParse({
      automations: [],
      workflowSummaries: [{
        workflowDefinitionId: 'builtin:keep-going',
        triggers: [{ kind: 'schedule', schedule: schedule.schedule, automationId: listDefinition.id, triggerId: schedule.id, enabled: true, nextRunAt: 100 }],
        nextRunAt: 100,
      }],
      nextCursor: null,
    }).success).toBe(true);
  });

  it('projects plural trigger identity while keeping private definitions detail-only', () => {
    const detail = {
      ...listDefinition,
      executionRecipe: recipe,
      triggers: [
        { ...schedule, triggerDefinitionEnvelope: null },
        { ...event, triggerDefinitionEnvelope: '{"t":"plain","v":{"source":"private"}}' },
        { ...lifecycle, triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, automationId: listDefinition.id, triggerId: AutomationTriggerIdSchema.parse(lifecycle.id),
            triggerRevision: lifecycle.revision, triggerKind: lifecycle.kind },
          definition: { kind: lifecycleInput.kind, subject: lifecycleInput.subject, events: lifecycleInput.events, policy: lifecycleInput.policy },
        })) },
      ],
    };
    expect(Api.AutomationDefinitionListItemSchema.parse(listDefinition)).toEqual(listDefinition);
    expect(Api.AutomationDefinitionListRequestSchema.parse({})).toEqual({
      limit: Api.AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS,
    });
    expect(Api.AutomationDefinitionListRequestSchema.safeParse({ cursor: 'not/a/cursor' }).success)
      .toBe(false);
    expect(Api.AutomationDefinitionListResponseSchema.parse({
      automations: [listDefinition],
      nextCursor: 'opaque-next-page',
    })).toMatchObject({ nextCursor: 'opaque-next-page' });
    expect(Api.AutomationDefinitionListResponseSchema.safeParse({
      automations: [listDefinition],
      nextCursor: 'not/a/cursor',
    }).success).toBe(false);
    expect(Api.AutomationDefinitionListResponseSchema.safeParse({
      automations: [listDefinition],
    }).success).toBe(false);
    expect(Api.AutomationDefinitionDetailSchema.parse(detail)).toMatchObject({
      id: detail.id,
      triggers: detail.triggers,
      executionRecipe: { templateVersion: 3 },
    });
    expect(Api.AutomationDefinitionListItemSchema.safeParse(detail).success).toBe(false);
    expect(Api.AutomationDefinitionListItemSchema.safeParse({
      ...listDefinition,
      trigger: schedule,
    }).success).toBe(false);
    const openedDetail = Api.AutomationDefinitionDetailSchema.parse({
      ...detail,
      executionRecipe: { ...recipe, assignmentMachineIds: ['machine-1'] },
    });
    expect(openedDetail.executionRecipe).toEqual(Api.AutomationDefinitionDetailSchema.parse(detail).executionRecipe);
    expect(openedDetail.executionRecipe).not.toHaveProperty('assignmentMachineIds');
  });

  it('owns stable exact-turn registration refusal codes', () => {
    for (const code of [
      'sourceSessionUnavailable',
      'sourceTurnNotCurrent',
      'sourceTurnUnavailable',
      'sourceTurnNotInProgress',
      'executionTargetInequalityUnproven',
      'sourceMatchesExecutionTarget',
    ]) {
      expect(Api.AutomationSessionLifecycleRegistrationErrorCodeSchema.parse(code)).toBe(code);
    }
    expect(Api.AutomationSessionLifecycleRegistrationErrorCodeSchema.safeParse(
      'watcherDisconnected',
    ).success).toBe(false);
  });

  it('requires nullable Event statuses and bounds current trigger-scoped status', () => {
    const status = {
      automationId: listDefinition.id,
      triggerId: event.id,
      triggerRevision: event.revision,
      eventRef: event.eventRef,
      sourceSelectorId: event.sourceSelectorId,
      reporterMaterializationRef: {
        machineId: 'machine-1', materializationId: 'materialization-1', pluginId: event.eventRef.pluginId,
      },
      reporterSourceCustody: { kind: "development", registeredRootId: 'generation-1' },
      state: 'attention' as const,
      code: 'historyGap' as const,
      lastObservedAt: timestamp,
      lastDispositionAt: timestamp,
      nextRetryAt: null,
      observedCount: 4,
      admittedCount: 3,
      skippedCount: 1,
      revision: 7,
    };
    const withStatus = { ...listDefinition, triggers: [{ ...event, sourceStatus: status }] };
    expect(Api.AutomationDefinitionListItemSchema.parse(withStatus)).toMatchObject({
      triggers: [{ sourceStatus: { triggerId: event.id, triggerRevision: event.revision } }],
    });
    const { sourceStatus: _sourceStatus, ...missingStatus } = event;
    expect(Api.AutomationDefinitionListItemSchema.safeParse({
      ...listDefinition,
      triggers: [missingStatus],
    }).success).toBe(false);
    const { sourceCatalogStatus: _catalogStatus, ...missingCatalogStatus } = event;
    expect(Api.AutomationDefinitionListItemSchema.safeParse({
      ...listDefinition,
      triggers: [missingCatalogStatus],
    }).success).toBe(false);
    expect(Api.AutomationDefinitionListItemSchema.safeParse({
      ...withStatus,
      triggers: [{ ...event, sourceStatus: { ...status, providerCursor: 'private' } }],
    }).success).toBe(false);
  });

  it('uses the sole immutable cause and keeps retired-trigger history Run-owned', () => {
    expect(Api.AutomationSessionLifecycleTriggerStatusSchema.safeParse({
      state: 'retired',
      runId: null,
    }).success).toBe(false);
    // Ordinary definition list/detail projections carry no trigger tombstone
    // census; immutable Runs remain the sole retired-trigger history owner.
    expect(Api.AutomationDefinitionListItemSchema.safeParse({
      ...listDefinition,
      retiredTriggers: [],
    }).success).toBe(false);
    expect(Api.AutomationDefinitionDetailSchema.safeParse({
      ...listDefinition,
      executionRecipe: recipe,
      triggers: [{ ...schedule, triggerDefinitionEnvelope: null }],
      retiredTriggers: [],
    }).success).toBe(false);
    expect(Api.AutomationV3RunListItemSchema.parse(run)).toEqual(run);
    expect(Api.AutomationV3RunListItemSchema.parse({
      ...run,
      triggerRetired: true,
    }).cause).toEqual(eventCause);
    expect(Api.AutomationV3RunListItemSchema.safeParse({
      ...run,
      triggerId: null,
      triggerRetired: true,
    }).success).toBe(false);
    expect(Api.AutomationV3RunListItemSchema.safeParse({ ...run, origin: eventCause }).success)
      .toBe(false);
    expect(Api.AutomationV3RunListItemSchema.safeParse({
      ...run,
      triggerId: 'different-trigger',
    }).success).toBe(false);
    expect(Api.AutomationV3RunListItemSchema.safeParse({
      ...run,
      cause: { kind: 'manual', invokedAt: timestamp },
    }).success).toBe(false);
    const detail = {
      ...run,
      triggerEvidenceEnvelope: '{"t":"plain","v":{"payload":"private"}}',
      executionInputEnvelope: '{"t":"plain","v":{"prompt":"private"}}',
      resultEnvelope: null,
      legacySummaryCiphertext: null,
      executionNativeRunId: null,
      executionNativeCallId: null,
      executionNativeSidechainId: null,
      events: [],
      errorDetailEnvelope: null,
    };
    expect(Api.AutomationV3RunDetailSchema.parse(detail)).toEqual(detail);
    expect(Api.AutomationV3RunDetailSchema.safeParse({
      ...detail,
      replyContextEnvelope: '{"opaque":"never disclose"}',
    }).success).toBe(false);
  });

  it('returns exact Workflow Run correspondence only for a workflow-v2 Run mutation', () => {
    const legacyResponse = { run };
    expect(Api.AutomationV3RunMutationResponseSchema.parse(legacyResponse))
      .toEqual(legacyResponse);

    const workflowResponse = {
      run,
      workflowRun: {
        recipeKind: 'workflow-v2' as const,
        workflowRunId: run.id,
      },
    };
    expect(Api.AutomationV3RunMutationResponseSchema.parse(workflowResponse))
      .toEqual(workflowResponse);
    expect(Api.AutomationV3RunMutationResponseSchema.safeParse({
      ...workflowResponse,
      workflowRun: { ...workflowResponse.workflowRun, workflowRunId: 'different-run' },
    }).success).toBe(false);
    expect(Api.AutomationV3RunMutationResponseSchema.safeParse({
      ...workflowResponse,
      workflowRun: { ...workflowResponse.workflowRun, recipeKind: 'legacy' },
    }).success).toBe(false);
  });

  it('keeps current cause on worker claims while isolating released V2 frozen-input origin', () => {
    const currentness = { mode: 'plain' as const, version: 10, contentKeyFingerprint: null };
    const cause = { kind: 'manual' as const, invokedAt: timestamp };
    const input = {
      kind: 'happier_automation_run_execution_input_v1' as const,
      targetType: 'new_session' as const,
      templateVersion: 1,
      templateCiphertext,
      origin: { kind: 'manual' as const, invokedAt: timestamp },
    };
    const claim = {
      run: {
        id: 'run-1', automationId: 'automation-1', attempt: 1, revision: 7, leaseExpiresAt: timestamp + 30_000,
        recipeKind: 'legacy' as const,
        executionInputEnvelope: JSON.stringify(input), triggerId: null, triggerRetired: false, cause,
      },
      automation: { id: 'automation-1', name: 'Daily summary', enabled: true },
      accountCurrentness: currentness,
    };
    expect(Api.AutomationRunExecutionInputV1Schema.parse(input)).toEqual(input);
    expect(Api.toAutomationRunExecutionInputV1Origin(cause)).toEqual(input.origin);
    expect(Api.toAutomationRunExecutionInputV1Origin({
      kind: 'trigger',
      triggerId: 'schedule-trigger',
      triggerRevision: 3,
      triggerKind: 'schedule',
      occurrenceKey,
      occurredAt: timestamp,
      evidence: { scheduledFor: timestamp },
    })).toEqual({ kind: 'scheduled', scheduledFor: timestamp });
    expect(Api.toAutomationRunExecutionInputV1Origin(eventCause)).toBeNull();
    expect(Api.AutomationRunExecutionInputV1Schema.safeParse({ ...input, cause }).success)
      .toBe(false);
    expect(Api.AutomationV3WorkerClaimResponseSchema.parse(claim)).toEqual(claim);
    const { leaseExpiresAt: _expiry, ...withoutExpiry } = claim.run;
    expect(Api.AutomationV3WorkerClaimResponseSchema.safeParse({ ...claim, run: withoutExpiry }).success).toBe(false);
    expect(Api.AutomationV3WorkerClaimResponseSchema.safeParse({ ...claim, run: { ...claim.run, leaseExpiresAt: null } }).success).toBe(false);
    const resumedWorkflow = { ...claim, run: { ...claim.run, recipeKind: 'workflow-v2',
      automationEvidenceEnvelope: null, workflowAcceptedSnapshotEnvelope: '{"t":"encrypted","c":"accepted"}' } };
    expect(Api.AutomationV3WorkerClaimResponseSchema.parse(resumedWorkflow)).toEqual(resumedWorkflow);
    const { workflowAcceptedSnapshotEnvelope: _acceptedEnvelope, ...receiptCorrespondence } = resumedWorkflow.run;
    const resumedReceipt = { ...receiptCorrespondence, executionInputEnvelope: null };
    expect(Api.AutomationV3WorkerClaimReceiptRunSchema.parse(resumedReceipt)).toEqual(resumedReceipt);
    expect(Api.AutomationV3WorkerClaimReceiptRunSchema.safeParse({ ...resumedReceipt,
      workflowAcceptedSnapshotEnvelope: resumedWorkflow.run.workflowAcceptedSnapshotEnvelope }).success).toBe(false);
    const previousRun = { runId: 'previous-run', checkpointEnvelope: '{"t":"plain","v":{}}' };
    expect(Api.AutomationV3WorkerClaimResponseSchema.parse({
      ...claim, run: { ...claim.run, lastSucceededRun: previousRun },
    })).toMatchObject({ run: { lastSucceededRun: previousRun } });
    const receiptRun = { ...claim.run, lastSucceededRun: { ...previousRun, checkpointEnvelope: null } };
    expect(Api.AutomationV3WorkerClaimReceiptRunSchema.parse(receiptRun)).toEqual(receiptRun);
    expect(Api.AutomationV3WorkerClaimReceiptRunSchema.safeParse({
      ...claim.run, lastSucceededRun: previousRun,
    }).success).toBe(false);
    const workflowReceiptRun = { ...receiptRun, recipeKind: 'workflow-v2', executionInputEnvelope: null };
    expect(Api.AutomationV3WorkerClaimReceiptRunSchema.safeParse(workflowReceiptRun).success).toBe(true);
    expect(Api.AutomationV3WorkerClaimResponseSchema.safeParse({ ...claim, run: workflowReceiptRun }).success).toBe(false);
    expect(Api.AutomationV3WorkerClaimResponseSchema.safeParse({ ...claim, run: receiptRun }).success).toBe(false);
    expect(Api.AutomationV3WorkerClaimResponseSchema.safeParse({
      ...claim,
      run: { ...claim.run, triggerId: 'trigger-for-manual-cause' },
    }).success).toBe(false);
    expect(Api.AutomationV3WorkerClaimResponseSchema.safeParse({
      ...claim,
      run: { ...claim.run, origin: cause },
    }).success).toBe(false);
  });

  it('keeps the saved check subject on manual Workflow claims and their receipts', () => {
    const run = {
      id: 'check-run', automationId: 'automation-1', attempt: 1, revision: 7, leaseExpiresAt: timestamp + 30_000,
      recipeKind: 'workflow-v2',
      executionInputEnvelope: '{"t":"plain","v":{}}',
      automationEvidenceEnvelope: null,
      triggerId: null,
      triggerRetired: false,
      cause: { kind: 'manual', invokedAt: timestamp },
      subject: { subjectKind: 'metricCheck', subjectKey: 'saved-check' },
    };
    expect(Api.AutomationV3WorkerClaimedRunSchema.parse(run)).toEqual(run);

    const receipt = { ...run, executionInputEnvelope: null };
    expect(Api.AutomationV3WorkerClaimReceiptRunSchema.parse(receipt)).toEqual(receipt);

    expect(Api.AutomationV3WorkerClaimedRunSchema.safeParse({
      ...run, subject: { subjectKind: 'metricCheck' },
    }).success).toBe(false);
    expect(Api.AutomationV3WorkerClaimedRunSchema.safeParse({
      ...run, cause: eventCause, triggerId: eventCause.triggerId,
    }).success).toBe(false);
    expect(Api.AutomationV3WorkerClaimReceiptRunSchema.safeParse({
      ...receipt, recipeKind: 'action-v1',
    }).success).toBe(false);
  });

  it('admits a direct Workflow claim without fabricating an Automation or cause', () => {
    const claim = {
      run: {
        id: 'run-direct',
        automationId: null,
        leaseExpiresAt: timestamp + 30_000,
        attempt: 1,
        revision: 2,
        recipeKind: 'workflow-v2' as const,
        origin: { kind: 'direct' as const, originSessionId: 'session-origin' },
        workflowAcceptedSnapshotEnvelope: '{"t":"encrypted","c":"opaque"}',
        triggerId: null,
        triggerRetired: false,
      },
      automation: null,
      accountCurrentness: { mode: 'e2ee' as const, version: 3, contentKeyFingerprint: 'fingerprint' },
    };
    expect(Api.AutomationV3WorkerClaimResponseSchema.parse(claim)).toEqual(claim);
    const { leaseExpiresAt: _expiry, ...withoutExpiry } = claim.run;
    expect(Api.AutomationV3WorkerClaimResponseSchema.safeParse({ ...claim, run: withoutExpiry }).success).toBe(false);
    expect(Api.AutomationV3WorkerClaimResponseSchema.safeParse({
      ...claim,
      automation: { id: 'fake', name: 'Fake', enabled: true },
    }).success).toBe(false);
  });

  it.each(['direct snapshot', 'Automation snapshot', 'previous checkpoint'] as const)(
    'transports an admitted %s above the Automation input ceiling', kind => {
      // A Workflow has already passed its own admission. Its claim sidecars
      // are not Automation execution inputs (fin2's blocked snapshot: 547,949 bytes).
      const envelope = JSON.stringify({ t: 'encrypted', c: 'e'.repeat(MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES + 1) });
      const common = { id: 'large-workflow', leaseExpiresAt: timestamp + 30_000, attempt: 1,
        revision: 1, recipeKind: 'workflow-v2' as const, triggerId: null, triggerRetired: false };
      const run = kind === 'direct snapshot'
        ? { ...common, automationId: null, origin: { kind: 'direct' as const },
          workflowAcceptedSnapshotEnvelope: envelope }
        : { ...common, automationId: 'automation-1',
          cause: { kind: 'manual' as const, invokedAt: timestamp },
          executionInputEnvelope: '{"t":"encrypted","c":"definition"}', automationEvidenceEnvelope: null,
          ...(kind === 'Automation snapshot' ? { workflowAcceptedSnapshotEnvelope: envelope }
            : { lastSucceededRun: { runId: 'previous-run', checkpointEnvelope: envelope } }) };
      const claim = { run, automation: kind === 'direct snapshot' ? null
        : { id: 'automation-1', name: 'Workflow', enabled: true },
        accountCurrentness: { mode: 'e2ee' as const, version: 3, contentKeyFingerprint: 'fingerprint' } };
      expect(Api.AutomationV3WorkerClaimResponseSchema.parse(claim)).toEqual(claim);
      // The existing Automation definition/evidence boundary still applies.
      if (run.automationId !== null) {
        expect(Api.AutomationV3WorkerClaimResponseSchema.safeParse({ ...claim,
          run: { ...run, executionInputEnvelope: envelope } }).success).toBe(false);
      }
    },
  );

  it('admits optional server-owned direct Run deadlines as closed canonical wake facts', () => {
    const response = { assignments: [], settings: { maxActiveRunsPerMachine: 4 } };
    expect(Api.AutomationV3WorkerAssignmentsResponseSchema.parse(response)).toEqual(response);
    for (const directRunClaimDeadlines of [[], [{ runId: 'retained-direct-run', nextClaimAt: timestamp }]]) {
      const projected = { ...response, directRunClaimDeadlines };
      expect(Api.AutomationV3WorkerAssignmentsResponseSchema.parse(projected)).toEqual(projected);
    }
    for (const deadline of [
      { runId: '', nextClaimAt: timestamp },
      { runId: 'retained-direct-run', nextClaimAt: -1 },
      { runId: 'retained-direct-run', nextClaimAt: timestamp + 0.5 },
      { runId: 'retained-direct-run', nextClaimAt: timestamp, machineId: 'another-machine' },
    ]) {
      expect(Api.AutomationV3WorkerAssignmentsResponseSchema.safeParse({
        ...response, directRunClaimDeadlines: [deadline],
      }).success).toBe(false);
    }
  });

  it('preserves settings, worker lifecycle, and history contracts', () => {
    const currentness = { mode: 'plain' as const, version: 10, contentKeyFingerprint: null };
    const settings = { maxActiveRunsPerMachine: 4, runRetention: 'thirtyDays' as const };
    const assignments = {
      settings: { maxActiveRunsPerMachine: 4 },
      assignments: [{ machineId: 'machine-1', automationId: listDefinition.id, nextClaimAt: timestamp }],
    };
    expect(Api.AutomationV3WorkerAssignmentsResponseSchema.parse(assignments)).toEqual(assignments);
    for (const legacyBackfillPending of [false, true] as const) {
      const flagged = { ...assignments, legacyBackfillPending };
      expect(Api.AutomationV3WorkerAssignmentsResponseSchema.parse(flagged)).toEqual(flagged);
    }
    for (const executionRecipeVersion of [2, null] as const) {
      const projected = { ...assignments, assignments: [{ ...assignments.assignments[0], executionRecipeVersion }] };
      expect(Api.AutomationV3WorkerAssignmentsResponseSchema.parse(projected)).toEqual(projected);
    }
    expect(Api.AutomationV3WorkerAssignmentsResponseSchema.safeParse({ ...assignments,
      assignments: [{ ...assignments.assignments[0], executionRecipeVersion: 1 }] }).success).toBe(false);
    expect(Api.AutomationV3SettingsSchema.parse(settings)).toEqual(settings);
    for (const update of [settings, { maxActiveRunsPerMachine: 2 }, { runRetention: 'keepForever' }]) {
      expect(Api.AutomationV3SettingsUpdateRequestSchema.parse(update)).toEqual(update);
    }
    for (const update of [{}, { runRetention: 'invented' }, { runRetention: 'keepForever', extra: true }]) {
      expect(Api.AutomationV3SettingsUpdateRequestSchema.safeParse(update).success).toBe(false);
    }
    expect(Api.DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE).toBe(4);
    expect(Api.DEFAULT_AUTOMATION_V3_RUN_RETENTION).toBe('thirtyDays');

    const start = { machineId: 'machine-1', attempt: 1, accountCurrentness: currentness };
    expect(Api.AutomationV3WorkerStartRequestSchema.parse(start)).toEqual(start);
    expect(Api.AutomationV3WorkerStartResponseSchema.parse({ run, accountCurrentness: currentness }))
      .toEqual({ run, accountCurrentness: currentness });
    expect(Api.AutomationV3WorkerSucceedRequestSchema.parse({
      ...start,
      producedSessionId: 'session-1',
      resultEnvelope: '{"t":"plain","v":{"text":"done"}}',
    })).toMatchObject({ producedSessionId: 'session-1' });
    expect(Api.AutomationV3WorkerFailRequestSchema.parse({
      ...start,
      errorCode: 'invalid_template',
    })).toMatchObject({ errorCode: 'invalid_template' });
    expect(Api.AutomationV3WorkerExecutionDispatchSettlementRequestSchema.parse({
      ...start,
      outcome: {
        kind: 'started', runId: 'native-run-1', callId: 'native-call-1',
        sidechainId: 'native-sidechain-1',
      },
    })).toMatchObject({ outcome: { kind: 'started' } });
    expect(Api.AutomationV3WorkerHeartbeatRequestSchema.safeParse(start).success).toBe(false);
    expect(Api.AutomationV3ClearRunHistoryResponseSchema.parse({ clearedRuns: 2 }))
      .toEqual({ clearedRuns: 2 });
    expect(Api.AutomationV3ClearRunHistoryResponseSchema.safeParse({ clearedRuns: -1 }).success)
      .toBe(false);
  });
});
