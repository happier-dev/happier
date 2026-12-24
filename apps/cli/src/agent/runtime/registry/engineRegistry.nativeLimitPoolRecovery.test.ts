import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { afterAll, expect, it, vi } from 'vitest';

import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { registerRunnerTerminationHandlers } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import { runPermissionModePromptLoop } from '@/agent/runtime/runPermissionModePromptLoop';
import { runSessionLoopLifecycle } from '@/agent/runtime/session/loop/lifecycle';
import { createLifecycleParams, createMetadata } from '@/agent/runtime/session/loop/lifecycle.testkit';
import { isHostSessionRuntimePlan } from '@/agent/runtime/session/loop/plan';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { ConnectedServiceAuthGroupSwitchCoordinator, InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry, type ConnectedServiceAuthGroupSwitchState } from '@/daemon/connectedServices/accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY, serializeConnectedServiceChildSelectionValues } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { handleConnectedServiceRuntimeAuthFailureForSession } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailureForSession';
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

type Ending = Readonly<{ error: Readonly<Record<string, unknown>> }> | Readonly<{ chunks: readonly string[]; stopReason: string }>;

/**
 * One row per way an Agent program ends a turn whose account is used up. `other` is the nearest ending that says
 * nothing about the account. Kiro: engine bundle of kiro-cli 3.14.0. Kilo 7.11.3 and fx 0.0.21: observed against a
 * loopback vendor. Cursor: program 2026.12.15.
 */
const agents: readonly Readonly<{
  name: string; agentId: string; serviceId: string; model?: string; purpose?: string; hasUsageReader?: true;
  environment?(account: string): Record<string, string>; other: Ending; spent: Ending;
}>[] = [{
  name: 'a failed request with the program\'s own type (Kiro)',
  agentId: 'kiro', serviceId: 'happier.agent.kiro/kiro-account',
  other: { error: { code: -32000, message: 'Too many requests. Please wait and try again.', data: { errorType: 'ModelThrottleError', retryErrorType: 'THROTTLING' } } },
  spent: { error: { code: -32000, message: "You've reached your monthly usage limit. Please return next month to continue building.",
    data: { errorType: 'UsageLimitReachedError', retryErrorType: 'CLIENT_ERROR', actions: ['viewUsage'] } } },
}, {
  name: 'a failed request with the vendor\'s sentence (Kilo)',
  agentId: 'kilo', serviceId: 'happier.agent.claude/anthropic', model: 'claude-haiku-4-5', purpose: 'anthropic-api-key',
  environment: account => ({ ANTHROPIC_API_KEY: account }),
  other: { error: { code: -32603, message: "Internal error: This request would exceed your organization's rate limit of 30,000 input tokens per minute.",
    data: { service: 'session', errorName: 'APIError' } } },
  spent: { error: { code: -32603, message: 'Internal error: Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.',
    data: { service: 'session', errorName: 'APIError' } } },
}, {
  name: 'a refused answer with the vendor\'s code (fx)',
  agentId: 'fx', serviceId: 'happier.voice.openai/openai', model: 'gpt-5.6',
  environment: account => ({ HAPPIER_CONNECTED_OPENAI_API_KEY: account }),
  other: { chunks: ['API request failed · HTTP 429 · rate_limit_exceeded: Rate limit reached for requests'], stopReason: 'refusal' },
  spent: { chunks: ['API request failed · HTTP 429 · insufficient_quota: You exceeded your current quota, please check your plan and billing details.'], stopReason: 'refusal' },
}, {
  name: 'an ordinary answer that ends with the program\'s notice (Cursor)',
  agentId: 'cursor', serviceId: 'happier.agent.cursor/cursor-account', hasUsageReader: true,
  other: { chunks: ['The page shows this sentence:', '\n\n"Upgrade your plan to continue"'], stopReason: 'end_turn' },
  spent: { chunks: ['Half an answer', '\n\nUpgrade your plan to continue'], stopReason: 'end_turn' },
}];

