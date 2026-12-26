import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { accountSettingsParse } from '@happier-dev/protocol';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { afterAll, expect, it, vi } from 'vitest';

import type { AgentMessage } from '@/agent/core/AgentMessage';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { registerRunnerTerminationHandlers } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import { runPermissionModePromptLoop } from '@/agent/runtime/runPermissionModePromptLoop';
import { runSessionLoopLifecycle } from '@/agent/runtime/session/loop/lifecycle';
import { createLifecycleParams, createMetadata } from '@/agent/runtime/session/loop/lifecycle.testkit';
import { isHostSessionRuntimePlan } from '@/agent/runtime/session/loop/plan';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { ConnectedServiceAuthGroupSwitchCoordinator, InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry, type ConnectedServiceAuthGroupSwitchState } from '@/daemon/connectedServices/accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { classifyConnectedServiceRuntimeFailureForTarget } from '@/daemon/connectedServices/catalogHooks';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY, HAPPIER_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT_ENV_KEY, serializeConnectedServiceChildSelectionValues } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { recoverConnectedServiceRuntimeFailure } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailure';
import { handleConnectedServiceRuntimeAuthFailureForSession } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailureForSession';
import { ConnectedServiceTemporaryThrottleRetryScheduler } from '@/daemon/connectedServices/runtimeAuth/temporaryThrottleRetryScheduler';
import { resolveSessionConnectedServiceSwitchContinuity } from '@/daemon/connectedServices/sessionAuthSwitch/continuity';
import { verifySpawnResumeReachability } from '@/daemon/connectedServices/verifySpawnResumeReachability';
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

const nativeSession = '01a221eb-92f1-724c-a468-7d220e4cf02d';
const materialized = {
  copilot: { purpose: 'openai-api-key', service: { pluginId: 'happier.voice.openai', localId: 'openai' }, environmentKey: 'HAPPIER_CONNECTED_OPENAI_API_KEY' },
  ohMyPi: { purpose: 'openai-codex', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, environmentKey: 'OPENAI_CODEX_OAUTH_TOKEN' },
} as const;
const providers = [
  { agentId: 'muse', localAgentId: 'muse', pluginId: 'happier.agent.muse', serviceId: 'happier.agent.muse/muse-account', model: 'meta/muse-wonder-1.0' },
  { agentId: 'ohMyPi', localAgentId: 'ohmypi', pluginId: 'happier.agent.ohmypi', serviceId: 'happier.agent.codex/openai-codex', model: 'openai-codex/gpt-5.3-codex' },
  { agentId: 'copilot', localAgentId: 'copilot', pluginId: 'happier.agent.copilot', serviceId: 'happier.voice.openai/openai', model: 'gpt-5.3-codex' },
] as const;

