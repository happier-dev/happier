import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import axios from 'axios';
import { ConnectedAccountPurposeDeclarationV1Schema, SPAWN_SESSION_ERROR_CODES, type ConnectedServiceBindingsV2 } from '@happier-dev/protocol';
import type { ConnectedAccountMaterialization } from '@happier-dev/plugin-sdk/connected-accounts';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { afterAll, expect, it, vi } from 'vitest';

import { readDeclaredCatalogConnectedAccountServiceIds } from '@/agent/catalog/registry';
import { HAPPIER_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY, serializeSessionConnectedServicesBindingsForEnv } from '@/agent/runtime/sessionConnectedServicesBindingsEnv';
import { SessionMessageContentSchema, UserMessageSchema } from '@/api/types';
import type { enqueuePendingQueueV2MessageViaHttp } from '@/api/session/pendingQueueV2Transport';
import type { AgentMessage } from '@/agent/core/AgentMessage';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { registerRunnerTerminationHandlers } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import { runPermissionModePromptLoop } from '@/agent/runtime/runPermissionModePromptLoop';
import { runSessionLoopLifecycle } from '@/agent/runtime/session/loop/lifecycle';
import { createLifecycleParams, createMetadata } from '@/agent/runtime/session/loop/lifecycle.testkit';
import { isHostSessionRuntimePlan } from '@/agent/runtime/session/loop/plan';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { continueSingleAccountUsageLimitReset } from '@/daemon/connectedServices/continuation/continueSessionAfterUsageLimitReset';
import { USAGE_LIMIT_CONTINUATION_RESUME_PROMPT } from '@/daemon/connectedServices/continuation/continuationResumePrompt';
import { createConnectedServiceContinuationMessageDispatcher } from '@/daemon/connectedServices/continuation/createConnectedServiceContinuationMessageDispatcher';
import { resolveConnectedServiceContinuationOriginId } from '@/daemon/connectedServices/continuation/switchRecovery';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { buildConnectedServiceAuthGroupObservedFailureMemberState } from '@/daemon/connectedServices/accountGroups/runtimeState/buildConnectedServiceAuthGroupObservedFailureMemberState';
import { ConnectedServiceAuthGroupSwitchCoordinator, InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry, type ConnectedServiceAuthGroupSwitchState } from '@/daemon/connectedServices/accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { classifyConnectedServiceRuntimeFailureForTarget } from '@/daemon/connectedServices/catalogHooks';
import { readConnectedServiceRuntimeAuthFailureSourceBinding, recoverConnectedServiceRuntimeFailure } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailure';
import { checkRuntimeAuthUsageLimitRecovery } from '@/daemon/connectedServices/runtimeAuth/checkRuntimeAuthUsageLimitRecovery';
import { RuntimeAuthRecoveryScheduler } from '@/daemon/connectedServices/runtimeAuth/RuntimeAuthRecoveryScheduler';
import { sanitizeConnectedServiceRuntimeFailureClassification } from '@/daemon/connectedServices/runtimeAuth/sanitizeConnectedServiceRuntimeFailureClassification';
import { buildRuntimeAuthUsageLimitRecoveryProjection } from '@/daemon/connectedServices/runtimeAuth/projection/connectedServiceRuntimeAuthRecoveryUsageLimitMetadata';
import { ConnectedServiceTemporaryThrottleRetryScheduler } from '@/daemon/connectedServices/runtimeAuth/temporaryThrottleRetryScheduler';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY, serializeConnectedServiceChildSelectionValues } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { authorizeConnectedServiceRuntimeAuthFailureSource, handleConnectedServiceRuntimeAuthFailureForSession } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailureForSession';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { routeRuntimeAuthUsageLimitRecoveryCheckNow } from '@/session/usageLimitRecoveryControls/runtimeAuthUsageLimitRecoveryControl';
import { createCurrentSessionPresentationHost } from '@/session/presentation/currentSessionPresentationService';
import { createDeferred } from '@/testkit/async/deferred';
import { answerLatestTurnInputsRead, createTurnInputFixture } from '@/testkit/backends/latestTurnInputs';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { projectConnectedServiceBindingsToQualifiedPurposeBindingSnapshot } from '@happier-dev/cli-common/connectedAccounts/sessionPurposeBindingProjection';
import { OPEN_CODE_CONNECTED_ACCOUNT_DESCRIPTORS } from '../../../../../../packages/plugins/opencode/src/agent/auth/services/purposes';
import { logger } from '@/ui/logger';
import { withTempDir } from '@/testkit/fs/tempDir';
import { installEmptyProjectAccountRowsHttpBoundary } from '@/testkit/http/projectAccountRows';

import { writeOpenCodeResponsesBoundary } from '../../../../../../packages/tests/src/testkit/openCodeNativeBoundary';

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
const openAIQuotaMessage = 'You exceeded your current quota, please check your plan and billing details.';
const openCodeDailyLimit = {
  message: 'Rate limit reached for gpt-4.1 on requests per day. Please try again in 5394s.',
  retryAfterMs: 5_394_000,
};

