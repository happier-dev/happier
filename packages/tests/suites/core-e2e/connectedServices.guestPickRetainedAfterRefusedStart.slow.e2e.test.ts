import { INPUT_STOPPED_BEFORE_READ } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { randomUUID } from 'node:crypto';
import { access, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import {
  installBundledPluginUiDeclarationsForTests,
  installPersonFirstUseAnswerBoundary,
  installPersonTransientConfirmationBoundary,
  pickUiGuestSessionConnectedAccount,
  saveUiConnectedAccountCredential,
  submitUiSessionSpawnNew,
} from '@happier-tests/ui-action-client';
import {
  SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1,
  SESSION_PENDING_SEND_NOW_ACTION_ID_V1,
  SESSION_PENDING_WITHDRAW_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import {
  MachineResourcesPolicyGetResultV1Schema,
  MachineResourcesPolicyMutationResultV1Schema,
} from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { SessionGuardStateV1Schema } from '@happier-dev/protocol/machines/guard/sessionGuardStateV1';
import { ANTHROPIC_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { SessionLentAccountsResponseV1Schema } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { PluginManifestV2LoadSchema } from '@happier-dev/protocol/plugins/manifest';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { CREW_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/sessions/crews/crewActionIdsV1';
import { CrewActionOutputSchemasV1 } from '@happier-dev/protocol/sessions/crews/crewActionsV1';
import { buildSessionMessagesPath, SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';

import { projectBundledPluginUiDeclaration } from '../../../../apps/cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { requesterSessionCredentialPath } from '../../../../apps/cli/src/daemon/sessionEncryption/requesterSessionCustody';
import { readIndexedBundledDeclarationManifest } from '../../../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { startFakeTokenServer } from '../../src/testkit/connectedServicesCodexDaemon';
import { enrollProjectDaemonHome, startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, fakeClaudeEchoResponseText } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { repoRootDir } from '../../src/testkit/paths';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2, fetchSessionsV2 } from '../../src/testkit/sessions';
import { addFriend, setUsername } from '../../src/testkit/socialFriends';
import { waitForApi } from '../../src/testkit/timing';

type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;

async function accept(person: Person, action: Parameters<Person['executeAsPerson']>[0], input: unknown) {
  const answer = await person.executeAsPerson(action, input);
  if (!answer.ok) throw new Error(`${action} refused: ${answer.errorCode}`);
  return answer.result;
}

// App, Home and daemon use the ordinary Full guest admission. Only Claude and its vendor endpoint are substituted.
const guestPickCases = [
  { name: 'lends a plain guest’s account after Start itself is refused, then answers the next message', variant: 'next' },
  { name: 'answers the plain guest’s held message once before answering the next message after an account choice', variant: 'held' },
  { name: 'answers the plain guest’s held message after reopening an ordinary refused start and choosing an account', variant: 'ordinary' },
  { name: 'reopens an archived refused Start on a plain Full guest’s first account choice', variant: 'first-choice' },
  { name: 'reopens an archived Session and answers the plain Full guest’s held message once even after Send again', variant: 'archived-held' },
  { name: 'keeps a stopped Full guest input waiting through two account choices', variant: 'stopped-guest' },
  { name: 'answers the owner’s held message after choosing an account on their own computer', variant: 'own' },
  { name: 'removes retained requester custody when a refused Crew Session is deleted before another start', variant: 'delete' },
  { name: 'removes the requester sign-in when Machine access is withdrawn after an ordinary refused Start', variant: 'withdraw' },
  { name: 'lets a later Send through after native sign-in and keeps the original available', variant: 'native' },
  { name: 'lets the owner Send past an input held for the sharing guest', variant: 'guest-held' },
  { name: 'lets the sharing guest Send past an input held for the owner', variant: 'owner-held' },
  { name: 'answers a later Send after the older signed-out message is withdrawn', variant: 'discard' },
] as const;

it.each(guestPickCases)('$name', ({ variant }) => runGuestPick(variant));

it('answers after a CLI start on a Full friend’s computer with an account key saved by reference', () =>
  runGuestPick('friend-cli'));

async function runGuestPick(variant: typeof guestPickCases[number]['variant'] | 'friend-cli') {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const manifest = PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(
    join(repoRootDir(), 'apps/cli/assets/bundled-plugin-manifests/claude.json')));
  onTestFinished(installBundledPluginUiDeclarationsForTests([await projectBundledPluginUiDeclaration({
    packageName: '@happier-dev/plugins-claude', packageVersion: manifest.version, manifest, artifactGraphs: [],
  })]));

  const testDir = createRunDirs({ runLabel: 'guest-pick-after-refused-start' }).testDir('claude-plain');
  const friendCli = variant === 'friend-cli';
  const stoppedGuest = variant === 'stopped-guest';
  const archivedHeld = variant === 'archived-held' || friendCli;
  const choiceReopens = variant === 'first-choice' || archivedHeld || stoppedGuest;
  const ordinary = variant === 'ordinary' || variant === 'withdraw' || choiceReopens;
  const shared = variant === 'owner-held' || variant === 'guest-held';
  const nativeRecovery = shared || variant === 'native' || variant === 'discard';
  const ownComputer = variant === 'own' || nativeRecovery;
  let nativeSignedIn = shared;
  const apiKey = 'sk-ant-synthetic-guest-322b';
  const replacementKey = 'sk-ant-synthetic-renewed-322b';
  const next = `Answer after choosing the guest account ${randomUUID()}`;
  const warmup = 'Make the shared Session idle after a turn ' + randomUUID();
  const first = `Answer held before choosing an account ${randomUUID()}`;
  const secondHeld = `Answer interrupted by a vendor sign-in refusal ${randomUUID()}`;
  const afterStop = `Answer after Stop and reopening ${randomUUID()}`;
  const usedAccounts: Array<{ prompt: string; account: 'first' | 'replacement' | 'native' }> = [];
  let refuseFirstAccount = false;
  const answers = new Map<string, string>();
  const vendor = await startFakeTokenServer({ respond: ({ body }) => {
    const input = JSON.parse(body) as { apiKey?: string; userText?: string };
    const account = input.apiKey === replacementKey ? 'replacement'
      : input.apiKey === apiKey && !refuseFirstAccount ? 'first'
        : nativeSignedIn && input.apiKey === '' ? 'native' : null;
    const prompt = [warmup, first, next, secondHeld, afterStop].find(text => input.userText?.includes(text));
    if (account && prompt && input.userText) {
      usedAccounts.push({ prompt, account });
      answers.set(prompt, fakeClaudeEchoResponseText(input.userText));
    }
    return { status: account ? 200 : 401, body: {} };
  } });
  onTestFinished(() => vendor.stop());
  const claude = await createIsolatedFakeClaudeControlShim({
    testDir, inferenceUrl: vendor.tokenUrl, captureEnvironmentKeys: [], logFullStdin: false,
    scenario: 'auth-refused-while-stale-key', keepLaunchConfigDir: true,
  });
  // Model the vendor's sign-in change on disk. Its probe receives an allowlisted environment.
  const cliSource = await readFile(claude.executablePath, 'utf8');
  const writeNativeSignIn = async (signedIn: boolean) => {
    const signOut = signedIn ? '0' : '1';
    await writeFile(claude.executablePath,
      "process.env.HAPPIER_E2E_FAKE_CLAUDE_NATIVE_SIGNED_OUT = '" + signOut + "';\n" + cliSource);
    nativeSignedIn = signedIn;
  };
  await writeNativeSignIn(shared);

  const fixture = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction', observeActionRequests: true,
    requestObservation: { captureRequestBody: request => request.method === 'POST'
      && request.path.endsWith('/machine-secret-grants') },
    serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      ...(friendCli ? { HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1', HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1' } : {}),
    },
  });
  onTestFinished(() => fixture.stop());
  const owner = await fixture.createAccount('owner', { encryptionMode: 'plain' });
  const guest = shared || !ownComputer ? await fixture.createAccount('guest', { encryptionMode: 'plain' }) : owner;
  const person = ownComputer ? owner : guest;
  await fixture.claimHomeOwner(owner);
  const ownerId = readAccountIdFromToken(owner.auth.token);
  if (!ownerId) throw new Error('The owner token names no Account');
  // Plain enrollment resolves Home features through the signed-in App's Home profile.
  const machine = await owner.withPersonActionClient(() => fixture.enrollDaemon(owner, { env: {
    HAPPIER_CLAUDE_PATH: claude.executablePath,
  } }));
  if (guest !== owner) {
    const guestId = readAccountIdFromToken(guest.auth.token);
    if (friendCli) {
      if (!guestId) throw new Error('The guest token names no Account');
      await setUsername(fixture.server.baseUrl, owner.auth.token, 'heldchoice_owner');
      await setUsername(fixture.server.baseUrl, guest.auth.token, 'heldchoice_guest');
      await addFriend(fixture.server.baseUrl, owner.auth.token, guestId);
      await addFriend(fixture.server.baseUrl, guest.auth.token, ownerId);
    } else {
      const team = TeamCreationResultV1Schema.parse(await accept(owner, 'teams.create', { v: 1, name: 'Shared computer',
        initialOwnerAccountId: ownerId, requestKey: randomUUID() }));
      await accept(owner, 'teams.members.add', { v: 1, teamId: team.id, accountId: guestId, role: 'member', historyAccess: 'all_existing' });
    }
    await accept(owner, 'machines.access.grant.set', {
      ...machine.target, principal: { kind: 'account', accountId: guestId }, level: 'view', accessClass: 'full',
    });
  }
  await accept(owner, 'machines.access.prepareKeys', machine.target);

  let crewStart: { crewId: string; crewRowId: string } | undefined;
  if (!ordinary && !shared) {
    // A Crew row waits in its Session when the Agent is signed out.
    const row = { rowId: 'review', as: 'session' as const, roleId: 'assistant', label: 'Review', job: 'Read the notes.' };
    const crew = await accept(person, CREW_CREATE_ACTION_ID_V1, { crew: {
      name: 'Read the notes',
      lead: { rowId: 'lead', as: 'session', roleId: 'orchestrator', label: 'Lead', job: 'Lead the review.' },
      members: [row],
    } });
    const { crewId } = CrewActionOutputSchemasV1[CREW_CREATE_ACTION_ID_V1].parse(crew);
    crewStart = { crewId, crewRowId: row.rowId };
  }

  const baseUrl = fixture.server.baseUrl;
  expect((await fetchSessionsV2(baseUrl, person.auth.token)).sessions).toEqual([]);
  const startRefusedSession = async () => {
    if (friendCli) {
      const cli = await enrollProjectDaemonHome({
        account: guest, homeDir: join(testDir, 'guest-cli'), testDir: join(testDir, 'guest-login'),
        serverUrl: fixture.actionServerApiUrl, serverId: fixture.serverId, sourceOptions: fixture.sourceOptions,
      });
      const refused = await fixture.createSessionFromArgv({ homeDir: cli.homeDir, workspaceDir: machine.workspaceDir },
        ['--machine-id', machine.target.machineId, '--agent', 'claude', '--permission-mode', 'read-only', '--terminal-json', '{"mode":"plain"}'],
        'Full friend’s CLI start');
      expect(refused).toMatchObject({ ok: false, error: { code: 'agent_signed_out' } });
      const { sessions } = await fetchSessionsV2(baseUrl, person.auth.token, { archivedOnly: true });
      expect(sessions).toHaveLength(1);
      expect(sessions[0]).toMatchObject({ active: false, encryptionMode: 'plain' });
      expect(refused.error).toMatchObject({ details: { sessionId: sessions[0]!.id } });
      expect(vendor.requests()).toHaveLength(0);
      return sessions[0]!.id;
    }
    const start = await submitUiSessionSpawnNew({
      ...fixture.personActionConnection, accountSecret: person.auth.accountSigningSeed, accountEncryptionMode: 'plain',
      machineHomeDir: machine.homeDir, userAttemptId: randomUUID(),
      input: {
        executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        ...crewStart,
        permissionMode: 'read-only', approvalProfileId: null, connectedServices: { v: 2, bindingsByServiceId: {} },
        terminal: { mode: 'plain' },
      },
    });
    const refused = start.ok ? SessionSpawnNewResultV1Schema.parse(start.result) : { type: 'error', code: start.errorCode };
    expect(refused).toMatchObject({ type: 'error', code: 'agent_signed_out' });
    const { sessions } = await fetchSessionsV2(baseUrl, person.auth.token, { archivedOnly: ordinary });
    expect(sessions).toHaveLength(1);
    const sessionId = sessions[0]!.id;
    expect(sessions[0]).toMatchObject({ active: false, encryptionMode: 'plain' });
    const database = openSqliteDatabaseSync(join(fixture.server.dataDir, 'happier-server-light.sqlite'), { readOnly: true });
    try {
      const birth = database.prepare('SELECT "runtimeMachineTarget", "archivedAt" FROM "Session" WHERE "id" = ?').get(sessionId);
      expect(birth).toMatchObject({ runtimeMachineTarget: null });
      expect(birth).toHaveProperty('archivedAt', ordinary ? expect.anything() : null);
    } finally {
      database.close();
    }
    expect(vendor.requests()).toHaveLength(0);
    return sessionId;
  };
  const sessionId = shared ? (await fixture.assertKnownGoodSessionControl(owner, machine, { surface: 'person' })).sessionId
    : await startRefusedSession();
  if (shared) {
    const guestId = readAccountIdFromToken(guest.auth.token);
    if (!guestId) throw new Error('The guest token names no Account');
    await setUsername(baseUrl, owner.auth.token, 'heldchoice_owner');
    await setUsername(baseUrl, guest.auth.token, 'heldchoice_guest');
    await addFriend(baseUrl, owner.auth.token, guestId);
    await addFriend(baseUrl, guest.auth.token, ownerId);
    await accept(owner, 'session.access.grant.set', {
      sessionId, subject: { kind: 'account', accountId: guestId }, accessLevel: 'edit', canApprovePermissions: false,
    });
  }

  const verifyCustodyRemoved = async (remove: () => Promise<void>, context: string) => {
    const custodyPath = requesterSessionCredentialPath({ happyHomeDir: machine.homeDir, sessionId,
      attribution: { serverId: machine.cliServerId } });
    await expect(access(custodyPath), 'the refused start kept the requester sign-in').resolves.toBeUndefined();
    await remove();
    await waitForApi(async () => {
      try {
        await access(custodyPath);
        return false;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
        throw error;
      }
    }, { context });
  };
  const deleteSessionAndVerifyCustody = async () => verifyCustodyRemoved(async () => {
    expect(await accept(person, 'session.delete', { sessionId })).toMatchObject({ success: true });
    expect((await fetchSessionsV2(baseUrl, person.auth.token)).sessions).toEqual([]);
  }, 'the deleted Session’s requester sign-in is removed on the computer');
  if (variant === 'withdraw') {
    await verifyCustodyRemoved(async () => {
      expect(await accept(owner, 'machines.access.grant.remove', {
        ...machine.target, principal: { kind: 'account', accountId: readAccountIdFromToken(person.auth.token) },
      })).toMatchObject({ kind: 'removed' });
    }, 'the archived Session’s requester sign-in is removed on Machine access loss');
    expect(vendor.requests()).toHaveLength(0);
    return;
  }
  if (variant === 'delete') {
    await deleteSessionAndVerifyCustody();
    return;
  }

  const headers = { Authorization: `Bearer ${person.auth.token}` };
  const path = `/v1/sessions/${sessionId}/machine-secret-grants`;
  const profileId = 'guest-anthropic';
  const service = ANTHROPIC_CONNECTED_ACCOUNT_SERVICE;
  const serviceKey = buildQualifiedPluginContributionKey(service);
  const author = variant === 'guest-held' ? guest : person;
  const nextAuthor = variant === 'owner-held' ? guest : person;
  const readPending = async () => {
    const result = await fetchJson<{ pending: Array<{
      localId: string; authorAccountId: string; deliveryStatus: { status: string; reason?: string };
    }> }>(new URL(`/v2/sessions/${sessionId}/pending`, baseUrl).href, { headers });
    expect(result.status).toBe(200);
    return result.data.pending;
  };
  const transcript = buildSessionMessagesPath({ sessionId, scope: 'main', afterSeq: 0, role: 'agent' });
  const readReplies = async (prompt: string) => {
    const answer = answers.get(prompt);
    if (!answer) return [];
    const response = await fetchJson<unknown>(new URL(transcript, baseUrl).href, { headers });
    expect(response.status).toBe(200);
    return SessionMessagesPageV1Schema.parse(response.data).messages.filter(({ content }) =>
      content.t === 'plain' && JSON.stringify(content.v).includes(answer));
  };
  if (shared) {
    // A collaborator can wake a Session stopped by Guard. Start a real runner
    // and let the existing idle policy stop it before signing out.
    await owner.withPersonActionClient(async (_execute, compose) => {
      expect(await compose(sessionId, warmup)).toMatchObject({ type: 'success' });
      await waitForApi(async () => (await readReplies(warmup)).length === 1,
        { context: 'the shared Session ran its first turn', timeoutMs: 65_000 });
    });
    expect(usedAccounts.splice(0)).toEqual([{ prompt: warmup, account: 'native' }]);
    const current = MachineResourcesPolicyGetResultV1Schema.parse(
      await accept(owner, 'machines.resources.policy.get', machine.target));
    if (current.status !== 'ready') throw new Error('The Guard policy is ' + current.status);
    const afterMs = 60_000;
    const updated = await accept(owner, 'machines.resources.policy.set', {
      ...machine.target, expectedRevision: current.revision,
      patch: { guard: { idleSessions: { enabled: true, afterMs, warnBeforeMs: 0 } } },
    });
    expect(MachineResourcesPolicyMutationResultV1Schema.parse(updated)).toMatchObject({ status: 'applied' });
    await waitForApi(async () => {
      const session = await fetchSessionV2(baseUrl, owner.auth.token, sessionId);
      const metadata = await owner.readSessionMetadata(sessionId);
      return !session.active && SessionGuardStateV1Schema.safeParse(metadata.sessionGuardStateV1).data?.kind === 'stopped';
    }, { context: 'Guard stopped the shared Session while it was idle', timeoutMs: afterMs + 65_000 });
    await writeNativeSignIn(false);
  }

  const needsLaterSend = await author.withPersonActionClient(async (execute, compose, openSession) => {
    const hasHeldSend = variant === 'held' || variant === 'ordinary' || archivedHeld || stoppedGuest || ownComputer;
    let heldLocalId: string | undefined;
    if (hasHeldSend) {
      const submitted = await compose(sessionId, first);
      if ((submitted.type !== 'success' && submitted.type !== 'wake_pending')
        || submitted.persistence !== 'pending' || !submitted.localId) {
        throw new Error(`The first Send was not retained: ${JSON.stringify(submitted)}`);
      }
      heldLocalId = submitted.localId;
      await waitForApi(async () => (await readPending()).some(row => row.localId === heldLocalId
        && row.authorAccountId === readAccountIdFromToken(author.auth.token)
        && row.deliveryStatus.status === 'blocked' && row.deliveryStatus.reason === 'runtime_config_blocked'),
      { context: 'the first Send is accepted but waits after the signed-out start', timeoutMs: 60_000 });
      expect(usedAccounts).toEqual([]);
      expect((await fetchSessionsV2(baseUrl, person.auth.token)).sessions.map(session => session.id)).toEqual([sessionId]);
    }

    if (nativeRecovery) {
      if (!heldLocalId) throw new Error('The original Send has no Pending id');
      if (variant === 'discard') {
        expect(await execute(SESSION_PENDING_WITHDRAW_ACTION_ID_V1, { sessionId, localId: heldLocalId })).toMatchObject({ ok: true });
        expect(await readPending()).toEqual([]);
      }
      return heldLocalId;
    }

    if (stoppedGuest) {
      expect(await execute('session.stop', { sessionId })).toMatchObject({ ok: true });
    }
    if (archivedHeld || stoppedGuest) {
      expect(await execute('session.archive', { sessionId })).toMatchObject({ ok: true });
    }
    if (choiceReopens) {
      expect((await fetchSessionsV2(baseUrl, person.auth.token, { archivedOnly: true })).sessions
        .map(session => session.id)).toEqual([sessionId]);
      if (heldLocalId) {
        expect(await readPending()).toEqual([expect.objectContaining({
          localId: heldLocalId, deliveryStatus: expect.objectContaining({ status: 'blocked' }),
        })]);
      }
    }

    if (!ownComputer && !choiceReopens) {
      const { status, data } = await fetchJson<unknown>(new URL(`${path}/lent?project=1`, baseUrl).href, { headers });
      expect(status).toBe(200);
      expect(SessionLentAccountsResponseV1Schema.parse(data)).toMatchObject({
        projectSelection: { machineId: machine.target.machineId, custodianAccountId: ownerId, hasProject: false },
      });
    }

    await saveUiConnectedAccountCredential({ service, accountId: profileId }, 'api-key', { v: 1, values: { token: apiKey } },
      friendCli ? { token: { resourceId: randomUUID(), displayName: 'Guest Claude key' } } : undefined);
    const choice = {
      sessionId, machineId: machine.target.machineId,
      routing: { agentId: 'claude', selectedServiceId: serviceKey,
        bindings: { v: 2 as const, bindingsByServiceId: { [serviceKey]: { source: 'connected' as const, selection: 'profile' as const, profileId } } } },
    };
    const requestsBeforeChoice = fixture.requestProxy?.entries().length ?? 0;
    if (ownComputer) {
      expect(await execute(SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, choice)).toMatchObject({ ok: true });
    } else {
      try {
        expect(await pickUiGuestSessionConnectedAccount(choice, execute)).toMatchObject({ ok: true });
      } catch (error) {
        const status = fixture.requestProxy?.entries().slice(requestsBeforeChoice)
          .find(entry => entry.method === 'POST' && entry.path === path)?.statusCode;
        throw new Error(`The account pick on the retained Session failed (grant POST status ${status ?? 'absent'})`, { cause: error });
      }
    }
    if (choiceReopens) {
      const choicePosts = fixture.requestProxy?.entries().slice(requestsBeforeChoice)
        .filter(entry => entry.method === 'POST' && (entry.path === `/v2/sessions/${sessionId}/unarchive`
          || (entry.path === path && entry.body?.complete && !entry.body.truncated
            && JSON.parse(entry.body.text).operation === 'set')));
      expect(choicePosts?.map(({ path, statusCode }) => ({ path, statusCode }))).toEqual([
        { path: `/v2/sessions/${sessionId}/unarchive`, statusCode: 200 },
        { path, statusCode: 200 },
      ]);
      expect((await fetchSessionsV2(baseUrl, person.auth.token)).sessions.map(session => session.id)).toEqual([sessionId]);
    }
    if (archivedHeld) {
      if (!heldLocalId) throw new Error('The original Send has no Pending id');
      await waitForApi(async () => (await readReplies(first)).length === 1,
        { context: 'the reopened Session answers the held message from the account choice', timeoutMs: 65_000 });
      expect(usedAccounts).toEqual([{ prompt: first, account: 'first' }]);
      expect(await readPending()).toEqual([]);
      // An already-rendered Pending row can still send the original id.
      expect(await execute(SESSION_PENDING_SEND_NOW_ACTION_ID_V1, {
        sessionId, localId: heldLocalId, deliveryIntent: 'interrupt_and_send',
      })).toMatchObject({ ok: false, errorCode: 'pending_message_not_loaded' });
    }
    if (stoppedGuest) {
      if (!heldLocalId) throw new Error('The original Send has no Pending id');
      const waiting = expect.objectContaining({
        localId: heldLocalId,
        deliveryStatus: {
          status: 'blocked', reason: 'provider_rejected_before_acceptance',
          runtimeIssueV1: expect.objectContaining({ code: INPUT_STOPPED_BEFORE_READ, source: 'agent_session_error' }),
        },
      });
      await waitForApi(async () => (await readPending()).some(row => row.localId === heldLocalId
        && row.deliveryStatus.reason === 'provider_rejected_before_acceptance'), {
        context: 'the first choice replaces the sign-in refusal with the per-input Stop hold',
        timeoutMs: 15_000,
      });
      expect(await readPending()).toEqual([waiting]);
      expect(usedAccounts).toEqual([]);

      expect(await compose(sessionId, next)).toMatchObject({ type: 'success' });
      await waitForApi(async () => (await readReplies(next)).length === 1,
        { context: 'an ordinary later Send answers without sending the stopped input', timeoutMs: 65_000 });
      expect(usedAccounts).toEqual([{ prompt: next, account: 'first' }]);
      expect(await readPending()).toEqual([waiting]);

      const replacementProfile = 'guest-anthropic-replacement';
      await saveUiConnectedAccountCredential({ service, accountId: replacementProfile }, 'api-key',
        { v: 1, values: { token: replacementKey } });
      expect(await pickUiGuestSessionConnectedAccount({
        ...choice, routing: { ...choice.routing, bindings: { v: 2, bindingsByServiceId: {
          [serviceKey]: { source: 'connected', selection: 'profile', profileId: replacementProfile },
        } } },
      }, execute)).toMatchObject({ ok: true });
      expect(await compose(sessionId, secondHeld)).toMatchObject({ type: 'success' });
      await waitForApi(async () => (await readReplies(secondHeld)).length === 1,
        { context: 'only the later Send reaches the second account', timeoutMs: 65_000 });
      expect(usedAccounts).toEqual([{ prompt: next, account: 'first' }, { prompt: secondHeld, account: 'replacement' }]);
      expect(await readPending()).toEqual([waiting]);

      expect(await execute(SESSION_PENDING_SEND_NOW_ACTION_ID_V1, {
        sessionId, localId: heldLocalId, deliveryIntent: 'interrupt_and_send',
      })).toMatchObject({ ok: true });
      await waitForApi(async () => (await readReplies(first)).length === 1,
        { context: 'the stopped input answers once after its author sends it', timeoutMs: 65_000 });
      expect(usedAccounts).toEqual([
        { prompt: next, account: 'first' }, { prompt: secondHeld, account: 'replacement' },
        { prompt: first, account: 'replacement' },
      ]);
      expect(await readPending()).toEqual([]);
      return undefined;
    }
    // Give the account choice a chance to deliver by itself. A subsequent Send must never be its trigger.
    const deliveredByChoice = !hasHeldSend || await waitForApi(async () => (await readReplies(first)).length > 0, {
      context: 'the account choice delivers the held first Send without another press', timeoutMs: 60_000,
    }).then(() => true, () => false);
    const submitted = await compose(sessionId, next);
    expect(submitted).toMatchObject({ type: 'success' });
    try {
      await waitForApi(() => answers.has(next), { context: 'Claude attempts the next prompt with the picked account', timeoutMs: 90_000 });
    } catch (error) {
      const session = await fetchSessionV2(baseUrl, person.auth.token, sessionId);
      throw new Error(`The next message did not reach Claude (wake ${submitted.wake.state}, Session issue ${session.lastRuntimeIssue?.code ?? 'none'})`, { cause: error });
    }
    await waitForApi(async () => (await readReplies(next)).length > 0,
      { context: 'the person can read the reply to the next prompt', timeoutMs: 30_000 });
    expect(usedAccounts).toEqual((hasHeldSend ? [first, next] : [next])
      .map(prompt => ({ prompt, account: 'first' })));
    expect(deliveredByChoice, JSON.stringify(fixture.requestProxy?.entries().filter(
      entry => entry.path.includes(sessionId) && entry.method !== 'GET',
    ).slice(-24).map(({ method, path, statusCode }) => ({ method, path, statusCode })))).toBe(true);
    if (hasHeldSend) expect(await readReplies(first)).toHaveLength(1);
    expect(await readPending()).toEqual([]);

    if (variant === 'ordinary') {
      refuseFirstAccount = true;
      expect(await compose(sessionId, secondHeld)).toMatchObject({ type: 'success' });
      await waitForApi(async () => (await fetchSessionV2(baseUrl, person.auth.token, sessionId)).lastRuntimeIssue?.code
        === 'claude_authentication_failed', { context: 'the first account signs out after a successful turn', timeoutMs: 65_000 });
      const replacementProfile = 'guest-anthropic-replacement';
      await saveUiConnectedAccountCredential({ service, accountId: replacementProfile }, 'api-key',
        { v: 1, values: { token: replacementKey } });
      expect(await pickUiGuestSessionConnectedAccount({
        ...choice, routing: { ...choice.routing, bindings: { v: 2, bindingsByServiceId: {
          [serviceKey]: { source: 'connected', selection: 'profile', profileId: replacementProfile },
        } } },
      }, execute)).toMatchObject({ ok: true });
      await waitForApi(async () => (await readReplies(secondHeld)).length > 0,
        { context: 'the second account choice answers the interrupted message', timeoutMs: 65_000 });
      expect(await readReplies(secondHeld)).toHaveLength(1);

      expect(await execute('session.stop', { sessionId })).toMatchObject({ ok: true });
      await waitForApi(async () => !(await fetchSessionV2(baseUrl, person.auth.token, sessionId)).active,
        { context: 'the person stopped the recovered Session', timeoutMs: 60_000 });
      const page = await openSession(sessionId);
      try {
        expect(await compose(sessionId, afterStop)).toMatchObject({ type: 'success' });
        await waitForApi(async () => (await readReplies(afterStop)).length > 0,
          { context: 'Send from the reopened Session uses the saved account', timeoutMs: 65_000 });
        expect(usedAccounts).toEqual([
          { prompt: first, account: 'first' }, { prompt: next, account: 'first' },
          { prompt: secondHeld, account: 'replacement' }, { prompt: afterStop, account: 'replacement' },
        ]);
        expect(await readPending()).toEqual([]);
      } finally {
        page.close();
      }
    }
    return undefined;
  });

  if (needsLaterSend) {
    await writeNativeSignIn(true);
    await nextAuthor.withPersonActionClient(async (_execute, compose) => {
      const sent = await compose(sessionId, next);
      expect(['success', 'wake_pending']).toContain(sent.type);
      expect(sent.persistence).toBe('pending');
    });
    await waitForApi(async () => (await readReplies(next)).length > 0,
      { context: 'the later Send receives its reply after native sign-in', timeoutMs: 65_000 });
    expect(usedAccounts).toEqual([{ prompt: next, account: 'native' }]);
    const pending = await readPending();
    if (variant === 'discard') expect(pending).toEqual([]);
    else {
      expect(pending).toEqual([expect.objectContaining({
        localId: needsLaterSend, authorAccountId: readAccountIdFromToken(author.auth.token),
        deliveryStatus: expect.objectContaining({ status: 'blocked', reason: 'runtime_config_blocked' }),
      })]);
    }
  }
  if (variant === 'ordinary') await deleteSessionAndVerifyCustody();
}
