import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { waitFor } from '../../src/testkit/timing';

function hasRunner(home: string, sessionId: string): boolean {
  const temp = join(home, 'tmp');
  return readdirSync(temp, { recursive: true, encoding: 'utf8' }).some(path => {
    if (!/daemon-sessions[^/\\]*[/\\][^/\\]+\.json$/u.test(path)) return false;
    try {
      const row = JSON.parse(readFileSync(join(temp, path), 'utf8')) as {
        happySessionId?: string; pid?: number;
      };
      return row.happySessionId === sessionId && typeof row.pid === 'number';
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  });
}

async function makeOwnedDirectoriesWritable(path: string): Promise<void> {
  await chmod(path, 0o700);
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.isDirectory()) await makeOwnedDirectoriesWritable(join(path, entry.name));
  }
}

// The Home goes away at the runner's first request, or while it prepares the Agent.
it.each([
  { placement: 'shared', request: 1 }, { placement: 'shared', request: 30 }, { placement: 'own', request: 1 },
] as const)('answers the original and the next message in order after the Home restarts at request $request of a starting runner ($placement)', async ({ placement, request: cut }) => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  const testDir = await mkdtemp(join(tmpdir(), 'happier-home-restart-'));
  let fixture: Awaited<ReturnType<typeof startProjectDaemonFixture>> | undefined;
  try {
    let watched: { home: string; sessionId: string } | undefined;
    let requests = 0;
    fixture = await startProjectDaemonFixture({
      testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction', daemonAuthentication: 'existing-terminal',
      advertiseRequestObservationEndpoint: true,
      serverEnv: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      },
      requestObservation: {
        onRequestStart() {
          if (watched && hasRunner(watched.home, watched.sessionId)) requests += 1;
        },
      },
    });
    const home = fixture;
    const owner = await home.createAccount('owner', { encryptionMode: 'plain' });
    await home.claimHomeOwner(owner);
    const person = placement === 'own' ? owner : await home.createAccount('guest', { encryptionMode: 'plain' });
    const agent = await createIsolatedFakeClaudeControlShim({
      testDir, captureEnvironmentKeys: [], logFullStdin: true, scenario: 'echo-user-text',
    });
    const machine = await home.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: agent.executablePath } });
    if (placement === 'shared') {
      const ownerId = readAccountIdFromToken(owner.credentials.token);
      const guestId = readAccountIdFromToken(person.credentials.token);
      if (!ownerId || !guestId) throw new Error('Missing fixture Account IDs');
      const team = await owner.executeAsPerson('teams.create', { v: 1, name: 'Private test computer',
        initialOwnerAccountId: ownerId, requestKey: randomUUID() });
      expect(team).toMatchObject({ ok: true });
      const membership = await owner.executeAsPerson('teams.members.add', {
        v: 1, teamId: TeamCreationResultV1Schema.parse(team.ok ? team.result : undefined).id,
        accountId: guestId, role: 'member', historyAccess: 'all_existing',
      });
      expect(membership).toMatchObject({ ok: true });
      expect(await owner.executeAsPerson('machines.access.grant.set', {
        ...machine.target, level: 'view', accessClass: 'full', principal: { kind: 'account', accountId: guestId },
      })).toMatchObject({ ok: true, result: { kind: 'saved' } });
    }
    const { sessionId } = await home.assertKnownGoodSessionControl(person, machine, { surface: 'person' });
    const query = { baseUrl: home.server.baseUrl, token: person.auth.token, sessionId };
    const read = () => fetchSessionV2(query.baseUrl, query.token, sessionId);
    const received = async (texts: string[]) => (await readFile(agent.logPath, 'utf8').catch(() => '')).split('\n')
      .filter(line => line.includes('sdk_stdin'))
      .flatMap(line => texts.filter(text => line.includes(text)));
    const [control, original, later] = ['control', 'original', 'later'].map(label => `home-restart-${label}-${randomUUID()}`) as [string, string, string];
    const send = async (text: string) => {
      const result = await person.executeAsPerson('session.message.send', { sessionId, localId: text, message: text, reply: 'none' });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'accepted' } });
    };
    await send(control);
    await waitFor(async () => (await received([control])).length === 1 && (await read()).latestTurnStatus === 'completed',
      { context: 'known-good control reaches the Agent and completes', timeoutMs: 120_000 });
    expect(await person.executeAsPerson('session.stop', { sessionId, stopIntent: 'explicit_stop' })).toMatchObject({ ok: true });
    await waitFor(async () => !(await read()).active && !hasRunner(machine.homeDir, sessionId),
      { context: 'person Stop retires the runner', timeoutMs: 60_000 });
    await machine.restart(async () => {
      await send(original);
      expect((await listPendingQueueV2(query)).data.pending).toEqual(expect.arrayContaining([expect.objectContaining({ localId: original })]));
      expect(await received([original])).toEqual([]);
      watched = { home: machine.homeDir, sessionId };
    });
    await waitFor(() => requests >= cut, { context: 'runner reaches the Home while starting', timeoutMs: 90_000 });
    await home.restartHome(async () => { expect(await received([original])).toEqual([]); });
    await send(later);
    await waitFor(async () => (await received([original, later])).length >= 2,
      { context: 'the Agent receives both messages', timeoutMs: 180_000 })
      .catch(async (error: unknown) => { throw new Error(JSON.stringify((await read()).lastRuntimeIssue), { cause: error }); });
    await waitFor(async () => (await read()).latestTurnStatus === 'completed'
      && (await listPendingQueueV2(query)).data.pending?.length === 0,
    { context: 'Home settles the replies and drains Pending', timeoutMs: 90_000 });
    expect(await received([original, later])).toEqual([original, later]);
    const transcript = await fetchJson<{ messages: { localId: string | null }[] }>(
      `${query.baseUrl}/v1/sessions/${sessionId}/messages?afterSeq=0&limit=500`, { headers: { Authorization: `Bearer ${query.token}` } });
    expect(transcript.data.messages.map(row => row.localId).filter(id => id === original || id === later)).toEqual([original, later]);
  } finally {
    try { await fixture?.stop(); } finally {
      await makeOwnedDirectoriesWritable(testDir);
      await rm(testDir, { recursive: true, force: true });
    }
  }
}, 900_000);
