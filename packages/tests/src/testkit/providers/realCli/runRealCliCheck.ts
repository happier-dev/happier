import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { getAgentCliBinaryNames, resolveVendorResumeIdFromSessionMetadata, type AgentId } from '@happier-dev/agents';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol';
import { SessionTranscriptGetSemanticSuccessSchema } from '@happier-dev/protocol/actions/specs/session/transcript';
import { MachinesAgentsListOutputSchema, resolveMachineAgentExecutionStateV1, type MachineAgentExecutionStateV1 } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES_V1 } from '@happier-dev/protocol/generated/agents/bundledAgentIdentitiesV1';
import { readRuntimeDescriptorV1 } from '@happier-dev/protocol/sessions/metadata/runtimeDescriptorV1';
import { readSessionModelCatalogV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { startProjectDaemonFixture } from '../../daemon/projectDaemon';
import { fetchSessionV2 } from '../../sessions';
import { createUserScopedSocketCollector } from '../../socketClient';
import { sleep, waitFor } from '../../timing';
import { resolveCheckModelId, TRUST_FOLDER_ARGS } from './agents';
import { isMissingAccount, readUnavailableStatus, type RealCliOutcome } from './outcome';

const TURN_TIMEOUT_MS = 180_000;

/** One Home and one daemon for the whole run. The daemon sees this computer's real CLIs and sign-ins. */
export async function startRealCliCheck(testDir: string) {
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction' });
  try {
    const account = await fixture.createAccount('real-cli-check');
    const machine = await fixture.enrollDaemon(account, { env: {
      // The fixture gives Claude an empty config folder; this check needs the one that is signed in.
      HAPPIER_CLAUDE_CONFIG_DIR: process.env.HAPPIER_CLAUDE_CONFIG_DIR ?? process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'),
    } });
    const { machineId } = machine.target;
    type Execute = Parameters<Parameters<typeof account.withPersonActionClient>[0]>[0];

    /** One Run: an answer, Stop in a running answer, the next answer, close, reopen, the last answer. Each is stored in that Run once. */
    const checkRun = async (params: Readonly<{ agentId: AgentId; state: MachineAgentExecutionStateV1; modelId: string | null; sessionId: string;
      act: (...args: Parameters<Execute>) => Promise<unknown> }>) => {
      const { agentId, state, modelId, sessionId, act } = params;
      const word = `word${randomBytes(4).toString('hex')}`;
      const firstInputId = randomUUID();
      const { runId, sidechainId } = ExecutionRunStartResponseSchema.parse(await act('execution.run.start', {
        sessionId, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId }, localInputId: firstInputId,
        instructions: `Remember this word: ${word}. Do not use any tools. Reply with exactly that word and nothing else.`,
        permissionMode: 'read_only', ...(modelId ? { modelId } : { modelSelection: null }), connectedServices: 'native',
        retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
      }));
      const readRun = async () => ExecutionRunGetResponseSchema.parse(await act('execution.run.get', { sessionId, runId })).run;
      const send = async (message: string) => {
        const localInputId = randomUUID();
        await act('session.message.send', { sessionId, message, localId: localInputId, recipient: { kind: 'execution_run', runId }, reply: 'none' });
        return localInputId;
      };
      const readAnswers = async () => {
        const { items, hasMore } = SessionTranscriptGetSemanticSuccessSchema.parse(await act('session.transcript.get',
          { sessionId, scope: 'sidechain', sidechainId, roles: ['assistant'], limit: 100, maxCharsPerMessage: 50_000 }));
        if (hasMore) throw new Error('Run: more than 100 stored answers');
        return items.map((item) => item.text ?? '');
      };
      const expectAnswer = async (step: string, inputId: string, expected: string) => {
        await waitFor(async () => {
          const run = await readRun();
          if (run.inputTurns?.last?.inputIds.includes(inputId)) return true;
          if (run.status !== 'running') throw new Error(`${step}: the Run ended (${run.status}): ${JSON.stringify(run.error)}`);
          return false;
        }, { timeoutMs: TURN_TIMEOUT_MS, intervalMs: 500, failFast: true, context: step });
        const last = (await readRun()).inputTurns?.last;
        if (last?.state !== 'completed') throw new Error(`${step}: ${JSON.stringify(last)}`);
        // The text a person reads in the Run, whole and once; it may be stored just after the turn ends.
        let stored: string[] = [];
        await waitFor(async () => {
          stored = await readAnswers();
          return stored.some((text) => text.trim() === expected);
        }, { timeoutMs: 20_000, intervalMs: 500 }).catch(() => undefined);
        if (stored.filter((text) => text.includes(expected)).length !== 1 || !stored.some((text) => text.trim() === expected)) {
          throw new Error(`${step}: expected ${JSON.stringify(expected)} once, stored ${JSON.stringify(stored).slice(-2_000)}`);
        }
      };
      const count = (from: number) => Array.from({ length: 20 }, (_, index) => String(from + index));
      const countThenWord = (from: number) => ({
        message: `Do not use any tools. Write the numbers from ${from} to ${from + 19}, one per line, then on the last line the word I asked you to remember. Write nothing else.`,
        answer: [...count(from), word].join('\n'),
      });

      try {
        await expectAnswer('Run, first answer', firstInputId, word);
      } catch (failure) {
        const run = await readRun();
        const error = run.inputTurns?.last?.error ?? run.error;
        if (isMissingAccount(state, error?.runtimeIssueV1)) return error?.code;
        throw failure;
      }
      const answersBefore = (await readAnswers()).length;
      const live = createUserScopedSocketCollector(fixture.server.baseUrl, account.auth.token, { declareCurrentAccountStoredContentCompatibility: true });
      let longInputId: string;
      try {
        live.connect();
        await waitFor(() => live.isConnected(), { context: 'Run, the live view opens' });
        longInputId = await send('Do not use any tools. Write the numbers from 1 to 3000, one per line, without skipping any.');
        // Stop belongs in a visible answer: thinking is not an answer, and how long it takes differs per model.
        await waitFor(() => live.getEvents().filter((event) => {
          if (event.kind !== 'ephemeral' || !event.payload.type?.startsWith('transcript-stream-segment')) return false;
          const { message } = event.payload as { message?: { sidechainId?: string; messageRole?: string } };
          return message?.sidechainId === sidechainId && message.messageRole === 'agent';
        }).length >= 3, { timeoutMs: TURN_TIMEOUT_MS, context: 'Run, the long answer is being written' });
      } finally {
        live.close();
      }
      const { inputTurns } = await readRun();
      if (!inputTurns?.current?.inputIds.includes(longInputId)) throw new Error('Run, Stop: the long answer ended before Stop');
      await act('execution.run.cancel_turn', { sessionId, runId, occurrenceId: inputTurns.occurrenceId, turnId: inputTurns.current.turnId });
      await waitFor(async () => {
        const last = (await readRun()).inputTurns?.last;
        return last?.state === 'cancelled' && last.inputIds.includes(longInputId);
      }, { timeoutMs: 60_000, intervalMs: 250, context: 'Run, Stop: the running turn is cancelled' });
      await waitFor(async () => (await readAnswers()).length === answersBefore + 1,
        { timeoutMs: 20_000, intervalMs: 500, context: 'Run, Stop: the part written before Stop stays in the Run' });

      const afterStop = countThenWord(101);
      await expectAnswer('Run, answer after Stop', await send(afterStop.message), afterStop.answer);
      const conversation = JSON.stringify((await readRun()).resumeHandle);

      await act('execution.run.stop', { sessionId, runId });
      await waitFor(async () => (await readRun()).status !== 'running', { timeoutMs: 60_000, intervalMs: 250, context: 'Run, reopen: the Run closes' });
      // What the App's Reopen does with a long-lived Run; the next message then goes to it as to any working Run.
      await act('execution.run.ensure', { sessionId, runId, resume: true });
      const reopened = countThenWord(201);
      await expectAnswer('Run, answer after reopening', await send(reopened.message), reopened.answer);
      const reopenedConversation = JSON.stringify((await readRun()).resumeHandle);
      if (!conversation || reopenedConversation !== conversation) {
        throw new Error(`Run, reopen: vendor conversation changed from ${conversation} to ${reopenedConversation}`);
      }

      const stored = await readAnswers();
      for (const answer of [word, afterStop.answer, reopened.answer]) {
        if (stored.filter((text) => text.trim() === answer).length !== 1) throw new Error(`Run, at the end: ${JSON.stringify(answer)} is not stored exactly once`);
      }
      await act('execution.run.stop', { sessionId, runId });
    };

    const checkAsPerson = async (agentId: AgentId, execute: Execute, journey: 'session' | 'run'): Promise<RealCliOutcome> => {
      const act = async (...[actionId, input]: Parameters<Execute>) => {
        const result = await execute(actionId, input);
        if (!result.ok) throw new Error(`${actionId} refused: ${JSON.stringify(result)}`);
        return result.result;
      };

      const { items: agents } = MachinesAgentsListOutputSchema.parse(await act('machines.agents.list', { machineId, agentId, refresh: true }));
      const agent = agents.find((candidate) => candidate.agentId === agentId);
      if (!agent) throw new Error('machines.agents.list does not know this Agent');
      const state = resolveMachineAgentExecutionStateV1(agent);
      const unavailable = readUnavailableStatus(state);
      if (unavailable) return { agentId, status: unavailable, detail: state };

      const modelId = await resolveCheckModelId({ agentId, env: process.env, readModels: async () => {
        const { items } = await act('agents.models.list', { machineId, agentId, limit: 200 }) as { items: { id?: string; modelId?: string; costTier?: unknown }[] };
        return items.flatMap((item) => {
          const id = item.id ?? item.modelId;
          return id ? [{ id, costTier: item.costTier }] : [];
        });
      } });
      const trustArgs = TRUST_FOLDER_ARGS[agentId];
      // Happier never trusts a folder for the person; here the check is that person, in its own empty folder.
      if (trustArgs) spawnSync(process.env[`HAPPIER_${agentId.toUpperCase()}_PATH`] ?? getAgentCliBinaryNames(agentId)[0]!, trustArgs,
        { cwd: machine.workspaceDir, stdio: 'ignore', timeout: 60_000 });
      let about = `${agent.version ?? 'unknown version'}, asked for ${modelId ?? 'the default model'}`;
      const updatedAtMs = Date.now();
      const started = await execute('session.spawn_new', {
        executionTarget: machine.target,
        directory: { kind: 'path', path: machine.workspaceDir },
        agentTarget: { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES_V1[agentId] },
        permissionMode: 'read-only',
        approvalProfileId: null,
        configuration: { mode: { value: null, updatedAtMs }, model: { value: modelId, updatedAtMs, selectionSource: 'explicit' },
          permissionIntent: { value: 'read-only', updatedAtMs }, options: {} },
        connectedServices: { v: 2, bindingsByServiceId: {} },
        terminal: { mode: 'plain' },
      });
      // Some Agents ask for the sign-in when the conversation opens, before any turn.
      const refusal = started.ok ? undefined : SessionSpawnNewActionResultV1Schema.safeParse(started.details).data;
      const launchError = refusal?.type === 'error' && 'launchError' in refusal ? refusal.launchError : undefined;
      if (isMissingAccount(state, launchError)) {
        return { agentId, status: 'no account', detail: `${launchError?.code} (${about})` };
      }
      if (!started.ok) throw new Error(`session.spawn_new refused: ${JSON.stringify(started)}`);
      const created = SessionSpawnNewActionResultV1Schema.parse(started.result);
      if (created.type !== 'success') throw new Error(`Session start: ${JSON.stringify(created)}`);
      const { sessionId } = created;
      const readSession = () => fetchSessionV2(fixture.server.baseUrl, account.auth.token, sessionId);
      const readConversation = async () => resolveVendorResumeIdFromSessionMetadata(agentId, await account.readSessionMetadata(sessionId));
      const ask = async (message: string) => SessionMessageSendResultV1Schema.parse(
        await act('session.message.send', { sessionId, message, reply: 'wait', timeoutSeconds: TURN_TIMEOUT_MS / 1_000 }));
      const expectReply = (step: string, reply: Awaited<ReturnType<typeof ask>>, expected: string) => {
        const text = reply.status === 'replied' && reply.outcome.kind === 'answer' && 'text' in reply.outcome ? reply.outcome.text : null;
        if (text?.trim() !== expected) throw new Error(`${step}: expected ${expected}, got ${JSON.stringify(text ?? reply)}`);
      };

      try {
        if (journey === 'run') {
          const missing = await checkRun({ agentId, state, modelId, sessionId, act });
          if (missing) return { agentId, status: 'no account', detail: `${missing} (${about}, as a Run)` };
          return { agentId, status: 'passed', detail: `${about}, as a Run` };
        }
        const word = `word${randomBytes(4).toString('hex')}`;
        const first = await ask(`Remember this word: ${word}. Do not use any tools. Reply with exactly that word and nothing else.`);
        const issue = first.status === 'failed' && 'runtimeIssueV1' in first ? first.runtimeIssueV1
          : first.status === 'replied' && first.outcome.kind === 'failed' && 'runtimeIssueV1' in first.outcome ? first.outcome.runtimeIssueV1 : null;
        if (isMissingAccount(state, issue)) return { agentId, status: 'no account', detail: `${issue?.code} (${about})` };
        expectReply('First turn', first, word);
        const conversation = await readConversation();
        const ran = await account.readSessionMetadata(sessionId);
        // What the Session itself recorded, not what was asked for; most Agents have one route and record none.
        about += `, ran ${readSessionModelCatalogV1(ran)?.currentModelId ?? 'a model it did not name'}, route ${readRuntimeDescriptorV1(ran.runtimeDescriptorV1)?.agent.backendMode ?? 'not recorded'}`;
        if (!conversation) throw new Error('First turn: the Session has no vendor conversation id');

        const answeredTurnId = (await readSession()).latestTurnId;
        await act('session.message.send', { sessionId, reply: 'none',
          message: 'Do not use any tools. Write the numbers from 1 to 3000, one per line, without skipping any.' });
        let runningTurnId: unknown;
        await waitFor(async () => {
          const current = await readSession();
          runningTurnId = current.latestTurnId;
          return current.latestTurnStatus === 'in_progress' && runningTurnId !== answeredTurnId;
        }, { timeoutMs: TURN_TIMEOUT_MS, intervalMs: 250, context: 'Stop: the long answer starts' });
        await sleep(3_000);
        const running = await readSession();
        if (running.latestTurnId !== runningTurnId || running.latestTurnStatus !== 'in_progress') {
          throw new Error(`Stop: the long answer ended before Stop (${running.latestTurnStatus})`);
        }
        await act('session.turn.cancel', { sessionId });
        await waitFor(async () => {
          const current = await readSession();
          return current.latestTurnId === runningTurnId && current.latestTurnStatus === 'cancelled';
        }, { timeoutMs: 60_000, intervalMs: 250, context: 'Stop: the running turn is cancelled' });

        await act('session.stop', { sessionId });
        await waitFor(async () => !(await readSession()).active, { timeoutMs: 60_000, intervalMs: 250, context: 'Reopen: the Session closes' });
        await act('session.open', { serverId: machine.target.serverId, sessionId, intent: 'resume' });
        expectReply('Reopen', await ask('Which word did I ask you to remember? Do not use any tools. Reply with exactly that word and nothing else.'), word);
        const reopened = await readConversation();
        if (reopened !== conversation) throw new Error(`Reopen: vendor conversation changed from ${conversation} to ${reopened}`);
        return { agentId, status: 'passed', detail: about };
      } catch (error) {
        throw new Error(`${error instanceof Error ? error.message : String(error)} (${about})`, { cause: error });
      } finally {
        // A Session left open by a failed step must not keep its CLI running beside the next Agent.
        await execute('session.stop', { sessionId }).catch(() => undefined);
      }
    };

    const check = (agentId: AgentId, journey: 'session' | 'run') =>
      account.withPersonActionClient((execute) => checkAsPerson(agentId, execute, journey), { surface: 'coreAction' });
    return { check, stop: () => fixture.stop() };
  } catch (error) {
    await fixture.stop();
    throw error;
  }
}
