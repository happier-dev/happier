// @happier-test-preparation host-native

import { randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { installBundledPluginUiDeclarationsForTests, installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { projectQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { QualifiedConnectedAccountCredentialMutationV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountCredentialMutationV4';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { PluginManifestV2LoadSchema } from '@happier-dev/protocol/plugins/manifest';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';
import { projectBundledPluginUiDeclaration } from '../../../../apps/cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs';
import { readIndexedBundledDeclarationManifest } from '../../../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { resolveCliAccountScopedCryptoMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, fakeClaudeEchoResponseText, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { repoRootDir } from '../../src/testkit/paths';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
const SERVICE = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;

async function accept(person: Person, actionId: ActionId, input: unknown) {
  const settled = await person.executeAsPerson(actionId, input);
  if (!settled.ok) throw new Error(`${actionId} refused: ${JSON.stringify(settled)}`);
  return settled.result;
}

function accountIdOf(person: Person) {
  const accountId = readAccountIdFromToken(person.credentials.token);
  if (!accountId) throw new Error('Fixture credential omitted its Account');
  return accountId;
}

/** The encrypted guest connects an AI account of their own. */
async function connectAccount(baseUrl: string, person: Person) {
  const headers = { Authorization: `Bearer ${person.credentials.token}` };
  const { accountScopedWriteV2At } = AccountEncryptionCurrentnessResponseSchema.parse((await fetchJson<unknown>(
    new URL(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, baseUrl).href, { headers })).data);
  const key = `sk-ant-synthetic-${randomUUID()}`;
  const ref = { service: SERVICE, accountId: randomUUID() };
  const metadata = { displayName: 'Own Anthropic key', providerIdentity: { accountId: ref.accountId } };
  const material = resolveCliAccountScopedCryptoMaterial(person.credentials);
  if (!material) throw new Error('An encrypted Account seals its accounts');
  const content = sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'e2ee', material,
    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At }), randomBytes,
    payload: projectQualifiedConnectedAccountCredentialPlaintextV1({ ref, authenticationModeId: 'api-key',
      payload: { v: 1, values: { token: key } }, metadata, now: Date.now() }) });
  const saved = await fetchJson<unknown>(`${baseUrl}/v4/connect/qualified/credential`, { method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(QualifiedConnectedAccountCredentialMutationV4Schema.parse({
      ref, authenticationModeId: 'api-key', content, metadata, expectedCredentialRevision: null })) });
  expect(saved.status, JSON.stringify(saved.data)).toBe(200);
  return { v: 2, bindingsByServiceId: { [buildQualifiedPluginContributionKey(SERVICE)]:
    { source: 'connected', selection: 'profile', profileId: ref.accountId } } };
}

