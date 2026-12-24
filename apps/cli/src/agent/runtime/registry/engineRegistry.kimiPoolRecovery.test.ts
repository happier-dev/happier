import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { runPermissionModePromptLoop } from '@/agent/runtime/runPermissionModePromptLoop';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { registerRunnerTerminationHandlers } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import { runSessionLoopLifecycle } from '@/agent/runtime/session/loop/lifecycle';
import { createLifecycleParams, createMetadata } from '@/agent/runtime/session/loop/lifecycle.testkit';
import { isHostSessionRuntimePlan } from '@/agent/runtime/session/loop/plan';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import {
  ConnectedServiceAuthGroupSwitchCoordinator,
  InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry,
  type ConnectedServiceAuthGroupSwitchState,
} from '@/daemon/connectedServices/accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import {
  HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY,
  serializeConnectedServiceChildSelectionValues,
} from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { handleConnectedServiceRuntimeAuthFailureForSession } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailureForSession';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveBuiltInContributions } from '@/plugins/projection/registry/resolveBuiltInContributions';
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
  return {
    ...actual,
    configuration: Object.create(actual.configuration, { activeServerDir: { get: () => outbox.path || actual.configuration.activeServerDir } }),
  };
});

const pluginId = 'happier.agent.kimi';
const serviceId = 'happier.agent.kimi/kimi-code';
const githubServiceId = 'happier.scm.forge.github/github-account';
const groupId = 'kimi-pool';
const nativeSession = 'kimi-native-session';
const primary = 'primary';
const backup = 'backup';

const vendor = String.raw`
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
const home = process.env.KIMI_CODE_HOME;
const sessionId = 'kimi-native-session';
const sessionDir = join(home, 'sessions', 'workspace', sessionId);
const journalDir = join(sessionDir, 'agents', 'main');
const record = value => appendFileSync(join(journalDir, 'wire.jsonl'), JSON.stringify(value) + '\n');
const send = value => console.log(JSON.stringify({ jsonrpc: '2.0', ...value }));
const account = {
  'synthetic-kimi-primary-token': 'primary',
  'synthetic-kimi-backup-token': 'backup',
}[process.env.HAPPIER_KIMI_ACCESS_TOKEN];
if (!account) throw Error('Wrong Kimi credential');
const modes = { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }] };
let turnId = 0;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  let result = {};
  if (method === 'initialize') result = { protocolVersion: 1, authMethods: [], agentInfo: { name: 'kimi', version: '2.9.0' },
    agentCapabilities: { loadSession: true, mcpCapabilities: { http: true, sse: true },
      sessionCapabilities: { list: {}, resume: {}, close: {}, delete: {}, fork: {} } } };
  if (method === 'session/new') {
    mkdirSync(journalDir, { recursive: true });
    appendFileSync(join(home, 'session_index.jsonl'), JSON.stringify({ sessionId, workDir: params.cwd, sessionDir }) + '\n');
    record({ type: 'metadata', protocol_version: '1.5' });
    writeFileSync(join(sessionDir, 'context'), '');
    result = { sessionId, modes };
  }
  if (method === 'session/resume' || method === 'session/load') {
    if (params.sessionId !== sessionId || !readFileSync(join(sessionDir, 'context'), 'utf8')) throw Error('Missing native conversation');
    turnId = readFileSync(join(home, 'sends'), 'utf8').trim().split('\n').length;
    result = { modes };
  }
  if (method === 'session/prompt') {
    if (params.sessionId !== sessionId) throw Error('Wrong native Session');
    const text = params.prompt.filter(block => block.type === 'text').map(block => block.text).join('\n');
    const prompt = text.trim().split('\n').at(-1);
    const currentTurn = turnId++;
    appendFileSync(join(home, 'sends'), JSON.stringify({ account, sessionId, prompt }) + '\n');
    record({ type: 'turn.prompt', agentId: 'main', turnId: currentTurn, origin: { kind: 'user' } });
    if (prompt === 'plain 429' || prompt === 'exhaust primary') {
      if (prompt === 'exhaust primary') writeFileSync(join(home, 'exhausted'), account);
      const error = prompt === 'plain 429'
        ? { code: 'provider.rate_limit', message: 'Too many requests (429)' }
        : { code: 'provider.api_error', message: "You've reached your 5-hour usage limit." };
      record({ type: 'turn.ended', agentId: 'main', turnId: currentTurn, reason: 'failed', error });
      send({ id, error: { code: -32603, message: error.message, data: { code: error.code } } });
      continue;
    }
    const previous = readFileSync(join(sessionDir, 'context'), 'utf8') || 'none';
    const content = { type: 'text', text: account + ' answered ' + prompt + '; previous: ' + previous };
    writeFileSync(join(sessionDir, 'context'), prompt);
    record({ type: 'context.append_loop_event', agentId: 'main', event: { type: 'content.part', turnId: currentTurn, part: content } });
    record({ type: 'turn.ended', agentId: 'main', turnId: currentTurn, reason: 'completed' });
    send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content } } });
    result = { stopReason: 'end_turn' };
  }
  send({ id, result });
}
`;

