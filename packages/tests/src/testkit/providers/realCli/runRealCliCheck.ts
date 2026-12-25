import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { getAgentCliBinaryNames, resolveVendorResumeIdFromSessionMetadata, type AgentId } from '@happier-dev/agents';
import { MachinesAgentsListOutputSchema, resolveMachineAgentExecutionStateV1 } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES_V1 } from '@happier-dev/protocol/generated/agents/bundledAgentIdentitiesV1';
import { readRuntimeDescriptorV1 } from '@happier-dev/protocol/sessions/metadata/runtimeDescriptorV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { startProjectDaemonFixture } from '../../daemon/projectDaemon';
import { fetchSessionV2 } from '../../sessions';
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

    const checkAsPerson = async (agentId: AgentId, execute: Execute): Promise<RealCliOutcome> => {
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
      const created = SessionSpawnNewActionResultV1Schema.parse(await act('session.spawn_new', {
        executionTarget: machine.target,
        directory: { kind: 'path', path: machine.workspaceDir },
        agentTarget: { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES_V1[agentId] },
        permissionMode: 'read-only',
        approvalProfileId: null,
        configuration: { mode: { value: null, updatedAtMs }, model: { value: modelId, updatedAtMs, selectionSource: 'explicit' },
          permissionIntent: { value: 'read-only', updatedAtMs }, options: {} },
        connectedServices: { v: 2, bindingsByServiceId: {} },
        terminal: { mode: 'plain' },
      }));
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
        const word = `word${randomBytes(4).toString('hex')}`;
        const first = await ask(`Remember this word: ${word}. Do not use any tools. Reply with exactly that word and nothing else.`);
        const issue = first.status === 'failed' && 'runtimeIssueV1' in first ? first.runtimeIssueV1
          : first.status === 'replied' && first.outcome.kind === 'failed' && 'runtimeIssueV1' in first.outcome ? first.outcome.runtimeIssueV1 : null;
        if (isMissingAccount(state, issue)) return { agentId, status: 'no account', detail: `${issue?.code} (${about})` };
        expectReply('First turn', first, word);
        const conversation = await readConversation();
        const ran = await account.readSessionMetadata(sessionId);
        // What the Session itself recorded, not what was asked for; most Agents have one route and record none.
        about += `, ran ${ran.sessionModelsV1?.currentModelId ?? 'a model it did not name'}, route ${readRuntimeDescriptorV1(ran.runtimeDescriptorV1)?.agent.backendMode ?? 'not recorded'}`;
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

    const check = (agentId: AgentId) => account.withPersonActionClient((execute) => checkAsPerson(agentId, execute), { surface: 'coreAction' });
    return { check, stop: () => fixture.stop() };
  } catch (error) {
    await fixture.stop();
    throw error;
  }
}
