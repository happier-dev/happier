import { describe, expect, it } from 'vitest';

it('admits a source-owned native completion without a separate Event trigger', () => {
  const occurrence = { eventRef: { pluginId: 'happier.machine.services', localId: 'project-setup-finished' },
    sourceInstanceId: 'native-machine-source', occurrenceId: 'operation', occurredAt: 10,
    observationReceivedAt: 11, payload: {}, definitions: [], originRunId: 'origin-run' };
  expect(AutomationEventAdmitInputV1Schema.safeParse(occurrence).success).toBe(true);
  expect(AutomationEventAdmitInputV1Schema.parse(occurrence).originRunId).toBe('origin-run');
  const { sourceInstanceId: _source, ...unbound } = occurrence;
  expect(AutomationEventAdmitInputV1Schema.safeParse(unbound).success).toBe(false);
});
import { connectedAccountActionFormSelectionV1JsonSchema } from '../connect/connectedAccountPurposeBindings.js';
import { QualifiedConnectedAccountRefJsonSchema } from '../connect/qualifiedConnectedAccountPersistence.js';

import {
  admitAccountWritePolicy,
  readAccountScopedCiphertextKindByte,
  sealAccountScopedBlobCiphertext,
} from '../crypto/accountScopedCipher.js';
import {
  AutomationEventAdmitHostEvidenceV1Schema,
  AutomationEventAdmitInputV1Schema,
  AutomationEventActionHttpRequestSchemasV1,
  AutomationEventStoredDefinitionsReadHttpRequestV1Schema,
  AutomationEventSourceCatalogStatusV1Schema,
  AutomationEventFilterV1Schema,
  AutomationEventSourceStatusReportV1Schema,
  AutomationEventSourceStatusV1Schema,
  AutomationEventStoredDefinitionProjectionV1Schema,
  AutomationEventStoredDefinitionsReadResultV1Schema,
  AutomationEventSourcesListInputV1Schema,
  AutomationEventTriggerDefinitionStoredPayloadV1Schema,
  AutomationEventTriggerObservationTransportV1Schema,
  AutomationStoredContentEnvelopeV1Schema,
  AutomationConversationAdmitInputV1Schema,
  AutomationConversationAdmitResultV1Schema,
  AutomationConversationResultDeliveryV1Schema,
  AutomationConversationTargetVerifyInputV1Schema,
  AutomationIdV1Schema,
  AutomationResultDeliveryActionRefV1Schema,
  AutomationResultDeliveryInputV1JsonSchema,
  AutomationResultDeliveryInputV1Schema,
  AutomationResultDeliveryResultV1JsonSchema,
  AutomationResultDeliveryResultV1Schema,
  AutomationResultDeliverySourceV1JsonSchema,
  AutomationResultDeliverySourceV1Schema,
  AutomationRunResultV1JsonSchema,
  AutomationRunResultV1Schema,
  isAutomationConversationResultDeliveryOwnedByCallerV1,
  MAX_AUTOMATION_EVENT_PAYLOAD_UTF8_BYTES,
  MAX_AUTOMATION_SOURCE_RESOLUTION_INPUT_UTF8_BYTES,
  PluginEventAutomationHistoryGapResetActionInputV1JsonSchema,
  MAX_AUTOMATION_SOURCE_RETRY_AFTER_MS,
  PluginEventAutomationHistoryGapResetActionInputV1Schema,
  PluginEventAutomationHistoryGapResetActionResultV1Schema,
  PluginEventAutomationDeclarationV1Schema,
  evaluateAutomationEventFilterV1,
  isAutomationEventObservationFreshV1,
  isAutomationEventSourcesListPageProgressingV1,
  normalizeAutomationEventSourcesListSourceInstanceIdsV1,
  readAutomationEventFilterPolicyV1,
  readScmPullRequestReviewSetupSourceV1,
  validateAutomationEventFilterAgainstPayloadSchemaV1,
} from './automationEventV1.js';
import { compilePluginJsonSchema } from '../plugins/actions/jsonSchemaValidation.js';
import {
  AutomationEventAdmitItemResultV1Schema,
  AutomationEventSourceCatalogScopeKeyV1Schema,
  AutomationEventSourceCatalogScopeV1Schema,
  AutomationEventSourcesListResultV1Schema,
  automationEventSourceCatalogScopeKeyV1,
} from './automationActionSpecsV1.js';
import {
  buildAutomationPluginEventOccurrenceEvidenceV1,
  deriveAutomationOccurrenceKeyV1,
} from './automationOccurrenceV1.js';
import { GITHUB_EVENT_SETUP_ACTIONS_V1, GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1 } from './automationEventSetupResultV1.js';
import { PRIVATE_REPOSITORY_WORKFLOW_BINDING_V1 } from '../workflows/workflowDefinitionRefV1.js';
import * as AutomationResultDeliveryV1 from './automationResultDeliveryV1.js';
import type { PluginJsonSchemaV2 } from '../plugins/contributions/publicTypes.js';

const sourceSelectorId = '9d5af559-2c82-4c22-b6a0-ecabce38a631';
const triggerId = 'trigger-1';
const triggerRevision = 3;
const immutableGenerationId = 'github-immutable-generation-a';
const eventDeclarationRelease = {
  release: { pluginId: 'com.acme.github', version: '1.0.0' },
  archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
} as const;