describe('Kimi pool recovery through the Session runtime', () => {
  afterAll(() => pluginReloadController.shutdown());

  it.each([
    { name: 'resumes on the backup after confirmed exhaustion, without resending', modelConnected: true },
    { name: 'keeps native model sign-in when only a tool pool is selected', modelConnected: false },
  ])('keeps the account on a plain 429 and $name', async ({ modelConnected }) => {
    await withTempDir('kimi-pool-session-', async directory => {
      const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: {
        contributes: createResolvedContributionRegistry(resolveBuiltInContributions()), pluginIds: [pluginId],
      } });
      const restoreHttp = installEmptyProjectAccountRowsHttpBoundary();
      const home = join(directory, 'kimi-home');
      const vendorScript = join(directory, 'kimi.mjs');
      await mkdir(home);
      await writeFile(vendorScript, vendor);
      await writeFile(join(home, 'sends'), '');
      outbox.path = directory;
      const base = createLifecycleParams({ policyAgentId: 'kimi', runPermissionModePromptLoopFn: runPermissionModePromptLoop });
      const { session, messageBuffer } = base;
      session.getProjectKey = () => null;
      const sessionId = session.sessionId;
      const metadata = { ...createMetadata(), path: directory, happyHomeDir: directory };
      const transcript = vi.mocked(session.enqueueAgentMessageCommitted!);
      const committedSequences = new Map<string, number>();
      transcript.mockImplementation(async (_provider, _body, options) => {
        const localId = options?.localId;
        if (!localId) throw new Error('Missing transcript local ID');
        const committedSequence = committedSequences.get(localId) ?? committedSequences.size + 1;
        committedSequences.set(localId, committedSequence);
        return { persisted: true, delivered: true, committedSequence };
      });
      const turns = vi.mocked(session.enqueueSessionTurnMutation!);
      const track = { trackingKey: legacyPidSessionTrackingKey(112), pid: 112, startedBy: 'daemon' as const, happySessionId: sessionId };
      let pool: ConnectedServiceAuthGroupSwitchState = {
        serviceId, groupId, activeProfileId: primary, generation: 7,
        policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority', autoSwitch: true },
        members: [primary, backup].map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
        memberStatesByProfileId: new Map(),
      };
      const switched = createDeferred<string>();
      const switchCoordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
        leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs: () => 1_000,
        loadState: async () => pool,
        // Home persistence and vendor quota transport are the boundary. Selection, confirmation,
        // generation application and Session report handling use the existing owners.
        commitSwitch: async ({ toProfileId }) => (pool = { ...pool, activeProfileId: toProfileId, generation: pool.generation + 1 }),
        probeQuotaSnapshotsForGroup: async ({ profileIds }) => {
          const exhausted = await readFile(join(home, 'exhausted'), 'utf8').catch(() => '');
          pool = { ...pool, memberStatesByProfileId: new Map([primary, backup].map(profileId => [
            profileId, { quotaSnapshot: { capturedAtMs: 1_000, staleAfterMs: 60_000, effectiveRemainingPercent: profileId === exhausted ? 0 : 100 } },
          ])) };
          return { status: 'complete', requestedProfileCount: profileIds.length, completedProfileCount: profileIds.length };
        },
        applyGeneration: async ({ sessionId: switchedSessionId, activeProfileId }) => {
          expect(switchedSessionId).toBe(sessionId);
          if (!activeProfileId) throw new Error('Pool switch must select an account');
          switched.resolve(activeProfileId);
          return { ok: true, mode: 'restart_resume' };
        },
      });
      const revision = 'csr_abcdefghijklmnopqrstuv';
      notify.mockImplementation(async ({ sessionId: reportedId, classification }) => {
        expect(reportedId).toBe(sessionId);
        // A limit that names no account is only for a pool behind the model; the daemon finds none here.
        if (!classification) return { ok: true, result: { status: 'not_applicable' } };
        return { ok: true, result: await handleConnectedServiceRuntimeAuthFailureForSession({
          getChildren: () => [track], sessionId: reportedId, nowMs: () => 1_000, switchCoordinator, classification,
          resolveRegisteredRuntimeAuthFailureSource: async () => ({
            serviceId, groupId, profileId: primary, generation: 7, credentialRevision: revision,
          }),
        }) };
      });
      const accountReports = () => notify.mock.calls.flatMap(([report]) => report.classification ? [report.classification.serviceId] : []);
      let stop: (() => Promise<void>) | undefined;
      try {
        const registry = {
          ...fixture.registry,
          createAgentInvocationServices: (input: Parameters<typeof fixture.registry.createAgentInvocationServices>[0]) =>
            fixture.registry.createAgentInvocationServices({ ...input, prepareAgentNativeLaunch: async () => undefined }),
        };
        const resolved = await resolveBackendEngineAdapterResolution('kimi', { runtimeRegistry: registry });
        if (!resolved) throw new Error('Missing bundled Kimi runtime');
        const resolution = resolved;
        async function open(account: string, resume?: string) {
          const environment = {
            PATH: process.env.PATH ?? '', KIMI_CODE_HOME: home, HAPPIER_KIMI_ACCESS_TOKEN: `synthetic-kimi-${account}-token`,
            [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: serializeConnectedServiceChildSelectionValues([{
              kind: 'group', serviceId: modelConnected ? serviceId : githubServiceId, groupId,
              activeProfileId: account, fallbackProfileId: backup, generation: pool.generation,
              policy: null, credentialRevision: revision,
            }])!,
          };
          const ready = createDeferred<() => Promise<void>>();
          const running = runInHostedSessionScope({ environment }, async () => {
            const plan = await resolution.engineAdapter.runtimeCore.createSessionRuntime({
              credentials: base.opts.credentials, directory, environmentVariables: environment,
              ...(resume ? { resume } : {}),
              agentCliLaunch: { localAgentId: 'kimi', spec: { source: 'override', resolvedPath: vendorScript,
                command: process.execPath, args: [vendorScript], providerExitOwnership: 'direct' } },
            });
            if (!isHostSessionRuntimePlan(plan) || !plan.config.createSessionRuntime) throw new Error('Missing Kimi Session plan');
            const permissionHandler = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Kimi pool]' });
            const created = await plan.config.createSessionRuntime({
              directory, metadata, session, transcriptSession: session, machineId: base.machineId,
              agentTargetKey: 'agent:happier.agent.kimi/kimi',
              currentSessionPresentation: createCurrentSessionPresentationHost({ session, signal: new AbortController().signal }).bindCurrentSession,
              messageBuffer, mcpServers: {}, getPermissionMode: () => 'default', permissionHandler,
              memoryRecallGuidanceEnabled: false, strictNativeResumeIdentity: resume !== undefined,
              runnerProcessIdentity: null, startupModelSelection: null,
              runWithTerminalModelSelection: async effect => ({ status: 'completed', value: await effect(null,
                async localEffect => ({ status: 'completed', value: await localEffect() })) }),
            });
            const runtime = created.operations;
            try {
              if (!created.nativeRuntime) throw new Error('Missing Kimi native Session hooks');
              await runSessionLoopLifecycle({
                ...base, runtime, hookRuntime: created.nativeRuntime, permissionHandler, runtimeDirectory: directory, runtimeMetadata: metadata,
                ...(resume ? { initialResumeId: resume } : {}),
                deps: { ...base.deps, registerRunnerTerminationHandlersFn: registration => {
                  const handlers = registerRunnerTerminationHandlers({ ...registration, processLifecycleOwnership: 'caller' });
                  ready.resolve(async () => { handlers.requestTermination({ kind: 'killSession' }); });
                  return handlers;
                } },
              });
            } finally { await runtime.resetOrDisposeRuntime(); }
          });
          void running.catch(error => ready.reject(error));
          const terminate = await ready.promise;
          return async () => { await terminate(); await running; };
        }
        let seq = 0;
        function send(prompt: string) {
          seq += 1;
          base.permissionModeState.messageQueue.push({ text: prompt, localId: 'input-' + seq, userMessageSeq: seq }, { permissionMode: 'default' });
        }
        async function answer(prompt: string, answerText: string) {
          const previousCompletions = turns.mock.calls.filter(([mutation]) => mutation.action === 'complete').length;
          send(prompt);
          await expect.poll(() => transcript.mock.calls.some(([, body]) => body.type === 'message' && body.message === answerText)).toBe(true);
          await expect.poll(() => turns.mock.calls.filter(([mutation]) => mutation.action === 'complete').length).toBe(previousCompletions + 1);
        }
        stop = await open(primary);
        await answer('before', 'primary answered before; previous: none');
        send('plain 429');
        await expect.poll(() => turns.mock.calls.filter(([mutation]) => mutation.action === 'fail').length).toBe(1);
        await answer('after 429', 'primary answered after 429; previous: before');
        expect(pool.activeProfileId).toBe(primary);
        expect(accountReports()).toEqual([]);

        send('exhaust primary');
        if (!modelConnected) {
          await expect.poll(() => turns.mock.calls.filter(([mutation]) => mutation.action === 'fail').length).toBe(2);
          await answer('after limit', 'primary answered after limit; previous: after 429');
          expect(accountReports()).toEqual([]);
          return;
        }
        await expect.poll(() => pool.activeProfileId).toBe(backup);
        const accepted = await switched.promise;
        await stop();
        stop = undefined;
        stop = await open(accepted, nativeSession);
        await answer('after limit', 'backup answered after limit; previous: after 429');
        expect(accountReports()).toEqual([serviceId]);

        const sends = (await readFile(join(home, 'sends'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
        expect(sends).toEqual([
          { account: primary, sessionId: nativeSession, prompt: 'before' },
          { account: primary, sessionId: nativeSession, prompt: 'plain 429' },
          { account: primary, sessionId: nativeSession, prompt: 'after 429' },
          { account: primary, sessionId: nativeSession, prompt: 'exhaust primary' },
          { account: backup, sessionId: nativeSession, prompt: 'after limit' },
        ]);
      } finally {
        await stop?.();
        notify.mockReset();
        outbox.path = '';
        restoreHttp();
        await fixture.dispose();
      }
    });
  });
});
