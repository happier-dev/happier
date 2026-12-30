import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { delimiter, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { create as createTar } from 'tar';
import { connectUiActionClient } from '@happier-tests/ui-action-client';
import { getAgentCliRuntimeSpec } from '@happier-dev/agents';
import { MachineSetupPlanResultV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MachineSetupApplyResultV1Schema } from '@happier-dev/protocol/machines/setup/machineSetupOperationV1';
import { ActionOperationGetV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import { WorkflowActionOutputSchemasV1, WorkflowRunGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { safeBashSingleQuote } from '@happier-dev/cli-common/ssh';

import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });
const testDir = run.testDir(`team-setup-agents-${randomUUID()}`);
let fixture: TeamSetupFFixture | undefined;
let ui: Awaited<ReturnType<typeof connectUiActionClient>> | undefined;
let machineId: string;
let credentials: Parameters<typeof connectUiActionClient>[0]['credentials'];
let github: Server | undefined;
let downloads = 0;
let releaseChecks = 0;
let denyRelease = false;
let account: Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;
let nativeLog: string;
let nativeScript: string;

async function githubFixture(): Promise<string | undefined> {
  if (process.platform !== 'linux' && process.platform !== 'darwin') return undefined;
  const managed = getAgentCliRuntimeSpec('codex')?.managedInstall;
  if (managed?.kind !== 'github_release_binary') throw new Error('Expected a Codex downloaded from its GitHub releases');
  if (process.arch !== 'x64' && process.arch !== 'arm64') throw new Error('Unsupported fixture architecture');
  const assetName = managed.assetNameByPlatform?.[process.platform][process.arch];
  const entries = managed.archiveEntriesByPlatform?.[process.platform];
  if (!assetName || !entries) throw new Error('Expected bundled Codex package layout');
  const packageDir = join(testDir, 'github-package');
  for (const entry of entries) {
    const path = join(packageDir, entry.archivePath);
    await mkdir(dirname(path), { recursive: true });
    // Only the external provider's downloaded executables are fixtures. The
    // checksum, extraction, execution, inventory and Happier owners stay real.
    await writeFile(path, '#!/bin/sh\nprintf "codex 0.162.1\\n"\n', { mode: 0o755 });
  }
  const archive = join(testDir, assetName);
  await createTar({ cwd: packageDir, file: archive, gzip: true }, entries.map(entry => entry.archivePath));
  const binary = await readFile(archive);
  // Happier follows the vendor's stable release (74ab195e0db), so the fixture names one.
  const releaseTag = 'rust-v0.162.1';
  const downloadPath = `/${managed.githubRepo}/releases/download/${releaseTag}/${assetName}`;
  const digest = createHash('sha256').update(binary).digest('hex');
  github = createServer((request, response) => {
    if (request.url === downloadPath) {
      downloads += 1;
      response.writeHead(200, { 'content-length': binary.length }); response.end(binary); return;
    }
    if (request.url === `/repos/${managed.githubRepo}/releases/latest`) {
      releaseChecks += 1;
      if (denyRelease) {
        response.writeHead(403, { 'x-ratelimit-remaining': '0' }); response.end('Fixture GitHub rate limit'); return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ tag_name: releaseTag, assets: [{ name: assetName,
        browser_download_url: `https://github.com${downloadPath}`, digest: `sha256:${digest}` }] }));
      return;
    }
    response.writeHead(404); response.end();
  });
  await new Promise<void>(resolve => github!.listen(0, '127.0.0.1', resolve));
  const address = github.address();
  if (!address || typeof address === 'string') throw new Error('Missing GitHub fixture address');
  const bootstrap = join(testDir, 'github-transport.mjs');
  await writeFile(bootstrap, `import https from 'node:https';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
const original = https.request.bind(https);
https.request = (url, options, callback) => {
  const target = typeof url === 'string' ? new URL(url) : url instanceof URL ? url : null;
  return target?.hostname === 'github.com' && target.pathname.startsWith('/openai/codex/releases/')
    || target?.hostname === 'api.github.com' && target.pathname.startsWith('/repos/openai/codex/releases/')
    ? http.request(new URL(target.pathname, ${JSON.stringify(`http://127.0.0.1:${address.port}`)}), options, callback)
    : original(url, options, callback);
};
syncBuiltinESMExports();
`);
  return pathToFileURL(bootstrap).href;
}

beforeAll(async () => {
  const features = { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1' };
  fixture = await startTeamSetupFFixture({ testDir, serverEnv: { ...features,
    ...(process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL ? { DATABASE_URL: process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL } : {}) } });
  account = await fixture.createAccount('member');
  const githubBootstrap = await githubFixture();
  const userHome = join(testDir, 'user-home');
  await mkdir(userHome, { recursive: true });
  // This Machine starts without an external Agent; never discover or alter a
  // developer's system Codex while exercising the real managed installer.
  const agentPath = (process.env.PATH ?? '').split(delimiter).filter(directory =>
    !['codex', 'codex.cmd', 'codex.exe'].some(name => existsSync(join(directory, name)))).join(delimiter);
  const enrolled = await fixture.enrollDaemon(account, { env: {
    ...features,
    HOME: userHome, USERPROFILE: userHome, PATH: agentPath,
    NODE_OPTIONS: [fixture.sourceOptions, ...(githubBootstrap ? ['--import', githubBootstrap] : [])].join(' '),
    HAPPIER_BACKEND_CLI_SOURCE_PREFERENCES_JSON: JSON.stringify({ codex: 'managed-first' }),
  } });
  machineId = enrolled.target.machineId;
  nativeLog = join(enrolled.workspaceDir, 'agent-native-setup.log');
  nativeScript = `printf 'setup-once\\n' >> ${safeBashSingleQuote(nativeLog)}`;
  credentials = account.uiCredentials;
});

// Each test connects after the shared UI device reset has run.
beforeEach(async () => {
  ui = await connectUiActionClient({ serverUrl: fixture!.server.baseUrl, credentials });
  try {
    await waitFor(() => ui!.isAccountReady() && ui!.isMachineActive(machineId), { timeoutMs: 60_000 });
  } catch (cause) {
    throw new Error(`UI readiness failed: ${JSON.stringify({ accountReady: ui.isAccountReady(),
      machineActive: ui.isMachineActive(machineId) })}`, { cause });
  }
  const control = await action('machines.setup.plan', { homeId: ui.serverId, machineId, mode: 'effects',
    sources: [{ kind: 'direct', setup: { scripts: [{ body: 'printf "known-good setup plan\\n"' }] } }],
  });
  expect(control).toMatchObject({ ok: true, result: { recipePlans: [] } });
  if (!control.ok) throw new Error(control.errorCode);
  const controlPlan = MachineSetupPlanResultV1Schema.parse(control.result);
  const admittedControl = await action('machines.setup.apply', { homeId: ui.serverId, machineId, targets: [{
    homeId: ui.serverId, machineId, desiredRevision: controlPlan.desiredRevision, sources: controlPlan.sources,
    exclusions: controlPlan.exclusions, recipePlans: controlPlan.recipePlans ?? [], appChildren: controlPlan.appChildren,
  }] }, true);
  expect(admittedControl.ok).toBe(true);
  if (!admittedControl.ok) throw new Error(admittedControl.errorCode);
  const controlReceipt = MachineSetupApplyResultV1Schema.parse(admittedControl.result);
  await expect(action('action.operations.get', { serverId: ui.serverId, machineId, operationId: controlReceipt.operationId, waitForTerminal: true }))
    .resolves.toMatchObject({ ok: true, result: { kind: 'found', operation: { state: 'succeeded' } } });
});

afterEach(async () => { await ui?.close(); ui = undefined; });

afterAll(async () => {
  const failures: unknown[] = [];
  for (const close of [() => ui?.close(), () => fixture?.stop()]) {
    try { await close(); } catch (error) { failures.push(error); }
  }
  if (github) {
    github.closeAllConnections();
    await new Promise<void>(resolve => github!.close(() => resolve()));
  }
  if (failures.length) throw new AggregateError(failures, 'Agent setup fixture cleanup failed');
});

async function action(id: string, input: unknown, confirmed = false) {
  if (!ui) throw new Error('UI Action client not started');
  return (confirmed ? ui.executeConfirmed : ui.execute)(id as Parameters<typeof ui.execute>[0], input,
    { surface: 'ui', authority: 'present_user', serverId: ui.serverId, actionCaller: { kind: 'host' } });
}

it('TS.E.agents lowers declared agents to catalog children through the real Machine plan Action', async () => {
  const planned = await action('machines.setup.plan', {
    homeId: ui!.serverId, machineId, mode: 'effects',
    sources: [{ kind: 'direct', setup: { items: [{ kind: 'agent', agentId: 'team-setup/missing-agent' }] } }],
  });
  expect(planned).toMatchObject({ ok: true, result: {
    recipePlans: [],
    appChildren: [{ sourceIndex: 0, itemIndex: 0, actionId: 'machines.agents.install', input: {
      machineId, agentId: 'team-setup/missing-agent', intent: 'install', waitForTerminal: true, consent: { vendorRecipe: true },
    } }],
  } });
});

it.skipIf(process.platform !== 'linux' && process.platform !== 'darwin')('TS.E.agents retains native failure, retries only incomplete work and reconnects to catalog readiness', async () => {
  denyRelease = true;
  const failedPlan = await action('machines.setup.plan', { homeId: ui!.serverId, machineId, mode: 'effects',
    sources: [{ kind: 'direct', setup: { items: [{ kind: 'agent', agentId: 'codex' }], scripts: [{ body: nativeScript }] } }],
  });
  expect(failedPlan.ok).toBe(true);
  if (!failedPlan.ok) throw new Error(failedPlan.errorCode);
  const first = MachineSetupPlanResultV1Schema.parse(failedPlan.result);
  const failedApply = await action('machines.setup.apply', { homeId: ui!.serverId, machineId, targets: [{
    homeId: ui!.serverId, machineId, desiredRevision: first.desiredRevision, sources: first.sources,
    exclusions: first.exclusions, recipePlans: first.recipePlans ?? [], appChildren: first.appChildren,
  }] }, true);
  expect(failedApply.ok).toBe(true);
  if (!failedApply.ok) throw new Error(failedApply.errorCode);
  const failedReceipt = MachineSetupApplyResultV1Schema.parse(failedApply.result);
  const failedObservation = await action('action.operations.get', {
    serverId: ui!.serverId, machineId, operationId: failedReceipt.operationId, waitForTerminal: true,
  });
  expect(failedObservation, JSON.stringify(failedObservation)).toMatchObject({ ok: true, result: { kind: 'found', operation: { state: 'failed',
      error: { errorCode: 'native_effect_failed', setupRetry: { runId: expect.any(String), invocationId: expect.any(String) } } } } });
  // The operation keeps the reason as its message and Retry, not the installer's private details.
  expect(releaseChecks).toBe(1);
  expect(downloads).toBe(0);
  expect(await readFile(nativeLog, 'utf8')).toBe('setup-once\n');
  denyRelease = false;
  const planned = await action('machines.setup.plan', { homeId: ui!.serverId, machineId, mode: 'effects',
    sources: [{ kind: 'direct', setup: { items: [{ kind: 'agent', agentId: 'codex' }, { kind: 'agent', agentId: 'codex' }],
      scripts: [{ body: nativeScript }] } }],
  });
  expect(planned.ok).toBe(true);
  if (!planned.ok) throw new Error(planned.errorCode);
  const plan = MachineSetupPlanResultV1Schema.parse(planned.result);
  expect(plan.appChildren).toHaveLength(1);
  expect(downloads).toBe(0);
  // Applying a settled Setup again is a full reapply. The failed step's own Retry continues only what is left.
  const failedOperation = ActionOperationGetV1ResponseSchema.parse(failedObservation.ok ? failedObservation.result : undefined);
  const setupRetry = failedOperation.kind === 'found' ? failedOperation.operation.error?.setupRetry : undefined;
  if (!setupRetry) throw new Error('The failed Setup offers no Retry');
  const observed = await account.execute('workflow.run.invocations.get', setupRetry);
  if (!observed.ok) throw new Error(observed.errorCode);
  const detail = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(observed.result);
  const stopped = await account.execute('workflow.run.get', { runId: setupRetry.runId });
  if (!stopped.ok) throw new Error(stopped.errorCode);
  const { run: failedRun } = WorkflowRunGetResultV1Schema.parse(stopped.result);
  const retry = detail.invocation.recoveryAvailability?.retry;
  if (retry?.kind !== 'available') throw new Error('The failed Agent installation cannot be retried');
  const retried = await account.execute('workflow.run.invocations.retry', {
    runId: setupRetry.runId, expectedRevision: failedRun.revision, invocation: { recordId: setupRetry.invocationId },
    causalInvocationIds: retry.causalInvocationIds, conversation: 'fresh_agent', input: { kind: 'original' },
  });
  expect(retried, JSON.stringify(retried)).toMatchObject({ ok: true, result: { disposition: 'accepted' } });
  expect(await account.execute('workflow.run.wait', { runId: setupRetry.runId, conditions: ['terminal'] }))
    .toMatchObject({ ok: true, result: { run: { state: 'succeeded' } } });
  expect(downloads).toBe(1);
  expect(await readFile(nativeLog, 'utf8')).toBe('setup-once\n');
  await ui!.close();
  ui = await connectUiActionClient({ serverUrl: fixture!.server.baseUrl, credentials });
  await expect(action('machines.agents.list', { machineId, agentId: 'codex', refresh: true }))
    .resolves.toMatchObject({ ok: true, result: { items: [expect.objectContaining({ agentId: 'codex', installed: true,
      version: '0.162.1' })] } });
  expect(downloads).toBe(1);
});
