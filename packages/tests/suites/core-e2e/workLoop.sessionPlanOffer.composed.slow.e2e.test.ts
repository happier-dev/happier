import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import {
  InternalTaskMutationOutputSchema,
  InternalTaskReadOutputSchema,
} from '@happier-dev/protocol/actions/internalTaskActions';
import {
  buildAccountStoredContentCompatibilityHttpHeadersV1,
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import {
  SESSION_PLAN_OFFER_META_KIND_V1,
  SessionPlanOfferV1Schema,
} from '@happier-dev/protocol/messages/structured/sessionPlanOfferV1';
import { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import type { Message } from '@happier-dev/session-core/messages';
import { connectUiTriageActionClient } from '@happier-tests/ui-action-client';
import { CallToolResultSchema } from '@modelcontextprotocol/core';
import { act, createElement } from 'react';
import { expect, it } from 'vitest';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import {
  createIsolatedFakeClaudeControlShim,
  FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS,
  readFakeClaudeSessionMcpToolOutcome,
  waitForFakeClaudeUserText,
} from '../../src/testkit/fakeClaude';
import { repoRootDir } from '../../src/testkit/paths';
import { createRunDirs } from '../../src/testkit/runDir';
import { bindSessionMcpAgent } from '../../src/testkit/sessionMcpAgent';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'work-loop-session-plan-offer' });