describe('Automation event V1 contracts', () => {
  it('reexports the exact browser-safe result-delivery values from their canonical leaf', () => {
    expect(isAutomationConversationResultDeliveryOwnedByCallerV1).toBe(
      AutomationResultDeliveryV1.isAutomationConversationResultDeliveryOwnedByCallerV1,
    );
    expect(AutomationConversationAdmitInputV1Schema).toBe(
      AutomationResultDeliveryV1.AutomationConversationAdmitInputV1Schema,
    );
    expect(AutomationConversationAdmitResultV1Schema).toBe(
      AutomationResultDeliveryV1.AutomationConversationAdmitResultV1Schema,
    );
    expect(AutomationConversationAdmitResultV1Schema.parse({
      kind: 'blocked',
      reason: 'resultDeliveryUnsupported',
      checkpointSafe: false,
    })).toEqual({
      kind: 'blocked',
      reason: 'resultDeliveryUnsupported',
      checkpointSafe: false,
    });
    expect(AutomationConversationResultDeliveryV1Schema).toBe(
      AutomationResultDeliveryV1.AutomationConversationResultDeliveryV1Schema,
    );
    expect(AutomationResultDeliveryActionRefV1Schema).toBe(
      AutomationResultDeliveryV1.AutomationResultDeliveryActionRefV1Schema,
    );
    expect(AutomationResultDeliveryInputV1Schema).toBe(
      AutomationResultDeliveryV1.AutomationResultDeliveryInputV1Schema,
    );
    expect(AutomationResultDeliveryResultV1Schema).toBe(
      AutomationResultDeliveryV1.AutomationResultDeliveryResultV1Schema,
    );
    expect(AutomationResultDeliverySourceV1Schema).toBe(
      AutomationResultDeliveryV1.AutomationResultDeliverySourceV1Schema,
    );
    expect(AutomationRunResultV1Schema).toBe(AutomationResultDeliveryV1.AutomationRunResultV1Schema);
    expect(AutomationResultDeliveryInputV1JsonSchema).toBe(
      AutomationResultDeliveryV1.AutomationResultDeliveryInputV1JsonSchema,
    );
    expect(AutomationResultDeliveryResultV1JsonSchema).toBe(
      AutomationResultDeliveryV1.AutomationResultDeliveryResultV1JsonSchema,
    );
    expect(AutomationResultDeliverySourceV1JsonSchema).toBe(
      AutomationResultDeliveryV1.AutomationResultDeliverySourceV1JsonSchema,
    );
    expect(AutomationRunResultV1JsonSchema).toBe(
      AutomationResultDeliveryV1.AutomationRunResultV1JsonSchema,
    );
    expect(MAX_AUTOMATION_SOURCE_RESOLUTION_INPUT_UTF8_BYTES).toBe(
      AutomationResultDeliveryV1.MAX_AUTOMATION_SOURCE_RESOLUTION_INPUT_UTF8_BYTES,
    );
    expect(MAX_AUTOMATION_SOURCE_RETRY_AFTER_MS).toBe(
      AutomationResultDeliveryV1.MAX_AUTOMATION_SOURCE_RETRY_AFTER_MS,
    );
  });

  it('reports zero-assignment admission as retryable instead of retiring the definition', () => {
    expect(AutomationEventAdmitItemResultV1Schema.parse({
      kind: 'blocked',
      reason: 'noEnabledAssignment',
      checkpointSafe: false,
    })).toEqual({
      kind: 'blocked',
      reason: 'noEnabledAssignment',
      checkpointSafe: false,
    });
    expect(AutomationConversationAdmitResultV1Schema.parse({
      kind: 'blocked',
      reason: 'noEnabledAssignment',
      checkpointSafe: false,
    })).toEqual({
      kind: 'blocked',
      reason: 'noEnabledAssignment',
      checkpointSafe: false,
    });
  });

  it('keeps managed controller unavailability typed and retryable in Event admission', () => {
    expect(AutomationEventAdmitItemResultV1Schema.parse({
      kind: 'blocked', reason: 'controller_unavailable', checkpointSafe: false,
    })).toEqual({ kind: 'blocked', reason: 'controller_unavailable', checkpointSafe: false });
  });

  it('uses one exact bounded Automation identity without rewriting its bytes', () => {
    const atLimit = 'a'.repeat(256);

    expect(AutomationIdV1Schema.parse(atLimit)).toBe(atLimit);
    for (const invalid of ['', ' automation-1 ', 'automation-1\n', 'a'.repeat(257)]) {
      expect(AutomationIdV1Schema.safeParse(invalid).success, invalid).toBe(false);
      expect(AutomationConversationTargetVerifyInputV1Schema.safeParse({
        automationId: invalid,
      }).success, invalid).toBe(false);
    }
  });

  it('initializes portable materialization refs without loading Availability release facts', () => {
    expect(AutomationEventTriggerObservationTransportV1Schema.parse({
      kind: 'checkpointedPull',
      watcherMaterializationRef: {
        machineId: 'machine-a',
        materializationId: 'install-epoch-a',
        pluginId: 'com.acme.fixture',
      },
    })).toMatchObject({ kind: 'checkpointedPull' });
  });

  it('keeps the durable endpoint-routing source in the private stored definition payload', () => {
    expect(AutomationEventTriggerDefinitionStoredPayloadV1Schema.parse({
      v: 1,
      sourceInstanceId: 'repository-private-source',
      webhookRoutingSourceInstanceId: 'endpoint-routing-source',
      sourceConfig: { repositoryId: 42 },
      displayLabel: 'Repository 42',
      filter: null,
      maximumObservationAgeMs: null,
    })).toMatchObject({
      sourceInstanceId: 'repository-private-source',
      webhookRoutingSourceInstanceId: 'endpoint-routing-source',
    });
  });

  it('admits qualified plugin Action IDs alongside built-in Action IDs in completesActionIds', () => {
    const source = {
      sourceContractVersion: 1,
      supportedObservationTransports: ['checkpointedPull'],
      sourceConfigSchema: { type: 'object', additionalProperties: false },
      setupActionRef: { pluginId: 'com.acme.runner', localId: 'setup' },
    };
    const valid = [
      'scm.worktree.remove',
      'com.acme.runner/actions/run',
      'com.acme.runner/actions/health/http',
    ];
    expect(PluginEventAutomationDeclarationV1Schema.parse({
      v: 1,
      eligible: true,
      completesActionIds: valid,
      completionOutcome: 'succeeded',
      source,
    }).completesActionIds).toEqual(valid);

    for (const malformed of [
      'com.acme.runner/run',
      'com.acme.runner/actions/',
      'not-a-valid-action-id',
      'bad/actions/run',
    ]) {
      expect(PluginEventAutomationDeclarationV1Schema.safeParse({
        v: 1,
        eligible: true,
        completesActionIds: [malformed],
        completionOutcome: 'succeeded',
        source,
      }).success, malformed).toBe(false);
    }
  });

  it('admits declaration-owned observation-only authoring intent without execution inputs', () => {
    const source = { sourceContractVersion: 1, supportedObservationTransports: ['checkpointedPull'],
      sourceConfigSchema: { type: 'object', additionalProperties: false },
      setupActionRef: { pluginId: 'com.acme.health', localId: 'setup' },
      observationOnly: { kind: 'observationOnly' } };
    expect(PluginEventAutomationDeclarationV1Schema.parse({ v: 1, eligible: true, source }))
      .toMatchObject({ source: { observationOnly: { kind: 'observationOnly' } } });
    expect(PluginEventAutomationDeclarationV1Schema.safeParse({ v: 1, eligible: true,
      source: { ...source, observationOnly: { kind: 'execution' } } }).success).toBe(false);
  });

  it('keeps Event eligibility declarative and admits the canonical recovery Action for checkpointed pulls and durable pushes', () => {
    expect(PluginEventAutomationDeclarationV1Schema.parse({
      v: 1,
      eligible: true,
      source: {
        sourceContractVersion: 1,
        supportedObservationTransports: ['checkpointedPull'],
        sourceConfigSchema: { type: 'object', additionalProperties: false },
        setupActionRef: {
          pluginId: 'com.acme.github',
          localId: 'choose-repository',
        },
        historyGapResetActionRef: {
          pluginId: 'com.acme.github',
          localId: 'baseline-history-gap',
        },
      },
    })).toMatchObject({ eligible: true });

    expect(PluginEventAutomationDeclarationV1Schema.safeParse({
      v: 1,
      eligible: true,
      source: {
        sourceContractVersion: 1,
        supportedObservationTransports: ['durablePush'],
        sourceConfigSchema: { type: 'object' },
      },
    }).success).toBe(false);

    expect(PluginEventAutomationDeclarationV1Schema.safeParse({
      v: 1,
      eligible: true,
      source: {
        sourceContractVersion: 1,
        supportedObservationTransports: ['durablePush'],
        sourceConfigSchema: { type: 'object', additionalProperties: false },
        setupActionRef: { pluginId: 'com.acme.github', localId: 'choose-repository' },
        webhookContributionRef: {
          pluginId: 'com.acme.github',
          localId: 'repository-webhook',
        },
        historyGapResetActionRef: {
          pluginId: 'com.acme.github',
          localId: 'baseline-history-gap',
        },
      },
    }).success).toBe(true);
  });

  it('admits socket observations with optional source-declared history recovery', () => {
    expect(PluginEventAutomationDeclarationV1Schema.parse({
      v: 1,
      eligible: true,
      source: {
        sourceContractVersion: 1,
        supportedObservationTransports: ['socket'],
        sourceConfigSchema: { type: 'object', additionalProperties: false },
        setupActionRef: {
          pluginId: 'com.acme.chat',
          localId: 'choose-channel',
        },
      },
    })).toMatchObject({ eligible: true });

    expect(PluginEventAutomationDeclarationV1Schema.safeParse({
      v: 1,
      eligible: true,
      source: {
        sourceContractVersion: 1,
        supportedObservationTransports: ['socket'],
        sourceConfigSchema: { type: 'object', additionalProperties: false },
        setupActionRef: {
          pluginId: 'com.acme.chat',
          localId: 'choose-channel',
        },
        historyGapResetActionRef: {
          pluginId: 'com.acme.chat',
          localId: 'baseline-history-gap',
        },
      },
    }).success).toBe(true);

    const socketObservation = {
      kind: 'socket' as const,
      watcherMaterializationRef: {
        machineId: 'machine-1',
        pluginId: 'com.acme.chat',
        materializationId: 'chat-generation-1',
      },
    };
    expect(AutomationEventTriggerObservationTransportV1Schema.parse(socketObservation))
      .toEqual(socketObservation);
    expect(AutomationEventTriggerObservationTransportV1Schema.safeParse({
      kind: 'socket',
      watcherMaterializationRef: null,
    }).success).toBe(false);
  });

  it('admits an optional closed renderer chain only as setup Action input presentation', () => {
    const declaration = {
      v: 1,
      eligible: true,
      source: {
        sourceContractVersion: 1,
        supportedObservationTransports: ['checkpointedPull'],
        sourceConfigSchema: { type: 'object', additionalProperties: false },
        setupActionRef: {
          pluginId: 'com.acme.github',
          localId: 'choose-repository',
        },
        setupSurface: {
          renderer: 'repository-picker',
          fallbackRenderers: ['repository-picker-hosted'],
        },
      },
    } as const;

    expect(PluginEventAutomationDeclarationV1Schema.parse(declaration).source.setupSurface)
      .toEqual(declaration.source.setupSurface);
    expect(PluginEventAutomationDeclarationV1Schema.safeParse({
      ...declaration,
      source: {
        ...declaration.source,
        setupSurface: {
          ...declaration.source.setupSurface,
          targetedContribution: { pointId: 'forged' },
        },
      },
    }).success).toBe(false);
    expect(PluginEventAutomationDeclarationV1Schema.safeParse({
      ...declaration,
      source: {
        ...declaration.source,
        setupActionRef: undefined,
      },
    }).success).toBe(false);
  });

  it('requires every Automation-eligible Event to bind one setup Action', () => {
    expect(PluginEventAutomationDeclarationV1Schema.safeParse({
      v: 1,
      eligible: true,
      source: {
        sourceContractVersion: 1,
        supportedObservationTransports: ['checkpointedPull'],
        sourceConfigSchema: { type: 'object', additionalProperties: false },
      },
    }).success).toBe(false);
  });

  it('declares a history-gap recovery Account binding only through one exact source-config ref', () => {
    const qualifiedConnectedAccountRef = QualifiedConnectedAccountRefJsonSchema;
    const source = {
      sourceContractVersion: 1,
      supportedObservationTransports: ['checkpointedPull'],
      sourceConfigSchema: {
        type: 'object',
        additionalProperties: false,
        properties: { credentialRef: qualifiedConnectedAccountRef },
        required: ['credentialRef'],
      },
      setupActionRef: {
        pluginId: 'com.acme.github',
        localId: 'choose-repository',
      },
      historyGapResetActionRef: {
        pluginId: 'com.acme.github',
        localId: 'baseline-history-gap',
      },
      connectedAccountPurposeBindings: [{
        path: 'credentialRef',
        purpose: 'github-connected-account',
      }],
    } as const;

    expect(PluginEventAutomationDeclarationV1Schema.parse({
      v: 1,
      eligible: true,
      source,
    })).toMatchObject({ source: { connectedAccountPurposeBindings: source.connectedAccountPurposeBindings } });

    const retainedDeclaration = (teamSharesOnly: boolean) => ({
      v: 1,
      eligible: true,
      source: {
        ...source,
        sourceConfigSchema: {
          ...source.sourceConfigSchema,
          properties: { credentialRef: connectedAccountActionFormSelectionV1JsonSchema(
            teamSharesOnly ? { teamSharesOnly: true } : undefined,
          ) },
        },
      },
    });
    expect(PluginEventAutomationDeclarationV1Schema.safeParse(retainedDeclaration(true)).success).toBe(true);
    expect(PluginEventAutomationDeclarationV1Schema.safeParse(retainedDeclaration(false)).success).toBe(false);

    expect(PluginEventAutomationDeclarationV1Schema.safeParse({
      v: 1,
      eligible: true,
      source: {
        ...source,
        historyGapResetActionRef: undefined,
      },
    }).success).toBe(false);
    expect(PluginEventAutomationDeclarationV1Schema.safeParse({
      v: 1,
      eligible: true,
      source: {
        ...source,
        supportedObservationTransports: ['durablePush'],
        webhookContributionRef: { pluginId: 'com.acme.github', localId: 'issue-webhook' },
        historyGapResetActionRef: undefined,
      },
    }).success).toBe(true);
    expect(PluginEventAutomationDeclarationV1Schema.safeParse({
      v: 1,
      eligible: true,
      source: {
        ...source,
        connectedAccountPurposeBindings: [{
          path: 'missing',
          purpose: 'github-connected-account',
        }],
      },
    }).success).toBe(false);
  });

  it('keeps history-gap reset inputs and typed no-effect outcomes closed', () => {
    const input = {
      automationId: 'automation-1',
      triggerId,
      triggerRevision,
      sourceSelectorId,
    };

    expect(PluginEventAutomationHistoryGapResetActionInputV1Schema.parse(input)).toEqual(input);
    expect(PluginEventAutomationHistoryGapResetActionInputV1Schema.safeParse({
      ...input,
      providerCursor: 'must-not-be-user-input',
    }).success).toBe(false);
    expect(PluginEventAutomationHistoryGapResetActionResultV1Schema.parse({ kind: 'baselined' }))
      .toEqual({ kind: 'baselined' });
    expect(PluginEventAutomationHistoryGapResetActionResultV1Schema.parse({ kind: 'noHistoryGap' }))
      .toEqual({ kind: 'noHistoryGap' });
    expect(PluginEventAutomationHistoryGapResetActionResultV1Schema.parse({ kind: 'stale' }))
      .toEqual({ kind: 'stale' });
    expect(PluginEventAutomationHistoryGapResetActionResultV1Schema.safeParse({
      kind: 'baselined',
      cursor: 'must-not-leak',
    }).success).toBe(false);
  });

  it('admits the same history-gap reset input through its executable and declared Action schemas', () => {
    const validateDeclaredInput = compilePluginJsonSchema(
      PluginEventAutomationHistoryGapResetActionInputV1JsonSchema,
    );
    const valid = {
      automationId: 'automation-1',
      triggerId,
      triggerRevision,
      sourceSelectorId,
    };
    const oversizedTrigger = { ...valid, triggerId: 'x'.repeat(192) };
    const maximumAstralTrigger = { ...valid, triggerId: '😀'.repeat(191) };
    const oversizedAstralTrigger = { ...valid, triggerId: '😀'.repeat(192) };
    const paddedTrigger = { ...valid, triggerId: ' trigger-1 ' };

    expect(validateDeclaredInput(valid)).toBe(true);
    expect(validateDeclaredInput(oversizedTrigger)).toBe(false);
    expect(validateDeclaredInput(maximumAstralTrigger)).toBe(true);
    expect(PluginEventAutomationHistoryGapResetActionInputV1Schema.safeParse(maximumAstralTrigger).success)
      .toBe(true);
    expect(validateDeclaredInput(oversizedAstralTrigger)).toBe(false);
    expect(PluginEventAutomationHistoryGapResetActionInputV1Schema.safeParse(oversizedAstralTrigger).success)
      .toBe(false);
    expect(validateDeclaredInput(paddedTrigger)).toBe(false);
    expect(PluginEventAutomationHistoryGapResetActionInputV1Schema.safeParse(paddedTrigger).success)
      .toBe(false);
  });

  it.each(['repo:.happier/workflows/suite.yaml', PRIVATE_REPOSITORY_WORKFLOW_BINDING_V1])(
    'admits active and explicitly selected merged pull requests for repository binding %s', workflowBinding => {
    const filter = AutomationEventFilterV1Schema.parse({ v: 1, all: [
      { op: 'eq', field: '/pullRequest/baseRef', value: 'main' },
      { op: 'eq', field: '/pullRequest/headRef', value: 'topic' },
    ] });
    const payload = (action: string, headRef = 'topic') => ({ pullRequest: { action, baseRef: 'main', headRef } });
    const eventRef = { pluginId: GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId, localId: GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1 };
    const policy = readAutomationEventFilterPolicyV1(workflowBinding, eventRef);
    const ordinaryPolicy = readAutomationEventFilterPolicyV1(null, eventRef);
    for (const action of ['opened', 'reopened', 'synchronize']) {
      expect(evaluateAutomationEventFilterV1(filter, payload(action), policy)).toBe(true);
    }
    for (const action of ['closed', 'merged', 'edited']) {
      expect(evaluateAutomationEventFilterV1(filter, payload(action), policy)).toBe(false);
      expect(evaluateAutomationEventFilterV1(null, payload(action), ordinaryPolicy)).toBe(true);
    }
    expect(evaluateAutomationEventFilterV1(filter, payload('reopened', 'other'), policy)).toBe(false);

    const mergeOnly = AutomationEventFilterV1Schema.parse({ v: 1, all: [
      ...filter.all,
      { op: 'eq', field: '/pullRequest/action', value: 'merged' },
    ] });
    const updatesAndMerges = AutomationEventFilterV1Schema.parse({ v: 1, all: [
      ...filter.all,
      { op: 'in', field: '/pullRequest/action', values: ['synchronize', 'merged', 'closed'] },
    ] });
    expect(evaluateAutomationEventFilterV1(mergeOnly, payload('merged'), policy)).toBe(true);
    expect(evaluateAutomationEventFilterV1(updatesAndMerges, payload('merged'), policy)).toBe(true);
    expect(evaluateAutomationEventFilterV1(updatesAndMerges, payload('merged', 'other'), policy)).toBe(false);
    expect(evaluateAutomationEventFilterV1(updatesAndMerges, payload('closed'), policy)).toBe(false);
    expect(evaluateAutomationEventFilterV1(null, payload('merged'), policy)).toBe(false);
  });

  it('uses the one bounded filter grammar and evaluates absent/mismatched fields without coercion', () => {
    const filter = AutomationEventFilterV1Schema.parse({
      v: 1,
      all: [
        { op: 'eq', field: '/repository/id', value: 42 },
        { op: 'in', field: '/action', values: ['opened', 'reopened'] },
      ],
    });

    expect(evaluateAutomationEventFilterV1(filter, {
      repository: { id: 42 },
      action: 'opened',
    })).toBe(true);
    expect(evaluateAutomationEventFilterV1(filter, {
      repository: { id: '42' },
      action: 'opened',
    })).toBe(false);
    expect(evaluateAutomationEventFilterV1(filter, {
      repository: {},
      action: 'opened',
    })).toBe(false);
    expect(AutomationEventFilterV1Schema.safeParse({ v: 1, all: [] }).success)
      .toBe(false);
  });

  it('round-trips an exact Folder Watch filename filter and selects only that spelling', () => {
    const decomposed = 'cafe\u0301.pdf';
    const composed = 'caf\u00e9.pdf';
    const stored = JSON.stringify({
      v: 1,
      sourceInstanceId: 'folder:inbox',
      sourceConfig: { v: 1, machineId: 'machine-1', directoryPath: '/work/inbox' },
      displayLabel: 'Inbox',
      filter: { v: 1, all: [{ op: 'eq', field: '/relativePath', value: decomposed }] },
      maximumObservationAgeMs: null,
    });
    const definition = AutomationEventTriggerDefinitionStoredPayloadV1Schema.parse(JSON.parse(stored));
    expect(definition.filter?.all).toEqual([{ op: 'eq', field: '/relativePath', value: decomposed }]);
    const arrivals = [composed, decomposed].map(relativePath => ({
      relativePath, sizeBytes: 42, arrivedAt: 10, sourceInstanceId: definition.sourceInstanceId,
    }));
    expect(arrivals.filter(payload => evaluateAutomationEventFilterV1(definition.filter, payload)))
      .toEqual([arrivals[1]]);
  });

  it('admits declared array membership with the item schema and matches exact members', () => {
    const payloadSchema: PluginJsonSchemaV2 = {
      type: 'object',
      properties: {
        labels: { type: 'array', items: { type: 'string' } },
        title: { type: 'string' },
      },
    };
    const contains = (field: string, value: string | number) => AutomationEventFilterV1Schema.parse({
      v: 1, all: [{ op: 'contains', field, value }],
    });
    const filter = contains('/labels', 'agent-ok');
    expect(validateAutomationEventFilterAgainstPayloadSchemaV1({ filter, payloadSchema })).toEqual({ kind: 'valid' });
    expect(validateAutomationEventFilterAgainstPayloadSchemaV1({ filter: contains('/labels', 42), payloadSchema }))
      .toMatchObject({ kind: 'invalid', issue: { code: 'value_incompatible' } });
    expect(validateAutomationEventFilterAgainstPayloadSchemaV1({ filter: contains('/title', 'agent-ok'), payloadSchema }))
      .toMatchObject({ kind: 'invalid', issue: { code: 'field_not_scalar' } });
    expect(evaluateAutomationEventFilterV1(filter, { labels: ['help wanted', 'agent-ok'] })).toBe(true);
    expect(evaluateAutomationEventFilterV1(filter, { labels: ['agent-ok-later'] })).toBe(false);
    expect(evaluateAutomationEventFilterV1(filter, { labels: 'agent-ok' })).toBe(false);
    expect(evaluateAutomationEventFilterV1(filter, {})).toBe(false);
  });

  it.each([
    { op: 'gt', below: false, equal: false, above: true },
    { op: 'gte', below: false, equal: true, above: true },
    { op: 'lt', below: true, equal: false, above: false },
    { op: 'lte', below: true, equal: true, above: false },
  ] as const)('evaluates $op numbers and exact decimal counters before admission', ({ op, below, equal, above }) => {
    const filter = (value: number | string) => AutomationEventFilterV1Schema.parse({
      v: 1, all: [{ op, field: '/counter', value }],
    });
    const numeric = filter(10);
    expect(evaluateAutomationEventFilterV1(numeric, { counter: 9 })).toBe(below);
    expect(evaluateAutomationEventFilterV1(numeric, { counter: 10 })).toBe(equal);
    expect(evaluateAutomationEventFilterV1(numeric, { counter: 11 })).toBe(above);
    const decimal = filter('10');
    expect(evaluateAutomationEventFilterV1(decimal, { counter: '2' })).toBe(below);
    expect(evaluateAutomationEventFilterV1(decimal, { counter: '10.0' })).toBe(equal);
    expect(evaluateAutomationEventFilterV1(decimal, { counter: '11' })).toBe(above);
    const exact = filter('9007199254740993.000000000000000002');
    expect(evaluateAutomationEventFilterV1(exact, { counter: '9007199254740993.000000000000000001' })).toBe(below);
    expect(evaluateAutomationEventFilterV1(exact, { counter: '09007199254740993.0000000000000000020' })).toBe(equal);
    expect(evaluateAutomationEventFilterV1(exact, { counter: '9007199254740993.000000000000000003' })).toBe(above);
    const signed = filter('-1.2');
    expect(evaluateAutomationEventFilterV1(signed, { counter: '-1.21' })).toBe(below);
    expect(evaluateAutomationEventFilterV1(signed, { counter: '-12e-1' })).toBe(equal);
    expect(evaluateAutomationEventFilterV1(signed, { counter: '-1.19' })).toBe(above);
    const zero = filter('0.000');
    expect(evaluateAutomationEventFilterV1(zero, { counter: '-0.01' })).toBe(below);
    expect(evaluateAutomationEventFilterV1(zero, { counter: '-0' })).toBe(equal);
    expect(evaluateAutomationEventFilterV1(zero, { counter: '0.01' })).toBe(above);
    // Exponent size never causes a huge scale allocation or Number rounding.
    expect(evaluateAutomationEventFilterV1(filter('1e99999999999999999999'), {
      counter: '2e99999999999999999999',
    })).toBe(above);
    for (const counter of [undefined, null, false, {}, 'NaN', 'Infinity', '0x10', ' 10 ', 'ten']) {
      expect(evaluateAutomationEventFilterV1(numeric, { counter })).toBe(false);
      expect(evaluateAutomationEventFilterV1(exact, { counter })).toBe(false);
    }
    expect(evaluateAutomationEventFilterV1(numeric, { counter: '10' })).toBe(false);
    expect(evaluateAutomationEventFilterV1(filter('10'), { counter: 10 })).toBe(false);
    expect(validateAutomationEventFilterAgainstPayloadSchemaV1({ filter: numeric,
      payloadSchema: { type: 'object', properties: { counter: { type: 'number' } } },
    })).toEqual({ kind: 'valid' });
    expect(validateAutomationEventFilterAgainstPayloadSchemaV1({ filter: exact,
      payloadSchema: { type: 'object', properties: { counter: { type: 'string' } } },
    })).toEqual({ kind: 'valid' });
  });

  it('bounds Event observation freshness by staleness alone, so a source clock that leads this host still admits', () => {
    const occurredAt = 1_700_000_000_000;

    expect(isAutomationEventObservationFreshV1({
      occurredAt,
      observationReceivedAt: occurredAt + 60_000,
      maximumObservationAgeMs: 60_000,
    })).toBe(true);
    expect(isAutomationEventObservationFreshV1({
      occurredAt,
      observationReceivedAt: occurredAt + 60_001,
      maximumObservationAgeMs: 60_000,
    })).toBe(false);
    // A source clock ahead of ours makes the occurrence newer than local time,
    // never staler; skipping it would drop an occurrence that is in fact fresh.
    expect(isAutomationEventObservationFreshV1({
      occurredAt,
      observationReceivedAt: occurredAt - 86_400_000,
      maximumObservationAgeMs: 0,
    })).toBe(true);
    expect(isAutomationEventObservationFreshV1({
      occurredAt,
      observationReceivedAt: occurredAt + 86_400_000,
      maximumObservationAgeMs: null,
    })).toBe(true);
  });

  it('validates bounded Event filter paths and scalar operands against the declared payload schema', () => {
    const payloadSchema: PluginJsonSchemaV2 = {
      oneOf: [{
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: { const: 'push' },
          repository: {
            type: 'object',
            additionalProperties: false,
            properties: { id: { type: 'integer', minimum: 1 } },
            required: ['id'],
          },
        },
        required: ['kind', 'repository'],
      }, {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: { const: 'issueOpened' },
          repository: {
            type: 'object',
            additionalProperties: false,
            properties: { id: { type: 'integer', minimum: 1 } },
            required: ['id'],
          },
          issue: {
            type: 'object',
            additionalProperties: false,
            properties: { number: { type: 'integer', minimum: 1 } },
            required: ['number'],
          },
        },
        required: ['kind', 'repository', 'issue'],
      }],
    };

    expect(validateAutomationEventFilterAgainstPayloadSchemaV1({
      payloadSchema,
      filter: AutomationEventFilterV1Schema.parse({
        v: 1,
        all: [
          { op: 'eq', field: '/repository/id', value: 42 },
          { op: 'in', field: '/kind', values: ['push', 'issueOpened'] },
        ],
      }),
    })).toEqual({ kind: 'valid' });

    expect(validateAutomationEventFilterAgainstPayloadSchemaV1({
      payloadSchema,
      filter: AutomationEventFilterV1Schema.parse({
        v: 1,
        all: [{ op: 'eq', field: '/repository/unknown', value: 'missing' }],
      }),
    })).toEqual({
      kind: 'invalid',
      issue: {
        code: 'field_not_declared',
        clauseIndex: 0,
        field: '/repository/unknown',
      },
    });

    expect(validateAutomationEventFilterAgainstPayloadSchemaV1({
      payloadSchema,
      filter: AutomationEventFilterV1Schema.parse({
        v: 1,
        all: [{ op: 'eq', field: '/repository', value: 'not-a-leaf' }],
      }),
    })).toEqual({
      kind: 'invalid',
      issue: {
        code: 'field_not_scalar',
        clauseIndex: 0,
        field: '/repository',
      },
    });

    expect(validateAutomationEventFilterAgainstPayloadSchemaV1({
      payloadSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          labels: { type: 'array', items: { type: 'string' } },
        },
      },
      filter: AutomationEventFilterV1Schema.parse({
        v: 1,
        all: [{ op: 'eq', field: '/labels/0', value: 'bug' }],
      }),
    })).toEqual({
      kind: 'invalid',
      issue: {
        code: 'field_not_declared',
        clauseIndex: 0,
        field: '/labels/0',
      },
    });

    expect(validateAutomationEventFilterAgainstPayloadSchemaV1({
      payloadSchema,
      filter: AutomationEventFilterV1Schema.parse({
        v: 1,
        all: [{ op: 'eq', field: '/repository/id', value: '42' }],
      }),
    })).toEqual({
      kind: 'invalid',
      issue: {
        code: 'value_incompatible',
        clauseIndex: 0,
        field: '/repository/id',
        valueIndex: 0,
      },
    });

    expect(validateAutomationEventFilterAgainstPayloadSchemaV1({
      payloadSchema: null,
      filter: null,
    })).toEqual({
      kind: 'invalid',
      issue: { code: 'payload_schema_missing' },
    });
  });

  it('bounds plugin admission input and keeps source-list cursors host-shaped', () => {
    expect(AutomationEventAdmitInputV1Schema.safeParse({
      eventRef: { pluginId: 'com.acme.github', localId: 'pull-request-opened' },
      occurrenceId: 'event-1',
      occurredAt: 1,
      observationReceivedAt: 2,
      payload: 'x'.repeat(MAX_AUTOMATION_EVENT_PAYLOAD_UTF8_BYTES + 1),
      definitions: [{
        automationId: 'automation-1',
        triggerId,
        triggerRevision,
        sourceSelectorId,
      }],
    }).success).toBe(false);
    expect(AutomationEventSourcesListInputV1Schema.safeParse({
      transport: { kind: 'checkpointedPull' },
      cursor: 'not a host cursor!',
    }).success).toBe(false);
  });

  it('accepts the signed catalog revision maximum and rejects its next decimal value', () => {
    expect(AutomationEventSourcesListInputV1Schema.safeParse({
      transport: { kind: 'checkpointedPull' },
      knownRevision: '9223372036854775807',
    }).success).toBe(true);
    expect(AutomationEventSourcesListInputV1Schema.safeParse({
      transport: { kind: 'checkpointedPull' },
      knownRevision: '9223372036854775808',
    }).success).toBe(false);
  });

  it('looks up an exact socket watcher definition without expanding it into a catalog read', () => {
    const definition = { automationId: 'automation-1', triggerId, triggerRevision, sourceSelectorId };
    expect(AutomationEventSourcesListInputV1Schema.safeParse({
      transport: { kind: 'socket' },
      definition,
    }).success).toBe(true);
    expect(AutomationEventSourcesListInputV1Schema.safeParse({
      transport: { kind: 'socket' },
      definition,
      cursor: 'a'.repeat(43),
    }).success).toBe(false);
    expect(AutomationEventSourcesListInputV1Schema.safeParse({
      transport: { kind: 'durablePush' },
      definition,
    }).success).toBe(false);
  });

  it('keeps durable-push list transport bare while catalog status scopes name their endpoint', () => {
    const endpointId = 'wh_ep_AAECAwQFBgcICQoLDA0ODw';
    expect(AutomationEventSourcesListInputV1Schema.safeParse({
      transport: { kind: 'durablePush' },
    }).success).toBe(true);
    expect(AutomationEventSourcesListInputV1Schema.safeParse({
      transport: { kind: 'durablePush', webhookEndpointId: endpointId },
    }).success).toBe(false);
    expect(AutomationEventSourceStatusReportV1Schema.safeParse({
      kind: 'catalogReconciliation',
      scope: { kind: 'durablePush', webhookEndpointId: endpointId },
      observedRevision: '7',
      adoptedRevision: '7',
      state: 'current',
      scanStartedAt: 1_723_247_200_000,
      nextRetryAt: null,
    }).success).toBe(true);
  });

  it('permits checkpoint retirement classification only as one bounded revision-confirming pull read', () => {
    const candidate = {
      automationId: 'automation-1',
      triggerId,
      triggerRevision,
      eventRef: { pluginId: 'com.acme.github', localId: 'pull-request-opened' },
      sourceSelectorId,
      sourceContractVersion: 1,
    } as const;

    expect(AutomationEventSourcesListInputV1Schema.safeParse({
      transport: { kind: 'checkpointedPull' },
      knownRevision: '7',
      checkpointRetirementCandidates: [candidate],
    }).success).toBe(true);
    expect(AutomationEventSourcesListInputV1Schema.safeParse({
      transport: { kind: 'checkpointedPull' },
      checkpointRetirementCandidates: [candidate],
    }).success).toBe(false);
    expect(AutomationEventSourcesListInputV1Schema.safeParse({
      transport: { kind: 'durablePush' },
      knownRevision: '7',
      checkpointRetirementCandidates: [candidate],
    }).success).toBe(false);
    expect(AutomationEventSourcesListInputV1Schema.safeParse({
      transport: { kind: 'checkpointedPull' },
      cursor: 'a'.repeat(43),
      knownRevision: '7',
      checkpointRetirementCandidates: [candidate],
    }).success).toBe(false);
    expect(AutomationEventSourcesListInputV1Schema.safeParse({
      transport: { kind: 'checkpointedPull' },
      knownRevision: '7',
      checkpointRetirementCandidates: [candidate, candidate],
    }).success).toBe(false);
    expect(AutomationEventSourcesListResultV1Schema.safeParse({
      kind: 'unchanged',
      revision: '7',
      checkpointRetirements: [candidate],
    }).success).toBe(true);
    expect(AutomationEventSourcesListResultV1Schema.safeParse({
      kind: 'page',
      revision: '7',
      definitions: [],
      nextCursor: null,
      checkpointRetirements: [],
    }).success).toBe(false);
    expect(isAutomationEventSourcesListPageProgressingV1({
      kind: 'page',
      definitions: [],
      nextCursor: 'page-2',
    })).toBe(false);
    expect(isAutomationEventSourcesListPageProgressingV1({
      kind: 'page',
      definitions: [],
      nextCursor: null,
    })).toBe(true);
  });

  it('supports bounded exact multi-source filtering while keeping single-source callers valid', () => {
    const eventRef = { pluginId: 'com.acme.database', localId: 'finding-observed' };
    expect(AutomationEventSourcesListInputV1Schema.safeParse({
      transport: { kind: 'checkpointedPull' },
      source: { eventRef, sourceInstanceId: 'machine-wide', sourceContractVersion: 2 },
    }).success).toBe(true);
    const multi = AutomationEventSourcesListInputV1Schema.parse({
      transport: { kind: 'checkpointedPull' },
      source: { eventRef, sourceInstanceIds: ['machine-wide', 'database-exact', 'machine-wide'], sourceContractVersion: 2 },
    });
    expect(normalizeAutomationEventSourcesListSourceInstanceIdsV1(multi.source!)).toEqual([
      'machine-wide',
      'database-exact',
    ]);
    const combined = AutomationEventSourcesListInputV1Schema.parse({
      transport: { kind: 'checkpointedPull' },
      source: {
        eventRef,
        sourceInstanceId: 'machine-wide',
        sourceInstanceIds: ['database-exact', 'machine-wide'],
        sourceContractVersion: 2,
      },
    });
    expect(normalizeAutomationEventSourcesListSourceInstanceIdsV1(combined.source!)).toEqual([
      'machine-wide',
      'database-exact',
    ]);
    expect(AutomationEventSourcesListInputV1Schema.safeParse({
      transport: { kind: 'checkpointedPull' },
      source: { eventRef, sourceContractVersion: 2 },
    }).success).toBe(false);
    expect(AutomationEventSourcesListInputV1Schema.safeParse({
      transport: { kind: 'checkpointedPull' },
      source: { eventRef, sourceInstanceIds: [], sourceContractVersion: 2 },
    }).success).toBe(false);
    expect(AutomationEventSourcesListInputV1Schema.safeParse({
      transport: { kind: 'checkpointedPull' },
      source: {
        eventRef,
        sourceInstanceIds: Array.from({ length: 501 }, (_, index) => `source-${index}`),
        sourceContractVersion: 2,
      },
    }).success).toBe(false);
  });

  it('keeps the exact-machine stored-definition hop strict and envelope-only', () => {
    const storedDefinition = {
      automationId: 'automation-1',
      triggerId,
      triggerRevision,
      eventRef: { pluginId: 'com.acme.github', localId: 'pull-request-opened' },
      sourceSelectorId,
      sourceContractVersion: 1,
      observationTransport: {
        kind: 'checkpointedPull',
        watcherMaterializationRef: {
          machineId: 'machine-1',
          materializationId: 'materialization-1',
          pluginId: 'com.acme.github',
        },
      },
      storedDefinitionEnvelope: {
        t: 'plain',
        v: {
          v: 1,
          sourceInstanceId: 'repository-1',
          sourceConfig: { repositoryId: 42 },
          displayLabel: 'Repository 42',
          filter: null,
          maximumObservationAgeMs: null,
        },
      },
      payloadSchema: { type: 'object', additionalProperties: false },
    } as const;

    expect(AutomationEventStoredDefinitionProjectionV1Schema.safeParse(storedDefinition).success).toBe(true);
    expect(AutomationEventStoredDefinitionProjectionV1Schema.safeParse({
      ...storedDefinition,
      sourceInstanceId: 'server-readable-source-id',
    }).success).toBe(false);
    expect(AutomationEventStoredDefinitionProjectionV1Schema.safeParse({
      ...storedDefinition,
      accountCurrentness: { mode: 'e2ee', version: 1, contentKeyFingerprint: 'forbidden' },
    }).success).toBe(false);

    const page = {
      kind: 'page',
      revision: '7',
      eventDeclarationRelease,
      definitions: [storedDefinition],
      nextCursor: null,
    } as const;
    expect(AutomationEventStoredDefinitionsReadResultV1Schema.safeParse(page).success).toBe(true);
    const { eventDeclarationRelease: _eventDeclarationRelease, ...pageWithoutRelease } = page;
    expect(AutomationEventStoredDefinitionsReadResultV1Schema.safeParse(pageWithoutRelease).success).toBe(false);
    expect(AutomationEventStoredDefinitionsReadResultV1Schema.safeParse({
      ...page,
      scope: 'a'.repeat(43),
    }).success).toBe(true);
    expect(AutomationEventStoredDefinitionsReadResultV1Schema.safeParse({
      ...page,
      scope: 'not-an-opaque-scope',
    }).success).toBe(false);
    expect(AutomationEventStoredDefinitionsReadResultV1Schema.safeParse({
      ...page,
      definitions: [{
        ...storedDefinition,
        sourceConfig: { repositoryId: 42 },
      }],
    }).success).toBe(false);
    expect(AutomationEventStoredDefinitionsReadResultV1Schema.safeParse({
      ...page,
      definitions: [{
        ...storedDefinition,
        eventRef: { pluginId: 'com.acme.other', localId: 'pull-request-opened' },
      }],
    }).success).toBe(false);
    expect(AutomationEventStoredDefinitionsReadResultV1Schema.safeParse({
      ...page,
      caller: {
        pluginId: 'com.acme.github',
        immutableGenerationId,
        materialization: storedDefinition.observationTransport.watcherMaterializationRef,
      },
    }).success).toBe(false);
  });

  it('frames Event Actions with strict host-stamped caller provenance and no target authority', () => {
    const request = AutomationEventActionHttpRequestSchemasV1['automation.event.sources.list'].parse({
      v: 1,
      caller: {
        pluginId: 'com.acme.github',
        contributionLocalId: 'repository-events',
        materialization: {
          machineId: 'machine-1',
          materializationId: 'materialization-1',
          pluginId: 'com.acme.github',
        },
        occurrenceId: 'github-occurrence-a',
        sourceCustody: { kind: 'development', registeredRootId: 'github-root-a' },
      },
      input: { transport: { kind: 'checkpointedPull' } },
    });

    expect(request).toMatchObject({
      caller: {
        pluginId: 'com.acme.github',
        materialization: {
          machineId: 'machine-1',
          materializationId: 'materialization-1',
          pluginId: 'com.acme.github',
        },
        occurrenceId: 'github-occurrence-a',
        sourceCustody: { kind: 'development', registeredRootId: 'github-root-a' },
      },
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500 },
    });
    expect(AutomationEventActionHttpRequestSchemasV1['automation.event.sources.list'].safeParse({
      ...request,
      caller: { ...request.caller, accountId: 'caller-controlled-account' },
    }).success).toBe(false);
    const { occurrenceId: _occurrence, ...unstampedCaller } = request.caller;
    expect(AutomationEventActionHttpRequestSchemasV1['automation.event.sources.list'].safeParse({
      ...request,
      caller: unstampedCaller,
    }).success).toBe(false);
    expect(AutomationEventActionHttpRequestSchemasV1['automation.event.sources.list'].safeParse({
      ...request,
      caller: {
        ...request.caller,
        materialization: {
          ...request.caller.materialization,
          pluginId: 'com.acme.other',
        },
      },
    }).success).toBe(false);
    expect(AutomationEventActionHttpRequestSchemasV1['automation.event.admit'].safeParse({
      v: 1,
      caller: request.caller,
      input: {
        eventRef: { pluginId: 'com.acme.github', localId: 'pull-request-opened' },
        occurrenceId: 'delivery-1',
        occurredAt: 1,
        observationReceivedAt: 2,
        payload: { action: 'opened' },
        definitions: [{ automationId: 'automation-1', triggerId, triggerRevision, sourceSelectorId }],
        webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
      },
    }).success).toBe(false);
  });

  it('frames the private stored-definition read as an exact host caller, not an Action payload', () => {
    const webhookInvocationReference = {
      v: 1,
      deliveryId: 'delivery-1',
      endpoint: {
        webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        revision: 3,
        webhookContribution: { pluginId: 'com.acme.github', localId: 'repository-events' },
        handlerActionLocalId: 'receive-repository-events',
        sourceInstanceId: 'repository-routing-source',
      },
      target: {
        materialization: {
          machineId: 'machine-1',
          materializationId: 'materialization-1',
          pluginId: 'com.acme.github',
        },
        machineInstallationId: 'installation-1',
      },
      lease: { leaseId: 'wh_lease_AAECAwQFBgcICQoLDA0ODw', revision: 5 },
    } as const;
    const request = AutomationEventStoredDefinitionsReadHttpRequestV1Schema.parse({
      v: 1,
      caller: {
        pluginId: 'com.acme.github',
        occurrenceId: 'github-occurrence-a',
        sourceCustody: { kind: 'development', registeredRootId: 'github-root-a' },
        materialization: {
          machineId: 'machine-1',
          materializationId: 'materialization-1',
          pluginId: 'com.acme.github',
        },
      },
      input: { transport: { kind: 'checkpointedPull' } },
      webhookInvocationReference,
    });

    expect(request).toMatchObject({
      caller: {
        pluginId: 'com.acme.github',
        materialization: {
          machineId: 'machine-1',
          materializationId: 'materialization-1',
          pluginId: 'com.acme.github',
        },
      },
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500 },
      webhookInvocationReference,
    });
    expect(AutomationEventStoredDefinitionsReadHttpRequestV1Schema.safeParse({
      ...request,
      caller: { ...request.caller, accountId: 'caller-controlled-account' },
    }).success).toBe(false);
    expect(AutomationEventStoredDefinitionsReadHttpRequestV1Schema.safeParse({
      ...request,
      input: {
        ...request.input,
        storedDefinitionEnvelope: { t: 'plain', v: { sourceInstanceId: 'forbidden' } },
      },
    }).success).toBe(false);
    expect(AutomationEventActionHttpRequestSchemasV1['automation.event.sources.list'].safeParse({
      v: 1,
      caller: request.caller,
      input: request.input,
      webhookInvocationReference,
    }).success).toBe(false);
  });

  it('uses a stripped strict E2EE Event-admission body while retaining the semantic plain body', () => {
    const input = {
      eventRef: { pluginId: 'com.acme.github', localId: 'pull-request-opened' },
      occurrenceId: 'delivery-1',
      occurredAt: 1,
      observationReceivedAt: 2,
      payload: { action: 'opened' },
      definitions: [{ automationId: 'automation-1', triggerId, triggerRevision, sourceSelectorId }],
    } as const;
    const caller = {
      pluginId: 'com.acme.github',
      occurrenceId: 'github-occurrence-a',
      sourceCustody: { kind: 'development', registeredRootId: 'github-root-a' },
      materialization: {
        machineId: 'machine-1',
        materializationId: 'materialization-1',
        pluginId: 'com.acme.github',
      },
    } as const;
    const plainHostEvidence = {
      v: 1,
      t: 'plain',
      accountCurrentness: {
        mode: 'plain',
        version: 7,
        contentKeyFingerprint: null,
      },
    } as const;
    const encryptedTriggerEvidenceCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'automation_trigger_evidence',
      material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(7) },
      payload: { v: 1 },
      randomBytes: (length) => Uint8Array.from({ length }, (_, index) => index + 1),
    });
    const encryptedHostEvidence = {
      v: 1,
      t: 'encrypted',
      accountCurrentness: {
        mode: 'e2ee',
        version: 8,
        contentKeyFingerprint: 'aemk1_content_key',
      },
      adoptedRevision: '9',
      eventRef: input.eventRef,
      eventDeclarationRelease,
      definitions: [{
        automationId: 'automation-1',
        triggerId,
        triggerRevision,
        sourceSelectorId,
        sourceContractVersion: 1,
        observationTransport: 'checkpointedPull',
        occurrenceKey: deriveAutomationOccurrenceKeyV1({
          triggerId,
          evidence: buildAutomationPluginEventOccurrenceEvidenceV1({
            eventRef: input.eventRef,
            sourceSelectorId,
            occurrenceId: input.occurrenceId,
            occurredAt: input.occurredAt,
            payload: input.payload,
          }),
        }),
        occurredAt: input.occurredAt,
        triggerEvidenceEnvelope: { t: 'encrypted', c: encryptedTriggerEvidenceCiphertext },
        occurrenceEvidenceEqualityTag: 'A'.repeat(43),
        outcome: { kind: 'matched' },
      }],
    } as const;

    expect(AutomationEventAdmitInputV1Schema.safeParse({
      ...input,
      hostEvidence: plainHostEvidence,
    }).success).toBe(false);
    expect(AutomationEventAdmitInputV1Schema.safeParse({
      ...input,
      webhookInvocationReference: {
        v: 1,
        deliveryId: 'delivery-1',
        endpoint: {
          webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
          revision: 3,
          webhookContribution: {
            pluginId: 'com.acme.github',
            localId: 'repository-events',
          },
          handlerActionLocalId: 'receive-repository-events',
          sourceInstanceId: 'repository-1',
        },
        target: {
          materialization: caller.materialization,
          machineInstallationId: 'installation-1',
        },
        lease: { leaseId: 'wh_lease_AAECAwQFBgcICQoLDA0ODw', revision: 5 },
      },
    }).success).toBe(false);

    const admit = AutomationEventActionHttpRequestSchemasV1['automation.event.admit'];
    expect(admit.safeParse({ v: 1, caller, input, hostEvidence: plainHostEvidence }).success).toBe(true);
    expect(admit.safeParse({ v: 1, caller, hostEvidence: encryptedHostEvidence }).success).toBe(true);
    const { eventDeclarationRelease: _encryptedRelease, ...encryptedHostEvidenceWithoutRelease } = encryptedHostEvidence;
    expect(admit.safeParse({
      v: 1,
      caller,
      hostEvidence: encryptedHostEvidenceWithoutRelease,
    }).success).toBe(false);
    expect(admit.safeParse({ v: 1, caller, input, hostEvidence: encryptedHostEvidence }).success).toBe(false);
    expect(admit.safeParse({
      v: 1,
      caller,
      hostEvidence: {
        ...encryptedHostEvidence,
        payloadSchema: { type: 'object' },
      },
    }).success).toBe(false);
    expect(admit.safeParse({
      v: 1,
      caller,
      input,
      hostEvidence: { ...plainHostEvidence, definitions: [] },
    }).success).toBe(false);
    expect(admit.safeParse({
      v: 1,
      caller,
      input,
      hostEvidence: {
        ...encryptedHostEvidence,
        accountCurrentness: {
          mode: 'plain',
          version: 8,
          contentKeyFingerprint: null,
        },
      },
    }).success).toBe(false);
    expect(admit.safeParse({
      v: 1,
      caller,
      input,
      hostEvidence: {
        ...encryptedHostEvidence,
        definitions: [{
          ...encryptedHostEvidence.definitions[0],
          triggerEvidenceEnvelope: { t: 'plain', v: { leaked: true } },
        }],
      },
    }).success).toBe(false);
  });

  it('keeps encrypted private Event evidence canonically encoded and within the stored-envelope bound', () => {
    const ciphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'automation_trigger_evidence',
      material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(7) },
      payload: { v: 1 },
      randomBytes: (length) => Uint8Array.from({ length }, (_, index) => index + 1),
    });
    expect(readAccountScopedCiphertextKindByte(ciphertext)).toBe(19);
    const eventRef = { pluginId: 'com.acme.github', localId: 'pull-request-opened' } as const;
    const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({
      eventRef,
      sourceSelectorId,
      occurrenceId: 'delivery-1',
      occurredAt: 1,
      payload: { action: 'opened' },
    });
    const hostEvidence = {
      v: 1,
      t: 'encrypted',
      accountCurrentness: {
        mode: 'e2ee',
        version: 8,
        contentKeyFingerprint: 'aemk1_content_key',
      },
      adoptedRevision: '9',
      eventRef,
      eventDeclarationRelease,
      definitions: [{
        automationId: 'automation-1',
        triggerId,
        triggerRevision,
        sourceSelectorId,
        sourceContractVersion: 1,
        observationTransport: 'checkpointedPull',
        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }),
        occurredAt: 1,
        triggerEvidenceEnvelope: { t: 'encrypted', c: ciphertext },
        occurrenceEvidenceEqualityTag: 'A'.repeat(43),
        outcome: { kind: 'skipped', reason: 'filtered' },
      }],
    } as const;
    const oversizedEnvelope = { t: 'encrypted', c: 'A'.repeat(600_056) } as const;

    expect(AutomationEventAdmitHostEvidenceV1Schema.safeParse(hostEvidence).success).toBe(true);
    expect(AutomationStoredContentEnvelopeV1Schema.safeParse(oversizedEnvelope).success).toBe(false);
    expect(AutomationEventAdmitHostEvidenceV1Schema.safeParse({
      ...hostEvidence,
      definitions: [{
        ...hostEvidence.definitions[0],
        triggerEvidenceEnvelope: oversizedEnvelope,
      }],
    }).success).toBe(false);
    expect(AutomationEventAdmitHostEvidenceV1Schema.safeParse({
      ...hostEvidence,
      definitions: [{
        ...hostEvidence.definitions[0],
        triggerEvidenceEnvelope: { t: 'encrypted', c: `${ciphertext}#` },
      }],
    }).success).toBe(false);
  });

  it('rejects an opaque Webhook invocation reference from the Event Action caller frame', () => {
    const webhookInvocationReference = {
      v: 1,
      deliveryId: 'delivery-1',
      endpoint: {
        webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        revision: 3,
        webhookContribution: {
          pluginId: 'com.acme.github',
          localId: 'repository-events',
        },
        handlerActionLocalId: 'receive-repository-events',
        sourceInstanceId: 'repository-1',
      },
      target: {
        materialization: {
          machineId: 'machine-1',
          materializationId: 'materialization-1',
          pluginId: 'com.acme.github',
        },
        machineInstallationId: 'installation-1',
      },
      lease: { leaseId: 'wh_lease_AAECAwQFBgcICQoLDA0ODw', revision: 5 },
    } as const;
    const caller = {
      pluginId: 'com.acme.github',
      contributionLocalId: 'repository-events',
      occurrenceId: 'github-occurrence-a',
      sourceCustody: {
        kind: 'managed' as const,
        immutableGenerationId,
        installSource: 'npm' as const,
      },
      materialization: {
        machineId: 'machine-1',
        materializationId: 'materialization-1',
        pluginId: 'com.acme.github',
      },
      webhookInvocationReference,
    };

    expect(AutomationEventActionHttpRequestSchemasV1['automation.event.source.status.report'].safeParse({
      v: 1,
      caller,
      input: {
        kind: 'catalogReconciliation',
        scope: {
          kind: 'durablePush',
          webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        },
        observedRevision: '7',
        adoptedRevision: '7',
        state: 'current',
        scanStartedAt: 1_723_247_200_000,
        nextRetryAt: null,
      },
    }).success).toBe(false);
    expect(AutomationEventActionHttpRequestSchemasV1['automation.event.sources.list'].safeParse({
      v: 1,
      caller,
      input: { transport: { kind: 'checkpointedPull' } },
    }).success).toBe(false);
    expect(AutomationEventActionHttpRequestSchemasV1['automation.event.admit'].safeParse({
      v: 1,
      caller,
      input: {
        eventRef: { pluginId: 'com.acme.github', localId: 'pull-request-opened' },
        occurrenceId: 'delivery-1',
        occurredAt: 1,
        observationReceivedAt: 2,
        payload: { action: 'opened' },
        definitions: [{ automationId: 'automation-1', triggerId, triggerRevision, sourceSelectorId }],
      },
      hostEvidence: {
        v: 1,
        t: 'plain',
        accountCurrentness: {
          mode: 'plain',
          version: 7,
          contentKeyFingerprint: null,
        },
      },
    }).success).toBe(false);
  });

  it('accepts only bounded source or catalog reconciliation reports', () => {
    const source = {
      kind: 'source',
      automationId: 'automation-1',
      triggerId,
      triggerRevision,
      eventRef: { pluginId: 'com.acme.github', localId: 'pull-request-opened' },
      sourceSelectorId,
      state: 'observing',
      code: 'none',
      lastObservedAt: 10,
      lastDispositionAt: 11,
      nextRetryAt: null,
      observedDelta: 1,
      admittedDelta: 1,
      skippedDelta: 0,
    } as const;

    expect(AutomationEventSourceStatusReportV1Schema.parse(source)).toEqual(source);
    const {
      lastObservedAt: _lastObservedAt,
      lastDispositionAt: _lastDispositionAt,
      ...connectionOnlySource
    } = source;
    expect(AutomationEventSourceStatusReportV1Schema.parse(connectionOnlySource))
      .toEqual(connectionOnlySource);
    expect(AutomationEventSourceStatusReportV1Schema.safeParse({
      ...source,
      observedDelta: 101,
    }).success).toBe(false);
    expect(AutomationEventSourceStatusReportV1Schema.safeParse({
      ...source,
      state: 'attention',
      code: 'none',
    }).success).toBe(false);
    expect(AutomationEventSourceStatusReportV1Schema.safeParse({
      kind: 'catalogReconciliation',
      scope: { kind: 'checkpointedPull' },
      observedRevision: '4',
      adoptedRevision: null,
      state: 'current',
      scanStartedAt: 1,
      nextRetryAt: null,
    }).success).toBe(false);
    expect(AutomationEventSourceStatusReportV1Schema.safeParse({
      kind: 'catalogReconciliation',
      scope: { kind: 'checkpointedPull' },
      observedRevision: '4',
      adoptedRevision: '4',
      state: 'reconciling',
      scanStartedAt: 1,
      nextRetryAt: null,
    }).success).toBe(false);
    expect(AutomationEventSourceStatusReportV1Schema.safeParse({
      kind: 'catalogReconciliation',
      scope: { kind: 'checkpointedPull' },
      observedRevision: '4',
      adoptedRevision: '3',
      state: 'reconciling',
      scanStartedAt: 1,
      nextRetryAt: null,
    }).success).toBe(true);
    expect(AutomationEventSourceStatusReportV1Schema.safeParse({
      kind: 'catalogReconciliation',
      scope: { kind: 'checkpointedPull' },
      observedRevision: '4',
      adoptedRevision: '4',
      state: 'current',
      scanStartedAt: 1,
      nextRetryAt: null,
      reporterMaterializationRef: { machineId: 'must-be-host-derived' },
    }).success).toBe(false);
  });

  it('projects the host-stamped immutable reporter generation without accepting it from a reporter', () => {
    const sourceReport = {
      kind: 'source',
      automationId: 'automation-1',
      triggerId,
      triggerRevision,
      eventRef: { pluginId: 'com.acme.github', localId: 'pull-request-opened' },
      sourceSelectorId,
      state: 'attention',
      code: 'historyGap',
      lastObservedAt: 10,
      lastDispositionAt: 10,
      nextRetryAt: null,
      observedDelta: 0,
      admittedDelta: 0,
      skippedDelta: 0,
    } as const;
    const projectedStatus = {
      automationId: sourceReport.automationId,
      triggerId: sourceReport.triggerId,
      triggerRevision: sourceReport.triggerRevision,
      eventRef: sourceReport.eventRef,
      sourceSelectorId,
      reporterMaterializationRef: {
        machineId: 'machine-1',
        materializationId: 'materialization-1',
        pluginId: 'com.acme.github',
      },
      reporterSourceCustody: { kind: 'development', registeredRootId: 'github-root-a' },
      state: sourceReport.state,
      code: sourceReport.code,
      lastObservedAt: sourceReport.lastObservedAt,
      lastDispositionAt: sourceReport.lastDispositionAt,
      nextRetryAt: sourceReport.nextRetryAt,
      observedCount: 0,
      admittedCount: 0,
      skippedCount: 0,
      revision: 1,
    } as const;

    expect(AutomationEventSourceStatusV1Schema.parse(projectedStatus)).toEqual(projectedStatus);
    expect(AutomationEventSourceStatusReportV1Schema.safeParse({
      ...sourceReport,
      reporterSourceCustody: { kind: 'development', registeredRootId: 'github-root-a' },
    }).success).toBe(false);
  });

  it('delegates durable-push catalog scope identity to the canonical webhook endpoint schema', () => {
    expect(AutomationEventSourceCatalogStatusV1Schema.safeParse({
      accountId: 'account-1',
      eventPluginId: 'com.acme.github',
      reporterMaterializationRef: {
        machineId: 'machine-1',
        materializationId: 'materialization-1',
        pluginId: 'com.acme.github',
      },
      reporterSourceCustody: { kind: 'development', registeredRootId: 'github-root-a' },
      scopeKey: 'durablePush:wh_ep_AAAAAAAAAAAAAAAAAAAAAB',
      observedRevision: '1',
      adoptedRevision: '1',
      state: 'current',
      scanStartedAt: 1,
      nextRetryAt: null,
      reportedAt: 2,
      revision: 1,
    }).success).toBe(false);
  });

  it('keys catalog status rows for every canonical observation transport', () => {
    const catalogRow = {
      accountId: 'account-1',
      eventPluginId: 'com.acme.github',
      reporterMaterializationRef: {
        machineId: 'machine-1',
        materializationId: 'materialization-1',
        pluginId: 'com.acme.github',
      },
      reporterSourceCustody: { kind: 'development', registeredRootId: 'github-root-a' },
      observedRevision: '1',
      adoptedRevision: '1',
      state: 'current',
      scanStartedAt: 1,
      nextRetryAt: null,
      reportedAt: 2,
      revision: 1,
    } as const;
    // The exact emitted key is the durable persistence grammar every reporter
    // and reader shares, so it is pinned here rather than merely accepted.
    const expectedScopeKeys = new Map<string, string>([
      ['checkpointedPull', 'checkpointedPull'],
      ['socket', 'socket'],
      ['durablePush', 'durablePush:wh_ep_AAECAwQFBgcICQoLDA0ODw'],
    ]);
    const emitted = new Set<string>();
    for (const scope of [
      { kind: 'checkpointedPull' },
      { kind: 'socket' },
      { kind: 'durablePush', webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw' },
    ] as const) {
      const scopeKey = automationEventSourceCatalogScopeKeyV1(
        AutomationEventSourceCatalogScopeV1Schema.parse(scope),
      );
      expect(scopeKey).toBe(expectedScopeKeys.get(scope.kind));
      emitted.add(scopeKey);
      expect(AutomationEventSourceCatalogScopeKeyV1Schema.safeParse(scopeKey).success).toBe(true);
      expect(AutomationEventSourceCatalogStatusV1Schema.safeParse({
        ...catalogRow,
        scopeKey,
      }).success).toBe(true);
    }
    // Every canonical scope must key a distinct row; a helper that collapsed
    // two scopes onto one key would silently merge their catalog currentness.
    expect(emitted.size).toBe(expectedScopeKeys.size);
    for (const key of expectedScopeKeys.values()) expect(emitted.has(key)).toBe(true);
  });

  it('refuses a hand-built catalog scope key that no canonical scope emits', () => {
    for (const scopeKey of [
      // A transport-shaped prefix with no endpoint identity.
      'durablePush',
      'durablePush:',
      // A durable-push key whose endpoint identity is not the canonical grammar.
      'durablePush:not-an-endpoint-id',
      // Near-miss transports and casing drift.
      'checkpointedpull',
      'checkpointedPull:wh_ep_AAECAwQFBgcICQoLDA0ODw',
      'webhook',
      '',
    ]) {
      expect(AutomationEventSourceCatalogScopeKeyV1Schema.safeParse(scopeKey).success).toBe(false);
    }
  });
});

