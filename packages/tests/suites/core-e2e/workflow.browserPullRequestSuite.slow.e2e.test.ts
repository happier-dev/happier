import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import {
  connectUiTriageActionClient,
  prepareUiTriageActionPluginsForTest,
} from '@happier-tests/ui-action-client';
import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { updateAccountSettingsV2WithRetry } from '../../../../apps/cli/src/settings/accountSettings/updateAccountSettingsV2WithRetry';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions';
import { WorkflowEventsListOutputV1Schema } from '@happier-dev/protocol/actions/specs/workflowEvents';
import { PluginEventAutomationSetupResultV1Schema } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { ConnectedAccountAttemptResponseSchema } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { WorkflowInvocationListResultV1Schema, WorkflowRepositoryDefinitionGetResultV1Schema, WorkflowRepositoryDefinitionUpdateResultV1Schema, WorkflowRunGetResultV1Schema, WorkflowRunListResultV1Schema, WorkflowRunWaitResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { serializeWorkflowDocumentYamlV1 } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import { WorkflowTriggerAddRequestV1Schema, WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { startGitSmartHttpFixture } from '../../../../apps/cli/src/testkit/scm/gitSmartHttpFixture';
import { GITHUB_AUTOMATION_EVENT_LOCAL_IDS } from '../../../plugins/scm-github/src/githubAutomationEvents';
import { GITHUB_CONNECTED_ACCOUNT_PURPOSE, GITHUB_CONNECTED_ACCOUNT_SERVICE, GITHUB_PLUGIN_ID } from '../../../plugins/scm-github/src/observations/githubProviderContracts';
import { capturedRepositoryPullRequestEvent, capturedRepositoryPullRequestMergedEvent } from '../../../plugins/scm-github/src/observations/testkit/githubRepositoryPullRequestEvent.fixture';
import { GITHUB_PULL_REQUEST_RESPONSE, GITHUB_REPOSITORY_RESPONSE } from '../../../plugins/scm-github/src/triage/__fixtures__/githubResponses';
import { GITHUB_TRIAGE_ACTION_IDS_V1, GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 } from '../../../plugins/scm-github/src/triage/contribution';
import { TriageListInstancesResultV1Schema, TriageSourceAdministrationActionResultV1Schema, TRIAGE_SOURCES_ADMINISTER_ACTION_REF_V1 } from '@happier-dev/triage-protocol/v1';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { repoRootDir } from '../../src/testkit/paths';
import { shouldUseCliSourceEntrypoint } from '../../src/testkit/process/cliLaunchSpec';
import { startConnectedAccountTlsRecordingProxy, writeConnectedAccountTlsProxyPreload, type ConnectedAccountTlsResponse } from '../../src/testkit/providers/connectedAccountTlsRecordingProxy';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';
import { prepareCliForGlobalSetup } from '../../src/testkit/vitest/prepareCliForGlobalSetup';

import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { startLedgerApp } from '../../src/testkit/ledgerApp';
const run = createRunDirs({ runLabel: 'pull-request-suite-polling' });
const name = 'octo-org/example-app';
const origin = 'https://github.com';
const cloneUrl = `${origin}/${name}.git`;
const apiPrefix = `/repos/${name}`;
const hosts = ['api.github.com', 'github.com', 'uploads.github.com'];
const token = 'github_pat_isolated_prs_fixture';
const tokenFingerprint = 'sha256:' + createHash('sha256').update(token).digest('hex');
const owner = { id: 72, login: 'prs-requester', name: 'PRS requester', type: 'User' };
const suitePath = '.happier/workflows/pr-check.yaml';
const testPath = '.happier/workflows/test-disk.yaml';
const workflow = `repo:${suitePath}`;
const features = {
  HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
};

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {
  cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0' },
}).trim();

function result(label: string, answer: ActionExecuteResult) {
  if (!answer.ok) throw new Error(`${label}: ${answer.errorCode} ${JSON.stringify({ details: answer.details, cause: answer.failureCause })}`);
  return answer.result;
}

async function githubPlugin() {
  const [manifest, runtime, pkg] = await Promise.all([
    import('../../../plugins/scm-github/src/manifest'), import('../../../plugins/scm-github/src/accountRuntime'),
    import('../../../plugins/scm-github/package.json'),
  ]);
  return { packageName: pkg.default.name, manifest: manifest.PLUGIN_MANIFEST, activate: runtime.activate };
}

beforeAll(async () => prepareUiTriageActionPluginsForTest([await githubPlugin()]));

const literals = (input: Record<string, unknown>) => Object.fromEntries(
  Object.entries(input).map(([name, value]) => [name, { kind: 'literal', value }]));
const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;

async function startRepository(testDir: string, browserUrl: string) {
  const checkout = join(testDir, 'checkout');
  await mkdir(join(checkout, '.happier/workflows'), { recursive: true });
  git(checkout, 'init', '-b', 'main');
  git(checkout, 'config', 'user.name', 'PRS fixture');
  git(checkout, 'config', 'user.email', 'prs@example.test');
  const writeSuite = async (label: string, testBlockId = 'check') => writeFile(join(checkout, suitePath), await serializeWorkflowDocumentYamlV1({
    kind: 'happier.workflow', version: 1, title: label, definition: { version: 1, purpose: 'suite', inputs: [], defaults: { agentTarget }, pullRequests: { comment: 'always' }, blocks: [
      { kind: 'workflow', id: testBlockId, workflowRef: `repo:${testPath}`, input: {} },
    ] },
  }));
  const writeTest = async (code: string) => writeFile(join(checkout, testPath), await serializeWorkflowDocumentYamlV1({
    kind: 'happier.workflow', version: 1, title: 'Checks the checkout', definition: { version: 1, purpose: 'test', inputs: [], defaults: {},
      blocks: [
        { kind: 'action', id: 'open', actionId: 'browser.view.open', input: literals({ kind: 'openView', platform: 'web',
          engineOverride: 'managed', focus: false, target: { kind: 'externalUrl', targetId: 'ledger', url: browserUrl } }) },
        { kind: 'code', id: 'check-verdict', input: [], code },
      ] },
  }));
  await writeSuite('Pull request checks');
  await writeTest(`
    const { readFile } = await import('node:fs/promises');
    const verdict = (await readFile('verdict.txt', 'utf8')).trim();
    if (verdict !== 'green') throw new Error('Checkout is red: ' + verdict);
    return { outcome: 'continue' };
  `);
  async function commit(label: string) {
    git(checkout, 'add', '.');
    git(checkout, 'commit', '--allow-empty', '-m', label);
    return git(checkout, 'rev-parse', 'HEAD');
  }
  await writeFile(join(checkout, 'verdict.txt'), 'green\n');
  let base = await commit('Base test reads checkout');
  git(checkout, 'remote', 'add', 'origin', cloneUrl);
  const smart = await startGitSmartHttpFixture({ branch: 'main' });
  onTestFinished(smart.close);
  const bare = smart.bareRepositoryPath;
  const importRef = (source: string, target: string) => git(bare, 'fetch', checkout, `+${source}:${target}`);
  importRef('main', 'refs/heads/main');
  let head = base;
  let pullNumber = 1284;
  const pullNodeId = () => `PR_synthetic_prs${pullNumber}`;
  let state: 'open' | 'closed' = 'open';
  let mergeSha: string | null = null;
  let visible = false;
  let events: unknown[] = [];
  let nextId = 100;
  let polls = 0;
  const unexpected: string[] = [];
  const statuses = new Map<string, Record<string, unknown>[]>();
  const writes: Array<{ sha: string; state: unknown }> = [];
  let comment: { id: string; body: string } | undefined;
  const comments: Array<{ operation: string; id: string; body: string }> = [];
  const repo = { ...GITHUB_REPOSITORY_RESPONSE, full_name: name, name: name.split('/')[1], private: true,
    default_branch: 'main', html_url: `${origin}/${name}`, clone_url: cloneUrl };
  function pull() {
    return { ...GITHUB_PULL_REQUEST_RESPONSE, id: 12000 + pullNumber, node_id: pullNodeId(), number: pullNumber,
      user: owner, state, merged: mergeSha !== null, merge_commit_sha: mergeSha, author_association: 'MEMBER',
      title: 'Exercise the base test', html_url: `${origin}/${name}/pull/${pullNumber}`,
      head: { ...GITHUB_PULL_REQUEST_RESPONSE.head, ref: 'topic', sha: head, repo },
      base: { ...GITHUB_PULL_REQUEST_RESPONSE.base, ref: 'main', sha: base, repo },
      merged_at: mergeSha === null ? null : new Date().toISOString(),
      created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
  }
  function announce(action: string, at = head) {
    visible = true;
    const captured = action === 'merged' ? { ...capturedRepositoryPullRequestMergedEvent, public: false }
      : capturedRepositoryPullRequestEvent;
    const url = `https://api.github.com${apiPrefix}`;
    const repository = { id: repo.id, name: repo.name, url };
    events.unshift({ ...captured, id: String(nextId++), created_at: new Date().toISOString(),
      repo: { ...repository, name },
      payload: { action, number: pullNumber, pull_request: {
        id: 12000 + pullNumber, number: pullNumber, url: `${url}/pulls/${pullNumber}`,
        base: { ref: 'main', sha: base, repo: repository },
        head: { ref: 'topic', sha: at, repo: repository },
      } } });
  }
  async function push(value: string) {
    await writeFile(join(checkout, 'verdict.txt'), value + '\n');
    head = await commit(value);
    importRef(head, 'refs/heads/topic');
    git(bare, 'update-ref', `refs/pull/${pullNumber}/head`, head);
    return head;
  }
  const proxy = await startConnectedAccountTlsRecordingProxy({
    additionalDnsNames: hosts, pinnedHttpsHost: 'api.github.com',
    async responseForRequest(request, { rawBody }): Promise<ConnectedAccountTlsResponse> {
      const url = new URL(request.path, origin);
      const path = url.pathname;
      const method = request.method;
      const ok = (body: unknown, statusCode = 200) => ({ statusCode, body });
      const reject = (statusCode: number) => {
        unexpected.push(`${request.connectTarget} ${method} ${path} (${statusCode})`);
        return ok({ message: 'Unexpected PRS stand-in request' }, statusCode);
      };
      if (request.connectTarget === 'github.com:443' && path.startsWith(`/${name}.git/`)) {
        const suffix = path.slice(`/${name}.git`.length);
        if (!['/info/refs', '/git-upload-pack'].includes(suffix)) return reject(404);
        const response = await fetch(`${smart.url}${suffix}${url.search}`, { method, redirect: 'error',
          ...(method === 'POST' ? { headers: { 'content-type': 'application/x-git-upload-pack-request' },
            body: new Uint8Array(rawBody) } : {}) });
        return { statusCode: response.status, body: null, rawBody: Buffer.from(await response.arrayBuffer()),
          headers: { 'content-type': response.headers.get('content-type') ?? 'application/octet-stream' } };
      }
      if (request.connectTarget === 'github.com:443' && method === 'GET' && path.includes('/releases/')) {
        return ok({ message: 'No release assets in the PRS fixture' }, 404);
      }
      if (!hosts.includes(request.connectTarget.replace(/:443$/, ''))) return reject(403);
      if (request.authorizationFingerprint !== tokenFingerprint) return reject(401);
      if (path === '/user') return { ...ok(owner), headers: { 'x-oauth-scopes': 'repo' } };
      if (path === '/notifications') return ok([]);
      if (path === '/user/repos') return ok([repo]);
      if (path === '/search/repositories') return ok({ total_count: 1, items: [repo] });
      if (path === apiPrefix || path === `/repositories/${repo.id}`) return ok(repo);
      if (path === `${apiPrefix}/events`) {
        polls++;
        return { ...ok(events), headers: { 'x-poll-interval': '2', etag: `"prs-${nextId}"` } };
      }
      if (path === `${apiPrefix}/pulls`) return ok(visible && state === 'open' ? [pull()] : []);
      if (path === `${apiPrefix}/pulls/${pullNumber}`) return ok(pull());
      if (path === `${apiPrefix}/pulls/${pullNumber}/files`) return ok([]);
      if (path.startsWith(`${apiPrefix}/compare/`)) return ok({ base_commit: { sha: base }, merge_base_commit: { sha: base }, files: [] });
      const status = /^\/repos\/octo-org\/example-app\/(?:statuses\/([0-9a-f]{40})|commits\/([0-9a-f]{40})\/statuses)$/.exec(path);
      if (status) {
        const sha = status[1] ?? status[2]!;
        if (method === 'GET') return ok(statuses.get(sha) ?? []);
        const body = JSON.parse(request.body);
        const posted = { id: writes.length + 1, ...body };
        writes.push({ sha, state: body.state });
        statuses.set(sha, [posted, ...statuses.get(sha) ?? []]);
        return ok(posted, 201);
      }
      if (path.startsWith(`${apiPrefix}/commits/`) || path.startsWith(`${apiPrefix}/git/commits/`)) {
        try {
          const sha = git(checkout, 'rev-parse', path.split('/').at(-1)!);
          return ok({ sha, commit: { message: git(checkout, 'log', '-1', '--format=%s', sha) },
            parents: git(checkout, 'show', '-s', '--format=%P', sha).split(' ').filter(Boolean).map(sha => ({ sha })) });
        } catch { return ok({ message: 'No such commit' }, 404); }
      }
      if (path.startsWith(`${apiPrefix}/contents/`)) {
        const filename = decodeURIComponent(path.slice(`${apiPrefix}/contents/`.length));
        try {
          const content = Buffer.from(git(checkout, 'show', `${url.searchParams.get('ref') ?? 'main'}:${filename}`));
          return ok({ type: 'file', name: filename.split('/').at(-1), path: filename, encoding: 'base64',
            size: content.length, content: content.toString('base64') });
        } catch { return ok({ message: 'No such file' }, 404); }
      }
      if (path === `${apiPrefix}/issues/${pullNumber}/comments`) {
        return ok(comment ? [{ id: 1, node_id: comment.id, body: comment.body, user: owner }] : []);
      }
      if (path === '/graphql' && method === 'POST') {
        const { query, variables } = JSON.parse(request.body);
        if (query.includes('query GithubEditableComment')) return ok({ data: { node: comment ? {
          ...comment, __typename: 'IssueComment', viewerDidAuthor: true, pullRequest: { number: pullNumber },
          repository: { databaseId: repo.id, name: repo.name, owner: { login: name.split('/')[0] } },
        } : null } });
        if (query.includes('mutation GithubAddComment') && variables.subjectId === pullNodeId()) {
          comment = { id: 'comment-prs-1', body: variables.body };
          comments.push({ operation: 'add', ...comment });
          return ok({ data: { addComment: { commentEdge: { node: comment } } } });
        }
        if (query.includes('mutation GithubEditIssueComment') && comment && variables.id === comment.id) {
          comment = { ...comment, body: variables.body };
          comments.push({ operation: 'edit', ...comment });
          return ok({ data: { updateIssueComment: { issueComment: comment } } });
        }
      }
      return reject(404);
    },
  });
  // Keep the proxy up until Home and the Computer exit.
  const preload = await writeConnectedAccountTlsProxyPreload(testDir, proxy, hosts);
  const gitConfig = join(testDir, 'forge-gitconfig');
  await writeFile(gitConfig, `[http]\n  proxy = ${proxy.url}\n  sslCAInfo = ${proxy.caCertPath}\n[credential]\n  helper =\n`);
  return { checkout, proxy, preload, gitConfig, unexpected, writes, comments,
    get polls() { return polls; },
    close() { state = 'closed'; announce('closed'); },
    reopen() { state = 'open'; announce('reopened'); },
    async openWithTwoRedHeads() {
      git(checkout, 'checkout', '-b', 'topic');
      const old = await push('first red');
      const newest = await push('second red');
      // Both events first become visible together. The PR listing already cites the newer head.
      announce('opened', old);
      announce('synchronize', newest);
      git(checkout, 'checkout', 'main');
      return { old, newest };
    },
    async update(value: string) {
      git(checkout, 'checkout', 'topic');
      const sha = await push(value);
      git(checkout, 'checkout', 'main');
      announce('synchronize');
      return sha;
    },
    async replaceHeadTest() {
      git(checkout, 'checkout', 'topic');
      await writeTest("throw new Error('The unapproved pull request test ran');");
      const sha = await push('green');
      git(checkout, 'checkout', 'main');
      announce('synchronize');
      return sha;
    },
    async merge() {
      git(checkout, 'checkout', 'topic');
      git(checkout, 'checkout', 'main', '--', testPath);
      await push('green');
      git(checkout, 'checkout', 'main');
      git(checkout, 'merge', '--no-ff', 'topic', '-m', 'Merge fixture pull request');
      base = git(checkout, 'rev-parse', 'HEAD');
      importRef('main', 'refs/heads/main');
      mergeSha = base;
      state = 'closed';
      announce('merged');
      return base;
    },
    async openAfterBaseEdit() {
      await writeSuite('Unapproved edit to the base suite', 'changed-check');
      base = await commit('Edit the suite on main without approval');
      importRef('main', 'refs/heads/main');
      git(checkout, 'checkout', '-B', 'topic');
      pullNumber++;
      comment = undefined;
      mergeSha = null;
      state = 'open';
      await push('green');
      git(checkout, 'checkout', 'main');
      announce('opened');
    },
  };
}

it('runs the reviewed repository suite for matching GitHub pull request events', async () => {
  if (shouldUseCliSourceEntrypoint(process.env)) {
    await prepareCliForGlobalSetup({ rootDir: repoRootDir(), lane: 'core-slow', env: { ...process.env,
      HAPPIER_E2E_SOURCE_PLUGIN_ARTIFACTS: `${TRIAGE_SOURCES_ADMINISTER_ACTION_REF_V1.pluginId},${GITHUB_PLUGIN_ID}`,
    } });
  }
  const testDir = run.testDir('github-polling');
  const ledger = await startLedgerApp({ saveButton: 'renamed' });
  onTestFinished(ledger.stop);
  const agent = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [], logFullStdin: false });
  const provider = await startRepository(testDir, ledger.url);
  const egressLog = join(testDir, 'blocked-egress.txt');
  const guard = join(testDir, 'local-sockets-only.mjs');
  await writeFile(guard, `
    import { Socket } from 'node:net';
    import https from 'node:https';
    import { createRequire, syncBuiltinESMExports } from 'node:module';
    const { HttpsProxyAgent } = createRequire(${JSON.stringify(join(repoRootDir(), 'apps/cli/package.json'))})('https-proxy-agent');
    const agent = new HttpsProxyAgent(${JSON.stringify(provider.proxy.url)});
    const request = https.request;
    https.request = function (target, options, ...args) {
      const url = typeof target === 'string' || target instanceof URL ? new URL(target) : null;
      if (url?.hostname === 'github.com') return request.call(this, target, { ...options, agent }, ...args);
      return Reflect.apply(request, this, [target, options, ...args]);
    };
    syncBuiltinESMExports();
    import { appendFileSync } from 'node:fs';
    const connect = Socket.prototype.connect;
    Socket.prototype.connect = function (...args) {
      const first = Array.isArray(args[0]) ? args[0][0] : args[0];
      const host = typeof first === 'object' && first !== null ? first.host
        : typeof first === 'number' ? args[1] : undefined;
      if (typeof host === 'string' && !['localhost', '127.0.0.1', '::1', 'googlechromelabs.github.io', 'storage.googleapis.com'].includes(host)) {
        appendFileSync(${JSON.stringify(egressLog)}, host + ' ' + new Error().stack + '\\n');
        throw new Error('PRS fixture refused a non-loopback network connection');
      }
      return Reflect.apply(connect, this, args);
    };
    export function restore() { Socket.prototype.connect = connect; https.request = request; syncBuiltinESMExports(); agent.destroy(); }
  `);
  const proxyEnv = { ...features, CHECKPOINT_DISABLE: '1', HAPPIER_CLI_UPDATE_CHECK: '0',
    NODE_EXTRA_CA_CERTS: provider.proxy.caCertPath,
    HTTPS_PROXY: provider.proxy.url, https_proxy: provider.proxy.url, ALL_PROXY: provider.proxy.url, all_proxy: provider.proxy.url,
    HTTP_PROXY: provider.proxy.url, http_proxy: provider.proxy.url, NO_PROXY: 'localhost,127.0.0.1,::1', no_proxy: 'localhost,127.0.0.1,::1',
    GIT_CONFIG_GLOBAL: provider.gitConfig, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: 'https', GITHUB_TOKEN: '', GH_TOKEN: '', GITHUB_ENTERPRISE_TOKEN: '', GH_ENTERPRISE_TOKEN: '',
    GH_CONFIG_DIR: join(testDir, 'isolated-gh-config'),
  };
  const manifestOutput = join(testDir, 'runtime-projections');
  const sourceRoot = repoRootDir();
  let home: Awaited<ReturnType<typeof startProjectDaemonFixture>> | undefined;
  let client: Awaited<ReturnType<typeof connectUiTriageActionClient>> | undefined;
  try {
    const { routeDeploymentProviderHttp } = await import('../../src/testkit/deploymentProvidersHttpPreload.mjs');
    const transport = await routeDeploymentProviderHttp({ proxyUrl: provider.proxy.url, caPath: provider.proxy.caCertPath, hosts });
    const directFetch = globalThis.fetch.bind(globalThis);
    const proxyFetch = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (!hosts.includes(url.hostname)) return directFetch(input, init);
      return transport.fetch(url.href, init) as unknown as Promise<Response>;
    });
    onTestFinished(async () => {
      proxyFetch.mockRestore();
      await transport.stop();
    });
    await promisify(execFile)(process.execPath, ['--conditions=happier-source',
      '--import', join(sourceRoot, 'apps/stack/bin/localSourceRuntimeBootstrap.mjs'),
      '--import', join(sourceRoot, 'packages/cli-common/registerSourceRuntime.mjs'),
      join(sourceRoot, 'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts'),
      '--mode', 'write', '--daemon-projections', '--daemon-output-root', manifestOutput,
    ], { cwd: sourceRoot });

    home = await startProjectDaemonFixture({
      testDir, dbProvider: 'sqlite', serverPreloadModules: [provider.preload, guard],
      serverEnv: { ...proxyEnv, HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'required_e2ee' },
    });
    const requester = await home.createAccount('Suite author');
    await home.claimHomeOwner(requester);
    const machine = await home.enrollDaemon(requester, { workspaceDir: provider.checkout, env: {
      ...proxyEnv, HAPPIER_CLAUDE_PATH: agent.executablePath,
      HAPPIER_SOURCE_RUNTIME_PLUGIN_MANIFEST_ROOT: join(manifestOutput, 'apps/cli'),
      NODE_OPTIONS: `${home.sourceOptions} --import ${provider.preload} --import ${guard}`,
    } });
    await runWithServerHttpBaseUrl(home.actionServerApiUrl, async () => {
      const settings = setActionApprovalOverride({ settings: normalizeActionsSettingsV1({}),
        actionId: 'browser.view.open', surface: 'api', approvalRequired: false });
      expect(await updateAccountSettingsV2WithRetry({
        credentials: requester.credentials, shouldCommit: () => false,
        mutation: { operations: [{ op: 'set', key: 'actionsSettingsV1', value: projectNativeJsonValueForTransport(settings) }] },
      })).toMatchObject({ status: 'applied' });
    });
    const { machineId } = machine.target;
    const project = { machineId, directory: machine.workspaceDir };
    const actor = await requester.actionsFromEnrolledCli(machine);
    const opened = OpenProjectResultV1Schema.parse(result('open real repository folder',
      await requester.withPersonActionClient(act => act('projects.open', {
        ...machine.target, source: { kind: 'folder', path: machine.workspaceDir }, materialization: { kind: 'attach' },
      }, { externalActionTarget: { kind: 'machine', machineId } }))));
    assert(opened.kind === 'opened');
    const executionProject = { ...project, workspaceRefId: opened.workspace.workspaceId };

    const parentGuard = await import(/* @vite-ignore */ pathToFileURL(guard).href);
    onTestFinished(parentGuard.restore);
    client = await connectUiTriageActionClient({ ...home.personActionConnection,
      accountSecret: requester.auth.accountSigningSeed, additionalPlugins: [await githubPlugin()],
    });
    const signedIn = client;
    const homeId = home.serverId;
    await waitFor(() => signedIn.isAccountReady() && signedIn.isMachineControlReady(machineId), { context: 'signed in setup Account' });
    const context = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
      serverId: signedIn.serverId, serverIdentityId: homeId };
    const person = (actionId: Parameters<typeof signedIn.executeConfirmed>[0], input: unknown,
      overrides: Parameters<typeof signedIn.executeConfirmed>[2] = {}) =>
      signedIn.executeConfirmed(actionId, input, { ...context, actionRequestId: randomUUID(), ...overrides });
    const attempt = ConnectedAccountAttemptResponseSchema.parse(result('start synthetic GitHub connection',
      await person('connectedServices.authentication.beginConnect', {
        service: GITHUB_CONNECTED_ACCOUNT_SERVICE, modeId: 'fine-grained-pat',
      })));
    assert(attempt.status === 'awaitingManual', `GitHub connection reached ${attempt.status}`);
    const connected = ConnectedAccountAttemptResponseSchema.parse(result('save synthetic GitHub connection',
      await person('connectedServices.authentication.submitManual', {
        attemptId: attempt.attemptId, fields: { token },
      })));
    assert(connected.status === 'connected', `GitHub connection reached ${connected.status}`);
    await signedIn.waitForConnectedAccountProfile(connected.account);
    const listInstances = { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_ACTION_IDS_V1.listInstances };
    result('select the GitHub connection for Triage', await person('connectedServices.purposes.default.set', {
      purpose: { consumer: listInstances, purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE },
      target: { kind: 'account', account: connected.account },
    }));
    const discovered = TriageListInstancesResultV1Schema.parse(result('discover the GitHub Triage source',
      await person('action.invoke', { action: listInstances, input: { v: 1 } })));
    assert(discovered.kind === 'complete');
    const [draft] = discovered.candidates;
    assert(draft, 'The fixture connection supplies a Triage source');
    const configured = TriageSourceAdministrationActionResultV1Schema.parse(result('configure the GitHub Triage source',
      await person('action.invoke', { action: TRIAGE_SOURCES_ADMINISTER_ACTION_REF_V1, input: {
        v: 1, kind: 'create', source: { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 }, draft,
      } })));
    assert(configured.kind === 'active');
    const readDeclaration = async () => WorkflowEventsListOutputV1Schema.parse(result('list Events',
      await actor.execute('workflow.events.list', { machineId: project.machineId }))).events.find(
      row => row.event.identity.pluginId === GITHUB_PLUGIN_ID && row.event.identity.localId === GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestLifecycle);
    await waitFor(async () => Boolean((await readDeclaration())?.observationBinding), { context: 'Computer exposes GitHub polling' });
    const declaration = await readDeclaration();
    assert(declaration?.observationBinding && declaration.setupAction);
    const { observationBinding } = declaration;
    const source = PluginEventAutomationSetupResultV1Schema.parse(result('select fixture repository',
      await person('action.invoke', {
        action: declaration.setupAction.identity, expectedContributorOccurrenceId: declaration.setupAction.occurrenceId,
        input: { credentialRef: connected.account, repository: name },
      }, { externalActionTarget: { kind: 'machine', machineId: project.machineId, project } })));
    const addTrigger = async (actions: string[]) => WorkflowTriggerWriteResultV1Schema.parse(result('add a PR polling trigger',
      await person('workflow.trigger.add', WorkflowTriggerAddRequestV1Schema.parse({
        workflow, project: executionProject, executionTarget: { kind: 'session' },
        trigger: { kind: 'pluginEvent', enabled: false, eventRef: declaration.event.identity, sourceInstanceId: source.sourceInstanceId,
          sourceContractVersion: source.sourceContractVersion, sourceConfig: source.sourceConfig, displayLabel: source.displayLabel,
          observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: observationBinding.materializationRef },
          defaultApprovalProfileId: null, filter: { v: 1, all: [
            { op: 'in', field: '/pullRequest/action', values: actions },
          ] }, maximumObservationAgeMs: null },
      }))));
    const installed = await addTrigger(['opened', 'reopened', 'synchronize', 'merged']);
    const triggerId = installed.triggerId;
    assert(triggerId);
    const automationId = installed.set.automationId;
    const query = { automationId, triggerId };
    const history = async () => WorkflowRunListResultV1Schema.parse(result('read trigger Runs',
      await actor.execute('workflow.run.list', query)));
    const enable = async (trigger: typeof installed, enabled: boolean) => WorkflowTriggerWriteResultV1Schema.parse(result('change PR trigger state',
      await person('workflow.trigger.update', {
        automationId: trigger.set.automationId, triggerId: trigger.triggerId,
        expectedRevision: trigger.set.revision, patch: { enabled },
      })));

    const externalActionTarget = { kind: 'machine', machineId, project: executionProject } as const;
    for (const ref of [workflow, `repo:${testPath}`]) {
      const file = WorkflowRepositoryDefinitionGetResultV1Schema.parse(result('read file for review',
        await person('workflow.definition.get', { workflow: ref }, { externalActionTarget })));
      expect(file.consent).toBe('review_required');
      const approved = WorkflowRepositoryDefinitionUpdateResultV1Schema.parse(result('approve exact reviewed file',
        await person('workflow.definition.update', { workflow: ref, expectedHash: file.digest, yaml: file.yaml }, { externalActionTarget })));
      expect(approved).toMatchObject({ digest: file.digest, consent: 'trusted' });
    }
    const enabled = await enable(installed, true);
    expect(enabled.set.triggers).toEqual(expect.arrayContaining([expect.objectContaining({ id: triggerId, enabled: true })]));
    await waitFor(() => provider.polls > 0, { context: 'GitHub baseline poll', timeoutMs: 120_000 });
    expect((await history()).runs).toEqual([]);

    const runIds: string[] = [];
    async function nextRun() {
      await waitFor(async () => (await history()).runs.some(run => !runIds.includes(run.id)),
        { context: 'next PR Run appears in history', timeoutMs: 120_000 });
      const fresh = (await history()).runs.filter(run => !runIds.includes(run.id));
      expect(fresh.map(run => run.id)).toHaveLength(1);
      const [run] = fresh;
      assert(run);
      runIds.push(run.id);
      const { run: settled } = WorkflowRunWaitResultV1Schema.parse(result('wait for the Run',
        await actor.execute('workflow.run.wait', { runId: run.id, conditions: ['terminal', 'attention'], timeoutSeconds: 180 })));
      const { invocationDetails = [] } = WorkflowInvocationListResultV1Schema.parse(result('read invocation history',
        await actor.execute('workflow.run.invocations.list', { runId: run.id, includeContent: true })));
      return { run: settled, invocations: invocationDetails };
    }

    async function checkRun(expectedHead: string, state: 'failed' | 'succeeded') {
      const row = await nextRun();
      const holds = row.invocations.filter(({ index, progress }) => progress.review || index.lifecycle === 'needs_attention');
      expect(holds.map(({ progress }) => progress)).toEqual([]);
      expect(row.run.invocationAttentionRequired, JSON.stringify(row.run.heldStep)).toBe(false);
      expect(row.run).toMatchObject({ state });
      const details = WorkflowRunGetResultV1Schema.parse(result('read accepted Run',
        await actor.execute('workflow.run.get', { runId: row.run.id })));
      const open = row.invocations.find(({ progress }) => progress.invocationPath.blockId === 'open');
      const check = row.invocations.find(({ progress }) => progress.invocationPath.blockId === 'check-verdict');
      expect(open).toMatchObject({ index: { lifecycle: 'completed' },
        progress: { workspace: { creationIntent: { baseRef: expectedHead } } } });
      expect(check).toMatchObject(state === 'failed' ? { index: { lifecycle: 'failed' },
        progress: { reason: { code: 'code_step_failed', message: 'Checkout is red: second red' } } }
        : { index: { lifecycle: 'completed' } });
      return details;
    }

    async function afterPolls() {
      const poll = provider.polls;
      await waitFor(() => provider.polls >= poll + 2, { context: 'later GitHub polls', timeoutMs: 120_000 });
      expect((await history()).runs.map(run => run.id).sort()).toEqual([...runIds].sort());
    }

    const { newest } = await provider.openWithTwoRedHeads();
    const red = await checkRun(newest, 'failed');
    await waitFor(() => provider.comments.length > 0,
      { context: 'GitHub receives the red Run comment', timeoutMs: 60_000 });
    await afterPolls();
    expect(provider.writes).toEqual([{ sha: newest, state: 'pending' }, { sha: newest, state: 'failure' }]);
    const [redComment] = provider.comments;
    expect(provider.comments).toHaveLength(1);
    expect(redComment).toMatchObject({ operation: 'add', body: expect.stringMatching(new RegExp(`check: failed[\\s\\S]*${red.run.id}`)) });

    const green = await provider.update('green');
    const passed = await checkRun(green, 'succeeded');
    await waitFor(() => provider.comments.length >= 2,
      { context: 'GitHub receives the edited comment', timeoutMs: 60_000 });
    await afterPolls();
    expect(provider.writes.filter(write => write.sha === green)).toEqual([{ sha: green, state: 'pending' }, { sha: green, state: 'success' }]);
    expect(provider.comments.slice(1)).toEqual([expect.objectContaining({
      operation: 'edit', id: redComment?.id, body: expect.stringMatching(new RegExp(`1 test passed[\\s\\S]*${passed.run.id}`)),
    })]);

    const beforeClose = [provider.writes.length, provider.comments.length];
    provider.close();
    await afterPolls();
    expect([provider.writes.length, provider.comments.length]).toEqual(beforeClose);
    provider.reopen();
    await checkRun(green, 'succeeded');
    await afterPolls();

    const overridden = await provider.replaceHeadTest();
    await checkRun(overridden, 'succeeded');
    await afterPolls();

    const beforeMerge = provider.proxy.entries().length;
    const merge = await provider.merge();
    await checkRun(merge, 'succeeded');
    await afterPolls();
    const mergeRequests = provider.proxy.entries().slice(beforeMerge);
    expect(mergeRequests).toEqual(expect.arrayContaining([
      expect.objectContaining({ method: 'GET', path: `${apiPrefix}/pulls/1284` }),
    ]));
    expect(mergeRequests.filter(({ connectTarget, method }) => connectTarget === 'api.github.com:443' && method !== 'GET')).toEqual([]);

    const beforeRefusal = [provider.writes.length, provider.comments.length];
    await provider.openAfterBaseEdit();
    const refused = await nextRun();
    expect(refused.run).toMatchObject({ state: 'failed', errorCode: 'approval_required' });
    expect(refused.invocations).toEqual([]);
    const refusedPage = WorkflowRunListResultV1Schema.parse(result('read the approval request for the changed base',
      await person('workflow.run.list', { runId: refused.run.id })));
    expect(refusedPage.metadataByRunId[refused.run.id]).toEqual({
      kind: 'repository_source_refusal', file: suitePath.split('/').at(-1),
    });
    const changed = WorkflowRepositoryDefinitionGetResultV1Schema.parse(result('read changed base file',
      await person('workflow.definition.get', { workflow }, { externalActionTarget })));
    expect(changed.consent).toBe('changed_since_approved');
    await afterPolls();
    expect([provider.writes.length, provider.comments.length]).toEqual(beforeRefusal);

    // Keep an observation of this source alive so absence is checked across actual polls.
    const disabled = await enable(enabled, false);
    const witness = await addTrigger(['closed']);
    await enable(witness, true);
    expect(disabled.set.triggers).toEqual(expect.arrayContaining([expect.objectContaining({ id: triggerId, enabled: false })]));
    const beforeDisabled = [provider.writes.length, provider.comments.length];
    await provider.update('green');
    await afterPolls();
    expect([provider.writes.length, provider.comments.length]).toEqual(beforeDisabled);
    expect(provider.unexpected).toEqual([]);
    const egress = await readFile(egressLog, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    });
    expect(egress).toBe('');
  } finally {
    try {
      await client?.close();
      await home?.stop();
    } finally {
      await provider.proxy.stop();
    }
  }
});
