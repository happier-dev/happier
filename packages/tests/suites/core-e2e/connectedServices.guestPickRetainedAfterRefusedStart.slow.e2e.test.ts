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
import { ANTHROPIC_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { SessionLentAccountsResponseV1Schema } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { PluginManifestV2LoadSchema } from '@happier-dev/protocol/plugins/manifest';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { CREW_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/sessions/crews/crewActionIdsV1';
import { CrewActionOutputSchemasV1 } from '@happier-dev/protocol/sessions/crews/crewActionsV1';
import { buildSessionMessagesPath, SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';

import { projectBundledPluginUiDeclaration } from '../../../../apps/cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { requesterSessionCredentialPath } from '../../../../apps/cli/src/daemon/sessionEncryption/requesterSessionCustody';
import { readIndexedBundledDeclarationManifest } from '../../../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { startFakeTokenServer } from '../../src/testkit/connectedServicesCodexDaemon';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, fakeClaudeEchoResponseText } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { repoRootDir } from '../../src/testkit/paths';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2, fetchSessionsV2 } from '../../src/testkit/sessions';
import { waitForApi } from '../../src/testkit/timing';

type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;

async function accept(person: Person, action: Parameters<Person['executeAsPerson']>[0], input: unknown) {
  const answer = await person.executeAsPerson(action, input);
  if (!answer.ok) throw new Error(`${action} refused: ${answer.errorCode}`);
  return answer.result;
}

// App, Home and daemon use the ordinary Full guest admission. Only Claude and its vendor endpoint are substituted.
it.each([
  { name: 'lends a plain guest’s account after Start itself is refused, then answers the next message', deleteBeforeRetry: false },
  { name: 'removes retained requester custody when a refused Crew Session is deleted before another start', deleteBeforeRetry: true },
])('$name', async ({ deleteBeforeRetry }) => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const manifest = PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(
    join(repoRootDir(), 'apps/cli/assets/bundled-plugin-manifests/claude.json')));
  onTestFinished(installBundledPluginUiDeclarationsForTests([await projectBundledPluginUiDeclaration({
    packageName: '@happier-dev/plugins-claude', packageVersion: manifest.version, manifest, artifactGraphs: [],
  })]));

  const testDir = createRunDirs({ runLabel: 'guest-pick-after-refused-start' }).testDir('claude-plain');
  const apiKey = 'sk-ant-synthetic-guest-322b';
  const next = `Answer after choosing the guest account ${randomUUID()}`;
  const usedAccounts: Array<'guest' | 'other'> = [];
  let answer = '';
  const vendor = await startFakeTokenServer({ respond: ({ body }) => {
    const input = JSON.parse(body) as { apiKey?: string; userText?: string };
    if (input.userText?.includes(next)) {
      usedAccounts.push(input.apiKey === apiKey ? 'guest' : 'other');
      answer = fakeClaudeEchoResponseText(input.userText);
    }
    return { status: input.apiKey === apiKey ? 200 : 401, body: {} };
  } });
  onTestFinished(() => vendor.stop());
  const claude = await createIsolatedFakeClaudeControlShim({
    testDir, inferenceUrl: vendor.tokenUrl, captureEnvironmentKeys: [], logFullStdin: false,
    scenario: 'auth-refused-while-stale-key', keepLaunchConfigDir: true,
  });
  // The declared native tool receives an allowlisted environment. Keep the vendor
  // sign-out inside the executable, just like its other fixture controls.
  const cliSource = await readFile(claude.executablePath, 'utf8');
  await writeFile(claude.executablePath, "process.env.HAPPIER_E2E_FAKE_CLAUDE_NATIVE_SIGNED_OUT = '1';\n" + cliSource);

  const fixture = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction', observeActionRequests: true,
    serverEnv: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' },
  });
  onTestFinished(() => fixture.stop());
  const owner = await fixture.createAccount('owner', { encryptionMode: 'plain' });
  const guest = await fixture.createAccount('guest', { encryptionMode: 'plain' });
  await fixture.claimHomeOwner(owner);
  const ownerId = readAccountIdFromToken(owner.auth.token);
  const guestId = readAccountIdFromToken(guest.auth.token);
  const team = TeamSummaryV1Schema.parse(await accept(owner, 'teams.create', { v: 1, name: 'Shared computer',
    initialOwnerAccountId: ownerId, requestKey: randomUUID() }));
  await accept(owner, 'teams.members.add', { v: 1, teamId: team.id, accountId: guestId, role: 'member', historyAccess: 'all_existing' });
  const machine = await fixture.enrollDaemon(owner, { env: {
    HAPPIER_CLAUDE_PATH: claude.executablePath,
  } });
  await accept(owner, 'machines.access.grant.set', {
    ...machine.target, principal: { kind: 'account', accountId: guestId }, level: 'view', accessClass: 'full',
  });
  await accept(owner, 'machines.access.prepareKeys', machine.target);

  // A Crew row waits in its Session when the Agent is signed out.
  const row = { rowId: 'review', as: 'session' as const, roleId: 'assistant', label: 'Review', job: 'Read the notes.' };
  const crew = await accept(guest, CREW_CREATE_ACTION_ID_V1, { crew: {
    name: 'Read the notes',
    lead: { rowId: 'lead', as: 'session', roleId: 'orchestrator', label: 'Lead', job: 'Lead the review.' },
    members: [row],
  } });
  const { crewId } = CrewActionOutputSchemasV1[CREW_CREATE_ACTION_ID_V1].parse(crew);

  const baseUrl = fixture.server.baseUrl;
  expect((await fetchSessionsV2(baseUrl, guest.auth.token)).sessions).toEqual([]);
  const start = await submitUiSessionSpawnNew({
    ...fixture.personActionConnection, accountSecret: guest.auth.accountSigningSeed, accountEncryptionMode: 'plain',
    machineHomeDir: machine.homeDir, userAttemptId: randomUUID(),
    input: {
      executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      crewId, crewRowId: row.rowId,
      permissionMode: 'read-only', approvalProfileId: null, connectedServices: { v: 2, bindingsByServiceId: {} },
      terminal: { mode: 'plain' },
    },
  });
  const refused = start.ok ? SessionSpawnNewResultV1Schema.parse(start.result) : { type: 'error', code: start.errorCode };
  expect(refused).toMatchObject({ type: 'error', code: 'agent_signed_out' });
  const { sessions } = await fetchSessionsV2(baseUrl, guest.auth.token);
  if (sessions.length !== 1) {
    const archived = await fetchSessionsV2(baseUrl, guest.auth.token, { archivedOnly: true });
    throw new Error(`The refused Crew start left ${sessions.length} open and ${archived.sessions.length} archived Sessions`);
  }
  const sessionId = sessions[0]!.id;
  expect(sessions[0]).toMatchObject({ active: false, encryptionMode: 'plain' });
  const database = openSqliteDatabaseSync(join(fixture.server.dataDir, 'happier-server-light.sqlite'), { readOnly: true });
  try {
    expect(database.prepare('SELECT "runtimeMachineTarget", "archivedAt" FROM "Session" WHERE "id" = ?').get(sessionId))
      .toEqual({ runtimeMachineTarget: null, archivedAt: null });
  } finally {
    database.close();
  }
  expect(vendor.requests()).toHaveLength(0);

  if (deleteBeforeRetry) {
    const custodyPath = requesterSessionCredentialPath({ happyHomeDir: machine.homeDir, sessionId,
      attribution: { serverId: machine.cliServerId } });
    await expect(access(custodyPath), 'the refused start kept the requester sign-in').resolves.toBeUndefined();
    expect(await accept(guest, 'session.delete', { sessionId })).toMatchObject({ success: true });
    expect((await fetchSessionsV2(baseUrl, guest.auth.token)).sessions).toEqual([]);
    await waitForApi(async () => {
      try {
        await access(custodyPath);
        return false;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
        throw error;
      }
    }, { context: 'the deleted Crew Session’s requester sign-in is removed on the computer' });
    return;
  }

  const headers = { Authorization: `Bearer ${guest.auth.token}` };
  const path = `/v1/sessions/${sessionId}/machine-secret-grants`;
  const { status, data } = await fetchJson<unknown>(new URL(`${path}/lent?project=1`, baseUrl).href, { headers });
  expect(status).toBe(200);
  expect(SessionLentAccountsResponseV1Schema.parse(data)).toMatchObject({
    projectSelection: { machineId: machine.target.machineId, custodianAccountId: ownerId, hasProject: false },
  });

  const profileId = 'guest-anthropic';
  const service = ANTHROPIC_CONNECTED_ACCOUNT_SERVICE;
  const serviceKey = buildQualifiedPluginContributionKey(service);
  await guest.withPersonActionClient(async (execute, compose) => {
    await saveUiConnectedAccountCredential({ service, accountId: profileId }, 'api-key', { v: 1, values: { token: apiKey } });
    try {
      expect(await pickUiGuestSessionConnectedAccount({
        sessionId, machineId: machine.target.machineId,
        routing: { agentId: 'claude', selectedServiceId: serviceKey,
          bindings: { v: 2, bindingsByServiceId: { [serviceKey]: { source: 'connected', selection: 'profile', profileId } } } },
      }, execute)).toMatchObject({ ok: true });
    } catch (error) {
      const status = fixture.requestProxy?.entries().find(entry => entry.method === 'POST' && entry.path === path)?.statusCode;
      throw new Error(`The account pick on the retained Session failed (grant POST status ${status ?? 'absent'})`, { cause: error });
    }
    const submitted = await compose(sessionId, next);
    expect(submitted).toMatchObject({ type: 'success' });
    try {
      await waitForApi(() => answer !== '', { context: 'Claude attempts the next prompt with the picked account', timeoutMs: 90_000 });
    } catch (error) {
      const session = await fetchSessionV2(baseUrl, guest.auth.token, sessionId);
      throw new Error(`The next message did not reach Claude (wake ${submitted.wake.state}, Session issue ${session.lastRuntimeIssue?.code ?? 'none'})`, { cause: error });
    }
    expect(usedAccounts).toEqual(['guest']);
    const transcript = buildSessionMessagesPath({ sessionId, scope: 'main', afterSeq: 0, role: 'agent' });
    await waitForApi(async () => {
      const response = await fetchJson<unknown>(new URL(transcript, baseUrl).href, { headers });
      expect(response.status).toBe(200);
      return SessionMessagesPageV1Schema.parse(response.data).messages.some(({ content }) =>
        content.t === 'plain' && JSON.stringify(content.v).includes(answer));
    }, { context: 'the guest can read the reply to the next prompt', timeoutMs: 30_000 });
  });
});
