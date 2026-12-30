import { describe, expect, it } from 'vitest';
import { WorkflowActionIdV1Schema } from '../../actions/actionIds.js';
import { WorkflowActionInputSchemasV1 } from '../actionsV1.js';
import { WorkflowActionFailureV1Schema } from '../workflowProgressV1.js';
import { SessionTriggerListResultV1Schema, WorkflowTriggerRemoveResultV1Schema, WorkflowTriggerSummaryInputV1Schema, WorkflowTriggerSummaryV1Schema, summarizeWorkflowTriggerInputsV1, summarizeWorkflowTriggerRowsV1 } from './workflowTriggerActionsV1.js';
import { HEALTH_CHECK_EVENT_REFS_V1, HOME_MONITOR_EVENT_REFS_V1 } from '../../deployments/healthCheckV1.js';
import { DEPLOYMENT_RECEIPT_EVENT_REFS_V1 } from '../../deployments/deploymentReceiptEventsV1.js';
import { AutomationTriggerListItemSchema } from '../../automations/automationTriggerProjectionV1.js';
import { AutomationDeleteResponseSchema } from '../../automations/automationApiV3.js';

const deploymentReceiptTrigger = (event: 'deployment-succeeded' | 'deployment-failed', environmentId: string) => {
  const eventRef = { ...DEPLOYMENT_RECEIPT_EVENT_REFS_V1[event === 'deployment-succeeded' ? 'succeeded' : 'failed'] };
  return { kind: 'pluginEvent', enabled: false, eventRef, sourceContractVersion: 1, displayLabel: 'Production',
    sourceInstanceId: `deployments:${environmentId}`, filter: null, maximumObservationAgeMs: null,
    sourceConfig: { v: 1, serverId: 'home', environmentId, observingSince: 1 },
    observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: { machineId: 'controller',
      pluginId: eventRef.pluginId, materializationId: 'daemon-selected:happier.machine.services' } } } as const;
};

