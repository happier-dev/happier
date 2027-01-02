import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { AutomationDefinitionDetailSchema, AutomationRunCauseSchema, AutomationTriggerIdSchema,
  deriveAutomationOccurrenceKeyV1, WorkflowDefinitionV1Schema, type AutomationDefinitionDetail } from '@happier-dev/protocol';
import { createAccountWorkflowTriggerActions } from '@happier-dev/protocol/actions/executor/workflowTriggerAccountHost';
import { sealAutomationRunTriggerEvidenceEnvelopeV1 } from '@happier-dev/protocol/automations/automationEventTriggerEvidence';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { AutomationRunPluginEventTriggerEvidenceV1Schema } from '@happier-dev/protocol/automations/automationRunRecipeSchemaV1';
import { createAutomationPluginEventTriggerDefinitionV1, sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';

import { createWorkflowOriginDeliveryReader } from '@/agent/runtime/session/contextOnly/workflowOriginInput';
import { encodeBase64, encryptLegacy } from '@/api/encryption';
import type { StoredCredentials } from '@/persistence';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

import { accountId, agentTarget, createDirectRunKeyFixture, freshSessionRecords, machineId, projectDirectory,
  sessionId, sessionInputBoundary, workflowDaemonProcess } from './composedWorkflowHarness.composed.testkit';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

describe('Event repeats for a Session result', () => {
  it.each(['plain', 'e2ee'] as const)('delivers each repeated result Event to its original Session (%s)', async mode => {
    const directory = await projectDirectory();
    const automationId = 'result-event';
    const triggerId = AutomationTriggerIdSchema.parse('result-event-trigger');
    const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse('60000000-0000-4000-8000-000000000001');
    const eventRef = { pluginId: 'com.acme.events', localId: 'order-completed' };
    const sourceInstanceId = 'connected-shop';
    const prompt = 'Summarize what just happened for the report.';
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1, defaults: { conversation: { kind: 'origin_session' } },
      inputs: [{ name: 'payload', valueType: 'json', required: true }],
      blocks: [{ kind: 'step', id: 'report', document: { text: prompt, references: [], attachments: [] },
        input: [{ kind: 'input', name: 'payload' }], result: { kind: 'text' } }],
      finalOutput: { kind: 'result', producer: { blockId: 'report', scope: { kind: 'current' } }, path: [] },
    });
    const { encryption, admissionCensus, accountSecret, material } = await createDirectRunKeyFixture(mode);
    const credentials: StoredCredentials = {
      token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
      encryption: material ? { type: 'legacy', secret: accountSecret } : null,
    };
    const metadata = { machineId, path: directory, claudeSessionId: 'native-session',
      runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } };
    freshSessionRecords.set(sessionId, createSessionRecordFixture({ id: sessionId, active: true,
      encryptionMode: mode, machineId, metadata: material ? encodeBase64(encryptLegacy(metadata, accountSecret)) : JSON.stringify(metadata) }));
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
    const rows: AutomationDefinitionDetail[] = [];
    const unexpected = async (): Promise<never> => { throw new Error('Unexpected Automation operation'); };
    const watcher = { machineId, pluginId: eventRef.pluginId, materializationId: 'observer' };
    let nextId = 0;
    const triggers = createAccountWorkflowTriggerActions({
      resolveEncryption: async () => encryption,
      resolveSession: async () => ({ project: { machineId, directory },
        nativeGoalOwner: false, executionSelection: { agentTarget } }),
      resolveWorkflow: unexpected,
      newTriggerId: triggerId,
      newId: () => nextId++ === 0 ? automationId : sourceSelectorId,
      randomBytes,
      automations: {
        list: async () => ({ automations: rows, nextCursor: null }),
        listDetails: async () => ({ automations: rows, nextCursor: null }),
        get: async id => rows.find(row => row.id === id) ?? null,
        reconcile: unexpected, delete: unexpected,
        readTriggerEventDeclarations: async () => ({ triggerEvents: [{ event: eventRef, payloadSchema: null }] }),
        create: async ({ automationId: id, ...created }) => {
          const trigger = created.triggers[0]?.trigger;
          if (trigger?.kind !== 'pluginEvent' || 'homeViewCheck' in trigger) throw new Error('Expected Event');
          const selector = 'sourceSelectorId' in trigger ? trigger.sourceSelectorId : sourceSelectorId;
          const binding = { v: 1, automationId: id, triggerId, triggerRevision: 0,
            triggerKind: 'pluginEvent', eventRef, sourceSelectorId: selector } as const;
          const envelope = 'triggerDefinitionEnvelope' in trigger ? trigger.triggerDefinitionEnvelope
            : sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', binding,
              definition: createAutomationPluginEventTriggerDefinitionV1(trigger) });
          const row = AutomationDefinitionDetailSchema.parse({ ...created, id,
            description: created.description ?? null, targetType: null, existingSessionId: null, templateVersion: 1,
            lastRunAt: null, createdAt: 1, updatedAt: 1,
            assignments: created.assignments?.map(assignment => ({ ...assignment, priority: 0, updatedAt: 1 })) ?? [],
            triggers: [{ kind: 'pluginEvent', id: triggerId, revision: 0, enabled: trigger.enabled, createdAt: 1, updatedAt: 1,
              eventRef, sourceSelectorId: selector, sourceContractVersion: 1, sourceStatus: null, sourceCatalogStatus: null,
              observation: { kind: 'checkpointedPull', watcher: { ...watcher, machineInstallationId: 'installation' } },
              triggerDefinitionEnvelope: JSON.stringify(envelope) }],
          });
          rows.push(row);
          return row;
        },
      },
    });
    const saved = await triggers.add({
      lifetimeSession: { sessionId }, repeatResult: true, executionTarget: { kind: 'session' },
      target: { kind: 'inline', definition },
      trigger: { kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId, sourceContractVersion: 1,
        sourceConfig: {}, displayLabel: 'Order completed', filter: null, maximumObservationAgeMs: null,
        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: watcher } },
    }, { surface: 'ui', authority: 'present_user' }).catch(error => {
      throw new Error(`The Event save failed: ${JSON.stringify(error)}`, { cause: error });
    });
    expect(saved.set).toMatchObject({ scopeSessionId: sessionId, context: { repeatResult: true },
      triggers: [{ id: triggerId, enabled: true }] });
    const row = rows[0];
    const trigger = row?.triggers[0];
    if (row?.executionRecipe?.v !== 2 || trigger?.kind !== 'pluginEvent' || !trigger.triggerDefinitionEnvelope) {
      throw new Error('Missing saved repeat Event and recipe');
    }
    const definitionEnvelope = JSON.stringify(row.executionRecipe.workflow);
    const triggerDefinitionEnvelope = trigger.triggerDefinitionEnvelope;

    const offered: string[] = [];
    for (const [index, order] of ['amber-cup', 'green-bowl'].entries()) {
      const runId = randomUUID();
      const occurrence = { v: 1, kind: 'pluginEvent', eventRef, sourceSelectorId: trigger.sourceSelectorId,
        occurrenceId: order, occurredAt: index + 10, payload: { order } } as const;
      const evidence = AutomationRunPluginEventTriggerEvidenceV1Schema.parse({
        ...occurrence, sourceInstanceId, sourceContractVersion: 1, observationReceivedAt: index + 11,
        filter: { version: null, result: 'matched' },
      });
      const cause = AutomationRunCauseSchema.parse({
        kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 0, occurredAt: evidence.occurredAt,
        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: occurrence }),
        evidence: { eventRef, sourceSelectorId: trigger.sourceSelectorId },
      });
      const automationEvidenceEnvelope = JSON.stringify(material
        ? sealAutomationRunTriggerEvidenceEnvelopeV1({ evidence, writePolicy, material: material.material, randomBytes })
        : { t: 'plain', v: evidence });
      const kit = createWorkflowRunStorageTestkit({ runId, accountId, machineId, state: 'claimed', keyCensus: admissionCensus(runId),
        origin: { kind: 'automation', automationId, cause } });
      const origin = createWorkflowOriginDeliveryReader({
        accountId, machineId, originSessionId: sessionId, resolveEncryption: async () => encryption,
        storage: { execute: async operation => operation.operation === 'delivery.pull'
          ? { runs: [{ run: kit.run(), acceptedEnvelope: kit.acceptedEnvelope(), hasOriginInputCandidates: true }], nextCursor: null }
          : await kit.execute(operation) },
        onError: error => { throw error; },
      });
      const sessionInput = sessionInputBoundary();
      sessionInput.observe.mockImplementation(async request => {
        const page = await origin.readPage(undefined, request.signal ?? new AbortController().signal);
        expect(page.steps).toHaveLength(1);
        const [input] = page.steps;
        if (!input) throw new Error('Expected the Event in the original Session');
        expect(input.workflowInvocation).toMatchObject({ runId });
        offered.push(input.text);
        await request.onInputMaterialized?.(Date.now());
        return { ok: true, sessionId, localId: request.localId, result: { kind: 'final_text', text: 'Report done.' } };
      });
      const coordinate = workflowDaemonProcess({ storage: kit, directory, sessionInput, encryption, credentials, readActualConversation: true });
      const claim = { runId, automationId, attempt: 1, expectedRevision: 0, accountCurrentness: encryption.witness,
        automationCause: cause, causeWorkDepth: 0, scopeSessionId: sessionId, definitionEnvelope, triggerDefinitionEnvelope, automationEvidenceEnvelope };
      const outcome = await coordinate(claim);
      expect(outcome, JSON.stringify(outcome)).toMatchObject({ state: 'succeeded' });
      const acceptedEnvelope = kit.acceptedEnvelope();
      if (!acceptedEnvelope) throw new Error('Missing accepted Event Run');
      expect(await coordinate({ ...claim, expectedRevision: kit.run().revision, acceptedEnvelope })).toMatchObject({ state: 'succeeded' });
      expect(offered).toHaveLength(index + 1);
      expect(offered[index]).toContain(prompt);
      expect(offered[index]).toContain(order);
    }
    expect(offered[0]).not.toContain('green-bowl');
    expect(offered[1]).not.toContain('amber-cup');
  });

});
