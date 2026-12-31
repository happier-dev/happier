import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';

import type { AgentMessage } from '@/agent/core/AgentMessage';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { registerRunnerTerminationHandlers } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import { runPermissionModePromptLoop } from '@/agent/runtime/runPermissionModePromptLoop';
import { runSessionLoopLifecycle } from '@/agent/runtime/session/loop/lifecycle';
import { createLifecycleParams, createMetadata } from '@/agent/runtime/session/loop/lifecycle.testkit';
import { isHostSessionRuntimePlan } from '@/agent/runtime/session/loop/plan';
import { buildConnectedServiceAuthGroupRuntimeStateFromMeters } from '@/daemon/connectedServices/accountGroups/quotas/projection';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { ConnectedServiceAuthGroupSwitchCoordinator, InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry, type ConnectedServiceAuthGroupSwitchState } from '@/daemon/connectedServices/accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { classifyConnectedServiceRuntimeFailureForTarget } from '@/daemon/connectedServices/catalogHooks';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY, serializeConnectedServiceChildSelectionValues } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { recoverConnectedServiceRuntimeFailure } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailure';
import { handleConnectedServiceRuntimeAuthFailureForSession } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailureForSession';
import { ConnectedServiceTemporaryThrottleRetryScheduler } from '@/daemon/connectedServices/runtimeAuth/temporaryThrottleRetryScheduler';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createCurrentSessionPresentationHost } from '@/session/presentation/currentSessionPresentationService';
import { createDeferred } from '@/testkit/async/deferred';
import { withTempDir } from '@/testkit/fs/tempDir';
import { installEmptyProjectAccountRowsHttpBoundary } from '@/testkit/http/projectAccountRows';

import { resolveBackendEngineAdapterResolution } from './engineRegistry';

const { notify, outbox } = vi.hoisted(() => ({ notify: vi.fn(), outbox: { path: '' } }));
vi.mock('@/daemon/controlClient', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  notifyDaemonConnectedServiceRuntimeAuthFailure: notify,
}));
vi.mock('@/configuration', async importOriginal => {
  const actual = await importOriginal<typeof import('@/configuration')>();
  return { ...actual, configuration: Object.create(actual.configuration, {
    activeServerDir: { get: () => outbox.path || actual.configuration.activeServerDir },
  }) };
});

const pluginId = 'happier.agent.grok';
const serviceId = 'happier.agent.grok/xai';
const groupId = 'grok-pool';
const nativeSession = '01a221eb-92f1-724c-a468-7d220e4cf02d';

// Simulated Grok ACP process. Only this process knows which credential answered.
const vendorScript = String.raw`
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
const home = process.cwd();
const sessionId = '01a221eb-92f1-724c-a468-7d220e4cf02d';
const account = readFileSync(join(process.env.GROK_HOME, 'fixture-sign-in'), 'utf8');
if (!account) throw Error('Wrong Grok account material');
const record = value => appendFileSync(join(home, 'wire'), JSON.stringify(value) + '\n');
const send = value => console.log(JSON.stringify({ jsonrpc: '2.0', ...value }));
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  let result = {};
  if (method === 'initialize') {
    result = { protocolVersion: 1, authMethods: [{ id: 'cached_token', name: 'Cached sign-in' }],
      agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } };
  }
  if (method === 'authenticate' && params.methodId !== 'cached_token') throw Error('Wrong auth method');
  if (method === 'session/new') {
    writeFileSync(join(home, 'conversation'), sessionId);
    result = { sessionId };
  }
  if (method === 'session/resume' || method === 'session/load') {
    if (!existsSync(join(home, 'conversation')) || params.sessionId !== sessionId) throw Error('Wrong resume identity');
    record({ resume: params.sessionId, account });
  }
  if (method === 'session/prompt') {
    if (params.sessionId !== sessionId) throw Error('Wrong prompt identity');
    const text = params.prompt.filter(block => block.type === 'text').map(block => block.text).join('\n').trim().split('\n').at(-1);
    record({ account, sessionId, text });
    if (text === 'plain 429' || text === 'Exhaust primary') {
      if (text === 'Exhaust primary') writeFileSync(join(home, 'exhausted'), account);
      send({ method: '_x.ai/session/prompt_complete', params: {
        sessionId, promptId: params._meta?.promptId, stopReason: 'rate_limit', agentResult: null,
      } });
      send({ id, error: { code: -32003, message: 'Rate limited', data: {
        message: text === 'plain 429' ? 'API error (status 429 Too Many Requests)'
          : 'API error (status 429 Too Many Requests): subscription:free-usage-exhausted: You have used all your free usage.',
      } } });
      continue;
    }
    send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: account + ' answered' } } } });
    result = { stopReason: 'end_turn' };
  }
  send({ id, result });
}
`;

