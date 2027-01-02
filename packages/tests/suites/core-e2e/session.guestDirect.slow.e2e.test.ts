
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { bindMachineAccessActionHttpRequestV1 } from '@happier-dev/protocol/actions/machineAccessActionFamily';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ExternalSessionTranscriptPageResponseSchema } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { selectOwnAgentKey, SYNTHETIC_CREDENTIAL_MARKER } from '../../src/testkit/ownAgentKey';
import { fetchJson } from '../../src/testkit/http';
import { createRunDirs } from '../../src/testkit/runDir';
import { expectSlowAnswerOnOpenPage, startSlowAnswerComputer } from '../../src/testkit/slowDirectAnswer';
import { waitFor } from '../../src/testkit/timing';

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;

async function accept(person: Person, actionId: Parameters<Person['executeAsPerson']>[0], input: unknown) {
  const settled = await person.executeAsPerson(actionId, input);
  if (!settled.ok) throw new Error(`${actionId} refused: ${JSON.stringify(settled)}`);
  return settled.result;
}

/** A read that fails is tried again by the App until it works, so nobody waits for its end. */
async function readAgain(opened: Readonly<{ readAgain(): Promise<void> }>) {
  await Promise.race([opened.readAgain().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 5_000))]);
}

function accountIdOf(person: Person) {
  const accountId = readAccountIdFromToken(person.credentials.token);
  if (!accountId) throw new Error('Fixture credential omitted its Account');
  return accountId;
}