// MSP and ACP exercise the actual Agent runtimes at the process boundary.
const vendorScript = String.raw`
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
const cwd = process.cwd();
const muse = process.env.FIXTURE_AGENT === 'muse';
const copilot = process.env.FIXTURE_AGENT === 'copilot';
const account = muse ? process.env.META_API_KEY : copilot ? process.env.COPILOT_PROVIDER_BEARER_TOKEN : process.env.OPENAI_CODEX_OAUTH_TOKEN;
if (!['primary', 'backup'].includes(account)) throw Error('Missing selected account');
const sessionId = '01a221eb-92f1-724c-a468-7d220e4cf02d';
const modelId = muse ? 'muse-wonder-1.0' : copilot ? 'gpt-5.3-codex' : 'openai-codex/gpt-5.3-codex';
const persisted = join(cwd, 'sessions', sessionId + '.jsonl');
const session = { sessionId, status: 'idle', providerId: 'meta', modelId,
  approvalMode: { mode: 'promptUnmatched' }, permissionState: { profileId: ':ask-me' } };
const record = value => appendFileSync(join(cwd, 'wire'), JSON.stringify(value) + '\n');
const send = value => console.log(JSON.stringify({ jsonrpc: '2.0', ...value }));
const notify = (method, params) => send({ method, params: { sessionId, ...params } });
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  const reply = result => send({ id, result });
  if (method === 'initialize') {
    reply(muse
      ? { schema: { version: 1 }, experimentalApi: true, grantedCapabilities: [] }
      : { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } });
  } else if (method === 'model/list') {
    reply({ providerId: 'meta', models: [{ providerId: 'meta', modelId, displayLabel: modelId, isDefault: true,
      isActive: false, defaultReasoningEffort: 'max', variants: ['max'] }] });
  } else if (method === 'session/start' || method === 'session/new') {
    writeFileSync(persisted, JSON.stringify({ type: 'session', id: sessionId }) + '\n');
    if (muse) notify('session/started', { session });
    reply(muse ? { session } : { sessionId, models: { currentModelId: modelId, availableModels: [{ modelId, name: modelId }] } });
  } else if (method === 'session/load' || method === 'session/resume' || method === 'session/read') {
    if (!existsSync(persisted) || params.sessionId !== sessionId) throw Error('Wrong resume identity');
    if (method !== 'session/read') record({ resume: sessionId, account });
    reply(muse ? { session, history: { mode: 'inline', items: [], snapshot: null } }
      : { models: { currentModelId: modelId, availableModels: [{ modelId, name: modelId }] } });
  } else if (method === 'approval/listPending') {
    reply({ approvals: [], userInputs: [] });
  } else if (method === 'turn/start' || method === 'session/prompt') {
    if (params.sessionId !== sessionId) throw Error('Wrong prompt identity');
    const text = (muse ? params.input : params.prompt).filter(block => block.type === 'text').map(block => block.text).join('\n').trim().split('\n').at(-1);
    record({ text, sessionId, account });
    if (text === 'Exhaust primary') {
      if (account !== 'primary') throw Error('Wrong exhausted account');
      writeFileSync(join(cwd, 'exhausted'), account);
    }
    const answer = account + ' answered';
    if (muse) {
      const turnId = params.commandId;
      reply({ commandId: turnId, status: 'accepted', turnId, disposition: 'started', startedNewTurn: true });
      notify('session/statusChanged', { status: 'running' });
      notify('turn/started', { commandId: turnId, turnId });
      if (account === 'backup') {
        const item = { itemId: 'message', kind: 'agentMessage', turnId };
        notify('item/started', { item: { ...item, revision: 1, status: 'inProgress', text: '' } });
        notify('item/delta', { itemId: item.itemId, field: 'text', delta: answer });
        notify('item/completed', { item: { ...item, revision: 2, status: 'completed', text: answer } });
      }
      notify('session/statusChanged', { status: 'idle' });
      notify('turn/completed', account === 'primary'
        ? { turnId, terminal: 'failed', error: { kind: 'modelError', message: 'Your subscription quota is exhausted.', retryable: false,
          quota: { limitKind: 'tierLimit', resetsAtMs: Date.now() + 3_600_000 } } }
        : { turnId, terminal: 'completed' });
    } else {
      notify('session/update', { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text',
        text: account === 'backup' ? answer : copilot ? (process.env.FIXTURE_STATUS === '429'
          ? 'Error: Failed to get response from the AI model; retried 5 times (total retry wait time: 5.45 seconds) Last error: 429 Your inference allowance is depleted.'
          : 'Error: 403 Your inference allowance is depleted. (code: insufficient_quota)')
          : 'You have hit your ChatGPT usage limit (plus plan). Try again in ~42 min.' } } });
      reply({ stopReason: 'end_turn' });
    }
  } else {
    reply({ commandId: params?.commandId, status: 'accepted', applyOutcome: 'completed',
      permissionState: { profileId: ':ask-me' }, effectiveMode: { mode: 'promptUnmatched' } });
  }
}
`;

afterAll(() => pluginReloadController.shutdown());