describe('workflow trigger Action boundary', () => {
  it('lets an Account-wide lifecycle trigger use the source Session placement', () => {
    const schema = WorkflowActionInputSchemasV1['workflow.trigger.add'];
    const workflow = '9e1aa639-784a-4be7-80e9-bfa16ee8fbdc';
    const trigger = {
      kind: 'sessionLifecycle', enabled: true, events: ['userActionRequired'],
      policy: { kind: 'everyMatch' },
    };
    expect(schema.parse({ workflow, trigger })).toEqual({ workflow, trigger });
  });
  it('still requires placement for a Machine lifecycle trigger and an ordinary schedule', () => {
    const schema = WorkflowActionInputSchemasV1['workflow.trigger.add'];
    const workflow = '9e1aa639-784a-4be7-80e9-bfa16ee8fbdc';
    expect(schema.safeParse({ workflow, trigger: { kind: 'sessionLifecycle', enabled: true,
      events: ['userActionRequired'], policy: { kind: 'everyMatch' },
      subject: { kind: 'machine', serverId: 'home', machineId: 'machine' },
    } }).success).toBe(false);
    expect(schema.safeParse({ workflow, trigger: { kind: 'schedule', enabled: true,
      schedule: { kind: 'cron', scheduleExpr: '0 9 * * 1', everyMs: null, timezone: 'UTC' },
    } }).success).toBe(false);
  });
  it('accepts a saved Workflow schedule attached to an Environment', () => {
    const request = {
      workflow: '9e1aa639-784a-4be7-80e9-bfa16ee8fbdc',
      project: { machineId: 'controller', directory: '/workspace/app' },
      deploymentEnvironment: { serverId: 'home', projectSourceId: 'project', environmentId: 'environment' },
      trigger: { kind: 'schedule', enabled: false,
        schedule: { kind: 'cron', scheduleExpr: '0 9 * * 1', everyMs: null, timezone: 'UTC' } },
    };
    const schema = WorkflowActionInputSchemasV1['workflow.trigger.add'];
    expect(schema.parse(request)).toMatchObject({ deploymentEnvironment: request.deploymentEnvironment });
    expect(schema.safeParse({ ...request, deployment: { branch: 'main' } }).success).toBe(false);
  });
  it('attaches a saved Workflow to an Environment only for that Environment’s successful deployments', () => {
    const request = {
      workflow: '9e1aa639-784a-4be7-80e9-bfa16ee8fbdc',
      project: { machineId: 'controller', directory: '/workspace/app' },
      deploymentEnvironment: { serverId: 'home', projectSourceId: 'project', environmentId: 'environment' },
      trigger: deploymentReceiptTrigger('deployment-succeeded', 'environment'),
    };
    const schema = WorkflowActionInputSchemasV1['workflow.trigger.add'];
    expect(schema.parse(request)).toMatchObject({ deploymentEnvironment: request.deploymentEnvironment });
    for (const trigger of [deploymentReceiptTrigger('deployment-failed', 'environment'),
      deploymentReceiptTrigger('deployment-succeeded', 'other')]) {
      expect(schema.safeParse({ ...request, trigger }).success).toBe(false);
    }
  });
  it('accepts one exact owned set without mixing it with an inventory', () => {
    const schema = WorkflowActionInputSchemasV1['workflow.trigger.list'];
    expect(schema.parse({ automationId: 'selected-set' })).toEqual({ automationId: 'selected-set' });
    expect(schema.safeParse({ automationId: 'selected-set', scope: 'account_all' }).success).toBe(false);
  });
  it('selects one Action phase without accepting a mixed inventory or resource selection', () => {
    const schema = WorkflowActionInputSchemasV1[WorkflowActionIdV1Schema.parse('workflow.trigger.list')];
    const request = { actionId: 'session.archive', phase: 'after', limit: 1, cursor: 'trigger-one' };
    expect(schema.parse(request)).toEqual(request);
    for (const extra of [{ workflow: 'builtin:keep-going' }, { scope: 'account_all' },
      { subject: { kind: 'machine', serverId: 'home', machineId: 'machine' } }]) {
      expect(schema.safeParse({ ...request, ...extra }).success).toBe(false);
    }
    expect(schema.safeParse({ actionId: request.actionId }).success).toBe(true);
    expect(schema.safeParse({ ...request, actionId: 'unqualified-action' }).success).toBe(false);
  });
  it('projects exact enabled schedule occurrences while retaining the workflow-wide minimum', () => {
    const schedule = (id: string, enabled: boolean, nextRunAt: number | null) => AutomationTriggerListItemSchema.parse({
      id, kind: 'schedule', enabled, nextRunAt, revision: 1, createdAt: 1, updatedAt: 1,
      schedule: { kind: 'interval', scheduleExpr: null, everyMs: 60_000, timezone: null },
    });
    const summaries = summarizeWorkflowTriggerRowsV1([
      { id: 'enabled-set', workflowDefinitionId: 'builtin:keep-going', enabled: true, triggers: [
        schedule('earlier', true, 100), schedule('later', true, 200), schedule('disabled', false, 50),
        schedule('unscheduled', true, null),
        AutomationTriggerListItemSchema.parse({ id: 'event', kind: 'prComment', sourceSessionId: 'session-one',
          revision: 1, enabled: true, createdAt: 1, updatedAt: 1 }),
      ] },
      { id: 'disabled-set', workflowDefinitionId: 'builtin:keep-going', enabled: false,
        triggers: [schedule('disabled-set-schedule', true, 25)] },
    ]);
    const summary = WorkflowTriggerSummaryV1Schema.parse(summaries.get('builtin:keep-going'));
    expect(summary.nextRunAt).toBe(100);
    expect(summary.triggers.map(trigger => ({ triggerId: trigger.triggerId,
      nextRunAt: 'nextRunAt' in trigger ? trigger.nextRunAt : undefined }))).toEqual([
      { triggerId: 'earlier', nextRunAt: 100 }, { triggerId: 'later', nextRunAt: 200 },
      { triggerId: 'disabled', nextRunAt: null }, { triggerId: 'unscheduled', nextRunAt: null },
      { triggerId: 'event', nextRunAt: undefined }, { triggerId: 'disabled-set-schedule', nextRunAt: null },
    ]);
    // QA-RERUN-1113 F2: a Library row says Off for the same trigger its detail does.
    expect(summary.triggers.map(trigger => [trigger.triggerId, trigger.enabled])).toEqual([
      ['earlier', true], ['later', true], ['disabled', false], ['unscheduled', true], ['event', true], ['disabled-set-schedule', false],
    ]);
  });
  it('preserves authoritative removed revisions and accepts identity-only older deletion receipts', () => {
    const deleted = { automationId: 'deleted-set', deleted: true };
    expect(WorkflowTriggerRemoveResultV1Schema.parse({ ...deleted, removedRevision: 11 }))
      .toEqual({ ...deleted, removedRevision: 11 });
    expect(WorkflowTriggerRemoveResultV1Schema.parse(deleted)).toEqual(deleted);
    expect(AutomationDeleteResponseSchema.parse({ ok: true, removedRevision: 11 }))
      .toEqual({ ok: true, removedRevision: 11 });
    expect(AutomationDeleteResponseSchema.parse({ ok: true })).toEqual({ ok: true });
    for (const removedRevision of [-1, 1.5, '11']) {
      expect(WorkflowTriggerRemoveResultV1Schema.safeParse({ ...deleted, removedRevision }).success).toBe(false);
      expect(AutomationDeleteResponseSchema.safeParse({ ok: true, removedRevision }).success).toBe(false);
    }
    expect(WorkflowTriggerRemoveResultV1Schema.safeParse({ ...deleted, extra: true }).success).toBe(false);
    expect(AutomationDeleteResponseSchema.safeParse({ ok: true, extra: true }).success).toBe(false);
  });
  it('distinguishes unavailable PR links from a successfully empty projection', () => {
    const unavailable = { sessionId: 'session-one', sets: [], pullRequestLinks: { status: 'unavailable', code: 'target_unavailable' } };
    expect(SessionTriggerListResultV1Schema.safeParse(unavailable).success).toBe(true);
    expect(SessionTriggerListResultV1Schema.parse({ sessionId: 'session-one', sets: [], pullRequestLinks: [] }).pullRequestLinks).toEqual([]);
    expect(SessionTriggerListResultV1Schema.safeParse({ ...unavailable, pullRequestLinks: { ...unavailable.pullRequestLinks, links: [] } }).success).toBe(false);
  });
  it.each(['github', 'gitlab', 'bitbucket'])('qualifies %s session PR-link reads instead of accepting an unaddressed list', provider => {
    const pullRequestLinks = [{ provider, repository: 'happier-dev/happier', number: 42, url: 'https://forge.example/happier-dev/happier/pull/42' }];
    expect(SessionTriggerListResultV1Schema.safeParse({ sets: [], pullRequestLinks }).success).toBe(false);
    expect(SessionTriggerListResultV1Schema.parse({ sessionId: 'session-one', sets: [], pullRequestLinks }))
      .toEqual({ sessionId: 'session-one', sets: [], pullRequestLinks });
  });
  it('preserves closed conversion and currentness refusal details', () => {
    expect(WorkflowActionFailureV1Schema.safeParse({ ok: false, errorCode: 'legacy_conversion_unsupported',
      error: 'legacy_conversion_unsupported', details: { reason: 'settings_unrepresentable' } }).success).toBe(true);
    expect(WorkflowActionFailureV1Schema.safeParse({ ok: false, errorCode: 'currentness_conflict',
      error: 'currentness_conflict', details: { revision: 2 } }).success).toBe(true);
    expect(WorkflowActionFailureV1Schema.safeParse({ ok: false, errorCode: 'source_unavailable', error: 'source_unavailable' }).success).toBe(true);
  });
  it('accepts the account-inline list through the canonical workflow Action family', () => {
    const id = WorkflowActionIdV1Schema.parse('workflow.trigger.list');
    expect(WorkflowActionInputSchemasV1[id].parse({ scope: 'account_inline' })).toEqual({ scope: 'account_inline' });
    expect(WorkflowActionInputSchemasV1[id].safeParse({ scope: 'account_inline', workflow: 'builtin:keep-going' }).success).toBe(false);
  });
  it('never lists the switched-off source of a check that moved to the Home', () => {
    const source = { id: 'source', kind: 'pluginEvent' as const, enabled: false, eventRef: HEALTH_CHECK_EVENT_REFS_V1.status,
      sourceContractVersion: 1, sourceSelectorId: '00000000-0000-4000-8000-000000000001' };
    const home = { ...source, id: 'home', enabled: true, eventRef: HOME_MONITOR_EVENT_REFS_V1.monitor };
    const kept = (triggers: readonly (typeof source | typeof home)[]) => summarizeWorkflowTriggerInputsV1({ id: 'auto-1', enabled: true, triggers })
      .triggers.map(trigger => 'eventRef' in trigger && trigger.eventRef.localId);
    expect(kept([source, home])).toEqual([home.eventRef.localId]);
    // A paused check, and one beside a Home check that came from elsewhere, stay listed.
    expect(kept([source])).toEqual([source.eventRef.localId]);
    expect(kept([source, { ...home, sourceSelectorId: '00000000-0000-4000-8000-000000000002' }])).toHaveLength(2);
    expect(kept([{ ...source, enabled: true }, home])).toHaveLength(2);
  });
  it('D3-C4: projects filter (attentionKind) on sessionLifecycle trigger summaries', () => {
    const filter = { v: 1 as const, all: [{ field: '/attentionKind', op: 'eq' as const, value: 'decision' }] };
    const summarized = summarizeWorkflowTriggerInputsV1({
      id: 'auto-1',
      enabled: true,
      triggers: [
        {
          id: 'trig-1',
          enabled: true,
          kind: 'sessionLifecycle',
          events: ['userActionRequired'],
          filter,
        },
      ],
    });
    expect(summarized.triggers).toEqual([
      expect.objectContaining({
        kind: 'sessionLifecycle',
        events: ['userActionRequired'],
        filter,
      }),
    ]);
    expect(WorkflowTriggerSummaryInputV1Schema.parse(summarized.triggers[0])).toMatchObject({
      kind: 'sessionLifecycle',
      events: ['userActionRequired'],
      filter,
    });
  });
});
