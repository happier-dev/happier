import { describe, expect, it, vi } from 'vitest';
import { captureConsoleText, captureStdout } from '@/testkit/logger/captureOutput';
import { handleAutomationCommand } from './automation';
import { createAccountWorkflowTriggerActions, createActionExecutor, createWorkflowActionExecutor, createWorkflowDefinitionActions, createWorkflowTriggerActions } from '@happier-dev/protocol/actions';
import type { ActionExecutorDeps } from '@happier-dev/protocol';
import { ActionsSettingsV1Schema,  isActionEnabledByActionsSettings } from '@happier-dev/protocol';
import { publishServerHttpRuntimeOrigin } from '@/api/client/serverHttpBaseUrl';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, resolveAccountContentSecretKey,
  sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import type { AutomationDefinitionDetail } from '@happier-dev/protocol/automations/automationApiV3';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationTriggerDetailSchema, AutomationTriggerListItemSchema } from '@happier-dev/protocol/automations/automationTriggerProjectionV1';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';

// Configuration is the process/environment Home boundary; the Action owner stays real.
vi.mock('@/configuration', () => ({ configuration: { activeServerId: 'manual-home', apiServerUrl: 'https://manual-home.example' } }));

const unexpectedPersistence = async (): Promise<never> => { throw new Error('Unexpected persistence operation'); };

function automationExecutor(triggers: ReturnType<typeof createWorkflowTriggerActions>, ports: Partial<ActionExecutorDeps>) {
  const definitions = createWorkflowDefinitionActions({ artifactStore: { read: unexpectedPersistence, list: unexpectedPersistence,
    create: unexpectedPersistence, update: unexpectedPersistence, delete: unexpectedPersistence },
    encodeListCursor: (row) => row.artifactId, assertDefinitionWriteAllowed: unexpectedPersistence });
  return createActionExecutor({
    ...createUnavailableActionTransportDeps(), ...ports,
    workflowAction: createWorkflowActionExecutor({
      definitions, triggers, isWorkflowFeatureEnabled: () => true, runs: { execute: unexpectedPersistence },
    }),
  });
}

function runExecutor(runNow: NonNullable<Parameters<typeof createWorkflowTriggerActions>[0]['automations']['runNow']>, ports: Partial<ActionExecutorDeps> = {}) {
  const unavailable = unexpectedPersistence;
  const triggers = createWorkflowTriggerActions({ automations: { list: unavailable, listDetails: unavailable, get: async () => null, create: unavailable,
    reconcile: unavailable, delete: unavailable, runNow }, newId: () => 'unused', openContext: unavailable,
    sealContext: unavailable, resolveWorkflow: unavailable });
  const settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'workflow.trigger.run_now': ['cli'] } });
  return automationExecutor(triggers, { readActionsSettings: () => settings, ...ports });
}

type PullRequestBinding = NonNullable<Parameters<typeof createAccountWorkflowTriggerActions>[0]['pullRequests']>;

