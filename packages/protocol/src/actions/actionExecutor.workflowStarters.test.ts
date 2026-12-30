import { describe, expect, it } from 'vitest';

import { createActionExecutor } from './actionExecutor.js';
import { getWorkflowStarterExamplesV1 } from '../workflows/builtins/examples.js';
import { WorkflowStarterExampleV1Schema, WorkflowStartersListResultV1Schema, WorkflowStartersResolveResultV1Schema } from '../workflows/builtins/starterActionsV1.js';
import { MachineServiceExecInputV1Schema } from '../local/services/serviceExecV1.js';
import { createWorkflowActionExecutor } from './executor/workflowAccountActions.js';
import { createWorkflowDefinitionActions, type WorkflowDefinitionArtifactOperations } from './executor/workflowDefinitions.js';
import { WorkflowDefinitionGetResultV1Schema } from '../workflows/actionsV1.js';
function readyExample(result: unknown) {
  const resolved = WorkflowStartersResolveResultV1Schema.parse(result);
  if (resolved.status !== 'ready') throw new Error('The starter must resolve');
  return resolved.example;
}

const listActionId = 'workflow.starters.list';
const resolveActionId = 'workflow.starters.resolve';

describe('workflow authoring starters through Actions', () => {
  it('opens Restart when needed as an unsaved schedule using Setup facts and the ordinary reboot Action', async () => {
    const executor = createActionExecutor({});
    const listed = await executor.execute(listActionId, {}, { surface: 'agent' });
    expect(listed).toMatchObject({ ok: true, result: { examples: expect.arrayContaining([
      expect.objectContaining({ key: 'restart-when-needed' }),
    ]) } });
    const resolved = await executor.execute(resolveActionId, { key: 'restart-when-needed' }, { surface: 'ui' });
    expect(resolved).toMatchObject({ ok: true, result: { status: 'ready' } });
    if (!resolved.ok) throw new Error('Restart starter must resolve');
    const example = readyExample(resolved.result);
    expect(example.trigger).toMatchObject({ kind: 'schedule', enabled: false });
    const rebootNeeded = {
      kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } },
      path: ['updates', 'observation', 'rebootNeeded'],
    };
    expect(example.definition.blocks).toMatchObject([
      { kind: 'action', id: 'check', actionId: 'machines.setup.plan', input: {
        homeId: { kind: 'input', name: 'serverId' }, machineId: { kind: 'input', name: 'machineId' },
        mode: { kind: 'literal', value: 'check' }, updates: { kind: 'literal', value: { scope: 'all' } },
      } },
      { kind: 'action', actionId: 'machines.reboot', onlyWhen: {
        kind: 'all', conditions: [
          { kind: 'exists', value: rebootNeeded },
          { kind: 'compare', operator: 'eq', left: rebootNeeded, right: { kind: 'literal', value: true } },
        ],
      }, input: { expectedInstallationId: { kind: 'input', name: 'expectedInstallationId' } } },
    ]);
    expect(example).not.toHaveProperty('sessionTarget');
  });

  it.each(['backup-verify', 'nightly-backups', 'restore-drill', 'daily-health-digest'])('resolves %s without a Session through the public starter Actions', async (key) => {
    let stored: Awaited<ReturnType<WorkflowDefinitionArtifactOperations['read']>> = null;
    const unused = (): never => { throw new Error('authoring_starts_no_run_or_trigger'); };
    // Artifact persistence is the system boundary; catalog resolution, semantic
    // admission, serialization and the create/read Action path remain real.
    const definitions = createWorkflowDefinitionActions({ artifactStore: {
      read: async id => stored?.artifactId === id ? stored : null,
      create: async input => {
        stored = { artifactId: input.artifactId, header: input.header, body: input.body,
          revision: { headerVersion: 1, bodyVersion: 1 }, ownerAccountId: 'account', access: 'owner' };
      },
      list: unused, update: unused, delete: unused,
    }, encodeListCursor: unused });
    const executor = createActionExecutor({ workflowAction: createWorkflowActionExecutor({
      isWorkflowFeatureEnabled: () => true, definitions, runs: { execute: unused },
    }) });
    const context = { surface: 'cli' as const };
    expect(await executor.execute(listActionId, {}, context)).toMatchObject({ ok: true, result: {
      examples: expect.arrayContaining([expect.objectContaining({ key })]),
    } });
    const resolved = await executor.execute(resolveActionId, { key }, context);
    expect(resolved).toMatchObject({ ok: true, result: { status: 'ready', example: { key } } });
    if (!resolved.ok || !resolved.result || typeof resolved.result !== 'object' || !('example' in resolved.result)) {
      throw new Error('The backup starter must resolve through the real catalog');
    }
    const example = readyExample(resolved.result);
    if (key === 'daily-health-digest') {
      const digest = example.definition.blocks[0];
      expect(digest).toMatchObject({ kind: 'parallel', failurePolicy: 'collect_outcomes', branches: [
        { blocks: [{ kind: 'action', actionId: 'projects.readiness.read' }] },
        { blocks: [{ kind: 'loop', repetition: { kind: 'items', items: { kind: 'input', name: 'backupAutomationIds' } },
          body: [{ kind: 'action', actionId: 'workflow.trigger.list' }] }] },
        { blocks: [{ kind: 'action', actionId: 'workflow.run.summaries', input: {
          automationIds: { kind: 'input', name: 'backupAutomationIds' },
        } }] },
      ] });
      const schedules = digest?.kind === 'parallel' ? digest.branches[1]?.blocks[0] : undefined;
      const scheduleRead = schedules?.kind === 'loop' ? schedules.body[0] : undefined;
      expect(scheduleRead?.kind === 'action' && scheduleRead.input).toEqual({ automationId: { kind: 'item', field: 'value' } });
      expect(example.definition.inputs.map(input => input.name)).toEqual(['readinessScope', 'backupAutomationIds']);
    } else if (key === 'restore-drill') {
      expect(example.definition.blocks[0]).toMatchObject({ kind: 'parallel', failurePolicy: 'fail_stop' });
      expect(example.definition.inputs.map(field => field.name)).toEqual(expect.arrayContaining([
        'backupTarget', 'restoreSource', 'drillTarget', 'restoreDestination', 'verificationLevel', 'dataCheck',
      ]));
    } else expect(example.definition.blocks[0]).toMatchObject({ kind: 'action',
      actionId: key === 'backup-verify' ? 'deployments.backups.verify' : 'deployments.environments.get' });
    if (key === 'nightly-backups') {
      expect(example.definition.blocks).toMatchObject([
        { kind: 'action', id: 'current', actionId: 'deployments.environments.get', input: {
          serverId: { kind: 'input', name: 'backupEnvironment', path: ['serverId'] },
          environmentId: { kind: 'input', name: 'backupEnvironment', path: ['environmentId'] },
          includeBackupTarget: { kind: 'literal', value: 'required' },
        } },
        { kind: 'action', id: 'backup', actionId: 'deployments.backups.run', input: {
          environmentId: { kind: 'result', producer: { blockId: 'current', scope: { kind: 'current' } }, path: ['backupTarget', 'environmentId'] },
        } },
        { kind: 'loop', repetition: { kind: 'items', execution: 'sequential', failurePolicy: 'fail_stop',
          items: { kind: 'result', producer: { blockId: 'backup', scope: { kind: 'current' } }, path: ['manifests'] } },
          body: [{ kind: 'action', actionId: 'deployments.backups.verify', input: {
            environmentId: { kind: 'result', producer: { blockId: 'current', scope: { kind: 'outer', levels: 1 } }, path: ['backupTarget', 'environmentId'] },
            backupOperationId: { kind: 'result', producer: { blockId: 'backup', scope: { kind: 'outer', levels: 1 } }, path: ['operationId'] },
            snapshotId: { kind: 'item', field: 'value', path: ['snapshot', 'snapshotId'] },
          } }] },
        { kind: 'action', actionId: 'deployments.backups.prune', input: { retention: {
          kind: 'result', producer: { blockId: 'current', scope: { kind: 'current' } }, path: ['backupPolicy', 'retention'] } } },
      ]);
      expect(example.definition.inputs).toEqual([
        { name: 'backupEnvironment', valueType: 'json', required: true },
        { name: 'verificationLevel', valueType: 'string', required: true },
      ]);
    }
    expect(example).not.toHaveProperty('sessionTarget');
    expect(example).not.toHaveProperty('triggerSeed');
    const definitionId = '11111111-1111-4111-8111-111111111111';
    expect(await executor.execute('workflow.definition.create', { definitionId,
      definition: example.definition, metadata: { title: key } }, context))
      .toMatchObject({ ok: true, result: { definitionId } });
    const read = await executor.execute('workflow.definition.get', { definitionId }, context);
    expect(read).toMatchObject({ ok: true });
    if (!read.ok) throw new Error('The saved starter must be readable');
    const saved = WorkflowDefinitionGetResultV1Schema.parse(read.result).definition;
    expect(saved.blocks).toMatchObject(example.definition.blocks);
    if (key === 'restore-drill') expect(saved.alwaysAtEnd).toMatchObject([
      { kind: 'action', id: 'cleanupServices', actionId: 'machines.services.list' },
      { kind: 'loop', repetition: { kind: 'items', items: {
        kind: 'result', producer: { blockId: 'cleanupServices', scope: { kind: 'current' } }, path: ['services'],
      } }, body: [{ kind: 'action', actionId: 'machines.services.control',
        input: { operation: { kind: 'literal', value: 'stop' } } }] },
    ]);
  });

  it('lists supported Ops starters and resolves drift as an unsaved read-only Action', async () => {
    const executor = createActionExecutor({});
    const context = { surface: 'cli' as const };
    const listed = await executor.execute(listActionId, {}, context);
    expect(listed).toMatchObject({ ok: true, result: { examples: expect.arrayContaining([
      expect.objectContaining({ key: 'check-for-drift' }),
      expect.objectContaining({ key: 'run-a-job-on-a-schedule' }),
    ]) } });
    const resolved = await executor.execute(resolveActionId, { key: 'check-for-drift' }, context);
    expect(resolved).toMatchObject({ ok: true, result: { status: 'ready', example: {
      key: 'check-for-drift', definition: { blocks: [{ kind: 'action', actionId: 'deployments.drift.read',
        input: { expectedRevision: { kind: 'input', name: 'expectedRevision' }, service: { kind: 'input', name: 'service' } } }] },
    } } });
    expect(resolved).not.toHaveProperty('result.example.trigger');
    expect(resolved).not.toHaveProperty('result.example.triggerSeed');
    expect(resolved).not.toHaveProperty('result.example.sessionTarget');
    const job = await executor.execute(resolveActionId, { key: 'run-a-job-on-a-schedule' }, context);
    expect(job).toMatchObject({ ok: true, result: { status: 'ready' } });
    if (!job.ok || !job.result || typeof job.result !== 'object' || !('example' in job.result)) {
      throw new Error('The service job starter must resolve');
    }
    const example = readyExample(job.result);
    const block = example.definition.blocks[0];
    if (block?.kind !== 'action' || block.input.argv?.kind !== 'literal' || block.input.mode?.kind !== 'literal') {
      throw new Error('The service job must retain an editable literal command and mode');
    }
    expect(block.actionId).toBe('machines.services.exec');
    const selected = { serverId: 'home', machineId: 'machine',
      target: { kind: 'current', serviceId: 'web', expectedGeneration: 'generation' } };
    expect(MachineServiceExecInputV1Schema.parse({ ...selected, argv: block.input.argv.value, mode: block.input.mode.value }))
      .toMatchObject({ ...selected, argv: expect.any(Array), mode: 'exec' });
    // A schedule on an Action-only starter needs no Session; it stays off until its inputs have values.
    expect(job).toMatchObject({ result: { example: { trigger: { kind: 'schedule', enabled: false } } } });
    expect(job).not.toHaveProperty('result.example.triggerSeed');
  });

  it('lists the unsaved catalog and resolves a schedule only with an explicit Session and timezone', async () => {
    const executor = createActionExecutor({});
    const context = { surface: 'mcp' as const };
    const catalog = getWorkflowStarterExamplesV1();
    const before = structuredClone(catalog);
    const listedFull = await executor.execute(listActionId, { includeDefinitions: true }, context);
    expect(listedFull).toEqual({
      ok: true,
      result: {
        examples: catalog.map(example => WorkflowStarterExampleV1Schema.parse(example)),
        totalCount: catalog.length,
        hasMore: false,
        definitionsIncluded: true,
      },
    });
    expect(await executor.execute(resolveActionId, { key: 'daily-summary-in-session' }, context))
      .toEqual({ ok: true, result: { status: 'requires_session' } });
    const session = { sessionId: 'chosen-session', machineId: 'chosen-machine' };
    const resolved = await executor.execute(resolveActionId, { key: 'daily-summary-in-session', session, timezone: 'Europe/Zurich' }, context);
    expect(resolved).toMatchObject({ ok: true, result: { status: 'ready', example: {
      sessionTarget: session,
      trigger: { kind: 'schedule', schedule: { timezone: 'Europe/Zurich' } },
      definition: { defaults: { conversation: { kind: 'existing_session', ...session } },
        blocks: [{ execution: { conversation: { kind: 'existing_session', ...session } } }] },
    } } });
    expect(catalog).toEqual(before);
  });

  it('keeps ordinary starters usable without a Session and binds lifecycle seeds to the selected Session', async () => {
    const executor = createActionExecutor({});
    const context = { surface: 'cli' as const };
    const example = getWorkflowStarterExamplesV1().find(entry => entry.key === 'ask-once');
    expect(await executor.execute(resolveActionId, { key: 'ask-once' }, context))
      .toEqual({ ok: true, result: { status: 'ready', example: WorkflowStarterExampleV1Schema.parse(example) } });
    const session = { sessionId: 'selected', machineId: 'machine', serverId: 'selected-home' };
    expect(await executor.execute(resolveActionId, { key: 'notify-when-agent-waits', session }, context))
      .toMatchObject({ ok: true, result: { status: 'ready', example: {
        sessionTarget: session, trigger: { kind: 'sessionLifecycle',
          subject: { kind: 'session', serverId: 'selected-home', sessionId: 'selected' }, events: ['userActionRequired'] },
      } } });
    expect(await executor.execute(resolveActionId, { key: 'daily-summary-in-session', session, timezone: null }, context))
      .toMatchObject({ ok: true, result: { status: 'ready', example: { trigger: { schedule: { timezone: null } } } } });
  });

  it('rejects unsupported keys and unknown target fields without inventing a runtime workflow reference', async () => {
    const executor = createActionExecutor({});
    const context = { surface: 'agent' as const };
    expect(await executor.execute(resolveActionId, { key: 'missing' }, context)).toMatchObject({ ok: false });
    expect(await executor.execute(resolveActionId, {
      key: 'ask-once', session: { sessionId: 'selected', machineId: 'machine', originSessionId: 'guessed' },
    }, context)).toMatchObject({ ok: false });
  });

  it('resolves deployment as an unsaved deterministic Action, never an enabled repository trigger', async () => {
    const executor = createActionExecutor({});
    const resolved = await executor.execute(resolveActionId, { key: 'deploy-on-push' }, { surface: 'cli' });
    expect(resolved).toMatchObject({ ok: true, result: { status: 'ready', example: {
      key: 'deploy-on-push', definition: { blocks: [{ kind: 'action', actionId: 'deployments.deploy',
        input: { sha: { kind: 'input', name: 'sha' }, requestKey: { kind: 'input', name: 'requestKey' },
          whenBusy: { kind: 'literal', value: 'supersede' } } }] },
    } } });
    if (!resolved.ok) throw new Error('The canonical starter must be available');
    const result = resolved.result;
    expect(result).not.toHaveProperty('example.trigger');
    expect(result).not.toHaveProperty('example.triggerSeed');
    expect(result).not.toHaveProperty('example.sessionTarget');
    expect(result).toHaveProperty('example.definition.blocks.length', 1);
  });

  it('bounds default workflow.starters.list results inline, supports cursor paging and query filtering, and preserves full starter resolution', async () => {
    const executor = createActionExecutor({});
    const context = { surface: 'mcp' as const };
    const catalog = getWorkflowStarterExamplesV1();

    const defaultListed = await executor.execute(listActionId, {}, context);
    expect(defaultListed.ok).toBe(true);
    if (!defaultListed.ok) throw new Error('Default list must succeed');
    const serializedLength = JSON.stringify(defaultListed.result).length;
    expect(serializedLength).toBeLessThan(25_000);

    const parsedDefault = WorkflowStartersListResultV1Schema.parse(defaultListed.result);
    expect(parsedDefault.definitionsIncluded).toBe(false);
    expect(parsedDefault.totalCount).toBe(catalog.length);
    expect(parsedDefault.hasMore).toBe(false);
    expect(parsedDefault.nextCursor).toBeUndefined();
    expect(parsedDefault.examples.map(entry => entry.key)).toEqual(catalog.map(entry => entry.key));
    for (const entry of parsedDefault.examples) {
      expect(entry).not.toHaveProperty('definition');
    }

    // Walk every starter across bounded pages without duplicates or omissions.
    const pagedKeys: string[] = [];
    let cursor: number | undefined = 0;
    let pages = 0;
    while (cursor !== undefined) {
      const pageRes = await executor.execute(listActionId, { limit: 7, cursor }, context);
      expect(pageRes.ok).toBe(true);
      if (!pageRes.ok) throw new Error('Paged list must succeed');
      const page = WorkflowStartersListResultV1Schema.parse(pageRes.result);
      expect(page.totalCount).toBe(catalog.length);
      expect(page.definitionsIncluded).toBe(false);
      expect(page.examples.length).toBeGreaterThan(0);
      expect(page.examples.length).toBeLessThanOrEqual(7);
      pagedKeys.push(...page.examples.map(entry => entry.key));
      pages += 1;
      if (page.hasMore) {
        expect(page.nextCursor).toBe(pagedKeys.length);
        cursor = page.nextCursor;
      } else {
        expect(page.nextCursor).toBeUndefined();
        cursor = undefined;
      }
    }
    expect(pages).toBe(Math.ceil(catalog.length / 7));
    expect(pagedKeys).toEqual(catalog.map(entry => entry.key));

    // Query filter narrows results and updates totalCount.
    const filteredRes = await executor.execute(listActionId, { query: 'backup' }, context);
    expect(filteredRes.ok).toBe(true);
    if (!filteredRes.ok) throw new Error('Filtered list must succeed');
    const filtered = WorkflowStartersListResultV1Schema.parse(filteredRes.result);
    expect(filtered.totalCount).toBe(filtered.examples.length);
    expect(filtered.examples.length).toBeGreaterThan(0);
    expect(filtered.examples.map(entry => entry.key)).toEqual(expect.arrayContaining(['backup-verify', 'nightly-backups']));

    // Oversized query strings are rejected at the schema boundary.
    expect(await executor.execute(listActionId, { query: 'a'.repeat(257) }, context)).toMatchObject({ ok: false });

    // Selected starter resolution still returns the full materialized definition (including the largest starter).
    const largestResolved = await executor.execute(resolveActionId, { key: 'deployment-data-move' }, context);
    expect(largestResolved.ok).toBe(true);
    if (!largestResolved.ok) throw new Error('Largest starter must resolve');
    const resolvedExample = readyExample(largestResolved.result);
    expect(resolvedExample.key).toBe('deployment-data-move');
    expect(resolvedExample.definition.blocks.length).toBeGreaterThan(0);
  });
});
