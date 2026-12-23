import { buildConnectedServiceCredentialRecord } from '@happier-dev/protocol';
import { afterAll, expect, it, vi } from 'vitest';

import { registerRunnerTerminationHandlers } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { runPermissionModePromptLoop } from '@/agent/runtime/runPermissionModePromptLoop';
import { runSessionLoopLifecycle } from '@/agent/runtime/session/loop/lifecycle';
import { createLifecycleParams, createMetadata, resolveEmptyLifecyclePromptPlan } from '@/agent/runtime/session/loop/lifecycle.testkit';
import { createNativeAgentSessionInteractionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { ConnectedServiceAuthGroupSwitchCoordinator, InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry, type ConnectedServiceAuthGroupSwitchState } from '@/daemon/connectedServices/accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY, serializeConnectedServiceChildSelectionValues } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { handleConnectedServiceRuntimeAuthFailureForSession } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailureForSession';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createDeferred } from '@/testkit/async/deferred';
import { installEmptyProjectAccountRowsHttpBoundary } from '@/testkit/http/projectAccountRows';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';

import { withCodexNativeAttachFixture } from '../../../../../../packages/plugins/codex/src/agent/runtime/appServer/runtime.nativeAttach.test-support';
import { buildCodexCloudAuthFile } from '../../../../../../packages/plugins/codex/src/agent/auth/services/openai/cloud/authFile';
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

const serviceId = 'happier.agent.codex/openai-codex';
const groupId = 'codex-pool';
const revision = 'csr_abcdefghijklmnopqrstuv';
const primary = 'primary';
const backup = 'backup';

afterAll(() => pluginReloadController.shutdown());