async function retainSessionPrWatch(binding: Partial<Pick<PullRequestBinding, 'attach' | 'removeTrigger'>> = {}) {
  const sessionId = 'session-with-pr';
  const pullRequest = { repository: 'happier-dev/happier', number: 42 };
  const definition = WorkflowDefinitionV1Schema.parse({
    version: 1, blocks: [{ kind: 'action', id: 'notice', actionId: 'notifications.notify_me',
      input: { message: { kind: 'literal', value: 'PR changed' } } }],
  });
  let row: AutomationDefinitionDetail | null = null;
  let nextId = 0;
  // Home persistence and Channels are transport boundaries. Workflow admission, receipts and private content stay real.
  function storedTrigger(automationId: string, trigger: { id: string; enabled: boolean; revision: number }) {
    const envelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, automationId, triggerId: AutomationTriggerIdSchema.parse(trigger.id),
        triggerRevision: trigger.revision, triggerKind: 'prComment' },
      definition: { kind: 'prComment', pullRequest },
    });
    return AutomationTriggerDetailSchema.parse({ ...trigger, kind: 'prComment', sourceSessionId: sessionId,
      createdAt: 1, updatedAt: 1, triggerDefinitionEnvelope: JSON.stringify(envelope) });
  }
  const triggers = createAccountWorkflowTriggerActions({
    resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
    randomBytes: (length) => new Uint8Array(length).fill(1),
    newId: () => `watch-${++nextId}`,
    resolveWorkflow: async () => ({ definition }),
    resolveSession: async () => ({ project: { machineId: 'machine-one', directory: '/repo' }, nativeGoalOwner: false }),
    pullRequests: {
      listLinks: async () => [{ provider: 'github', ...pullRequest, url: 'https://github.com/happier-dev/happier/pull/42' }],
      attach: async () => undefined,
      removeTrigger: async () => undefined,
      ...binding,
    },
    automations: {
      list: async () => ({ automations: row ? [row] : [], nextCursor: null }),
      listDetails: async () => ({ automations: row ? [row] : [], nextCursor: null }),
      get: async (id) => row?.id === id ? row : null,
      delete: unexpectedPersistence,
      create: async (input) => {
        row = { id: input.automationId, name: input.name, description: input.description ?? null, enabled: input.enabled,
          targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
          scopeSessionId: input.scopeSessionId ?? null, workflowDefinitionId: input.workflowDefinitionId ?? null,
          executionRecipe: input.executionRecipe,
          assignments: (input.assignments ?? []).map(assignment => ({ machineId: assignment.machineId,
            enabled: assignment.enabled ?? true, priority: assignment.priority ?? 0, updatedAt: 1 })),
          triggers: input.triggers.map(item => storedTrigger(input.automationId, {
            id: item.triggerId, enabled: item.trigger.enabled, revision: 0,
          })),
        };
        return row;
      },
      reconcile: async (id, input) => {
        const previous = row;
        if (!previous || previous.id !== id || previous.templateVersion !== input.expectedTemplateVersion) {
          throw Object.assign(new Error('Revision conflict'), { code: 'currentness_conflict' });
        }
        row = { ...previous, templateVersion: previous.templateVersion + 1, enabled: input.enabled,
          executionRecipe: input.executionRecipe ?? previous.executionRecipe,
          triggers: input.triggers.map(item => {
            if (item.kind !== 'existing') throw new Error('Expected to update the retained trigger');
            const trigger = previous.triggers.find(candidate => candidate.id === item.triggerId);
            if (!trigger || trigger.revision !== item.expectedRevision) {
              throw Object.assign(new Error('Trigger revision conflict'), { code: 'currentness_conflict' });
            }
            return item.enabled === undefined ? trigger
              : storedTrigger(id, { id: trigger.id, revision: trigger.revision + 1, enabled: item.enabled });
          }),
        };
        return row;
      },
    },
  });
  const added = await triggers.sessionAdd({ sessionId, target: { kind: 'inline', definition },
    trigger: { kind: 'prComment', enabled: true, pullRequest } });
  const settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'workflow.trigger.update': ['cli'] } });
  const executor = automationExecutor(triggers, { readActionsSettings: () => settings });
  const deps = {
    readCredentialsFn: async () => ({ token: 'token-1' } as never),
    listAutomationDefinitionsFn: unexpectedPersistence,
    createExecutorFn: () => executor,
  };
  return { deps, triggers, sessionId, automationId: added.set.automationId, triggerId: added.triggerId!,
    revision: added.set.revision, current: () => row };
}