it.each(providers.flatMap(provider => (provider.agentId === 'copilot' ? [403, 429] : [null])
  .flatMap(status => (['session', 'run'] as const).map(scope => ({ ...provider, scope, status })))))(
  '$agentId continues a $scope in the same conversation after a pool member is exhausted (HTTP $status)',
  async ({ agentId, localAgentId, pluginId, serviceId, model, scope, status }) => withTempDir('restart-pool-', async cwd => {
    const runId = 'pool-run';
    const sessionId = 'pool-session';
    const groupId = 'fixture-pool';
    const nowMs = Date.now;
    const revision = 'csr_abcdefghijklmnopqrstuv';
    let pool: ConnectedServiceAuthGroupSwitchState = {
      serviceId, groupId, activeProfileId: 'primary', generation: 1,
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority', autoSwitch: true },
      members: ['primary', 'backup'].map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
      memberStatesByProfileId: new Map(),
    };
    const selection = () => ({ kind: 'group', serviceId, groupId, activeProfileId: pool.activeProfileId!,
      generation: pool.generation, fallbackProfileId: 'backup', policy: null, credentialRevision: revision } as const);
    const wire = join(cwd, 'wire');
    await mkdir(join(cwd, 'sessions'));
    const script = join(cwd, 'native.mjs');
    await writeFile(script, vendorScript);
    const agentCliLaunch = { localAgentId, spec: { source: 'override', resolvedPath: script,
      command: process.execPath, args: [script], providerExitOwnership: 'direct' } } as const;
    const environment = () => ({
      PATH: process.env.PATH ?? '', FIXTURE_AGENT: agentId, FIXTURE_STATUS: String(status), PI_CODING_AGENT_DIR: cwd,
      [HAPPIER_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT_ENV_KEY]: cwd,
      ...(agentId === 'muse' ? { META_API_KEY: pool.activeProfileId! } : {}),
      [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: serializeConnectedServiceChildSelectionValues([selection()])!,
    });
    const accounts: Partial<AgentSessionRuntimeContext['services']['connectedAccounts']> = {
      watch(_purpose, listener) {
        queueMicrotask(() => { void listener({ kind: 'resync', authorityChanged: false }); });
        return { dispose() {} };
      },
      async getBinding(purpose) {
        if (agentId === 'muse' || purpose !== materialized[agentId].purpose) return null;
        const accountId = pool.activeProfileId!;
        const { service } = materialized[agentId];
        return { purpose, service, account: { service, accountId },
          target: { kind: 'account', displayName: accountId } };
      },
      async materialize() {
        if (agentId === 'muse') throw new Error('Muse reads its account from the launch environment');
        return { kind: 'environment', env: { [materialized[agentId].environmentKey]: pool.activeProfileId! } };
      },
    };
    const commits: string[] = [];
    const quotaProbes: string[] = [];
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs,
      loadState: async () => pool,
      commitSwitch: async ({ toProfileId }) => {
        commits.push(toProfileId);
        return (pool = { ...pool, activeProfileId: toProfileId, generation: pool.generation + 1 });
      },
      ...(agentId === 'ohMyPi' ? { probeQuotaSnapshotsForGroup: async ({ profileIds }) => {
        const exhausted = await readFile(join(cwd, 'exhausted'), 'utf8');
        quotaProbes.push(exhausted);
        pool = { ...pool, memberStatesByProfileId: new Map(['primary', 'backup'].map(profileId => [
          profileId, { quotaSnapshot: {
            capturedAtMs: nowMs(), staleAfterMs: 60_000, effectiveRemainingPercent: profileId === exhausted ? 0 : 100,
          } },
        ])) };
        return { status: 'complete', requestedProfileCount: profileIds.length, completedProfileCount: profileIds.length };
      } } : {}),
      applyGeneration: async ({ activeProfileId }) => {
        if (!activeProfileId) throw new Error('Pool recovery must select an account');
        const binding = (profileId: string) => ({ source: 'connected', selection: 'group', serviceId, profileId, groupId } as const);
        const accountSettings = accountSettingsParse({ connectedServicesProviderStateSharingSettingsV1: {
          v: 1, defaults: { configMode: 'isolated', stateMode: 'shared' },
        } });
        const continuity = await resolveSessionConnectedServiceSwitchContinuity({
          sessionId, agentId, serviceId, previousBinding: binding('primary'), nextBinding: binding(activeProfileId),
          fromBindingsRaw: { v: 2, bindingsByServiceId: {} }, toBindings: { v: 2, bindingsByServiceId: {} },
          vendorResumeId: nativeSession, connectedServiceMaterializationIdentityV1: { v: 1, id: 'csm_pool', createdAt: nowMs() },
          cwd, targetMaterializedRoot: cwd, targetMaterializedEnv: environment(), accountSettings,
        });
        expect(continuity).toMatchObject({ mode: 'restart_rematerialize' });
        return { ok: true, mode: 'restart_resume' };
      },
    });
    const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: [pluginId] } });
    const restoreHttp = installEmptyProjectAccountRowsHttpBoundary();
    outbox.path = cwd;
    let dispose: (() => Promise<void>) | undefined;
    try {
      const runtimeRegistry = { ...fixture.registry,
        async createAgentInvocationServices(input: Parameters<typeof fixture.registry.createAgentInvocationServices>[0]) {
          const services = await fixture.registry.createAgentInvocationServices({ ...input, agentCliLaunch, prepareAgentNativeLaunch: async () => undefined });
          return agentId === 'muse' ? services : { ...services, connectedAccounts: { ...services.connectedAccounts, ...accounts } };
        },
      };
      const resolved = await resolveBackendEngineAdapterResolution(agentId, { runtimeRegistry });
      if (!resolved) throw new Error('Missing admitted Agent runtime');
      const engine = resolved.engineAdapter.runtimeCore;
      if (scope === 'run') {
        const initialSelection = selection();
        const registry = new ConnectedServiceRuntimeRegistry();
        const target = registry.registerRunTarget({
          runKey: runId, pid: process.pid, agentId,
          connectedServiceSelectionsEnvRaw: serializeConnectedServiceChildSelectionValues([initialSelection]),
        });
        const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
          nowMs, store: { read: () => null, write() {} },
          resume: async () => { throw new Error('Confirmed usage exhaustion should rotate'); },
        });
        const run = engine.createExecutionRunBackend({
          cwd, runId, scope: 'detached', backendId: agentId, modelId: model, permissionMode: 'default',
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
              ? { status: 'continue', input: recovery.input, prepareResume: async () => {
                if (agentId === 'ohMyPi') {
                  const reachability = await verifySpawnResumeReachability({ agentId, vendorResumeId: nativeSession,
                    materializedEnv: environment(), cwd });
                  expect(reachability).toMatchObject({ ok: true });
                }
                return { values: environment(), unset: [] };
              } }
              : { status: 'failed' };
          },
        });
        const messages: AgentMessage[] = [];
        const unsubscribe = run.subscribeMessages(message => messages.push(message));
        dispose = async () => { unsubscribe(); scheduler.dispose(); await run.dispose(); };
        await expect(run.provisionRuntime({ initialPrompt: 'Exhaust primary' })).resolves.toEqual({ runtimeId: runId });
        if (!run.waitForTurnCompletion) throw new Error('Missing Run completion');
        await run.waitForTurnCompletion();
        const replies = messages.flatMap(message => message.type === 'model-output' && message.textDelta ? [message.textDelta] : []);
        expect(replies.at(-1)).toBe('backup answered');
        expect(messages.filter(message => message.type === 'status' && (message.status === 'stopped' || message.status === 'error')))
          .toEqual([{ type: 'status', status: 'stopped' }]);
      } else {
        const tracked = { trackingKey: legacyPidSessionTrackingKey(114), pid: 114, startedBy: 'daemon' as const, happySessionId: sessionId };
        const selectionAtOpen = selection();
        const continueAfterRuntimeAuthSwitch = vi.fn();
        notify.mockImplementation(async ({ sessionId: id, classification }) => ({ ok: true,
          result: await handleConnectedServiceRuntimeAuthFailureForSession({
            getChildren: () => [tracked], sessionId: id, nowMs, switchCoordinator: coordinator, classification,
            continueAfterRuntimeAuthSwitch,
            resolveRegisteredRuntimeAuthFailureSource: async () => ({
              serviceId, groupId, profileId: selectionAtOpen.activeProfileId, generation: selectionAtOpen.generation,
              credentialRevision: revision,
            }),
          }),
        }));
        async function open(resume?: string) {
          const base = createLifecycleParams({ sessionId, policyAgentId: agentId, runPermissionModePromptLoopFn: runPermissionModePromptLoop });
          base.session.getProjectKey = () => null;
          const transcript = vi.mocked(base.session.enqueueAgentMessageCommitted!);
          transcript.mockImplementation(async () => ({ persisted: true, delivered: true, committedSequence: transcript.mock.calls.length }));
          const metadata = { ...createMetadata(), path: cwd, happyHomeDir: cwd };
          const ready = createDeferred<() => void>();
          const launch = environment();
          const running = runInHostedSessionScope({ environment: launch }, async () => {
            const plan = await engine.createSessionRuntime({ credentials: base.opts.credentials,
              directory: cwd, environmentVariables: launch, agentCliLaunch, backendTarget: { kind: 'backend', backendId: agentId },
              modelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey: `agent:${pluginId}/${localAgentId}`, providerConnectionId: null, modelId: model } }, ...(resume ? { resume } : {}) });
            if (!isHostSessionRuntimePlan(plan) || !plan.config.createSessionRuntime) throw new Error('Missing Session plan');
            const permissionHandler = new ProviderEnforcedPermissionHandler(base.session, { logPrefix: '[Pool fixture]' });
            const { operations: runtime, nativeRuntime } = await plan.config.createSessionRuntime({
              directory: cwd, metadata, session: base.session, transcriptSession: base.session,
              machineId: base.machineId, agentTargetKey: `agent:${pluginId}/${localAgentId}`, messageBuffer: base.messageBuffer,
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
              if (!nativeRuntime) throw new Error('Missing native Session hooks');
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
              text, localId: `pool-input-${userMessageSeq}`, userMessageSeq,
            }, { permissionMode: 'default' }),
            async close() { stop(); await running; },
          };
        }
        const primary = await open();
        dispose = primary.close;
        primary.send('Exhaust primary', 1);
        await expect.poll(() => primary.mutations.mock.calls.find(([mutation]) => mutation.action === 'fail')?.[0])
          .toMatchObject({ issue: { source: 'usage_limit' } });
        await expect.poll(() => notify.mock.results.length).toBe(1);
        if (agentId === 'copilot') expect(notify.mock.calls[0]?.[0]).toMatchObject({
          classification: { kind: 'usage_limit', serviceId, groupId, profileId: 'primary',
            groupGeneration: 1, quotaScope: 'account' },
        });
        await expect(notify.mock.results.at(-1)?.value).resolves.toMatchObject({
          result: { status: 'switch_attempted', result: { status: 'switched', activeProfileId: 'backup' } },
        });
        if (agentId === 'copilot') expect(continueAfterRuntimeAuthSwitch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          sessionId, switchReason: 'automatic_runtime_failure',
        }));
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
        { account: 'primary', sessionId: nativeSession, text: 'Exhaust primary' },
        { resume: nativeSession, account: 'backup' },
        { account: 'backup', sessionId: nativeSession, text: scope === 'session' ? 'Next message' : 'Continue where you left off' },
      ]);
      expect(commits).toEqual(['backup']);
      if (agentId === 'ohMyPi') expect(quotaProbes).toContain('primary');
    } finally {
      await dispose?.();
      notify.mockReset();
      outbox.path = '';
      restoreHttp();
      await fixture.dispose();
    }
  }),
);
