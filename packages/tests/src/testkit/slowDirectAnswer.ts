import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, onTestFinished } from 'vitest';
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

/** A computer whose OpenCode takes 25 s for a message that says so. OpenCode tells only its own process about new messages. */
export async function startSlowAnswerComputer(label: string) {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  const testDir = createRunDirs({ runLabel: 'core' }).testDir(`direct-slow-answer-${label}-${randomUUID()}`);
  // A plain Account's terminal can't be paired.
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction', daemonAuthentication: 'existing-terminal',
    serverEnv: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } });
  onTestFinished(() => fixture.stop());
  const owner = await fixture.createAccount('owner', { encryptionMode: 'plain' });
  const agentDir = join(testDir, 'agent');
  await mkdir(agentDir, { recursive: true });
  await writeOpenCodeResponsesBoundary(agentDir, { echo: true, slowAnswer: { words: SLOW, ms: 25_000 } });
  const machine = await fixture.enrollDaemon(owner, { env: { HAPPIER_OPENCODE_BACKEND_MODE: 'server',
    HAPPIER_OPENCODE_PATH: join(agentDir, process.platform === 'win32' ? 'opencode.cmd' : 'opencode') } });
  return { fixture, owner, machine };
}

/** The person starts a Direct Session, keeps its page open, and sends a message whose answer comes long after. */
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
    const status = async () => {
      const now = await opened.status();
      if (seen.at(-1) !== JSON.stringify(now)) seen.push(JSON.stringify(now));
      return now;
    };
    const shows = async (words: string, timeoutMs: number) =>
      await waitFor(async () => { await status(); return opened.text().includes(`Answer to ${words}`); },
        { timeoutMs, context: `the open page shows the answer to ${words}` });
    const [quick, slow] = [`quick-${randomUUID()}`, `${SLOW}${randomUUID()}`];
    try {
      await send(quick);
      await shows(quick, 240_000);
      await waitFor(async () => !(await status()).stop, { timeoutMs: 30_000, context: 'the first turn is over' });
      await send(slow);
      await waitFor(async () => { const { state, stop } = await status(); return state === 'thinking' && stop; },
        { timeoutMs: 20_000, context: 'the page shows the work and Stop' });
      expect(opened.text()).not.toContain(`Answer to ${slow}`);
      await shows(slow, 60_000);
      await waitFor(async () => !(await status()).stop, { timeoutMs: 30_000, context: 'the page stops offering Stop' });
    } finally {
      console.log('[slow-answer]', JSON.stringify({ seen, question: opened.text().includes(slow), first: opened.text().includes(quick), issue: opened.issue() }));
      opened.close();
    }
  });
}