describe('handleAutomationCommand', () => {
  it('requests one scoped PR watch with the authored deadline through Workflow admission', async () => {
    const workflow = '541ca412-c5cb-492c-9e66-783dc5498b6b';
    const execute = vi.fn(async () => ({ ok: false as const, error: 'target_unavailable', errorCode: 'target_unavailable' }));
    await expect(handleAutomationCommand(['watch-pr', '--session', 'session-one', '--workflow', workflow,
      '--on', 'ciFailed', '--once', '--by', '2027-01-15T12:00:00Z'], {
      readCredentialsFn: async () => ({ token: 'token-1' } as never),
      listAutomationDefinitionsFn: vi.fn(),
      createExecutorFn: () => ({ execute }),
    })).rejects.toMatchObject({ code: 'target_unavailable' });
    expect(execute).toHaveBeenCalledExactlyOnceWith('workflow.trigger.add', {
      lifetimeSession: { sessionId: 'session-one' }, workflow,
      trigger: { kind: 'ciFailed', enabled: true, deadline: { kind: 'once', scheduledAt: Date.UTC(2027, 0, 15, 12) } },
    }, expect.objectContaining({ surface: 'cli', authority: 'present_user' }));
  });

  it('lists stable ids and shows a deployment Event needs setup in human and JSON output', async () => {
    const trigger = AutomationTriggerListItemSchema.parse({
      id: 'saved-trigger', revision: 1, enabled: true, createdAt: 1, updatedAt: 1, kind: 'pluginEvent',
      eventRef: { pluginId: 'happier.deployments', localId: 'deployment-succeeded' },
      sourceSelectorId: '6a5a55a0-e128-4cfd-a50c-abfe29b0b8d7', sourceContractVersion: 1,
      observation: { kind: 'checkpointedPull', watcher: null }, sourceStatus: null, sourceCatalogStatus: null,
      sourceSetupRequired: 'deploymentControllerChanged',
    });
    const listAutomationDefinitionsFn = vi.fn(async () => ({
      automations: [{
        id: 'automation-2',
        name: 'Nightly review',
        description: null,
        enabled: false,
        targetType: 'newSession' as const,
        existingSessionId: null,
        templateVersion: 1,
        lastRunAt: null,
        createdAt: 1,
        updatedAt: 2,
        assignments: [],
        triggers: [trigger],
      }],
      nextCursor: null,
    }));
    const deps = {
      readCredentialsFn: async () => ({ token: 'token-1' } as never),
      listAutomationDefinitionsFn,
      createExecutorFn: vi.fn(),
    };

    const humanOutput = captureConsoleText();
    try {
      await handleAutomationCommand(['list'], deps);
      expect(humanOutput.text()).toContain('automation-2');
      expect(humanOutput.text()).toContain('Nightly review');
      expect(humanOutput.text()).toContain('paused');
      expect(humanOutput.text()).toContain('needs setup');
    } finally {
      humanOutput.restore();
    }

    const jsonOutput = captureStdout();
    try {
      await handleAutomationCommand(['list', '--json'], deps);
      expect(JSON.parse(jsonOutput.text())).toMatchObject({
        ok: true,
        kind: 'automation_list',
        data: {
          automations: [{ id: 'automation-2', name: 'Nightly review', enabled: false,
            triggers: [{ id: trigger.id, sourceSetupRequired: 'deploymentControllerChanged' }] }],
          nextCursor: null,
        },
      });
    } finally {
      jsonOutput.restore();
    }

    expect(listAutomationDefinitionsFn).toHaveBeenNthCalledWith(1, { token: 'token-1' });
    expect(listAutomationDefinitionsFn).toHaveBeenNthCalledWith(2, { token: 'token-1' });
  });

  it.each(['plain', 'rotated'] as const)('prints retained private Workflow labels for a %s Account', async (mode) => {
    const display = { name: 'Nightly release review', description: 'Review the release branch' };
    const workflow = { workspace: { directory: '/workspace/project' }, executionTarget: { kind: 'session' }, display };
    const legacy = { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) };
    const contentRoot = new Uint8Array(32).fill(8);
    const legacyContentKey = resolveAccountContentSecretKey(legacy);
    const readHistory = vi.fn(async () => ({ legacyContentKey, predecessorContentRoots: [] }));
    const resolveAutomationEncryptionFn = vi.fn(async () => mode === 'plain' ? ({
      kind: 'available' as const, witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null },
    }) : ({
      kind: 'available' as const,
      witness: { mode: 'e2ee' as const, version: 2, contentKeyFingerprint: 'rotated' },
      material: createAccountScopedCryptoMaterialSnapshotV1({
        accountEncryptionMode: 'e2ee', material: { type: 'contentRoot', contentRoot },
      }),
      readPredecessorHistory: readHistory,
    }));
    const output = captureConsoleText();
    try {
      await handleAutomationCommand(['list'], {
        readCredentialsFn: async () => ({ token: 'token-1' } as never),
        listAutomationDefinitionsFn: async () => ({
          automations: [{
            id: 'automation-unreadable', name: 'Automation', description: null,
            enabled: false, targetType: null, existingSessionId: null, templateVersion: 1,
            lastRunAt: null, createdAt: 1, updatedAt: 2, assignments: [], triggers: [],
            executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null,
              workflow: { t: 'encrypted', c: 'unreadable' } },
          }, {
            id: 'automation-private', name: 'Automation', description: null,
            enabled: true, targetType: null, existingSessionId: null, templateVersion: 1,
            lastRunAt: null, createdAt: 1, updatedAt: 2, assignments: [], triggers: [],
            executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null,
              workflow: mode === 'plain' ? { t: 'plain', v: workflow } : {
                t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                  writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                  kind: 'automation_template_payload', material: legacy, payload: workflow,
                  randomBytes: length => new Uint8Array(length).fill(9),
                }),
              } },
          }],
          nextCursor: null,
        }),
        createExecutorFn: vi.fn(),
        resolveAutomationEncryptionFn,
      });
      expect(output.text()).toContain('Nightly release review');
      expect(output.text()).toContain('automation-unreadable\t(display unavailable)');
      expect(output.text()).not.toContain('\tAutomation\t');
    } finally {
      output.restore();
    }
    expect(resolveAutomationEncryptionFn).toHaveBeenCalledTimes(2);
    expect(readHistory).toHaveBeenCalledTimes(mode === 'rotated' ? 1 : 0);
  });

  it('forwards the opaque list cursor and prints the exact continuation command', async () => {
    const listAutomationDefinitionsFn = vi.fn(async () => ({
      automations: [],
      nextCursor: 'opaque_cursor-3',
    }));
    const deps = {
      readCredentialsFn: async () => ({ token: 'token-1' } as never),
      listAutomationDefinitionsFn,
      createExecutorFn: vi.fn(),
    };

    const humanOutput = captureConsoleText();
    try {
      await handleAutomationCommand(['list', '--cursor', 'opaque_cursor-2'], deps);
      expect(humanOutput.text()).toContain('No automations.');
      expect(humanOutput.text()).toContain(
        'happier automation list --cursor opaque_cursor-3',
      );
    } finally {
      humanOutput.restore();
    }

    expect(listAutomationDefinitionsFn).toHaveBeenCalledWith({
      token: 'token-1',
      cursor: 'opaque_cursor-2',
    });
  });

  it.each([
    ['an unknown option', ['list', '--definitely-invalid']],
    ['a missing cursor', ['list', '--cursor']],
    ['a flag token used as the cursor', ['list', '--cursor', '--json']],
  ])('rejects %s before reading credentials', async (_label, args) => {
    const readCredentialsFn = vi.fn();
    await expect(handleAutomationCommand(args, {
      readCredentialsFn,
      listAutomationDefinitionsFn: vi.fn(),
      createExecutorFn: vi.fn(),
    })).rejects.toThrow();
    expect(readCredentialsFn).not.toHaveBeenCalled();
  });

  it('runs through Action admission and preserves the complete receipt and occurrence key', async () => {
    const release = publishServerHttpRuntimeOrigin('http://127.0.0.1:48188', 'iroh');
    const receipt = { run: { id: '11111111-1111-4111-8111-111111111111', automationId: 'automation-1', revision: 1,
      triggerId: null, triggerRetired: false, state: 'queued' as const, cause: { kind: 'manual' as const, invokedAt: 1 },
      dueAt: 1, claimedAt: null, startedAt: null, finishedAt: null, claimedByMachineId: null, leaseExpiresAt: null,
      attempt: 0, errorCode: null, producedSessionId: null, executionDispatchState: null, executionAttempt: 0,
      replyHandoffState: 'none' as const, replyHandoffAttempt: 0, replyHandoffDueAt: null, createdAt: 1, updatedAt: 1 },
      workflowRun: { recipeKind: 'workflow-v2' as const, workflowRunId: '11111111-1111-4111-8111-111111111111' } };
    const runNow = vi.fn(async () => receipt);
    const executor = runExecutor(runNow);
    const deps = {
      readCredentialsFn: async () => ({ token: 'token-1' } as never),
      listAutomationDefinitionsFn: vi.fn(),
      createExecutorFn: (input: Parameters<typeof import('@/session/actions/createCliActionExecutorFromCredentials').createCliActionExecutorFromCredentials>[0]) => {
        expect(input.serverApiUrl).toBe('http://127.0.0.1:48188');
        return executor;
      },
    };
    const output = captureStdout();
    try {
      await handleAutomationCommand(
        ['run', 'automation-1', '--idempotency-key', 'ci-build-42', '--json'],
        deps,
      );
      expect(runNow).toHaveBeenCalledWith('automation-1', { idempotencyKey: 'ci-build-42' },
        expect.objectContaining({ surface: 'cli', authority: 'present_user', serverId: 'manual-home',
          actionCaller: { kind: 'host' } }));
      expect(JSON.parse(output.text())).toMatchObject({
        ok: true,
        kind: 'automation_run',
        data: receipt,
      });
    } finally {
      output.restore();
      release();
    }
  });

  it('retains an approval receipt without submitting the manual occurrence', async () => {
    const runNow = vi.fn();
    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: { 'workflow.trigger.run_now': { approvalRequiredSurfaces: ['cli'] } } });
    const executor = runExecutor(runNow, {
      readActionsSettings: () => settings,
      approvalsCreate: async () => ({ artifactId: 'manual-approval' }),
    });
    const output = captureStdout();
    try {
      await handleAutomationCommand(['run', 'automation-1', '--json'], {
        readCredentialsFn: async () => ({ token: 'token-1' } as never), listAutomationDefinitionsFn: vi.fn(), createExecutorFn: () => executor,
      });
      expect(JSON.parse(output.text())).toMatchObject({ ok: true, kind: 'automation_run', data: { kind: 'approval_request_created', artifactId: 'manual-approval' } });
      expect(runNow).not.toHaveBeenCalled();
    } finally { output.restore(); }
  });

  it('refuses a disabled Action before the occurrence transport and preserves uncertain failures', async () => {
    const runNow = vi.fn(async (): Promise<never> => { throw Object.assign(new Error('Reply lost'), { code: 'workflow_outcome_unresolved' }); });
    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: { 'workflow.trigger.run_now': { enabled: false } } });
    const deps = { readCredentialsFn: async () => ({ token: 'token-1' } as never), listAutomationDefinitionsFn: vi.fn(),
      createExecutorFn: () => runExecutor(runNow, { isActionEnabled: (id, ctx) => isActionEnabledByActionsSettings(id, settings, ctx) }) };
    await expect(handleAutomationCommand(['run', 'automation-1'], deps)).rejects.toMatchObject({ code: 'action_disabled' });
    expect(runNow).not.toHaveBeenCalled();
    await expect(handleAutomationCommand(['run', 'automation-1'], { ...deps, createExecutorFn: () => runExecutor(runNow) }))
      .rejects.toMatchObject({ code: 'workflow_outcome_unresolved' });
    expect(runNow).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed run arguments before reading credentials', async () => {
    const readCredentialsFn = vi.fn();
    await expect(handleAutomationCommand(
      ['run', 'automation-1', '--idempotency-key'],
      { readCredentialsFn, listAutomationDefinitionsFn: vi.fn(), createExecutorFn: vi.fn() },
    )).rejects.toThrow(/idempotency-key/i);
    await expect(handleAutomationCommand(
      ['run', 'automation-1', '--idempotency-key', 'é'.repeat(96)],
      { readCredentialsFn, listAutomationDefinitionsFn: vi.fn(), createExecutorFn: vi.fn() },
    )).rejects.toThrow(/idempotency-key/i);
    expect(readCredentialsFn).not.toHaveBeenCalled();
  });

  it('pauses and removes an Automation whose retained content cannot be opened', async () => {
    const unreadable: AutomationDefinitionDetail = {
      id: 'automation-unreadable', name: 'Automation', description: null, enabled: true,
      targetType: null, existingSessionId: null, templateVersion: 3, lastRunAt: null, createdAt: 1, updatedAt: 1,
      assignments: [], triggers: [],
      executionRecipe: { v: 2, templateVersion: 3, triggerEvidence: null, workflow: { t: 'encrypted', c: 'unreadable' } },
    };
    const neighbor = { ...unreadable, id: 'automation-neighbor' };
    const rows = new Map([[unreadable.id, unreadable], [neighbor.id, neighbor]]);
    const automations: Parameters<typeof createAccountWorkflowTriggerActions>[0]['automations'] = {
      list: unexpectedPersistence, listDetails: unexpectedPersistence,
      get: async (id: string) => rows.get(id) ?? null,
      create: unexpectedPersistence, reconcile: unexpectedPersistence, delete: async (id: string) => { rows.delete(id); return { ok: true }; },
      pause: async ({ id, templateVersion }: AutomationDefinitionDetail) => {
        const previous = rows.get(id);
        if (!previous || previous.templateVersion !== templateVersion) {
          throw Object.assign(new Error('Revision conflict'), { code: 'currentness_conflict' });
        }
        const row = { ...previous, enabled: false };
        rows.set(id, row);
        return { row };
      },
    };
    const triggers = createAccountWorkflowTriggerActions({
      resolveEncryption: async () => ({
        kind: 'available', witness: { mode: 'e2ee', version: 1, contentKeyFingerprint: 'current' },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        material: createAccountScopedCryptoMaterialSnapshotV1({
          accountEncryptionMode: 'e2ee', material: { type: 'contentRoot', contentRoot: new Uint8Array(32).fill(1) },
        }),
      }),
      randomBytes: length => new Uint8Array(length).fill(1), newId: () => 'unused',
      resolveWorkflow: unexpectedPersistence, automations,
    });
    const settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'workflow.trigger.update': ['cli'] } });
    const deps = {
      readCredentialsFn: async () => ({ token: 'token-1' } as never),
      listAutomationDefinitionsFn: unexpectedPersistence,
      createExecutorFn: () => automationExecutor(triggers, { readActionsSettings: () => settings }),
    };
    const output = captureStdout();
    try {
      await handleAutomationCommand(['pause', unreadable.id, '--json'], deps);
      expect(JSON.parse(output.text())).toMatchObject({
        ok: true, kind: 'automation_pause', data: { set: { automationId: unreadable.id, enabled: false, revision: 3 } },
      });
      expect(rows.get(unreadable.id)).toEqual({ ...unreadable, enabled: false });
      expect(rows.get(neighbor.id)).toEqual(neighbor);
      await expect(handleAutomationCommand(['pause', unreadable.id, '--expected-revision', '2'], deps))
        .rejects.toMatchObject({ code: 'currentness_conflict' });
      await expect(triggers.remove({ automationId: unreadable.id }, { surface: 'ui', authority: 'present_user' }))
        .resolves.toMatchObject({ automationId: unreadable.id, deleted: true });
      expect([...rows.keys()]).toEqual([neighbor.id]);
    } finally {
      output.restore();
    }
  });

  it('pauses and resumes a retained Session PR watch without specifying its revision', async () => {
    const watch = await retainSessionPrWatch();
    const selected = [watch.automationId, '--trigger-id', watch.triggerId];
    const output = captureConsoleText();
    try {
      await handleAutomationCommand(['pause', ...selected], watch.deps);
      expect(watch.current()).toMatchObject({ templateVersion: watch.revision + 1,
        triggers: [{ id: watch.triggerId, enabled: false }] });
      await handleAutomationCommand(['resume', ...selected], watch.deps);
      expect(watch.current()).toMatchObject({ templateVersion: watch.revision + 2,
        triggers: [{ id: watch.triggerId, enabled: true }] });
    } finally { output.restore(); }
  });

  it('refuses a stale explicit revision and a requester outside the watch Session', async () => {
    const watch = await retainSessionPrWatch();
    const output = captureConsoleText();
    try {
      await expect(handleAutomationCommand(['pause', watch.automationId, '--trigger-id', watch.triggerId,
        '--expected-revision', String(watch.revision - 1)], watch.deps))
        .rejects.toMatchObject({ code: 'currentness_conflict', details: { revision: watch.revision } });
    } finally { output.restore(); }
    const input = { automationId: watch.automationId, triggerId: watch.triggerId, expectedRevision: watch.revision, patch: { enabled: false } };
    const requester = { surface: 'agent' as const, actionCaller: { kind: 'session' as const, sessionId: 'different-session', starterDepth: 0, turnDepth: 0 } };
    await expect(watch.triggers.update(input, requester)).rejects.toMatchObject({ code: 'target_unavailable' });
    const { expectedRevision: _expectedRevision, ...unreviewed } = input;
    await expect(watch.triggers.update(unreviewed, {
      ...requester, actionCaller: { ...requester.actionCaller, sessionId: watch.sessionId },
    })).rejects.toMatchObject({ code: 'invalid_input' });
    for (const automationId of [watch.automationId, 'absent-watch']) {
      await expect(watch.deps.createExecutorFn().execute('workflow.trigger.update', { ...unreviewed, automationId }, {
        surface: 'mcp', authority: 'account_automation', interactivePresentation: 'unavailable',
      })).resolves.toMatchObject({ ok: false, errorCode: 'invalid_input' });
    }
    await expect(watch.deps.createExecutorFn().execute('workflow.trigger.update', {
      ...unreviewed, patch: { ...unreviewed.patch, actionApproval: 'automatic' },
    }, { surface: 'cli', authority: 'present_user' })).resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(watch.current()).toMatchObject({ templateVersion: watch.revision, triggers: [{ enabled: true }] });
  });

  it.each([
    { command: 'pause', success: 'Paused automation', binding: 'removeTrigger', warning: 'PR detachment', errorCode: 'target_unavailable' },
    { command: 'resume', success: 'Resumed automation', binding: 'attach', warning: 'PR attachment', errorCode: 'github_credential_unavailable' },
  ] as const)('reports a failed PR follow-up after the selected trigger commits on $command', async ({ command, success, binding, warning, errorCode }) => {
    let failBinding = false;
    const watch = await retainSessionPrWatch({ [binding]: async () => {
      if (failBinding) throw Object.assign(new Error(errorCode), { ok: false, errorCode, error: errorCode, details: { code: errorCode } });
    } });
    const selection = [watch.automationId, '--trigger-id', watch.triggerId, '--expected-revision'];
    const output = captureConsoleText();
    try {
      if (command === 'resume') {
        await handleAutomationCommand(['pause', ...selection, String(watch.revision)], watch.deps);
        expect(output.text()).toContain('Paused automation');
        expect(output.text()).not.toContain('needs attention');
      }
      failBinding = true;
      const revision = watch.revision + (command === 'resume' ? 1 : 0);
      await handleAutomationCommand([command, ...selection, String(revision)], watch.deps);
      expect(watch.current()).toMatchObject({ templateVersion: revision + 1,
        triggers: [{ id: watch.triggerId, enabled: command === 'resume' }] });
      expect(output.text()).toContain(`${success} ${watch.automationId}`);
      expect(output.text()).toContain(warning);
      expect(output.text()).toContain(errorCode);
    } finally { output.restore(); }
  });

  it('includes the typed PR binding failure in the successful pause JSON receipt', async () => {
    const errorCode = 'target_unavailable';
    const watch = await retainSessionPrWatch({ removeTrigger: async () => {
      throw Object.assign(new Error(errorCode), { ok: false, errorCode, error: errorCode, details: { code: errorCode } });
    } });
    const output = captureStdout();
    try {
      await handleAutomationCommand(['pause', watch.automationId, '--trigger-id', watch.triggerId,
        '--expected-revision', String(watch.revision), '--json'], watch.deps);
      expect(JSON.parse(output.text())).toMatchObject({ ok: true, kind: 'automation_pause', data: {
        set: { automationId: watch.automationId, revision: watch.revision + 1 },
        triggerId: watch.triggerId,
        postWriteFailure: { ok: false, errorCode, details: { code: errorCode } },
      } });
    } finally { output.restore(); }
  });

  it('rejects malformed pause/resume arguments before reading credentials', async () => {
    const readCredentialsFn = vi.fn();
    for (const args of [
      ['pause'],
      ['resume', 'automation-1', '--expected-revision', '-1'],
      ['pause', 'automation-1', '--expected-revision', 'abc'],
      ['pause', 'automation-1', '--unknown'],
    ]) {
      await expect(handleAutomationCommand(args, {
        readCredentialsFn,
        listAutomationDefinitionsFn: vi.fn(),
        createExecutorFn: vi.fn(),
      })).rejects.toThrow();
    }
    expect(readCredentialsFn).not.toHaveBeenCalled();
  });
});
