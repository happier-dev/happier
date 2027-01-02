import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ConnectedAccountAttemptResponseSchema } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import { CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/connect/configurationActionsV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { ReviewListResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import {
  projectTriagePrepareReviewWorkspaceInputV1,
  TriageListInstancesResultV1Schema,
  TriageSourceAdministrationActionResultV1Schema,
  TRIAGE_READ_SESSION_HANDOFF_CHOICES_ACTION_REF_V1,
  TRIAGE_SOURCES_ADMINISTER_ACTION_LOCAL_ID_V1,
  TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
} from '@happier-dev/triage-protocol/v1';
import { installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';
import { installNativeRuntimeFetchBoundaryForTest } from '../../../../apps/ui/sources/dev/testkit/harness/nativeRuntimeFetch';
import { connectUiTriageActionClient } from '../../../../apps/ui/sources/dev/testkit/triageActionClientIntegrationTestkit';
import { machinePluginUiTargetedContributionsRead } from '../../../../apps/ui/sources/sync/ops/machineContributionRegistryProjection';
import { GITLAB_SELF_HOSTED_PERSONAL_ACCESS_TOKEN_MODE_ID } from '../../../plugins/scm-gitlab/src/auth/connectedAccountRuntime';
import {
  GITLAB_CONNECTED_ACCOUNT_ID, GITLAB_CONNECTED_ACCOUNT_PURPOSE, GITLAB_PLUGIN_ID,
  GITLAB_TRIAGE_ACTION_IDS, GITLAB_TRIAGE_CONTRIBUTION_LOCAL_ID,
} from '../../../plugins/scm-gitlab/src/triage/contribution';
import { buildGitlabEntryIdentity } from '../../../plugins/scm-gitlab/src/triage/identity';
import { normalizeGitlabConfiguredBaseUrl } from '../../../plugins/scm-gitlab/src/triage/origin';
import { TriageReadActionsResultV1Schema } from '../../../plugins/triage/src/actions/actionsCatalogProtocol';
import {
  TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1,
  TriageStartEntrySessionInputV1Schema, TriageStartPullRequestReviewResultV1Schema,
} from '../../../plugins/triage/src/actions/entrySessionProtocol';
import { TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1, TriageReobserveEntryResultV1Schema } from '../../../plugins/triage/src/actions/reobserveEntryProtocol';
import { TRIAGE_APP_PAGE_LOCAL_ID_V1 } from '../../../plugins/triage/src/composer/openEntryDetails';
import { observedReviewWorkspacePreparationFor } from '../../../plugins/triage/src/sessions/entrySessionWorkspace';
import { prepareTriagePullRequestReviewContinuationV1 } from '../../../plugins/triage/src/sessions/pullRequestReviewContinuation';
import { planTriageOfferedActionsV1 } from '../../../plugins/triage/src/settings/actions';
import { resolveTriageSourcePrepareReviewWorkspaceOperationV1 } from '../../../plugins/triage/src/ui/detail/sourceSurface';
import { submitTriageEntrySessionStart } from '../../../plugins/triage/src/ui/header/startEntrySessionCommand';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { repoRootDir } from '../../src/testkit/paths';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { startConnectedAccountTlsRecordingProxy, writeConnectedAccountTlsProxyPreload } from '../../src/testkit/providers/connectedAccountTlsRecordingProxy';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const run = createRunDirs({ runLabel: 'triage-review-gitlab-encryption' });
const baseUrl = 'https://gitlab.example.test';
const project = 'group/project';
const repositoryUrl = `${baseUrl}/${project}.git`;
const source = { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_TRIAGE_CONTRIBUTION_LOCAL_ID };
const service = { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_CONNECTED_ACCOUNT_ID };
const token = 'isolated-gitlab-review-fixture-token';
const tokenFingerprint = `sha256:${createHash('sha256').update(token).digest('hex')}`;

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {
  cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
}).trim();

beforeAll(async () => {
  // The source daemon opens GitLab Account actions through the compiled graph.
  const { prepareSourceCliPluginUiArtifacts } = await import('../../../../apps/cli/scripts/prepareSourcePluginUiArtifacts.mjs');
  expect(await prepareSourceCliPluginUiArtifacts({ repoRoot: repoRootDir(), workspaceNames: ['plugins-scm-gitlab'] }))
    .toMatchObject({ pluginFailures: [] });
});

it.each([
  { mode: 'plain', delivery: 'cut' }, { mode: 'e2ee', delivery: 'abort' },
] as const)('recovers a captured private GitLab Review after the $mode Machine response is $delivery', async ({ mode, delivery }) => {
  const testDir = run.testDir(mode);
  const checkout = await mkdtemp(join(tmpdir(), 'happier-gitlab-review-'));
  onTestFinished(() => rm(checkout, { recursive: true, force: true }));
  git(checkout, 'init', '-b', 'main');
  git(checkout, 'config', 'user.name', 'GitLab Review fixture');
  git(checkout, 'config', 'user.email', 'gitlab-review@example.test');
  await writeFile(join(checkout, 'review.txt'), 'base\n');
  git(checkout, 'add', 'review.txt');
  git(checkout, 'commit', '-m', 'base');
  const baseSha = git(checkout, 'rev-parse', 'HEAD');
  git(checkout, 'switch', '-c', 'topic');
  await writeFile(join(checkout, 'review.txt'), 'topic change\n');
  git(checkout, 'commit', '-am', 'topic');
  const headSha = git(checkout, 'rev-parse', 'HEAD');
  const patch = git(checkout, 'diff', baseSha, headSha, '--', 'review.txt');
  const remote = join(testDir, 'upstream.git');
  git(testDir, 'clone', '--bare', checkout, remote);
  git(checkout, 'switch', 'main');
  git(checkout, 'branch', '-D', 'topic');
  git(checkout, 'remote', 'add', 'origin', repositoryUrl);
  const gitConfig = join(testDir, 'gitconfig');
  await writeFile(gitConfig, `[url "${pathToFileURL(remote).href}"]\n\tinsteadOf = ${repositoryUrl}\n`);

  const routing = `/api/v4/projects/${encodeURIComponent(project)}`;
  const mrPath = `${routing}/merge_requests/7`;
  const row = {
    iid: 7, project_id: 3, source_project_id: 3, target_project_id: 3,
    source_branch: 'topic', target_branch: 'main', state: 'opened', title: 'Private review',
    sha: headSha, diff_refs: { base_sha: baseSha, head_sha: headSha, start_sha: baseSha },
    changes_count: '1', created_at: '2026-08-12T09:00:00.000Z', updated_at: '2026-08-12T09:00:00.000Z',
    references: { full: `${project}!7` }, web_url: `${baseUrl}/${project}/-/merge_requests/7`,
    author: { id: 11, username: 'alice', name: 'Alice' },
  };
  const gitlab = await startConnectedAccountTlsRecordingProxy({
    additionalDnsNames: ['gitlab.example.test'],
    responseForRequest(request) {
      if (request.method !== 'GET' || request.authorizationFingerprint !== tokenFingerprint)
        return { statusCode: 401, body: { message: 'Fixture credential required' } };
      const path = new URL(request.path, baseUrl).pathname.replace('/api/v4/projects/3/', `${routing}/`);
      if (path === '/api/v4/user') return { statusCode: 200, body: row.author };
      if (path === '/api/v4/projects/3' || path === routing) return { statusCode: 200, body: {
        id: 3, path_with_namespace: project, http_url_to_repo: repositoryUrl, visibility: 'private', default_branch: 'main',
      } };
      if (path === mrPath) return { statusCode: 200, body: row };
      if (path === `${mrPath}/pipelines`) return { statusCode: 200, body: [] };
      if (path === `${mrPath}/diffs` || path === `${mrPath}/changes`) return { statusCode: 200, body: [{
        old_path: 'review.txt', new_path: 'review.txt', diff: patch.slice(patch.indexOf('@@')),
      }] };
      return { statusCode: 404, body: { message: 'Unexpected GitLab fixture route' } };
    },
  });
  onTestFinished(() => gitlab.stop());
  const gitlabHost = new URL(baseUrl).hostname;
  const preload = await writeConnectedAccountTlsProxyPreload(testDir, gitlab, [gitlabHost]);
  // The App's native fetch adapter and the daemon both reach the same external TLS fixture.
  installNativeRuntimeFetchBoundaryForTest();
  const undici: typeof import('undici') = createRequire(new URL('../../../../apps/cli/package.json', import.meta.url))('undici/index.js');
  const originalFetch = globalThis.fetch.bind(globalThis);
  const dispatcher = new undici.ProxyAgent({ uri: gitlab.url, requestTls: { ca: await readFile(gitlab.caCertPath) } });
  let pressInFlight = false;
  let submissions = 0;
  const providerFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const address = new URL(input instanceof Request ? input.url : String(input));
    if (address.hostname !== gitlabHost) {
      if (!pressInFlight || address.pathname !== '/v1/actions/action.invoke') return originalFetch(input, init);
      submissions++;
      const answer = await originalFetch(input, init);
      if (!answer.ok) return answer;
      try {
        await answer.body?.cancel();
      } finally {
        if (delivery === 'abort') throw new DOMException('Response aborted before headers reached the App', 'AbortError');
        throw new TypeError('Failed to fetch');
      }
    }
    return undici.fetch(address.href, { ...init, dispatcher } as import('undici').RequestInit) as unknown as Promise<Response>;
  });
  onTestFinished(async () => {
    providerFetch.mockRestore();
    await dispatcher.close();
  });

  const postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  onTestFinished(() => postgres.stop());
  const [{ PLUGIN_MANIFEST }, { activate }, { default: gitlabPackage }] = await Promise.all([
    import('../../../plugins/scm-gitlab/src/manifest'), import('../../../plugins/scm-gitlab/src/accountRuntime'),
    import('../../../plugins/scm-gitlab/package.json'),
  ]);
  const home = await startProjectDaemonFixture({
    testDir, dbProvider: 'postgres',
    serverPreloadModules: [preload],
    ...(mode === 'plain' ? { daemonAuthentication: 'existing-terminal' } : {}),
    serverEnv: { DATABASE_URL: postgres.homeDatabaseUrl, HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: mode },
  });
  onTestFinished(() => home.stop());
  const owner = await home.createAccount('gitlab-review-owner', mode === 'plain' ? { encryptionMode: 'plain' } : undefined);
  await home.claimHomeOwner(owner);
  const agent = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'agent'),
    captureEnvironmentKeys: [], scenario: 'review-json', logFullStdin: false });
  const machine = await home.enrollDaemon(owner, { workspaceDir: checkout, env: {
    NODE_OPTIONS: `${home.sourceOptions} --import ${preload}`, GIT_CONFIG_GLOBAL: gitConfig,
    GIT_ALLOW_PROTOCOL: 'file:https', HAPPIER_CLAUDE_PATH: agent.executablePath,
  } });
  const restoreConfirmation = installPersonTransientConfirmationBoundary();
  onTestFinished(restoreConfirmation);
  const reviewAction = { pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, localId: TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1 };
  // The provider Connect and source Actions use the admitted Account executable in the App.
  // The mounted Review uses the daemon Action from that same signed-in person's Machine.
  const client = await connectUiTriageActionClient({ ...home.personActionConnection, accountSecret: owner.auth.accountSigningSeed,
    accountEncryptionMode: mode, additionalPlugins: [{ packageName: gitlabPackage.name, manifest: PLUGIN_MANIFEST, activate }],
    presentedMachineAction: { action: reviewAction, target: { serverIdentityId: home.serverId, machineId: machine.target.machineId } } });
  onTestFinished(() => client.close());
  await waitFor(() => client.isAccountReady() && client.isMachineControlReady(machine.target.machineId), {
    context: 'GitLab Review Account and Machine ready',
  });
  await waitFor(client.isPresentedMachineActionReady, { context: 'mounted Triage Review action ready' });

  const action = async (id: ActionId, input: unknown) => {
    const result = await client.executeConfirmed(id, input, { surface: 'ui', authority: 'present_user',
      actionCaller: { kind: 'host' }, serverId: client.serverId, serverIdentityId: home.serverId, actionRequestId: randomUUID() });
    if (!result.ok) throw new Error(`Action ${id} refused: ${JSON.stringify(result)}`);
    return result.result;
  };
  const invoke = (pluginId: string, localId: string, input: unknown) => action('action.invoke', {
    action: { pluginId, localId }, input,
  });
  const startedConnect = ConnectedAccountAttemptResponseSchema.parse(await action('connectedServices.authentication.beginConnect', {
    service, modeId: GITLAB_SELF_HOSTED_PERSONAL_ACCESS_TOKEN_MODE_ID,
  }));
  if (startedConnect.status !== 'configurationRequired') throw new Error(`GitLab Connect settled ${startedConnect.status}${'code' in startedConnect ? ` (${startedConnect.code})` : ''}`);
  const configured = CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1['connectedServices.configuration.replace'].parse(
    await action('connectedServices.configuration.replace', { target: { kind: 'attempt', attemptId: startedConnect.attemptId },
      expectedRevision: null, values: { baseUrl }, secretValues: {} }),
  );
  const begun = ConnectedAccountAttemptResponseSchema.parse(await action('connectedServices.authentication.continueConnect', {
    attemptId: startedConnect.attemptId, expectedConfigurationRevision: configured.revision,
  }));
  if (begun.status !== 'awaitingManual') throw new Error(`GitLab Connect settled ${begun.status}`);
  const connected = ConnectedAccountAttemptResponseSchema.parse(await action('connectedServices.authentication.submitManual', {
    attemptId: begun.attemptId, fields: { token },
  }));
  if (connected.status !== 'connected') throw new Error(`GitLab credential settled ${connected.status}`);
  await client.waitForConnectedAccountProfile(connected.account);
  await action('connectedServices.purposes.default.set', {
    purpose: { consumer: { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_TRIAGE_ACTION_IDS.listInstances },
      purpose: GITLAB_CONNECTED_ACCOUNT_PURPOSE },
    target: { kind: 'account', account: connected.account },
  });
  const discovered = TriageListInstancesResultV1Schema.parse(await invoke(GITLAB_PLUGIN_ID, GITLAB_TRIAGE_ACTION_IDS.listInstances, { v: 1 }));
  const draft = discovered.kind === 'complete' ? discovered.candidates.find(candidate => candidate.localInstanceKey === baseUrl) : undefined;
  if (!draft) throw new Error(`GitLab deployment unavailable: ${JSON.stringify(discovered)}`);
  const configuredSource = TriageSourceAdministrationActionResultV1Schema.parse(await invoke(TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
    TRIAGE_SOURCES_ADMINISTER_ACTION_LOCAL_ID_V1, { v: 1, kind: 'create', source, draft }));
  if (configuredSource.kind !== 'active') throw new Error(`GitLab source unsettled: ${JSON.stringify(configuredSource)}`);
  const origin = normalizeGitlabConfiguredBaseUrl(baseUrl);
  if (!origin) throw new Error('Invalid GitLab test deployment');
  const identity = buildGitlabEntryIdentity({ kindId: 'merge-request', origin, row });
  if (identity.kind !== 'built') throw new Error('Invalid GitLab test merge request');
  const entryRef = { source, ...identity.identity };
  const executeAction = (action: string | Readonly<{ pluginId: string; localId: string }>, input: unknown) =>
    typeof action === 'string'
      ? invoke(TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, action, input)
      : invoke(action.pluginId, action.localId, input);
  const observationInput = { v: 1, entryRef, sourceInstanceId: configuredSource.sourceInstanceId,
    lastKnownLocator: { v: 1, routingToken: identity.locator.routingToken }, includeComparisonSource: true, forSessionPullRequest: true };
  const observed = TriageReobserveEntryResultV1Schema.parse(await executeAction(TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1, observationInput));
  if (observed.kind !== 'observed' || !observed.instance) throw new Error(`GitLab observation unsettled: ${JSON.stringify(observed)}`);
  const preparation = observedReviewWorkspacePreparationFor(observed.instance, entryRef, observed.observation);
  if (!preparation || !('account' in observed.instance.binding)) throw new Error('GitLab review revision unavailable');
  const target = await machinePluginUiTargetedContributionsRead(machine.target.machineId, {
    pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, serverId: client.serverId,
  });
  if (!target.supported) throw new Error('Daemon targeted contributions are unavailable');
  const operation = resolveTriageSourcePrepareReviewWorkspaceOperationV1(target.targetedContributions, source);
  if (!operation) throw new Error('Daemon did not publish the GitLab prepare operation');
  const publishedTarget = target.targetedContributions.target;
  const request = { ...preparation, workspace: { ...machine.target, rootPath: checkout }, workflowSubject: 'pullRequest' as const };
  const sourceInput = projectTriagePrepareReviewWorkspaceInputV1(request);
  const { account: credentialRef, ...binding } = observed.instance.binding;
  const startInput = TriageStartEntrySessionInputV1Schema.parse({
    v: 1, workspaceMode: 'pull_request', finalOpen: 'deferred', entryRef, sourceInstanceId: configuredSource.sourceInstanceId,
    display: { locator: preparation.lastKnownLocator, scopeLabel: project },
    destination: { kind: 'new', creationKey: randomUUID(), spawn: { executionTarget: machine.target,
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      materialization: { kind: 'reviewWorkspace', request } },
    prepareReviewWorkspaceSelection: {
      credentialRef, input: { ...sourceInput, instance: { ...sourceInput.instance, binding } },
      selection: { target: { pluginId: publishedTarget.pluginId, sourceCustody: publishedTarget.sourceCustody },
        point: operation.point, contributor: { pluginId: operation.contributor.pluginId,
          contributionId: operation.contributor.contributionId, sourceCustody: operation.contributor.sourceCustody } },
    },
  });
  const started = await submitTriageEntrySessionStart({
    // The setup follows the computer owner's supported typed start, including
    // source selection and creation. The Review itself still leaves the App mount.
    async executeAction(action, input) {
      const result = await runCliJson({
        testDir, cliHomeDir: machine.homeDir, serverUrl: home.actionServerApiUrl, webappUrl: home.server.baseUrl,
        env: machine.cliEnv, label: 'start-gitlab-review-session', acceptedExitCodes: [0, 1],
        args: ['actions', 'invoke', formatQualifiedPluginActionId(action), '--input-json', JSON.stringify(input),
          '--server-id', home.serverId, '--machine-id', machine.target.machineId, '--json', '--yes'],
        launchOptions: { preferSourceEntrypoint: true, skipSourceFreshnessCheck: true, skipSharedDepsBuild: true },
      });
      if (!result.ok) throw new Error(`GitLab Session start refused: ${JSON.stringify(result.error)}`);
      return result.data;
    },
  }, startInput);
  expect(started, JSON.stringify(started)).toMatchObject({ type: 'linked', review: { observed: { baseSha, headSha } } });
  if (!('type' in started) || started.type !== 'linked' || !started.review) throw new Error('Review Session was not prepared');
  const metadata = await owner.readSessionMetadata(started.sessionId);
  expect(metadata.path).toBe(started.review.repositoryPath);
  expect(git(started.review.repositoryPath, 'rev-parse', 'HEAD')).toBe(headSha);
  const current = TriageReobserveEntryResultV1Schema.parse(await executeAction(TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1, observationInput));
  if (current.kind !== 'observed' || !current.comparisonSource) throw new Error(`GitLab comparison unavailable: ${JSON.stringify(current)}`);
  const catalog = TriageReadActionsResultV1Schema.parse(await executeAction(TRIAGE_READ_SESSION_HANDOFF_CHOICES_ACTION_REF_V1, { v: 1 }));
  const selectedAction = planTriageOfferedActionsV1(catalog.actions, 'pullRequest')
    .find(action => action.target.kind === 'reviewStart' && action.workspaceMode === 'pull_request');
  if (!selectedAction) throw new Error(`Review catalog has no pull request action (${catalog.availability})`);
  const prepared = await prepareTriagePullRequestReviewContinuationV1({
    executeAction,
    selectActionInput: async selection => {
      if (!('draft' in selection)) throw new Error('Expected the Review composition chooser');
      return { kind: 'reviewComposition', input: ReviewStartInputSchema.parse(selection.draft) };
    },
  }, {
    actionId: selectedAction.actionId, sessionId: started.sessionId, review: started.review,
    instructions: 'Review the private merge request', comparisonSource: current.comparisonSource,
  }, undefined);
  if (prepared.kind !== 'ready') throw new Error(`Review chooser did not prepare: ${JSON.stringify(prepared)}`);
  expect(prepared.input).not.toHaveProperty('comparisonId');
  const precedingProviderRequests = gitlab.entries().length;
  try {
    pressInFlight = true;
    const reply = await client.pressInOwnPage(TRIAGE_APP_PAGE_LOCAL_ID_V1, prepared.input);
    pressInFlight = false;
    const reviewed = TriageStartPullRequestReviewResultV1Schema.parse(reply);
    expect(reviewed, JSON.stringify(reviewed)).toMatchObject({
      status: 'accepted', reviewResult: {
        admission: 'created',
        run: { origin: { kind: 'direct', originSessionId: started.sessionId } },
        reviewTarget: { headOid: headSha },
      },
    });
    expect(submissions).toBe(1);
    if (reviewed.status !== 'accepted' || !reviewed.review) throw new Error('Review receipt omitted its admitted ID');
    const list = ReviewListResponseV1Schema.parse(await action('reviews.list', { sourceSessionId: started.sessionId }));
    expect(list.cursor).toBeNull();
    expect(list.items.map(item => item.reviewId)).toEqual([reviewed.review.reviewId]);
  } finally {
    pressInFlight = false;
    const daemonLogPath = machine.daemon.state.daemonLogPath;
    const log = daemonLogPath ? await readFile(daemonLogPath, 'utf8').catch(() => '') : '';
    const completion = log.split('\n').findLast(line => line.includes('[RPC] Request completed')
      && /"method":\s*"(?:[^"\n]*:)?scm\.diffSummary\.capture"/u.test(line));
    const outcome = completion?.match(
      /"(?:outcomeCode|callerClass|phase|admissionPredicate|effectAttempted)":\s*(?:"[\w.:-]+"|false|true|null)/gu,
    );
    console.info(`Machine comparison capture (${mode})`, outcome ?? 'absent from daemon log');
  }
  expect(gitlab.entries().slice(precedingProviderRequests)).toContainEqual(expect.objectContaining({
    method: 'GET', authorizationFingerprint: tokenFingerprint,
    path: expect.stringMatching(/\/merge_requests\/7\/diffs(?:\?|$)/u),
  }));
});