const nativeSession = '01a221eb-92f1-724c-a468-7d220e4cf02d';
const vendorScript = String.raw`
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const account = process.env.FIXTURE_ACCOUNT;
const model = process.env.FIXTURE_MODEL || 'auto';
const endings = JSON.parse(process.env.FIXTURE_ENDINGS);
const sessionId = '01a221eb-92f1-724c-a468-7d220e4cf02d';
const send = value => console.log(JSON.stringify({ jsonrpc: '2.0', ...value }));
const models = { currentModelId: model, availableModels: [{ modelId: model, name: model }] };
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined || !method) continue;
  let result = {};
  if (method === 'initialize') result = { protocolVersion: 1, authMethods: [{ id: 'cursor_login', name: 'Login' }],
    agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } };
  if (method === 'session/new') result = { sessionId, models };
  if (method === 'session/load' || method === 'session/resume') {
    if (params.sessionId !== sessionId) throw Error('Wrong native Session');
    result = { models };
  }
  if (method === 'session/prompt') {
    const text = params.prompt.filter(block => block.type === 'text').map(block => block.text).join('\n').trim().split('\n').at(-1);
    appendFileSync('wire', JSON.stringify({ account, text }) + '\n');
    const ending = endings[text] ?? { chunks: [account + ' answered'], stopReason: 'end_turn' };
    if (ending.error) { send({ id, error: ending.error }); continue; }
    for (const chunk of ending.chunks) send({ method: 'session/update', params: { sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } } } });
    result = { stopReason: ending.stopReason };
  }
  send({ id, result });
}
`;

afterAll(() => pluginReloadController.shutdown());