const agents: readonly Readonly<{
  name: string; agentId: string; serviceId: string; model?: string; purpose?: string; hasUsageReader?: true; openAIKey?: true;
  environment?(account: string, cwd: string): Record<string, string>;
} & ({ other: Ending; spent: Ending } | { nativeServer: 'opencode'; model: string; purpose: string })>[] = [{
  name: 'a failed request with the program\'s own type (Kiro)',
  agentId: 'kiro', serviceId: 'happier.agent.kiro/kiro-account',
  other: { error: { code: -32000, message: 'Too many requests. Please wait and try again.', data: { errorType: 'ModelThrottleError', retryErrorType: 'THROTTLING' } } },
  spent: { error: { code: -32000, message: "You've reached your monthly usage limit. Please return next month to continue building.",
    data: { errorType: 'UsageLimitReachedError', retryErrorType: 'CLIENT_ERROR', actions: ['viewUsage'] } } },
}, {
  name: 'a failed request with the vendor\'s sentence (Kilo)',
  agentId: 'kilo', serviceId: 'happier.agent.claude/anthropic', model: 'claude-haiku-4-5', purpose: 'anthropic-api-key',
  environment: account => ({ ANTHROPIC_API_KEY: account, FIXTURE_CREDENTIAL_KEY: 'HAPPIER_KILO_PROVIDER_API_KEY' }),
  other: { error: { code: -32603, message: "Internal error: This request would exceed your organization's rate limit of 30,000 input tokens per minute.",
    data: { service: 'session', errorName: 'APIError' } } },
  spent: { error: { code: -32603, message: 'Internal error: Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.',
    data: { service: 'session', errorName: 'APIError' } } },
}, {
  name: 'the flattened OpenAI API key refusal (Kilo)',
  agentId: 'kilo', serviceId: 'happier.voice.openai/openai', model: 'gpt-5.6', purpose: 'openai-api-key', openAIKey: true,
  environment: account => ({ HAPPIER_CONNECTED_OPENAI_API_KEY: account, FIXTURE_CREDENTIAL_KEY: 'HAPPIER_KILO_PROVIDER_API_KEY' }),
  other: { error: { code: -32603, message: 'Internal error: Rate limit reached for requests.',
    data: { service: 'session', errorName: 'APIError' } } },
  spent: { error: { code: -32603, message: `Internal error: ${openAIQuotaMessage}`,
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
}, {
  name: 'a native response with an exhausted OpenAI plan (OpenCode)',
  agentId: 'opencode', serviceId: 'happier.voice.openai/openai', model: 'openai/gpt-5.6', purpose: 'openai-api-key',
  nativeServer: 'opencode', openAIKey: true,
}, {
  name: 'the membership allowance (Kimi)',
  agentId: 'kimi', serviceId: 'happier.agent.kimi/kimi-code', hasUsageReader: true, purpose: 'primary',
  environment: (account, cwd) => ({ KIMI_CODE_HOME: cwd, HAPPIER_KIMI_ACCESS_TOKEN: account }),
  other: { error: { code: -32603, message: 'Too many requests (429)', data: { code: 'provider.rate_limit' } } },
  spent: { error: { code: -32603, message: "You've reached your 5-hour usage limit.", data: { code: 'provider.api_error' } } },
}];

const nativeSession = '01a221eb-92f1-724c-a468-7d220e4cf02d';
const vendorScript = String.raw`
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
const kimiHome = process.env.KIMI_CODE_HOME;
const { FIXTURE_CREDENTIAL_KEY } = process.env;
const account = kimiHome ? process.env.HAPPIER_KIMI_ACCESS_TOKEN
  : FIXTURE_CREDENTIAL_KEY ? process.env[FIXTURE_CREDENTIAL_KEY] : process.env.FIXTURE_ACCOUNT;
const model = process.env.FIXTURE_MODEL || 'auto';
const endings = JSON.parse(process.env.FIXTURE_ENDINGS);
const sessionId = '01a221eb-92f1-724c-a468-7d220e4cf02d';
const kimiSessionDir = kimiHome && join(kimiHome, 'sessions', 'workspace', sessionId);
const kimiJournalDir = kimiSessionDir && join(kimiSessionDir, 'agents', 'main');
const record = value => { if (kimiJournalDir) appendFileSync(join(kimiJournalDir, 'wire.jsonl'), JSON.stringify(value) + '\n'); };
let turnId = 0;
const send = value => console.log(JSON.stringify({ jsonrpc: '2.0', ...value }));
const models = { currentModelId: model, availableModels: [{ modelId: model, name: model }] };
const modes = { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }] };
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined || !method) continue;
  let result = {};
  if (method === 'initialize') result = { protocolVersion: 1,
    ...(kimiHome ? { authMethods: [], agentInfo: { name: 'kimi', version: '2.9.0' } }
      : { authMethods: [{ id: 'cursor_login', name: 'Login' }] }),
    agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } };
  if (method === 'session/new') {
    if (kimiJournalDir) {
      mkdirSync(kimiJournalDir, { recursive: true });
      appendFileSync(join(kimiHome, 'session_index.jsonl'), JSON.stringify({ sessionId, workDir: params.cwd, sessionDir: kimiSessionDir }) + '\n');
      record({ type: 'metadata', protocol_version: '1.5' });
      writeFileSync(join(kimiSessionDir, 'context'), '');
    }
    result = { sessionId, models, ...(kimiHome ? { modes } : {}) };
  }
  if (method === 'session/load' || method === 'session/resume') {
    if (params.sessionId !== sessionId) throw Error('Wrong native Session');
    result = { models, ...(kimiHome ? { modes } : {}) };
  }
  if (method === 'session/prompt') {
    const text = params.prompt.filter(block => block.type === 'text').map(block => block.text).join('\n').trim().split('\n').at(-1);
    appendFileSync('wire', JSON.stringify({ account, text }) + '\n');
    const ending = endings[text] ?? { chunks: [account + ' answered'], stopReason: 'end_turn' };
    const currentTurn = turnId++;
    record({ type: 'turn.prompt', agentId: 'main', turnId: currentTurn, origin: { kind: 'user' } });
    if (ending.error) {
      if (kimiHome) record({ type: 'turn.ended', agentId: 'main', turnId: currentTurn, reason: 'failed',
        error: { code: ending.error.data.code, message: ending.error.message } });
      send({ id, error: ending.error });
      continue;
    }
    record({ type: 'turn.ended', agentId: 'main', turnId: currentTurn, reason: 'completed' });
    for (const chunk of ending.chunks) send({ method: 'session/update', params: { sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } } } });
    result = { stopReason: ending.stopReason };
  }
  send({ id, result });
}
`;

afterAll(() => pluginReloadController.shutdown());

const cases = agents.flatMap(agent => [
  ...(agent.agentId === 'kimi' ? [] : [{ scope: 'Session', agent, name: agent.name }]),
  ...('nativeServer' in agent || agent.openAIKey ? [] : [{ scope: 'Run', agent, name: agent.name }]),
]).map(testCase => ({ ...testCase, allKeysExhausted: false }));
const runCases = [...cases, ...cases.filter(({ agent }) => agent.openAIKey)
  .map(testCase => ({ ...testCase, allKeysExhausted: true }))];
const retryCases = cases.filter(({ agent }) => 'nativeServer' in agent).flatMap(testCase =>
  [
    { ...testCase, retrySelection: 'profile', name: 'the OpenCode V1 timed 429 at reset' },
    { ...testCase, retrySelection: 'profile', name: 'the OpenCode V1 profile insufficient_quota', hardProfile: true },
    { ...testCase, retrySelection: 'group' },
    { ...testCase, scope: 'Run', retrySelection: 'group' },
    { ...testCase, scope: 'Run', retrySelection: 'group', bothRefused: true },
  ].map(row => ({ bothRefused: false, ...row, name: row.retrySelection === 'profile'
    ? row.name : 'the flattened 210-second OpenCode 429' })));
const v2Cases = cases.filter(({ agent }) => 'nativeServer' in agent).flatMap(testCase => [
  { ...testCase, retrySelection: 'profile', v2Refusal: 'timed', manual: false, name: 'the OpenCode V2 timed 429 at reset' },
  { ...testCase, retrySelection: 'profile', v2Refusal: 'timed', manual: true, name: 'the OpenCode V2 timed 429 with Resume now' },
  { ...testCase, retrySelection: 'group', v2Refusal: 'timed', manual: false, name: 'the OpenCode V2 pool timed 429' },
  { ...testCase, retrySelection: 'group', v2Refusal: 'exhausted', manual: false, name: 'the OpenCode V2 pool insufficient_quota' },
  { ...testCase, retrySelection: 'profile', v2Refusal: 'exhausted', manual: false, name: 'the OpenCode V2 profile insufficient_quota' },
]);

it.each([
  ...runCases.map(testCase => ({ ...testCase, retrySelection: null, bothRefused: false, v2Refusal: null, manual: false })),
  ...retryCases.map(testCase => ({ ...testCase, v2Refusal: null, manual: false })),
  ...v2Cases.flatMap(testCase => [false, true].map(reverseBindings => ({
    ...testCase, name: reverseBindings ? `${testCase.name} with reversed bindings` : testCase.name, bothRefused: false, reverseBindings,
  }))),
])('recovers the $scope after $name (all exhausted: $allKeysExhausted, retry selection: $retrySelection, both refused: $bothRefused)', async row => withTempDir('native-limit-pool-', async cwd => {
  const { scope, agent, allKeysExhausted, retrySelection, bothRefused, v2Refusal, manual } = row;
  const { agentId, serviceId } = agent;
  const pluginId = `happier.agent.${agentId}`;
  const sessionId = retrySelection === 'profile' ? 'c123456789012345678901234' : 'pool-session';
  const groupId = 'fixture-pool';
  let clockOffsetMs = 0;
  const nowMs = () => Date.now() + clockOffsetMs;
  const revision = 'csr_abcdefghijklmnopqrstuv';
  let spent = false;
  let pool: ConnectedServiceAuthGroupSwitchState = {
    serviceId, groupId, activeProfileId: 'primary', generation: 1,
    policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority', autoSwitch: true },
    members: ['primary', 'backup'].map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
    memberStatesByProfileId: new Map(allKeysExhausted ? [['backup', { quotaSnapshot: {
      capturedAtMs: nowMs(), staleAfterMs: 60_000, effectiveRemainingPercent: 0, exhausted: true,
    } }]] : []),
  };
  const selection = () => retrySelection === 'profile'
    ? { kind: 'profile', serviceId, profileId: 'primary', credentialRevision: revision } as const
    : ({ kind: 'group', serviceId, groupId, activeProfileId: pool.activeProfileId!,
    generation: pool.generation, fallbackProfileId: 'backup', policy: null, credentialRevision: revision } as const);
  const nativeServer = 'nativeServer' in agent;
  const appNativeBindings = nativeServer && scope === 'Session';
  const hardRefusal = !retrySelection || v2Refusal === 'exhausted' || ('hardProfile' in row && row.hardProfile);
  const dailyLimit = !hardRefusal && (retrySelection === 'profile' || v2Refusal === 'timed');
  const nativeModel = dailyLimit ? 'openai/gpt-4.1' : agent.model;
  const skipControlPrompts = !!v2Refusal || retrySelection === 'profile';
  const script = join(cwd, nativeServer ? 'fake-opencode-native.mjs' : 'native.mjs');
  const openCodePath = join(cwd, process.platform === 'win32' ? 'opencode.cmd' : 'opencode');
  if (nativeServer) {
    await writeOpenCodeResponsesBoundary(cwd, {
      ...(v2Refusal ? { dialect: 'v2' } : {}),
      keepConversations: true, nativeReply: { modelId: nativeModel ?? agent.model, text: 'Ready.' },
      rateLimitedModelId: nativeModel, rateLimitedPrompt: 'Other',
      accountLimit: !hardRefusal
        ? { exhaustedPrompts: bothRefused ? ['Spend', 'Continue where you left off'] : ['Spend'],
          ...(dailyLimit ? openCodeDailyLimit : { message: 'Rate limit exceeded', retryAfterMs: 210_000 }) }
        : { exhaustedPrompts: ['Spend'], message: openAIQuotaMessage },
    });
  } else {
    await writeFile(script, vendorScript);
  }
  await writeFile(join(cwd, 'wire'), '');
  await mkdir(join(cwd, '.fx'), { mode: 0o700 });
  const agentCliLaunch = { localAgentId: agentId, spec: { source: 'override', resolvedPath: script,
    command: process.execPath, args: [script], providerExitOwnership: 'direct' } } as const;
  const environment = () => ({
    PATH: process.env.PATH ?? '', HOME: cwd, FIXTURE_ACCOUNT: pool.activeProfileId!, FIXTURE_MODEL: agent.model ?? '',
    ...(nativeServer ? { HAPPIER_OPENCODE_BACKEND_MODE: 'server', HAPPIER_OPENCODE_PATH: openCodePath }
      : { FIXTURE_ENDINGS: JSON.stringify({ Other: agent.other, Spend: agent.spent }) }),
    ...agent.environment?.(pool.activeProfileId!, cwd),
    [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: serializeConnectedServiceChildSelectionValues([selection()])!,
    [HAPPIER_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY]: serializeSessionConnectedServicesBindingsForEnv(connectedServices)!,
  });
  const [servicePluginId, localId] = serviceId.split('/') as [string, string];
  const service = { pluginId: servicePluginId, localId };
  const accounts: Partial<AgentSessionRuntimeContext['services']['connectedAccounts']> = {
    watch(_purpose, listener) {
      queueMicrotask(() => { void listener({ kind: 'resync', authorityChanged: false }); });
      return { dispose() {} };
    },
    async getBinding(purpose) {
      if (appNativeBindings) {
        const { bindings } = projectConnectedServiceBindingsToQualifiedPurposeBindingSnapshot({
          consumer: { pluginId, localId: agentId },
          declarations: OPEN_CODE_CONNECTED_ACCOUNT_DESCRIPTORS.map(({ declaration }) => ConnectedAccountPurposeDeclarationV1Schema.parse(declaration)),
          bindings: connectedServices,
        });
        const target = bindings.find(row => row.purpose.purpose === purpose)?.target;
        if (!target) return null;
        const account = target.kind === 'account' ? target.account : { service: target.service, accountId: pool.activeProfileId! };
        return { purpose, service: account.service, account, target: { kind: target.kind, displayName: account.accountId } };
      }
      if (nativeServer && purpose !== agent.purpose) return null;
      const accountId = pool.activeProfileId!;
      return { purpose, service, account: { service, accountId }, target: { kind: 'account', displayName: accountId } };
    },
    async materialize(): Promise<ConnectedAccountMaterialization> {
      if (nativeServer) return { kind: 'environment', env: { OPENAI_API_KEY: pool.activeProfileId! } };
      return { kind: 'environment', env: { accessToken: pool.activeProfileId!, expiresAt: new Date(nowMs() + 3_600_000).toISOString(),
        profileArn: 'arn:aws:codewhisperer:us-east-1:123455432100:profile/TestProfile', provider: 'Github' } };
    },
  };
  const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
    leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs,
    loadState: async () => pool,
    ...(bothRefused ? { recordObservedFailureState: async (failure) => {
      const profileId = failure.observedProfileId;
      if (!profileId) throw new Error('Expected the refused pool member');
      pool = { ...pool, memberStatesByProfileId: new Map(pool.memberStatesByProfileId).set(profileId,
        buildConnectedServiceAuthGroupObservedFailureMemberState({
          ...failure, existing: pool.memberStatesByProfileId.get(profileId) ?? {},
          cooldownMs: pool.policy.cooldownMs, planType: failure.planType, observedAtMs: nowMs(),
        })) };
    } } : {}),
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
  const registry = new ConnectedServiceRuntimeRegistry();
  const tracked = { trackingKey: legacyPidSessionTrackingKey(116), pid: 116, startedBy: 'daemon' as const, happySessionId: sessionId };
  const getChildren = () => [tracked];
  const selectedBinding = retrySelection === 'profile'
    ? { source: 'connected' as const, selection: 'profile' as const, profileId: 'primary' }
    : { source: 'connected' as const, selection: 'group' as const, groupId };
  const connectedServices: { v: 2; bindingsByServiceId: ConnectedServiceBindingsV2['bindingsByServiceId'] } = { v: 2, bindingsByServiceId: { [serviceId]: selectedBinding } };
  const register = () => registry.registerTarget({ pid: tracked.pid, sessionId, agentId,
    connectedServicesBindingsRaw: connectedServices,
    connectedServiceSelectionsEnv: { [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: serializeConnectedServiceChildSelectionValues([selection()])! } });
  const resolveSource = async () => {
    const target = registry.getBySessionId(sessionId);
    return target ? readConnectedServiceRuntimeAuthFailureSourceBinding(target, serviceId) : null;
  };
  const reportResult = createDeferred<unknown>();
  const pendingReports = new Set<Promise<unknown>>();
  const within = <T>(promise: Promise<T>, stage: string | (() => string)) => {
    let timeout: ReturnType<typeof setTimeout>;
    return Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error(`OpenCode fixture did not finish: ${typeof stage === 'string' ? stage : stage()}`)), typeof stage === 'string' ? 15_000 : 74_000);
      }),
    ]).finally(() => clearTimeout(timeout));
  };
  const continuation = createDeferred<(text: string, localId: string) => Promise<void>>();
  const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'owner-account' })).toString('base64url')}.sig`, encryption: null };
  const sessionRecovery: RuntimeAuthRecoveryScheduler = new RuntimeAuthRecoveryScheduler({
    nowMs,
    recover: async () => { throw new Error('Expected the single-account wait to continue at reset'); },
    continueAfterUsageLimitReset: (intent, context) => continueSingleAccountUsageLimitReset({
      intent, ...context, credentials, machineId: 'machine', scheduler: sessionRecovery, nowMs,
      readAccount: async () => ({ providerAccountId: null, credentialRevision: revision }),
      readActiveBinding: () => undefined,
      ...(manual ? { checkAccount: async () => 'ready' } : {}),
    }),
  });
  const retryScheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
    nowMs, store: { read: () => null, write() {} },
    resume: async intent => {
      await (await continuation.promise)('Continue where you left off', intent.issueFingerprint);
      return { status: 'continued' };
    },
  });
  const app = createDaemonControlApp({
    getChildren, machineId: 'machine', controlToken: 'token',
    stopSession: async () => ({ status: 'not_found' }),
    spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
    requestShutdown: () => {}, onHappySessionWebhook: () => {},
    ...(retrySelection === 'profile' ? { runtimeAuthRecoveryScheduler: sessionRecovery } : {}),
    authorizeConnectedServiceRuntimeAuthFailure: input => authorizeConnectedServiceRuntimeAuthFailureSource({
      ...input, getChildren, resolveRegisteredRuntimeAuthFailureSource: resolveSource,
    }),
    handleConnectedServiceRuntimeAuthFailure: input => handleConnectedServiceRuntimeAuthFailureForSession({
      ...input, getChildren, nowMs, switchCoordinator: coordinator, resolveRegisteredRuntimeAuthFailureSource: resolveSource,
      ...(retrySelection ? { temporaryThrottleRecovery: { enable: timing => retryScheduler.enable({
        ...timing, continuation: {
          interruptedOriginId: input.interruptedOriginId!, resumePromptMode: 'standard',
          customResumePrompt: null, recoveryKind: 'usage_limit',
        },
      }) } } : {}),
      ...(agent.openAIKey ? { continueAfterRuntimeAuthSwitch: async ({ attemptId }) => {
        const interruptedOriginId = resolveConnectedServiceContinuationOriginId({
          source: 'daemon_report', activeTurnId: null, reportId: input.interruptedOriginId,
        });
        if (!interruptedOriginId) throw new Error('Missing continuation origin');
        const send = await continuation.promise;
        const dispatcher = createConnectedServiceContinuationMessageDispatcher({
          credentials: createLifecycleParams({ sessionId }).opts.credentials,
          // Pending delivery and process replacement are the system boundaries here.
          sendMessage: async ({ message, localId }) => {
            if (!localId) throw new Error('Missing Pending identity');
            await send(message, localId);
            return { ok: true, sessionId, localId, waited: false };
          },
        });
        await dispatcher.enqueueInterruptedOriginContinuation({
          sessionId, attemptId, interruptedOriginId, interruption: 'provider_failed_turn',
          resumePromptMode: input.resumePromptMode ?? 'standard',
        });
      } } : {}),
    }),
  });
  notify.mockImplementation((payload: Parameters<typeof import('@/daemon/controlClient').notifyDaemonConnectedServiceRuntimeAuthFailure>[0]) => {
    const classification = sanitizeConnectedServiceRuntimeFailureClassification(payload.classification);
    // The failed turn may also notify the daemon about a model source. Track
    // the connected account report that actually owns this recovery.
    const observe = spent && classification?.kind === 'usage_limit' && classification.serviceId === serviceId;
    const pending = app.inject({
      method: 'POST', url: '/connected-service-runtime-auth/failure',
      headers: { 'x-happier-daemon-token': 'token' }, payload,
    }).then(response => response.json());
    pendingReports.add(pending);
    void pending.then(body => {
      pendingReports.delete(pending);
      if (observe) reportResult.resolve(body);
    }, error => {
      pendingReports.delete(pending);
      if (observe) reportResult.reject(error);
    });
    return pending;
  });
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
    const { catalogEntry } = resolved.agent;
    if (appNativeBindings) {
      // The App sends every declared service, including explicit native choices.
      const serviceIds = [...readDeclaredCatalogConnectedAccountServiceIds(catalogEntry)];
      expect(serviceIds).toContain(serviceId);
      expect(serviceIds.length).toBeGreaterThan(1);
      if ('reverseBindings' in row && row.reverseBindings) serviceIds.reverse();
      connectedServices.bindingsByServiceId = Object.fromEntries(serviceIds.map(id => [id,
        id === serviceId ? selectedBinding : { source: 'native' as const },
      ]));
    }
    const engine = resolved.engineAdapter.runtimeCore;
    const agentTargetKey = `agent:${pluginId}/${agentId}`;
    const modelSelection = agent.model
      ? { v: 1, updatedAt: 1, ref: { agentTargetKey, providerConnectionId: null, modelId: agent.model } } as const
      : undefined;
    const readWire = async () => (await readFile(join(cwd, nativeServer ? 'native-opencode-account-wire.log' : 'wire'), 'utf8'))
      .trim().split('\n').map(line => JSON.parse(line) as { account: string; text: string; sessionId?: string });
    if (scope === 'Run') {
      const runId = 'pool-run';
      const registry = new ConnectedServiceRuntimeRegistry();
      const waiting = createDeferred<'wait_armed'>();
      const waits: string[] = [];
      const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
        nowMs, store: { read: () => null, write() {} },
        onStateChange: (_key, intent) => {
          if (intent?.status === 'waiting') {
            waits.push(intent.issueFingerprint);
            waiting.resolve('wait_armed');
          }
        },
        resume: async () => { throw new Error('A free pool member should continue immediately'); },
      });
      const run = engine.createExecutionRunBackend({
        cwd, runId, scope: 'detached', backendId: agentId, permissionMode: 'default',
        start: { intent: 'agent', runClass: 'long_lived', retentionPolicy: 'resumable' },
        isolation: { env: environment() }, modelId: agent.model,
        ...(agent.purpose ? { runnerConnectedAccountPurposes: [agent.purpose] } : {}),
        async prepareRuntimeFailureRecovery({ diagnostic, interruptedOriginId, signal }) {
          const currentSelection = selection();
          const target = registry.registerRunTarget({
            runKey: runId, pid: process.pid, agentId,
            connectedServiceSelectionsEnvRaw: serializeConnectedServiceChildSelectionValues([currentSelection]),
          });
          const classification = await classifyConnectedServiceRuntimeFailureForTarget({ target, diagnostic });
          if (!classification) return { status: 'failed' };
          const recovery = await recoverConnectedServiceRuntimeFailure({
            scope: { kind: 'run', runId }, selection: currentSelection, classification,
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
      close = async () => { unsubscribe(); scheduler.dispose(); await run.dispose(); };
      spent = true;
      async function completeRun() {
        await expect(run.provisionRuntime({ initialPrompt: 'Spend' })).resolves.toEqual({ runtimeId: runId });
        if (!run.waitForTurnCompletion) throw new Error('Missing Run completion');
        await run.waitForTurnCompletion();
        return 'completed';
      }
      expect(await Promise.race([completeRun(), waiting.promise])).toBe(bothRefused ? 'wait_armed' : 'completed');
      expect(pool).toMatchObject({ activeProfileId: 'backup', generation: 2 });
      if (bothRefused) {
        expect(waits).toHaveLength(1);
        expect(pool.memberStatesByProfileId.get('primary')?.quotaExhaustedUntilMs).toBeGreaterThan(nowMs());
        expect(pool.memberStatesByProfileId.get('backup')?.quotaExhaustedUntilMs).toBeGreaterThan(nowMs());
      } else {
        expect(messages.flatMap(message => message.type === 'model-output'
          ? [message.textDelta ?? message.fullText ?? ''] : []).join(''))
          .toMatch(nativeServer ? /Ready[.]$/ : /backup answered$/);
      }
      const wire = await readWire();
      if (nativeServer) {
        expect(wire[0]?.sessionId).toBeTruthy();
        expect(wire[1]?.sessionId).toBe(wire[0]?.sessionId);
      }
      expect(wire.map(({ account, text }) => ({ account, text: text.trim().split('\n').at(-1) }))).toEqual([
        { account: 'primary', text: 'Spend' }, { account: 'backup', text: 'Continue where you left off' },
      ]);
      return;
    }
    async function open(resume?: string) {
      const base = createLifecycleParams({ sessionId, policyAgentId: agentId, runPermissionModePromptLoopFn: runPermissionModePromptLoop });
      base.session.getProjectKey = () => null;
      const transcript = vi.mocked(base.session.enqueueAgentMessageCommitted!);
      transcript.mockImplementation(async () => ({ persisted: true, delivered: true, committedSequence: transcript.mock.calls.length }));
      const publishTurnMutation = vi.mocked(base.session.enqueueSessionTurnMutation!);
      type Settlement = Extract<Parameters<typeof publishTurnMutation>[0], { action: 'complete' | 'fail' }>;
      let nextSettlement = createDeferred<Settlement>();
      const terminalRuntimeEvents: unknown[] = [];
      publishTurnMutation.mockImplementation(async mutation => {
        if (mutation.action === 'complete' || mutation.action === 'fail') {
          nextSettlement.resolve(mutation);
          nextSettlement = createDeferred<Settlement>();
        }
      });
      const metadata = { ...createMetadata(), path: cwd, happyHomeDir: cwd, ...(appNativeBindings ? { connectedServices } : {}) };
      const ready = createDeferred<() => void>();
      let startupStage = 'createSessionRuntime';
      let lastOpenPhase: unknown;
      const originalLog = logger.infoFile.bind(logger);
      const openLogger = vi.spyOn(logger, 'infoFile').mockImplementation((message, args) => {
        if (message === '[NativeAgentSession] Open phase') lastOpenPhase = args;
        originalLog(message, args);
      });
      register();
      const launch = environment();
      const running = runInHostedSessionScope({ environment: launch }, async () => {
        const plan = await engine.createSessionRuntime({ credentials: base.opts.credentials,
          directory: cwd, environmentVariables: launch, agentCliLaunch, backendTarget: { kind: 'backend', backendId: agentId },
          ...(nativeServer ? { modelSelection: { v: 2, updatedAt: 1, ref: { source: 'native', agentTargetKey, modelId: nativeModel ?? agent.model } } }
            : modelSelection ? { modelSelection } : {}),
          ...(agent.purpose ? { resolveLateEnvironment: async () => ({ environmentVariables: launch, unsetEnvironmentVariables: [],
            sensitiveEnvironmentVariableNames: [],
            sessionConnectedAccounts: [{ purpose: agent.purpose!, account: { service, accountId: pool.activeProfileId! } }] }) } : {}),
          ...(resume ? { resume } : {}) });
        if (!isHostSessionRuntimePlan(plan) || !plan.config.createSessionRuntime) throw new Error('Missing Session plan');
        startupStage = 'open plugin session';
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
        let unsubscribeRuntimeDiagnostics: (() => void) | undefined;
        try {
          if (!nativeRuntime) throw new Error('Missing native Session hooks');
          unsubscribeRuntimeDiagnostics = runtime.subscribeRuntimeEvents(event => {
            if (event.kind === 'turn-failed' || event.kind === 'input-rejected') {
              terminalRuntimeEvents.push({ kind: event.kind, diagnostic: event.diagnostic });
            } else if (event.kind === 'input-custody-unknown') {
              terminalRuntimeEvents.push({ kind: event.kind, diagnostic: event.issue });
            } else if (event.kind === 'turn-complete' || event.kind === 'turn-cancelled' || event.kind === 'turn-start'
              || event.kind === 'input-accepted') {
              terminalRuntimeEvents.push({ kind: event.kind });
            }
          });
          startupStage = 'runSessionLoopLifecycle';
          await runSessionLoopLifecycle({
            ...base, agentCatalogEntry: catalogEntry, runtime, hookRuntime: nativeRuntime, permissionHandler, runtimeDirectory: cwd, runtimeMetadata: metadata,
            ...(resume ? { initialResumeId: resume } : {}),
            deps: { ...base.deps, registerRunnerTerminationHandlersFn: registration => {
              const handlers = registerRunnerTerminationHandlers({ ...registration, processLifecycleOwnership: 'caller' });
              ready.resolve(() => { handlers.requestTermination({ kind: 'killSession' }); });
              return handlers;
            } },
          });
        } finally {
          unsubscribeRuntimeDiagnostics?.();
          await runtime.resetOrDisposeRuntime();
        }
      });
      void running.catch(error => ready.reject(error));
      const stop = await within(ready.promise, () => startupStage + ' ' + JSON.stringify(lastOpenPhase))
        .finally(() => openLogger.mockRestore());
      close = async () => { close = undefined; stop(); await running; };
      let seq = 0;
      return { transcript, terminalRuntimeEvents, async send(text: string, localId?: string) {
        const settlement = nextSettlement.promise;
        seq += 1;
        base.permissionModeState.messageQueue.push({ text, localId: localId ?? `pool-input-${resume ?? 'first'}-${seq}`, userMessageSeq: seq }, { permissionMode: 'default' });
        return await Promise.race([settlement, running.then(() => {
          throw new Error('Session stopped before publishing a turn settlement');
        })]);
      } };
    }
    const primary = await open();
    if (!skipControlPrompts) {
      await primary.send('Other');
      expect(await primary.send('Still here')).toMatchObject({ action: 'complete' });
    }
    expect(pool.activeProfileId).toBe('primary');

    spent = true;
    const spendId = 'spend-input';
    const startedSpendAtMs = nowMs();
    const failure = await within(primary.send('Spend', retrySelection === 'profile' ? spendId : undefined), 'Spend settlement');
    expect(failure, JSON.stringify({
      issue: failure.action === 'fail' ? failure.issue : undefined,
      terminalRuntimeEvents: primary.terminalRuntimeEvents,
    })).toMatchObject({ action: 'fail', issue: { source: 'usage_limit' } });
    if (agent.openAIKey && hardRefusal) {
      expect(failure).toMatchObject({ issue: { failureCause: { providerErrorMessage: expect.stringContaining(openAIQuotaMessage) } } });
    }
    if (appNativeBindings) {
      expect(failure).toMatchObject({ issue: { usageLimit: {
        connectedService: { serviceId, profileId: 'primary', groupId: retrySelection === 'profile' ? null : groupId },
      } } });
    }
    if (retrySelection === 'profile') {
      const report = await within(reportResult.promise, 'single-account daemon report');
      expect(report).toMatchObject({ ok: true });
      if (failure.action !== 'fail') throw new Error('Expected a failed turn');
      const resetAtMs = failure.issue.usageLimit?.resetAtMs;
      const before = await readWire();
      expect(before).toEqual([{ sessionId: expect.any(String), account: 'primary', text: expect.stringMatching(/Spend$/u) }]);
      if (hardRefusal) {
        expect(report).toMatchObject({ result: { status: 'recovery_action_required',
          action: { kind: 'profile_action_required', reason: 'usage_limit', serviceId, profileId: 'primary', groupId: null },
        } });
        expect(resetAtMs ?? null).toBeNull();
        return;
      }
      const wait = sessionRecovery.read(sessionId);
      expect(wait).toMatchObject({ status: 'waiting', classification: {
        quotaScope: 'account', serviceId, profileId: 'primary', groupId: null, resetsAtMs: resetAtMs,
      } });
      if (!resetAtMs || !wait?.nextRetryAtMs) throw new Error('Expected the timed retry');
      expect(resetAtMs).toBeGreaterThanOrEqual(startedSpendAtMs + openCodeDailyLimit.retryAfterMs);
      expect(resetAtMs).toBeLessThanOrEqual(nowMs() + openCodeDailyLimit.retryAfterMs);
      expect(wait.nextRetryAtMs).toBeGreaterThanOrEqual(resetAtMs);
      const recovery = buildRuntimeAuthUsageLimitRecoveryProjection(wait);
      expect(recovery).toMatchObject({
        selectedAuth: { kind: 'profile', serviceId, profileId: 'primary' },
        nextCheckAtMs: wait.nextRetryAtMs,
      });
      const resumeId = before[0]?.sessionId;
      if (!resumeId) throw new Error('Expected the native OpenCode Session');
      // Home reflects the runner's failure and the daemon's wait. Deliver only an input
      // the real reset continuation admits through ordinary Pending.
      const rawSession = createSessionRecordFixture({
        id: sessionId, active: true, encryptionMode: 'plain',
        latestTurnId: failure.turnId, latestTurnStatus: 'failed', latestTurnStatusObservedAt: failure.observedAt,
        lastRuntimeIssue: failure.issue,
        metadata: JSON.stringify({ machineId: 'machine', connectedServices, sessionUsageLimitRecoveryV1: recovery }),
      });
      const projectRead = vi.mocked(axios.get).getMockImplementation()!;
      const projectPost = vi.mocked(axios.post).getMockImplementation()!;
      const inputs = [createTurnInputFixture({ localId: spendId, seq: 1 })];
      vi.mocked(axios.get).mockImplementation(async (url, config) => {
        const turnRead = answerLatestTurnInputsRead(url, sessionId, failure.turnId, inputs);
        if (turnRead) return turnRead;
        if (url.endsWith('/v1/account/encryption/currentness')) {
          return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
        }
        if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: rawSession } };
        if (url.endsWith('/pending')) return { status: 200, data: { pending: [] } };
        if (url.includes('/messages/by-local-id/')) {
          throw Object.assign(new Error('Message not found'), { isAxiosError: true, response: { status: 404 } });
        }
        return await projectRead(url, config);
      });
      const delivered: Array<ReturnType<typeof primary.send>> = [];
      vi.mocked(axios.post).mockImplementation(async (url, input: unknown, config) => {
        if (!url.endsWith(`/v2/sessions/${sessionId}/pending`)) return await projectPost(url, input, config);
        const body = input as Parameters<typeof enqueuePendingQueueV2MessageViaHttp>[0]['body'];
        expect(body.requestedAction).toEqual({ v: 1, kind: 'send_now' });
        if (!('content' in body)) throw new Error('Expected a plain Pending envelope');
        const content = SessionMessageContentSchema.parse(body.content);
        if (content.t !== 'plain') throw new Error('Expected a plain Pending message');
        delivered.push(primary.send(UserMessageSchema.parse(content.v).content.text, body.localId));
        return { status: 200, data: { didWrite: true, terminal: false } };
      });
      if (!manual) clockOffsetMs = wait.nextRetryAtMs - Date.now();
      const resume = () => manual
        ? routeRuntimeAuthUsageLimitRecoveryCheckNow({
          sessionId, metadata: { sessionUsageLimitRecoveryV1: recovery }, currentIssue: failure.issue,
          checkRuntimeAuthUsageLimitRecovery: request => checkRuntimeAuthUsageLimitRecovery({ scheduler: sessionRecovery, ...request }),
        })
        : sessionRecovery.wake({ sessionId, reason: 'timer' });
      const resumed = await resume();
      if (manual) expect(resumed).toMatchObject({ ok: true });
      await resume();
      expect(delivered).toHaveLength(1);
      await expect(delivered[0]).resolves.toMatchObject({ action: 'complete' });
      expect(await readWire()).toEqual([
        ...before, { sessionId: resumeId, account: 'primary', text: expect.stringContaining(USAGE_LIMIT_CONTINUATION_RESUME_PROMPT) },
      ]);
      return;
    }
    if (allKeysExhausted) {
      continuation.resolve(async () => { throw new Error('An exhausted pool cannot continue'); });
      expect(await reportResult.promise).toMatchObject({ ok: true, result: { status: 'switch_attempted',
        result: { status: 'no_eligible_member', groupExhausted: true } } });
      expect(pool).toMatchObject({ activeProfileId: 'primary', generation: 1 });
      expect((await readWire()).map(({ account, text }) => ({ account, text: text.trim().split('\n').at(-1) }))).toEqual([
        { account: 'primary', text: 'Other' }, { account: 'primary', text: 'Still here' }, { account: 'primary', text: 'Spend' },
      ]);
      return;
    }
    const resumeId = nativeServer ? (await readWire()).at(-1)?.sessionId : nativeSession;
    expect(resumeId).toBeTruthy();
    continuation.resolve(async (text, localId) => {
      await close?.();
      const backup = await open(resumeId);
      expect(await within(backup.send(text, localId), 'pool continuation settlement')).toMatchObject({ action: 'complete' });
    });
    expect(await within(reportResult.promise, 'daemon switch')).toMatchObject({ ok: true, result: { status: 'switch_attempted', result: { status: 'switched' } } });
    expect(pool.activeProfileId).toBe('backup');
    expect(retryScheduler.read(sessionId)).toBeNull();
    if (!agent.openAIKey) {
      await close?.();
      const backup = await open(resumeId);
      expect(await backup.send('Next')).toMatchObject({ action: 'complete' });
    }
    const wire = await readWire();
    if (nativeServer) expect(wire.map(entry => entry.sessionId)).toEqual(Array(v2Refusal ? 2 : 4).fill(resumeId));
    expect(wire.map(({ account, text }) => ({ account, text: text.trim().split('\n').at(-1) }))).toEqual([
      ...(!v2Refusal ? [{ account: 'primary', text: 'Other' }, { account: 'primary', text: 'Still here' }] : []),
      { account: 'primary', text: 'Spend' }, { account: 'backup', text: agent.openAIKey ? 'Continue where you left off' : 'Next' },
    ]);
  } finally {
    sessionRecovery.dispose();
    retryScheduler.dispose();
    continuation.resolve(async () => { throw new Error('The fixture ended before admitting a continuation'); });
    await Promise.allSettled(pendingReports);
    await close?.();
    await app.close();
    notify.mockReset();
    outbox.path = '';
    restoreHttp();
    await fixture.dispose();
  }
}), 120_000);