it.each(['plain', 'e2ee'] as const)("shows a %s guest their own Direct Session on somebody else's computer, and stores no message", async encryptionMode => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  const testDir = createRunDirs({ runLabel: 'core' }).testDir(`guest-direct-${encryptionMode}-${randomUUID()}`);
  const plain = encryptionMode === 'plain';
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    ...(plain ? { serverEnv: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } } : {}) });
  onTestFinished(() => fixture.stop());
  const mode = plain ? { encryptionMode } as const : {};
  const owner = await fixture.createAccount('owner', mode);
  const guest = await fixture.createAccount('guest', mode);
  await fixture.claimHomeOwner(owner);
  const team = TeamCreationResultV1Schema.parse(await accept(owner, 'teams.create', { v: 1, name: 'Shared computer',
    initialOwnerAccountId: accountIdOf(owner), requestKey: randomUUID() }));
  await accept(owner, 'teams.members.add', { v: 1, teamId: team.id, accountId: accountIdOf(guest), role: 'member', historyAccess: 'all_existing' });
  const agentDir = join(testDir, 'agent');
  await mkdir(agentDir, { recursive: true });
  const script = await writeFakeCodexAppServerScript({ dir: agentDir, requestLogPath: join(agentDir, 'requests.jsonl'), persistThreadRollouts: true });
  const machine = await fixture.enrollDaemon(owner, { env: { CODEX_HOME: join(agentDir, 'codex'), HAPPIER_CODEX_APP_SERVER_BIN: script,
    HAPPIER_CODEX_PATH: script, HAPPIER_CODEX_APP_SERVER_RPC_TIMEOUT_MS: '60000' } });
  const access = { ...machine.target, principal: { kind: 'account', accountId: accountIdOf(guest) } };
  expect(await accept(owner, 'machines.access.grant.set', { ...access, level: 'view', accessClass: 'full' })).toMatchObject({ kind: 'saved' });
  // An encrypted guest's Agent signs in with the guest's own key.
  if (!plain) await accept(owner, 'machines.access.prepareKeys', machine.target);
  const ownKey = plain ? {} : await selectOwnAgentKey(guest, `${SYNTHETIC_CREDENTIAL_MARKER}guest-${randomUUID()}`, 'OPENAI_API_KEY');
  const { dataDir } = fixture.server;
  const database = join(dataDir, (await readdir(dataDir, { recursive: true })).map(String).find(name => name.endsWith('.sqlite'))!);
  const home = (sessionId: string) => {
    const db = new DatabaseSync(database, { readOnly: true });
    try {
      return { state: db.prepare('select currentStorageState as state from Session where id = ?').get(sessionId)?.state,
        rows: db.prepare('select count(*) as n from SessionMessage where sessionId = ?').get(sessionId)?.n };
    } finally { db.close(); }
  };
  const words = (label: string) => `${label}-${encryptionMode}-${randomUUID()}`;
  const [first, second] = [words('first'), words('second')];

  const started = await joinSessionStart(guest, machine.target.serverId, await guest.executeAsPerson('session.spawn_new', { ...ownKey,
    executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir }, agentTarget, permissionMode: 'read-only',
    approvalProfileId: null, transcriptStorage: 'direct', connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' } }));
  const session = started.ok ? SessionSpawnNewActionResultV1Schema.parse(started.result) : undefined;
  if (session?.type !== 'success') throw new Error(`Session start: ${JSON.stringify(started)}`);
  const { sessionId } = session;

  await guest.withPersonActionClient(async (execute, _compose, openSession) => {
    const send = async (message: string) => expect(await execute('session.message.send', { sessionId, message }),
      message).toMatchObject({ ok: true });
    const shows = async (opened: Awaited<ReturnType<typeof openSession>>, text: string) =>
      await waitFor(() => opened.text().includes(text), { timeoutMs: 120_000, context: `the App shows ${text}` });

    // Opened late: the conversation so far comes from the computer.
    await send(first);
    await waitFor(async () => { const late = await openSession(sessionId); await readAgain(late); late.close(); return late.text().includes(first); },
      { timeoutMs: 240_000, context: 'the guest reads the conversation so far' });
    // Open while the Agent answers: the new words arrive without asking again.
    const opened = await openSession(sessionId);
    await send(second);
    await shows(opened, second);
    expect(home(sessionId)).toEqual({ state: 'machine_only', rows: 0 });

    // Older parts come page by page.
    const page = async (input: Readonly<Record<string, unknown>>) => {
      const answer = ExternalSessionTranscriptPageResponseSchema.parse(await opened.ask(RPC_METHODS.TRANSCRIPT_PAGE, { maxBytes: 1_000_000, ...input }));
      if (!answer.ok) throw new Error(`The conversation was not read: ${answer.errorCode}`);
      return answer;
    };
    const pages = [await page({ maxItems: 1 })];
    while (pages.at(-1)!.hasMore && pages.length < 20) pages.push(await page({ maxItems: 1, cursor: pages.at(-1)!.nextCursor }));
    expect(pages.length).toBeGreaterThan(1);
    expect(JSON.stringify(pages[0])).not.toContain(first);
    expect(JSON.stringify(pages)).toContain(first);

    // The computer's owner has a conversation of their own there. Naming it reads the guest's conversation, never that one.
    const [others, theirs] = [randomUUID(), words('owner-only')];
    const codexHome = join(agentDir, 'codex');
    const timestamp = new Date().toISOString();
    const folder = join(codexHome, 'sessions', ...timestamp.slice(0, 10).split('-'));
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, `rollout-${timestamp.slice(0, 19).replaceAll(':', '-')}-${others}.jsonl`), [
      { timestamp, type: 'session_meta', payload: { id: others, timestamp, cwd: machine.workspaceDir } },
      { timestamp, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: theirs }] } },
    ].map(line => `${JSON.stringify(line)}\n`).join(''));
    const named = JSON.stringify(await page({ remoteSessionId: others, agentId: 'codex', machineId: machine.target.machineId,
      source: { kind: 'codexHome', home: 'user', homePath: codexHome } }));
    expect(named).toContain(second);
    expect(named).not.toContain(theirs);

    // Without access to the computer nothing more is read, and what is on the screen stays.
    // One App is connected at a time here, so the owner's own request goes straight to the Home.
    const removal = bindMachineAccessActionHttpRequestV1('machines.access.grant.remove', access);
    expect(await fetchJson(new URL(removal.path, fixture.server.baseUrl).href, { method: removal.method,
      headers: { Authorization: `Bearer ${owner.auth.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(removal.body) }))
      .toMatchObject({ status: 200 });
    const onScreen = opened.text();
    await waitFor(async () => await page({}).then(() => false, () => true), { timeoutMs: 120_000, context: 'the conversation is no longer read' });
    await readAgain(opened);
    expect(opened.text()).toBe(onScreen);
  });
}, 900_000);

it('shows a guest a slow answer on the open page, with the work and Stop before it', async () => {
  const { fixture, owner, machine } = await startSlowAnswerComputer('guest');
  const guest = await fixture.createAccount('guest', { encryptionMode: 'plain' });
  await fixture.claimHomeOwner(owner);
  const team = TeamCreationResultV1Schema.parse(await accept(owner, 'teams.create', { v: 1, name: 'Shared computer',
    initialOwnerAccountId: accountIdOf(owner), requestKey: randomUUID() }));
  await accept(owner, 'teams.members.add', { v: 1, teamId: team.id, accountId: accountIdOf(guest), role: 'member', historyAccess: 'all_existing' });
  expect(await accept(owner, 'machines.access.grant.set', { ...machine.target, principal: { kind: 'account', accountId: accountIdOf(guest) },
    level: 'view', accessClass: 'full' })).toMatchObject({ kind: 'saved' });
  await expectSlowAnswerOnOpenPage(guest, machine);
}, 900_000);