afterAll(() => pluginReloadController.shutdown());

it.each(['session', 'run'] as const)('uses the backup Grok account in the original %s conversation after exhaustion', async scope => {
  await withTempDir('grok-pool-', async cwd => {
    const runId = 'grok-pool-run';
    let lastQuotaReadAt = 0;
    const nowMs = () => Math.max(Date.now(), lastQuotaReadAt);
    const quotaState = (remainingPct: number, capturedAtMs: number) => buildConnectedServiceAuthGroupRuntimeStateFromMeters({
      capturedAtMs, staleAfterMs: 60_000,
      meters: [{ meterId: 'subscription', label: 'Subscription', remainingPct, resetAtMs: null, used: null, limit: null, utilizationPct: null, resetsAt: null, unit: 'requests', status: 'ok', details: {} }],
    });
    const revision = 'csr_abcdefghijklmnopqrstuv';
    let pool: ConnectedServiceAuthGroupSwitchState = {
      serviceId, groupId, activeProfileId: 'primary', generation: 1,
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority', autoSwitch: true },
      members: ['primary', 'backup'].map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
      memberStatesByProfileId: new Map([['backup', quotaState(100, nowMs())]]),
    };
    const selection = () => ({ kind: 'group', serviceId, groupId, activeProfileId: pool.activeProfileId!,
      generation: pool.generation, fallbackProfileId: 'backup', policy: null, credentialRevision: revision } as const);
    const wire = join(cwd, 'wire');
    await writeFile(wire, '');
    const script = join(cwd, 'grok.mjs');
    await writeFile(script, vendorScript);
    for (const profileId of ['primary', 'backup']) {
      await mkdir(join(cwd, profileId));
      await writeFile(join(cwd, profileId, 'fixture-sign-in'), profileId);
    }
    const agentCliLaunch = { localAgentId: 'grok', spec: { source: 'override', resolvedPath: script,
      command: process.execPath, args: [script], providerExitOwnership: 'direct' } } as const;
    const environment = () => ({
      PATH: process.env.PATH ?? '', GROK_HOME: join(cwd, pool.activeProfileId!), GROK_CONNECTED_ACCOUNT_MODE: 'subscription',
      [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: serializeConnectedServiceChildSelectionValues([selection()])!,
    });
    const quotaProbes: string[] = [];
    const commits: string[] = [];
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs,
      loadState: async () => pool,
      commitSwitch: async ({ toProfileId }) => {
        commits.push(toProfileId);
        return (pool = { ...pool, activeProfileId: toProfileId, generation: pool.generation + 1 });
      },
      probeQuotaSnapshotsForGroup: async ({ profileIds }) => {
        const exhausted = await readFile(join(cwd, 'exhausted'), 'utf8');
        // A provider read is observed after the rejection even within the same wall-clock tick.
        lastQuotaReadAt = nowMs() + 1;
        const observed = new Map(pool.memberStatesByProfileId);
        for (const profileId of profileIds) {
          quotaProbes.push(profileId);
          observed.set(profileId, quotaState(profileId === exhausted ? 0 : 100, lastQuotaReadAt));
        }
        pool = { ...pool, memberStatesByProfileId: observed };
        return { status: 'complete', requestedProfileCount: profileIds.length,
          completedProfileCount: profileIds.length, readProfileCount: profileIds.length };
      },
      applyGeneration: async () => ({ ok: true, mode: 'restart_resume' }),
    });
    const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: [pluginId] } });
    const restoreHttp = installEmptyProjectAccountRowsHttpBoundary();
    outbox.path = cwd;
    let dispose: (() => Promise<void>) | undefined;
    try {
      const runtimeRegistry = { ...fixture.registry,
        createAgentInvocationServices: (input: Parameters<typeof fixture.registry.createAgentInvocationServices>[0]) =>
          fixture.registry.createAgentInvocationServices({ ...input, agentCliLaunch, prepareAgentNativeLaunch: async () => undefined }),
      };
      const resolved = await resolveBackendEngineAdapterResolution('grok', { runtimeRegistry });
      if (!resolved) throw new Error('Missing bundled Grok runtime');
      const engine = resolved.engineAdapter.runtimeCore;
      if (scope === 'run') {
        const initialSelection = selection();
        const registry = new ConnectedServiceRuntimeRegistry();
        const target = registry.registerRunTarget({
          runKey: runId, pid: process.pid, agentId: 'grok',
          connectedServiceSelectionsEnvRaw: serializeConnectedServiceChildSelectionValues([initialSelection]),
        });
        const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
          nowMs, store: { read: () => null, write() {} },
          resume: async () => { throw new Error('Confirmed usage exhaustion should rotate'); },
        });
        const run = engine.createExecutionRunBackend({
          cwd, runId, scope: 'detached', backendId: 'grok', permissionMode: 'default',
          start: { intent: 'agent', runClass: 'long_lived', retentionPolicy: 'resumable' },
          isolation: { env: environment() },
          async prepareRuntimeFailureRecovery({ diagnostic, interruptedOriginId, signal }) {
            const classification = await classifyConnectedServiceRuntimeFailureForTarget({ target, diagnostic });
            if (!classification) return { status: 'failed' };
            const recovery = await recoverConnectedServiceRuntimeFailure({
              scope: { kind: 'run', runId }, selection: initialSelection, classification,
              switchCoordinator: coordinator, temporaryThrottleScheduler: scheduler,
              signal, nowMs, isCurrent: () => !signal.aborted,
              continuation: { interruptedOriginId, recoveryKind: classification.kind,
                resumePromptMode: 'standard', customResumePrompt: null },
            });
            return recovery.status === 'continue' && recovery.rematerialize
              ? { status: 'continue', input: recovery.input, prepareResume: async () => ({ values: environment(), unset: [] }) }
              : { status: 'failed' };
          },
        });
        const messages: AgentMessage[] = [];
        const unsubscribe = run.subscribeMessages(message => messages.push(message));
        dispose = async () => { unsubscribe(); scheduler.dispose(); await run.dispose(); };
        await expect(run.provisionRuntime({ initialPrompt: 'Exhaust primary' })).resolves.toEqual({ runtimeId: runId });
        if (!run.waitForTurnCompletion) throw new Error('Missing Grok Run completion');
        await run.waitForTurnCompletion();
        expect(messages.flatMap(message => message.type === 'model-output' && message.textDelta ? [message.textDelta] : []).join(''))
          .toBe('backup answered');
        expect(messages.filter(message => message.type === 'status' && (message.status === 'stopped' || message.status === 'error')))
          .toEqual([{ type: 'status', status: 'stopped' }]);
      } else {
        const sessionId = 'grok-pool-session';
        const tracked = { trackingKey: legacyPidSessionTrackingKey(114), pid: 114, startedBy: 'daemon' as const, happySessionId: sessionId };
        const selectionAtOpen = selection();
        notify.mockImplementation(async ({ sessionId: id, classification }) => ({ ok: true,
          result: await handleConnectedServiceRuntimeAuthFailureForSession({
            getChildren: () => [tracked], sessionId: id, nowMs, switchCoordinator: coordinator, classification,
            resolveRegisteredRuntimeAuthFailureSource: async () => ({
              serviceId, groupId, profileId: selectionAtOpen.activeProfileId, generation: selectionAtOpen.generation,
              credentialRevision: revision,
            }),
          }),
        }));
        async function open(resume?: string) {
          const base = createLifecycleParams({ sessionId, policyAgentId: 'grok', runPermissionModePromptLoopFn: runPermissionModePromptLoop });
          base.session.getProjectKey = () => null;
          const transcript = vi.mocked(base.session.enqueueAgentMessageCommitted!);
          transcript.mockImplementation(async () => ({ persisted: true, delivered: true, committedSequence: transcript.mock.calls.length }));
          const metadata = { ...createMetadata(), path: cwd, happyHomeDir: cwd };
          const ready = createDeferred<() => void>();
          const launch = environment();
          const running = runInHostedSessionScope({ environment: launch }, async () => {
            const plan = await engine.createSessionRuntime({ credentials: base.opts.credentials,
              directory: cwd, environmentVariables: launch, agentCliLaunch, ...(resume ? { resume } : {}) });
            if (!isHostSessionRuntimePlan(plan) || !plan.config.createSessionRuntime) throw new Error('Missing Grok Session plan');
            const permissionHandler = new ProviderEnforcedPermissionHandler(base.session, { logPrefix: '[Grok pool]' });
            const { operations: runtime, nativeRuntime } = await plan.config.createSessionRuntime({
              directory: cwd, metadata, session: base.session, transcriptSession: base.session,
              machineId: base.machineId, agentTargetKey: 'agent:happier.agent.grok/grok', messageBuffer: base.messageBuffer,
              currentSessionPresentation: createCurrentSessionPresentationHost({
                session: base.session, signal: new AbortController().signal,
              }).bindCurrentSession,
              mcpServers: {}, getPermissionMode: () => 'default', permissionHandler,
              memoryRecallGuidanceEnabled: false, strictNativeResumeIdentity: resume !== undefined,
              runnerProcessIdentity: null, startupModelSelection: null,
              runWithTerminalModelSelection: async effect => ({ status: 'completed', value: await effect(null,
                async localEffect => ({ status: 'completed', value: await localEffect() })) }),
            });
            try {
              if (!nativeRuntime) throw new Error('Missing Grok native Session hooks');
              await runSessionLoopLifecycle({
                ...base, runtime, hookRuntime: nativeRuntime, permissionHandler, runtimeDirectory: cwd, runtimeMetadata: metadata,
                ...(resume ? { initialResumeId: resume } : {}),
                deps: { ...base.deps, registerRunnerTerminationHandlersFn: registration => {
                  const handlers = registerRunnerTerminationHandlers({ ...registration, processLifecycleOwnership: 'caller' });
                  ready.resolve(() => { handlers.requestTermination({ kind: 'killSession' }); });
                  return handlers;
                } },
              });
            } finally { await runtime.resetOrDisposeRuntime(); }
          });
          void running.catch(error => ready.reject(error));
          const stop = await ready.promise;
          return {
            transcript,
            mutations: vi.mocked(base.session.enqueueSessionTurnMutation!),
            send: (text: string, userMessageSeq: number) => base.permissionModeState.messageQueue.push({
              text, localId: `grok-input-${userMessageSeq}`, userMessageSeq,
            }, { permissionMode: 'default' }),
            async close() { stop(); await running; },
          };
        }
        const primary = await open();
        dispose = primary.close;
        primary.send('plain 429', 1);
        await expect.poll(() => primary.mutations.mock.calls.filter(([mutation]) => mutation.action === 'fail').length).toBe(1);
        expect(commits).toEqual([]);
        // The computer decides whether a pool pays for the model; without one it leaves this failure alone.
        expect(notify.mock.calls.map(([report]) => report)).toEqual([{ sessionId: expect.any(String), reportId: expect.any(String),
          modelSourceFailure: { runtimeIssueFingerprint: expect.any(String) } }]);
        primary.send('Exhaust primary', 2);
        await expect.poll(() => commits).toEqual(['backup']);
        await primary.close();
        dispose = undefined;
        const backup = await open(nativeSession);
        dispose = backup.close;
        backup.send('Next message', 3);
        await expect.poll(() => backup.transcript.mock.calls.some(([, row]) =>
          row.type === 'message' && row.message === 'backup answered')).toBe(true);
      }
      const records = (await readFile(wire, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
        .filter(row => !(row.resume && row.account === 'primary'));
      expect(records).toEqual([
        ...(scope === 'session' ? [{ account: 'primary', sessionId: nativeSession, text: 'plain 429' }] : []),
        { account: 'primary', sessionId: nativeSession, text: 'Exhaust primary' },
        { resume: nativeSession, account: 'backup' },
        { account: 'backup', sessionId: nativeSession, text: scope === 'session' ? 'Next message' : 'Continue where you left off' },
      ]);
      expect(commits).toEqual(['backup']);
      expect(quotaProbes).toEqual(['primary']);
    } finally {
      await dispose?.();
      notify.mockReset();
      outbox.path = '';
      restoreHttp();
      await fixture.dispose();
    }
  });
});
