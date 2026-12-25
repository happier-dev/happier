// @happier-test-preparation host-native

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { connectUiActionClient, installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';
import { ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1, ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1, AccountSignInsListOutputSchema, OTHER_COMPUTER_SIGN_IN_METHOD_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { HomeGovernancePolicyProjectionV1Schema, HomeGovernanceProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { MachineAccessMutationResultV1Schema, type MachineAccessClassV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { TokenStorage } from '../../../../apps/ui/sources/auth/storage/tokenStorage';
import { createTestAccountRecoveryAuth } from '../../src/testkit/auth';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, fakeClaudeEchoResponseText, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { selectOwnAgentKey, SYNTHETIC_CREDENTIAL_MARKER } from '../../src/testkit/ownAgentKey';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

const modes = ['plain', 'encrypted'] as const;
type Mode = typeof modes[number];
type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;
type Computer = Awaited<ReturnType<typeof enrollComputer>>;
type Work = Readonly<{ computer: Computer; sessionId: string }>;

let fixture: ProjectDaemonFixture;
let testDir: string;
let people: Record<Mode, Readonly<{ owner: Person; computers: readonly [Computer, Computer] }>>;
const guests = new Map<string, Person>();
const restore: (() => void)[] = [];

function accountIdOf(person: Person) {
  const accountId = readAccountIdFromToken(person.credentials.token);
  if (!accountId) throw new Error('Fixture credential omitted its Account');
  return accountId;
}

async function accept(person: Person, actionId: ActionId, input: unknown) {
  const settled = await person.executeAsPerson(actionId, input);
  if (!settled.ok) throw new Error(`${actionId} refused: ${JSON.stringify(settled)}`);
  return settled.result;
}

/** One of the owner's computers, with a fake Agent of its own. */
async function enrollComputer(owner: Person, name: string) {
  const agent = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, `agent-${name}`),
    captureEnvironmentKeys: [], logFullStdin: true, scenario: 'echo-user-text' });
  // The sign-ins of whoever runs this test must not reach the fake Agent.
  const runnerSignIns = Object.fromEntries(Object.keys(process.env).filter(key => /^(?:ANTHROPIC|CLAUDE)/u.test(key)).map(key => [key, undefined]));
  const machine = await fixture.enrollDaemon(owner, { env: { ...runnerSignIns, HAPPIER_CLAUDE_PATH: agent.executablePath } });
  return { agent, machine };
}

/** A device of this person with a sign-in of its own. One App runs at a time, so close it before the next one opens. */
async function signInDevice(person: Person) {
  const { token } = await createTestAccountRecoveryAuth(fixture.server.baseUrl, person.auth, person.terminalProofSuite);
  const app = await connectUiActionClient({ serverUrl: fixture.actionServerApiUrl, addressAnchorUrl: fixture.server.baseUrl, withAccountLifecycle: false,
    credentials: person.cliAuthMode === 'tokenOnly' ? { token } : { token, secret: Buffer.from(person.auth.accountSigningSeed).toString('base64url') } });
  const executeAsPerson: Person['executeAsPerson'] = (actionId, input, context = {}) => app.executeConfirmed(actionId, input, { ...context,
    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: app.serverId, serverIdentityId: fixture.serverId, actionRequestId: randomUUID() });
  const act = async (actionId: ActionId, input: unknown) => {
    const settled = await executeAsPerson(actionId, input);
    if (!settled.ok) throw new Error(`${actionId} refused: ${JSON.stringify(settled)}`);
    return settled.result;
  };
  const request = (path: string, init: RequestInit = {}) => fetch(new URL(path, fixture.server.baseUrl),
    { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } });
  return { act, executeAsPerson, request, close: app.close, serverId: app.serverId,
    signIns: async () => AccountSignInsListOutputSchema.parse(await act(ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1, {})).signIns,
    /** The person sends a message and reads the Agent's answer in the same Session. */
    async talk({ computer, sessionId }: Work, words: string) {
      const message = `${words}-${randomUUID()}`;
      await act('session.message.send', { sessionId, message, reply: 'none' });
      const received = await waitForFakeClaudeUserText(computer.agent.logPath, text => text.includes(message));
      let seen: unknown;
      await waitFor(async () => {
        seen = await executeAsPerson('session.transcript.get', { sessionId, roles: ['assistant'] });
        return JSON.stringify(seen).includes(fakeClaudeEchoResponseText(received));
      }, { timeoutMs: 60_000, context: `the answer to ${words}` }).catch(cause => {
        throw new Error(`No answer to ${words}: ${JSON.stringify(seen)}`, { cause });
      });
    } };
}

