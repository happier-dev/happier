import { describe, expect, it } from 'vitest';
import { projectWorkflowResultFields } from './workflowResultFieldsV1.js';
import {
  WorkflowDefinitionV1Schema,
  WorkflowBlockSchema,
  type WorkflowDefinitionV1,
} from './workflowV1.js';
import { validateWorkflowDefinition } from './workflowValidationV1.js';
import {
  WORKFLOW_SKIPPED_REASONS_V1,
  WorkflowSkippedReasonV1Schema,
  WorkflowInvocationBlockKindV1Schema,
  WorkflowRunSummaryV1Schema,
} from './workflowProgressV1.js';
import { projectWorkMapV1, ENGLISH_WORK_MAP_LABELS_V1 } from './workMapProjectionV1.js';
import {
  collectWorkflowBlockIds,
  countWorkflowStepsV1,
  createWorkflowBlock,
  findWorkflowBlockListRef,
  insertWorkflowBlock,
  moveWorkflowBlock,
  rewriteWorkflowBlockReferences,
  updateWorkflowBlock,
  type WorkflowDefinitionDraftV1,
} from './workflowDefinitionEditV1.js';
import { deriveWorkflowAcceptedPermissionCeilingV1 } from './workflowDefinitionV1.js';
import { materializeWorkflowAcceptedSnapshotV1 } from './materializeWorkflowAcceptedSnapshotV1.js';
import { collectWorkflowLeavesV1, deriveWorkflowDestinationsV1 } from './workflowDestinationsV1.js';
import {
  WorkflowMachineCommandInputV1Schema,
  isAcceptedCommandExitCodeV1,
} from './stepActionsV1.js';
import { PROJECT_ACTION_INPUT_SCHEMAS_V1 } from '../actions/projectActionFamily.js';
import {
  AUTOMATION_OVERLAP_POLICIES_V1,
  AutomationOverlapPolicyV1Schema,
  resolveDefaultAutomationOverlapPolicyV1,
  AutomationScheduleTriggerSchema,
  AutomationPluginEventDefinitionTriggerSchema,
} from '../automations/automationTriggerDefinition.js';
import { WORKFLOW_STARTER_EXAMPLES_V1 } from './builtins/examples.js';
import { PROJECT_READINESS_HEALTH_CHECKS_OBSERVED_REASON_V1 } from '../projects/readinessV1.js';
import { WorkflowDefinitionCreateRequestV1Schema } from './actionsV1.js';
import { AutomationEventTriggerDefinitionStoredPayloadV1Schema } from '../automations/automationEventV1.js';