it.each([
  ['github', { kind: 'fixed', url: 'https://github.com' }, 'https://github.com'],
  ['gitlab', { kind: 'sourceConfig', path: 'repository.baseUrl' }, 'https://git.example.test/code'],
] as const)('reads the selected %s review source through its lifecycle declaration', (providerKind, deployment, expectedDeployment) => {
  const credentialRef = { service: { pluginId: `happier.scm.${providerKind}`, localId: providerKind }, accountId: 'reviewer' };
  const sourceConfig = { v: 1, credentialRef, repository: { repositoryId: '71', nameWithOwner: 'Acme/Widgets',
    ...(providerKind === 'gitlab' ? { baseUrl: 'https://git.example.test/code/' } : {}) } };
  const source = { sourceContractVersion: 1, setupActionRef: { pluginId: credentialRef.service.pluginId, localId: 'setup' },
    sourceConfigSchema: { type: 'object' }, supportedObservationTransports: ['checkpointedPull'] };
  const declaration = PluginEventAutomationDeclarationV1Schema.parse({ v: 1, eligible: true, source: { ...source,
    scmPullRequestReviewSetup: { providerKind, repositoryPath: 'repository.nameWithOwner',
      repositoryIdPath: 'repository.repositoryId', credentialPath: 'credentialRef', deployment } } });
  const repositoryScope = providerKind === 'github' ? 'github:71' : 'gitlab:aHR0cHM6Ly9naXQuZXhhbXBsZS50ZXN0L2NvZGU:71';
  expect(readScmPullRequestReviewSetupSourceV1(declaration, sourceConfig)).toEqual({
    credentialRef, repository: { kind: providerKind, deployment: expectedDeployment, repository: 'acme/widgets' },
    repositoryScope,
  });
  expect(readScmPullRequestReviewSetupSourceV1(
    PluginEventAutomationDeclarationV1Schema.parse({ v: 1, eligible: true, source }), sourceConfig,
  )).toBeNull();
  expect(readScmPullRequestReviewSetupSourceV1(declaration, { ...sourceConfig, credentialRef: null })).toBeNull();
});
