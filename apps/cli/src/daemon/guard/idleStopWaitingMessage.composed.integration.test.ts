import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { SessionSpawnNewActionResultV1Schema, SessionSpawnNewInputV2Schema,
  projectSessionSpawnNewActionInputV2 } from '@happier-dev/protocol';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { MachineResourcesPolicyGetResultV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { startInstalledDaemonFixture } from '@/daemon/testkit/installedDaemon.composed.testkit';
import { createFirstConversationAgentFixture } from '@/daemon/testkit/firstConversationAgent.testkit';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { logger } from '@/ui/logger';

vi.mock('node:fs/promises', async importOriginal => {
  const filesystem = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...filesystem,
    // An ordinary computer's daemon runs outside the test host's jobs slice.
    readFile: (...args: Parameters<typeof filesystem.readFile>) => args[0] === '/proc/self/cgroup'
      ? Promise.resolve('0::/\n') : filesystem.readFile(...args),
  };
});

let captureDirectory: string;
let capturePath: string;
let fixture: Awaited<ReturnType<typeof startInstalledDaemonFixture>>;
let stopDaemon: (() => Promise<void>) | undefined;

beforeAll(async () => {
  captureDirectory = await mkdtemp(join(tmpdir(), 'idle-stop-waiting-'));
  capturePath = join(captureDirectory, 'native-inputs.jsonl');
  // External native Agent; its copy avoids the runtime names SystemTool refuses.
  const nativeAgent = join(captureDirectory, process.platform === 'win32' ? 'idle-stop-agent.exe' : 'idle-stop-agent');
  await cp(process.execPath, nativeAgent);
  const program = `const { appendFileSync } = require('node:fs');
    appendFileSync(${JSON.stringify(capturePath)}, JSON.stringify({ open: JSON.parse(process.argv[1]),
      inputIds: JSON.parse(process.argv[2]), input: process.argv[3] }) + '\\n');
    process.stdout.write('Native input completed.');`;
  fixture = await startInstalledDaemonFixture({
    registerCleanup: cleanup => { stopDaemon = cleanup; },
    plugins: [createFirstConversationAgentFixture('IDLE_STOP', {
      fixedDefaultPermission: true,
      nativeSession: { providerSessionId: 'idle-stop-native' },
      nativeReply: { executableNames: [nativeAgent], args: ['-e', program, '--'] },
    })],
  });
}, 120_000);

afterAll(async () => {
  try { await stopDaemon?.(); }
  finally { if (captureDirectory) await rm(captureDirectory, { recursive: true, force: true }); }
}, 120_000);

it('answers a message once when it arrives while the idle stop is ending the runner', async () => {
  const machine = { surface: 'ui' as const, externalActionTarget: { kind: 'machine' as const, machineId: fixture.machineId,
    project: { machineId: fixture.machineId, directory: fixture.directory } } };
  const owner = fixture.createActionExecutor();
  const read = await owner.execute('machines.resources.policy.get', { machineId: fixture.machineId }, machine);
  if (!read.ok) throw new Error(JSON.stringify(read));
  const policy = MachineResourcesPolicyGetResultV1Schema.parse(read.result);
  if (policy.status !== 'ready') throw new Error(JSON.stringify(policy));
  // One minute is the shortest idle time a person can choose.
  const saved = await owner.execute('machines.resources.policy.set', { machineId: fixture.machineId,
    expectedRevision: policy.revision, patch: { guard: { idleSessions: { enabled: true, afterMs: 60_000 } } } }, machine);
  expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });

  const cli = createCliActionExecutorFromCredentials({ credentials: {
    ...fixture.ownerCredentials, credentialProvenance: 'stored_session',
  }, externalActionClient: true, serverId: 'requester-profile',
    serverIdentityId: fixture.home.homeId, serverApiUrl: fixture.home.baseUrl,
    actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
  const localId = randomUUID();
  let sessionId = '';
  let sent: Promise<unknown> | undefined;
  const infoFile = logger.infoFile.bind(logger);
  // Observe the daemon's own log to send in the window between Stop and proven exit.
  const observed = vi.spyOn(logger, 'infoFile').mockImplementation((message, ...args) => {
    infoFile(message, ...args);
    const detail = args[0] as { sessionId?: string; phase?: string } | undefined;
    if (sent || !sessionId || message !== '[DAEMON STOP] Physical Stop phase started'
      || detail?.sessionId !== sessionId || detail.phase !== 'signal_request') return;
    sent = runWithServerHttpBaseUrl(fixture.home.baseUrl, () => cli.execute('session.message.send', {
      sessionId, localId, message: 'IDLE_STOP_SECOND', requestedAction: { v: 1, kind: 'enqueue' }, reply: 'none',
    }, { surface: 'cli', externalActionTarget: { kind: 'machine', machineId: fixture.machineId } }));
  });
  try {
    const birth = await owner.execute('session.spawn_new', projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({
      creationKey: randomUUID(), executionTarget: { serverId: fixture.serverId, machineId: fixture.machineId },
      directory: { kind: 'path', path: fixture.directory }, organizationPlacement: { folderId: null, tagIds: [] },
      agentTarget: { kind: 'agent', identity: { pluginId: 'acme.project-launch', localId: 'agent' } },
      connectedServices: { v: 2, bindingsByServiceId: {} }, initialInput: { text: 'IDLE_STOP_FIRST' },
    })), machine);
    if (!birth.ok) throw new Error(JSON.stringify(birth));
    const created = SessionSpawnNewActionResultV1Schema.parse(birth.result);
    if (created.type !== 'success') throw new Error('Session did not start');
    sessionId = created.sessionId;

    await vi.waitFor(() => expect(sent, 'idle stop').toBeDefined(), { timeout: 150_000, interval: 250 });
    const accepted = await sent;
    expect(accepted, JSON.stringify(accepted)).toMatchObject({ ok: true, result: { status: 'accepted', localId } });
    await vi.waitFor(async () => expect((await fixture.home.readWorkflowSessionEffects()).turns
      .filter(turn => turn.sessionId === sessionId)).toMatchObject([{ status: 'completed' }, { status: 'completed' }]),
    { timeout: 45_000, interval: 250 });
  } finally { observed.mockRestore(); }

  const native = (await readFile(capturePath, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as {
    open: { kind: string }; inputIds: string[]; input: string;
  }).map(row => ({ ...row, input: row.input.split('\n').at(-1) }));
  expect(native).toMatchObject([
    { open: { kind: 'create' }, input: 'IDLE_STOP_FIRST' },
    { open: { kind: 'resume' }, input: 'IDLE_STOP_SECOND', inputIds: [localId] },
  ]);
  const effects = await fixture.home.readWorkflowSessionEffects();
  expect(effects.pending).toEqual([]);
  expect(effects.sessions).toMatchObject([{ id: sessionId, pendingCount: 0, pendingBlockedCount: 0 }]);
}, 300_000);
