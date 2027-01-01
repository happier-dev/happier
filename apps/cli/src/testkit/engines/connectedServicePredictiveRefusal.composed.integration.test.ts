import { expect, it, vi } from 'vitest';
import { writeSessionBotSettingsV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { configuration } from '@/configuration';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { createConnectedServicePredictiveSwitchGuard } from '@/daemon/connectedServices/accountGroups/switching/connectedServicePredictiveSwitchGuard';
import {
    HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY,
    serializeConnectedServiceChildSelectionValues,
} from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { createConnectedServiceContinuationMessageDispatcher } from '@/daemon/connectedServices/continuation/createConnectedServiceContinuationMessageDispatcher';
import { createRuntimeAuthRecoverySchedulerForDaemon } from '@/daemon/connectedServices/runtimeAuth/createRuntimeAuthRecoverySchedulerForDaemon';
import { createConnectedServiceSwitchDeferralQueue } from '@/daemon/connectedServices/sessionAuthSwitch/connectedServiceSwitchDeferralQueue';
import { requestPlannedRunnerRestart } from '@/daemon/plannedRunnerRestart/requestPlannedRunnerRestart';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { withConfiguredDaemonTestHome, writeDaemonStateFixture } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import type { TrackedSession } from '@/daemon/types';
import { createDeferred } from '@/testkit/async/deferred';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';

import { withClaudeEngine } from './claude';
import { openSession } from './host';

const serviceId = 'happier.agent.claude/claude-subscription';
const groupId = 'pool';
const activeProfileId = 'profile-a';
const selections = serializeConnectedServiceChildSelectionValues([{
    kind: 'group', serviceId, groupId, activeProfileId, fallbackProfileId: activeProfileId, generation: 0, policy: null,
}]);

it(
  'lets late refusal recovery own replacement and continue ahead of the waiting input',
  ({ onTestFailed }) => withConfiguredDaemonTestHome({
      prefix: 'predictive-refusal-',
      env: { [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: selections ?? undefined },
  }, ({ homeDir }) => withClaudeEngine(async engine => {
      let phase = 'start Home';
      onTestFailed(() => { console.error('Predictive refusal test stopped at:', phase); });
      const home = await createProtectedFirstInputHomeHarness();
      try {
          const metadata = writeSessionBotSettingsV1({ path: engine.cwd, bot: { kind: 'bot' as const } }, {
              settings: { [USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID]: 'switch_then_wait' },
          });
          const fixture = await home.createSession('Interrupted work', { enqueueViaAccountHttp: true, metadata });
          const { sessionId } = fixture;
          const scope = { sessionId, serviceId, groupId, activeProfileId } as const;
          const pid = process.pid;
          const trackingKey = legacyPidSessionTrackingKey(pid);
          const tracked: TrackedSession = { trackingKey, pid, happySessionId: sessionId, startedBy: 'daemon',
              processCommandHash: 'first-runner', processStartTimeMs: 1 };
          const allowIntake = createDeferred();
          const allowRecovery = createDeferred();
          const checkSignal = createDeferred();
          const lifetime = new AbortController();
          const scheduler = createRuntimeAuthRecoverySchedulerForDaemon({
              activeServerDir: homeDir, nowMs: Date.now, recover: async () => ({ status: 'pool_used_up' }),
          });
          const checkPredictive = createConnectedServicePredictiveSwitchGuard({ runtimeAuthRecovery: scheduler });
          let classificationReceived: unknown;
          let softReachedSignal = false;
          let recovering: Promise<void> | undefined;
          let soft: ReturnType<typeof requestPlannedRunnerRestart> | undefined;
          let first: Awaited<ReturnType<typeof openSession>> | undefined;
          let closing: Promise<void> | undefined;
          const replacements: string[] = [];
          const restartRequestedSessions = new Set<typeof trackingKey>();
          const trackedSessionsByKey = new Map([[trackingKey, tracked]]);
          const dispatcher = createConnectedServiceContinuationMessageDispatcher({
              credentials: fixture.credentials,
          });
          const daemon = createDaemonControlApp({
              getChildren: () => [tracked], machineId: 'machine', controlToken: 'test-control-token',
              stopSession: async () => ({ status: 'not_found' }),
              spawnSession: async () => ({ type: 'success', sessionId }),
              requestShutdown() {}, onHappySessionWebhook() {},
              runtimeAuthRecoveryScheduler: scheduler,
              async resolveConnectedServiceRuntimeAuthResumePromptMode({ classification }) {
                  classificationReceived = classification;
                  await allowIntake.promise;
                  return 'standard';
              },
              async handleConnectedServiceRuntimeAuthFailure({ interruptedOriginId }) {
                  recovering = (async () => {
                      await allowRecovery.promise;
                      lifetime.signal.throwIfAborted();
                      if (!interruptedOriginId) throw new Error('Expected the recovery attempt');
                      const result = await dispatcher.enqueueInterruptedOriginContinuation({
                          sessionId, interruptedOriginId, attemptId: interruptedOriginId,
                          interruption: 'provider_failed_turn', resumePromptMode: 'standard', recoveryKind: 'usage_limit',
                      });
                      expect(result.status).toBe('enqueued');
                      await expect(replace('usage_limit')).resolves.toMatchObject({ signaled: true });
                  })();
                  void recovering.catch(() => undefined);
                  await recovering;
                  return { status: 'switch_attempted', result: { status: 'switched', activeProfileId: 'profile-b', generation: 1 } };
              },
          });
          const replace = (reason: 'soft_threshold' | 'usage_limit') => requestPlannedRunnerRestart({
              sessionId, tracked, reason,
              deferral: { kind: 'connected_service_switch', source: 'automatic', policy: 'defer_until_turn_boundary',
                  target: { serviceId, profileId: 'profile-b', groupId, generation: 1 },
                  turnDeferralQueue: createConnectedServiceSwitchDeferralQueue({ disableDeferral: false }), signal: lifetime.signal },
              restartRequestedSessions, trackedSessionsByKey,
              isProcessSafeToSignal: async () => true,
              ...{ hasKnownRuntimeAuthRecovery: () => scheduler.isHandlingRefusalFor(scope) },
              requestSignal: async request => {
                  if (reason === 'soft_threshold') {
                      softReachedSignal = true;
                      await checkSignal.promise;
                  }
                  if (!await request.shouldSignal()) return { status: 'skipped_stale_owner' };
                  replacements.push(reason);
                  closing = first?.dispose();
                  return { status: 'requested' };
              },
          });
          try {
              await daemon.listen({ host: '127.0.0.1', port: 0 });
              const address = daemon.server.address();
              if (!address || typeof address === 'string') throw new Error('Missing daemon control listener');
              const target = { pid, httpPort: address.port, controlToken: 'test-control-token' };
              await writeDaemonStateFixture(homeDir, configuration.activeServerId, target);
              first = await openSession({ ...engine, env: { CLAUDE_CODE_OAUTH_TOKEN: 'stand-in-profile-a' } },
                  null, undefined, undefined, fixture);
              const prompts = () => engine.vendor.prompts.map(prompt => prompt.text);
              await vi.waitFor(() => expect(prompts()).toEqual(['Interrupted work']), { timeout: 5_000 });
              const waiting = await fixture.enqueueOwnerInput('Waiting for my Agent');
              await engine.vendor.hitUsageLimit();
              await vi.waitFor(() => expect(classificationReceived).toMatchObject({
                  kind: 'usage_limit', serviceId, groupId, profileId: activeProfileId,
                  usageLimitRecoveryPreference: 'switch_then_wait',
              }), { timeout: 8_000 });
              expect(await checkPredictive({ ...scope, reason: 'soft_threshold' })).toEqual({ status: 'allow' });
              soft = replace('soft_threshold');
              void soft.catch(() => undefined);
              await vi.waitFor(() => expect(softReachedSignal).toBe(true), { timeout: 8_000 });
              allowIntake.resolve();
              await vi.waitFor(() => expect(recovering).toBeDefined(), { timeout: 8_000 });
              expect(scheduler.isHandlingRefusalFor(scope)).toBe(true);
              phase = 'decide whether the soft restart can signal';
              expect((await fixture.readPending()).find(row => row.localId === waiting)).toMatchObject({ status: 'queued' });
              checkSignal.resolve();
              await expect(soft).resolves.toMatchObject({ signaled: false });
              expect(replacements).toEqual([]);

              allowRecovery.resolve();
              phase = 'replace and close the refused runner';
              await recovering;
              await closing;
              expect(replacements).toEqual(['usage_limit']);
              phase = 'open the successor';
              await fixture.restartPublisher({ retireBeforeDispatch: true });
              await withClaudeEngine(async replacementEngine => {
                  const successor = await openSession({ ...replacementEngine, env: { CLAUDE_CODE_OAUTH_TOKEN: 'stand-in-profile-b' } },
                      null, first?.readMetadata() ?? undefined, undefined, fixture);
                  const successorPrompts = () => replacementEngine.vendor.prompts.map(prompt => prompt.text);
                  try {
                      await vi.waitFor(() => expect(successorPrompts()).toHaveLength(1), { timeout: 5_000 });
                      expect(successorPrompts()[0]).toContain('Continue');
                      expect(prompts()).toEqual(['Interrupted work']);
                      expect((await fixture.readPending()).find(row => row.localId === waiting)).toMatchObject({ status: 'queued' });
                  } finally {
                      fixture.client.prepareForClose();
                      await successor.dispose();
                  }
              });
          } finally {
              lifetime.abort();
              allowIntake.resolve();
              allowRecovery.resolve();
              checkSignal.resolve();
              await soft?.catch(() => undefined);
              await recovering?.catch(() => undefined);
              await (closing ?? first?.dispose());
              await daemon.close();
              scheduler.dispose();
              await fixture.close();
          }
      } finally {
          await home.close();
      }
  })),
  90_000,
);
