import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash, createHmac, generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import {
  connectUiTriageActionClient, installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary,
  prepareUiTriageActionPluginsForTest,
} from '@happier-tests/ui-action-client';

import type { ActionExecuteResult, ActionExecutorContext, ActionId } from '@happier-dev/protocol/actions';
import { HomeGovernanceProjectionV1Schema } from '@happier-dev/protocol/home/governance';
import { ManagedGitHubAppCreateOutputV1Schema } from '@happier-dev/protocol/identity/githubApps';
import { WorkflowEventsListOutputV1Schema } from '@happier-dev/protocol/actions/specs/workflowEvents';
import { readScmPullRequestReviewSetupSourceV1 } from '@happier-dev/protocol/automations/event';
import { PluginEventAutomationSetupResultV1Schema } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { ConnectedAccountAttemptResponseSchema } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import { CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/connect/configurationActionsV1';
import { GITHUB_APP_WEBHOOK_CONTRIBUTION_V1, GITHUB_HOME_APP_INSTALL_PATH_V1,
  HOME_CHANNEL_APP_RETURN_PARAMS_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { GithubHomeAppInstallationV1Schema, GithubHomeAppInstallResultV1Schema,
  PluginWebhookEndpointEnsureResultV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { PLUGIN_WEBHOOK_ACCOUNT_STATUS_HTTP_PATH_V1, PluginWebhookAccountStatusResultV1Schema } from '@happier-dev/protocol/plugins/webhooks/statusV1';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { createReviewRecordPortV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewListResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { WorkflowInvocationListResultV1Schema, WorkflowRunListResultV1Schema, WorkflowRunWaitResultV1Schema,
  type WorkflowRunWaitConditionV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { createPullRequestReviewWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/pullRequestReview';
import { WORKFLOW_PR_HEAD_UNAVAILABLE_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { isWorkflowAdmissionReviewInvocationV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import {
  isTriageSourceConnectedAccountInstanceV1,
  projectTriageEventPrepareReviewWorkspaceSelectionV1,
  TriageListInstancesResultV1Schema,
  TriageReadConfiguredSourceInstancesResultV1Schema,
  TriageSourceAdministrationActionResultV1Schema,
  TRIAGE_SOURCES_ADMINISTER_ACTION_REF_V1,
  TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1,
} from '@happier-dev/triage-protocol/v1';
import { createAcknowledgedAccountArtifactTransport, createCredentialedAccountArtifactStore } from '../../../../apps/cli/src/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { startGitSmartHttpFixture } from '../../../../apps/cli/src/testkit/scm/gitSmartHttpFixture';
import { GITHUB_AUTOMATION_EVENT_LOCAL_IDS } from '../../../plugins/scm-github/src/githubAutomationEvents';
import { GITHUB_CONNECTED_ACCOUNT_PURPOSE, GITHUB_CONNECTED_ACCOUNT_SERVICE, GITHUB_PLUGIN_ID } from '../../../plugins/scm-github/src/observations/githubProviderContracts';
import { GITHUB_PULL_REQUEST_RESPONSE, GITHUB_REPOSITORY_RESPONSE } from '../../../plugins/scm-github/src/triage/__fixtures__/githubResponses';
import { GITHUB_TRIAGE_ACTION_IDS_V1, GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 } from '../../../plugins/scm-github/src/triage/contribution';
import { GITLAB_SELF_HOSTED_PERSONAL_ACCESS_TOKEN_MODE_ID } from '../../../plugins/scm-gitlab/src/auth/connectedAccountRuntime';
import { GITLAB_EVENT_LOCAL_IDS } from '../../../plugins/scm-gitlab/src/events';
import {
  GITLAB_CONNECTED_ACCOUNT_ID, GITLAB_CONNECTED_ACCOUNT_PURPOSE, GITLAB_PLUGIN_ID,
  GITLAB_TRIAGE_ACTION_IDS, GITLAB_TRIAGE_CONTRIBUTION_LOCAL_ID,
} from '../../../plugins/scm-gitlab/src/triage/contribution';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { startConnectedAccountTlsRecordingProxy, writeConnectedAccountTlsProxyPreload, type ConnectedAccountTlsResponse } from '../../src/testkit/providers/connectedAccountTlsRecordingProxy';
import { fetchJson } from '../../src/testkit/http';
import { repoRootDir } from '../../src/testkit/paths';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'pull-request-review-webhook' });
const gitlabOrigin = 'https://gitlab.example.test';
const repository = 'octo-org/example-app';
const sibling = 'octo-org/example-tools';
const number = 1284;
const newerNumber = 1285;
const movedNumber = 1286;
const forkNumber = 1287;

const forges = {
  github: {
    origin: 'https://github.com',
    hosts: ['api.github.com', 'github.com'],
    service: GITHUB_CONNECTED_ACCOUNT_SERVICE,
    eventRef: { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestLifecycle },
    modeId: 'fine-grained-pat',
    requesterToken: 'github_pat_isolated-review-requester',
    purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE,
    listInstances: { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_ACTION_IDS_V1.listInstances },
    triageSource: { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 },
  },
  gitlab: {
    origin: gitlabOrigin,
    hosts: [new URL(gitlabOrigin).hostname],
    service: { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_CONNECTED_ACCOUNT_ID },
    eventRef: { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_EVENT_LOCAL_IDS.pullRequestLifecycle },
    modeId: GITLAB_SELF_HOSTED_PERSONAL_ACCESS_TOKEN_MODE_ID,
    requesterToken: 'isolated-gitlab-review-requester-token',
    purpose: GITLAB_CONNECTED_ACCOUNT_PURPOSE,
    listInstances: { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_TRIAGE_ACTION_IDS.listInstances },
    triageSource: { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_TRIAGE_CONTRIBUTION_LOCAL_ID },
  },
};

type Forge = keyof typeof forges;
type Delivery = 'selected' | 'sibling' | 'moved' | 'fork';
const githubAppFixture = { appId: 456, installationId: 123, userId: 25, login: 'octo-org',
  clientId: 'isolated-review-client', clientSecret: 'isolated-review-client-secret',
  appSlug: 'isolated-review-app', code: 'isolated-review-approval', userToken: 'isolated-review-oauth-user' };

async function loadForgeAccountPlugins() {
  const [github, gitlab] = await Promise.all([
    Promise.all([import('../../../plugins/scm-github/src/manifest'), import('../../../plugins/scm-github/src/accountRuntime'),
      import('../../../plugins/scm-github/package.json')]),
    Promise.all([import('../../../plugins/scm-gitlab/src/manifest'), import('../../../plugins/scm-gitlab/src/accountRuntime'),
      import('../../../plugins/scm-gitlab/package.json')]),
  ]);
  return [github, gitlab].map(([manifest, runtime, pkg]) => ({
    packageName: pkg.default.name, manifest: manifest.PLUGIN_MANIFEST, activate: runtime.activate,
  }));
}

let forgeAccountPlugins: Awaited<ReturnType<typeof loadForgeAccountPlugins>>;
beforeAll(async () => {
  // Account availability captures the app's bundled plugin declarations on first sign-in.
  forgeAccountPlugins = await loadForgeAccountPlugins();
  await prepareUiTriageActionPluginsForTest(forgeAccountPlugins);
});

let generatedManifestRoot: string | undefined;
let daemonManifestRoot: Promise<string> | undefined;
function prepareDaemonManifests(): Promise<string> {
  return daemonManifestRoot ??= (async () => {
    const repoRoot = repoRootDir();
    const projectionRoot = await mkdtemp(join(tmpdir(), 'happier-review-daemon-manifests-'));
    generatedManifestRoot = projectionRoot;
    await promisify(execFile)(process.execPath, [
      '--conditions=happier-source',
      '--import', join(repoRoot, 'apps/stack/bin/localSourceRuntimeBootstrap.mjs'),
      '--import', join(repoRoot, 'packages/cli-common/registerSourceRuntime.mjs'),
      join(repoRoot, 'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts'),
      '--mode', 'write', '--daemon-projections', '--daemon-output-root', projectionRoot,
    ], { cwd: repoRoot });
    return join(projectionRoot, 'apps/cli');
  })();
}

afterAll(async () => {
  if (generatedManifestRoot) await rm(generatedManifestRoot, { recursive: true, force: true });
});

function result(label: string, value: ActionExecuteResult) {
  if (!value.ok) {
    const envelope = value.details;
    const details = envelope && typeof envelope === 'object' && 'details' in envelope ? envelope.details : envelope;
    const reason = details && typeof details === 'object' && 'reason' in details && typeof details.reason === 'string'
      ? details.reason : undefined;
    const source = details && typeof details === 'object' && 'class' in details ? details.class : undefined;
    const gitlabListing = details && typeof details === 'object' && 'detail' in details
      && details.detail === 'The configured GitLab account could not be reconfirmed.';
    const code = details && typeof details === 'object' && 'code' in details && typeof details.code === 'string'
      ? details.code : undefined;
    throw new Error(`${label} refused (${code ? `${value.errorCode}/${code}/${source ?? 'unknown'}/${gitlabListing ? 'configuredAccountListing' : 'other'}/${reason ?? 'unknown'}` : value.errorCode})`);
  }
  return value.result;
}

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function startForge(testDir: string, forge: Forge, githubApp: boolean) {
  const { origin, hosts, requesterToken } = forges[forge];
  const checkout = await mkdtemp(join(tmpdir(), 'happier-pull-request-review-'));
  onTestFinished(() => rm(checkout, { recursive: true, force: true }));
  git(checkout, 'init', '-b', 'main');
  git(checkout, 'config', 'user.name', 'Review fixture');
  git(checkout, 'config', 'user.email', 'review@example.test');
  await writeFile(join(checkout, 'review.txt'), 'base\n');
  git(checkout, 'add', 'review.txt');
  git(checkout, 'commit', '-m', 'base');
  const baseSha = git(checkout, 'rev-parse', 'HEAD');
  git(checkout, 'checkout', '-b', 'topic');
  await writeFile(join(checkout, 'review.txt'), 'announced change\n');
  git(checkout, 'commit', '-am', 'announced change');
  const headSha = git(checkout, 'rev-parse', 'HEAD');
  const patch = git(checkout, 'diff', baseSha, headSha, '--', 'review.txt');
  await writeFile(join(checkout, 'review.txt'), 'newer change\n');
  git(checkout, 'commit', '-am', 'newer change');
  const newerSha = git(checkout, 'rev-parse', 'HEAD');
  git(checkout, 'branch', 'newer');
  git(checkout, 'checkout', '-b', 'rewritten', baseSha);
  await writeFile(join(checkout, 'review.txt'), 'force-pushed change\n');
  git(checkout, 'commit', '-am', 'force-pushed change');
  const movedSha = git(checkout, 'rev-parse', 'HEAD');
  const movedPatch = git(checkout, 'diff', baseSha, movedSha, '--', 'review.txt');
  const movedMergeBase = git(checkout, 'merge-base', headSha, movedSha);
  git(checkout, 'checkout', 'main');
  git(checkout, 'branch', '-f', 'topic', headSha);
  const gitHosting = await startGitSmartHttpFixture({ branch: 'main' });
  onTestFinished(gitHosting.close);
  const remote = gitHosting.bareRepositoryPath;
  git(remote, 'fetch', checkout, '+refs/heads/*:refs/heads/*');
  git(remote, 'update-ref', forge === 'github' ? `refs/pull/${number}/head` : `refs/merge-requests/${number}/head`, headSha);
  git(remote, 'update-ref', forge === 'github' ? `refs/pull/${movedNumber}/head` : `refs/merge-requests/${movedNumber}/head`, movedSha);
  git(checkout, 'branch', '-D', 'topic', 'newer', 'rewritten');
  const cloneUrl = `${origin}/${repository}.git`;
  git(checkout, 'remote', 'add', 'origin', cloneUrl);
  const gitConfig = join(testDir, 'forge-gitconfig');

  const account = { id: 72, login: 'review-requester', username: 'review-requester', name: 'Review requester', type: 'User' };
  const siblingRepo = { ...GITHUB_REPOSITORY_RESPONSE, id: 8815, full_name: sibling, name: 'example-tools',
    html_url: `${origin}/${sibling}`, clone_url: `${origin}/${sibling}.git` };
  const githubRepo = { ...GITHUB_REPOSITORY_RESPONSE, private: true, default_branch: 'main', html_url: `${origin}/${repository}`, clone_url: cloneUrl };
  function githubPullRequest(prNumber: number, head: string, repo: typeof githubRepo | typeof siblingRepo = githubRepo, source = repo) {
    return { ...GITHUB_PULL_REQUEST_RESPONSE, id: 12000 + prNumber, number: prNumber, user: account, changed_files: 1,
      author_association: source === repo ? 'MEMBER' : 'CONTRIBUTOR', html_url: `${repo.html_url}/pull/${prNumber}`,
      head: { ...GITHUB_PULL_REQUEST_RESPONSE.head, ref: prNumber === newerNumber ? 'newer' : prNumber === movedNumber ? 'rewritten' : 'topic', sha: head, repo: source },
      base: { ...GITHUB_PULL_REQUEST_RESPONSE.base, ref: 'main', sha: baseSha, repo },
      created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
  }
  const gitlabProject = { id: 3, path_with_namespace: repository, http_url_to_repo: cloneUrl,
    web_url: `${origin}/${repository}`, visibility: 'private', default_branch: 'main' };
  const gitlabSibling = { id: 5, path_with_namespace: sibling, http_url_to_repo: `${origin}/${sibling}.git`,
    web_url: `${origin}/${sibling}`, visibility: 'private', default_branch: 'main' };
  function gitlabMergeRequest(prNumber: number, head: string, repo = gitlabProject, source = repo) {
    return { id: 12000 + prNumber, iid: prNumber, project_id: repo.id, source_project_id: source.id, target_project_id: repo.id,
      source_branch: prNumber === newerNumber ? 'newer' : prNumber === movedNumber ? 'rewritten' : 'topic', target_branch: 'main', state: 'opened', title: 'Private review',
      sha: head, diff_refs: { base_sha: baseSha, head_sha: head, start_sha: baseSha },
      changes_count: '1', created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      references: { full: `${repo.path_with_namespace}!${prNumber}` }, web_url: `${repo.web_url}/-/merge_requests/${prNumber}`,
      author: account };
  }

  const fingerprint = `sha256:${createHash('sha256').update(requesterToken).digest('hex')}`;
  const refusedAuthentication: string[] = [];
  const proxy = await startConnectedAccountTlsRecordingProxy({
    additionalDnsNames: hosts,
    ...(githubApp ? { pinnedHttpsHost: 'api.github.com' } : {}),
    async responseForRequest(request, { rawBody }): Promise<ConnectedAccountTlsResponse> {
      const url = new URL(request.path, origin);
      const path = url.pathname;
      const gitPath = `/${repository}.git`;
      const advertisement = request.method === 'GET' && path === `${gitPath}/info/refs`;
      const uploadPack = request.method === 'POST' && path === `${gitPath}/git-upload-pack`;
      if (request.connectTarget === `${new URL(origin).host}:443` && (advertisement || uploadPack)) {
        const response = await fetch(`${gitHosting.url}${path.slice(gitPath.length)}${url.search}`, {
          method: request.method, redirect: 'error',
          ...(uploadPack ? { headers: { 'content-type': 'application/x-git-upload-pack-request' },
            body: new Uint8Array(rawBody) } : {}),
        });
        return { statusCode: response.status, body: null, rawBody: Buffer.from(await response.arrayBuffer()),
          headers: { 'content-type': response.headers.get('content-type') ?? 'application/octet-stream' } };
      }
      if (githubApp) {
        const personalProfile = { id: githubAppFixture.userId, login: githubAppFixture.login };
        if (request.method === 'POST' && path === '/login/oauth/access_token') {
          const approval = JSON.parse(rawBody.toString('utf8'));
          expect(approval.code === githubAppFixture.code && Boolean(approval.code_verifier)).toBe(true);
          return { statusCode: 200, body: { access_token: githubAppFixture.userToken } };
        }
        const userFingerprint = 'sha256:' + createHash('sha256').update(githubAppFixture.userToken).digest('hex');
        if (request.method === 'GET' && path === '/user' && request.authorizationFingerprint === userFingerprint) {
          return { statusCode: 200, body: personalProfile };
        }
        if (request.method === 'GET' && path === `/repos/${repository}/installation`) {
          expect(Boolean(request.authorizationFingerprint) && request.authorizationFingerprint !== fingerprint).toBe(true);
          return { statusCode: 200, body: { id: githubAppFixture.installationId, app_id: githubAppFixture.appId,
            account: { ...personalProfile, type: 'User' }, suspended_at: null } };
        }
      }
      if (request.authorizationFingerprint !== fingerprint) {
        refusedAuthentication.push(path);
        return { statusCode: 401, body: { message: 'Requester credential required' } };
      }
      const ok = (body: unknown) => ({ statusCode: 200, body });
      if (forge === 'github') {
        if (path === '/user') return { ...ok(account), headers: { 'x-oauth-scopes': 'repo' } };
        if (path === '/user/repos') return ok([githubRepo, siblingRepo]);
        if (path === '/search/repositories') return ok({ total_count: 2, items: [githubRepo, siblingRepo] });
        if (path === `/repos/${repository}` || path === `/repositories/${githubRepo.id}`) return ok(githubRepo);
        if (path === `/repos/${sibling}` || path === `/repositories/${siblingRepo.id}`) return ok(siblingRepo);
        if (path === `/repos/${repository}/pulls`) return ok([githubPullRequest(newerNumber, newerSha), githubPullRequest(number, headSha)]);
        if (path === `/repos/${repository}/pulls/${number}`) return ok(githubPullRequest(number, headSha, githubRepo, githubRepo));
        if (path === `/repos/${sibling}/pulls/${number}`) return ok(githubPullRequest(number, newerSha, siblingRepo));
        if (path === `/repos/${repository}/pulls/${newerNumber}`) return ok(githubPullRequest(newerNumber, newerSha));
        if (path === `/repos/${repository}/pulls/${movedNumber}`) return ok(githubPullRequest(movedNumber, movedSha));
        if (path === `/repos/${repository}/pulls/${forkNumber}`) return ok(githubPullRequest(forkNumber, headSha, githubRepo, siblingRepo));
        const changedFiles = (sha: string, diff: string) => [{ sha, filename: 'review.txt', status: 'modified',
          additions: 1, deletions: 1, changes: 2, patch: diff.slice(diff.indexOf('@@')) }];
        if (path === `/repos/${repository}/pulls/${number}/files`) return ok(changedFiles(headSha, patch));
        if (path === `/repos/${repository}/pulls/${movedNumber}/files`) return ok(changedFiles(movedSha, movedPatch));
        if (path === `/repos/${repository}/compare/${baseSha}...${headSha}`) return ok({
          base_commit: { sha: baseSha }, merge_base_commit: { sha: baseSha }, files: changedFiles(headSha, patch),
        });
        if (path === `/repos/${repository}/compare/${baseSha}...${movedSha}`) return ok({
          base_commit: { sha: baseSha }, merge_base_commit: { sha: baseSha }, files: changedFiles(movedSha, movedPatch),
        });
        if (path === `/repos/${repository}/compare/${headSha}...${movedSha}`) return ok({
          base_commit: { sha: headSha }, merge_base_commit: { sha: movedMergeBase },
        });
      } else {
        const pathParts = path.split('/');
        const projectKey = decodeURIComponent(pathParts[4] ?? '');
        const project = projectKey === repository || projectKey === String(gitlabProject.id) ? gitlabProject
          : projectKey === sibling || projectKey === String(gitlabSibling.id) ? gitlabSibling : null;
        if (path === '/api/v4/user') return ok(account);
        if (path === '/api/v4/projects') {
          // GitLab's fuzzy project search does not resolve a full namespace/path.
          return ok(url.searchParams.get('search')?.includes('/') ? [] : [gitlabProject, gitlabSibling]);
        }
        if (project && pathParts.length === 5) return ok(project);
        if (project && pathParts[5] === 'merge_requests') {
          const pr = Number(pathParts[6]);
          const revision = pr === movedNumber ? movedSha : project === gitlabSibling || pr === newerNumber ? newerSha : headSha;
          if (!pathParts[6]) return ok([gitlabMergeRequest(newerNumber, newerSha, project), gitlabMergeRequest(number, revision, project)]);
          if (pr === number || pr === newerNumber || pr === movedNumber || pr === forkNumber) {
            const row = gitlabMergeRequest(pr, revision, project, pr === forkNumber ? gitlabSibling : project);
            const diffs = [{ old_path: 'review.txt', new_path: 'review.txt', diff: patch.slice(patch.indexOf('@@')) }];
            const version = { id: 91, base_commit_sha: baseSha, start_commit_sha: baseSha, head_commit_sha: revision, state: 'collected', real_size: '1' };
            if (pathParts[7] === 'versions') return ok(pathParts[8] ? { ...version, diffs } : [version]);
            if (pathParts[7] === 'diffs' || pathParts[7] === 'changes') return ok(diffs);
            if (pathParts[7] === 'pipelines') return ok([]);
            if (!pathParts[7]) return ok(row);
          }
        }
      }
      return { statusCode: 404, body: { message: 'Unexpected forge fixture route' } };
    },
  });
  onTestFinished(() => proxy.stop());
  // Keep the advertised forge URL visible to checkout discovery. Only the HTTPS transport goes to the fixture.
  git(checkout, 'config', '--file', gitConfig, `http.${origin}.proxy`, proxy.url);
  git(checkout, 'config', '--file', gitConfig, `http.${origin}.sslCAInfo`, proxy.caCertPath);
  const localNetworkHost = githubApp ? hostname().toLowerCase() : undefined;
  const preload = await writeConnectedAccountTlsProxyPreload(testDir, { url: proxy.url, caCertPath: proxy.caCertPath }, hosts,
    undefined, { localNetworkHost });
  const serverPreload = githubApp ? await writeConnectedAccountTlsProxyPreload(testDir, proxy, hosts, undefined,
    { localNetworkHost, pinnedIdentityTls: true }) : preload;
  const undici: typeof import('undici') = createRequire(new URL('../../../../apps/cli/package.json', import.meta.url))('undici/index.js');
  const dispatcher = new undici.ProxyAgent({ uri: proxy.url, requestTls: { ca: await readFile(proxy.caCertPath) } });
  const originalFetch = globalThis.fetch.bind(globalThis);
  const proxyFetch = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!hosts.includes(url.hostname)) return originalFetch(input, init);
    return undici.fetch(url.href, { ...init, dispatcher } as import('undici').RequestInit) as unknown as Promise<Response>;
  });
  onTestFinished(async () => {
    proxyFetch.mockRestore();
    await dispatcher.close();
  });
  return {
    checkout, gitConfig, preload, serverPreload, caCertPath: proxy.caCertPath, headSha, baseSha, requests: proxy.entries, refusedAuthentication,
    body(delivery: Delivery = 'selected') {
      const prNumber = delivery === 'moved' ? movedNumber : delivery === 'fork' ? forkNumber : number;
      const announcedHead = delivery === 'sibling' ? newerSha : headSha;
      if (forge === 'github') {
        const target = delivery === 'sibling' ? siblingRepo : githubRepo;
        const source = delivery === 'fork' ? siblingRepo : target;
        return { action: 'opened', number: prNumber, repository: target, sender: account,
          pull_request: githubPullRequest(prNumber, announcedHead, target, source) };
      }
      const target = delivery === 'sibling' ? gitlabSibling : gitlabProject;
      const source = delivery === 'fork' ? gitlabSibling : target;
      const mr = gitlabMergeRequest(prNumber, announcedHead, target, source);
      return { object_kind: 'merge_request', event_type: 'merge_request', project: target, user: account,
        object_attributes: { ...mr, action: 'open', author_id: account.id, source, target, last_commit: { id: announcedHead } } };
    },
  };
}

function signedDelivery(forge: Forge, deliveryId: string, secret: string, raw: string): Record<string, string> {
  return forge === 'github'
    ? { 'x-github-delivery': deliveryId, 'x-github-event': 'pull_request',
      'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}` }
    : { 'x-gitlab-webhook-uuid': deliveryId, 'x-gitlab-event': 'Merge Request Hook', 'x-gitlab-token': secret };
}

it.each([
  { lane: 'github', forge: 'github', githubApp: false },
  { lane: 'gitlab', forge: 'gitlab', githubApp: false },
  { lane: 'github-app-installation', forge: 'github', githubApp: true },
] as const)('creates one Review from the installed $lane starter for a raw signed pull request', async ({ lane, forge, githubApp }) => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const testDir = run.testDir(lane);
  const manifestRoot = await prepareDaemonManifests();
  const provider = await startForge(testDir, forge, githubApp);
  const appSecret = randomUUID();
  const appRouteId = 'wh_route_' + randomUUID().replaceAll('-', '');
  const postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  onTestFinished(() => postgres.stop());
  const features = {
    HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
    HAPPIER_FEATURE_ACTIONS__APPROVALS__ENABLED: '1', HAPPIER_FEATURE_PLUGINS__ENABLED: '1',
    HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1',
  };
  const ingressHost = hostname();
  const home = await startProjectDaemonFixture({
    testDir, dbProvider: 'postgres', daemonAuthentication: 'existing-terminal', personActionSurface: 'coreAction',
    guestReachableHome: { host: ingressHost }, serverPreloadModules: [provider.serverPreload],
    daemonEnv: { ...features, HAPPIER_SOURCE_RUNTIME_PLUGIN_MANIFEST_ROOT: manifestRoot },
    serverEnv: { ...features, DATABASE_URL: postgres.homeDatabaseUrl,
      ...(githubApp ? { HAPPIER_FEATURE_AUTH_MANAGED_IDENTITY__PRIVATE_NETWORK_ENABLED: '1',
        NODE_EXTRA_CA_CERTS: provider.caCertPath } : {}),
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain', HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '0' },
  });
  onTestFinished(() => home.stop());
  const requester = await home.createAccount('review-owner', { encryptionMode: 'plain' });
  await home.claimHomeOwner(requester);
  if (githubApp) {
    const governance = HomeGovernanceProjectionV1Schema.parse(result('read the fixture Home policy',
      await requester.executeAsPerson('home.governance.get', {})));
    result('allow only the fixture vendor sockets for managed identity', await requester.executeAsPerson('home.policy.set', {
      expectedRevision: governance.policy.revision, confirmWidening: true,
      identityNetworkPolicy: { v: 1, mode: 'private_allowlist', hostnames: forges.github.hosts, cidrs: ['127.0.0.1/32'], ports: [443] },
    }, { presentUserConfirmation: { actionId: 'home.policy.set' } }));
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs1', format: 'pem' } });
    const registration = ManagedGitHubAppCreateOutputV1Schema.parse(result('register fixture Home App',
      await requester.executeAsPerson('identity.githubApps.create', { owner: { kind: 'home' }, githubHost: forges.github.origin,
        githubAppId: String(githubAppFixture.appId), githubClientId: githubAppFixture.clientId, githubAppSlug: githubAppFixture.appSlug,
        secrets: { privateKey, clientSecret: githubAppFixture.clientSecret, webhookSecret: appSecret } },
      { presentUserConfirmation: { actionId: 'identity.githubApps.create' } }))).registration;
    await home.restartHome(undefined, { HAPPIER_ALWAYS_ON_GITHUB_APP_REGISTRATION_ID: registration.id,
      HAPPIER_ALWAYS_ON_GITHUB_WEBHOOK_ROUTE_ID: appRouteId });
  }
  const requesterId = readAccountIdFromToken(requester.auth.token);
  assert(requesterId);
  const agent = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'agent'),
    captureEnvironmentKeys: [], logFullStdin: false });
  const machineEnv = { NODE_OPTIONS: `${home.sourceOptions} --import ${provider.preload}`, HAPPIER_CLAUDE_PATH: agent.executablePath,
    ...(githubApp ? { GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', CHECKPOINT_DISABLE: '1', HAPPIER_CLI_UPDATE_CHECK: '0' } : {}),
    GITHUB_TOKEN: '', GH_TOKEN: '', GITHUB_ENTERPRISE_TOKEN: '', GH_ENTERPRISE_TOKEN: '' };
  const eventComputer = forge === 'gitlab' ? await home.enrollDaemon(requester, { env: machineEnv }) : undefined;
  const worker = await home.enrollDaemon(requester, { workspaceDir: provider.checkout, env: {
    ...machineEnv, GIT_CONFIG_GLOBAL: provider.gitConfig, GIT_ALLOW_PROTOCOL: 'https',
  } });
  const watcher = eventComputer ?? worker;
  const { sessionId } = await home.assertKnownGoodSessionControl(requester, worker, {
    surface: 'person', permissionMode: 'default',
  });

  const client = await connectUiTriageActionClient({ ...home.personActionConnection,
    accountSecret: requester.auth.accountSigningSeed, accountEncryptionMode: 'plain',
    additionalPlugins: forgeAccountPlugins,
  });
  let accountClientOpen = true;
  const closeAccountClient = async () => {
    if (!accountClientOpen) return;
    accountClientOpen = false;
    await client.close();
  };
  onTestFinished(closeAccountClient);
  await waitFor(() => client.isAccountReady() && client.isMachineControlReady(watcher.target.machineId), {
    context: 'requester Account can configure the Review source',
  });
  const personAction = (actionId: ActionId, input: unknown, context: Partial<ActionExecutorContext> = {}) =>
    client.executeConfirmed(actionId, input, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      serverId: client.serverId, serverIdentityId: home.serverId, actionRequestId: randomUUID(), ...context,
    });
  const actor = await requester.actionsFromEnrolledCli(watcher);
  const { service, modeId, eventRef, requesterToken, purpose, listInstances, triageSource, origin } = forges[forge];
  const attempt = ConnectedAccountAttemptResponseSchema.parse(result('start requester connection',
    await personAction('connectedServices.authentication.beginConnect', { service, modeId })));
  const manual = attempt.status === 'configurationRequired' ? await (async () => {
    const configured = CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1['connectedServices.configuration.replace'].parse(
      result('configure requester connection', await personAction('connectedServices.configuration.replace', {
        target: { kind: 'attempt', attemptId: attempt.attemptId }, expectedRevision: null,
        values: { baseUrl: forges[forge].origin }, secretValues: {},
      })));
    return ConnectedAccountAttemptResponseSchema.parse(result('continue requester connection',
      await personAction('connectedServices.authentication.continueConnect', {
        attemptId: attempt.attemptId, expectedConfigurationRevision: configured.revision,
      })));
  })() : attempt;
  assert(manual.status === 'awaitingManual', `Requester connection reached ${manual.status}`);
  const connection = ConnectedAccountAttemptResponseSchema.parse(result('connect requester',
    await personAction('connectedServices.authentication.submitManual', {
      attemptId: manual.attemptId, fields: { token: requesterToken },
    })));
  assert(connection.status === 'connected', `Requester connection reached ${connection.status}`);
  await client.waitForConnectedAccountProfile(connection.account);

  const watcherProject = { machineId: watcher.target.machineId, directory: watcher.workspaceDir };
  const project = { machineId: worker.target.machineId, directory: worker.workspaceDir };
  const readEvent = async () => WorkflowEventsListOutputV1Schema.parse(result('list provider events',
    await actor.execute('workflow.events.list', { machineId: watcher.target.machineId }))).events.find(
    row => row.event.identity.pluginId === eventRef.pluginId && row.event.identity.localId === eventRef.localId);
  let declaration: Awaited<ReturnType<typeof readEvent>>;
  await waitFor(async () => {
    declaration = await readEvent();
    return Boolean(declaration?.observationBinding && declaration.setupAction && declaration.webhookEndpointSetup);
  }, { failFast: true, context: 'the requester Machine advertises the forge lifecycle Event and endpoint setup' });
  assert(declaration?.observationBinding && declaration.setupAction && declaration.webhookEndpointSetup);
  expect(declaration.event.automation.source.scmPullRequestReviewSetup).toMatchObject({ providerKind: forge });
  const watcherTarget = { kind: 'machine' as const, machineId: watcher.target.machineId, project: watcherProject };
  const sourceAnswer = await actor.execute('action.invoke', {
    action: declaration.setupAction.identity, expectedContributorOccurrenceId: declaration.setupAction.occurrenceId,
    input: { credentialRef: connection.account, repository, ...(forge === 'gitlab' ? { baseUrl: forges[forge].origin } : {}) },
  }, { externalActionTarget: watcherTarget, presentUserConfirmation: { actionId: 'action.invoke' } });
  const source = PluginEventAutomationSetupResultV1Schema.parse(result(githubApp && !sourceAnswer.ok
    ? `configure the forge Event source (requests: ${JSON.stringify(provider.requests().map(({ method, path }) =>
      [method, path.split('?')[0]]))})`
    : 'configure the forge Event source', sourceAnswer));
  const selectedSource = readScmPullRequestReviewSetupSourceV1(declaration.event.automation, source.sourceConfig);
  assert(selectedSource, 'The Event identifies the selected repository and connection for a Review');
  expect(selectedSource).toMatchObject({ repository: { kind: forge, deployment: origin, repository },
    credentialRef: connection.account });
  const { repository: repositoryIdentity, repositoryScope } = selectedSource;
  const targetMaterialization = declaration.observationBinding.materializationRef;
  const personalContribution = declaration.event.automation.source.webhookContributionRef;
  const personalSetup = declaration.webhookEndpointSetup;
  const configureSharedApp = async () => {
    const post = (withTarget: boolean) => fetchJson<unknown>(new URL(GITHUB_HOME_APP_INSTALL_PATH_V1, home.server.baseUrl).href, {
      method: 'POST', headers: { authorization: `Bearer ${requester.auth.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ repository, ...(withTarget ? { targetMaterialization } : {}) }),
    });
    const started = await post(true);
    expect(started.status).toBe(200);
    const visit = GithubHomeAppInstallResultV1Schema.parse(started.data);
    assert('authorizeUrl' in visit);
    const authorize = new URL(visit.authorizeUrl);
    expect(authorize.origin).toBe(forges.github.origin);
    const redirect = authorize.searchParams.get('redirect_uri');
    const state = authorize.searchParams.get('state');
    assert(redirect && state);
    const callback = new URL(redirect);
    callback.searchParams.set('state', state);
    callback.searchParams.set('code', githubAppFixture.code);
    const approved = await fetch(callback, { redirect: 'manual' });
    expect(approved.status).toBe(302);
    const address = approved.headers.get('location');
    assert(address);
    const returned = new URL(address);
    expect(returned.searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.error)).toBeNull();
    const authorization = returned.searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.installation);
    assert(authorization);
    const installation = GithubHomeAppInstallationV1Schema.parse(JSON.parse(authorization));
    expect(installation.installationId).toBe(String(githubAppFixture.installationId));
    expect(installation.targetMaterialization).toEqual(targetMaterialization);
    const sourceInstanceId = `github:installation:${installation.installationId}`;
    const endpoint = PluginWebhookEndpointEnsureResultV1Schema.parse(result('redeem the approved Home App installation',
      await personAction('plugin.webhook.endpoint.ensure', {
        webhookContribution: GITHUB_APP_WEBHOOK_CONTRIBUTION_V1, targetMaterialization, sourceInstanceId, idempotencyKey: randomUUID(),
        setup: { kind: 'githubSharedInstallationV1', installationId: installation.installationId,
          installationAuthorizationRef: installation.installationAuthorizationRef },
      })));
    expect(endpoint.oneTimeGeneratedSecret).toBeUndefined();
    const lookup = await post(false);
    expect(lookup.status).toBe(200);
    expect(GithubHomeAppInstallResultV1Schema.parse(lookup.data)).toEqual({ connected: {
      webhookEndpointId: endpoint.webhookEndpointId, sourceInstanceId, installationId: installation.installationId, targetMaterialization,
    } });
    expect(new URL(endpoint.publicUrl).pathname).toBe(`/v1/plugins/webhooks/${appRouteId}`);
    return { endpoint, routingSourceInstanceId: sourceInstanceId, setup: undefined, secret: appSecret };
  };
  const configurePersonalEndpoint = async () => {
    assert(personalContribution);
    const endpoint = PluginWebhookEndpointEnsureResultV1Schema.parse(result('install the real webhook endpoint',
      await personAction('plugin.webhook.endpoint.ensure', {
        webhookContribution: personalContribution, targetMaterialization, setup: personalSetup, sourceInstanceId: source.sourceInstanceId, idempotencyKey: randomUUID(),
      })));
    return { endpoint, routingSourceInstanceId: source.sourceInstanceId, setup: personalSetup,
      secret: endpoint.oneTimeGeneratedSecret };
  };
  const { endpoint, routingSourceInstanceId, setup, secret } = await (githubApp ? configureSharedApp() : configurePersonalEndpoint());
  assert(secret);
  const deliveryUrl = new URL(endpoint.publicUrl);
  expect(deliveryUrl.protocol).toBe('https:');
  expect(deliveryUrl.hostname).toBe(ingressHost.toLowerCase());
  const invokeTriage = (action: { pluginId: string; localId: string }, input: unknown) =>
    personAction('action.invoke', { action, input });
  result('select the requester connection for source discovery', await personAction('connectedServices.purposes.default.set', {
    purpose: { consumer: listInstances, purpose },
    target: { kind: 'account', account: connection.account },
  }));
  const discovered = TriageListInstancesResultV1Schema.parse(result('discover the connected Triage source',
    await invokeTriage(listInstances, { v: 1 })));
  assert(discovered.kind === 'complete');
  const draft = discovered.candidates[0];
  assert(draft, 'The requester connection supplies a source');
  const configured = TriageSourceAdministrationActionResultV1Schema.parse(result('configure the requester Triage source',
    await invokeTriage(TRIAGE_SOURCES_ADMINISTER_ACTION_REF_V1, { v: 1, kind: 'create', source: triageSource, draft })));
  assert(configured.kind === 'active');
  const opened = OpenProjectResultV1Schema.parse(result('open the requester’s folder on the execution Computer',
    await personAction('projects.open', { ...worker.target, source: { kind: 'folder', path: worker.workspaceDir },
      materialization: { kind: 'attach' } })));
  expect(opened).toMatchObject({ kind: 'opened', facts: { repositoryIdentity } });
  const workspaceChoices = TriageReadConfiguredSourceInstancesResultV1Schema.parse(result('read the requester’s admitted folders',
    await invokeTriage(TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1, {
      v: 1, forReviewWorkspace: { kind: 'workspaceChoices', repository: repositoryIdentity },
    })));
  assert(workspaceChoices.kind === 'read');
  const workspace = workspaceChoices.reviewWorkspaces?.find(row => row.machineId === project.machineId && row.rootPath === project.directory);
  assert(workspace, 'Triage admits the selected repository on the execution Computer');
  const beforeSourceSelection = provider.requests().length;
  const sourceChoices = TriageReadConfiguredSourceInstancesResultV1Schema.parse(result('read the source on the execution Computer',
    await client.execute('action.invoke', {
      action: TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1,
      input: { v: 1, forReviewWorkspace: { kind: 'source', ...selectedSource } },
    }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      serverId: client.serverId, serverIdentityId: home.serverId, actionRequestId: randomUUID(),
      externalActionTarget: { kind: 'machine', machineId: workspace.machineId, project },
    })));
  assert(sourceChoices.kind === 'read');
  if (forge === 'gitlab') {
    expect(provider.requests().slice(beforeSourceSelection)).toContainEqual(expect.objectContaining({
      method: 'GET', path: `/api/v4/projects/${encodeURIComponent(repository)}`,
    }));
  }
  const sourceChoice = sourceChoices.instances.find(row => row.configured.instance.sourceInstanceId === configured.sourceInstanceId);
  assert(sourceChoice?.prepareReviewWorkspaceSelection && isTriageSourceConnectedAccountInstanceV1(sourceChoice.configured));
  const request = { kind: 'eventSource' as const, instance: sourceChoice.configured, repository: repositoryIdentity, repositoryScope, workspace };
  const prepareReviewWorkspaceSelection = projectTriageEventPrepareReviewWorkspaceSelectionV1(request, sourceChoice.prepareReviewWorkspaceSelection);
  await closeAccountClient();
  const review = {
    instructions: 'Review the selected changes.',
    reviewers: [{ kind: 'person', principal: { kind: 'account', accountId: requesterId }, required: true }],
  };
  const trigger = WorkflowTriggerWriteResultV1Schema.parse(result('install the Review starter',
    await actor.executeReviewed('workflow.trigger.add', {
      target: { kind: 'inline', definition: createPullRequestReviewWorkflowV1(eventRef) },
      display: { name: 'Review pull requests', description: null },
      project,
      executionTarget: { kind: 'session' },
      inputs: { request, prepareReviewWorkspaceSelection, sessionId, quickReview: review, standardReview: review },
      trigger: { kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId: source.sourceInstanceId,
        sourceContractVersion: source.sourceContractVersion, sourceConfig: source.sourceConfig, displayLabel: source.displayLabel,
        observationTransport: { kind: 'durablePush', webhookEndpointId: endpoint.webhookEndpointId,
          endpointMaterializationRef: targetMaterialization, webhookRoutingSourceInstanceId: routingSourceInstanceId, ...(setup ? { setup } : {}) },
        // The installer explicitly chose to run external events. Forks still require their own approval.
        defaultApprovalProfileId: null, filter: null, maximumObservationAgeMs: null },
    })));
  const triggerId = trigger.triggerId;
  assert(triggerId);
  const history = () => actor.execute('workflow.run.list', { automationId: trigger.set.automationId, triggerId })
    .then(value => WorkflowRunListResultV1Schema.parse(result('read installed starter Runs', value)).runs);
  const listReviews = (person: typeof requester) => person.executeAsPerson('reviews.list', {})
    .then(value => ReviewListResponseV1Schema.parse(result('list Reviews', value)).items);
  const deliver = async (body: ReturnType<typeof provider.body>, deliveryId = randomUUID()) => {
    const raw = JSON.stringify(githubApp ? { ...body, installation: { id: githubAppFixture.installationId } } : body);
    const response = await fetch(deliveryUrl, { method: 'POST',
      headers: { 'content-type': 'application/json', ...signedDelivery(forge, deliveryId, secret, raw) }, body: raw });
    expect(response.status).toBe(202);
  };
  const observeNextRun = (previous: readonly string[]) => waitFor(async () =>
    (await history()).some(row => !previous.includes(row.id)), {
    timeoutMs: 60_000, intervalMs: 1_000, failFast: true, context: 'the raw signed delivery admits a Run',
  }).then(async () => {
    const next = (await history()).filter(row => !previous.includes(row.id));
    expect(next).toHaveLength(1);
    const started = next[0];
    assert(started);
    return started;
  });
  const settle = async (runId: string, conditions: readonly WorkflowRunWaitConditionV1[] = ['terminal', 'attention']) =>
    WorkflowRunWaitResultV1Schema.parse(result('observe the Review starter Run',
      await actor.execute('workflow.run.wait', { runId, conditions, timeoutSeconds: 180 })));
  const invocations = async (runId: string) => WorkflowInvocationListResultV1Schema.parse(result('read the starter invocation result',
    await actor.execute('workflow.run.invocations.list', { runId, includeContent: true })));
  const deliveryId = randomUUID();
  if (!githubApp) await deliver(provider.body('sibling'));
  await deliver(provider.body(), deliveryId);
  if (forge === 'gitlab') await deliver(provider.body(), deliveryId);
  const started = await observeNextRun([]);
  expect(started.ownerAccountId).toBe(requesterId);
  const settled = await settle(started.id);
  if (settled.observation !== 'terminal' || settled.run.state !== 'succeeded') {
    const report = await invocations(started.id);
    const outcomes = (report.invocationDetails ?? []).map(({ index, progress }) => ({
      block: progress?.invocationPath.blockId, lifecycle: index.lifecycle, reason: progress?.reason?.code,
    }));
    throw new Error(`The selected delivery did not succeed (${settled.observation}/${settled.run.state}): ${JSON.stringify({
      outcomes, code: settled.run.errorCode, refusedAuthentication: provider.refusedAuthentication,
      requests: provider.requests().map(({ method, path }) => [method, path.split('?')[0]]),
    })}`);
  }

  const reviewsBeforeReplay = githubApp ? await listReviews(requester) : undefined;
  if (githubApp) {
    expect(reviewsBeforeReplay).toHaveLength(1);
    const pullRequestPath = `/repos/${repository}/pulls/${number}`;
    expect(provider.requests().some(request => request.method === 'GET' && request.path === pullRequestPath)).toBe(true);
    expect(provider.refusedAuthentication).not.toContain(pullRequestPath);
  }
  if (forge === 'github') await deliver(provider.body(), deliveryId);
  await waitFor(async () => {
    const status = await fetchJson<unknown>(new URL(PLUGIN_WEBHOOK_ACCOUNT_STATUS_HTTP_PATH_V1, home.server.baseUrl).href, {
      method: 'POST', headers: { authorization: `Bearer ${requester.auth.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ deadLetterPageSize: 0 }),
    });
    expect(status.status).toBe(200);
    const entry = PluginWebhookAccountStatusResultV1Schema.parse(status.data).endpoints.find(row => row.webhookEndpointId === endpoint.webhookEndpointId);
    assert(entry);
    if (githubApp) expect(entry).toMatchObject({ routing: 'providerInstallation', contribution: GITHUB_APP_WEBHOOK_CONTRIBUTION_V1,
      sourceInstanceId: routingSourceInstanceId, targetMaterialization });
    expect(entry.queue.deadLetter).toBe(0);
    return entry.queue.queued + entry.queue.claimed + entry.queue.retrying === 0;
  }, { timeoutMs: 60_000, intervalMs: 1_000, failFast: true, context: 'signed sibling and replay deliveries settle' });
  if (githubApp) {
    // This Home has only the App endpoint: one durable delivery and one started dispatch after replay.
    const counts = await postgres.sql('happier', `SELECT json_build_array(count(*), coalesce(sum("attemptCount"), 0))
      FROM "PluginWebhookDelivery"`);
    expect(JSON.parse(counts)).toEqual([1, 1]);
  }
  expect(await history()).toHaveLength(1);
  const reviews = await listReviews(requester);
  if (reviews.length === 0) {
    const report = await invocations(started.id);
    const outcomes = (report.invocationDetails ?? []).map(({ progress }) => {
      const result = progress?.result;
      if (!result || typeof result !== 'object') return {};
      const sourceResult = 'sourceResult' in result && result.sourceResult && typeof result.sourceResult === 'object'
        ? result.sourceResult : undefined;
      return {
        status: 'status' in result ? result.status : undefined,
        block: progress?.invocationPath.blockId,
        reason: 'reason' in result ? result.reason : undefined,
        failure: 'failure' in result && result.failure && typeof result.failure === 'object'
          && 'codes' in result.failure ? result.failure.codes : undefined,
        source: sourceResult && 'kind' in sourceResult ? sourceResult.kind : undefined,
        sourceReason: sourceResult && 'reason' in sourceResult ? sourceResult.reason : undefined,
      };
    });
    throw new Error(`The owner has no Review after the Run settled: ${JSON.stringify({
      outcomes, requests: provider.requests().map(({ method, path }) => [method, path.split('?')[0]]),
    })}`);
  }
  expect(reviews).toMatchObject([{ workflowRunId: started.id, sourceSessionId: sessionId }]);
  assert(reviews[0]);
  if (githubApp) expect(reviews.map(row => row.reviewId)).toEqual(reviewsBeforeReplay?.map(row => row.reviewId));
  const records = createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(createCredentialedAccountArtifactStore(requester.credentials)));
  const record = await runWithServerHttpBaseUrl(home.server.baseUrl, () => records.read(reviews[0]!.reviewId));
  expect(record?.rounds[0]?.comparisonCapture?.input.source).toMatchObject({ kind: 'pullRequest', locator: {
    providerId: forge, repository: forge === 'github' ? repository : `${origin}/${repository}`,
    number, baseOid: provider.baseSha, headOid: provider.headSha,
  } });

  if (githubApp) {
    console.info('Signed GitHub App Review evidence', { workflowRunId: started.id, reviewId: reviews[0].reviewId,
      headOid: provider.headSha, repository, installationSource: routingSourceInstanceId, dispatches: 1 });
    return;
  }

  await deliver(provider.body('moved'));
  const moved = await observeNextRun([started.id]);
  // An unseen failure can also need attention; this case requires the terminal refusal.
  const movedOutcome = await settle(moved.id, ['terminal']);
  expect(movedOutcome.observation).toBe('terminal');
  if (forge === 'github' && movedOutcome.run.errorCode === WORKFLOW_PR_HEAD_UNAVAILABLE_V1) {
    expect(movedOutcome.run.state).toBe('failed');
  } else {
    const prepareOutcomes = (await invocations(moved.id)).invocationDetails?.map(({ progress }) => progress?.result) ?? [];
    expect(prepareOutcomes).toContainEqual(expect.objectContaining(forge === 'github'
      ? { status: 'refused', reason: 'refused', sourceResult: { kind: 'refused', reason: 'observedHeadMoved' } }
      : { status: 'refused', reason: 'revisionMismatch' }));
  }
  expect(await listReviews(requester)).toHaveLength(1);

  await deliver(provider.body('fork'));
  const fork = await observeNextRun([started.id, moved.id]);
  expect(await settle(fork.id)).toMatchObject({ observation: 'needs_attention', run: { state: 'waiting_for_review' } });
  const forkHistory = await invocations(fork.id);
  expect(forkHistory.invocations.find(isWorkflowAdmissionReviewInvocationV1)).toMatchObject({ lifecycle: 'waiting_for_review' });
  expect(await listReviews(requester)).toHaveLength(1);
});
