import { describe, expect, it, vi } from 'vitest';
import { captureConsoleText, captureStdout } from '@/testkit/logger/captureOutput';
import { handleAutomationCommand } from './automation';
import { createActionExecutor, createWorkflowActionExecutor, createWorkflowDefinitionActions, createWorkflowTriggerActions } from '@happier-dev/protocol/actions';
import type { ActionExecutorDeps } from '@happier-dev/protocol';
import { ActionsSettingsV1Schema,  isActionEnabledByActionsSettings } from '@happier-dev/protocol';
import { publishServerHttpRuntimeOrigin } from '@/api/client/serverHttpBaseUrl';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, resolveAccountContentSecretKey,
  sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';

// Configuration is the process/environment Home boundary; the Action owner stays real.
vi.mock('@/configuration', () => ({ configuration: { activeServerId: 'manual-home', apiServerUrl: 'https://manual-home.example' } }));

function runExecutor(runNow: NonNullable<Parameters<typeof createWorkflowTriggerActions>[0]['automations']['runNow']>, ports: Partial<ActionExecutorDeps> = {}) {
  const unavailable = async (): Promise<never> => { throw new Error('Unexpected persistence operation'); };
  const definitions = createWorkflowDefinitionActions({ artifactStore: { read: unavailable, list: unavailable,
    create: unavailable, update: unavailable, delete: unavailable }, encodeListCursor: (row) => row.artifactId,
    assertDefinitionWriteAllowed: unavailable });
  const triggers = createWorkflowTriggerActions({ automations: { list: unavailable, listDetails: unavailable, get: async () => null, create: unavailable,
    reconcile: unavailable, delete: unavailable, runNow }, newId: () => 'unused', openContext: unavailable,
    sealContext: unavailable, resolveWorkflow: unavailable });
  const settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'workflow.trigger.run_now': ['cli'] } });
  return createActionExecutor({ ...createUnavailableActionTransportDeps(),
    readActionsSettings: () => settings,
    ...ports, workflowAction: createWorkflowActionExecutor({ definitions, triggers,
    isWorkflowFeatureEnabled: () => true, runs: { execute: unavailable } }) });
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

  it('lists automations with stable ids in human and JSON output', async () => {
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
        triggers: [],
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
          automations: [{ id: 'automation-2', name: 'Nightly review', enabled: false }],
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

  it('pauses and resumes an automation through canonical workflow.trigger.update Action admission', async () => {
    const pausedSet = {
      automationId: 'automation-1',
      revision: 4,
      enabled: false,
      health: 'available' as const,
      triggers: [],
    };
    const resumedSet = { ...pausedSet, revision: 5, enabled: true };
    const execute = vi.fn(async (actionId: string, input: unknown) => {
      if (actionId === 'workflow.trigger.list') {
        expect(input).toEqual({ automationId: 'automation-1' });
        return { ok: true as const, result: { sets: [{ ...pausedSet, revision: 3, enabled: true }] } };
      }
      if (actionId === 'workflow.trigger.update') {
        const record = input as { patch: { enabled: boolean } };
        return { ok: true as const, result: { set: record.patch.enabled ? resumedSet : pausedSet } };
      }
      throw new Error(`Unexpected action ${actionId}`);
    });
    const deps = {
      readCredentialsFn: async () => ({ token: 'token-1' } as never),
      listAutomationDefinitionsFn: vi.fn(),
      createExecutorFn: () => ({ execute }),
    };

    // Omitting --expected-revision reads the current revision through workflow.trigger.list first.
    const pauseJson = captureStdout();
    try {
      await handleAutomationCommand(['pause', 'automation-1', '--json'], deps);
      expect(JSON.parse(pauseJson.text())).toMatchObject({
        ok: true,
        kind: 'automation_pause',
        data: { set: pausedSet },
      });
    } finally {
      pauseJson.restore();
    }
    expect(execute).toHaveBeenNthCalledWith(
      1,
      'workflow.trigger.list',
      { automationId: 'automation-1' },
      expect.objectContaining({ surface: 'cli', authority: 'present_user', serverId: 'manual-home' }),
    );
    expect(execute).toHaveBeenNthCalledWith(
      2,
      'workflow.trigger.update',
      { automationId: 'automation-1', expectedRevision: 3, patch: { enabled: false } },
      expect.objectContaining({ surface: 'cli', authority: 'present_user', serverId: 'manual-home' }),
    );

    // Passing --expected-revision directly skips the list read and sends strict CAS update.
    execute.mockClear();
    const resumeHuman = captureConsoleText();
    try {
      await handleAutomationCommand(['resume', 'automation-1', '--expected-revision', '4', '--trigger-id', 'trigger-9'], deps);
      expect(resumeHuman.text()).toContain('Resumed automation automation-1');
    } finally {
      resumeHuman.restore();
    }
    expect(execute).toHaveBeenCalledExactlyOnceWith(
      'workflow.trigger.update',
      { automationId: 'automation-1', triggerId: 'trigger-9', expectedRevision: 4, patch: { enabled: true } },
      expect.objectContaining({ surface: 'cli', authority: 'present_user', serverId: 'manual-home' }),
    );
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
