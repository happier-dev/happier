import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectUiActionClient, connectUiPersonActionClient, prepareAuthenticationInventory,
  installBundledPluginUiArtifactsForTests, installBundledPluginUiDeclarationsForTests,
  installPersonTransientConfirmationBoundary,
  type BundledPluginUiAppArtifactInventory, type PluginHostBundledUiDeclaration } from '@happier-tests/ui-action-client';
import { ExecutionRunListResponseSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { projectQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { QualifiedConnectedAccountCredentialMutationV4Schema, QualifiedConnectedAccountCredentialMutationSuccessV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountCredentialMutationV4';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '@happier-dev/protocol/connect/pluginConnectedAccountAuthenticationV2';
import { derivePluginAccountExecutionArtifactSlots } from '@happier-dev/protocol/plugins/contributions/catalog';
import { PLUGIN_CONTRIBUTION_FAMILY_V2 } from '@happier-dev/protocol/plugins/contributions/families';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { ConnectedServiceBindingSelectionV2 } from '@happier-dev/protocol/connect/connectedServiceBindings';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { TeamMembershipAdmissionV1Schema } from '@happier-dev/protocol/teams/membership';
import { TeamCredentialSourceCandidateListOutputV1Schema } from '@happier-dev/protocol/teams/credentials/sourceCandidatesV1';
import { TeamCredentialCreateActionOutputV1Schema } from '@happier-dev/protocol/teams/credentials/actionsV1';
import { TeamCredentialResourceEntitledPageV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';

import { routeDeploymentProviderHttp } from '../../src/testkit/deploymentProvidersHttpPreload.mjs';
import { readEncryptedAccountWritePolicy } from '../../src/testkit/accountSettings';
import { startGithubCliBoundary } from '../../src/testkit/githubCliBoundary';
import type { EnvOverrides } from '../../src/testkit/env';
import { createRunDirs } from '../../src/testkit/runDir';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { waitFor } from '../../src/testkit/timing';
import { fetchAccountId } from '../../src/testkit/socialFriends';
import { fetchJson } from '../../src/testkit/http';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { TRIAGE_SOURCES_ADMINISTER_ACTION_REF_V1, TriageSourceAdministrationActionResultV1Schema,
  TriageTaskWriteResultV1Schema } from '@happier-dev/triage-protocol/v1';
import { TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1, TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1 } from '../../../plugins/triage/src/actions/tasksProtocol';
import { PLUGIN_MANIFEST as TRIAGE_MANIFEST } from '../../../plugins/triage/src/manifest';
import { TRIAGE_DATA_ACTION_EXECUTION_V1 } from '../../../plugins/triage/src/accountExecution';
import { PLUGIN_MANIFEST as GITHUB_MANIFEST } from '../../../plugins/scm-github/src/manifest';
import { encodeGithubTriageConfiguration } from '../../../plugins/scm-github/src/triage/configuration';
import { GITHUB_CONNECTED_ACCOUNT_PURPOSE } from '../../../plugins/scm-github/src/observations/githubProviderContracts';
import { GITHUB_ISSUE_RESPONSE, GITHUB_REPOSITORY_RESPONSE } from '../../../plugins/scm-github/src/triage/__fixtures__/githubResponses';
import { DaemonTerminalEnsureResponseSchema } from '@happier-dev/protocol/daemon/terminal';
import { TerminalStreamReadResponseSchema, decodeTerminalStreamBytesFrame } from '@happier-dev/protocol/terminal/stream';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { ProjectCommandActionOutputV1Schema } from '@happier-dev/protocol/actions/actionCompletion';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PROJECT_PREPARE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { ProjectPrepareInputV1Schema } from '@happier-dev/protocol/actions/projectActionFamily';
import { ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { ActionOperationGetV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import { consumeDeferredCliApprovalResult } from '../../../../apps/cli/src/session/actions/approvals/deferredResult';

const run = createRunDirs({ runLabel: 'core' });
const service = { pluginId: 'happier.scm.forge.github', localId: 'github-account' };
const serviceKey = `${service.pluginId}/${service.localId}`;
const fingerprint = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`;

async function isolatedNativeEnvironment(directory: string, github: Awaited<ReturnType<typeof startGithubCliBoundary>>) {
  const home = join(directory, 'os-home');
  const config = join(home, '.gitconfig');
  const systemConfig = join(home, 'empty-system-gitconfig');
  const ambientStore = join(home, 'ambient-credentials');
  const ghConfig = join(home, 'gh');
  await mkdir(ghConfig, { recursive: true });
  // The ambient helper must be reset by the admitted process's host-scoped
  // configuration. Appending gh alone succeeds but silently stores its token.
  const configBaseline = `[credential]\n\thelper = store --file=${ambientStore}\n`;
  await writeFile(config, configBaseline);
  await writeFile(systemConfig, '');
  return { home, config, configBaseline, ambientStore, ghConfig, env: {
    HOME: home, USERPROFILE: home, GH_CONFIG_DIR: ghConfig, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_SYSTEM: systemConfig,
    GIT_CONFIG_NOSYSTEM: '1', GH_TOKEN: '', GITHUB_TOKEN: '', GH_HOST: '',
    ...github.env, GH_PROMPT_DISABLED: '1',
    GIT_TERMINAL_PROMPT: '0', GH_NO_UPDATE_NOTIFIER: '1', GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
  } };
}

async function native(command: string, args: string[], env: EnvOverrides) {
  return new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    child.once('error', reject);
    child.once('close', code => resolve({ code, output }));
  });
}

it('TS.E.githubCredential characterizes installed real gh against the external HTTPS boundary', async () => {
  const directory = run.testDir(`github-native-${randomUUID()}`);
  const github = await startGithubCliBoundary();
  try {
    const isolated = await isolatedNativeEnvironment(directory, github);
    const token = `github_pat_TEST_ONLY_${randomUUID()}`;
    const version = await native('gh', ['--version'], isolated.env);
    expect(version.code).toBe(0);
    expect(version.output).toMatch(/^gh version /);
    const status = await native('gh', ['auth', 'status', '--hostname', 'github.com'], { ...isolated.env, GH_TOKEN: token });
    // Preserve the native response before interpreting a downstream failure;
    // constructed tokens are still redacted from this diagnostic artifact.
    await writeFile(join(directory, 'native-gh-status.txt'), status.output.replaceAll(token, '[REDACTED]'));
    expect(status.code, status.output.replaceAll(token, '[REDACTED]')).toBe(0);
    // gh 2.102.0 sends GitHub's `token` authorization scheme. The shared
    // recorder strips Bearer only, so this fingerprints the full token header.
    expect(github.entries().some(request => request.authorizationFingerprint === fingerprint(`token ${token}`))).toBe(true);
    expect(await readdir(isolated.ghConfig)).toEqual([]);
    expect(await readFile(isolated.config, 'utf8')).toBe(isolated.configBaseline);
  } finally { await github.stop(); }
});

type ExpoAsset = { uri: string; localUri: string | null; downloaded: boolean };
type ExpoAssetPort = {
  fromModule(source: number | string | Readonly<{ uri: string; width: number; height: number }>): ExpoAsset;
  fromURI(uri: string): ExpoAsset;
};
type ExpoFilePort = Readonly<{ write(content: Uint8Array): void; delete(): void }>;

describe('Team setup E: GitHub credential process admission', () => {
  const directory = run.testDir(`github-composed-${randomUUID()}`);
  let fixture: TeamSetupFFixture | undefined;
  let postgres: Awaited<ReturnType<typeof startDatabaseWorkbenchPostgres>> | undefined;
  let github: Awaited<ReturnType<typeof startGithubCliBoundary>> | undefined;
  let stopAppGithubHttp: (() => Promise<void>) | undefined;
  let account: Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;
  let machine: Awaited<ReturnType<TeamSetupFFixture['enrollDaemon']>>;
  let ui: Awaited<ReturnType<typeof connectUiActionClient>> | undefined;
  const extraUis: Array<Awaited<ReturnType<typeof connectUiActionClient>>> = [];
  let restoreTaskPackage: (() => void) | undefined;
  let restoreTaskConfirmation: (() => void) | undefined;
  let taskIssue = { ...GITHUB_ISSUE_RESPONSE, repository_url: 'https://api.github.com/repos/octo-org/example-app',
    title: 'Before', state: 'open', state_reason: null as string | null };
  let isolated: Awaited<ReturnType<typeof isolatedNativeEnvironment>>;
  const attestationPath = join(directory, 'native-attestations.jsonl');
  const nativeAgentLogPath = join(directory, 'native-agent.jsonl');

  beforeAll(async () => {
    restoreTaskConfirmation = installPersonTransientConfirmationBoundary();
    // Expo's own declarations replace Node's process and timer globals, so its modules cross as structural ports.
    const assetModule = 'expo-asset';
    const fileSystemModule = 'expo-file-system';
    const { Asset } = await import(assetModule) as { Asset: ExpoAssetPort };
    const { File } = await import(fileSystemModule) as { File: new (uri: string) => ExpoFilePort };
    const packaged = { artifacts: [] as unknown[], declarations: [] as unknown[], files: new Map<number, Uint8Array>(), reads: 0 };
    await prepareAuthenticationInventory(packaged, { manifest: TRIAGE_MANIFEST,
      target: TRIAGE_DATA_ACTION_EXECUTION_V1.account, projectPath: 'packages/plugins/triage',
      entryPath: 'packages/plugins/triage/src/accountRuntime.ts', packageName: '@happier-dev/plugins-triage' });
    const githubAuthentication = derivePluginAccountExecutionArtifactSlots(GITHUB_MANIFEST.contributes)
      .find(({ registrationRight }) => registrationRight.family === PLUGIN_CONTRIBUTION_FAMILY_V2.connectedAccountDescriptors
        && registrationRight.localId === service.localId)?.registrationRight.target;
    if (!githubAuthentication) throw new Error('GitHub Account runtime declaration missing');
    await prepareAuthenticationInventory(packaged, { manifest: GITHUB_MANIFEST, target: githubAuthentication,
      projectPath: 'packages/plugins/scm-github', entryPath: 'packages/plugins/scm-github/src/accountRuntime.ts',
      packageName: '@happier-dev/plugins-scm-github' });
    // The source-driven app substitutes only Metro's package/Expo asset IO;
    // the canonical compiler and Account registration consume real plugin bytes.
    const restoreArtifacts = installBundledPluginUiArtifactsForTests(packaged.artifacts as BundledPluginUiAppArtifactInventory);
    const restoreDeclarations = installBundledPluginUiDeclarationsForTests(packaged.declarations as readonly PluginHostBundledUiDeclaration[]);
    const localFiles = [...packaged.files].map(([id, bytes]) => {
      const file = new File(`file:///task-journey-${id}.js`);
      file.write(bytes);
      return file;
    });
    const originalAsset = Asset.fromModule;
    const assetBoundary = vi.spyOn(Asset, 'fromModule').mockImplementation(asset => {
      if (typeof asset !== 'number' || !packaged.files.has(asset)) return originalAsset(asset);
      const result = Asset.fromURI(`file:///task-journey-${asset}.js`);
      result.localUri = result.uri;
      result.downloaded = true;
      return result;
    });
    restoreTaskPackage = () => {
      assetBoundary.mockRestore();
      restoreDeclarations();
      restoreArtifacts();
      for (const file of localFiles) file.delete();
    };
    github = await startGithubCliBoundary({ responseForRequest: request => {
      const path = new URL(request.path, 'https://api.github.com').pathname;
      if (path === '/repos/octo-org/example-app') return { statusCode: 200, body: GITHUB_REPOSITORY_RESPONSE };
      if (path !== '/repos/octo-org/example-app/issues/7') return undefined;
      if (request.method === 'PATCH') taskIssue = { ...taskIssue, ...JSON.parse(request.body) };
      return { statusCode: 200, body: taskIssue };
    } });
    const appGithubHttp = await routeDeploymentProviderHttp({
      proxyUrl: github.url, caPath: github.caCertPath, hosts: ['api.github.com'],
    });
    const realFetch = globalThis.fetch;
    const appFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (new URL(request.url).hostname !== 'api.github.com') return realFetch(input, init);
      return appGithubHttp.fetch(request.url, {
        method: request.method,
        headers: Object.fromEntries(request.headers),
        body: request.body === null ? undefined : await request.arrayBuffer(),
        signal: request.signal,
      });
    });
    stopAppGithubHttp = async () => {
      appFetch.mockRestore();
      await appGithubHttp.stop();
    };
    isolated = await isolatedNativeEnvironment(directory, github);
    const provider = join(directory, 'claude-with-native-github.mjs');
    // This substitutes only the third-party Agent executable. gh and Git are
    // real child processes with the environment admitted by the real daemon.
    // Attest hashes/status, never credential-helper stdout or raw environment.
    await writeFile(provider, `import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
process.env.HAPPIER_E2E_FAKE_CLAUDE_LOG = ${JSON.stringify(nativeAgentLogPath)};
if (process.argv.includes('--output-format')) {
  const token = process.env.GH_TOKEN || '';
  const redact = value => String(value || '').split(token || '\\u0000').join('[REDACTED]');
  // Substitute external HTTPS at the real native child boundary. This overlay
  // contains no GH_TOKEN or GIT_CONFIG keys; their admitted values stay intact.
  const nativeEnvironment = { ...process.env, ...${JSON.stringify(github.env)} };
  const gh = spawnSync('gh', ['auth', 'status', '--hostname', 'github.com'], { env: nativeEnvironment, encoding: 'utf8' });
  const git = spawnSync('git', ['ls-remote', 'https://github.com/team-setup/fixture.git'], { env: nativeEnvironment, encoding: 'utf8' });
  appendFileSync(${JSON.stringify(attestationPath)}, JSON.stringify({
    sessionMcpContextFile: process.env.HAPPIER_SESSION_MCP_CONTEXT_FILE,
    tokenFingerprint: token ? 'sha256:' + createHash('sha256').update(token).digest('hex') : null,
    gh: { code: gh.status, output: redact(gh.stdout) + redact(gh.stderr) },
    git: { code: git.status, output: redact(git.stdout) + redact(git.stderr) },
  }) + '\\n');
}
await import(${JSON.stringify(pathToFileURL(fakeClaudeFixturePath()).href)});
`, { mode: 0o700 });
    postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
    fixture = await startTeamSetupFFixture({ testDir: directory, dbProvider: 'postgres',
      serverEnv: { DATABASE_URL: postgres.homeDatabaseUrl } });
    account = await fixture.createAccount('github-owner');
    await fixture.claimHomeOwner(account);
    machine = await fixture.enrollDaemon(account, { env: { ...isolated.env, NODE_OPTIONS: `${fixture.sourceOptions} ${github.env.NODE_OPTIONS}`, HAPPIER_CLAUDE_PATH: provider } });
    // P04: refusal and missing-feature outcomes count only after this actual
    // Action → PostgreSQL → daemon → Session admitted control succeeds.
    await fixture.assertKnownGoodSessionControl(account, machine);
  }, 0);

  // Each test connects after the shared UI device reset has run.
  beforeEach(async () => {
    ui = await connectUiPersonActionClient({ serverUrl: fixture!.actionServerApiUrl,
      addressAnchorUrl: fixture!.server.baseUrl, accountSecret: account.auth.accountSigningSeed });
    expect(ui!.serverId).toBe(fixture!.serverId);
    await waitFor(() => ui!.isAccountReady() && ui!.isMachineControlReady(machine.target.machineId), { timeoutMs: 60_000 });
  }, 0);

  afterEach(async () => {
    try { for (const client of extraUis.splice(0)) await client.close(); } finally {
      await ui?.close(); ui = undefined;
    }
  }, 0);

  afterAll(async () => {
    try { await fixture?.stop(); }
    finally {
      try { await stopAppGithubHttp?.(); } finally {
        try { await github?.stop(); } finally { try { await postgres?.stop(); } finally {
          try { restoreTaskPackage?.(); } finally { restoreTaskConfirmation?.(); }
        } }
      }
    }
  }, 0);

  async function importToken(token: string) {
    const ref = { service, accountId: randomUUID() };
    const metadata = { displayName: 'Constructed imported GitHub account', scopes: ['repo'],
      providerIdentity: { accountId: ref.accountId } };
    // The credential owner API imports constructed material without asking the
    // authentication UI to validate this deliberately non-real token upstream.
    const payload = projectQualifiedConnectedAccountCredentialPlaintextV1({ ref,
      authenticationModeId: 'fine-grained-pat', payload: { v: 1, values: { token } }, metadata, now: Date.now() });
    const writePolicy = await readEncryptedAccountWritePolicy({ baseUrl: fixture!.server.baseUrl, token: account.credentials.token });
    const content = sealQualifiedConnectedAccountContentEnvelope({ writePolicy, kind: 'credential', accountMode: 'e2ee',
      material: { type: 'dataKey', machineKey: account.auth.accountMachineKey,
        contentRoot: deriveAccountContentRootV2(account.auth.accountSigningSeed) }, payload, randomBytes });
    const mutation = QualifiedConnectedAccountCredentialMutationV4Schema.parse({ ref,
      authenticationModeId: 'fine-grained-pat', content, metadata, expectedCredentialRevision: null,
      directExportContract: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 });
    const response = await fetchJson<unknown>(`${fixture!.server.baseUrl}/v4/connect/qualified/credential`, {
      method: 'POST', headers: { Authorization: `Bearer ${account.credentials.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(mutation), timeoutMs: 20_000,
    });
    expect(response.status).toBe(200);
    QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse(response.data);
    // The authenticated health request must reach the constructed HTTPS peer
    // before a bound launch can be evidence about credential materialization.
    await waitFor(() => github!.entries().some(request => request.path === '/user'
      && request.authorizationFingerprint === fingerprint(token)), { timeoutMs: 60_000 });
    return ref;
  }

  type Account = Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;
  type Machine = Awaited<ReturnType<TeamSetupFFixture['enrollDaemon']>>;
  type Ui = Awaited<ReturnType<typeof connectUiActionClient>>;
  type LaunchSelection = ConnectedServiceBindingSelectionV2 | 'account-default';
  function spawnInput(selection?: LaunchSelection, targetMachine: Machine = machine) {
    return {
      executionTarget: targetMachine.target, directory: { kind: 'path' as const, path: targetMachine.workspaceDir },
      agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      ...(selection !== 'account-default' ? {
        connectedServices: { v: 2 as const, bindingsByServiceId: selection ? { [serviceKey]: selection } : {} },
      } : {}),
      terminal: { mode: 'plain' as const },
    };
  }
  async function admit(selection?: LaunchSelection, scope: { account: Account; machine: Machine } = {
    account, machine,
  }) {
    const before = await readFile(attestationPath, 'utf8').catch(() => '');
    const result = await scope.account.execute('session.spawn_new', spawnInput(selection, scope.machine));
    if (!result.ok) throw new Error(`Bound GitHub Session refused (${result.errorCode})`);
    const created = SessionSpawnNewActionResultV1Schema.parse(result.result);
    expect(created.type).toBe('success');
    if (created.type !== 'success') throw new Error(`Bound GitHub Session unsettled (${created.type})`);
    const sent = await scope.account.execute('session.message.send', {
      sessionId: created.sessionId, message: 'Verify the admitted GitHub process.', reply: 'none',
    });
    if (!sent.ok) throw new Error(`GitHub Agent turn refused (${sent.errorCode})`);
    expect(['accepted', 'alreadyAccepted']).toContain(SessionMessageSendResultV1Schema.parse(sent.result).status);
    await fixture!.assertSessionAgentOutput(scope.account, created.sessionId);
    let contents = '';
    await waitFor(async () => { contents = await readFile(attestationPath, 'utf8').catch(() => '');
      return contents.length > before.length; }, { timeoutMs: 60_000, context: 'native GitHub Agent process attestation' });
    const rows = contents.slice(before.length).trim().split('\n');
    const observed = JSON.parse(rows[0]!) as {
      sessionMcpContextFile?: string; tokenFingerprint: string | null;
      gh: { code: number | null; output: string }; git: { code: number | null; output: string };
    };
    return { sessionId: created.sessionId, observed, metadata: await scope.account.readSessionMetadata(created.sessionId) };
  }

  async function readTranscript(sessionId: string, client = ui!) {
    const transcript = await client.executeConfirmed('session.transcript.get', { sessionId,
      includeTools: true, includeEvents: true, includeMeta: true, includeRaw: true, maxCharsPerMessage: null },
    { surface: 'ui', authority: 'present_user', serverId: client.serverId, actionCaller: { kind: 'host' }, defaultSessionId: sessionId });
    expect(transcript.ok).toBe(true);
    expect(JSON.stringify(transcript)).toContain('Verify the admitted GitHub process.');
    return transcript;
  }

  async function assertSessionSetup(session: Awaited<ReturnType<typeof admit>>, token: string,
    scope: { account: Account; machine: Machine; ui: Ui } = { account, machine, ui: ui! }) {
    const { machine, ui } = scope;
    const requestOffset = github!.entries().length;
    if (!session.observed.sessionMcpContextFile) throw new Error('Admitted provider did not receive Session Action transport custody');
    const context = { surface: 'ui' as const, authority: 'present_user' as const,
      serverId: ui!.serverId, actionCaller: { kind: 'host' as const } };
    const git = await native('git', ['init', '--quiet', machine.workspaceDir], isolated.env);
    expect(git.code).toBe(0);
    await mkdir(join(machine.workspaceDir, '.happier'), { recursive: true });
    const setupCommand = [
      '[ -n "$GH_TOKEN" ] || { printf MISSING_GH_TOKEN > github-setup-result; exit 71; }',
      'gh auth status --hostname github.com || { printf GH_AUTH_FAILED > github-setup-result; exit 72; }',
      'git ls-remote https://github.com/team-setup/fixture.git || { printf GIT_AUTH_FAILED > github-setup-result; exit 73; }',
      'printf TEAM_GH_SETUP_OK > github-setup-result',
    ].join('\n');
    const setupMarkerPath = join(machine.workspaceDir, 'github-setup-result');
    await writeFile(join(machine.workspaceDir, '.happier/project.json'), JSON.stringify({ version: 1,
      workspace: { setup: [{ kind: 'command', command: setupCommand }] } }));
    const openedResult = await ui!.executeConfirmed('projects.open', { ...machine.target,
      source: { kind: 'folder', path: machine.workspaceDir }, materialization: { kind: 'attach' } }, context);
    if (!openedResult.ok) throw new Error(`GitHub setup Project open refused (${openedResult.errorCode})`);
    const opened = OpenProjectResultV1Schema.parse(openedResult.result);
    if (opened.kind !== 'opened') throw new Error(`GitHub setup Project not opened (${opened.kind})`);
    const nativeReceipt = await fixture!.executeSessionMcpAction(scope.account, {
      sessionId: session.sessionId, logPath: nativeAgentLogPath,
    }, PROJECT_PREPARE_ACTION_ID_V1, { workspace: opened.workspace, phase: 'setup' }, { waitForTerminal: false });
    if (!nativeReceipt.ok) throw new Error(`Native GitHub setup request refused (${nativeReceipt.errorCode})`);
    ActionApprovalRequestCreatedResultSchema.parse(nativeReceipt.result);
    const response = await consumeDeferredCliApprovalResult(nativeReceipt, {
      execute: scope.account.execute,
      token: scope.account.credentials.token,
      serverHttpBaseUrl: fixture!.actionServerApiUrl,
      onApprovalRequested: async (artifactId, signal) => {
        const read = await ui.execute('approval.request.get', { artifactId }, { ...context, signal });
        if (!read.ok) throw new Error(`Native GitHub setup approval read refused (${read.errorCode})`);
        const { request } = ApprovalRequestGetResultV1Schema.parse(read.result);
        if (!('actionArgs' in request)) throw new Error('Native GitHub setup approval omitted its Action input');
        const { expectedEffectDigest } = ProjectPrepareInputV1Schema.parse(request.actionArgs);
        expect(request).toMatchObject({
          status: 'open',
          actionId: PROJECT_PREPARE_ACTION_ID_V1,
          actionArgs: { workspace: opened.workspace, phase: 'setup', consentScope: 'thisTime' },
          preview: { setupReview: {
            reviewedEffectDigest: expectedEffectDigest,
            reviewedEffect: { commands: [{ kind: 'command', command: setupCommand }] },
          } },
        });
        await expect(readFile(setupMarkerPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
        return ui.executeConfirmed('approval.request.decide', { artifactId, decision: 'approve' }, { ...context, signal });
      },
    });
    if (!response.ok) throw new Error(`Native GitHub setup refused (${response.errorCode})`);
    const accepted = ProjectCommandActionOutputV1Schema.parse(response.result).operation;
    const result = await ui.execute('action.operations.get', { ...machine.target,
      operationId: accepted.operationId, waitForTerminal: true }, context);
    if (!result.ok) throw new Error(`GitHub setup observation refused (${result.errorCode})`);
    const found = ActionOperationGetV1ResponseSchema.parse(result.result);
    if (found.kind !== 'found') throw new Error('GitHub setup admitted operation not found');
    const snapshot = found.operation;
    const requests = github!.entries().slice(requestOffset);
    const seenGitCredential = requests.some(request => request.authorizationFingerprint
      === fingerprint(`Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`));
    const setupMarker = await readFile(setupMarkerPath, 'utf8').catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    });
    expect(snapshot.state, JSON.stringify({ errorCode: snapshot.error?.errorCode, setupMarker,
      requests: requests.length, seenGitCredential }))
      .toBe('succeeded');
    expect(JSON.stringify(snapshot)).not.toContain(token);
    expect(setupMarker).toBe('TEAM_GH_SETUP_OK');
    expect(seenGitCredential).toBe(true);
  }

  async function assertAssociatedTerminal(sessionId: string, token: string,
    scope: { machine: Machine; ui: Ui } = { machine, ui: ui! }) {
    const { machine, ui } = scope;
    const requestOffset = github!.entries().length;
    const context = { surface: 'ui' as const, authority: 'present_user' as const,
      serverId: ui!.serverId, actionCaller: { kind: 'host' as const } };
    const opened = await ui!.executeConfirmed('machines.terminal.open', { ...machine.target, sessionId,
      cwd: machine.workspaceDir, terminalKey: `github-bound-${randomUUID()}`,
      launch: { kind: 'shell_command', command: 'gh auth status --hostname github.com && git ls-remote https://github.com/team-setup/fixture.git && printf "TEAM_GH_TERMINAL_OK\\n"; exit $?' },
    }, context);
    if (!opened.ok) throw new Error(`Associated GitHub terminal refused (${opened.errorCode})`);
    const terminal = DaemonTerminalEnsureResponseSchema.parse(opened.result);
    if (!terminal.ok) throw new Error(`Associated GitHub terminal unavailable (${terminal.errorCode})`);
    let byteOffset = 0;
    let controlCursor: number | undefined;
    let output = '';
    let exitCode: number | null | undefined;
    await waitFor(async () => {
      const read = await ui!.execute('machines.terminal.read', { ...machine.target,
        terminalId: terminal.terminalId, byteOffset, controlCursor, holdForOutput: true }, context);
      if (!read.ok) throw new Error(`Associated GitHub terminal read refused (${read.errorCode})`);
      const stream = TerminalStreamReadResponseSchema.parse(read.result);
      if (!stream.ok) throw new Error(`Associated GitHub terminal stream refused (${stream.code})`);
      for (const frame of stream.frames) {
        if (frame.t === 'bytes') output += Buffer.from(decodeTerminalStreamBytesFrame(frame)).toString('utf8');
        if (frame.t === 'exit') exitCode = frame.exitCode;
      }
      byteOffset = stream.nextByteOffset;
      controlCursor = stream.nextControlCursor;
      return stream.done;
    }, { timeoutMs: 60_000 });
    await writeFile(join(directory, 'associated-terminal-native.txt'), output.replaceAll(token, '[REDACTED]'));
    expect(exitCode, output.replaceAll(token, '[REDACTED]')).toBe(0);
    expect(output).toContain('TEAM_GH_TERMINAL_OK');
    expect(output).not.toContain(token);
    expect(github!.entries().slice(requestOffset).some(request => request.authorizationFingerprint
      === fingerprint(`Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`))).toBe(true);
  }

  it('TS.E.githubCredential uses the saved Account CLI purpose on the next admission and leaves native isolated', async () => {
    await ui!.waitForPluginAccountAvailability();
    const selectCliAccount = async (ref: Awaited<ReturnType<typeof importToken>>) => {
      await ui!.waitForConnectedAccountProfile(ref);
      const chosen = await ui!.executeConfirmed('connectedServices.purposes.default.set', {
        purpose: { consumer: { pluginId: service.pluginId, localId: 'gh' }, purpose: 'github.cli' },
        target: { kind: 'account', account: ref },
      }, { surface: 'ui', authority: 'present_user', serverId: ui!.serverId, actionCaller: { kind: 'host' } });
      expect(chosen, chosen.ok ? undefined : chosen.errorCode).toMatchObject({ ok: true, result: { applied: true } });
    };
    const firstToken = `github_pat_TEST_ONLY_FIRST_${randomUUID()}`;
    const secondToken = `github_pat_TEST_ONLY_SECOND_${randomUUID()}`;
    const firstAccount = await importToken(firstToken);
    await selectCliAccount(firstAccount);
    const first = await admit('account-default');
    expect(first.observed.tokenFingerprint).toBe(fingerprint(firstToken));
    expect(first.observed.gh, first.observed.gh.output).toMatchObject({ code: 0 });
    expect(first.observed.gh.output).toContain('team-setup-fixture');
    expect(first.observed.git, first.observed.git.output).toMatchObject({ code: 0 });
    expect(github!.entries().some(request => request.path.startsWith('/team-setup/fixture.git/info/refs')
      && request.authorizationFingerprint === fingerprint(`Basic ${Buffer.from(`x-access-token:${firstToken}`).toString('base64')}`))).toBe(true);
    await assertAssociatedTerminal(first.sessionId, firstToken);
    await assertSessionSetup(first, firstToken);
    const secondAccount = await importToken(secondToken);
    await selectCliAccount(secondAccount);
    const second = await admit('account-default');
    expect(second.observed).toMatchObject({ tokenFingerprint: fingerprint(secondToken), gh: { code: 0 }, git: { code: 0 } });
    // A new Session admission cannot replace an existing Session's associated
    // process selection. Both native gh and Git still use the first binding.
    await assertAssociatedTerminal(first.sessionId, firstToken);
    const unbound = await admit({ source: 'native' });
    expect(unbound.observed.tokenFingerprint).toBeNull();
    expect(unbound.observed.gh.code).not.toBe(0);
    expect(await readdir(isolated.ghConfig)).toEqual([]);
    expect(await readFile(isolated.config, 'utf8')).toBe(isolated.configBaseline);
    expect(await readFile(isolated.ambientStore, 'utf8').catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    })).toBeNull();
    const shared = JSON.stringify([first.metadata, second.metadata, unbound.metadata,
      await readTranscript(first.sessionId), await readTranscript(second.sessionId), await readTranscript(unbound.sessionId)]);
    const logs = (await Promise.all([machine.daemon.proc.stdoutPath, machine.daemon.proc.stderrPath,
      ...(machine.daemon.state.daemonLogPath ? [machine.daemon.state.daemonLogPath] : []),
    ].map(path => readFile(path, 'utf8')))).join('\n');
    for (const token of [firstToken, secondToken]) {
      expect(shared).not.toContain(token);
      expect(logs).not.toContain(token);
      expect(await readFile(attestationPath, 'utf8')).not.toContain(token);
      expect(await readFile(isolated.config, 'utf8')).not.toContain(token);
    }
  });

  it('TH.J6 keeps reviewed Task Action refusals typed', async () => {
    const connected = await importToken(`github_pat_TEST_ONLY_TASK_${randomUUID()}`);
    const source = { pluginId: service.pluginId, localId: 'github-forge' };
    const taskContext = {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: ui!.serverId,
      executionRunTargetMachineId: machine.target.machineId,
    } satisfies NonNullable<Parameters<NonNullable<typeof ui>['execute']>[2]>;
    await ui!.waitForPluginAccountAvailability();
    const configured = await ui!.executeConfirmed('action.invoke', { action: TRIAGE_SOURCES_ADMINISTER_ACTION_REF_V1,
      input: { v: 1, kind: 'create', source, draft: { v: 1, localInstanceKey: 'github.com', keyStability: 'stable',
        binding: { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: connected },
        configuration: { v: 1, token: encodeGithubTriageConfiguration({ v: 1,
          scope: { kind: 'repository', repositoryKey: 'octo-org/example-app' } }) },
        locator: { v: 1, displayLabel: 'Typed Task journey' } } } }, taskContext);
    if (!configured.ok) throw new Error(`Task source configuration refused: ${JSON.stringify(configured)}`);
    const configuration = TriageSourceAdministrationActionResultV1Schema.parse(configured.result);
    if (!('sourceInstanceId' in configuration)) throw new Error(`Task source was not configured: ${JSON.stringify(configuration)}`);
    const address = { v: 1, sourceInstanceId: configuration.sourceInstanceId,
      entryRef: { source, kindId: 'issue', collisionScope: `github:${GITHUB_REPOSITORY_RESPONSE.id}`, entryId: '7' },
      lastKnownLocator: { v: 1, routingToken: 'octo-org/example-app' } };
    // The Task source's live UI current-intent owner presents its exact review.
    const taskControl = await ui!.execute('action.invoke', {
      action: { pluginId: 'happier.triage', localId: TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1 },
      input: { ...address, fields: { title: 'Changed through the real Task Action' } } }, taskContext);
    if (!taskControl.ok) throw new Error(`Task write control refused: ${JSON.stringify(taskControl)}`);
    const taskControlResult = TriageTaskWriteResultV1Schema.parse(taskControl.result);
    expect(taskControlResult, JSON.stringify(taskControl.result)).toMatchObject({ kind: 'applied',
      observation: { kind: 'present', snapshot: { title: 'Changed through the real Task Action' } } });
    expect(github!.entries()).toEqual(expect.arrayContaining([
      expect.objectContaining({ method: 'PATCH', path: '/repos/octo-org/example-app/issues/7' }),
    ]));
    taskIssue = { ...taskIssue, state: 'closed', state_reason: 'completed' };
    const beforeRefusal = github!.entries().length;
    const taskRefusal = await ui!.execute('action.invoke', {
      action: { pluginId: 'happier.triage', localId: TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1 },
      input: { ...address, transitionId: 'not_planned', fieldValues: [] } }, taskContext);
    expect(taskRefusal, JSON.stringify(taskRefusal)).toMatchObject({ ok: true, result: { kind: 'refused', reason: 'state_changed' } });
    expect(github!.entries().slice(beforeRefusal).filter(request => request.method !== 'GET')).toEqual([]);
  });

  async function prepareTeamGithubCredential() {
    const token = `github_pat_TEST_ONLY_TEAM_${randomUUID()}`;
    const connected = await importToken(token);
    const ownerId = await fetchAccountId(fixture!.server.baseUrl, account.credentials.token);
    const personal = await admit({ source: 'connected', selection: 'profile', profileId: connected.accountId });
    expect(personal.observed, JSON.stringify({ gh: personal.observed.gh, git: personal.observed.git }))
      .toMatchObject({ tokenFingerprint: fingerprint(token), gh: { code: 0 }, git: { code: 0 } });
    expect(personal.observed.gh.output).toContain('team-setup-fixture');
    const createdTeam = await account.execute('teams.create', { v: 1, name: 'GitHub CLI acceptance',
      initialOwnerAccountId: ownerId, requestKey: randomUUID() });
    if (!createdTeam.ok) throw new Error(`GitHub Team creation refused (${createdTeam.errorCode})`);
    const teamId = TeamCreationResultV1Schema.parse(createdTeam.result).id;
    const member = await fixture!.createAccount('github-member');
    const memberId = await fetchAccountId(fixture!.server.baseUrl, member.credentials.token);
    const joined = await account.execute('teams.members.add', { v: 1, teamId, accountId: memberId,
      role: 'member', historyAccess: 'all_existing' }, { presentUserConfirmation: { actionId: 'teams.members.add' } });
    if (!joined.ok) throw new Error(`GitHub Team admission refused (${joined.errorCode})`);
    expect(TeamMembershipAdmissionV1Schema.parse(joined.result)).toMatchObject({
      teamId, accountId: memberId, role: 'member', status: 'active',
    });
    const recipientMachine = await fixture!.enrollDaemon(member, { env: { ...isolated.env, NODE_OPTIONS: `${fixture!.sourceOptions} ${github!.env.NODE_OPTIONS}`,
      HAPPIER_CLAUDE_PATH: join(directory, 'claude-with-native-github.mjs') } });
    await fixture!.assertKnownGoodSessionControl(member, recipientMachine);
    const sources = await account.execute('teams.credentials.sources.list', { teamId });
    if (!sources.ok) throw new Error(`GitHub source discovery refused (${sources.errorCode})`);
    const candidate = TeamCredentialSourceCandidateListOutputV1Schema.parse(sources.result).candidates.find(row =>
      row.source.kind === 'connected_account' && row.source.target.account.accountId === connected.accountId);
    expect(candidate).toBeDefined();
    if (!candidate) throw new Error('Imported GitHub account absent from source owner projection');
    const resourceId = randomUUID();
    const shared = await account.execute('teams.credentials.create', { teamId, resourceId, displayName: 'Team GitHub CLI fixture',
      source: candidate.source, deliveryPolicy: { preferredAllowedModes: ['direct', 'brokered'] },
      sessionUsePolicy: 'personal_allowed', brokerPlacement: { kind: 'machine', machineId: machine.target.machineId },
      requestPolicy: null, allMembersAllowedRoutes: ['direct', 'brokered'], groupGrants: [], memberGrants: [], usageLimits: [],
    }, { presentUserConfirmation: { actionId: 'teams.credentials.create' } });
    if (!shared.ok) throw new Error(`GitHub Team share refused (${shared.errorCode})`);
    TeamCredentialCreateActionOutputV1Schema.parse(shared.result);
    let selection: ConnectedServiceBindingSelectionV2 | undefined;
    await waitFor(async () => {
      const listed = await member.execute('teams.credentials.entitled.list', { teamId, resourceId,
        executionMachineId: recipientMachine.target.machineId });
      if (!listed.ok) throw new Error(`Team GitHub material discovery refused (${listed.errorCode})`);
      const row = TeamCredentialResourceEntitledPageV1Schema.parse(listed.result).resources.find(resource => resource.id === resourceId);
      selection = row?.connectedServiceSelections.find(value => value.deliveryMode === 'direct');
      return row?.directMaterialState === 'current' && selection !== undefined;
    }, { timeoutMs: 60_000, failFast: true, context: 'direct Team GitHub material delivery' });
    if (!selection) throw new Error('Direct GitHub selection was not produced');
    await ui!.close();
    ui = undefined;
    const recipientUi = await connectUiActionClient({ serverUrl: fixture!.server.baseUrl, credentials: member.uiCredentials });
    extraUis.push(recipientUi);
    await waitFor(() => recipientUi.isAccountReady() && recipientUi.isMachineActive(recipientMachine.target.machineId), { timeoutMs: 60_000 });
    const direct = await admit(selection, { account: member, machine: recipientMachine });
    return { token, member, recipientMachine, recipientUi, direct, resourceId, sources, shared };
  }

  it('TH.J6 keeps child selection and native custody refusals typed', async () => {
    const { member, direct } = await prepareTeamGithubCredential();
    if (!direct.observed.sessionMcpContextFile) throw new Error('Direct Team Session omitted its native Action context');
    const child = { sessionId: direct.sessionId, intent: 'delegate',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions: 'Confirm the explicit child selection reaches the Agent.',
      permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' };
    const nativeSession = { sessionId: direct.sessionId, logPath: nativeAgentLogPath };
    const control = await fixture!.executeSessionMcpAction(member, nativeSession, 'execution.run.start',
      { ...child, childSelection: 'agentDefault' });
    if (!control.ok) throw new Error(`Native child control refused (${control.errorCode})`);
    const controlRun = ExecutionRunStartResponseSchema.parse(control.result);
    const readRunIds = async () => {
      const listed = await member.execute('execution.run.list', { sessionId: direct.sessionId });
      if (!listed.ok) throw new Error(`Child Run inventory refused: ${JSON.stringify(listed)}`);
      return ExecutionRunListResponseSchema.parse(listed.result).runs.map(run => run.runId).sort();
    };
    const runsBeforeRefusal = await readRunIds();
    expect(runsBeforeRefusal).toContain(controlRun.runId);
    const startsWithoutChildChoice = [
      child,
      { ...child, modelSelection: { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'default' } },
    ];
    for (const start of startsWithoutChildChoice) {
      const refusal = await fixture!.executeSessionMcpAction(member, nativeSession, 'execution.run.start', start);
      expect(refusal).toMatchObject({ ok: false,
        errorCode: 'execution_run_child_choice_required', details: {
          executionRunStart: { runCreation: 'noRunCreated' }, childChoice: { parentRouteCompatibility: 'incompatible' },
        },
      });
    }
    expect(await readRunIds(), 'A custody refusal must create no child Run').toEqual(runsBeforeRefusal);
  });

  it('TS.E.githubCredential uses a direct Team credential and refuses broker-only native launch', async () => {
    const { token, member, recipientMachine, recipientUi, direct, resourceId, sources, shared } =
      await prepareTeamGithubCredential();
    await assertAssociatedTerminal(direct.sessionId, token, { machine: recipientMachine, ui: recipientUi });
    expect(direct.observed).toMatchObject({ tokenFingerprint: fingerprint(token), gh: { code: 0 }, git: { code: 0 } });
    const before = await readFile(attestationPath, 'utf8');
    const brokered = await member.execute('session.spawn_new', spawnInput({ source: 'team_resource', resourceId,
      deliveryMode: 'brokered' }, recipientMachine));
    expect(brokered).toMatchObject({ ok: false, errorCode: 'spawn_failed', details: {
      type: 'error', code: 'spawn_failed',
      launchError: { kind: 'launch_error', code: 'github_cli_team_brokered_unavailable' },
    } });
    expect(await readFile(attestationPath, 'utf8')).toBe(before);
    expect(JSON.stringify([sources, shared, brokered, direct.metadata,
      await readTranscript(direct.sessionId, recipientUi)])).not.toContain(token);
    expect(await readdir(isolated.ghConfig)).toEqual([]);
    expect(await readFile(isolated.config, 'utf8')).toBe(isolated.configBaseline);
    expect(await readFile(isolated.ambientStore, 'utf8').catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    })).toBeNull();
    await assertSessionSetup(direct, token, { account: member, machine: recipientMachine, ui: recipientUi });
    for (const path of [recipientMachine.daemon.proc.stdoutPath, recipientMachine.daemon.proc.stderrPath,
      ...(recipientMachine.daemon.state.daemonLogPath ? [recipientMachine.daemon.state.daemonLogPath] : [])]) {
      expect(await readFile(path, 'utf8')).not.toContain(token);
    }
  });
});