describe('PLAN-D1 r2 Protocol Contracts (Check-First, Code, Skipped Reasons, Exit Codes, Overlap, 5 Templates)', () => {
  it('parses and validates kind: finish and kind: code blocks with observationFingerprint', () => {
    const def: WorkflowDefinitionV1 = {
      version: 1,
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
      inputs: [],
      observationFingerprint: { kind: 'result', producer: { blockId: 'check' }, path: ['fingerprint'] },
      blocks: [
        {
          kind: 'code',
          id: 'check',
          name: 'Check CI status',
          code: 'return { outcome: "no_work", fingerprint: "sha-1" };',
          timeoutMs: 15_000,
          input: [],
          output: {
            kind: 'json',
            schema: {
              type: 'object',
              properties: {
                outcome: { type: 'string' },
                fingerprint: { type: 'string' },
              },
              required: ['outcome'],
              additionalProperties: false,
            },
          },
        },
        {
          kind: 'if',
          id: 'branch',
          name: 'If nothing to do',
          when: {
            kind: 'compare',
            operator: 'eq',
            left: { kind: 'result', producer: { blockId: 'check' }, path: ['outcome'] },
            right: { kind: 'literal', value: 'no_work' },
          },
          then: [
            {
              kind: 'finish',
              id: 'done-quiet',
              name: 'Nothing to do',
              outcome: 'no_work',
              summary: { kind: 'literal', value: 'All checks green' },
            },
          ],
          otherwise: [
            {
              kind: 'step',
              id: 'repair',
              name: 'Investigate failure',
              document: { text: 'Investigate the reported CI failure.', references: [], attachments: [] },
              input: [{ kind: 'result', producer: { blockId: 'check', scope: { kind: 'outer', levels: 1 } } }],
              result: { kind: 'text' },
            },
          ],
        },
      ],
    };

    const request = WorkflowDefinitionCreateRequestV1Schema.parse({
      definitionId: '00000000-0000-4000-8000-000000000001',
      metadata: { title: 'Check first' },
      definition: def,
    });
    const parsed = WorkflowDefinitionV1Schema.parse(request.definition);
    expect(parsed.observationFingerprint).toEqual({
      kind: 'result',
      producer: { blockId: 'check', scope: { kind: 'current' } },
      path: ['fingerprint'],
    });
    const validation = validateWorkflowDefinition(parsed);
    expect(validation.issues).toEqual([]);
    expect(validation.valid).toBe(true);

    const map = projectWorkMapV1(parsed, ENGLISH_WORK_MAP_LABELS_V1);
    expect(map.some((n) => n.blockId === 'check' && n.kind === 'code')).toBe(true);
    expect(map.some((n) => n.blockId === 'done-quiet' && n.kind === 'finish')).toBe(true);
    expect(countWorkflowStepsV1(parsed.blocks)).toBe(3);
  });

  it('supports code and finish block creation and insertion in workflowDefinitionEditV1', () => {
    const draft: WorkflowDefinitionDraftV1 = {
      name: 'Check first draft',
      inputs: [],
      defaults: {},
      blocks: [],
    };
    const codeBlock = createWorkflowBlock('code', collectWorkflowBlockIds(draft));
    expect(codeBlock.kind).toBe('code');
    const withCode = insertWorkflowBlock(draft, { list: { kind: 'root' }, block: codeBlock });
    const finishBlock = createWorkflowBlock('finish', collectWorkflowBlockIds(withCode));
    expect(finishBlock.kind).toBe('finish');
    const withBoth = insertWorkflowBlock(withCode, { list: { kind: 'root' }, block: finishBlock });
    expect(withBoth.blocks.map((b) => b.kind)).toEqual(['code', 'finish']);
    expect(findWorkflowBlockListRef(withBoth, finishBlock.id)).toEqual({ kind: 'root' });
  });

  it('exports the typed skipped reasons and accepts code/finish invocation block kinds', () => {
    expect(WORKFLOW_SKIPPED_REASONS_V1).toEqual([
      'no_work',
      'no_matching_tests',
      'unchanged',
      'overlap_coalesced',
      'stale',
      'source_unavailable',
      'abstain',
    ]);
    for (const reason of WORKFLOW_SKIPPED_REASONS_V1) {
      expect(WorkflowSkippedReasonV1Schema.parse(reason)).toBe(reason);
    }
    expect(WorkflowInvocationBlockKindV1Schema.parse('code')).toBe('code');
    expect(WorkflowInvocationBlockKindV1Schema.parse('finish')).toBe('finish');

    const summary = WorkflowRunSummaryV1Schema.parse({
      attentionRequired: false,
      failureUnseen: false,
      invocationAttentionRequired: false,
      attentionSeenFailureAt: null,
      sourceArtifactId: null,
      ownerAccountId: 'acct-1',
      visibleTeamId: null,
      id: 'run-1',
      origin: { kind: 'direct' },
      state: 'skipped',
      skippedReason: 'no_matching_tests',
      skippedSummary: 'No matching tests',
      revision: 1,
      machineId: 'machine-1',
      workflowCustodyState: null,
      originDeliveryAckRevision: null,
      availability: {
        pause: false,
        resumeBoundary: false,
        restoreWorkspace: false,
        cancel: false,
        inspectExecution: false,
        disabledReasons: [],
      },
      createdAt: '2026-12-07T00:00:00.000Z',
      updatedAt: '2026-12-07T00:00:00.000Z',
      finishedAt: '2026-12-07T00:00:01.000Z',
    });
    expect(summary.skippedReason).toBe('no_matching_tests');
  });

  it('supports opt-in successExitCodes on machines.command.run and projects.script.run defaulting to [0]', () => {
    expect(isAcceptedCommandExitCodeV1(0)).toBe(true);
    expect(isAcceptedCommandExitCodeV1(1)).toBe(false);
    expect(isAcceptedCommandExitCodeV1(1, [0, 1])).toBe(true);
    expect(isAcceptedCommandExitCodeV1(2, [0, 1])).toBe(false);

    const cmd = WorkflowMachineCommandInputV1Schema.parse({
      command: 'git diff --quiet',
      successExitCodes: [0, 1],
    });
    expect(cmd.successExitCodes).toEqual([0, 1]);

    const script = PROJECT_ACTION_INPUT_SCHEMAS_V1['projects.script.run'].parse({
      workspace: { serverId: 's1', workspaceId: 'w1', machineId: 'm1', rootPath: '/repo' },
      selection: { kind: 'named', name: 'check' },
      successExitCodes: [0, 1],
    });
    expect(script.successExitCodes).toEqual([0, 1]);
  });

  it('defines overlap policy vocabulary and trigger defaults (keep_latest for schedule, queue_all for events)', () => {
    expect(AUTOMATION_OVERLAP_POLICIES_V1).toEqual([
      'skip_duplicate',
      'keep_latest',
      'queue_all',
      'allow_concurrent',
    ]);
    for (const policy of AUTOMATION_OVERLAP_POLICIES_V1) {
      expect(AutomationOverlapPolicyV1Schema.parse(policy)).toBe(policy);
    }
    expect(resolveDefaultAutomationOverlapPolicyV1('schedule')).toBe('keep_latest');
    expect(resolveDefaultAutomationOverlapPolicyV1('pluginEvent')).toBe('queue_all');
    expect(resolveDefaultAutomationOverlapPolicyV1('sessionLifecycle')).toBe('queue_all');

    const scheduleTrigger = AutomationScheduleTriggerSchema.parse({
      kind: 'schedule',
      schedule: { kind: 'interval', scheduleExpr: null, everyMs: 300_000, timezone: null },
      overlapPolicy: 'keep_latest',
    });
    expect(scheduleTrigger.overlapPolicy).toBe('keep_latest');
  });

  it('accepts one Event filter in the trigger and its stored definition', () => {
    const filter = { v: 1, all: [{ op: 'eq', field: '/conclusion', value: 'failure' }] };
    const facts = { sourceInstanceId: 'repository:77', sourceConfig: {}, displayLabel: 'Repository',
      filter, maximumObservationAgeMs: null };
    const eventRef = { pluginId: 'com.acme.github', localId: 'repository-event' };
    const event = { ...facts, kind: 'pluginEvent', eventRef, sourceContractVersion: 1,
      observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
        machineId: 'machine-1', materializationId: 'materialization-1', pluginId: eventRef.pluginId,
      } } };
    const stored = { ...facts, v: 1 };
    expect(AutomationPluginEventDefinitionTriggerSchema.parse(event).filter).toEqual(filter);
    expect(AutomationEventTriggerDefinitionStoredPayloadV1Schema.parse(stored).filter).toEqual(filter);
    expect(AutomationEventTriggerDefinitionStoredPayloadV1Schema.safeParse({ ...stored, preflightFilter: filter }).success).toBe(false);
    expect(AutomationPluginEventDefinitionTriggerSchema.safeParse({ ...event, preflightFilter: filter }).success).toBe(false);
    expect(AutomationScheduleTriggerSchema.safeParse({ kind: 'schedule',
      schedule: { kind: 'interval', scheduleExpr: null, everyMs: 300_000, timezone: null },
      preflightFilter: filter }).success).toBe(false);
  });

  it('opens the shipped Check first outputs as named fields', () => {
    const starters = WORKFLOW_STARTER_EXAMPLES_V1.filter(example => example.key.startsWith('check-first-'));
    expect(starters).toHaveLength(5);
    for (const { key, definition } of starters) {
      const check = definition.blocks.find(block => block.kind === 'code');
      expect(check?.kind, key).toBe('code');
      if (check?.kind !== 'code') continue;
      expect(projectWorkflowResultFields(check.output), key).toMatchObject({
        kind: 'fields',
        closed: false,
        fields: expect.arrayContaining([
          expect.objectContaining({ name: 'outcome', type: 'choice', choices: ['no_work', 'continue'], required: true }),
          expect.objectContaining({ name: 'fingerprint', type: 'text', required: true }),
          expect.objectContaining({ name: 'summary', type: 'text', required: true }),
        ]),
      });
    }
  });

  it('ships all 5 read-only-first check-first starter templates that validate cleanly and never auto-merge', () => {
    const requiredKeys = [
      'check-first-ci-failure',
      'check-first-sentry-regression',
      'check-first-deployment-health',
      'check-first-dependency-advisory',
      'check-first-flaky-test-evidence',
    ] as const;

    for (const key of requiredKeys) {
      const template = WORKFLOW_STARTER_EXAMPLES_V1.find((ex) => ex.key === key);
      expect(template, `Missing starter template ${key}`).toBeDefined();
      const validation = validateWorkflowDefinition(template!.definition);
      expect(validation.valid, `Template ${key} failed validation: ${JSON.stringify(validation.issues)}`).toBe(true);
      const serialized = JSON.stringify(template!.definition);
      expect(serialized).toContain('"kind":"finish"');
      expect(serialized).toContain('"outcome":"no_work"');
      expect(serialized.toLowerCase()).not.toContain('auto-merge');
      expect(WorkflowBlockSchema.safeParse(template!.definition.blocks[0]).success).toBe(true);
    }
  });

  it('materializes, projects destinations, edits, and validates code and finish blocks cleanly', async () => {
    const def = WorkflowDefinitionV1Schema.parse({
      version: 1,
      inputs: [{ name: 'repo', valueType: 'string', required: false, default: 'happier' }],
      defaults: {
        conversation: { kind: 'existing_session', sessionId: 'session-default', machineId: 'machine-1' },
      },
      observationFingerprint: { kind: 'result', producer: { blockId: 'check' }, path: ['fingerprint'] },
      blocks: [
        {
          kind: 'code',
          id: 'check',
          name: 'Check repo',
          code: 'return { hasWork: false, fingerprint: "abc", note: "clean" };',
          input: [{ kind: 'input', name: 'repo' }],
          output: {
            kind: 'json',
            schema: {
              type: 'object',
              properties: {
                hasWork: { type: 'boolean' },
                fingerprint: { type: 'string' },
                note: { type: 'string' },
              },
              additionalProperties: false,
            },
          },
          onFailure: {
            then: 'stop',
            steps: [{ kind: 'finish', id: 'fallback-finish', outcome: 'no_work' }],
          },
        },
        {
          kind: 'finish',
          id: 'done-early',
          name: 'Nothing to do',
          outcome: 'no_work',
          summary: { kind: 'result', producer: { blockId: 'check' }, path: ['note'] },
          onlyWhen: {
            kind: 'compare',
            operator: 'eq',
            left: { kind: 'result', producer: { blockId: 'check' }, path: ['hasWork'] },
            right: { kind: 'literal', value: false },
          },
        },
      ],
    });

    // 1. Leaf traversal & destination projection: code and finish are included; finish never inherits session destinations.
    expect(collectWorkflowLeavesV1(def).map((leaf) => [leaf.id, leaf.kind])).toEqual([
      ['check', 'code'],
      ['fallback-finish', 'finish'],
      ['done-early', 'finish'],
    ]);
    const destinations = deriveWorkflowDestinationsV1({ definition: def });
    expect(destinations.leaves.find((entry) => entry.blockId === 'done-early')?.sessionIds).toEqual([]);
    expect(destinations.leaves.find((entry) => entry.blockId === 'check')?.sessionIds).toEqual(['session-default']);

    // 2. Materialization succeeds for code + finish without adding execution onto finish blocks.
    const materialized = await materializeWorkflowAcceptedSnapshotV1({
      purpose: 'run',
      definition: def,
      context: {
        source: { kind: 'inline' },
        inputs: { repo: 'happier' },
        machineId: 'machine-1',
        executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-1', directory: '/project', checkoutRootPath: '/project' } },
        origin: { kind: 'direct' },
        authorization: { principal: { kind: 'host' } },
      },
      admission: { kind: 'user', admitLeaf: async () => ({ allowed: true }) },
      effects: {
        readWorkflowDefinition: async () => null,
        resolveTargetAvailability: async () => true,
      },
    });
    expect(materialized.ok).toBe(true);
    if (materialized.ok) {
      expect(materialized.snapshot.materializedLeaves.map((entry) => [entry.blockId, entry.kind])).toEqual([
        ['check', 'code'],
        ['fallback-finish', 'finish'],
        ['done-early', 'finish'],
      ]);
      const finishSidecar = materialized.snapshot.materializedLeaves.find((entry) => entry.blockId === 'done-early');
      expect(finishSidecar?.selection).toEqual({});
      const concreteFinish = materialized.snapshot.definition.blocks[1];
      expect(concreteFinish?.kind).toBe('finish');
      expect('execution' in (concreteFinish ?? {})).toBe(false);
    }

    // 3. Edit helpers handle code (with onFailure) and finish cleanly.
    const draft: WorkflowDefinitionDraftV1 = { name: 'Check-first', inputs: def.inputs, defaults: def.defaults, blocks: def.blocks };
    const updatedNested = updateWorkflowBlock(draft, 'fallback-finish', (block) => ({ ...block, name: 'Fallback quiet finish' }));
    expect(updatedNested.blocks[0]?.kind === 'code' && updatedNested.blocks[0].onFailure?.steps?.[0]?.name).toBe('Fallback quiet finish');
    const updatedFinish = updateWorkflowBlock(draft, 'done-early', (block) => ({ ...block, name: 'Quiet exit' }));
    expect(updatedFinish.blocks[1]?.name).toBe('Quiet exit');
    expect(moveWorkflowBlock(draft, 'done-early', 'in')).toBe(draft);

    const rewrittenCode = rewriteWorkflowBlockReferences(def.blocks[0]!, {
      reference: (ref) => (ref.kind === 'input' && ref.name === 'repo' ? { ...ref, name: 'project' } : ref),
      producer: (producer) => producer,
      inputName: (name) => (name === 'repo' ? 'project' : name),
      child: (child) => child,
    });
    expect(rewrittenCode.kind === 'code' && rewrittenCode.input[0]).toEqual({ kind: 'input', name: 'project', path: [] });
    const rewrittenFinish = rewriteWorkflowBlockReferences(def.blocks[1]!, {
      reference: (ref) => (ref.kind === 'result' && ref.producer.blockId === 'check'
        ? { ...ref, producer: { ...ref.producer, blockId: 'inspect' } }
        : ref),
      producer: (producer) => producer,
      inputName: (name) => name,
      child: (child) => child,
    });
    expect(rewrittenFinish.kind === 'finish' && rewrittenFinish.summary).toEqual({
      kind: 'result',
      producer: { blockId: 'inspect', scope: { kind: 'current' } },
      path: ['note'],
    });

    // 4. Validation catches broken observationFingerprint and finish.summary references.
    const invalidDef = WorkflowDefinitionV1Schema.parse({
      ...def,
      observationFingerprint: { kind: 'result', producer: { blockId: 'missing-producer' }, path: ['id'] },
      blocks: [
        def.blocks[0]!,
        {
          kind: 'finish',
          id: 'done-early',
          outcome: 'no_work',
          summary: { kind: 'result', producer: { blockId: 'missing-summary-producer' }, path: ['text'] },
        },
      ],
    });
    const invalidResult = validateWorkflowDefinition(invalidDef);
    expect(invalidResult.valid).toBe(false);
    expect(invalidResult.issues.some((issue) => issue.path === '/observationFingerprint/producer/blockId' && issue.blockId === undefined)).toBe(true);
    expect(invalidResult.issues.some((issue) => issue.path === '/blocks/1/summary/producer/blockId' && issue.blockId === 'done-early')).toBe(true);
  });

  it('STARTERS-01: check-first templates inspect trigger and source facts', async () => {
    const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as new (
      ...args: string[]
    ) => (input: unknown, steps: Record<string, unknown>, trigger: unknown) => Promise<Record<string, unknown>>;

    const cases: ReadonlyArray<Readonly<{
      key: string;
      healthy: Readonly<{ input: unknown; trigger: unknown }>;
      actionable: Readonly<{ input: unknown; trigger: unknown }>;
      dataField: string;
    }>> = [
      {
        key: 'check-first-sentry-regression',
        healthy: { input: ['resolved', null], trigger: { phase: 'resolved', issueRef: null } },
        actionable: { input: ['open', { id: 'SENTRY-42' }], trigger: { phase: 'open', issueRef: { id: 'SENTRY-42' } } },
        dataField: 'issue',
      },
      {
        key: 'check-first-dependency-advisory',
        healthy: { input: [], trigger: null },
        actionable: { input: [{ id: 'GHSA-1234', package: 'lodash' }], trigger: null },
        dataField: 'advisories',
      },
      {
        key: 'check-first-flaky-test-evidence',
        healthy: { input: [], trigger: null },
        actionable: { input: [{ name: 'auth.spec.ts' }], trigger: null },
        dataField: 'flakes',
      },
    ];

    for (const c of cases) {
      const template = WORKFLOW_STARTER_EXAMPLES_V1.find((ex) => ex.key === c.key);
      expect(template, `Missing ${c.key}`).toBeDefined();
      const checkBlock = template!.definition.blocks[0];
      expect(checkBlock?.kind, `${c.key} first block must be code`).toBe('code');
      if (checkBlock?.kind !== 'code') continue;
      const runCheck = new AsyncFunction('input', 'steps', 'trigger', '"use strict";\n' + checkBlock.code);
      const healthyResult = await runCheck(c.healthy.input, {}, c.healthy.trigger);
      expect(healthyResult.outcome, `${c.key} healthy`).toBe('no_work');
      const actionableResult = await runCheck(c.actionable.input, {}, c.actionable.trigger);
      expect(actionableResult.outcome, `${c.key} actionable`).toBe('continue');
      expect(String(actionableResult[c.dataField] ?? '').length, `${c.key} ${c.dataField}`).toBeGreaterThan(0);
      expect(actionableResult.fingerprint, `${c.key} distinct fingerprint`).not.toBe(healthyResult.fingerprint);
    }
  });

  it('uses the scheduled readiness result to distinguish healthy, unhealthy and unverified-backup observations', async () => {
    const starter = WORKFLOW_STARTER_EXAMPLES_V1.find(example => example.key === 'check-first-deployment-health')!;
    const readiness = starter.definition.blocks.find(block => block.kind === 'action' && block.actionId === 'projects.readiness.read');
    const decision = starter.definition.blocks.find(block => block.kind === 'code');
    expect(readiness?.kind).toBe('action');
    if (readiness?.kind !== 'action' || decision?.kind !== 'code') throw new Error('missing_readiness_decision');
    expect(starter.definition.blocks.indexOf(readiness)).toBeLessThan(starter.definition.blocks.indexOf(decision));
    expect(decision.input[0]).toEqual({ kind: 'result', producer: { blockId: readiness.id, scope: { kind: 'current' } }, path: [] });
    expect(starter.definition.inputs).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'readinessScope', required: true }),
    ]));
    const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as new (
      ...args: string[]
    ) => (input: unknown, steps: Record<string, unknown>, trigger: unknown) => Promise<Record<string, unknown>>;
    const run = new AsyncFunction('input', 'steps', 'trigger', '"use strict";\n' + decision.code);
    const project = { serverId: 'home', projectId: 'project' };
    const healthy = { kind: 'health', owner: 'healthChecks', environmentId: 'env', status: 'ready',
      reason: PROJECT_READINESS_HEALTH_CHECKS_OBSERVED_REASON_V1 };
    const unhealthy = { ...healthy, status: 'actionNeeded', reason: 'probe_failed' };
    const backup = { kind: 'backups', owner: 'deploymentBackups', environmentId: 'env', status: 'actionNeeded', reason: 'no_verified_backup_yet' };
    const healthyRun = await run([{ ...project, status: 'ready', facts: [healthy] }, [], []], {}, null);
    expect(healthyRun).toMatchObject({ outcome: 'no_work', findings: '' });
    const unhealthyRun = await run([{ ...project, status: 'actionNeeded', facts: [unhealthy] }, [], []], {}, null);
    expect(unhealthyRun).toMatchObject({ outcome: 'continue', findings: JSON.stringify([unhealthy]) });
    const unverifiedRun = await run([{ ...project, status: 'actionNeeded', facts: [healthy, backup] }, [], []], {}, null);
    expect(unverifiedRun).toMatchObject({ outcome: 'continue', findings: JSON.stringify([backup]) });
    expect(new Set([healthyRun.fingerprint, unhealthyRun.fingerprint, unverifiedRun.fingerprint]).size).toBe(3);
    await expect(run([], {}, { health: { status: 'healthy' } })).rejects.toMatchObject({ code: 'source_unavailable' });
    await expect(run([{ ...project, status: 'ready', facts: [{ ...healthy, reason: 'health_checks_configured',
      healthCoverage: { sourceRevision: 'current', observerMachineId: 'controller', checkCount: 1, domains: [] },
    }] }, [], []], {}, null)).rejects.toMatchObject({ code: 'source_unavailable' });
    await expect(run([{ ...project, status: 'unavailable', facts: [{ ...healthy, status: 'unavailable' }] }, [], []], {}, null))
      .rejects.toMatchObject({ code: 'source_unavailable' });
  });

  it('checks missed occurrences from explicitly selected Backup Automations despite healthy receipts', async () => {
    const starter = WORKFLOW_STARTER_EXAMPLES_V1.find(example => example.key === 'check-first-deployment-health')!;
    const schedules = starter.definition.blocks.find(block => block.kind === 'loop');
    expect(schedules?.kind).toBe('loop');
    if (schedules?.kind !== 'loop') throw new Error('missing_backup_schedules');
    expect(starter.definition.inputs).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'backupAutomationIds', required: true }),
    ]));
    expect(schedules.repetition).toMatchObject({ kind: 'items', items: { kind: 'input', name: 'backupAutomationIds' } });
    const read = schedules.body.find(block => block.kind === 'action');
    expect(read).toMatchObject({ kind: 'action', actionId: 'workflow.trigger.list',
      input: { automationId: { kind: 'item', field: 'value' } } });
    if (read?.kind !== 'action') throw new Error('missing_backup_schedule_read');
    expect(read.input.review).toBeUndefined();
    const decision = starter.definition.blocks.find(block => block.kind === 'code');
    if (decision?.kind !== 'code') throw new Error('missing_readiness_decision');
    expect(decision.input).toContainEqual({ kind: 'result', producer: { blockId: schedules.id, scope: { kind: 'current' } }, path: [] });
    const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as new (
      ...args: string[]
    ) => (input: unknown, steps: Record<string, unknown>, trigger: unknown) => Promise<Record<string, unknown>>;
    const run = new AsyncFunction('input', 'steps', 'trigger', '"use strict";\n' + decision.code);
    const healthy = { facts: [{ kind: 'health', status: 'ready', reason: PROJECT_READINESS_HEALTH_CHECKS_OBSERVED_REASON_V1 },
      { kind: 'backups', status: 'ready' }] };
    const occurrence = { triggerId: 'schedule', dueAt: 1_800_000_000_000, lastRunAt: null };
    const scheduleResult = (missedSchedules: unknown[]) => [{ index: 0, status: 'completed', results: {
      other: { sets: [{ automationId: 'other-backup', health: 'available', missedSchedules: [occurrence] }] },
      [read.id]: { sets: [{ automationId: 'backup', health: 'available', missedSchedules }] },
    } }];
    expect(await run([healthy, scheduleResult([]), ['backup']], {}, null)).toMatchObject({ outcome: 'no_work' });
    const missed = await run([healthy, scheduleResult([occurrence]), ['backup']], {}, null);
    expect(missed).toMatchObject({ outcome: 'continue' });
    expect(JSON.parse(String(missed.findings))).toContainEqual({ kind: 'backups', reason: 'backup_schedule_missed',
      automationId: 'backup', ...occurrence });
  });

  it('D1-FD1: check-first starters declare required source inputs and reject missing source payloads instead of silent no_work', async () => {
    const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as new (
      ...args: string[]
    ) => (input: unknown, steps: Record<string, unknown>, trigger: unknown) => Promise<Record<string, unknown>>;
    const starterKeys = [
      'check-first-ci-failure',
      'check-first-sentry-regression',
      'check-first-dependency-advisory',
      'check-first-flaky-test-evidence',
    ] as const;

    for (const key of starterKeys) {
      const template = WORKFLOW_STARTER_EXAMPLES_V1.find((ex) => ex.key === key);
      expect(template, `Missing ${key}`).toBeDefined();
      const checkBlock = template!.definition.blocks[0];
      expect(checkBlock?.kind, `${key} first block must be code`).toBe('code');
      if (checkBlock?.kind !== 'code') continue;
      const runCheck = new AsyncFunction('input', 'steps', 'trigger', '"use strict";\n' + checkBlock.code);
      await expect(runCheck(key === 'check-first-sentry-regression' ? [] : undefined, {}, null), `${key} missing source data`)
        .rejects.toMatchObject({ code: 'source_unavailable' });
      if (key === 'check-first-ci-failure') {
        await expect(runCheck(['acme/widgets', {
          pullRequestNumber: 42, headSha: 'old', currentHeadSha: 'new', selection: 'required', state: 'failed', complete: true,
        }], {}, null))
          .rejects.toMatchObject({ code: 'source_unavailable' });
      }
      if (key === 'check-first-sentry-regression') {
        await expect(runCheck(['open', null], {}, null)).rejects.toMatchObject({ code: 'source_unavailable' });
      }
      if (!template!.eventSeed) {
        expect(template!.definition.inputs.some((inp) => inp.required === true), `${key} required input`).toBe(true);
      }
    }
  });

  it('D1-R8: derives command-equivalent default permission ceiling when a Workflow contains kind: code blocks', () => {
    const codeOnly = WorkflowDefinitionV1Schema.parse({
      version: 1,
      inputs: [],
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      blocks: [
        {
          kind: 'code',
          id: 'check',
          code: 'return { outcome: "no_work" };',
          timeoutMs: 10_000,
          input: [],
        },
      ],
    });
    expect(deriveWorkflowAcceptedPermissionCeilingV1(codeOnly)).toBe('default');
  });
});
