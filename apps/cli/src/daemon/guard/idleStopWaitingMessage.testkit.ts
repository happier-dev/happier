import { randomBytes, randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tweetnacl from 'tweetnacl';
import { io } from 'socket.io-client';
import { expect, onTestFinished, vi } from 'vitest';
import { createActionExecutor, SessionSpawnNewActionResultV1Schema, SessionSpawnNewInputV2Schema,
  projectSessionSpawnNewActionInputV2, type HappierStructuredInputV1 } from '@happier-dev/protocol';
import { PROFILE_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/profiles/profileActionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { MachineGuardViewV1Schema } from '@happier-dev/protocol/machines/guard/guardRpcV1';
import { MachineResourcesPolicyGetResultV1Schema, MachineResourcesPolicyMutationResultV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildCurrentCliClientCompatibilitySocketAuth } from '@/api/clientCompatibility/cliClientCompatibility';
import { decrypt, encrypt } from '@/api/encryption';
import { recordInstalledMachineKey } from '@/api/machine/installedMachineKey';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { cmdSessionCreate } from '@/cli/commands/session/create';
import { startInstalledDaemonFixture } from '@/daemon/testkit/installedDaemon.composed.testkit';
import { createFirstConversationAgentFixture } from '@/daemon/testkit/firstConversationAgent.testkit';
import { configuration } from '@/configuration';
import { writeCredentialsLegacy, type Credentials } from '@/persistence';
import { createCliProfileActionExecuteV1 } from '@/session/actions/cliActionDeps/createCliProfileActionDeps';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { logger } from '@/ui/logger';
import { createProjectAccountSnapshotMutation } from '@/workspaces/projectAccountRows';

const nativeAgentTarget = { kind: 'agent', identity: { pluginId: 'acme.project-launch', localId: 'agent' } } as const;
const environmentName = 'A';
const presetEnvironmentName = 'HAPPIER_TEST_WAKE_PRESET';
const projectEnvironmentName = 'HAPPIER_TEST_WAKE_PROJECT';
const environmentValue = '1';

/** An encrypted Account after its recovery key was replaced: the state every current Account write uses. */
function createEncryptedAccount() {
  const seed = 41;
  const recoverySecret = new Uint8Array(32).fill(seed);
  const keys = tweetnacl.box.keyPair.fromSecretKey(resolveAccountContentSecretKey({ type: 'legacy', secret: recoverySecret }));
  let encryption: Extract<Credentials['encryption'], { type: 'legacy' }> | undefined;
  return {
    readEncryption() {
      if (!encryption) throw new Error('Encrypted Account was not prepared');
      return encryption;
    },
    accountContent: {
      e2ee: { contentPublicKey: keys.publicKey,
        encodeMachine: (key: Uint8Array, value: unknown) => encodeBase64(encrypt(key, 'dataKey', value)),
        decodeMachine: (key: Uint8Array, value: string) => decrypt(key, 'dataKey', decodeBase64(value)) },
      initialize: async (home, _installation, machineId) => {
        // Home modules resolve against the server package at run time only.
        const server = '../../../../server/sources';
        const [{ createRotatedE2eeAccount }, { readCurrentAccountResourceRecipientsInTx }, { inTx }, { db }]: [
          { createRotatedE2eeAccount(input: Readonly<{ seed: number; existingAccountId: string }>): Promise<Readonly<{
            retiredContent: Readonly<{ secretKey: Uint8Array }> }>> },
          { readCurrentAccountResourceRecipientsInTx(tx: unknown, accountIds: readonly string[]): Promise<ReadonlyMap<string, Readonly<{
            recipient: Extract<Parameters<typeof sealAccountRecipientDataKey>[0]['recipient'], { kind: 'other' }>['recipient'] }>>> },
          { inTx<T>(run: (tx: unknown) => Promise<T>): Promise<T> },
          { db: Readonly<{
            machine: Readonly<{ findUniqueOrThrow(query: unknown): Promise<Readonly<{ dataEncryptionKey: Uint8Array | null }>>;
              update(query: unknown): Promise<unknown> }>;
            account: Readonly<{ update(query: unknown): Promise<unknown> }> }> },
        ] = await Promise.all([
          import(`${server}/testkit/rotatedAccount`), import(`${server}/app/encryption/accountContentKeyAdmission`),
          import(`${server}/storage/inTx`), import(`${server}/storage/db`),
        ]);
        const row = await db.machine.findUniqueOrThrow({ where: { id: machineId } });
        const dataKey = row.dataEncryptionKey && openEncryptedDataKeyEnvelopeV1({
          envelope: new Uint8Array(row.dataEncryptionKey), recipientSecretKeyOrSeed: keys.secretKey });
        if (!dataKey) throw new Error('Machine data key is unavailable');
        const rotated = await createRotatedE2eeAccount({ seed, existingAccountId: home.accountId });
        await db.account.update({ where: { id: home.accountId }, data: { accountScopedWriteV2At: new Date() } });
        const current = await inTx(async tx => (await readCurrentAccountResourceRecipientsInTx(tx, [home.accountId])).get(home.accountId));
        if (!current) throw new Error('Rotated Account recipient is unavailable');
        const sealed = await sealAccountRecipientDataKey({ purpose: 'machine', dataKey, randomBytes,
          recipient: { kind: 'other', recipient: current.recipient } });
        await db.machine.update({ where: { id: machineId }, data: { dataEncryptionKey: Buffer.from(sealed.encryptedDataKey, 'base64') } });
        await recordInstalledMachineKey({ activeServerDir: configuration.activeServerDir, accountId: home.accountId, machineId, key: dataKey });
        if (!home.installedToken) throw new Error('Missing installed credential');
        encryption = { type: 'legacy', secret: new Uint8Array(32).fill(seed + 12),
          recoveryLocator: tweetnacl.sign.keyPair.fromSeed(recoverySecret).publicKey, legacyContentKey: rotated.retiredContent.secretKey };
        await writeCredentialsLegacy({ token: home.installedToken, ...encryption });
      },
    } satisfies NonNullable<NonNullable<Parameters<typeof startInstalledDaemonFixture>[0]>['accountContent']>,
  };
}

/**
 * One computer whose Guard stops an idle Session after a minute, with a native Agent that records what
 * it receives. Files that use it present `/proc/self/cgroup` of an ordinary computer.
 */
export async function startIdleStopComputer(options: Readonly<{
  encrypted?: true;
  beforeSavePolicy?(revision: number): Promise<void>;
  registerCleanup(cleanup: () => Promise<void>): void;
}>) {
  const captureDirectory = await mkdtemp(join(tmpdir(), 'idle-stop-waiting-'));
  let stopDaemon: (() => Promise<void>) | undefined;
  options.registerCleanup(async () => {
    try { await stopDaemon?.(); }
    finally { await rm(captureDirectory, { recursive: true, force: true }); }
  });
  const capturePath = join(captureDirectory, 'native-inputs.jsonl');
  const releasePath = join(captureDirectory, 'release');
  // External native Agent; its copy avoids the runtime names SystemTool refuses.
  const nativeAgent = join(captureDirectory, process.platform === 'win32' ? 'idle-stop-agent.exe' : 'idle-stop-agent');
  await cp(process.execPath, nativeAgent);
  const program = `const { appendFileSync, existsSync } = require('node:fs');
    appendFileSync(${JSON.stringify(capturePath)}, JSON.stringify({ open: JSON.parse(process.argv[1]),
      inputIds: JSON.parse(process.argv[2]), input: process.argv[3],
      toolIdleTimeout: process.env.AGENT_BROWSER_IDLE_TIMEOUT_MS,
      presetEnvironment: process.env[${JSON.stringify(presetEnvironmentName)}] ?? null,
      projectEnvironment: process.env[${JSON.stringify(projectEnvironmentName)}] ?? null,
      hasLaunchEnvironment: process.env[${JSON.stringify(environmentName)}] === ${JSON.stringify(environmentValue)} }) + '\\n');
    const finish = () => process.stdout.write('Native input completed.');
    if (!process.argv[3].includes('IDLE_STOP_HOLD') && !process.argv[3].includes('PERSON_STOP_ACTIVE')) finish();
    else { const held = setInterval(() => { if (existsSync(${JSON.stringify(releasePath)})) { clearInterval(held); finish(); } }, 100); }`;
  const encrypted = options.encrypted ? createEncryptedAccount() : null;
  const fixture = await startInstalledDaemonFixture({
    registerCleanup: cleanup => { stopDaemon = cleanup; },
    ...(encrypted ? { accountContent: encrypted.accountContent } : {}),
    plugins: [createFirstConversationAgentFixture('IDLE_STOP', {
      fixedDefaultPermission: true,
      requesterNativeHome: true,
      nativeSession: { providerSessionId: 'idle-stop-native' },
      nativeReply: { executableNames: [nativeAgent], args: ['-e', program, '--'], ...(encrypted ? { useAgentLaunch: true } : {}) },
    })],
  });
  const inMachine = { surface: 'ui' as const, externalActionTarget: { kind: 'machine' as const, machineId: fixture.machineId,
    project: { machineId: fixture.machineId, directory: fixture.directory } } };
  const credentials = { ...(encrypted
    ? { token: fixture.home.token, encryption: encrypted.readEncryption() }
    : fixture.ownerCredentials), credentialProvenance: 'stored_session' as const };
  const cli = createCliActionExecutorFromCredentials({ credentials,
    externalActionClient: true, serverId: 'requester-profile',
    serverIdentityId: fixture.home.homeId, serverApiUrl: fixture.home.baseUrl,
    actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
  /** The person's own command line, on this computer. */
  const person = (actionId: Parameters<typeof cli.execute>[0], input: unknown) =>
    runWithServerHttpBaseUrl(fixture.home.baseUrl, () => cli.execute(actionId, input,
      { surface: 'cli', externalActionTarget: { kind: 'machine', machineId: fixture.machineId } }));
  const app = encrypted ? { execute: (actionId: Parameters<typeof cli.execute>[0], input: unknown) =>
    runWithServerHttpBaseUrl(fixture.home.baseUrl, () => cli.execute(actionId, input, { ...inMachine, surface: 'cli' })) }
    : { execute: (actionId: string, input: unknown) => fixture.createActionExecutor().execute(actionId, input, inMachine) };

  function submitInitialInput(text: string, actor?: Readonly<{ token: string }>, structuredInput?: HappierStructuredInputV1) {
    const requester = actor ? fixture.createActionExecutor(actor) : app;
    return requester.execute('session.spawn_new', projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({
      creationKey: randomUUID(), executionTarget: { serverId: fixture.home.homeId, machineId: fixture.machineId },
      directory: { kind: 'path', path: fixture.directory }, organizationPlacement: { folderId: null, tagIds: [] },
      agentTarget: nativeAgentTarget,
      connectedServices: { v: 2, bindingsByServiceId: {} }, initialInput: { text, structuredInput },
    })));
  }

  async function saveIdlePolicy(toolIdleCloseMs: number, beforeSave?: (revision: number) => Promise<void>) {
    const read = await app.execute('machines.resources.policy.get', { machineId: fixture.machineId });
    if (!read.ok) throw new Error(JSON.stringify(read));
    const policy = MachineResourcesPolicyGetResultV1Schema.parse(read.result);
    if (policy.status !== 'ready') throw new Error(JSON.stringify(policy));
    await beforeSave?.(policy.revision);
    // Startup facts can advance the shared revision. This fixture is the only writer of the policy.
    const idleSessions = { enabled: true, afterMs: 60_000 };
    let expectedRevision = policy.revision;
    for (;;) {
      const saved = await app.execute('machines.resources.policy.set', { machineId: fixture.machineId,
        expectedRevision, patch: { guard: { idleSessions }, processes: { toolIdleCloseMs } } });
      if (!saved.ok) throw new Error(JSON.stringify(saved));
      const receipt = MachineResourcesPolicyMutationResultV1Schema.parse(saved.result);
      if (receipt.status === 'conflict') {
        expect(receipt.revision).toBeGreaterThan(expectedRevision);
        expectedRevision = receipt.revision;
        continue;
      }
      expect(receipt).toMatchObject({ status: expect.stringMatching(/^(applied|unchanged)$/),
        policy: { guard: { idleSessions }, processes: { toolIdleCloseMs } } });
      return;
    }
  }
  await saveIdlePolicy(210_000, options.beforeSavePolicy);

  const profileId = 'idle-stop-preset';
  const projectKey = 'idle-stop-project';
  const projectRef = { serverId: fixture.home.homeId, projectKey };
  const profileEditor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    profileActionExecute: createCliProfileActionExecuteV1({
      credentials, serverId: fixture.home.homeId, serverHttpBaseUrl: fixture.home.baseUrl,
      callMachineAction: async () => { throw new Error('Editing a Home Preset must stay at Home'); },
    }),
  });
  const editProfile = (actionId: 'launch_profiles.create' | 'launch_profiles.read' | 'launch_profiles.save', input: unknown) =>
    runWithServerHttpBaseUrl(fixture.home.baseUrl, async () => {
      const result = await profileEditor.execute(actionId, input,
        { surface: 'ui', authority: 'present_user', serverId: fixture.home.homeId });
      if (!result.ok) throw new Error(`${actionId}: ${result.errorCode}`);
      return result.result;
    });
  const profile = (value: string | null) => LaunchProfileV2Schema.parse({
    v: SESSION_PRESET_BODY_VERSION, id: profileId, name: 'Idle stop environment', createdAt: 1, updatedAt: Date.now(),
    extraEnvironmentVariables: value === null ? [] : [{ name: presetEnvironmentName, value }],
  });
  const writeProjectEnvironment = (value: string) =>
    writeFile(join(fixture.directory, '.env.local'), `${projectEnvironmentName}=${value}\n`);
  async function prepareLaunchInputs() {
    const created = await editProfile('launch_profiles.create', { expectedRevision: 'absent', profile: profile('old-preset') });
    expect(created).toMatchObject({ status: 'updated' });
    const associated = await runWithServerHttpBaseUrl(fixture.home.baseUrl, () =>
      createProjectAccountSnapshotMutation({ credentials, serverId: projectRef.serverId, publication: 'installed' })(snapshot => ({ ...snapshot,
        workspaceRefs: [...snapshot.workspaceRefs, { id: 'idle-stop-workspace', ...projectRef, machineId: fixture.machineId,
          rootPath: fixture.directory, createdAtMs: 1 }],
      })));
    expect(associated).toMatchObject({ status: 'applied' });
    await mkdir(join(fixture.directory, '.happier'), { recursive: true });
    await writeFile(join(fixture.directory, '.happier/project.json'), JSON.stringify({ version: 1, toolchain: { kind: 'host' },
      environmentVariables: [{ name: projectEnvironmentName, kind: 'config', required: true }],
    }));
    await writeProjectEnvironment('old-project');
  }
  async function updateLaunchInputs(preset: string | null, project: string) {
    const current = await editProfile('launch_profiles.read', { id: profileId });
    const opened = PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.read'].parse(current);
    if (opened.status !== 'present' || !('revision' in opened)) throw new Error('Expected the stored CLI launch Preset');
    const saved = await editProfile('launch_profiles.save', { id: profileId, expectedRevision: opened.revision, profile: profile(preset) });
    expect(saved).toMatchObject({ status: 'updated' });
    await writeProjectEnvironment(project);
  }

  return {
    fixture, person, saveIdlePolicy, updateLaunchInputs,
    releaseHeldAgent: () => writeFile(releasePath, ''),
    submitInitialInput,
    async startSession(text: string, withEnvironment?: true, actor?: Readonly<{ token: string }>,
      structuredInput?: HappierStructuredInputV1): Promise<string> {
      if (withEnvironment) {
        await prepareLaunchInputs();
        const stdout = vi.spyOn(process.stdout, 'write');
        const exitCode = process.exitCode;
        try {
          await runWithServerHttpBaseUrl(fixture.home.baseUrl, () => cmdSessionCreate([
            '--json', '--machine-id', fixture.machineId, '--path', fixture.directory,
            '--agent', buildBackendTargetKeyV2(nativeAgentTarget), '--message', text,
            '--env', `${environmentName}=${environmentValue}`, '--launch-profile', profileId,
            '--project-context-json', JSON.stringify({ projectRef }),
          ], { readCredentialsFn: async () => credentials }));
          const output = stdout.mock.calls.map(([chunk]) => String(chunk)).find(line => line.includes('"kind":"session_create"'));
          if (!output) throw new Error('Session create did not write its JSON result');
          const result = JSON.parse(output);
          expect(result).toMatchObject({ ok: true, data: { session: { id: expect.any(String) } } });
          return result.data.session.id;
        } finally {
          process.exitCode = exitCode;
          stdout.mockRestore();
        }
      }
      const birth = await submitInitialInput(text, actor, structuredInput);
      if (!birth.ok) throw new Error(JSON.stringify(birth));
      const created = SessionSpawnNewActionResultV1Schema.parse(birth.result);
      if (created.type !== 'success') throw new Error('Session did not start');
      return created.sessionId;
    },
    /** Observe the daemon's own log to act in the window between Stop and proven exit. */
    observeStops(act: (sessionId: string, moment: 'signal' | 'person_stop' | 'exit') => void) {
      const infoFile = logger.infoFile.bind(logger);
      return vi.spyOn(logger, 'infoFile').mockImplementation((message, ...args) => {
        infoFile(message, ...args);
        const detail = args[0] as { sessionId?: string; phase?: string; requestTransport?: string } | undefined;
        if (!detail?.sessionId) return;
        if (message === '[DAEMON STOP] Physical Stop phase started' && detail.phase === 'signal_request') act(detail.sessionId, 'signal');
        if (message === '[DAEMON STOP] Received Stop' && detail.requestTransport === 'machine_rpc') act(detail.sessionId, 'person_stop');
        if (message === '[DAEMON STOP] Runner exit proven') act(detail.sessionId, 'exit');
      });
    },
    async waitForIdleStop(sessionId: string, observedStop: () => boolean) {
      try {
        await vi.waitFor(() => expect(observedStop(), 'idle stop signal').toBe(true), { timeout: 150_000, interval: 250 });
      } catch (error) {
        try {
          const result = await app.execute('machines.guard.get', { machineId: fixture.machineId });
          if (result.ok) {
            const guard = MachineGuardViewV1Schema.parse(result.result);
            const idle = guard.idle.find(item => item.sessionRef === sessionId);
            const activity = guard.recentActivity.filter(item =>
              item.rule === 'idle_sessions' && item.subject?.kind === 'session' && item.subject.sessionId === sessionId)
              .map(({ kind, outcome, note }) => ({ kind, outcome, note }));
            console.error('Guard after missing idle stop signal', {
              policy: guard.policy.idleSessions,
              session: idle ? { status: idle.status, reason: idle.reason, idleMs: idle.idleMs } : null,
              activity,
            });
          } else {
            console.error('Guard view refused after missing idle stop signal', result.errorCode);
          }
        } catch {
          console.error('Guard view unavailable after missing idle stop signal');
        }
        throw error;
      }
    },
    async readNative() {
      return (await readFile(capturePath, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as {
        open: { kind: string }; inputIds: string[]; input: string; hasLaunchEnvironment: boolean; toolIdleTimeout?: string;
        presetEnvironment: string | null; projectEnvironment: string | null;
      }).map(row => ({ ...row, text: row.input, input: row.input.split('\n').at(-1) }));
    },
    async readSession(sessionId: string, accountId?: string) {
      const effects = await fixture.home.readWorkflowSessionEffects(accountId);
      return { turns: effects.turns.filter(turn => turn.sessionId === sessionId), pending: effects.pending.filter(row => row.sessionId === sessionId),
        messages: effects.messages.filter(message => message.sessionId === sessionId),
        session: effects.sessions.find(session => session.id === sessionId) };
    },
  };
}

/** The person writes while Guard is ending the idle runner; the message is answered once, without another action. */
export async function answersMessageSentDuringIdleStop(
  computer: Awaited<ReturnType<typeof startIdleStopComputer>>,
  withEnvironment?: true,
): Promise<string> {
  const secondLocalId = randomUUID();
  let localId = secondLocalId;
  let input = 'IDLE_STOP_SECOND';
  let sessionId = '';
  let sent: Promise<unknown> | undefined;
  let completed = Promise.withResolvers<void>();
  let expectedTurns = 2;
  const completedTurns = new Map<string, Set<string>>();
  const { baseUrl, token } = computer.fixture.home;
  const updates = io(baseUrl, { path: '/v1/updates', transports: ['websocket'], autoConnect: false, reconnection: false,
    auth: { ...buildCurrentCliClientCompatibilitySocketAuth('session-runner'), token, clientType: 'user-scoped' } });
  onTestFinished(() => { updates.disconnect(); });
  updates.on('update', (payload: unknown) => {
    const body = UpdateContainerSchema.safeParse(payload).data?.body;
    if (body?.t !== 'update-session' || body.latestTurnStatus !== 'completed' || !body.latestTurnId) return;
    const turns = completedTurns.get(body.id) ?? new Set<string>();
    turns.add(body.latestTurnId);
    completedTurns.set(body.id, turns);
    if (body.id === sessionId && turns.size === expectedTurns) completed.resolve();
  });
  const send = () => computer.person('session.message.send', { sessionId, localId, message: input,
      requestedAction: { v: 1, kind: 'enqueue' }, reply: 'none' });
  let exited = false;
  const observed = computer.observeStops((stopping, moment) => {
    if (stopping !== sessionId) return;
    if (moment === 'exit') exited = true;
    if (!withEnvironment && !sent && moment === 'signal') sent = send();
  });
  try {
    await new Promise<void>((resolve, reject) => {
      updates.once('connect', resolve);
      updates.once('connect_error', reject);
      updates.connect();
    });
    sessionId = await computer.startSession('IDLE_STOP_FIRST', withEnvironment);
    await computer.waitForIdleStop(sessionId, () => withEnvironment ? exited : sent !== undefined);
    if (withEnvironment) {
      await computer.updateLaunchInputs('new-preset', 'new-project');
      await computer.saveIdlePolicy(220_000);
      sent = send();
    }
    const accepted = await sent;
    expect(accepted, JSON.stringify(accepted)).toMatchObject({ ok: true, result: { status: 'accepted', localId } });
    // Home publishes the committed turn. The test deadline also covers the source runner's bootstrap.
    await completed.promise;
    if (withEnvironment) {
      localId = randomUUID();
      input = 'IDLE_STOP_THIRD';
      exited = false;
      expectedTurns = 3;
      completed = Promise.withResolvers<void>();
      await computer.waitForIdleStop(sessionId, () => exited);
      await computer.updateLaunchInputs(null, 'next-project');
      await computer.saveIdlePolicy(230_000);
      expect(await send()).toMatchObject({ ok: true, result: { status: 'accepted', localId } });
      await completed.promise;
    }
  } finally {
    updates.disconnect();
    observed.mockRestore();
  }
  expect((await computer.readNative()).filter(row => row.input?.startsWith('IDLE_STOP_'))).toMatchObject([
    { open: { kind: 'create' }, input: 'IDLE_STOP_FIRST', ...(withEnvironment ? { hasLaunchEnvironment: true, toolIdleTimeout: '210000',
      presetEnvironment: 'old-preset', projectEnvironment: 'old-project' } : {}) },
    { open: { kind: 'resume' }, input: 'IDLE_STOP_SECOND', inputIds: [secondLocalId],
      ...(withEnvironment ? { hasLaunchEnvironment: true, toolIdleTimeout: '220000',
        presetEnvironment: 'new-preset', projectEnvironment: 'new-project' } : {}) },
    ...(withEnvironment ? [{ open: { kind: 'resume' }, input: 'IDLE_STOP_THIRD', inputIds: [localId],
      hasLaunchEnvironment: true, toolIdleTimeout: '230000', presetEnvironment: null, projectEnvironment: 'next-project' }] : []),
  ]);
  expect(await computer.readSession(sessionId)).toMatchObject({
    turns: Array.from({ length: expectedTurns }, () => ({ status: 'completed' })),
    pending: [], session: { pendingCount: 0, pendingBlockedCount: 0 },
  });
  return sessionId;
}
