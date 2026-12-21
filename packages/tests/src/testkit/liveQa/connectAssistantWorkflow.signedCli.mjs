/**
 * Exercise the saved Approval Profile and a real Provider through a detached Workflow.
 * Run through hstack-exec on an approved, encrypted QA Home with an installed Codex CLI.
 * Pass --home-url, --home-sha, --codex-path and --account-report; provide the QA
 * OpenRouter key on stdin. The report records the disposable Account for erasure.
 * --check-config validates inputs without opening a connection or reading stdin.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  'home-url': { type: 'string' },
  'home-sha': { type: 'string' },
  'codex-path': { type: 'string' },
  'account-report': { type: 'string' },
  'check-config': { type: 'boolean' },
} });
const basis = process.cwd();
const homeUrl = new URL(values['home-url'] ?? '');
const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(homeUrl.hostname);
assert.equal(homeUrl.href, homeUrl.origin + '/');
assert(homeUrl.protocol === 'https:' || (isLoopback && homeUrl.protocol === 'http:'));
const home = homeUrl.origin;
const homeSha = values['home-sha'];
const codex = values['codex-path'];
const accountReport = values['account-report'];
assert.match(homeSha ?? '', /^[a-f0-9]{40}$/u, 'Supply the observed Home source revision');
assert(codex, 'Supply the installed Codex executable');
assert(accountReport, 'Supply the fixture Account report path');
if (values['check-config']) process.exit(0);
const source = path => import(pathToFileURL(resolve(basis, path)).href);
const [authKit, {readAccountIdFromToken}, {formatRecoveryKey}, {runCliJson}, {startTestDaemon},
  workflow, {ActionApprovalRequestCreatedResultSchema}, {buildBackendTargetKeyV2}] = await Promise.all([
  source('packages/tests/src/testkit/auth.ts'),
  source('apps/cli/src/cloud/decodeJwtPayload.ts'),
  source('packages/protocol/src/auth/recoveryKey.ts'),
  source('packages/tests/src/testkit/uiE2e/cliJson.ts'),
  source('packages/tests/src/testkit/daemon/daemon.ts'),
  source('packages/protocol/src/workflows/actionsV1.ts'),
  source('packages/protocol/src/actions/actionExecutionResult.ts'),
  source('packages/protocol/src/backends/targets/backendTargetRefV2.ts'),
]);

const log = (step, facts = {}) => console.log(JSON.stringify({step, ...facts}));
const known = value => typeof value === 'string' && /^[a-zA-Z0-9_./:-]{1,125}$/u.test(value) ? value : null;
const qualifiedOpenRouter = 'happier.provider.openrouter/openrouter';
const fixtureId = randomUUID();
const testDir = await mkdtemp(join(tmpdir(), 'connect-remaining-profile-c42-'));
const cliHomeDir = join(testDir, 'cli');
const workspace = join(testDir, 'project');
await mkdir(workspace, {recursive: true});
const env = { ...process.env, CI: '1', HAPPIER_HOME_DIR: cliHomeDir, HAPPIER_SERVER_URL: home,
  HAPPIER_WEBAPP_URL: home, HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1',
  HAPPIER_CODEX_PATH: codex, HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
  HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1' };
delete env.TSX_TSCONFIG_PATH;
const cli = (label, args, stdin) => runCliJson({testDir, cliHomeDir, serverUrl: home, webappUrl: home,
  label, args: [...args, '--json'], launchOptions: {preferSourceEntrypoint: true, skipSharedDepsBuild: true},
  env, timeoutMs: null, acceptedExitCodes: [1, 2, 3], ...(stdin === undefined ? {} : {stdin})});
function expectCli(receipt) {
  assert(receipt.ok, known(receipt.error?.code) ?? known(receipt.kind));
  return receipt.data;
}
let stage = 'Home preflight';
let homeId;
let auth;
let accountId;
let machineId;
let workspaceRef;
let daemon;
let connectionId;
let secretId;
let runId;
let runRevision;
let terminal = false;
const action = async (id, input, {machine = false, project = false, yes = true, label = id} = {}) =>
  expectCli(await cli(label, ['actions', 'invoke', id, '--server-id', homeId, '--input-json', JSON.stringify(input),
    ...(machine || project ? ['--machine-id', machineId] : []),
    ...(project ? ['--project-directory', workspace, '--workspace-ref-id', workspaceRef] : []),
    ...(yes ? ['--yes'] : [])]));
const settleApproval = async (value, label) => {
  const approval = ActionApprovalRequestCreatedResultSchema.safeParse(value);
  if (!approval.success) return value;
  const decision = await action('approval.request.decide', {artifactId: approval.data.artifactId, decision: 'approve'},
    {label: label + '-approval'});
  assert.equal(decision.status, 'executed', known(decision.errorCode));
  assert.equal(decision.execution?.ok, true, known(decision.execution?.errorCode));
  log(label + ' approved', {artifactId: approval.data.artifactId, decision: decision.status});
  return decision.execution.result?.result ?? decision.execution.result;
};

try {
  const featuresResponse = await fetch(new URL('/v1/features', home), {redirect: 'error'});
  assert.equal(featuresResponse.status, 200);
  const features = await featuresResponse.json();
  homeId = features.capabilities.serverIdentity.serverIdentityId;
  assert.equal(features.features.workflows.enabled, true);
  assert.equal(features.features.providers.enabled, true);
  assert.equal(features.capabilities.encryption.defaultAccountMode, 'e2ee');
  const sourceSha = execFileSync('git', ['-C', basis, 'rev-parse', 'HEAD'], {encoding: 'utf8'}).trim();
  log(stage, {homeId, homeSha, sourceSha, scratch: testDir});

  stage = 'disposable signed Account and daemon';
  auth = await authKit.createTestAuth(home);
  accountId = readAccountIdFromToken(auth.token);
  assert(accountId);
  await appendFile(accountReport, `- Disposable Workflow Account \`${accountId}\` on Home \`${homeId}\` created.\n`);
  log('disposable Account created', { accountId, homeId });
  await authKit.createPqEnrolledTestAccount(home, homeId, auth);
  auth = await authKit.createTestAccountRecoveryAuth(home, auth, 'ml-dsa-65');
  const recovery = JSON.stringify({v: 1, secrets: {recoveryKey: formatRecoveryKey(auth.accountSigningSeed)}});
  const signedIn = expectCli(await cli('signed-recovery', ['auth', 'recovery-key', 'login', '--secrets-json-stdin'], recovery));
  machineId = signedIn.machineId;
  assert.equal(typeof machineId, 'string');
  daemon = await startTestDaemon({testDir, happyHomeDir: cliHomeDir, requireMachineControlReady: true, env});
  log(stage, {accountId, machineId, pid: daemon.state.pid});

  stage = 'open exact Project';
  const opened = await settleApproval(await action('projects.open', {serverId: homeId, machineId,
    source: {kind: 'folder', path: workspace}, materialization: {kind: 'attach'}}, {machine: true}), 'project-open');
  assert.equal(opened.kind, 'opened');
  workspaceRef = opened.workspace.workspaceId;
  const getProject = rows => rows?.find(item => item.workspaceAddress?.workspaceId === workspaceRef)?.project;
  const project = getProject((await action('projects.list', {})).items);
  assert.equal(project?.serverId, homeId);
  assert.equal(typeof project.projectKey, 'string');
  log(stage, {workspaceRef, projectKey: project.projectKey});

  stage = 'save and reopen Ask approval profile';
  const policy = {name: 'C42 saved Project read Ask', unlistedDefault: 'off', actions: {
    'projects.list': {enabled: true, approvalRequiredSurfaces: ['agent', 'mcp', 'cli', 'rpc', 'api', 'plugin', 'ui', 'voice']},
  }};
  const profileId = (await action('actions.policy.set', {profileChange: {kind: 'create', profile: policy}})).profileChange.id;
  const profiles = await action('actions.policy.get', {profiles: true});
  const reopenedProfile = profiles.profiles.find(row => row.id === profileId);
  assert.equal(reopenedProfile?.profile.id, profileId);
  assert.equal(reopenedProfile.profile.actions['projects.list'].approvalRequiredSurfaces.includes('agent'), true);
  log(stage, {profileId, revision: reopenedProfile.revision});

  stage = 'create authorized Saved Secret from stdin';
  const key = readFileSync(0, 'utf8').trim();
  assert(key.length > 0);
  const savedSecret = expectCli(await cli('create-saved-secret', ['actions', 'invoke', 'secrets.create',
    '--name', 'C42 OpenRouter fixture', '--kind', 'apiKey', '--yes'], key + '\n'));
  secretId = (savedSecret.result ?? savedSecret).secretId;
  assert.equal(typeof secretId, 'string');
  log(stage, {created: true});
  stage = 'OpenRouter Provider enrollment';
  await settleApproval(expectCli(await cli('provider-add', ['providers', 'add', qualifiedOpenRouter,
    '--saved-secret-id', secretId])), 'provider-add');
  stage = 'reopen enrolled OpenRouter connection';
  const inventory = expectCli(await cli('provider-list', ['providers', 'list']));
  const connections = inventory.connections.filter(row => row.contributionKey === qualifiedOpenRouter);
  assert.equal(connections.length, 1);
  connectionId = connections[0].connectionId;
  assert.equal(typeof connectionId, 'string');
  await settleApproval(expectCli(await cli('provider-enable', ['providers', 'enable', connectionId, '--machine', machineId])), 'provider-enable');
  const probe = await settleApproval(expectCli(await cli('provider-test', ['providers', 'test', connectionId,
    '--machine', machineId])), 'provider-test');
  log(stage, {connectionId, probe: known(probe.status)});
  stage = 'model discovery';
  const catalog = expectCli(await cli('provider-models', ['providers', 'models', connectionId, '--machine', machineId]));
  const choices = ['openai/gpt-5-nano', 'openai/gpt-5-mini', 'openai/gpt-5.4-nano'];
  const modelId = choices.find(id => catalog.models.some(model => model.id === id));
  assert(modelId, 'Configured small Responses models absent in the served catalog');
  log(stage, {modelId, modelCount: catalog.models.length});

  stage = 'confirm the selected Codex Provider pairing';
  const agentTarget = {kind: 'agent', identity: {pluginId: 'happier.agent.codex', localId: 'codex'}};
  const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
  const projection = () => action('providers.models.projection', {machineId, agentTargetKey,
    sourceConnectionId: connectionId, mode: 'management'}, {machine: true});
  const findModel = models => {
    assert.equal(models.status, 'success', known(models.error?.code));
    const group = models.groups.find(item => item.connectionId === connectionId
      && item.rows.some(row => row.descriptor.id === modelId));
    assert(group, 'Codex model missing from the actual OpenRouter compatibility projection');
    return {group, row: group.rows.find(row => row.descriptor.id === modelId)};
  };
  const {group, row} = findModel(await projection());
  if (row.compatibility.result.status === 'experimental' && !row.compatibility.confirmed) {
    const scope = row.compatibility.result.confirmationScope;
    await settleApproval(await action('providers.models.experimental.confirm', {
      action: 'confirmExperimental', machineId, connectionId, expectedConnectionRevision: group.connectionRevision,
      agentTargetKey, modelId: scope.kind === 'model' ? scope.modelId : null,
      ...(row.confirmationSource?.catalogSourceKey ? {catalogSourceKey: row.confirmationSource.catalogSourceKey} : {}),
      compatibilityFingerprint: row.compatibility.compatibilityFingerprint,
    }, {machine: true}), 'codex-model-compatibility');
  }
  const confirmed = findModel(await projection()).row;
  assert.equal(confirmed.compatibility.confirmed, true);
  log(stage, {connectionId, modelId, compatibility: confirmed.compatibility.result.status, confirmed: true});

  stage = 'save Workflow and reopen its exact revision';
  const modelSelection = {v: 2, updatedAt: Date.now(), ref: {source: 'account_provider_connection',
    agentTargetKey, providerConnectionId: connectionId, modelId}};
  const marker = `C42_PROVIDER_${fixtureId.replaceAll('-', '').slice(0, 12)}`;
  const definition = {version: 1, inputs: [], blocks: [
    {kind: 'action', id: 'approved-project-read', actionId: 'projects.list',
      execution: {approvalProfileId: profileId}, input: {}},
    {kind: 'step', id: 'provider', name: 'Respond through OpenRouter',
      document: {text: `Reply with exactly this text and no other text: ${marker}. Do not use any tools.`, references: [], attachments: []},
      execution: {agentTarget, modelSelection, projectContext: {projectRef: project}}, input: [], result: {kind: 'text'}},
  ], finalOutput: {kind: 'result', producer: {blockId: 'provider', scope: {kind: 'current'}}, path: []}};
  const saved = workflow.WorkflowDefinitionCreateResultV1Schema.parse(await action('workflow.definition.create', {
    definitionId: randomUUID(), metadata: {title: 'C42 saved Project and Provider'}, definition,
  }, {project: true}));
  const reopened = workflow.WorkflowDefinitionGetResultV1Schema.parse(await action('workflow.definition.get', {
    definitionId: saved.definitionId,
  }, {project: true}));
  assert.deepEqual(reopened.revision, saved.revision);
  assert.equal(reopened.definition.blocks[0].execution.approvalProfileId, profileId);
  assert.deepEqual(reopened.definition.blocks[1].execution.modelSelection.ref, modelSelection.ref);
  log(stage, {definitionId: saved.definitionId, revision: reopened.revision, profileId, connectionId, modelId});

  stage = 'start saved Workflow';
  const requestedRunId = randomUUID();
  const run = workflow.WorkflowRunStartResultV1Schema.parse(await settleApproval(await action('workflow.run.start', {
    runId: requestedRunId, source: {kind: 'saved', definitionId: reopened.definitionId, revision: reopened.revision},
    inputs: {}, executionTarget: {kind: 'detached_run'},
  }, {project: true}), 'workflow-start')).run;
  assert.equal(run.id, requestedRunId);
  runId = run.id;
  runRevision = run.revision;
  log(stage, {runId, state: run.state});

  const invocations = async label => workflow.WorkflowInvocationListResultV1Schema.parse(await action('workflow.run.invocations.list', {
    runId, includeContent: true,
  }, {project: true, label})).invocationDetails;
  const wait = (conditions, label) => action('workflow.run.wait', {
    runId, conditions, timeoutSeconds: 100,
  }, {project: true, label}).then(result => workflow.WorkflowRunWaitResultV1Schema.parse(result));
  const find = (rows, blockId) => rows?.find(row => row.progress.invocationPath.blockId === blockId);

  stage = 'saved profile holds Project effect';
  const waiting = await wait(['attention', 'terminal'], 'before-approval');
  runRevision = waiting.run.revision;
  const before = await invocations('held-progress');
  const held = find(before, 'approved-project-read');
  log('pre-approval observation', {observation: waiting.observation, runState: waiting.run.state,
    readLifecycle: held?.index.lifecycle, code: known(held?.progress.reason?.code),
    followingLifecycle: find(before, 'provider')?.index.lifecycle});
  assert.equal(waiting.observation, 'needs_attention');
  assert.equal(held?.index.lifecycle, 'waiting_for_approval');
  assert.equal(held.progress.execution.kind, 'action');
  assert.equal(held.progress.result, undefined);
  const approval = ActionApprovalRequestCreatedResultSchema.parse(held.progress.execution.output);
  assert.notEqual(find(before, 'provider')?.index.lifecycle, 'completed');
  const decided = await action('approval.request.decide', {artifactId: approval.artifactId, decision: 'approve'});
  assert.equal(decided.status, 'executed');
  log(stage, {runId, approvalArtifactId: approval.artifactId, decision: decided.status});

  stage = 'real Provider effect after approval';
  const settled = await wait(['terminal'], 'after-approval');
  runRevision = settled.run.revision;
  terminal = settled.observation === 'terminal';
  const after = await invocations('finished-progress');
  const projectRead = find(after, 'approved-project-read');
  const generated = find(after, 'provider');
  log('provider terminal observation', {runId, state: settled.run.state, observation: settled.observation,
    projectReadState: projectRead?.index.lifecycle, providerState: generated?.index.lifecycle,
    providerExecutionKind: generated?.progress.execution?.kind, providerCode: known(generated?.progress.reason?.code),
    providerRunId: generated?.progress.execution?.runId, code: known(settled.run.errorCode)});
  assert(terminal);
  assert.equal(settled.run.state, 'succeeded');
  assert.equal(projectRead?.index.lifecycle, 'completed');
  assert.equal(getProject(projectRead.progress.result?.items)?.projectKey, project.projectKey);
  assert.equal(generated?.index.lifecycle, 'completed');
  assert.equal(generated.progress.execution.kind, 'detached_run');
  assert([marker, marker + '.'].includes(settled.result));
  assert.equal(generated.progress.result, settled.result);
  log(stage, {runId, providerRunId: generated.progress.execution.runId, profileId, projectKey: project.projectKey,
    connectionId, modelId, projectRead: true, providerTextMatched: true});
} catch (error) {
  log(stage, {failure: error?.name, code: known(error?.code),
    diagnostic: !error?.issues ? known(error?.message) : undefined,
    issues: error?.issues?.map(issue => ({code: issue.code, path: issue.path})),
    actual: known(error?.actual), expected: known(error?.expected)});
  process.exitCode = 1;
} finally {
  if (runId && !terminal) await action('workflow.run.cancel', {runId, machineId, expectedRevision: runRevision}, {project: true}).then(
    receipt => log('cancel disposable Workflow', {status: known(receipt.status)}),
    error => log('cancel disposable Workflow', {code: known(error.code), failure: error.name}));
  if (connectionId) await cli('provider-remove', ['providers', 'remove', connectionId]).then(result =>
    settleApproval(expectCli(result), 'provider-remove')).then(
    result => log('remove disposable Provider connection', {connectionId,
      removed: result?.status === 'success' && result?.action === 'delete' || result?.connectionId === connectionId || result?.removed === true}),
    error => log('remove disposable Provider connection', {failure: error.name}));
  if (secretId) await cli('delete-saved-secret', ['actions', 'invoke', 'secrets.delete', '--secret-id', secretId, '--yes']).then(
    result => log('remove disposable Saved Secret', {ok: result.ok, code: known(result.error?.code)}),
    error => log('remove disposable Saved Secret', {failure: error.name}));
  if (daemon) await daemon.stop().then(
    () => log('stop disposable daemon', {pid: daemon.state.pid, stopped: true}),
    error => {log('stop disposable daemon', {failure: error.name, pid: daemon.state.pid}); process.exitCode = 1;});
  if (auth) {
    const erased = await fetch(new URL('/v1/auth/account/delete', home), {redirect: 'error', method: 'POST',
      headers: {authorization: 'Bearer ' + auth.token, 'content-type': 'application/json'},
      body: JSON.stringify({confirmation: 'DELETE'})}).catch(() => null);
    log('erase disposable Account', {accountId, status: erased?.status,
      code: known((await erased?.json().catch(() => null))?.error)});
    await appendFile(accountReport, `- Workflow Account \`${accountId}\` erasure returned HTTP ${erased?.status ?? 'unavailable'}.\n`);
    if (erased?.status !== 200) process.exitCode = 1;
    auth.accountSigningSeed?.fill(0);
    auth.accountMachineKey?.fill(0);
  }
}
