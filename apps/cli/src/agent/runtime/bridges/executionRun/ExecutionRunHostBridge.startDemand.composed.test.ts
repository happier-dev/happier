import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const filesystemReads = vi.hoisted(() => ({
  directory: '',
  inventories: 0,
  retainedPaths: new Set<string>(),
  retainedOpens: 0,
  missingRetainedPaths: [] as string[],
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { createBundledPluginPublicationFsFixture } = await import('@/plugins/projection/registry/builtIn/locators.testkit');
  return createBundledPluginPublicationFsFixture(actual);
});

// Count actual filesystem demand while preserving registry parsing, sealing,
// reconciliation, admission and native-runtime composition.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readdir: (...args: Parameters<typeof actual.readdir>) => {
      if (String(args[0]) === filesystemReads.directory) filesystemReads.inventories++;
      return actual.readdir(...args);
    },
    open: (...args: Parameters<typeof actual.open>) => {
      const path = String(args[0]);
      if (filesystemReads.retainedPaths.has(path)) filesystemReads.retainedOpens++;
      return actual.open(...args);
    },
    lstat: ((...args: Parameters<typeof actual.lstat>) => {
      const path = String(args[0]);
      return actual.lstat(...args).catch(error => {
        if (filesystemReads.directory && path.startsWith(join(filesystemReads.directory, 'state-'))
          && error?.code === 'ENOENT') filesystemReads.missingRetainedPaths.push(path);
        throw error;
      });
    }) as typeof actual.lstat,
  };
});

import { configuration } from '@/configuration';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import * as executionRunRegistry from '@/daemon/executionRunRegistry';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { indexAgentRoutingIdsByContributionIdentity, readAgentRoutingIdForContributionIdentity } from '@/plugins/projection/registry/agentRoutingIdentity';
import { withAdmittedSessionRun, type AdmittedSessionRunFixture } from './testkit/admittedSessionRun.composed';
import { deriveExecutionRunIdFromActionRequestId } from './startExecutionRun';

async function retainCompletedRun(fixture: AdmittedSessionRunFixture, runId: string) {
  const agentId = readAgentRoutingIdForContributionIdentity(indexAgentRoutingIdsByContributionIdentity(
    fixture.admittedRuntime.registry.contributes.agents), fixture.agentIdentity);
  if (!agentId) throw new Error('The admitted Agent must have a routing identity');
  await executionRunRegistry.retainExecutionRunState({ runId, callId: `call-${runId}`, sidechainId: `sidechain-${runId}`,
    sessionId: fixture.session.sessionId, depth: 0, intent: 'delegate',
    backendTarget: { kind: 'builtInAgent', agentId }, backendId: agentId,
    instructions: 'Previously completed work.', permissionMode: 'read_only', retentionPolicy: 'resumable',
    runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2 });
}

