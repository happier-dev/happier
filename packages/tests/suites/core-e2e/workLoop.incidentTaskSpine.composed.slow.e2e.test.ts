// @happier-test-preparation host-native
import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { request as requestHttp } from 'node:http';
import { createRequire } from 'node:module';
import { delimiter, join } from 'node:path';
import { URL as NodeURL } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';

import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SCM_PULL_REQUEST_OPEN_OR_REUSE_ACTION_ID_V1, SCM_REMOTE_PUSH_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { InternalTaskReadOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { AutomationV3SettingsSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1 as connectOutput } from '@happier-dev/protocol/connect/configurationActionsV1';
import { DeploymentActionOutputSchemasV1, DeploymentEnvironmentCreateResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { MachineInstallationIdentityV1Schema } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { MachineResourcesPolicyGetResultV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1, MachineRolesGetResultV1Schema } from '@happier-dev/protocol/machines/roles/machineRolesV1';
import { SCM_HOSTING_CONNECTED_ACCOUNT_PURPOSE_ID } from '@happier-dev/protocol/plugins/contributions/scmHostingProviders';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { ProjectSourcesCreateOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { internalTaskAddressFromRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import {
  WorkflowActionOutputSchemasV1, WorkflowDefinitionGetResultV1Schema, WorkflowRunStartRequestV1Schema,
  type WorkflowRunStartRequestV1,
} from '@happier-dev/protocol/workflows/actionsV1';
import {
  WorkflowStartersListResultV1Schema,
  WorkflowStartersResolveResultV1Schema,
} from '@happier-dev/protocol/workflows/builtins/starterActionsV1';
import {
  TRIAGE_SOURCES_ADMINISTER_ACTION_LOCAL_ID_V1, TriageListInstancesResultV1Schema, TriageSourceAdministrationActionResultV1Schema,
} from '@happier-dev/triage-protocol/v1';
import { connectUiPersonActionClient, connectUiSignedInActionClient, connectUiTriageActionClient } from '@happier-tests/ui-action-client';
import { TELEMETRY_EXPORT_ENVIRONMENT_KEYS_V1 } from '@happier-dev/deployments/telemetry';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createOwnServerDockerBoundary } from '../../../../apps/cli/src/deployments/targets/ownServer/ownServerDeployment.testkit';
import { startGitSmartHttpFixture } from '../../../../apps/cli/src/testkit/scm/gitSmartHttpFixture';
import githubPackage from '../../../plugins/scm-github/package.json';
import { activate as activateGithub } from '../../../plugins/scm-github/src/accountRuntime';
import { GITHUB_SCM_HOSTING_PROVIDER_ID, GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID } from '../../../plugins/scm-github/src/adapter';
import { GITHUB_TOKEN_CREDENTIAL_KEY } from '../../../plugins/scm-github/src/auth/tokenKinds';
import { PLUGIN_MANIFEST as GITHUB_MANIFEST } from '../../../plugins/scm-github/src/manifest';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE, GITHUB_PLUGIN_ID } from '../../../plugins/scm-github/src/observations/githubProviderContracts';
import sentryPackage from '../../../plugins/sentry/package.json';
import { activate as activateSentry } from '../../../plugins/sentry/src/accountRuntime';
import { SENTRY_CLOUD_MODE_ID, SENTRY_REGION_CONFIGURATION_FIELD, SENTRY_TOKEN_CREDENTIAL_KEY } from '../../../plugins/sentry/src/auth/connectedAccountRuntime';
import sentryIssue from '../../../plugins/sentry/src/fixtures/issueDetail.json';
import sentryPage from '../../../plugins/sentry/src/fixtures/issuesListPage1.json';
import sentryOrganizations from '../../../plugins/sentry/src/fixtures/organizationsCloudPage.json';
import { PLUGIN_MANIFEST as SENTRY_MANIFEST } from '../../../plugins/sentry/src/manifest';
import { SENTRY_ACTION_IDS, SENTRY_CONNECTED_ACCOUNT_ID, SENTRY_CONNECTED_ACCOUNT_PURPOSE, SENTRY_CONTRIBUTION_ID, SENTRY_PLUGIN_ID } from '../../../plugins/sentry/src/sentryContracts';
import { TELEMETRY_REGRESSION_WORKFLOW_V1 } from '../../../plugins/telemetry/src/regressionWorkflow';
import { SETTLE_INCIDENTS_ACTION_ID, SENTRY_ISSUE_STATUS_ACTION } from '../../../plugins/telemetry/src/regressionActionIds';
import { TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1, TriageListEntriesResultV1Schema } from '../../../plugins/triage/src/actions/listEntriesProtocol';
import { TRIAGE_TASKS_CREATE_ACTION_LOCAL_ID_V1, TriageCreateTaskActionResultV1Schema } from '../../../plugins/triage/src/actions/tasksProtocol';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from '../../../plugins/triage/src/internalTasks/configuration';
import { PLUGIN_MANIFEST as TRIAGE_MANIFEST } from '../../../plugins/triage/src/manifest';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { applyTrustedLocalPluginFixture } from '../../src/testkit/externalSessionLiveLifecycleFixture';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { repoRootDir } from '../../src/testkit/paths';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { startConnectedAccountTlsRecordingProxy, writeConnectedAccountTlsProxyPreload, type ConnectedAccountTlsResponse } from '../../src/testkit/providers/connectedAccountTlsRecordingProxy';
import { createRunDirs } from '../../src/testkit/runDir';
import { sleep, waitFor } from '../../src/testkit/timing';
import { execGit } from '../../src/testkit/uiE2e/gitRepoFixtures';

const dirs = createRunDirs({ runLabel: 'work-loop-incident-task-spine' });
let database: Awaited<ReturnType<typeof startDatabaseWorkbenchPostgres>> | undefined;
let fixture: Awaited<ReturnType<typeof startProjectDaemonFixture>> | undefined;
let account: Awaited<ReturnType<Awaited<ReturnType<typeof startProjectDaemonFixture>>['createAccount']>>;
let starterKeys: readonly string[];

beforeAll(async () => {
  database = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  fixture = await startProjectDaemonFixture({
    testDir: dirs.testDir('incident'), dbProvider: 'postgres',
    personActionSurface: 'coreAction',
    personActionClient: { connectUiPersonActionClient, connectUiSignedInActionClient },
    serverEnv: {
      DATABASE_URL: database.homeDatabaseUrl,
      SERVER_ROLE: 'api',
      HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
      HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
      HAPPIER_FEATURE_DEPLOYMENTS__ENABLED: '1',
      HAPPIER_USAGE_MODEL_PRICE_FETCH_ENABLED: 'false',
    },
  });
  account = await fixture.createAccount('work-loop-incident');
  const response = await account.executeAsPerson('workflow.starters.list', {});
  if (!response.ok) throw createActionExecuteFailureError(response);
  starterKeys = WorkflowStartersListResultV1Schema.parse(response.result).examples.map(starter => starter.key);
}, 360_000);

afterAll(async () => {
  try { await fixture?.stop(); } finally { await database?.stop(); }
});

it('offers maintenance starters through the signed-in Workflow Action', () => {
  expect(starterKeys).toEqual(expect.arrayContaining(['daily-self-repair', 'repo-hygiene-sweep']));
});

it('resolves the incident and labelled queue starters and persists the incident draft', () => account.withPersonActionClient(async execute => {
  expect(starterKeys).toEqual(expect.arrayContaining(['fix-an-incident', 'work-a-labelled-queue']));
  async function resolveStarter(key: string) {
    const response = await execute('workflow.starters.resolve', { key });
    if (!response.ok) throw createActionExecuteFailureError(response);
    return WorkflowStartersResolveResultV1Schema.parse(response.result);
  }
  const queue = await resolveStarter('work-a-labelled-queue');
  const incident = await resolveStarter('fix-an-incident');
  expect(queue).toMatchObject({ status: 'ready', example: { eventSeed: {
    eventRef: { pluginId: 'happier.triage', localId: 'task-labeled' },
    initialFilter: { v: 1, all: [{ op: 'contains', field: '/labels', value: 'agent-ok' }] },
  } } });
  expect(incident).toMatchObject({ status: 'ready', example: { definition: {
    inputs: expect.arrayContaining([expect.objectContaining({ name: 'taskId', required: true })]),
    finalOutput: { producer: { blockId: 'work' }, path: ['open-pr', 'pullRequest', 'url'] },
  } } });
  if (incident.status !== 'ready') throw new Error('Incident starter did not resolve');
  // Save the exact built-in through signed Action ingress. Reference and Action
  // input validation on that path can reject a draft that resolved successfully.
  const definitionId = randomUUID();
  const actionId = 'workflow.definition.create';
  const saved = await execute(actionId, {
    definitionId, definition: incident.example.definition,
    metadata: { title: 'Fix an incident' },
  }, { presentUserConfirmation: { actionId } });
  if (!saved.ok) throw createActionExecuteFailureError(saved);
  const loaded = await execute('workflow.definition.get', { definitionId });
  if (!loaded.ok) throw createActionExecuteFailureError(loaded);
  const definition = WorkflowDefinitionGetResultV1Schema.parse(loaded.result);
  expect(definition.definitionId).toBe(definitionId);
  expect(definition.definition).toEqual(incident.example.definition);
}));

it('releases the Run slot at PR open and closes the linked incident after deployment', async () => {
  if (!fixture) throw new Error('The incident Home is required');
  const home = fixture;
  // The source Machine needs the same Account graphs as an installed CLI for Workflow child Actions.
  const { prepareSourceCliPluginUiArtifacts } = await import('../../../../apps/cli/scripts/prepareSourcePluginUiArtifacts.mjs');
  expect(await prepareSourceCliPluginUiArtifacts({
    repoRoot: repoRootDir(), workspaceNames: ['plugins-triage', 'plugins-sentry', 'plugins-scm-github', 'plugins-telemetry'],
  })).toMatchObject({ pluginFailures: [] });
  const testDir = dirs.testDir('journey');
  const githubOwner = 'work-loop-fixture';
  const githubRepository = 'incident';
  const githubRepositoryId = 77;
  const repository = `${githubOwner}/${githubRepository}`;
  const cloneUrl = `https://github.com/${repository}.git`;
  const repo = join(testDir, 'checkout');
  const mergeCheckout = join(testDir, 'merge-checkout');
  const dockerDir = join(testDir, 'docker-boundary');
  const docker = await createOwnServerDockerBoundary(dockerDir);
  const baselineImage = await docker.registerImage('checkout', 'baseline');
  const cleanImage = await docker.registerImage('checkout', 'clean');
  type Image = typeof baselineImage;
  const compose = (image: Image) => JSON.stringify({
    services: { checkout: { image: image.registryReference,
      environment: Object.fromEntries(TELEMETRY_EXPORT_ENVIRONMENT_KEYS_V1.map(key => [key, null])),
    } },
  });
  const gitHosting = await startGitSmartHttpFixture({});
  onTestFinished(gitHosting.close);
  const bare = gitHosting.bareRepositoryPath;
  await mkdir(repo);
  execGit(repo, ['clone', bare, '.']);
  const runGit = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const git = (...args: string[]) => runGit(repo, args);
  git('config', 'user.name', 'Incident fixture');
  git('config', 'user.email', 'incident@example.test');
  await writeFile(join(repo, 'README.md'), 'Checkout incident fixture\n');
  await writeFile(join(repo, 'compose.yaml'), compose(baselineImage));
  git('add', '.');
  git('commit', '-m', 'Initial checkout');
  git('push', 'origin', 'main');
  git('remote', 'set-url', 'origin', cloneUrl);
  await mkdir(mergeCheckout);
  execGit(mergeCheckout, ['clone', bare, '.']);
  const mergeGit = (...args: string[]) => runGit(mergeCheckout, args);
  mergeGit('config', 'user.name', 'Incident fixture');
  mergeGit('config', 'user.email', 'incident@example.test');

  const githubToken = `github_pat_${randomUUID()}`;
  const sentryToken = `sentry-${randomUUID()}`;
  const fingerprint = (token: string) => `sha256:${createHash('sha256').update(token).digest('hex')}`;
  const sentryHost = 'us.sentry.io';
  const pullPath = `/repos/${repository}/pulls`;
  const sentryOrg = sentryOrganizations.body.find(row => row.id === '7701')!;
  const issuePath = `/api/0/organizations/${sentryOrg.id}/issues/${sentryIssue.body.id}/`;
  const sentryWrites: string[] = [];
  let issueStatus = 'unresolved';
  let pull: { head: string; base: string; title: string; body: string; headSha: string; url: string; mergeSha?: string } | undefined;
  const proxy = await startConnectedAccountTlsRecordingProxy({
    additionalDnsNames: ['github.com', 'api.github.com', sentryHost],
    async responseForRequest(request, { rawBody }): Promise<ConnectedAccountTlsResponse> {
      const { hostname, pathname, search } = new NodeURL(request.path, `https://${request.connectTarget}`);
      const method = request.method;
      if (hostname === 'github.com' && pathname.startsWith(`/${repository}.git/`)) {
        const gitPath = pathname.slice(`/${repository}.git/`.length);
        const infoRefs = method === 'GET' && gitPath === 'info/refs';
        const packRequest = method === 'POST' && (gitPath === 'git-upload-pack' || gitPath === 'git-receive-pack');
        if (infoRefs || packRequest) {
          const forwarded = await fetch(`${gitHosting.url}/${gitPath}${search}`, {
            method, redirect: 'error',
            ...(packRequest ? { headers: { 'Content-Type': `application/x-${gitPath}-request` }, body: new Uint8Array(rawBody) } : {}),
          });
          return { statusCode: forwarded.status, body: null, rawBody: Buffer.from(await forwarded.arrayBuffer()),
            headers: { 'content-type': forwarded.headers.get('content-type') ?? 'application/octet-stream' } };
        }
      }
      if (hostname === sentryHost && request.authorizationFingerprint === fingerprint(sentryToken)) {
        const headers = { link: `<https://${sentryHost}${pathname}>; rel="next"; results="false"` };
        if (pathname === '/api/0/organizations/') return { statusCode: 200, headers, body: [{
          ...sentryOrg, links: { ...sentryOrg.links, regionUrl: `https://${sentryHost}` },
        }] };
        if (pathname === `/api/0/organizations/${sentryOrg.id}/issues/`) {
          return { statusCode: 200, headers, body: [{ ...sentryPage.body[0], ...sentryIssue.body, status: issueStatus }] };
        }
        if (pathname === issuePath) {
          if (method === 'PUT') {
            const { status } = JSON.parse(request.body);
            if (status !== 'resolved' && status !== 'unresolved') return { statusCode: 422, body: { detail: 'Unexpected status' } };
            issueStatus = status;
            sentryWrites.push(status);
          }
          return { statusCode: 200, body: { ...sentryIssue.body, status: issueStatus } };
        }
      }
      if (hostname === 'api.github.com' && request.authorizationFingerprint === fingerprint(githubToken)) {
        if (pathname === '/user') return { statusCode: 200, body: { id: 1116, login: 'incident-fixture' },
          headers: { 'x-oauth-scopes': 'repo' } };
        if (pathname === `/repos/${repository}`) return { statusCode: 200, body: {
          id: githubRepositoryId, owner: { login: githubOwner }, name: githubRepository,
          full_name: repository, default_branch: 'main', private: false,
        } };
        if (pathname === `/repos/${repository}/events`) return { statusCode: 200, body: [] };
        if (pathname === `${pullPath}/1/merge` && method === 'PUT' && pull && !pull.mergeSha) {
          mergeGit('fetch', 'origin');
          mergeGit('merge', '--no-ff', `origin/${pull.head}`, '-m', 'Merge incident pull request');
          mergeGit('push', 'origin', pull.base);
          pull.mergeSha = mergeGit('rev-parse', 'HEAD').trim();
          return { statusCode: 200, body: { sha: pull.mergeSha, merged: true } };
        }
        if (pathname === pullPath && method === 'POST' && !pull) {
          const { base, head, title, body } = JSON.parse(request.body);
          const headSha = runGit(bare, ['rev-parse', '--verify', `refs/heads/${head}`]);
          pull = { base, head, title, body, headSha, url: `https://github.com/${repository}/pull/1` };
        }
        const view = pull && { id: 122, number: 1, title: pull.title, body: pull.body, html_url: pull.url,
          base: { ref: pull.base, repo: { id: githubRepositoryId, full_name: repository } },
          head: { ref: pull.head, sha: pull.headSha, repo: { id: githubRepositoryId, full_name: repository } }, merged: Boolean(pull.mergeSha),
          state: pull.mergeSha ? 'closed' : 'open', merge_commit_sha: pull.mergeSha ?? null };
        if (pathname === pullPath) return method === 'POST'
          ? { statusCode: view ? 201 : 422, body: view }
          : { statusCode: 200, body: view ? [view] : [] };
        if (pathname === `${pullPath}/1` && view) return { statusCode: 200, body: view };
        if (pathname === `/repos/${repository}/commits/${pull?.headSha}/check-runs`) {
          return { statusCode: 200, body: { total_count: 0, check_runs: [] } };
        }
        if (pathname === `/repos/${repository}/commits/${pull?.headSha}/status`) {
          return { statusCode: 200, body: { state: 'pending', total_count: 0, statuses: [] } };
        }
      }
      return { statusCode: 404, body: { message: 'Unexpected incident provider request' } };
    },
  });

  type ProviderFetch = (input: Parameters<typeof fetch>[0],
    init?: RequestInit & { dispatcher?: import('undici').Dispatcher }) => ReturnType<typeof fetch>;
  const undici: { fetch: ProviderFetch; ProxyAgent: typeof import('undici').ProxyAgent } =
    createRequire(new NodeURL('../../../../apps/cli/package.json', import.meta.url))('undici/index.js');
  const dispatcher = new undici.ProxyAgent({ uri: proxy.url, requestTls: { ca: await readFile(proxy.caCertPath) } });
  const originalFetch = globalThis.fetch;
  const originalUndiciFetch = undici.fetch;
  const providerHosts = ['github.com', 'api.github.com', sentryHost];
  const isProvider = (input: string | URL | Request) => {
    const url = typeof input === 'object' && 'url' in input ? input.url : String(input);
    return providerHosts.includes(new NodeURL(url).hostname);
  };
  globalThis.fetch = (input, init) => isProvider(input) ? originalUndiciFetch(input, { ...init, dispatcher }) : originalFetch(input, init);
  undici.fetch = (input, init) => originalUndiciFetch(input, isProvider(input) ? { ...init, dispatcher } : init);
  let ui: Awaited<ReturnType<typeof connectUiTriageActionClient>> | undefined;
  let stopWorkload: (() => Promise<void>) | undefined;
  try {
    const native = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'native'),
      captureEnvironmentKeys: [], logFullStdin: false, scenario: 'incident-workflow' });
    const preload = await writeConnectedAccountTlsProxyPreload(testDir, proxy, providerHosts);
    // Git's host transport reads its own config file. The proxy preserves the
    // advertised GitHub URL while sending real Git requests to the local repository.
    const gitConfig = join(testDir, 'gitconfig');
    git('config', '--file', gitConfig, 'http.https://github.com.proxy', proxy.url);
    git('config', '--file', gitConfig, 'http.https://github.com.sslCAInfo', proxy.caCertPath);
    await home.claimHomeOwner(account);
    const machine = await home.enrollDaemon(account, { workspaceDir: repo, env: {
      PATH: `${dockerDir}${delimiter}${process.env.PATH ?? ''}`,
      NODE_OPTIONS: `${home.sourceOptions} --import ${preload}`,
      HAPPIER_CLAUDE_PATH: native.executablePath, HAPPIER_FEATURE_DEPLOYMENTS__ENABLED: '1',
      HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
      GIT_CONFIG_GLOBAL: gitConfig, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
      GH_TOKEN: '', GITHUB_TOKEN: '', GH_ENTERPRISE_TOKEN: '', GITHUB_ENTERPRISE_TOKEN: '',
    } });
    const { serverId, machineId } = machine.target;
    const project = { machineId, directory: repo };
    const machineTarget = { kind: 'machine' as const, machineId };
    const connected = await connectUiTriageActionClient({ ...home.personActionConnection,
      accountSecret: account.auth.accountSigningSeed, withAccountLifecycle: true, additionalPlugins: [
        { packageName: githubPackage.name, manifest: GITHUB_MANIFEST, activate: activateGithub },
        { packageName: sentryPackage.name, manifest: SENTRY_MANIFEST, activate: activateSentry },
      ],
    });
    ui = connected;
    await waitFor(connected.isAccountReady, { context: 'Incident Account readiness' });
    type ActionId = Parameters<typeof account.executeAsPerson>[0];
    type PersonContext = Parameters<typeof account.executeAsPerson>[2];
    function personContext(context: PersonContext = {}) {
      return { ...context, surface: 'ui' as const, authority: 'present_user' as const,
        actionCaller: { kind: 'host' as const }, serverId: connected.serverId, serverIdentityId: serverId,
        actionRequestId: context.actionRequestId ?? randomUUID() };
    }
    const executePerson = (actionId: ActionId, input: unknown, context?: PersonContext) =>
      connected.executeConfirmed(actionId, input, personContext(context));
    const person = async (actionId: ActionId, input: unknown, defaultSessionId?: string) => {
      const result = await executePerson(actionId, input, {
        ...(actionId === 'workflow.run.start' ? { externalActionTarget: { ...machineTarget, project } } : {}),
        defaultSessionId, executionRunTargetMachineId: machineId });
      if (!result.ok) throw new Error(`${actionId}: ${JSON.stringify(result)}`);
      return result.result;
    };
    const invoke = (pluginId: string, localId: string, input: unknown) => person('action.invoke', { action: { pluginId, localId }, input });
    const reviewed = async (actionId: ActionId, input: unknown) => {
      const result = await account.executeReviewed(actionId, input,
        { externalActionTarget: machineTarget, presentUserConfirmation: { actionId } }, executePerson);
      if (!result.ok) throw new Error(`${actionId}: ${JSON.stringify(result)}`);
      return result.result;
    };
    async function connect(service: { pluginId: string; localId: string }, modeId: string, fields: Record<string, string>,
      values?: Record<string, string>) {
      const begun = connectOutput['connectedServices.authentication.beginConnect'].parse(await person(
        'connectedServices.authentication.beginConnect', { service, modeId }));
      if (begun.status === 'configurationRequired' && values) {
        const configured = connectOutput['connectedServices.configuration.replace'].parse(await person(
          'connectedServices.configuration.replace', { target: { kind: 'attempt', attemptId: begun.attemptId },
            expectedRevision: null, values, secretValues: {} }));
        expect(await person('connectedServices.authentication.continueConnect', {
          attemptId: begun.attemptId, expectedConfigurationRevision: configured.revision,
        })).toMatchObject({ status: 'awaitingManual' });
      } else if (begun.status !== 'awaitingManual') {
        throw new Error(`Connect ${service.pluginId}: ${begun.status}`);
      }
      const result = connectOutput['connectedServices.authentication.submitManual'].parse(await person(
        'connectedServices.authentication.submitManual', { attemptId: begun.attemptId, fields }));
      if (result.status !== 'connected') {
        const reads = proxy.entries().filter(request => request.method === 'GET' && request.connectTarget.startsWith(
          service.pluginId === GITHUB_PLUGIN_ID ? 'api.github.com:' : `${sentryHost}:`,
        ));
        throw new Error(`Connect ${service.pluginId}: ${result.status} after ${reads.length} fixture reads`);
      }
      await connected.waitForConnectedAccountProfile(result.account);
      return result.account;
    }
    const github = await connect(GITHUB_CONNECTED_ACCOUNT_SERVICE, 'fine-grained-pat', { [GITHUB_TOKEN_CREDENTIAL_KEY]: githubToken });
    const sentry = await connect({ pluginId: SENTRY_PLUGIN_ID, localId: SENTRY_CONNECTED_ACCOUNT_ID }, SENTRY_CLOUD_MODE_ID,
      { [SENTRY_TOKEN_CREDENTIAL_KEY]: sentryToken }, { [SENTRY_REGION_CONFIGURATION_FIELD]: 'us' });
    for (const [consumer, purpose, connectedAccount] of [
      [{ pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID }, SCM_HOSTING_CONNECTED_ACCOUNT_PURPOSE_ID, github],
      [{ pluginId: SENTRY_PLUGIN_ID, localId: SENTRY_ACTION_IDS.listInstances }, SENTRY_CONNECTED_ACCOUNT_PURPOSE, sentry],
    ] as const) {
      expect(await person('connectedServices.purposes.default.set', {
        purpose: { consumer, purpose }, target: { kind: 'account', account: connectedAccount },
      })).toMatchObject({ applied: true });
    }
    const discovery = TriageListInstancesResultV1Schema.parse(await invoke(SENTRY_PLUGIN_ID, SENTRY_ACTION_IDS.listInstances, { v: 1 }));
    if (discovery.kind !== 'complete' || !discovery.candidates[0]) throw new Error(`Sentry discovery: ${JSON.stringify(discovery)}`);
    const sentrySource = { pluginId: SENTRY_PLUGIN_ID, localId: SENTRY_CONTRIBUTION_ID };
    const configured = TriageSourceAdministrationActionResultV1Schema.parse(await invoke(TRIAGE_MANIFEST.id,
      TRIAGE_SOURCES_ADMINISTER_ACTION_LOCAL_ID_V1, { v: 1, kind: 'create', source: sentrySource, draft: discovery.candidates[0] }));
    expect(configured).toMatchObject({ kind: 'active' });
    const entries = TriageListEntriesResultV1Schema.parse(await invoke(TRIAGE_MANIFEST.id, TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1,
      { v: 1, sources: { kind: 'allConfigured' }, limit: 20, order: 'newest' }));
    const error = entries.window.rows.find(row => row.entryRef.source.pluginId === SENTRY_PLUGIN_ID);
    if (!error) throw new Error(`Configured Sentry issue did not appear: ${JSON.stringify(entries)}`);
    const internal = INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance;
    const created = TriageCreateTaskActionResultV1Schema.parse(await invoke(TRIAGE_MANIFEST.id, TRIAGE_TASKS_CREATE_ACTION_LOCAL_ID_V1, {
      v: 1, source: internal.source, sourceInstanceId: internal.sourceInstanceId, kindId: 'task',
      fields: { title: 'Prevent charging expired checkouts' },
      originError: { entryRef: error.entryRef, display: { title: sentryIssue.body.title, scopeLabel: sentryOrg.slug } },
    }));
    if (created.kind !== 'createdAndLinkAttempted' || created.originErrorLink !== 'linked'
      || created.creation.kind !== 'applied') throw new Error(`Incident creation: ${JSON.stringify(created)}`);
    const taskEntry = { ...created.creation.observation.localRef, source: internal.source };
    const viewerAccountId = readAccountIdFromToken(account.auth.token);
    if (!viewerAccountId) throw new Error('The signed-in Account has no subject');
    const createdTask = internalTaskAddressFromRefV1(taskEntry, viewerAccountId);
    if (!createdTask) throw new Error('Triage did not return an owner-qualified Task');
    const task = createdTask;
    const readTask = async () => {
      const read = InternalTaskReadOutputSchema.parse(await person('tasks.internal.read', task));
      if (read.status !== 'applied') throw new Error(`Task read: ${JSON.stringify(read)}`);
      return read.todo;
    };
    expect(await readTask()).toMatchObject({ state: 'unstarted' });
    console.info('F5 incident Task and origin link saved');

    await applyTrustedLocalPluginFixture({ daemonPort: machine.daemon.state.httpPort,
      controlToken: machine.daemon.state.controlToken, pluginRoot: join(repoRootDir(), 'packages/plugins/telemetry'),
      pluginId: 'happier.telemetry', interactionId: 'f5-install-collector' });
    const roles = MachineRolesGetResultV1Schema.parse(await person('machines.roles.get', machine.target));
    if (roles.status !== 'ready') throw new Error(`Machine roles: ${JSON.stringify(roles)}`);
    expect(await reviewed('machines.roles.set', { ...machine.target, expectedPolicy: roles.policy,
      expectedMetadataVersion: roles.metadataVersion, policy: { active: [...roles.policy.active, DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1] },
    })).toMatchObject({ status: 'applied' });
    const resources = MachineResourcesPolicyGetResultV1Schema.parse(await person('machines.resources.policy.get', machine.target));
    if (resources.status !== 'ready') throw new Error(`Machine resources: ${JSON.stringify(resources)}`);
    expect(await reviewed('machines.resources.policy.set', { ...machine.target, expectedRevision: resources.revision,
      patch: { alerts: { disk: { threshold: { freeFraction: 0.01 } } } },
    })).toMatchObject({ status: 'applied' });
    const selector = { provider: { id: GITHUB_SCM_HOSTING_PROVIDER_ID, kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: repository, cloneUrl }, protocol: 'https' };
    const source = ProjectSourcesCreateOutputV1Schema.parse(await reviewed('projects.sources.create', {
      serverId, requestKey: randomUUID(), name: 'Checkout incident project', repository: selector,
    }));
    if (!source.ok) throw new Error(`Project Source: ${JSON.stringify(source)}`);
    const { id: projectSourceId, revision: sourceRevision } = source.source;
    const openResult = OpenProjectResultV1Schema.parse(await reviewed('projects.open', { ...machine.target,
      source: { kind: 'source', id: projectSourceId, revision: sourceRevision, selector, checkoutPath: repo },
      materialization: { kind: 'attach' },
    }));
    if (openResult.kind !== 'opened') throw new Error(`Project checkout: ${JSON.stringify(openResult)}`);
    const { workspace, directory } = openResult;
    const env = DeploymentEnvironmentCreateResultV1Schema.parse(await reviewed('deployments.environments.create', {
      serverId, projectSourceId, requestKey: randomUUID(), name: 'Checkout staging',
      retainPreviousDeployments: 2, definition: { from: 'repository', ref: 'main', compose: {
        path: 'compose.yaml', profiles: [], services: ['checkout'], primaryService: 'checkout',
      } }, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
      controllerMachineId: machineId, buildMachineId: machineId,
    }));
    if (!env.ok) throw new Error(`Environment: ${JSON.stringify(env)}`);
    const address = { serverId, environmentId: env.environmentId };
    const identity = MachineInstallationIdentityV1Schema.parse(JSON.parse(await readFile(join(machine.homeDir, 'installation-identity.json'), 'utf8')));
    const target = DeploymentActionOutputSchemasV1['deployments.targets.link'].parse(await reviewed('deployments.targets.link', {
      ...address, expectedRevision: env.revision, requestKey: randomUUID(), targetId: 'own-server', role: 'runtime',
      machines: [{ machineId, installationId: identity.installationId }],
    }));
    if (!target.ok) throw new Error(`Deployment target: ${JSON.stringify(target)}`);
    const { targetLinkId } = target;
    const telemetry = await connected.executePresented('deployments.environments.telemetry.set', { ...address, expectedRevision: target.revision,
      collector: { machineId }, capabilities: { metrics: true, appLlmCost: true, exceptions: false },
    }, personContext());
    expect(telemetry).toMatchObject({ ok: true, result: { ok: true, state: 'redeploy_required' } });
    console.info('F5 incident Environment and collector configured');

    const settings = await fetch(`${home.server.baseUrl}/v3/automations/settings`, { method: 'PUT',
      headers: { Authorization: `Bearer ${account.auth.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ maxActiveRunsPerMachine: 1 }),
    });
    expect(settings.ok).toBe(true);
    expect(AutomationV3SettingsSchema.parse(await settings.json())).toMatchObject({ maxActiveRunsPerMachine: 1 });
    const { sessionId } = await home.assertKnownGoodSessionControl(account, machine);
    expect(SessionMessageSendResultV1Schema.parse(await person('session.message.send', {
      sessionId, localId: randomUUID(), reply: 'wait', timeoutSeconds: 65,
      message: 'Investigate the customer report of a charge for an expired checkout.',
    }))).toMatchObject({ status: 'replied', outcome: { kind: 'answer' } });
    const claude = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
    const startRun = async (source: unknown, inputs: unknown, roleOverrides?: unknown, subject?: WorkflowRunStartRequestV1['subject']) => {
      const request = WorkflowRunStartRequestV1Schema.parse({
        runId: randomUUID(), executionTarget: { kind: 'detached_run' }, source, inputs, roleOverrides, subject,
      });
      const result = WorkflowActionOutputSchemasV1['workflow.run.start'].parse(await person('workflow.run.start', request, sessionId));
      return result.run.id;
    };
    const history = async (runId: string) => WorkflowActionOutputSchemasV1['workflow.run.invocations.list'].parse(
      await person('workflow.run.invocations.list', { runId, includeContent: true })).invocationDetails ?? [];
    async function terminal(runId: string) {
      const waited = WorkflowActionOutputSchemasV1['workflow.run.wait'].parse(await person('workflow.run.wait',
        { runId, conditions: ['terminal', 'attention'], timeoutSeconds: 120 }));
      const rows = await history(runId);
      expect(waited, JSON.stringify(rows.map(row => ({ block: row.progress.invocationPath.blockId,
        lifecycle: row.index.lifecycle, reason: row.progress.reason })))).toMatchObject({
        observation: 'terminal', run: { state: 'succeeded' },
      });
      return rows;
    }
    for (const actionId of ['tasks.internal.transition', 'scm.pullRequest.get', 'scm.log.list',
      SCM_REMOTE_PUSH_ACTION_ID_V1, SCM_PULL_REQUEST_OPEN_OR_REUSE_ACTION_ID_V1, WORKFLOW_TRIGGER_ADD_ACTION_ID,
      SETTLE_INCIDENTS_ACTION_ID, `${SENTRY_ISSUE_STATUS_ACTION.pluginId}/actions/${SENTRY_ISSUE_STATUS_ACTION.localId}`] as const) {
      expect(await person('actions.policy.set', { actionId, audience: 'agent', mode: 'allowed' })).toMatchObject({ actionId, mode: 'allowed' });
    }
    const starter = WorkflowStartersResolveResultV1Schema.parse(await person('workflow.starters.resolve', { key: 'fix-an-incident' }));
    if (starter.status !== 'ready') throw new Error(`Incident starter: ${JSON.stringify(starter)}`);
    async function saveWorkflow(definition: unknown, title: string) {
      const definitionId = randomUUID();
      await person('workflow.definition.create', { definitionId, definition, metadata: { title } });
      const saved = WorkflowDefinitionGetResultV1Schema.parse(await person('workflow.definition.get', { definitionId }));
      return { kind: 'saved', definitionId: saved.definitionId, revision: saved.revision } as const;
    }
    const incident = await saveWorkflow(starter.example.definition, 'Fix an incident');
    const incidentRun = await startRun(incident, {
      ...task, taskEntry, environment: address, base: 'main', reviewEngine: 'claude',
    }, [{ roleId: 'builder', engine: { agentTargetKey: 'agent:happier.agent.claude/claude' } }], {
      entryRef: taskEntry, sourceInstanceId: internal.sourceInstanceId, sourceInstanceRowId: INTERNAL_TASK_SOURCE_RECORD_V1.rowId,
      lastKnownLocator: created.creation.observation.locator,
    });
    console.info('F5 incident starter admitted', incidentRun);
    const incidentRows = await terminal(incidentRun);
    for (const block of ['take-task', 'investigate', 'review', 'fix', 'publish', 'open-pr']) {
      expect(incidentRows.find(row => row.progress.invocationPath.blockId === block)?.index.lifecycle, block).toBe('completed');
    }
    expect(incidentRows.find(row => row.progress.invocationPath.blockId === 'take-task')?.progress.result)
      .toMatchObject({ status: 'applied', todo: { id: task.taskId, state: 'started' } });
    if (!pull) throw new Error('The Run did not publish a real pushed branch to the GitHub boundary');
    expect(await readTask()).toMatchObject({ state: 'ready_for_review', handoff: {
      prRef: { url: pull.url }, sentryIssueId: error.entryRef.entryId,
      deployTo: { environmentId: address.environmentId, projectSourceId },
    } });
    const next = await startRun({ kind: 'inline', definition: { version: 1, defaults: { agentTarget: claude }, blocks: [
      { kind: 'step', id: 'slot', document: { text: 'Confirm the staging workspace is available.', references: [], attachments: [] },
        input: [], execution: { conversation: { kind: 'fresh' } }, result: { kind: 'text' } },
    ] } }, {});
    expect((await terminal(next)).find(row => row.progress.invocationPath.blockId === 'slot')?.index.lifecycle).toBe('completed');
    expect(await readTask()).toMatchObject({ state: 'ready_for_review' });
    expect(pull.mergeSha).toBeUndefined();
    console.info('F5 PR open and Machine slot reused while Task is in review');

    const windowMs = 10_000;
    let rollingOut = false;
    async function deploy(sha: string, image: Image) {
      rollingOut = true;
      const result = DeploymentActionOutputSchemasV1['deployments.deploy'].parse(await reviewed('deployments.deploy', {
        ...address, targetLinkId, sha, requestKey: randomUUID(),
      }));
      if (!result.ok || !('deploymentId' in result)) throw new Error(`Deployment: ${JSON.stringify(result)}`);
      expect(result.state).toBe('succeeded');
      expect(await docker.readRunningImageConfig('checkout')).toBe(image.configDigest);
      await stopWorkload?.();
      rollingOut = false;
      await exportWindow();
      return result.deploymentId;
    }
    async function exportWindow() {
      const env = await docker.readRuntimeEnvironment('checkout');
      if (!env.OTEL_EXPORTER_OTLP_ENDPOINT || !env.OTEL_EXPORTER_OTLP_HEADERS) {
        throw new Error('Checkout deployment did not receive its collector endpoint and credentials');
      }
      const url = new NodeURL('/v1/metrics', env.OTEL_EXPORTER_OTLP_ENDPOINT);
      const socketPath = await docker.readPrivateRelaySocketPath(url.hostname);
      const headers = Object.fromEntries(env.OTEL_EXPORTER_OTLP_HEADERS.split(',').map(header => {
        const equals = header.indexOf('=');
        return [header.slice(0, equals), decodeURIComponent(header.slice(equals + 1))];
      }));
      const traffic = new AbortController();
      const started = Date.now();
      let exportedThrough = started;
      let failure: unknown;
      const running = (async () => {
        let from = started;
        while (!traffic.signal.aborted) {
          await sleep(1000);
          if (traffic.signal.aborted) break;
          const until = Date.now();
          const point = {
            startTimeUnixNano: String(BigInt(from) * 1_000_000n),
            timeUnixNano: String(BigInt(until) * 1_000_000n), count: '1', explicitBounds: [0.01, 0.1],
            bucketCounts: ['1', '0', '0'],
            attributes: [{ key: 'http.request.method', value: { stringValue: 'POST' } },
              { key: 'http.route', value: { stringValue: '/checkout' } }],
          };
          from = until;
          try {
            const status = await new Promise<number>((resolve, reject) => {
              const request = requestHttp({ socketPath, path: url.pathname, method: 'POST', signal: traffic.signal,
                headers: { ...headers, Host: url.host, 'Content-Type': 'application/json' } }, response => {
                response.once('error', reject);
                response.once('end', () => resolve(response.statusCode ?? 502));
                response.resume();
              });
              request.once('error', reject);
              request.end(JSON.stringify({ resourceMetrics: [{
                resource: { attributes: [{ key: 'service.name', value: { stringValue: 'checkout' } },
                  { key: 'service.instance.id', value: { stringValue: 'checkout-one' } }] },
                scopeMetrics: [{ scope: { name: 'incident-checkout' }, metrics: [
                  { name: 'http.server.request.duration', unit: 's', histogram: { aggregationTemporality: 1, dataPoints: [point] } },
                ] }],
              }] }));
            });
            if (status !== 200) throw new Error(`Checkout metrics export returned ${status}`);
            exportedThrough = until;
          } catch (error) {
            if (!rollingOut && !traffic.signal.aborted) throw error;
          }
        }
      })().catch(error => { failure = error; });
      stopWorkload = async () => {
        traffic.abort();
        await running;
        if (failure) throw failure;
      };
      await waitFor(() => {
        if (failure) throw failure;
        return exportedThrough >= started + windowMs;
      }, { failFast: true, context: 'Checkout deployment observation window', timeoutMs: 30_000 });
    }
    const baseline = await deploy(git('rev-parse', 'HEAD'), baselineImage);
    const merged = await undici.fetch(`https://api.github.com${new NodeURL(pull.url).pathname.replace('/pull/', '/pulls/').replace(/^\//, '/repos/')}/merge`, {
      method: 'PUT', headers: { Authorization: `Bearer ${githubToken}` },
    });
    expect(merged.status).toBe(200);
    const mergedSha = mergeGit('rev-parse', 'HEAD');
    expect(await merged.json()).toMatchObject({ merged: true, sha: mergedSha });
    await writeFile(join(mergeCheckout, 'compose.yaml'), compose(cleanImage));
    mergeGit('add', 'compose.yaml');
    mergeGit('commit', '-m', `Roll out ${cleanImage.registryReference}`);
    mergeGit('push', 'origin', 'main');
    const releaseSha = mergeGit('rev-parse', 'HEAD');
    mergeGit('merge-base', '--is-ancestor', mergedSha, releaseSha);
    await promisify(execFile)('git', ['-c', `include.path=${gitConfig}`, 'fetch', 'origin'], { cwd: repo });
    const clean = await deploy(releaseSha, cleanImage);
    console.info('F5 merged fix deployed and exported metrics', { mergedSha, releaseSha, deploymentId: clean });

    const definition = structuredClone(TELEMETRY_REGRESSION_WORKFLOW_V1.definition);
    const occurrence = definition.blocks[0];
    const compare = occurrence?.kind === 'if' ? occurrence.otherwise?.[0] : undefined;
    if (compare?.kind !== 'action') throw new Error('Telemetry comparison block missing');
    const { healthCheck: _healthCheck, ...environment } = compare.input;
    compare.input = { ...environment, windowMs: { kind: 'literal', value: windowMs },
      serviceName: { kind: 'literal', value: 'checkout' }, measure: { kind: 'literal',
        value: { kind: 'route', routes: [{ method: 'POST', route: '/checkout' }], statistic: 'p95' } } };
    const regressionRecipe = await saveWorkflow(definition, 'Checkout deployment comparison');
    // F16 exercises the deployment Event and scheduler. Here the person starts
    // the saved comparison, which reads the receipts from the serving Environment.
    const comparisonRun = await startRun(regressionRecipe, { environment: address,
      folder: { id: workspace.workspaceId, createdAtMs: 1, serverId, machineId, rootPath: workspace.rootPath },
      diagnosis: { kind: 'model', launch: { executionTarget: { serverId, machineId },
        directory: { kind: 'path', path: directory }, agentTarget: claude } },
    });
    const rows = await terminal(comparisonRun);
    const settlement = rows.find(row => row.progress.invocationPath.blockId === 'settle-incidents-clean');
    expect(rows.find(row => row.progress.invocationPath.blockId === 'compare')?.progress.result)
      .toMatchObject({ status: 'comparable', liveDeploymentId: clean, previousDeploymentId: baseline, projectSourceId });
    expect(settlement?.index.lifecycle, `Settle clean deployment ${clean}`).toBe('completed');
    expect(settlement?.progress.result).toMatchObject({ incidents: [{
      taskId: task.taskId, sentryIssueId: error.entryRef.entryId, prRef: { url: pull.url }, sentry: { kind: 'applied' },
    }] });
    expect(await readTask()).toMatchObject({ id: task.taskId, state: 'completed', handoff: {
      deploymentId: clean, mergeCommitSha: mergedSha,
    } });
    expect(sentryWrites).toEqual(['resolved']);
    console.info('F5 deployment comparison closed the Task and resolved the issue');
  } finally {
    globalThis.fetch = originalFetch;
    undici.fetch = originalUndiciFetch;
    try { await stopWorkload?.(); } finally {
      try { await ui?.close(); } finally {
        try { await dispatcher.close(); } finally { await proxy.stop(); }
      }
    }
  }
});