it('answers in the same Codex Session after the App Server exhausts the primary account', async () => {
  const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
  const restoreHttp = installEmptyProjectAccountRowsHttpBoundary();
  const environment = { [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: serializeConnectedServiceChildSelectionValues([{
    kind: 'group', serviceId, groupId, activeProfileId: primary, fallbackProfileId: backup,
    generation: 7, policy: null, credentialRevision: revision,
  }])! };
  let nativeAccount = primary;
  const turnsOnWire: Array<{ account: string; thread: unknown }> = [];
  try {
    const engine = await resolveBackendEngineAdapterResolution('codex', { runtimeRegistry: fixture.registry });
    if (!engine) throw new Error('Missing admitted Codex catalog');
    await withCodexNativeAttachFixture(async ({ directory, openConfiguredSession, requests }) => {
      outbox.path = directory;
      const base = createLifecycleParams({ sessionId: 'actual-happier-session', policyAgentId: 'codex',
        runPermissionModePromptLoopFn: runPermissionModePromptLoop });
      const { session } = base;
      session.getProjectKey = () => null;
      const native = await openConfiguredSession();
      const runtime = createNativeAgentSessionInteractionOperations({ session: native, sessionId: session.sessionId, cwd: directory,
        context: { agent: { id: 'codex' }, signal: new AbortController().signal } as AgentSessionRuntimeContext,
        capabilities: { open: ['create'], delivery: ['newTurn'], cancel: true },
      });
      const transcript = vi.mocked(session.enqueueAgentMessageCommitted!);
      transcript.mockImplementation(async () => ({ persisted: true, delivered: true, committedSequence: transcript.mock.calls.length }));
      let pool: ConnectedServiceAuthGroupSwitchState = {
        serviceId, groupId, activeProfileId: primary, generation: 7,
        policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority', autoSwitch: true },
        members: [primary, backup].map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
        memberStatesByProfileId: new Map(),
      };
      const switchCoordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
        leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs: () => 1_000,
        loadState: async () => pool,
        commitSwitch: async ({ toProfileId }) => (pool = { ...pool, activeProfileId: toProfileId, generation: pool.generation + 1 }),
        probeQuotaSnapshotsForGroup: async ({ profileIds }) => {
          pool = { ...pool, memberStatesByProfileId: new Map([primary, backup].map(profileId => [
            profileId, { quotaSnapshot: {
              capturedAtMs: 1_000, staleAfterMs: 60_000, effectiveRemainingPercent: profileId === primary ? 0 : 100,
            } },
          ])) };
          return { status: 'complete', requestedProfileCount: profileIds.length, completedProfileCount: profileIds.length };
        },
        applyGeneration: async ({ sessionId, activeProfileId }) => {
          expect(sessionId).toBe(session.sessionId);
          if (!runtime.runtimeAuth || activeProfileId !== backup) throw new Error('Missing Codex backup application');
          const oauth = {
            accessToken: 'fixture-backup-access', refreshToken: 'fixture-refresh', idToken: 'fixture-id',
            providerAccountId: backup, providerEmail: null, scope: null, tokenType: null,
          };
          const record = buildConnectedServiceCredentialRecord({ now: 1_000,
            serviceId: 'openai-codex', profileId: backup, kind: 'oauth', oauth,
          });
          if (record.kind !== 'oauth') throw new Error('Expected the Codex backup sign-in');
          const result = await runtime.runtimeAuth.apply({ serviceId, reason: 'usage_limit', authGeneration: {
            credential: { ...record, oauth }, selection: { kind: 'profile', serviceId, profileId: backup },
          } });
          if (!result.ok) throw new Error(result.error);
          return { ok: true, mode: 'hot_apply' };
        },
      });
      notify.mockImplementation(async ({ sessionId, classification }) => ({ ok: true,
        result: await handleConnectedServiceRuntimeAuthFailureForSession({
          getChildren: () => [{ trackingKey: legacyPidSessionTrackingKey(112), pid: 112, startedBy: 'daemon', happySessionId: session.sessionId }],
          sessionId, nowMs: () => 1_000, switchCoordinator, classification,
          resolveRegisteredRuntimeAuthFailureSource: async () => ({ serviceId, groupId, profileId: primary, generation: 7, credentialRevision: revision }),
        }),
      }));
      const ready = createDeferred<() => void>();
      const running = runInHostedSessionScope({ environment }, () => runSessionLoopLifecycle({
        ...base, agentCatalogEntry: engine.agent.catalogEntry, runtime, hookRuntime: runtime,
        resolveFreshSessionSystemPrompt: resolveEmptyLifecyclePromptPlan,
        runtimeDirectory: directory, runtimeMetadata: { ...createMetadata(), path: directory, happyHomeDir: directory },
        deps: { ...base.deps, registerRunnerTerminationHandlersFn: registration => {
          const handlers = registerRunnerTerminationHandlers({ ...registration, processLifecycleOwnership: 'caller' });
          ready.resolve(() => { handlers.requestTermination({ kind: 'killSession' }); });
          return handlers;
        } },
      }));
      void running.catch(error => ready.reject(error));
      const stop = await ready.promise;
      try {
        const send = (text: string, userMessageSeq: number) => base.permissionModeState.messageQueue.push({
          text, localId: `codex-input-${userMessageSeq}`, userMessageSeq,
        }, { permissionMode: 'default' });
        send('Use the active account', 1);
        await expect.poll(() => turnsOnWire.length).toBe(1);
        await expect.poll(() => vi.mocked(session.enqueueSessionTurnMutation!).mock.calls.find(
          ([mutation]) => mutation.action === 'fail',
        )?.[0]).toMatchObject({ issue: { source: 'usage_limit' } });
        await expect.poll(() => notify.mock.calls.at(-1)?.[0]).toMatchObject({
          classification: { kind: 'usage_limit', serviceId, groupId, profileId: primary },
        });
        expect(await notify.mock.results.at(-1)?.value).toMatchObject({ result: { status: 'switch_attempted', result: { status: 'switched', activeProfileId: backup } } });
        await expect.poll(() => requests.findLast(({ method }) => method === 'account/login/start')?.params)
          .toMatchObject({ chatgptAccountId: backup });
        send('Reply from the backup account', 2);
        await expect.poll(() => transcript.mock.calls.some(([, body]) => body.type === 'message' && body.message === 'backup answered')).toBe(true);
        expect(pool.activeProfileId).toBe(backup);
        expect(turnsOnWire).toEqual([{ account: primary, thread: 'fresh-thread' }, { account: backup, thread: 'fresh-thread' }]);
      } finally {
        stop();
        await running;
        await runtime.resetOrDisposeRuntime();
      }
    }, { processEnv: environment,
      runtimeAuthHost: { nativeHome: { readFiles: async () => ({ 'auth.json': new TextEncoder().encode(JSON.stringify(
        buildCodexCloudAuthFile({ accessToken: 'fixture-primary-access', idToken: null, accountId: primary,
          lastRefreshIso: '2026-10-26T00:00:00.000Z' }),
      )) }) } }, observer: {
      recordAppServerRequest(method, params) {
        if (method === 'account/login/start' && params && typeof params === 'object' && 'chatgptAccountId' in params
          && typeof params.chatgptAccountId === 'string') nativeAccount = params.chatgptAccountId;
      },
      recordLaunch() {},
    }, onTurnStart: ({ socket, params, turnId }) => {
      turnsOnWire.push({ account: nativeAccount, thread: params.threadId });
      const send = (method: string, value: unknown) => socket.send(JSON.stringify({ method, params: value }));
      const failed = nativeAccount === primary;
      if (!failed) send('item/agentMessage/delta', { threadId: params.threadId, turnId, itemId: 'answer', delta: `${nativeAccount} answered` });
      send('turn/completed', { threadId: params.threadId, turn: { id: turnId, status: failed ? 'failed' : 'completed',
        ...(failed ? { error: { codexErrorInfo: 'usageLimitExceeded', message: "You've hit your usage limit. Try again at 5:00 PM." } } : {}),
      } });
    } });
  } finally {
    outbox.path = '';
    notify.mockReset();
    restoreHttp();
    await fixture.dispose();
  }
});
