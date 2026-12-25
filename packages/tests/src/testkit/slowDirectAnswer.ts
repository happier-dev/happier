import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, onTestFinished } from 'vitest';
import { z } from 'zod';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from './daemon/projectDaemon';
import { joinSessionStart } from './joinSessionStart';
import { writeOpenCodeResponsesBoundary } from './openCodeNativeBoundary';
import { createRunDirs } from './runDir';
import { waitFor } from './timing';

type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;
type Computer = Awaited<ReturnType<ProjectDaemonFixture['enrollDaemon']>>;
const SLOW = 'slow-';
const ASK = 'choose-';
const QUESTION = 'Which colour should the fixture use?';
const AskedQuestion = z.object({ questions: z.tuple([z.object({ id: z.string(), question: z.literal(QUESTION),
  options: z.array(z.object({ id: z.string(), label: z.string() })) })]) });

/** A computer whose OpenCode takes 25 s for a message that says so, and asks a question for another. OpenCode tells only its own process about new messages. */
export async function startSlowAnswerComputer(label: string, encryptionMode: 'plain' | 'e2ee' = 'plain') {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  const testDir = createRunDirs({ runLabel: 'core' }).testDir(`direct-slow-answer-${label}-${randomUUID()}`);
  const plain = encryptionMode === 'plain';
  // A plain Account's terminal can't be paired.
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    ...(plain ? { daemonAuthentication: 'existing-terminal',
      serverEnv: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } } : {}) });
  onTestFinished(() => fixture.stop());
  const owner = await fixture.createAccount('owner', plain ? { encryptionMode } : {});
  const agentDir = join(testDir, 'agent');
  await mkdir(agentDir, { recursive: true });
  await writeOpenCodeResponsesBoundary(agentDir, { echo: true, slowAnswer: { words: SLOW, ms: 25_000 },
    asks: { words: ASK, question: QUESTION, options: ['Blue', 'Green'] } });
  const machine = await fixture.enrollDaemon(owner, { env: { HAPPIER_OPENCODE_BACKEND_MODE: 'server',
    HAPPIER_OPENCODE_PATH: join(agentDir, process.platform === 'win32' ? 'opencode.cmd' : 'opencode') } });
  return { fixture, owner, machine };
}

/** The person starts a Direct Session, keeps its page open, sends a message whose answer comes long after, and answers the Agent's question. */
export async function expectSlowAnswerOnOpenPage(person: Person, machine: Computer) {
  const started = await joinSessionStart(person, machine.target.serverId, await person.executeAsPerson('session.spawn_new', {
    executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } }, permissionMode: 'read-only',
    approvalProfileId: null, transcriptStorage: 'direct', connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' } }));
  const session = started.ok ? SessionSpawnNewActionResultV1Schema.parse(started.result) : undefined;
  if (session?.type !== 'success') throw new Error(`Session start: ${JSON.stringify(started)}`);
  const { sessionId } = session;

  await person.withPersonActionClient(async (execute, _compose, openSession) => {
    const opened = await openSession(sessionId);
    const send = async (message: string) => expect(await execute('session.message.send', { sessionId, message }), message).toMatchObject({ ok: true });
    const seen: string[] = [];
    let asked: Awaited<ReturnType<typeof opened.questions>> = [];
    const status = async () => {
      const now = await opened.status();
      if (seen.at(-1) !== JSON.stringify(now)) seen.push(JSON.stringify(now));
      return now;
    };
    // The stand-in repeats all it was sent, also what the App puts before the words.
    const onPage = (kind: 'user-text' | 'agent-text', words: string) =>
      Object.values(JSON.parse(opened.text()) as Record<string, Readonly<{ kind: string }>>)
        .some(message => message.kind === kind && JSON.stringify(message).includes(words));
    const shows = async (words: string, timeoutMs: number) =>
      await waitFor(async () => { await status(); return onPage('agent-text', words); },
        { timeoutMs, context: `the open page shows the answer to ${words}` });
    const [quick, slow] = [`quick-${randomUUID()}`, `${SLOW}${randomUUID()}`];
    try {
      await send(quick);
      await shows(quick, 240_000);
      await waitFor(async () => !(await status()).stop, { timeoutMs: 30_000, context: 'the first turn is over' });
      await send(slow);
      await waitFor(async () => { const { state, stop } = await status(); return state === 'thinking' && stop; },
        { timeoutMs: 20_000, context: 'the page shows the work and Stop' });
      await waitFor(async () => { await status(); return onPage('user-text', slow); }, { timeoutMs: 15_000, context: 'the page shows the message' });
      expect(onPage('agent-text', slow)).toBe(false);
      await shows(slow, 60_000);
      await waitFor(async () => !(await status()).stop, { timeoutMs: 30_000, context: 'the page stops offering Stop' });

      await send(`${ASK}${randomUUID()}`);
      await waitFor(async () => { await status(); asked = await opened.questions(); return asked.length === 1; },
        { timeoutMs: 30_000, context: "the page shows the Agent's question" });
      expect((await status()).state).toBe('action_required');
      const { questions: [question] } = AskedQuestion.parse(asked[0]?.arguments);
      const green = question.options.find(option => option.label === 'Green');
      if (!green) throw new Error('The question lost its options');
      expect(await execute('session.user_action.answer', { sessionId, requestId: asked[0]?.id,
        answers: [{ question: question.id, values: [green.id] }] })).toMatchObject({ ok: true });
      await waitFor(async () => { await status(); return onPage('agent-text', 'Chosen Green'); },
        { timeoutMs: 30_000, context: 'the page shows what the Agent did with the choice' });
      await waitFor(async () => { asked = await opened.questions(); return asked.length === 0 && !(await status()).stop; },
        { timeoutMs: 30_000, context: 'the page no longer asks and the turn is over' });
    } finally {
      console.log('[slow-answer]', JSON.stringify({ seen, asked, question: opened.text().includes(slow), first: opened.text().includes(quick), issue: opened.issue(),
        // Tells a page that was not told from a page that can't read the conversation.
        afterReadingAgain: await opened.readAgain().then(() => ({ text: opened.text().slice(0, 600), issue: opened.issue() }), String) }));
      opened.close();
    }
  });
}