it.each(agents)('moves the pool on after $name, and only then', async agent => withTempDir('native-limit-pool-', async cwd => {
  const { agentId, serviceId } = agent;
  const pluginId = `happier.agent.${agentId}`;
  const sessionId = 'pool-session';
  const groupId = 'fixture-pool';
  const nowMs = Date.now;
  const revision = 'csr_abcdefghijklmnopqrstuv';
  let spent = false;
  let pool: ConnectedServiceAuthGroupSwitchState = {
    serviceId, groupId, activeProfileId: 'primary', generation: 1,
    policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority', autoSwitch: true },
    members: ['primary', 'backup'].map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
    memberStatesByProfileId: new Map(),
  };
  const selection = () => ({ kind: 'group', serviceId, groupId, activeProfileId: pool.activeProfileId!,
    generation: pool.generation, fallbackProfileId: 'backup', policy: null, credentialRevision: revision } as const);
  const script = join(cwd, 'native.mjs');
  await writeFile(script, vendorScript);
  await writeFile(join(cwd, 'wire'), '');
  await mkdir(join(cwd, '.fx'), { mode: 0o700 });
  const agentCliLaunch = { localAgentId: agentId, spec: { source: 'override', resolvedPath: script,
    command: process.execPath, args: [script], providerExitOwnership: 'direct' } } as const;
  const environment = () => ({
    PATH: process.env.PATH ?? '', HOME: cwd, FIXTURE_ACCOUNT: pool.activeProfileId!, FIXTURE_MODEL: agent.model ?? '',
    FIXTURE_ENDINGS: JSON.stringify({ Other: agent.other, Spend: agent.spent }),
    ...agent.environment?.(pool.activeProfileId!),
    [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: serializeConnectedServiceChildSelectionValues([selection()])!,
  });
  const [servicePluginId, localId] = serviceId.split('/') as [string, string];
  const service = { pluginId: servicePluginId, localId };
  const accounts: Partial<AgentSessionRuntimeContext['services']['connectedAccounts']> = {
    watch(_purpose, listener) {
      queueMicrotask(() => { void listener({ kind: 'resync', authorityChanged: false }); });
      return { dispose() {} };
    },
    async getBinding(purpose) {
      const accountId = pool.activeProfileId!;
      return { purpose, service, account: { service, accountId }, target: { kind: 'account', displayName: accountId } };
    },
    async materialize() {
      return { kind: 'environment', env: { accessToken: pool.activeProfileId!, expiresAt: new Date(nowMs() + 3_600_000).toISOString(),
        profileArn: 'arn:aws:codewhisperer:us-east-1:123455432100:profile/TestProfile', provider: 'Github' } };
    },
  };
  const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
    leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs,
    loadState: async () => pool,
    commitSwitch: async ({ toProfileId }) => (pool = { ...pool, activeProfileId: toProfileId, generation: pool.generation + 1 }),
    // A service without a usage reader has nothing to probe.
    probeQuotaSnapshotsForGroup: async ({ profileIds }) => {
      if (agent.hasUsageReader) pool = { ...pool, memberStatesByProfileId: new Map(['primary', 'backup'].map(profileId => [profileId, { quotaSnapshot: {
        capturedAtMs: nowMs(), staleAfterMs: 60_000, effectiveRemainingPercent: spent && profileId === 'primary' ? 0 : 100,
      } }])) };
      return { status: 'complete', requestedProfileCount: profileIds.length, completedProfileCount: profileIds.length };
    },
    applyGeneration: async () => ({ ok: true, mode: 'restart_resume' }),
  });
  notify.mockImplementation(async ({ sessionId: id, classification }) => ({ ok: true,
    result: await handleConnectedServiceRuntimeAuthFailureForSession({
      getChildren: () => [{ trackingKey: legacyPidSessionTrackingKey(116), pid: 116, startedBy: 'daemon' as const, happySessionId: sessionId }],
      sessionId: id, nowMs, switchCoordinator: coordinator, classification,
      resolveRegisteredRuntimeAuthFailureSource: async () => ({ serviceId, groupId, profileId: 'primary', generation: 1, credentialRevision: revision }),
    }),
  }));
  const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [pluginId] } });
  const restoreHttp = installEmptyProjectAccountRowsHttpBoundary();
  outbox.path = cwd;
  let close: (() => Promise<void>) | undefined;
  try {
    const runtimeRegistry = { ...fixture.registry,
      async createAgentInvocationServices(input: Parameters<typeof fixture.registry.createAgentInvocationServices>[0]) {
        const services = await fixture.registry.createAgentInvocationServices({ ...input, agentCliLaunch, prepareAgentNativeLaunch: async () => undefined });
        return { ...services, connectedAccounts: { ...services.connectedAccounts, ...accounts } };
      },
    };
    const resolved = await resolveBackendEngineAdapterResolution(agentId, { runtimeRegistry });
    if (!resolved) throw new Error('Missing admitted Agent runtime');
    const engine = resolved.engineAdapter.runtimeCore;
    const agentTargetKey = `agent:${pluginId}/${agentId}`;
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
          ...(agent.model ? { modelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey, providerConnectionId: null, modelId: agent.model } } } : {}),
          ...(agent.purpose ? { resolveLateEnvironment: async () => ({ environmentVariables: launch, unsetEnvironmentVariables: [],
            sensitiveEnvironmentVariableNames: [],
            sessionConnectedAccounts: [{ purpose: agent.purpose!, account: { service, accountId: pool.activeProfileId! } }] }) } : {}),
          ...(resume ? { resume } : {}) });
        if (!isHostSessionRuntimePlan(plan) || !plan.config.createSessionRuntime) throw new Error('Missing Session plan');
        const permissionHandler = new ProviderEnforcedPermissionHandler(base.session, { logPrefix: '[Pool fixture]' });
        const { operations: runtime, nativeRuntime } = await plan.config.createSessionRuntime({
          directory: cwd, metadata, session: base.session, transcriptSession: base.session,
          machineId: base.machineId, agentTargetKey, messageBuffer: base.messageBuffer,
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
      close = async () => { close = undefined; stop(); await running; };
      const settled = () => vi.mocked(base.session.enqueueSessionTurnMutation!).mock.calls
        .flatMap(([mutation]) => mutation.action === 'complete' || mutation.action === 'fail' ? [mutation] : []);
      let seq = 0;
      return { transcript, async send(text: string) {
        seq += 1;
        base.permissionModeState.messageQueue.push({ text, localId: `pool-input-${resume ?? 'first'}-${seq}`, userMessageSeq: seq }, { permissionMode: 'default' });
        await expect.poll(() => settled().length).toBe(seq);
        return settled().at(-1);
      } };
    }
    const primary = await open();
    await primary.send('Other');
    await primary.send('Still here');
    expect(pool.activeProfileId).toBe('primary');

    spent = true;
    expect(await primary.send('Spend')).toMatchObject({ action: 'fail', issue: { source: 'usage_limit' } });
    await expect.poll(() => pool.activeProfileId).toBe('backup');
    await close?.();
    const backup = await open(nativeSession);
    expect(await backup.send('Next')).toMatchObject({ action: 'complete' });
    expect((await readFile(join(cwd, 'wire'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))).toEqual([
      { account: 'primary', text: 'Other' }, { account: 'primary', text: 'Still here' },
      { account: 'primary', text: 'Spend' }, { account: 'backup', text: 'Next' },
    ]);
  } finally {
    await close?.();
    notify.mockReset();
    outbox.path = '';
    restoreHttp();
    await fixture.dispose();
  }
}));