for (const { mode, answer } of [
  { mode: 'plain', answer: 'continue' },
  { mode: 'e2ee', answer: 'continue' },
  { mode: 'e2ee', answer: 'start' },
  { mode: 'e2ee', answer: 'decline' },
  { mode: 'e2ee', answer: 'change' },
  { mode: 'e2ee', answer: 'stop' },
] as const) {
  it(`shows and reopens a plan after ${answer} (${mode})`, async ({ signal }) => {
    const testDir = run.testDir(`${mode}-${answer}`);
    const home = await startProjectDaemonFixture({
      testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
      ...(mode === 'plain' ? { daemonAuthentication: 'existing-terminal' } : {}),
      serverEnv: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: mode,
      },
    });
    const cleanups: (() => void | Promise<void>)[] = [() => home.stop()];
    let failure: unknown;
    try {
      const account = await home.createAccount(mode, mode === 'plain' ? { encryptionMode: 'plain' } : {});
      expect(account.accountEncryptionMode).toBe(mode);
      const vendor = await createIsolatedFakeClaudeControlShim({
        testDir: join(testDir, 'agent'), captureEnvironmentKeys: [], logFullStdin: true, scenario: 'session-mcp-tool',
      });
      const root = repoRootDir();
      const machine = await home.enrollDaemon(account, {
        env: { HAPPIER_CLAUDE_PATH: vendor.executablePath },
        cliLaunchSpec: { command: process.execPath, cwd: root,
          args: ['--import', join(root, 'packages/cli-common/registerSourceRuntime.mjs'), join(root, 'apps/cli/src/index.ts')] },
      });
      const { sessionId } = await home.assertKnownGoodSessionControl(account, machine, { permissionMode: 'default' });

      const connect = async () => {
        const ui = await connectUiTriageActionClient({
          ...home.personActionConnection, accountSecret: account.auth.accountSigningSeed, accountEncryptionMode: mode,
        });
        cleanups.push(() => ui.close());
        await waitFor(ui.isAccountReady, { context: 'signed-in App Account' });
        const execute = (actionId: ActionId, input: unknown) => ui.executeConfirmed(actionId, input, {
          surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
          serverId: ui.serverId, serverIdentityId: home.serverId, defaultSessionId: sessionId, signal,
        });
        return { ui, execute };
      };
      const { ui, execute } = await connect();
      const agent = await bindSessionMcpAgent({ sessionId, executeAsPerson: execute, logPath: vendor.logPath });
      const [
        { StructuredMessageBlock }, { AppSessionTranscriptSourceProvider }, { renderMountedCurrentUiContext },
        { deriveTranscriptInteractionFromSession }, { storage },
      ] =
        await Promise.all([
          import('../../../../apps/ui/sources/components/sessions/transcript/structured/StructuredMessageBlock'),
          import('../../../../apps/ui/sources/components/sessions/transcript/source/appSessionTranscriptSource'),
          import('../../../../apps/ui/sources/dev/testkit/harness/mountedCurrentUiContext'),
          import('../../../../apps/ui/sources/utils/sessions/deriveTranscriptInteraction'),
          import('../../../../apps/ui/sources/sync/domains/state/storage'),
        ]);
      const isEnabled = (node: { props: { accessibilityState?: { disabled?: boolean } } }) => node.props.accessibilityState?.disabled !== true;
      const renderOffer = (message: Message, serverId: string) => {
        const interaction = deriveTranscriptInteractionFromSession(storage.getState().sessions[sessionId]);
        return renderMountedCurrentUiContext(createElement(AppSessionTranscriptSourceProvider,
          { sessionId, serverId, interaction, children: createElement(StructuredMessageBlock, {
            message, sessionId, serverId, interaction, onJumpToAnchor: () => undefined,
          }) },
        ));
      };
      const commandId = randomUUID();
      const authoredTasks = [
        { id: 'events', title: 'Handle keyboard events' },
        { id: 'focus', title: 'Restore focus' },
        { id: 'verify', title: 'Verify keyboard navigation' },
      ];
      const sent = await execute('session.message.send', { sessionId, localId: commandId, reply: 'none', message: JSON.stringify({
        id: commandId, name: 'session_plan_offer', arguments: {
          ...(answer === 'continue'
            ? { mode: 'continue', begunParts: [{ taskId: 'events', title: 'Handle keyboard events' }] }
            : { mode: 'wait' }),
          plan: {
            summary: 'Improve keyboard navigation',
            sections: [{ title: 'Changes', items: authoredTasks.map(task => task.title) }],
            tasks: authoredTasks,
          },
        },
      }) });
      expect(sent).toMatchObject({ ok: true });

      await waitForFakeClaudeUserText(vendor.logPath, text => text.includes(commandId));

      const opened = await ui.openSession(sessionId);
      cleanups.push(() => opened.close());
      const offerFrom = (conversation: typeof opened, status: 'continuing' | 'waiting' | 'started') => {
        const messages: Record<string, Message> = JSON.parse(conversation.text());
        for (const message of Object.values(messages)) {
          const envelope = message.meta?.happier;
          if (envelope?.kind !== SESSION_PLAN_OFFER_META_KIND_V1) continue;
          const offer = SessionPlanOfferV1Schema.parse(envelope.payload);
          if (offer.status === status) return { message, offer };
        }
      };
      if (answer !== 'continue') {
        const { projectTranscriptTurnEnds } = await import(
          '../../../../apps/ui/sources/components/sessions/transcript/markers/transcriptMarkers'
        );
        let waiting: ReturnType<typeof offerFrom>;
        await waitFor(() => (waiting = offerFrom(opened, 'waiting')) !== undefined, {
          context: 'App receives the held plan', timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS,
        });
        if (!waiting) throw new Error('Waiting offer is missing');
        const readTurns = async () => {
          const response = await fetch(`${home.server.baseUrl}/v1/sessions/${sessionId}/turns`, {
            headers: {
              Authorization: `Bearer ${account.auth.token}`,
              ...buildAccountStoredContentCompatibilityHttpHeadersV1(
                CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
              ),
            },
          });
          expect(response.status).toBe(200);
          return SessionTurnsProjectionV1Schema.parse(await response.json()).turns;
        };
        let sourceTurnId: string | undefined;
        await waitFor(async () => {
          sourceTurnId = (await readTurns()).find(turn => turn.status === 'waiting')?.turnId;
          return sourceTurnId !== undefined;
        }, { context: 'Home records the yielded source Turn', timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
        expect(projectTranscriptTurnEnds(await readTurns()).find(fact => fact.turnId === sourceTurnId)).toBeUndefined();

        const card = await renderOffer(waiting.message, ui.serverId);
        cleanups.push(() => card.unmount());
        if (answer === 'stop') {
          expect(await execute('session.turn.cancel', { sessionId })).toMatchObject({ ok: true });
        } else {
          const buttonId = answer === 'change' ? 'plan-card-edit' : `plan-card-${answer}`;
          await waitFor(() => card.findAllHostsByTestId(buttonId).some(isEnabled), {
            context: `waiting card enables ${answer}`,
          });
          await card.pressByTestIdAsync(buttonId);
          if (answer === 'change') {
            await act(async () => {
              card.changeTextByTestId('plan-card-edit-text', 'Improve keyboard and focus navigation');
            });
            await card.pressByTestIdAsync('plan-card-edit-done');
          }
        }

        // Open a fresh App after Home stores the outcome. Both outcomes are
        // accepted by this synchronization step so the assertion detects the bug.
        await waitFor(async () => {
          const settled = (await readTurns()).find(turn => turn.turnId === sourceTurnId);
          return settled?.status === 'completed' || settled?.status === 'cancelled';
        }, { context: `Home settles the offered Turn after ${answer}` });
        await card.unmount();
        cleanups.pop();
        opened.close();
        cleanups.pop();
        await ui.close();
        cleanups.pop();
        const reopenedUi = await connect();
        const reopened = await reopenedUi.ui.openSession(sessionId);
        cleanups.push(() => reopened.close());
        let outcome: ReturnType<typeof projectTranscriptTurnEnds>[number]['outcome'] | undefined;
        await waitFor(() => {
          const turns = storage.getState().sessions[sessionId]?.sessionTurns?.turns;
          outcome = projectTranscriptTurnEnds(turns).find(fact => fact.turnId === sourceTurnId)?.outcome;
          return outcome !== undefined;
        }, { context: 'reopened App receives the settled Turn' });
        expect(outcome).toBe(answer === 'stop' ? 'stopped' : 'worked');
        return;
      }

      let continuing: ReturnType<typeof offerFrom>;
      await waitFor(async () => {
        const call = await readFakeClaudeSessionMcpToolOutcome(vendor.logPath, commandId);
        if (call?.failure || CallToolResultSchema.safeParse(call?.result).data?.isError === true) {
          throw new Error(`Session plan offer failed: ${JSON.stringify(call?.failure ?? call?.result)}`);
        }
        return (continuing = offerFrom(opened, 'continuing')) !== undefined;
      }, { context: 'App receives the continuing plan', timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
      if (!continuing) throw new Error('Continuing offer is missing');
      expect(continuing.offer.plan.summary).toBe('Improve keyboard navigation');
      expect(continuing.offer.plan.tasks).toMatchObject(authoredTasks);
      expect(continuing.offer.begunParts).toEqual([{ taskId: 'events', title: 'Handle keyboard events' }]);
      const shown = await renderOffer(continuing.message, ui.serverId);
      cleanups.push(() => shown.unmount());
      await waitFor(() => shown.findAllHostsByTestId('plan-card-wait').some(isEnabled),
        { context: 'continuing card enables Wait for me' });
      await shown.pressByTestIdAsync('plan-card-wait');
      let waiting: ReturnType<typeof offerFrom>;
      await waitFor(() => (waiting = offerFrom(opened, 'waiting')) !== undefined, { context: 'same plan is waiting for the person' });
      if (!waiting) throw new Error('Waiting offer is missing');
      expect(waiting.offer.offerId).toBe(continuing.offer.offerId);
      await shown.unmount();
      cleanups.pop();
      const card = await renderOffer(waiting.message, ui.serverId);
      cleanups.push(() => card.unmount());
      await waitFor(() => card.findAllHostsByTestId('plan-card-start').some(isEnabled),
        { context: 'waiting card enables Start' });
      await card.pressByTestIdAsync('plan-card-start');

      const adoptionPrefix = '@happier/plan.adopt\n';
      const input = await waitForFakeClaudeUserText(vendor.logPath, text => text.includes(adoptionPrefix));
      const { taskIds }: { taskIds: { planTaskId: string; taskId: string }[] } =
        JSON.parse(input.slice(input.indexOf(adoptionPrefix) + adoptionPrefix.length).split('\n')[0]!);
      expect(taskIds.map(task => task.planTaskId).sort()).toEqual(authoredTasks.map(task => task.id).sort());
      expect(new Set(taskIds.map(task => task.taskId)).size).toBe(3);
      const readAgentTask = async (taskId: string) => {
        const result = await agent.execute('tasks.internal.read', { taskId });
        if (!result.ok) throw new Error(`Agent could not read Task ${taskId} (${result.errorCode})`);
        const read = InternalTaskReadOutputSchema.parse(result.result);
        if (read.status !== 'applied') throw new Error(`Agent Task read returned ${read.status}`);
        return read;
      };
      for (const { planTaskId, taskId } of taskIds) {
        const { scope, todo } = await readAgentTask(taskId);
        expect(todo).toMatchObject({ id: taskId, title: authoredTasks.find(task => task.id === planTaskId)?.title, state: 'started' });
        const result = await agent.execute('tasks.internal.transition', {
          scope, taskId, expectedVersion: todo.version, state: 'completed',
          claim: { kind: 'result', report: 'Verified in the stand-in Agent' },
        });
        if (!result.ok) throw new Error(`Agent could not complete Task ${taskId} (${result.errorCode})`);
        expect(InternalTaskMutationOutputSchema.parse(result.result)).toMatchObject({ status: 'applied', todo: { id: taskId, state: 'completed' } });
      }

      await card.unmount();
      cleanups.pop();
      opened.close();
      cleanups.pop();
      await ui.close();
      cleanups.pop();
      const reopenedUi = await connect();
      const reopened = await reopenedUi.ui.openSession(sessionId);
      cleanups.push(() => reopened.close());
      let started: ReturnType<typeof offerFrom>;
      await waitFor(() => (started = offerFrom(reopened, 'started')) !== undefined, { context: 'fresh App reads the settled offer' });
      if (!started) throw new Error('Settled offer is missing');
      expect(started.offer.offerId).toBe(waiting.offer.offerId);
      const reopenedCard = await renderOffer(started.message, reopenedUi.ui.serverId);
      cleanups.push(() => reopenedCard.unmount());
      expect(reopenedCard.findByTestId('plan-card-start')).toBeNull();
      for (const { taskId } of taskIds) {
        expect(await reopenedUi.execute('tasks.internal.read', { taskId })).toMatchObject({
          ok: true, result: { status: 'applied', todo: { id: taskId, state: 'completed' } },
        });
      }
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      const errors: unknown[] = [];
      for (const cleanup of cleanups.reverse()) {
        try { await cleanup(); } catch (error) { errors.push(error); }
      }
      if (errors.length && failure !== undefined) console.error('Plan offer journey cleanup failed', errors);
      else if (errors.length) throw new AggregateError(errors, 'Plan offer journey cleanup failed');
    }
  });
}