beforeAll(async () => {
  restore.push(installPersonFirstUseAnswerBoundary(), installPersonTransientConfirmationBoundary());
  testDir = createRunDirs({ runLabel: 'core' }).testDir(`shared-work-sign-out-${randomUUID()}`);
  fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    serverEnv: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
  const encryptedOwner = await fixture.createAccount('encrypted-owner');
  guests.set('encrypted full', await fixture.createAccount('encrypted-guest'));
  await fixture.claimHomeOwner(encryptedOwner);
  // The Home owner's recommendation decides whether the next new Accounts are encrypted.
  const home = HomeGovernanceProjectionV1Schema.parse(await accept(encryptedOwner, 'home.governance.get', {}));
  HomeGovernancePolicyProjectionV1Schema.parse(await accept(encryptedOwner, 'home.policy.set', {
    expectedRevision: home.policy.revision, confirmWidening: true,
    authenticationPolicy: { v: 1, permittedAccountModes: ['e2ee', 'plain'], recommendedProvisioningMode: 'plain' } }));
  const plainOwner = await fixture.createAccount('plain-owner', { encryptionMode: 'plain' });
  for (const access of ['full', 'restricted']) guests.set(`plain ${access}`, await fixture.createAccount(`plain-${access}-guest`, { encryptionMode: 'plain' }));
  const team = TeamSummaryV1Schema.parse(await accept(encryptedOwner, 'teams.create', { v: 1, name: 'Shared work',
    initialOwnerAccountId: accountIdOf(encryptedOwner), requestKey: randomUUID() }));
  for (const person of [plainOwner, ...guests.values()]) {
    await accept(encryptedOwner, 'teams.members.add', { v: 1, teamId: team.id, accountId: accountIdOf(person), role: 'member', historyAccess: 'all_existing' });
  }
  people = {
    plain: { owner: plainOwner, computers: [await enrollComputer(plainOwner, 'plain-1'), await enrollComputer(plainOwner, 'plain-2')] },
    encrypted: { owner: encryptedOwner, computers: [await enrollComputer(encryptedOwner, 'encrypted-1'), await enrollComputer(encryptedOwner, 'encrypted-2')] },
  };
}, 900_000);
afterAll(async () => { for (const undo of restore) undo(); await fixture?.stop(); }, 180_000);

it.each([['plain', 'full'], ['encrypted', 'full'], ['plain', 'restricted']] as const satisfies readonly (readonly [Mode, MachineAccessClassV1])[])(
  "keeps a guest's work going after the device that started it signs out, until its own entry is signed out (%s Account, %s access)", async (mode, accessClass) => {
    const { owner, computers } = people[mode];
    const guest = guests.get(`${mode} ${accessClass}`)!;
    for (const { machine } of computers) {
      expect(MachineAccessMutationResultV1Schema.parse(await accept(owner, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass,
        principal: { kind: 'account', accountId: accountIdOf(guest) } }))).toMatchObject({ kind: 'saved' });
      if (mode === 'encrypted') await accept(owner, 'machines.access.prepareKeys', machine.target);
    }
    // Only a plain Account with Full access may start there without naming an account for the Agent.
    const ownKey = mode === 'plain' && accessClass === 'full' ? {} : await selectOwnAgentKey(guest, `${SYNTHETIC_CREDENTIAL_MARKER}${randomUUID()}`);

    const first = await signInDevice(guest);
    const work: Work[] = [];
    for (const computer of computers) {
      const { target, workspaceDir } = computer.machine;
      const settled = await joinSessionStart(first, target.serverId, await first.executeAsPerson('session.spawn_new', { ...ownKey, executionTarget: target,
        directory: { kind: 'path', path: workspaceDir }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        permissionMode: 'read-only', approvalProfileId: null, connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' } }));
      if (!settled.ok) throw new Error(`Session start refused: ${JSON.stringify(settled)}`);
      const started = SessionSpawnNewActionResultV1Schema.parse(settled.result);
      if (started.type !== 'success') throw new Error(`Session start: ${JSON.stringify(started)}`);
      work.push({ computer, sessionId: started.sessionId });
      await first.talk(work.at(-1)!, 'first');
    }
    const [here, elsewhere] = work as [Work, Work];

    // The work on each computer has an entry of its own, apart from the device that started it.
    const signIns = await first.signIns();
    const entries = signIns.filter(row => row.method === OTHER_COMPUTER_SIGN_IN_METHOD_V1);
    expect.soft(entries.map(row => row.machineId).sort(), 'one entry for each computer')
      .toEqual(work.map(({ computer }) => computer.machine.target.machineId).sort());
    expect.soft(entries.some(row => row.current)).toBe(false);
    expect(signIns.filter(row => row.current)).toHaveLength(1);

    try {
      expect((await first.request('/v1/account/profile')).status).toBe(200);
      expect((await first.request(ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1, { method: 'POST', body: '{}' })).status).toBe(200);
      expect((await first.request('/v1/account/profile')).status).toBe(401);
      // The test hosts both devices in one process. Device two starts without device one's saved credential.
      expect(await TokenStorage.removeCredentialsForServerUrl(fixture.server.baseUrl, { serverId: first.serverId })).toBe(true);
    } finally { await first.close(); }

    const second = await signInDevice(guest);
    try {
      await second.talk(here, 'after the sign-out');
      const active = async () => (await fetchSessionV2(fixture.server.baseUrl, guest.auth.token, here.sessionId)).active;
      await second.act('session.stop', { sessionId: here.sessionId });
      await waitFor(async () => !await active(), { timeoutMs: 60_000, intervalMs: 2_000, context: 'the Session stops' });
      await second.act('session.open', { sessionId: here.sessionId, intent: 'resume' });
      await second.talk(here, 'after reopening');

      const own = (await second.signIns()).filter(row => row.method === OTHER_COMPUTER_SIGN_IN_METHOD_V1);
      expect(own.map(row => row.id).sort(), 'the same entries as before').toEqual(entries.map(row => row.id).sort());
      const entry = own.find(row => row.machineId === here.computer.machine.target.machineId);
      if (!entry) throw new Error('The work has no entry to sign out');
      expect(await active()).toBe(true);
      await second.act(ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1, { signInId: entry.id });
      // Nobody sends it anything: the work itself is refused at its next contact, and the Home sees it end.
      await waitFor(async () => !await active(), { timeoutMs: SERVER_CONFIG.HAPPIER_PRESENCE_SESSION_TIMEOUT_MS.default + 60_000,
        intervalMs: 2_000, context: 'the signed-out work ends' });

      await second.talk(elsewhere, 'on the other computer');
      expect((await second.signIns()).filter(row => row.method === OTHER_COMPUTER_SIGN_IN_METHOD_V1).map(row => row.machineId))
        .toEqual([elsewhere.computer.machine.target.machineId]);
    } finally { await second.close(); }
  });