describe('ExecutionRunHostBridge new Run demand', () => {
  it.each(['execution.run.start', 'execution.run.ensure_or_start'] as const)(
    '%s starts a new Voice conversation without enumerating or opening unrelated retained Runs', async actionId => {
    await withAdmittedSessionRun({ directOwner: true, run: async fixture => {
      vi.stubEnv('HAPPIER_FEATURE_VOICE__ENABLED', '1');
      vi.stubEnv('HAPPIER_FEATURE_VOICE_AGENT__ENABLED', '1');
      const actions = createExecutionRunRpcActionExecutor({ manager: fixture.bridge!,
        context: { cwd: fixture.directory, sessionId: fixture.session.sessionId,
          getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {
            voice: { enabled: true, agent: { enabled: true } },
          } }) }) },
        isExecutionRunsEnabled: () => true,
        policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null,
          reviewBoundedTimeoutMs: null, maxTurns: null } }),
      });
      // Distinct persisted records expose inventory work; no guessed account
      // size or timing threshold is needed for the zero-demand contract.
      for (const runId of ['unrelated-retained-a', 'unrelated-retained-b']) {
        await retainCompletedRun(fixture, runId);
      }
      const directory = join(configuration.happyHomeDir, 'tmp', 'daemon-execution-runs');
      filesystemReads.retainedPaths = new Set(readdirSync(directory)
        .filter(entry => entry.startsWith('state-') && entry.endsWith('.sealed'))
        .map(entry => join(directory, entry)));
      expect(filesystemReads.retainedPaths.size).toBeGreaterThanOrEqual(2);

      filesystemReads.inventories = 0;
      filesystemReads.retainedOpens = 0;
      filesystemReads.directory = directory;
      try {
        const request = { sessionId: fixture.session.sessionId,
          backendTarget: { kind: 'agent', identity: fixture.agentIdentity }, instructions: 'Voice conversation.',
          permissionMode: 'read_only', retentionPolicy: 'resumable', intent: 'voice_agent',
          modelSelection: null, connectedServices: null,
          runClass: 'long_lived', ioMode: 'streaming', bootstrapMode: 'none', initialContextMode: 'first_turn',
          chatModelId: 'voice-model', commitModelId: 'voice-model',
        };
        const started = await actions.execute(actionId, actionId === 'execution.run.start' ? request
          : { sessionId: fixture.session.sessionId, start: request },
        { authority: 'present_user', surface: 'rpc', defaultSessionId: fixture.session.sessionId,
          runtimeAccountId: fixture.requesterWorkAttributionV1.accountId });
        expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
        const voice = fixture.bridge!.listPublic().find(run => run.intent === 'voice_agent');
        expect(voice?.error).toBeUndefined();
        expect(voice).toMatchObject({ intent: 'voice_agent', status: 'running' });
        expect(fixture.nativeOpen).toHaveBeenCalledTimes(1);
        expect({ inventories: filesystemReads.inventories, unrelatedRetainedOpens: filesystemReads.retainedOpens })
          .toEqual({ inventories: 0, unrelatedRetainedOpens: 0 });
      } finally {
        filesystemReads.directory = '';
        filesystemReads.retainedPaths.clear();
      }
      expect(fixture.bridge!.get('unrelated-retained-a')).toBeNull();
      expect(await actions.execute('execution.run.list', { sessionId: fixture.session.sessionId },
        { authority: 'present_user', surface: 'rpc', defaultSessionId: fixture.session.sessionId,
          runtimeAccountId: fixture.requesterWorkAttributionV1.accountId }))
        .toMatchObject({ ok: true });
      expect(fixture.bridge!.get('unrelated-retained-a')).toMatchObject({ status: 'succeeded' });
    } });
  });

  it('recovers a request-bound completed Run before deciding whether to start it again', async () => {
    await withAdmittedSessionRun({ directOwner: true, run: async fixture => {
      const actionRequestId = 'already-admitted-request';
      const runId = deriveExecutionRunIdFromActionRequestId(actionRequestId);
      await retainCompletedRun(fixture, runId);
      expect(fixture.bridge!.get(runId)).toBeNull();
      const started = await fixture.start({ actionRequestId: ` ${actionRequestId} ` });
      expect(started.runId).toBe(runId);
      expect(fixture.bridge!.get(runId)).toMatchObject({ status: 'succeeded' });
      expect(fixture.nativeOpen).not.toHaveBeenCalled();
    } });
  });

  it('does not repeat retained Run recovery while starting an action-bound background task', async () => {
    const agentTargetKey = 'agent:test.c42.attribution/agent';
    await withAdmittedSessionRun({ directOwner: true, accountSettings: {
      backgroundTasksDefaultRunnerV1: { v: 1, modelSelection: { agentTargetKey, providerConnectionId: null, modelId: 'default' } },
    }, run: async fixture => {
      filesystemReads.directory = join(configuration.happyHomeDir, 'tmp', 'daemon-execution-runs');
      filesystemReads.missingRetainedPaths = [];
      try {
        const started = await fixture.start({
          actionRequestId: 'new-background-run-request',
          intent: 'task',
          backendTarget: undefined,
          instructions: 'Generate a concise session title.',
          permissionMode: 'no_tools',
          retentionPolicy: 'ephemeral',
          runClass: 'bounded',
          ioMode: 'request_response',
          intentInput: { taskId: 'session_title', input: { userText: 'Review this change', currentTitle: null } },
        });
        expect(started.runId).toBe(deriveExecutionRunIdFromActionRequestId('new-background-run-request'));
        expect(filesystemReads.missingRetainedPaths).toHaveLength(3);
      } finally {
        filesystemReads.directory = '';
        filesystemReads.missingRetainedPaths = [];
      }
    } });
  });

  it('uses the shared runner for a failed feature suggestion and publishes no operation', async () => {
    const agentTargetKey = 'agent:test.c42.attribution/agent';
    await withAdmittedSessionRun({ directOwner: true, accountSettings: {
      backgroundTasksDefaultRunnerV1: { v: 1, modelSelection: { agentTargetKey, providerConnectionId: null, modelId: 'default' } },
      sessionTitleRunnerV1: { v: 1, modelSelection: { agentTargetKey: 'agent:codex', providerConnectionId: null, modelId: 'default' } },
    }, run: async fixture => {
      fixture.nativeOpen.mockRejectedValue(new Error('The Agent refused to open.'));
      const { requesterWorkAttributionV1 } = fixture;
      const started = await fixture.start({ requesterWorkAttributionV1,
        intent: 'task', backendTarget: undefined, permissionMode: 'no_tools', retentionPolicy: 'ephemeral',
        runClass: 'bounded', ioMode: 'request_response', instructions: 'Suggest features to try.',
        intentInput: { taskId: 'qa_feature_suggestion', input: { changedFiles: ['src/basket.ts'], pages: [{ name: 'basket', title: 'Basket' }] } },
      });
      await fixture.bridge!.waitForTerminal(started.runId);
      expect(fixture.nativeOpen).toHaveBeenCalled();
      expect(fixture.bridge!.get(started.runId)).toMatchObject({ status: 'failed' });
      const { accountId, machineId } = requesterWorkAttributionV1;
      expect(await fixture.bridge!.projectSetupOperations.list({ accountId, machineId })).toEqual([]);
    } });
  });

  it('reports a failed Run as an operation when somebody started it, and not when Happier only wanted a title', async () => {
    const agentTargetKey = 'agent:test.c42.attribution/agent';
    await withAdmittedSessionRun({ directOwner: true, accountSettings: {
      backgroundTasksDefaultRunnerV1: { v: 1, modelSelection: { agentTargetKey, providerConnectionId: null, modelId: 'default' } },
    }, run: async fixture => {
      fixture.nativeOpen.mockRejectedValue(new Error('The Agent refused to open.'));
      const { requesterWorkAttributionV1 } = fixture;
      const started = await fixture.start({ requesterWorkAttributionV1 });
      await fixture.bridge!.waitForTerminal(started.runId);
      const title = await fixture.start({ requesterWorkAttributionV1,
        intent: 'task', backendTarget: undefined, permissionMode: 'no_tools', retentionPolicy: 'ephemeral',
        runClass: 'bounded', ioMode: 'request_response',
        intentInput: { taskId: 'session_title', input: { userText: 'Review this change', currentTitle: null } },
      });
      await fixture.bridge!.waitForTerminal(title.runId);
      expect(fixture.bridge!.get(started.runId)).toMatchObject({ status: 'failed' });
      expect(fixture.bridge!.get(title.runId)).toMatchObject({ status: 'failed' });
      const { accountId, machineId } = requesterWorkAttributionV1;
      const operations = await fixture.bridge!.projectSetupOperations.list({ accountId, machineId });
      expect(operations.map(({ operationId, state }) => ({ operationId, state })))
        .toEqual([{ operationId: started.runId, state: 'failed' }]);
    } });
  });
});
