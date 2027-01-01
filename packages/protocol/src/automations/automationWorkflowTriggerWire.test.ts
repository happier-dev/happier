import { describe, expect, it } from 'vitest';
import { AutomationDefinitionCreateRequestSchema, AutomationDefinitionListRequestSchema, AutomationDefinitionReconcileRequestSchema, AutomationV3WorkerClaimedRunSchema, AutomationTriggerDetailSchema, AutomationTriggerReconcileExistingItemSchema } from './automationApiV3.js';
import { AutomationActionEncryptedTriggerSchema, ActionAutomationIndexV1Schema } from './automationActionTriggerV1.js';
import { AutomationRunCauseSchema } from './automationRunCause.js';
import { HOME_VIEW_CHECK_REACHED_EVENT_REF_V1 } from '../dataViews/homeViewCheckV1.js';
import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 } from '../artifacts/artifactListSelectionV1.js';
import { AutomationScheduleTriggerInputSchema, AutomationTriggerDefinitionInputSchema } from './automationTriggerDefinition.js';

describe('workflow trigger wire contract', () => {
  it('carries shared Workflow-key Action definitions in writes, reseals and the actor index', () => {
    const content = { t: 'encrypted', c: 'workflow-key-ciphertext' };
    const triggerDefinitionEnvelope = { t: 'workflow', revision: { headerVersion: 1, bodyVersion: 1 }, content };
    expect(AutomationActionEncryptedTriggerSchema.safeParse({ kind: 'action', phase: 'after',
      actionIds: ['session.archive'], triggerDefinitionEnvelope }).success).toBe(true);
    expect(AutomationTriggerReconcileExistingItemSchema.safeParse({ kind: 'existing', triggerId: 'trigger',
      expectedRevision: 1, enabled: true, triggerDefinitionEnvelope }).success).toBe(true);
    expect(ActionAutomationIndexV1Schema.safeParse({ v: 1, rows: [{ automationId: 'automation', triggerId: 'trigger',
      triggerRevision: 1, workflowId: 'workflow', workflowRevision: 1, ownerAccountId: 'owner',
      phase: 'after', actionIds: ['session.archive'], reachesOthers: true, sharedDefinitionEnvelope: content }] }).success).toBe(true);
  });
  it('admits a Home check locator without a provider watcher or private measurement', () => {
    const trigger = {
      kind: 'pluginEvent', enabled: true,
      eventRef: HOME_VIEW_CHECK_REACHED_EVENT_REF_V1,
      sourceSelectorId: '9d5af559-2c82-4c22-b6a0-ecabce38a631', sourceContractVersion: 1,
      observationTransport: { kind: 'checkpointedPull' },
      homeViewCheck: { automationId: 'source-automation', triggerId: 'source-trigger',
        viewId: 'owner-view', viewRevision: 3 },
    };
    expect(AutomationTriggerDefinitionInputSchema.safeParse(trigger)).toMatchObject({ success: true, data: trigger });
    expect(AutomationTriggerDefinitionInputSchema.safeParse({
      ...trigger, eventRef: { ...trigger.eventRef, localId: 'issue-opened' },
    }).success).toBe(false);
    expect(AutomationTriggerDefinitionInputSchema.safeParse({
      ...trigger, homeViewCheck: { ...trigger.homeViewCheck, limit: 30 },
    }).success).toBe(false);
  });

  it('returns the saved Home check locator on an ordinary trigger detail', () => {
    const homeViewCheck = { automationId: 'source-automation', triggerId: 'source-trigger',
      viewId: 'owner-view', viewRevision: 3 };
    expect(AutomationTriggerDetailSchema.parse({
      kind: 'pluginEvent', id: 'companion-trigger', revision: 1, enabled: true, createdAt: 1, updatedAt: 1,
      eventRef: HOME_VIEW_CHECK_REACHED_EVENT_REF_V1, sourceContractVersion: 1,
      sourceSelectorId: '9d5af559-2c82-4c22-b6a0-ecabce38a631',
      observation: { kind: 'checkpointedPull', watcher: null }, sourceStatus: null, sourceCatalogStatus: null,
      homeViewCheck, triggerDefinitionEnvelope: JSON.stringify({ homeViewCheck }),
    })).toMatchObject({ homeViewCheck });
  });

  it('preserves an absolute one-time instant and refuses an unrepresentable Date', () => {
    const trigger = { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: Date.UTC(2026, 10, 10, 9) } };
    expect(AutomationScheduleTriggerInputSchema.parse(trigger)).toEqual(trigger);
    expect(AutomationScheduleTriggerInputSchema.safeParse({ ...trigger, schedule: { kind: 'once', scheduledAt: Number.MAX_SAFE_INTEGER } }).success).toBe(false);
  });
  it('admits one complete Artifact page of workflow selectors and refuses conflicting or oversized demand', () => {
    const ids = Array.from({ length: ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 }, (_, index) => `plugin:com.external.workflows/page-${index}`);
    expect(AutomationDefinitionListRequestSchema.safeParse({ workflowDefinitionIds: ids }).success).toBe(true);
    expect(AutomationDefinitionListRequestSchema.safeParse({ workflowDefinitionIds: [...ids, 'builtin:extra'] }).success).toBe(false);
    expect(AutomationDefinitionListRequestSchema.safeParse({ workflowDefinitionIds: [], workflowDefinitionId: 'builtin:review' }).success).toBe(false);
    expect(AutomationDefinitionListRequestSchema.safeParse({ workflowDefinitionIds: [], scope: 'account_inline' }).success).toBe(false);
    expect(AutomationDefinitionListRequestSchema.parse({ workflowDefinitionIds: [] }).workflowDefinitionIds).toEqual([]);
  });
  it('carries the reference outside the sealed context and scopes definition reads', () => {
    expect(AutomationDefinitionCreateRequestSchema.safeParse({
      automationId: 'fbd3d978-0c53-47f9-a708-86bf36fe27b4', name: 'Review', enabled: true,
      workflowDefinitionId: 'builtin:review-and-converge', scopeSessionId: null,
      executionRecipe: { v: 2, templateVersion: 0, workflow: { t: 'plain', v: {
        workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
      } }, triggerEvidence: null }, assignments: [{ machineId: 'machine' }], triggers: [],
    }).success).toBe(true);
    expect(AutomationDefinitionListRequestSchema.safeParse({ workflowDefinitionId: 'builtin:review-and-converge' }).success).toBe(true);
    expect(AutomationDefinitionListRequestSchema.safeParse({ scope: 'account_inline' }).success).toBe(true);
    expect(AutomationDefinitionListRequestSchema.safeParse({ scope: 'account_inline', workflowDefinitionId: 'builtin:review-and-converge' }).success).toBe(false);
    expect(AutomationDefinitionListRequestSchema.safeParse({ scope: 'account_inline', scopeSessionId: 'session' }).success).toBe(false);
  });

  it('carries a Cloud Social site and saved-post reference without a Machine assignment', () => {
    const request = {
      automationId: 'fbd3d978-0c53-47f9-a708-86bf36fe27b4', name: 'Scheduled Social', enabled: true,
      executionRecipe: { v: 2, templateVersion: 0, workflow: { t: 'plain', v: {
        workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
      } }, triggerEvidence: null },
      cloudGrowth: { siteId: 'site-one', jobKind: 'social_publish', scheduledPostId: 'post-one', teamId: null },
      assignments: [], triggers: [],
    } as const;
    expect(AutomationDefinitionCreateRequestSchema.parse(request)).toMatchObject({ cloudGrowth: request.cloudGrowth });
    expect(AutomationDefinitionCreateRequestSchema.safeParse({ ...request, cloudGrowth: {
      ...request.cloudGrowth, mediaHandoffs: [{ binding: {
        requesterAccountId: 'owner', teamId: null, scheduledPostId: 'post-one', scheduledAt: 1,
        artifactId: 'artifact-one', revision: 1, blobId: 'blob-one', recipientKeyId: 'worker-key', provider: 'x',
      }, keyEnvelope: 'sealed-key', bindingTag: 'bound-key' }],
    } }).success).toBe(true);
    expect(AutomationDefinitionReconcileRequestSchema.safeParse({
      expectedTemplateVersion: 1, name: 'Scheduled Social', description: null, enabled: true,
      assignments: [], triggers: [], removedTriggers: [],
      cloudGrowth: { ...request.cloudGrowth, mediaHandoffs: [] },
    }).success).toBe(true);
  });

  it('accepts a frozen Cloud Search Console target with a credential reference and no Machine assignment', () => {
    const request = {
      automationId: 'fbd3d978-0c53-47f9-a708-86bf36fe27b4', name: 'Daily Search Console', enabled: true,
      executionRecipe: { v: 2, templateVersion: 0, workflow: { t: 'plain', v: {
        workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
      } }, triggerEvidence: null },
      cloudGrowth: { siteId: 'site-one', jobKind: 'gsc_sync', gscProperty: 'sc-domain:example.com', connectedAccountId: 'gsc-one',
        secret: { resourceId: 'saved-gsc', revision: 3 } },
      assignments: [], triggers: [],
    } as const;
    expect(AutomationDefinitionCreateRequestSchema.safeParse(request).success).toBe(true);
    expect(AutomationDefinitionCreateRequestSchema.safeParse({ ...request, cloudGrowth: {
      ...request.cloudGrowth, secret: { resourceId: 'saved-gsc', revision: 0 },
    } }).success).toBe(false);
  });

  it('retains scoped conversation trigger identity and frozen cause depth through claim parsing', () => {
    const cause = { kind: 'conversation', triggerId: 'trigger', occurrenceKey: 'A'.repeat(43), occurredAt: 10 };
    expect(AutomationRunCauseSchema.safeParse(cause).success).toBe(true);
    expect(AutomationV3WorkerClaimedRunSchema.safeParse({
      id: 'run', automationId: 'automation', attempt: 1, leaseExpiresAt: Date.now() + 120_000, revision: 0, recipeKind: 'workflow-v2',
      executionInputEnvelope: 'sealed', automationEvidenceEnvelope: 'evidence', triggerId: 'trigger',
      triggerRetired: false, cause, causeWorkDepth: 3,
    }).success).toBe(true);
  });
});