async function filesContaining(directory: string, values: readonly string[]) {
  const files = (await readdir(directory, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile());
  const found = await Promise.all(files.map(async entry => {
    const path = join(entry.parentPath, entry.name);
    const bytes = await readFile(path).catch(() => Buffer.alloc(0));
    return values.some(value => bytes.includes(value)) ? path : null;
  }));
  return found.filter(path => path !== null);
}

/** The process that runs this Session, once that computer has recorded which answer it is working on. */
async function readWorkingRunnerPid(homeDir: string, sessionId: string): Promise<number | null> {
  const directory = join(homeDir, 'tmp');
  for (const name of await readdir(directory, { recursive: true })) {
    if (!/daemon-sessions[^/\\]*[/\\][^/\\]+\.json$/u.test(name)) continue;
    const marker = JSON.parse(await readFile(join(directory, name), 'utf8').catch(() => 'null')) as
      { happySessionId?: unknown; pid?: unknown; activeTurnId?: unknown } | null;
    if (marker?.happySessionId === sessionId && typeof marker.pid === 'number' && marker.pid > 1 && marker.activeTurnId) return marker.pid;
  }
  return null;
}

it("lets an encrypted guest hand work to a background Agent in their own Session on somebody else's computer, also after a restart", async () => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  // The App ships Claude's declaration, which says what of a sign-in may be lent. This test App has no packaged plugins.
  const manifest = PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(
    join(repoRootDir(), 'apps/cli/assets/bundled-plugin-manifests/claude.json')));
  onTestFinished(installBundledPluginUiDeclarationsForTests([await projectBundledPluginUiDeclaration({
    packageName: '@happier-dev/plugins-claude', packageVersion: manifest.version, manifest, artifactGraphs: [] })]));
  const testDir = createRunDirs({ runLabel: 'core' }).testDir(`encrypted-guest-${randomUUID()}`);
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction' });
  onTestFinished(() => fixture.stop());
  const owner = await fixture.createAccount('owner');
  const guest = await fixture.createAccount('guest');
  await fixture.claimHomeOwner(owner);
  const team = TeamSummaryV1Schema.parse(await accept(owner, 'teams.create', { v: 1, name: 'Shared computer',
    initialOwnerAccountId: accountIdOf(owner), requestKey: randomUUID() }));
  await accept(owner, 'teams.members.add', { v: 1, teamId: team.id, accountId: accountIdOf(guest), role: 'member', historyAccess: 'all_existing' });
  const agent = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [], logFullStdin: true, scenario: 'echo-user-text', keepLaunchConfigDir: true });
  const machine = await fixture.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: agent.executablePath } });
  await accept(owner, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass: 'full',
    principal: { kind: 'account', accountId: accountIdOf(guest) } });
  await accept(owner, 'machines.access.prepareKeys', machine.target);
  const connectedServices = await connectAccount(fixture.server.baseUrl, guest);
  const answered = async (text: string) => fakeClaudeEchoResponseText(await waitForFakeClaudeUserText(agent.logPath, seen => seen.includes(text)));

  const start = async (execute: Person['executeAsPerson']) => {
    const started = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId, await execute('session.spawn_new', {
      executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir }, agentTarget, permissionMode: 'read-only',
      approvalProfileId: null, connectedServices, terminal: { mode: 'plain' } }));
    const session = started.ok ? SessionSpawnNewActionResultV1Schema.safeParse(started.result).data : undefined;
    if (session?.type !== 'success') throw new Error(`Session start: ${JSON.stringify(started)}`);
    return session.sessionId;
  };

  await guest.withPersonActionClient(async execute => {
    const act = async (actionId: ActionId, input: unknown) => {
      const settled = await execute(actionId, input);
      if (!settled.ok) throw new Error(`${actionId} refused: ${JSON.stringify(settled)}`);
      return settled.result;
    };
    const say = async (sessionId: string, text: string) => {
      await act('session.message.send', { sessionId, message: text, reply: 'none' });
      const answer = await answered(text);
      await waitFor(async () => JSON.stringify(await act('session.transcript.get', { sessionId })).includes(answer),
        { timeoutMs: 60_000, context: `the answer to ${text}` });
    };
    // What "Delegate" on the Session's Agents page sends.
    const delegate = async (sessionId: string) => {
      const task = `guest-task-${randomUUID()}`;
      const started = await act('subagents.delegate.start', { sessionId, backendTargetKeys: ['agent:claude'], instructions: task });
      await answered(task).catch(async cause => {
        // Say what the start and the Run themselves reported.
        throw new Error(`The background Agent never got the task: ${JSON.stringify({ started,
          runs: await execute('execution.run.list', { sessionId }) })}`, { cause });
      });
    };

    const sessionId = await start(execute);
    await say(sessionId, `guest-first-${randomUUID()}`);
    await delegate(sessionId);

    await machine.restart();
    await say(sessionId, `guest-later-${randomUUID()}`);
    // Their message opened the Session again with the account they lent, so its background Agents work again too.
    await delegate(sessionId);

    // Their sign-in is kept for this Session only, and no log or Agent received it. No Account key ever reached the computer.
    const kept = await filesContaining(machine.homeDir, [guest.credentials.token]);
    expect(kept.filter(path => path.endsWith('.log') || path.includes('fake-claude'))).toEqual([]);
    expect(await filesContaining(agent.logPath.slice(0, agent.logPath.lastIndexOf('/')), [guest.credentials.token]).then(paths =>
      paths.filter(path => path === agent.logPath))).toEqual([]);
    const secrets = [guest.auth.accountSigningSeed, deriveAccountContentRootV2(guest.auth.accountSigningSeed)]
      .flatMap(secret => (['base64', 'base64url', 'hex'] as const).map(encoding => Buffer.from(secret).toString(encoding)));
    expect(await filesContaining(machine.homeDir, secrets)).toEqual([]);

    // The Session's process dies in the middle of an answer. Its computer can't write into the sealed Session, but the Home
    // hears from it, as the guest, that the answer was cut off: nobody keeps reading "working".
    // Once a second: the Home counts these reads as the guest's own, together with those of the computer that works for them.
    const answerIs = (status: 'in_progress' | 'failed') => waitFor(async () =>
      (await fetchSessionV2(fixture.server.baseUrl, guest.auth.token, sessionId)).latestTurnStatus === status,
      { timeoutMs: 90_000, intervalMs: 1_000, context: `the answer is ${status}` });
    const cutOff = `guest-cut-off-${randomUUID()}`;
    await act('session.message.send', { sessionId, message: `${cutOff} lsl 400 20 100`, reply: 'none' });
    await answered(cutOff);
    await answerIs('in_progress');
    let runnerPid: number | null = null;
    await waitFor(async () => (runnerPid = await readWorkingRunnerPid(machine.homeDir, sessionId)) !== null,
      { timeoutMs: 60_000, context: 'the Agent is answering' });
    process.kill(runnerPid!, 'SIGKILL');
    await answerIs('failed');
  });

  // Access withdrawn: nothing more starts there, on nobody's sign-in.
  await accept(owner, 'machines.access.grant.remove', { ...machine.target, principal: { kind: 'account', accountId: accountIdOf(guest) } });
  await expect(start(guest.executeAsPerson)).rejects.toThrow('Session start');
}, 900_000);
