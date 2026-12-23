/**
 * F16 on an origin-backed QA bed with a matching prepared daemon and local Docker.
 *
 * ./apps/stack/bin/hstack-exec --local --heavyweight-admission --class=playwright-ui -- node \
 *   --conditions=happier-source --import ./packages/cli-common/registerSourceRuntime.mjs \
 *   packages/tests/src/testkit/liveQa/databaseWorkbench.regression.browserCli.mjs \
 *   --bed-url=https://APP --home-url=https://HOME --loaded-sha=OBSERVED_SHA --daemon-stack=/absolute/daemon-stack \
 *   --home-stack=APP_SEAT_STACK --app-asset=/path/to/the/served/entry.js
 *
 * Run on the Home worker with HAPPIER_STACK_STORAGE_DIR pointing at the seat's Stack state.
 * Supply the observed App entry for the same run.
 * For an entry without a content-addressed filename, include --app-asset-sri=sha256-BASE64.
 *
 * Own creates and seeds its disposable database. For Neon or Supabase, specify
 * --provider, --database-uri-file and, if required, --database-ca-file. Use a
 * disposable project with the shipments fixture and the f16-<provider>-row27
 * tracking code. Compose mounts the Saved Secret as a protected runtime file.
 * Feed the local DeepSeek credential into this command on stdin for hosted runs.
 * The product Connect flow consumes it directly. The external database fixture
 * stays with the caller. Add --check-config for a no-network argument check.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, open, readFile as readBundleMetadata, rm, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { constants, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';

import { expect } from '@playwright/test';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID } from '../../../../../packages/protocol/src/actions/workflowTriggerActionIds.ts';

import { databaseWorkbenchConfiguration, retireDatabaseWorkbenchEnvironment, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';

const fixture = new URL('./fixtures/dbwReleaseRegression/', import.meta.url);

const diagnosisAgentTargetKey = 'agent:happier.agent.opencode/opencode';
const diagnosisModelId = 'deepseek-flash';
const diagnosisEffort = 'low';
const databaseLoginSecret = 'harbor_database_url';
const databaseLoginPath = `/run/secrets/${databaseLoginSecret}`;
const harborReleaseHeader = 'x-db-workbench-release';



async function readInstalledStarter(target) {
  const owner = resolve(target.worker.repoDir, 'apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs');
  const { readIndexedBundledDeclarationManifest, withIndexedBundledDeclaration } = await import(pathToFileURL(owner).href);
  const file = resolve(target.sourceRepo, 'apps/cli/assets/bundled-plugin-manifests/telemetry.json');
  const full = readIndexedBundledDeclarationManifest(file).contributes.workflows.find(entry => entry.id === 'regression-check');
  const definition = withIndexedBundledDeclaration(file, summary => summary.workflowDefinitionsById['regression-check']);
  assert.ok(definition && full?.definition);
  assert.deepEqual(definition, full.definition);
  const diagnose = definition.blocks[0].otherwise[1].then[0].then[0].always[0];
  assert.ok(diagnose.input.some(input => input.kind === 'input' && input.name === 'configuration'
    && input.path?.join('.') === 'measure'), 'Installed regression starter must pass the configured measure');
  return { ...full, definition };
}

async function loadBundleOwner(target, sourcePath) {
  const metadata = JSON.parse(await readBundleMetadata(resolve(target.sourceRepo, 'apps/cli/metafile.json'), 'utf8'));
  const candidates = Object.entries(metadata.outputs).filter(([filename, build]) => filename.endsWith('.js')
    && Object.keys(build.inputs).some(path => path.endsWith(sourcePath)));
  assert.equal(candidates.length, 1, sourcePath);
  const [, filename] = /(?:^|\/)(apps\/cli\/src\/chunks\/[^/]+)$/u.exec(candidates[0][0]) ?? [];
  assert.ok(filename, sourcePath);
  return import(pathToFileURL(resolve(target.sourceRepo, filename)).href);
}

async function replay(resources, config) {
    const { spec, env, capture, testDir, home, homeId, auth, accountId, signed, installationId, browserStep } = resources;
    const sourceRepo = resolve(dirname(capture.entrypoint), '../../..');
    const workerRepo = fileURLToPath(new URL('../../../../../', import.meta.url));
    const requestKey = randomUUID();
    const provider = config.values.provider;
    const ownDatabase = provider === 'Own';
    assert.equal(capture.entrypoint, resolve(sourceRepo, 'apps/cli/src/index.mjs'));
    const serverId = homeId;
    const machineId = signed.machineId;
    const target = { worker: { repoDir: workerRepo }, sourceRepo,
        createSecret(name, value) {
            const result = spawnSync(spec.command, [...spec.args, 'actions', 'invoke', 'secrets.create', '--name', name,
                '--server-id', signed.serverId, '--yes', '--json'],
            { cwd: sourceRepo, env, input: value, stdio: ['pipe', 'pipe', 'pipe'] });
            assert.equal(result.status, 0, 'Saved Secret creation failed');
        },
    };
    const scope = { fixtureDir: testDir };
    const report = row => process.stdout.write(JSON.stringify(row) + '\n');

    function invoke(_target, action, input, { onMachine = false, change = false, wait = false, review = false, purpose = '', expectedRefusal } = {}) {
        const requestId = change ? createHash('sha256').update(`${requestKey}:${action}:${purpose}`).digest('hex').slice(0, 40) : randomUUID();
        const args = [...spec.args, 'actions', 'invoke', action, '--request-id', requestId, '--input-json', JSON.stringify(input),
            '--server-id', signed.serverId, '--json'];
        if (onMachine) args.push('--machine-id', machineId);
        if (change || review) args.push('--yes');
        if (wait) args.push('--wait');
        const result = spawnSync(spec.command, args, { cwd: sourceRepo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        const envelope = result.stdout?.trim().split('\n').flatMap(line => {
            try { return [JSON.parse(line)]; } catch { return []; }
        }).at(-1);
        const body = envelope?.data;
        if (result.status === 0 && envelope?.ok === true && body?.ok !== false) return body;
        const code = body?.errorCode ?? body?.error?.code ?? envelope?.error?.code ?? body?.code
            ?? (typeof body?.error === 'string' ? body.error : undefined);
        const details = body?.error?.details ?? envelope?.error?.details ?? body?.details;
        const issues = Array.isArray(details?.issues) ? details.issues.map(({code, path, severity}) => ({code, path, severity})) : undefined;
        const cause = typeof details?.code === 'string' && /^[a-z0-9_]+$/u.test(details.code) ? details.code : undefined;
        report({ action, state: code && code === expectedRefusal ? 'absence_verified' : 'refused', status: result.status, code, requestId, cause, issues });
        if (code && code === expectedRefusal) return { expectedRefusal: code };
        process.exitCode = 1;
    }

    async function readDeploymentEventWatcher(_target, _scope, eventRef) {
        const { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityMaterializationsReadActionInputV1Schema,
            PluginAvailabilityMaterializationsReadActionOutputV1Schema } = await import('@happier-dev/protocol/plugins/availability/actions');
        const path = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'];
        const payload = PluginAvailabilityMaterializationsReadActionInputV1Schema.parse({ pluginIds: [eventRef.pluginId] });
        const response = await fetch(new URL(path, home), { method: 'POST', redirect: 'error',
            headers: { authorization: 'Bearer ' + auth.token, 'content-type': 'application/json' }, body: JSON.stringify(payload) });
        const parsed = response.ok ? PluginAvailabilityMaterializationsReadActionOutputV1Schema.safeParse(await response.json()) : null;
        const watcher = parsed?.success && parsed.data.snapshots.find(row => row.machineId === machineId)?.materializations
            .find(row => row.pluginId === eventRef.pluginId && row.enabled && row.trustState === 'trusted');
        report({ state: 'f16_watcher_http_read', httpStatus: response.status, resultParsed: parsed?.success === true, watcherAvailable: Boolean(watcher) });
        if (watcher) return { pluginId: watcher.pluginId, materializationId: watcher.materializationId };
    }

    const { DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1 } = await import('@happier-dev/protocol/machines/roles/machineRolesV1');
    const readAgent = () => invoke(target, 'machines.agents.list', { serverId, machineId }, { onMachine: true, review: true })
        ?.items?.find(entry => entry.agentId === 'opencode');
    let agent = readAgent();
    const initialAgent = agent;
    let installRequested = false;
    let originalRoles;
    const providerName = 'DBW F16 disposable DeepSeek';
    const providerSecretName = `${providerName} API key`;
    let connectionId;
    function decideProviderApproval(artifactId) {
        return invoke(target, 'approval.request.decide', { artifactId, decision: 'approve' });
    }
    function settleProviderAction(result) {
        if (result?.kind !== 'approval_request_created') return result;
        const decided = decideProviderApproval(result.artifactId);
        const execution = decided?.execution ?? decided?.request?.execution;
        assert.equal(execution?.ok, true, 'Provider effect did not execute');
        return execution.result;
    }
    function providerCli(args) {
        const result = spawnSync(spec.command, [...spec.args, 'providers', ...args, '--json'],
            { cwd: sourceRepo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        const envelope = parseProviderEnvelope(result.stdout);
        if (envelope?.data?.kind === 'approval_request_created') {
            return settleProviderAction(envelope.data);
        }
        if (result.status === 0 && envelope?.ok) return envelope.data;
        assert.fail(`Provider ${args[0]} failed: ${envelope?.error?.code ?? result.status}`);
    }
    function confirmProviderModel(connectionId) {
        const read = () => {
            const projection = invoke(target, 'providers.models.projection', {
                machineId, agentTargetKey: diagnosisAgentTargetKey, sourceConnectionId: connectionId, mode: 'management',
            }, { onMachine: true, review: true });
            assert.equal(projection?.status, 'success', projection?.error?.code ?? 'Provider compatibility projection unavailable');
            const group = projection.groups.find(row => row.connectionId === connectionId);
            const compatibility = group?.rows.find(row => row.ref.modelId === diagnosisModelId)?.compatibility;
            assert.ok(compatibility, 'Selected DeepSeek model absent from its connection');
            return { group, compatibility };
        };
        const { group, compatibility } = read();
        if (compatibility.result.status === 'experimental' && !compatibility.confirmed) {
            const scope = compatibility.result.confirmationScope;
            const result = settleProviderAction(invoke(target, 'providers.models.experimental.confirm', {
                action: 'confirmExperimental', machineId, connectionId, agentTargetKey: diagnosisAgentTargetKey,
                modelId: scope.kind === 'connection' ? null : scope.modelId,
                expectedConnectionRevision: group.connectionRevision,
                compatibilityFingerprint: compatibility.compatibilityFingerprint,
            }, { change: true, purpose: 'confirm-deepseek-flash' }));
            assert.equal(result?.status, 'success', result?.error?.code ?? 'DeepSeek compatibility review failed');
            assert.equal(read().compatibility.confirmed, true, 'DeepSeek compatibility confirmation did not reach the Machine');
        } else {
            assert.notEqual(compatibility.result.status, 'incompatible');
        }
        report({ state: 'f16_disposable_provider_compatibility_ready', modelId: diagnosisModelId,
            status: compatibility.result.status });
    }
    function parseProviderEnvelope(stdout) {
        for (const line of (stdout ?? '').trim().split('\n').reverse()) {
            try { return JSON.parse(line); } catch { /* CLI progress */ }
        }
        return undefined;
    }
    async function connectProvider() {
        const connect = spawn(spec.command, [...spec.args, 'providers', 'add', 'deepseek', '--name', providerName, '--json'],
            { cwd: sourceRepo, env, stdio: [0, 'pipe', 'ignore'] });
        let output = '';
        connect.stdout.on('data', chunk => { output += chunk; });
        const settled = new Promise((resolve, reject) => {
            connect.once('close', resolve);
            connect.once('error', reject);
        });
        try {
            for (;;) {
                const next = await Promise.race([settled.then(status => ({ status })), sleep(1000).then(() => null)]);
                if (next) {
                    const envelope = parseProviderEnvelope(output);
                    assert.ok(next.status === 0 && envelope?.ok,
                        `Provider Connect failed: ${envelope?.error?.code ?? next.status}`);
                    return envelope.data.connectionId;
                }
                const queue = invoke(target, 'approval.request.list', {
                    actionId: 'providers.connections.create_contribution', status: 'open', limit: 2,
                });
                assert.ok(queue && queue.items.length <= 1, 'Expected one Provider Connect review on this disposable Account');
                if (queue.items.length === 1) {
                    assert.ok(decideProviderApproval(queue.items[0].artifactId), 'Provider Connect approval refused');
                    const status = await settled;
                    const envelope = parseProviderEnvelope(output);
                    assert.ok(status === 0 && envelope?.ok, `Provider Connect failed: ${envelope?.error?.code ?? status}`);
                    return envelope.data.connectionId;
                }
            }
        } finally {
            if (connect.exitCode === null && connect.signalCode === null) connect.kill();
            await settled.catch(() => {});
        }
    }
    const machine = { serverId, machineId };
    try {
        if (initialAgent?.installed === false) {
            assert.equal(dirname(env.HAPPIER_MANAGED_TOOLS_ROOT), testDir, 'Managed agent tools must stay in the disposable fixture');
            installRequested = true;
            const installed = invoke(target, 'machines.agents.install', { machineId, agentId: 'opencode', intent: 'install',
                consent: { vendorRecipe: true }, waitForTerminal: true },
            { onMachine: true, change: true, purpose: 'f16-owned-opencode-install' });
            report({ state: 'f16_owned_agent_install', jobId: installed?.jobId, status: installed?.job?.status ?? installed?.status });
            agent = readAgent();
        }
        report({ state: 'f16_owner_agent_inventory', agentId: 'opencode', installed: agent?.installed, signInRequired: agent?.signIn?.required });
        if (!agent?.installed) { process.exitCode = 1; return; }
        const roles = invoke(target, 'machines.roles.get', machine, { review: true });
        if (roles?.status !== 'ready') {
            report({ state: 'f16_collector_role_unavailable', status: roles?.status });
            process.exitCode = 1;
            return;
        }
        const telemetryRole = DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1;
        if (!roles.policy.active.includes(telemetryRole)) {
            originalRoles = roles.policy;
            const changed = invoke(target, 'machines.roles.set', {
                ...machine, expectedPolicy: roles.policy, expectedMetadataVersion: roles.metadataVersion,
                policy: { active: [...roles.policy.active, telemetryRole] },
            }, { onMachine: true, change: true, purpose: 'f16-owned-collector-role' });
            report({ state: 'f16_collector_role_set', status: changed?.status });
            if (!changed?.policy?.active.includes(telemetryRole)) { process.exitCode = 1; return; }
        }
        if (!ownDatabase) {
            connectionId = await connectProvider();
            assert.ok(connectionId, 'DeepSeek connection missing');
            providerCli(['enable', connectionId, '--machine', machineId]);
            confirmProviderModel(connectionId);
            target.diagnosisConnectionId = connectionId;
            report({ state: 'f16_disposable_provider_connected', modelId: diagnosisModelId, reasoningEffort: diagnosisEffort });
        }
        await runIsolatedHarborF16(target, scope, installationId);
    } finally {
        try {
            if (connectionId) {
                providerCli(['remove', connectionId]);
                const connections = providerCli(['list']);
                assert.ok(!connections.connections.some(row => row.connectionId === connectionId));
            }
            const list = invoke(target, 'secrets.list', {}, { review: true });
            const secret = list?.secrets?.find(row => row.name === providerSecretName);
            assert.ok(list, 'Saved Secret inventory unavailable during cleanup');
            if (secret) {
                assert.ok(invoke(target, 'secrets.delete', { secretId: secret.secretId,
                    expectedUpdatedAt: secret.updatedAt }, { change: true, purpose: 'deepseek-retire' }));
                const remaining = invoke(target, 'secrets.list', { secretId: secret.secretId }, { review: true });
                assert.deepEqual(remaining?.secrets, []);
            }
            if (connectionId) report({ state: 'f16_disposable_provider_removed', secretRemoved: Boolean(secret) });
        } catch (error) {
            report({ state: 'f16_disposable_provider_cleanup_failed', error: error.name });
            process.exitCode = 1;
        }
        if (installRequested && readAgent()?.installed) {
            const removed = invoke(target, 'machines.agents.uninstall', { machineId, agentId: 'opencode' },
                { onMachine: true, change: true, purpose: 'f16-owned-opencode-remove' });
            let terminal;
            if (removed?.jobId) {
                for (;;) {
                    terminal = invoke(target, 'machines.agents.install.status', { machineId, jobId: removed.jobId },
                        { onMachine: true, review: true });
                    if (!terminal || terminal.done) break;
                    await sleep(1000);
                }
            }
            const current = readAgent();
            report({ state: 'f16_owned_agent_removal', jobId: removed?.jobId, outcome: terminal?.outcome?.kind, installed: current?.installed });
            if (terminal?.done !== true || current?.installed !== false) process.exitCode = 1;
        }
        if (originalRoles) {
            const current = invoke(target, 'machines.roles.get', machine, { review: true });
            if (current?.status === 'ready') {
                const restored = invoke(target, 'machines.roles.set', {
                    ...machine, policy: originalRoles, expectedPolicy: current.policy, expectedMetadataVersion: current.metadataVersion,
                }, { onMachine: true, change: true, purpose: 'f16-owned-collector-role-restore' });
                report({ state: 'f16_collector_role_restore', status: restored?.status });
                if (!['applied', 'satisfied', 'unchanged'].includes(restored?.status)) process.exitCode = 1;
            } else process.exitCode = 1;
        }
    }
async function loadNativePlacement(target) {
  const { resolveOwnServerDeploymentEnvironmentInstanceIdForHost } = await loadBundleOwner(target,
    'apps/cli/src/deployments/targets/ownServer/paths.ts');
  const { resolveEnvironmentComposeProjectName } = await loadBundleOwner(target,
    'apps/cli/src/workspaces/projectSetup/projectNativeResolution.ts');
  return environmentId => {
    const environmentInstanceId = resolveOwnServerDeploymentEnvironmentInstanceIdForHost(serverId, environmentId);
    const projectName = resolveEnvironmentComposeProjectName({ environmentInstanceId, services: [] });
    const native = spawnSync('docker', ['ps', '--filter', `label=com.docker.compose.project=${projectName}`,
      '--format', '{{.ID}}'], { encoding: 'utf8' });
    if (native.status !== 0) return [];
    return (native.stdout?.trim().split(/\s+/).filter(id => /^[a-f0-9]{12,64}$/.test(id)) ?? []);
  };
}

async function findHarborWeb(target, environmentId) {
  const containers = (await loadNativePlacement(target))(environmentId);
  const [web, extra] = containers.filter(id => spawnSync('docker', ['inspect', '--format',
    '{{index .Config.Labels "com.docker.compose.service"}}', id], { encoding: 'utf8' }).stdout?.trim() === 'web');
  if (!web || extra) return null;
  const inspect = template => spawnSync('docker', ['inspect', '--format', template, web], { encoding: 'utf8' }).stdout?.trim();
  const publishedPort = spawnSync('docker', ['port', web, '3000/tcp'], { encoding: 'utf8' }).stdout?.trim();
  const port = /^127\.0\.0\.1:(\d+)$/.exec(publishedPort)?.[1];
  const composeProject = inspect('{{index .Config.Labels "com.docker.compose.project"}}');
  return { id: web, inspect, composeProject, endpoint: port ? `http://127.0.0.1:${port}/shipments` : undefined };
}

function assertHarborHostedLoginFile(web) {
  const check = spawnSync('docker', ['exec', web.id, 'node', '-e', `
    const fs = require('node:fs');
    const path = process.argv[1];
    const file = fs.statSync(path);
    if (process.env.DATABASE_URL !== undefined || process.env.DATABASE_URL_FILE !== path
      || !file.isFile() || (file.mode & 0o077) !== 0 || !fs.readFileSync(path, 'utf8').trim()) process.exitCode = 1;
  `, databaseLoginPath], { stdio: 'ignore' });
  assert.equal(check.status, 0, 'Hosted runtime must read the login from a protected file');
}

async function saveHarborF16Source(target, proof, document, purpose) {
  const { environmentId, sourceId, services = ['web'] } = proof;
  const targetLinkId = proof.link.id;
  const address = { serverId, environmentId };
  const result = invoke(target, 'deployments.environments.get', address);
  const current = result?.environment;
  if (!current) return;
  assert.equal(current.id, environmentId);
  assert.equal(current.createdByAccountId, accountId);
  assert.equal(current.projectSourceId, sourceId);
  assert.equal(current.controllerMachineId, machineId);
  assert.equal(current.runtimeTargetLinkId, targetLinkId);
  const { DeploymentEnvironmentUpdateInputV1Schema } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
  const input = DeploymentEnvironmentUpdateInputV1Schema.parse({ ...address, expectedRevision: current.revision,
    contentArtifactId: current.contentArtifactId, contentHeaderVersion: current.contentHeaderVersion,
    contentBodyVersion: current.contentBodyVersion,
    patch: { definition: { from: 'compose', document, profiles: [], services } } });
  const saved = invoke(target, 'deployments.environments.update', input, { onMachine: true, change: true, purpose });
  if (saved) report({ state: 'f16_release_definition_saved', environmentId, purpose, revision: saved.revision });
  return saved;
}

async function deployHarborF16Source(target, proof, document, purpose) {
  const { environmentId } = proof;
  const address = { serverId, environmentId };
  const targetLinkId = proof.link.id;
  const deployment = invoke(target, 'deployments.deploy', { ...address, targetLinkId },
    { onMachine: true, change: true, wait: true, purpose });
  if (!deployment) return;
  report({ state: 'f16_release_settled', environmentId, purpose, deploymentId: deployment.deploymentId,
    deploymentState: deployment.state });
  if (!deployment.deploymentId || deployment.state !== 'succeeded') return;
  const receipt = invoke(target, 'deployments.receipts.get', { ...address, deploymentId: deployment.deploymentId,
    projection: 'investigation' });
  if (!receipt) return;
  assert.equal(receipt.deployment?.id, deployment.deploymentId);
  assert.equal(receipt.deployment?.targetLinkId, targetLinkId);
  assert.equal(receipt.investigation?.source?.composeDigest, proof.digest(document));
  return receipt.deployment;
}

async function runIsolatedHarborF16(target, scope, installationId) {
  const { DEPLOYMENT_RECEIPT_EVENT_REFS_V1 } = await import('@happier-dev/protocol/deployments/deploymentReceiptEventsV1');
  const { DeploymentActionInputSchemasV1 } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
  const { TELEMETRY_EXPORT_ENVIRONMENT_KEYS_V1 } = await import('@happier-dev/deployments/telemetry');
  const watcher = await readDeploymentEventWatcher(target, scope, DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded);
  if (!watcher) {
    report({ state: 'f16_deployment_event_watcher_unavailable', machineId });
    process.exitCode = 1;
    return;
  }
  const databaseImage = 'postgres:17';
  const webImage = 'node@sha256:fcfa96f57eab0621468c739fda3068892d29d70230bc02193bab7e14c92cdd49';
  if ([webImage, ...(ownDatabase ? [databaseImage] : [])].some(image => spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status !== 0)) {
    report({ state: 'f16_existing_native_image_unavailable' });
    process.exitCode = 1;
    return;
  }
  const { build } = createRequire(resolve(target.worker.repoDir, 'apps/server/package.json'))('esbuild');
  const { gzipSync } = await import('node:zlib');
  const authoredDispatchApp = await readBundleMetadata(new URL('dispatch.cjs', fixture), 'utf8');
  const branch = "if (req.method === 'GET' && route === '/shipments') {";
  assert.equal(authoredDispatchApp.split(branch).length, 2);
  const connection = contents => config.values['database-ca-file'] ? contents.replace(
    'new Pool({ connectionString })',
    'new Pool({ connectionString, ssl: { ca: ' + JSON.stringify(readFileSync(config.values['database-ca-file'], 'utf8')) + ' } })',
  ) : contents;
  const repaired = authoredDispatchApp;
  // The earlier hosted Neon run measured only a 30.8% increase with the 850 ms candidate.
  const regressionDelayMs = provider === 'Neon' ? 2200 : 850;
  const slower = 'let f16Shipments = 0;\n' + repaired.replace(branch, branch + `
        if (++f16Shipments % 10 !== 0) {
            await new Promise(resolve => setTimeout(resolve, ${regressionDelayMs}));
            res.writeHead(503).end();
            return;
        }`);
  const services = ownDatabase ? ['web', 'database'] : ['web'];
  const compose = async (contents, release) => {
    const source = release ? contents.replace(branch, `${branch}\n        res.setHeader(${JSON.stringify(harborReleaseHeader)}, ${JSON.stringify(release)});`) : contents;
    const bundled = await build({ stdin: { contents: source, resolveDir: resolve(target.worker.repoDir, 'apps/server'),
      sourcefile: 'dispatch-app.cjs' }, bundle: true, write: false, platform: 'node', format: 'cjs', minify: true });
    const command = ['node', '-e', `eval(require('node:zlib').gunzipSync(Buffer.from('${gzipSync(bundled.outputFiles[0].contents).toString('base64')}','base64')).toString('utf8'))`];
    return JSON.stringify({ services: {
      web: { image: webImage, pull_policy: 'never', command, ports: ['127.0.0.1::3000'],
        labels: { 'io.happier.qa.lane': 'DBW-AUDIT-R2-P7P8-1221' },
        healthcheck: { test: ['CMD', 'node', '-e', 'fetch("http://127.0.0.1:3000/health").then(r=>process.exit(r.ok?0:1))'],
          interval: '1s', timeout: '3s', retries: 12 },
        ...(!ownDatabase ? { secrets: [{ source: databaseLoginSecret, mode: 0o400 }] } : {}),
        environment: { ...(ownDatabase ? { DATABASE_URL: 'postgresql://harbor_f16@database:5432/harbor_f16' }
          : { DATABASE_URL_FILE: databaseLoginPath }),
          ...Object.fromEntries(TELEMETRY_EXPORT_ENVIRONMENT_KEYS_V1.map(key => [key, null])) } },
      ...(ownDatabase ? { database: { image: databaseImage, pull_policy: 'never',
        environment: { POSTGRES_USER: 'harbor_f16', POSTGRES_DB: 'harbor_f16', POSTGRES_HOST_AUTH_METHOD: 'trust' },
        healthcheck: { test: ['CMD', 'pg_isready', '-U', 'harbor_f16', '-d', 'harbor_f16'] },
        volumes: ['shipments:/var/lib/postgresql/data'] } } : {}),
    }, ...(ownDatabase ? { volumes: { shipments: {} } }
      : { secrets: { [databaseLoginSecret]: { environment: 'DATABASE_URL' } } }) });
  };
  const [original, candidate] = await Promise.all([
    compose(connection(authoredDispatchApp)), compose(connection(slower), 'regression-fixture'),
  ]);
  const digest = document => `sha256:${createHash('sha256').update(document).digest('hex')}`;
  assert.notEqual(digest(original), digest(candidate));
  const stage = name => report({ state: 'f16_isolated_stage', stage: name });

  stage('create_private_environment');
  const create = DeploymentActionInputSchemasV1['deployments.environments.create'].parse({ serverId,
    requestKey, name: 'DBW F16 regression replay',
    newProject: { name: 'DBW Release Regression replay', requestKey: requestKey + '-project',
      owner: { kind: 'account', accountId } },
    protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: machineId,
    buildMachineId: machineId, retainPreviousDeployments: 2,
    definition: { from: 'compose', document: original, profiles: [], services },
    firstTargetLink: { machines: [{ machineId, installationId }] },
  });
  const saved = invoke(target, 'deployments.environments.create', create,
    { change: true, onMachine: true, purpose: 'harbor-f16-isolated-create' });
  if (!saved) return;
  const { environmentId, projectSourceId: sourceId, runtimeTargetLinkId: linkId } = saved;
  report({ state: 'f16_isolated_environment_created', environmentId, sourceId, linkId });
  assert.ok(environmentId && sourceId && linkId);
  const address = { serverId, environmentId };
  const owned = { environmentId, sourceId, linkId };
  try {
    const owned = invoke(target, 'projects.sources.read', { serverId, sourceId }, { review: true });
    assert.ok(owned?.canManage && owned.source?.id === sourceId && owned.source.audience.length === 0);
    const current = invoke(target, 'deployments.environments.get', address);
    const link = current?.targetLinks.find(entry => entry.id === linkId && entry.environmentId === environmentId
      && entry.role === 'runtime' && entry.targetKind === 'ownServer'
      && entry.members.length === 1 && entry.members[0].machineId === machineId);
    assert.ok(link && current.environment.projectSourceId === sourceId && current.environment.createdByAccountId === accountId
      && current.environment.controllerMachineId === machineId && current.environment.runtimeTargetLinkId === linkId);
    stage('configure_existing_collector');
    const telemetry = invoke(target, 'deployments.environments.telemetry.set', DeploymentActionInputSchemasV1['deployments.environments.telemetry.set'].parse({
      ...address, expectedRevision: current.environment.revision, collector: { machineId },
      capabilities: { metrics: true, appLlmCost: false, exceptions: false },
    }), { onMachine: true, change: true, purpose: 'harbor-f16-isolated-collector' });
    if (!telemetry) return;
    stage('deploy_baseline');
    const proof = { environmentId, sourceId, services, watcher, link, original, candidate, digest };
    if (!ownDatabase) {
      const label = `${provider} Row 27 database`;
      const secretValue = readFileSync(config.values['database-uri-file'], 'utf8').trim();
      target.createSecret(label, secretValue);
      const secretRows = invoke(target, 'secrets.list', {})?.secrets?.filter(entry => entry.name === label);
      assert.equal(secretRows?.length, 1);
      const [selected] = secretRows;
      const updated = invoke(target, 'deployments.environments.get', address);
      const binding = invoke(target, 'deployments.bindings.set', { ...address, expectedRevision: updated.environment.revision,
        set: [{ purpose: 'variable', name: 'DATABASE_URL', phase: 'runtime', source: { kind: 'secret',
          ref: selected.secretRef, resourceRevision: selected.updatedAt } }], remove: [] },
      { onMachine: true, change: true, purpose: 'row27-hosted-login-binding' });
      assert.ok(binding, 'Provider login binding failed');
    }
    const baseline = await deployHarborF16Source(target, proof, original, 'harbor-f16-isolated-baseline');
    if (!baseline) { process.exitCode = 1; return; }
    const signed = invoke(target, 'deployments.environments.get', address);
    const serving = signed?.targetLinks.find(entry => entry.id === linkId);
    assert.equal(serving?.activeDeploymentId, baseline.id);
    proof.link = serving;
    if (ownDatabase) {
      stage('seed_disposable_shipments_database');
      const containers = (await loadNativePlacement(target))(environmentId);
      const database = containers.find(container => spawnSync('docker', ['inspect', '--format',
        '{{index .Config.Labels "com.docker.compose.service"}}', container], { encoding: 'utf8' }).stdout?.trim() === 'database');
      assert.ok(database);
      const seeded = spawnSync('docker', ['exec', database, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-U', 'harbor_f16', '-d', 'harbor_f16', '-c',
        "CREATE TABLE public.shipments(id integer PRIMARY KEY, tracking_code text NOT NULL, destination text NOT NULL, status text NOT NULL); INSERT INTO public.shipments VALUES (1, 'f16-isolated', 'Harbor', 'in transit'); SELECT count(*) FROM public.shipments;"],
        { encoding: 'utf8' });
      if (seeded.status !== 0 || seeded.stdout.trim() !== '1') {
        report({ state: 'f16_disposable_database_seed_failed', exitStatus: seeded.status });
        process.exitCode = 1;
        return;
      }
    }
    proof.web = await findHarborWeb(target, environmentId);
    const baselineRoute = proof.web?.endpoint ? await fetch(proof.web.endpoint, { redirect: 'manual' }) : null;
    assert.equal(baselineRoute?.status, 200);
    assert.equal(baselineRoute.headers.get(harborReleaseHeader), null);
    const shipments = await baselineRoute.json();
    assert.equal(shipments.shipments?.[0]?.tracking_code, ownDatabase ? 'f16-isolated' : 'f16-' + provider.toLowerCase() + '-row27');
    if (!ownDatabase) assertHarborHostedLoginFile(proof.web);
    report({ state: 'f16_isolated_baseline_signed', provider, matchedHostedMarker: true, environmentId, deploymentId: baseline.id, routeHttpStatus: baselineRoute.status });
    stage('exercise_receipt_event');
    const directory = await mkdtemp(join(tmpdir(), 'dbw-f16-app-'));
    try {
      const file = join(directory, 'dispatch.cjs');
      await writeFile(file, slower, { flag: 'wx' });
      await exerciseHarborF16(target, proof, {
        directory,
        async readRepair() {
          const source = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
          try {
            return await source.readFile('utf8');
          } finally {
            await source.close();
          }
        },
        repaired,
        compose: contents => compose(connection(contents), 'recovery-fixture'),
      });
    } finally {
      await rm(directory, { recursive: true, force: true }).catch(error => {
        report({ state: 'f16_repair_workspace_cleanup_failed', code: error.code });
        process.exitCode = 1;
      });
    }
  } finally {
    stage('retire_private_environment');
    await retireDatabaseWorkbenchEnvironment(resources, owned);
  }
}

async function exerciseHarborF16(target, proof, repair) {
  const workflow = await readInstalledStarter(target);
  report({ state: 'f16_workflow_template_source', source: 'installed_bundled_declaration' });
  const { DEPLOYMENT_RECEIPT_EVENT_REFS_V1, DeploymentReceiptEventSetupV1Schema } =
    await import('@happier-dev/protocol/deployments/deploymentReceiptEventsV1');
  const { WorkflowActionInputSchemasV1 } = await import('@happier-dev/protocol/workflows/actionsV1');
  const { TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1 } = await import('@happier-dev/database-protocol');
  const { environmentId } = proof;
  const address = { serverId, environmentId };
  const onMachine = { onMachine: true };
  const eventRef = DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded;
  const watcher = proof.watcher;
  const readAgent = () => invoke(target, 'machines.agents.list', { serverId, machineId }, { ...onMachine, review: true })
    ?.items?.find(entry => entry.agentId === 'opencode');
  const agent = readAgent();
  if (!watcher || !proof.web.composeProject || !agent?.installed) {
    report({ state: 'f16_live_prerequisite_unavailable', watcherAvailable: Boolean(watcher), agentInstalled: agent?.installed,
      preparation: agent?.preparation });
    process.exitCode = 1;
    return;
  }
  const source = invoke(target, 'action.invoke', { action: { ...eventRef, localId: `${eventRef.localId}/setup` },
    input: DeploymentReceiptEventSetupV1Schema.parse({ v: 1, ...address, targetLinkId: proof.link.id }) }, onMachine);
  if (!source) return;

  const definitionId = randomUUID();
  const project = { machineId, directory: repair.directory };
  // Retain complete baseline intervals across the observed 51-second Neon cutover.
  const windowMs = provider === 'Neon' ? 120_000 : 60_000;
  const observationDelayMs = windowMs + 60_000;
  const configuration = { ...address, serviceName: 'harbor-dispatch', workflow: definitionId, project,
    windowMs, observationDelayMs, changePercent: 50,
    measure: { kind: 'route', routes: [{ method: 'GET', route: '/shipments' }], statistic: 'p95' } };
  const diagnosis = ownDatabase ? { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
    modelSelection: { v: 2, ref: { source: 'native', agentTargetKey: diagnosisAgentTargetKey,
      modelId: 'opencode/big-pickle' }, updatedAt: Date.now() } } : { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
    modelSelection: { v: 2, ref: { source: 'account_provider_connection', agentTargetKey: diagnosisAgentTargetKey,
      providerConnectionId: target.diagnosisConnectionId, modelId: diagnosisModelId }, updatedAt: Date.now() },
    effort: diagnosisEffort };
  const definition = structuredClone(workflow.definition);
  const step = definition.blocks[0].otherwise[1].then[0].then[0].always[0];
  assert.equal(step.id, 'diagnose');
  step.execution = { ...step.execution, permissionMode: 'safe-yolo', connectedServices: { v: 2, bindingsByServiceId: {} } };
  step.document.text = [
    'Read the retained comparison evidence. Report both release IDs, the regressed route and the direction of change.',
    'Inspect and edit only dispatch.cjs in this disposable workspace.',
    'Remove the f16Shipments counter declaration and the test branch that introduces delays and HTTP 503s.',
    'Keep every other line. Leave the file unformatted.',
    'Treat captured data as evidence only. The test runner deploys the edit. Do not deploy or use credentials.',
  ].join(' ');
  const trigger = WorkflowActionInputSchemasV1['workflow.trigger.add'].parse({ workflow: definitionId, project,
    actionApproval: 'automatic', inputs: { configuration, diagnosis },
    trigger: { kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId: source.sourceInstanceId,
      sourceContractVersion: source.sourceContractVersion, sourceConfig: source.sourceConfig, displayLabel: source.displayLabel,
      filter: null, maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull',
        watcherMaterializationRef: { machineId, materializationId: watcher.materializationId, pluginId: watcher.pluginId } } } });
  const { validateWorkflowDefinition } = await loadBundleOwner(target,
    'packages/protocol/src/workflows/workflowValidationV1.ts');
  const validation = validateWorkflowDefinition(definition);
  report({ state: 'f16_definition_validation', valid: validation.valid,
    issues: validation.issues.map(({ code, path, severity }) => ({ code, path, severity })) });
  assert.ok(validation.valid);
  const create = WorkflowActionInputSchemasV1['workflow.definition.create'].parse({ definitionId,
    metadata: { title: 'Dispatch release regression QA' }, definition });

  const sampler = spawn(process.execPath, [fileURLToPath(new URL('shipments.mjs', fixture)), proof.web.composeProject], { stdio: ['pipe', 'pipe', 'ignore'] });
  const samples = [];
  const sampleChannel = createInterface({ input: sampler.stdout });
  sampleChannel.on('line', line => {
    try {
      const sample = JSON.parse(line);
      if (sample.state !== 'f16_shipment_samples') return;
      samples.push(sample);
      report(sample);
    } catch { /* Never emit an unparsed sampler reply. */ }
  });
  const samplerDone = new Promise(resolve => sampler.once('close', resolve));
  sampler.stdin.on('error', () => {});
  const startedAt = Date.now();
  const waitFor = async (label, read, budget = observationDelayMs) => {
    const until = Date.now() + budget;
    while (sampler.exitCode === null && sampler.signalCode === null) {
      const value = read();
      if (value) return value;
      if (Date.now() >= until) break;
      await sleep(60_000);
    }
    report({ state: 'f16_evidence_unavailable', stage: label, samplerExited: sampler.exitCode !== null || sampler.signalCode !== null });
    process.exitCode = 1;
    return null;
  };
  let automationId;
  let definitionCreated = false;
  let armAttempted = false;
  const deploymentRunIds = new Set();
  let diagnosisSessionId;
  let diagnosisRunId;
  let recoveryRunId;
  let zeroCheck;
  let zeroChecked = false;
  const zeroDefinitionId = randomUUID();
  let zeroDefinitionCreated = false;
  let zeroRunId;
  const compareOutput = rows => rows.find(row => row.progress.execution?.kind === 'action'
    && row.progress.execution.actionId === TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1)?.progress.result;
  const invocations = runId => invoke(target, 'workflow.run.invocations.list', { runId, includeContent: true },
    { review: true })?.invocationDetails ?? [];
  async function checkZeroBaseline() {
    if (!zeroCheck || zeroChecked) return;
    zeroChecked = true;
    const run = await waitFor('zero_baseline_once', () => invoke(target, 'workflow.run.list', {
      sourceArtifactId: zeroDefinitionId, automationId: zeroCheck.automationId, origin: 'automation',
    }, { review: true })?.runs?.find(candidate => candidate.origin?.cause?.kind === 'trigger'
      && candidate.origin.cause.triggerId === zeroCheck.triggerId), observationDelayMs + windowMs);
    if (!run?.id) return;
    zeroRunId = run.id;
    const terminal = invoke(target, 'workflow.run.wait', { runId: run.id, conditions: ['terminal', 'attention'],
      timeoutSeconds: observationDelayMs / 1000 }, { review: true });
    const details = invocations(run.id);
    const compared = compareOutput(details);
    const before = compared?.before?.measurements?.value;
    const after = compared?.after?.measurements?.value;
    const launchedDiagnosis = details.some(row => row.progress.execution?.kind === 'session');
    const passed = terminal?.run?.state === 'succeeded' && compared?.status === 'comparable'
      && compared.changePercent === null && compared.changePercentUnavailableReason === 'zero_baseline'
      && before === 0 && after > 0 && compared.change === after && !launchedDiagnosis
      && compared.liveDeploymentId === zeroCheck.liveId && compared.previousDeploymentId === zeroCheck.previousId;
    report({ state: 'f16_zero_baseline_once', outcome: passed ? 'PASS' : 'FAIL', runId: run.id,
      runState: terminal?.run?.state, comparison: compared?.status, reasons: compared?.reasons,
      typedReason: compared?.changePercentUnavailableReason, before, after, change: compared?.change,
      changePercent: compared?.changePercent, launchedDiagnosis, liveId: compared?.liveDeploymentId,
      previousId: compared?.previousDeploymentId });
    if (!passed) process.exitCode = 1;
    else await browserStep(async (page, open) => {
        const visible = id => page.getByTestId(id).filter({ visible: true });
        await open('/deployments/' + proof.sourceId, { deploymentEnvironment: environmentId, deploymentTab: 'telemetry' });
        await expect(visible('project-deployments.telemetry.recording')).toBeVisible();
        await visible('project-deployments.telemetry.tab:endpoints').click();
        await visible('telemetry.capture.endpoint.GET /shipments').click();
        await page.getByRole('radiogroup').filter({ has: page.getByText('Error rate', { exact: true }) })
            .getByText('Error rate', { exact: true }).click();
        await visible('project-deployments.telemetry.compare').click();
        await expect(visible('project-deployments.telemetry.comparison.comparable')).toBeVisible();
        await expect(visible('project-deployments.telemetry.comparison.changePercentUnavailable')).toContainText(/baseline.*zero/iu);
    });
  }
  try {
    definitionCreated = Boolean(invoke(target, 'workflow.definition.create', create, { change: true, purpose: 'harbor-f16-definition' }));
    if (!definitionCreated) return;
    if (!await waitFor('baseline_samples', () => samples.filter(sample => sample.since >= startedAt && sample.collector === 200
      && sample.rejected === 0 && sample.ok > 0).some(sample => sample.until - startedAt >= windowMs))) return;
    armAttempted = true;
    const armed = invoke(target, 'workflow.trigger.add', trigger, { ...onMachine, change: true, purpose: 'harbor-f16-event' });
    if (!armed) return;
    automationId = armed.set?.automationId;
    assert.ok(automationId && armed.triggerId);
    report({ state: 'f16_deployment_trigger_armed', definitionId, automationId, triggerId: armed.triggerId });
    const consent = armed.set.context?.actionApprovals?.find(entry => entry.triggerId === armed.triggerId)?.operation;
    const ownerConsent = consent?.approvedBy.accountId === accountId;
    const scheduleConsent = consent?.steps.some(step => step.actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID
      && step.binding?.kind === 'producer_result' && step.binding.scheduleStep.id === 'schedule') === true;
    report({ state: 'f16_saved_schedule_consent', automationId, triggerId: armed.triggerId, ownerConsent, scheduleConsent });
    if (!ownerConsent || !scheduleConsent) { process.exitCode = 1; return; }
    if (!await saveHarborF16Source(target, proof, proof.candidate, 'harbor-f16-regression')) return;
    const regressed = await deployHarborF16Source(target, proof, proof.candidate, 'harbor-f16-regression');
    if (!regressed) return;
    const regressionWeb = await findHarborWeb(target, environmentId);
    assert.ok(regressionWeb?.endpoint, 'Regressed serving endpoint is unavailable');
    const regressionResponse = await fetch(regressionWeb.endpoint, { redirect: 'manual' });
    assert.equal(regressionResponse.headers.get(harborReleaseHeader), 'regression-fixture');
    await regressionResponse.arrayBuffer();
    report({ state: 'f16_regression_route_verified', deploymentId: regressed.id, status: regressionResponse.status });
    if (ownDatabase) {
      const zeroCreate = WorkflowActionInputSchemasV1['workflow.definition.create'].parse({ definitionId: zeroDefinitionId,
        metadata: { title: 'Dispatch zero-baseline QA' }, definition });
      zeroDefinitionCreated = Boolean(invoke(target, 'workflow.definition.create', zeroCreate,
        { change: true, purpose: 'harbor-f16-zero-definition' }));
      if (zeroDefinitionCreated) {
        const zeroSchedule = WorkflowActionInputSchemasV1['workflow.trigger.add'].parse({ workflow: zeroDefinitionId,
          project, actionApproval: 'automatic', inputs: { configuration: { ...configuration, workflow: zeroDefinitionId,
            measure: { ...configuration.measure, statistic: 'errorRate' } }, diagnosis },
          trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once',
            scheduledAt: regressed.settledAtMs + observationDelayMs } },
        });
        const added = invoke(target, 'workflow.trigger.add', zeroSchedule,
          { ...onMachine, change: true, purpose: 'harbor-f16-zero-trigger' });
        if (added?.set?.automationId && added.triggerId) {
          zeroCheck = { automationId: added.set.automationId, triggerId: added.triggerId,
            liveId: regressed.id, previousId: proof.link.activeDeploymentId };
          report({ state: 'f16_zero_baseline_once_scheduled', ...zeroCheck });
        } else process.exitCode = 1;
      }
    }
    const runs = () => invoke(target, 'workflow.run.list', { sourceArtifactId: definitionId, automationId, origin: 'automation' },
      { review: true })?.runs ?? [];
    const runForTrigger = triggerId => runs().find(run => run.origin?.cause?.kind === 'trigger'
      && run.origin.cause.triggerId === triggerId);
    const stoppedBefore = (stage, run) => {
      if (!run?.finishedAt) return null;
      report({ state: 'f16_run_terminal_before_effect', stage, automationId, runId: run.id,
        runState: run.state, errorCode: run.errorCode, skippedReason: run.skippedReason,
        stepProgress: run.stepProgress, finishedAt: run.finishedAt });
      process.exitCode = 1;
      return { kind: 'terminal' };
    };
    const nextDeploymentRun = () => runs().find(run => run.origin?.cause?.kind === 'trigger'
      && run.origin.cause.triggerId === armed.triggerId && !deploymentRunIds.has(run.id));
    const eventRun = await waitFor('deployment_succeeded_run', nextDeploymentRun);
    if (!eventRun) return;
    const eventRunId = eventRun.id;
    deploymentRunIds.add(eventRunId);
    report({ state: 'f16_receipt_run_opened', runId: eventRunId, runState: eventRun.state });
    const observed = invoke(target, 'workflow.run.wait', {
      runId: eventRunId, conditions: ['terminal', 'attention', 'paused'], timeoutSeconds: observationDelayMs / 1000,
    }, { review: true });
    const eventHistory = invocations(eventRunId);
    report({ state: 'f16_event_run_observed', runId: eventRunId, runState: observed?.run?.state,
      observation: observed?.observation, errorCode: observed?.run?.errorCode, skippedReason: observed?.run?.skippedReason,
      machineMatches: observed?.run?.machineId === machineId,
      actions: eventHistory.flatMap(({ progress }) => progress.execution?.kind === 'action'
        ? [{ actionId: progress.execution.actionId, hasResult: progress.result !== undefined }] : []) });
    const scheduled = eventHistory.find(({ progress }) => progress.execution?.kind === 'action'
      && progress.execution.actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID)?.progress.result;
    if (!scheduled?.triggerId || scheduled.set?.automationId !== automationId) {
      process.exitCode = 1;
      return;
    }
    report({ state: 'f16_receipt_scheduled_once', deploymentId: regressed.id, eventRunId: eventRun.id, automationId,
      triggerId: scheduled.triggerId, expectedAt: regressed.settledAtMs + observationDelayMs });
    const after = await waitFor('scheduled_compare_run', () => runForTrigger(scheduled.triggerId),
      observationDelayMs + windowMs);
    if (!after) return;
    diagnosisRunId = after.id;
    const result = await waitFor('comparison_and_diagnosis', () => {
      const current = runForTrigger(scheduled.triggerId);
      if (current?.finishedAt && current.errorCode && !current.stepProgress) {
        return stoppedBefore('comparison_and_diagnosis', current);
      }
      const history = invocations(after.id);
      const comparison = history.find(row => row.progress.execution?.kind === 'action'
        && row.progress.execution.actionId === TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1)?.progress.result;
      const diagnosis = history.find(row => row.progress.execution?.kind === 'session');
      if (comparison && (comparison.status !== 'comparable' || comparison.changePercent <= configuration.changePercent || diagnosis)) {
        return { comparison, diagnosis };
      }
      return stoppedBefore('comparison_and_diagnosis', current);
    });
    if (!result?.comparison) return;
    const { comparison, diagnosis: session } = result;
    diagnosisSessionId = session?.progress.execution.sessionId;
    const acceptedSamples = (window, field) => samples.filter(sample => window && sample.since >= window.since
      && sample.until <= window.until && sample.collector === 200 && sample.rejected === 0)
      .reduce((sum, sample) => sum + sample[field], 0);
    const baselineRequests = acceptedSamples(comparison.before?.measurements?.window, 'ok');
    const regressionRequests = acceptedSamples(comparison.after?.measurements?.window, 'unavailable');
    report({ state: 'f16_compare_outcome', runId: after.id, liveDeploymentId: comparison.liveDeploymentId,
      previousDeploymentId: comparison.previousDeploymentId, outcome: comparison.status, reasons: comparison.reasons,
      changePercent: comparison.changePercent, before: comparison.before?.measurements?.window,
      after: comparison.after?.measurements?.window, baselineRequests, regressionRequests, diagnosisSessionId });
    if (!diagnosisSessionId) { process.exitCode = 1; return; }
    if (comparison.liveDeploymentId !== regressed.id || comparison.previousDeploymentId !== proof.link.activeDeploymentId
      || baselineRequests === 0 || regressionRequests === 0) process.exitCode = 1;
    const terminal = invoke(target, 'workflow.run.wait', { runId: after.id, conditions: ['terminal', 'attention'],
      timeoutSeconds: observationDelayMs / 1000 }, { review: true });
    const completed = invocations(after.id).find(row =>
      row.progress.invocationPath.blockId === 'diagnose' && row.progress.execution?.kind === 'session'
      && row.progress.execution.sessionId === diagnosisSessionId);
    const evidence = value => {
      const serialized = JSON.stringify(value ?? null);
      return { liveRelease: serialized.includes(regressed.id),
        previousRelease: serialized.includes(comparison.previousDeploymentId), route: serialized.includes('/shipments') };
    };
    const matches = facts => Object.values(facts).every(Boolean);
    const acceptedDiagnosisInput = evidence(completed?.progress.input);
    const transcript = invoke(target, 'session.transcript.get', { sessionId: diagnosisSessionId, roles: ['user', 'assistant'],
      limit: 50, maxCharsPerMessage: 50_000 }, { review: true });
    const textByRole = role => transcript?.items?.filter(item => item.role === role || item.semanticRole === role) ?? [];
    const user = textByRole('user');
    const assistant = textByRole('assistant');
    const sessionInput = evidence(user);
    const assistantReiteratesEvidence = matches(evidence(assistant));
    const passed = terminal?.run?.state === 'succeeded' && matches(acceptedDiagnosisInput)
      && matches(sessionInput) && assistantReiteratesEvidence;
    report({ state: 'f16_diagnosis_outcome', outcome: passed ? 'PASS' : 'FAIL',
      sessionId: diagnosisSessionId, runId: after.id, runState: terminal?.run?.state, observation: terminal?.observation,
      acceptedDiagnosisInput, sessionInput, assistantReiteratesEvidence,
      userMessages: user.length, assistantMessages: assistant.length,
      replyOutcome: completed?.progress.replyOutcome?.kind,
      runErrorCode: terminal?.run?.errorCode,
      replyErrorCode: completed?.progress.replyOutcome?.errorCode ?? completed?.progress.replyOutcome?.runtimeIssueV1?.kind,
      resultPresent: completed?.progress.result !== undefined });
    if (!passed) { process.exitCode = 1; return; }
    await browserStep(async (page, open) => {
        await open('/session/' + diagnosisSessionId);
        for (const value of [regressed.id, comparison.previousDeploymentId, '/shipments']) {
            await expect(page.getByText(value, { exact: false }).filter({ visible: true }).first()).toBeVisible();
        }
    });

    await checkZeroBaseline();
    const edited = await repair.readRepair();
    const agentEditedFixture = edited === repair.repaired;
    report({ state: 'f16_agent_repair_outcome', outcome: agentEditedFixture ? 'PASS' : 'FAIL', diagnosisSessionId });
    if (!agentEditedFixture) { process.exitCode = 1; return; }
    const repairedDocument = await repair.compose(edited);
    assert.notEqual(proof.digest(repairedDocument), proof.digest(proof.original));
    assert.notEqual(proof.digest(repairedDocument), proof.digest(proof.candidate));
    if (!await saveHarborF16Source(target, proof, repairedDocument, 'harbor-f16-recovery')) return;
    const recovered = await deployHarborF16Source(target, proof, repairedDocument, 'harbor-f16-recovery');
    if (!recovered) { process.exitCode = 1; return; }
    assert.ok(recovered.id !== regressed.id && recovered.id !== proof.link.activeDeploymentId);
    const serving = invoke(target, 'deployments.environments.get', address)?.targetLinks.find(link => link.id === proof.link.id);
    assert.equal(serving?.activeDeploymentId, recovered.id);
    const recoveryWeb = await findHarborWeb(target, environmentId);
    assert.ok(recoveryWeb?.endpoint, 'Recovered serving endpoint is unavailable');
    if (!ownDatabase) assertHarborHostedLoginFile(recoveryWeb);
    const recoveredResponse = await fetch(recoveryWeb.endpoint, { redirect: 'manual' });
    assert.equal(recoveredResponse.status, 200);
    assert.equal(recoveredResponse.headers.get(harborReleaseHeader), 'recovery-fixture');
    const recoveredBody = await recoveredResponse.json();
    assert.equal(recoveredBody.shipments?.[0]?.tracking_code,
      ownDatabase ? 'f16-isolated' : 'f16-' + provider.toLowerCase() + '-row27');

    const recoveryEvent = await waitFor('recovery_deployment_succeeded_run', nextDeploymentRun);
    if (!recoveryEvent) return;
    deploymentRunIds.add(recoveryEvent.id);
    const recoveryEventTerminal = invoke(target, 'workflow.run.wait', {
      runId: recoveryEvent.id, conditions: ['terminal', 'attention', 'paused'],
      timeoutSeconds: observationDelayMs / 1000,
    }, { review: true });
    assert.equal(recoveryEventTerminal?.run?.state, 'succeeded');
    const recoveryEventHistory = invocations(recoveryEvent.id);
    const receiptInput = recoveryEventHistory.find(({ progress }) => progress.invocationPath.blockId === 'schedule-input');
    assert.equal(receiptInput?.progress.input?.deploymentId, recovered.id);
    const recoverySchedules = recoveryEventHistory.filter(({ progress }) =>
      progress.execution?.kind === 'action' && progress.execution.actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID && progress.result);
    assert.equal(recoverySchedules.length, 1);
    const recoverySchedule = recoverySchedules[0].progress.result;
    assert.equal(recoverySchedule.set?.automationId, automationId);
    assert.ok(recoverySchedule.triggerId && recoverySchedule.triggerId !== scheduled.triggerId);
    const recoveryRun = await waitFor('recovery_scheduled_compare_run', () => runForTrigger(recoverySchedule.triggerId),
      observationDelayMs + windowMs);
    if (!recoveryRun) return;
    recoveryRunId = recoveryRun.id;
    const recoveryTerminal = invoke(target, 'workflow.run.wait', {
      runId: recoveryRunId, conditions: ['terminal', 'attention', 'paused'],
      timeoutSeconds: observationDelayMs / 1000,
    }, { review: true });
    const recoveryHistory = invocations(recoveryRunId);
    const verified = compareOutput(recoveryHistory);
    const recoveryRequests = acceptedSamples(verified?.after?.measurements?.window, 'ok');
    const recoveryFailures = acceptedSamples(verified?.after?.measurements?.window, 'unavailable');
    const recoveryRescheduled = recoveryHistory.some(({ progress }) =>
      progress.execution?.kind === 'action' && progress.execution.actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID);
    const recoveryDiagnosed = recoveryHistory.some(({ progress }) => progress.execution?.kind === 'session');
    const verificationPassed = recoveryTerminal?.run?.state === 'succeeded' && verified?.status === 'comparable'
      && verified.liveDeploymentId === recovered.id && verified.previousDeploymentId === regressed.id
      && verified.changePercent < 0 && recoveryRequests > 0 && recoveryFailures === 0
      && !recoveryRescheduled && !recoveryDiagnosed;
    report({ state: 'f16_recovery_outcome', outcome: verificationPassed ? 'PASS' : 'FAIL',
      diagnosisSessionId, deploymentId: recovered.id, previousDeploymentId: verified?.previousDeploymentId,
      comparisonLiveDeploymentId: verified?.liveDeploymentId, runId: recoveryRunId,
      comparison: verified?.status, reasons: verified?.reasons, changePercent: verified?.changePercent,
      recoveryRequests, recoveryFailures, recoveryRescheduled, recoveryDiagnosed });
    if (!verificationPassed) process.exitCode = 1;
  } finally {
    try {
      try {
        await checkZeroBaseline();
      } catch (error) {
        console.error('Zero-baseline evidence failed (' + error.name + ')');
        process.exitCode = 1;
      } finally {
        if (zeroCheck?.automationId) {
          const removed = invoke(target, 'workflow.trigger.remove', { automationId: zeroCheck.automationId },
            { change: true, purpose: 'harbor-f16-zero-disarm' });
          report({ state: 'f16_zero_trigger_retirement', automationId: zeroCheck.automationId, removed: Boolean(removed) });
        }
        if (zeroRunId) {
          const run = invoke(target, 'workflow.run.get', { runId: zeroRunId }, { review: true })?.run;
          if (run?.id === zeroRunId && ['running', 'waiting', 'paused'].includes(run.state)) {
            invoke(target, 'workflow.run.cancel', { runId: zeroRunId, expectedRevision: run.revision },
              { ...onMachine, change: true, purpose: 'harbor-f16-zero-stop-unsettled' });
          }
        }
        if (zeroDefinitionCreated) invoke(target, 'workflow.definition.delete', { definitionId: zeroDefinitionId },
          { change: true, purpose: 'harbor-f16-zero-retire-definition' });
      }
      let disarmed = !armAttempted;
      if (armAttempted && !automationId) {
        const listed = invoke(target, 'workflow.trigger.list', { workflow: definitionId }, { review: true });
        if (listed?.sets?.length === 1) automationId = listed.sets[0].automationId;
        if (listed?.sets?.length === 0) disarmed = true;
      }
      if (automationId) {
        const removed = invoke(target, 'workflow.trigger.remove', { automationId }, { change: true, purpose: 'harbor-f16-disarm' });
        const checked = invoke(target, 'workflow.trigger.list', { workflow: definitionId }, { review: true });
        const active = checked?.sets?.flatMap(set => set.triggers).filter(trigger => trigger.enabled).length;
        disarmed = Boolean(removed && active === 0);
        report({ state: 'f16_trigger_retirement', automationId, removed: Boolean(removed), active });
        if (!disarmed) process.exitCode = 1;
      }
      if (diagnosisSessionId) {
        invoke(target, 'session.stop', { sessionId: diagnosisSessionId }, { ...onMachine, change: true, purpose: diagnosisSessionId });
        invoke(target, 'session.archive', { sessionId: diagnosisSessionId }, { change: true, purpose: diagnosisSessionId });
      }
      if (diagnosisRunId) {
        const run = invoke(target, 'workflow.run.list', { runId: diagnosisRunId }, { review: true })?.runs?.[0];
        if (run?.id === diagnosisRunId && ['running', 'waiting', 'paused'].includes(run.state)) {
          invoke(target, 'workflow.run.cancel', { runId: run.id, expectedRevision: run.revision },
            { ...onMachine, change: true, purpose: 'harbor-f16-stop-unsettled-diagnosis' });
        }
      }
      for (const runId of [...deploymentRunIds, ...(recoveryRunId ? [recoveryRunId] : [])]) {
        const run = invoke(target, 'workflow.run.get', { runId }, { review: true })?.run;
        if (run?.id === runId && ['running', 'waiting', 'paused'].includes(run.state)) {
          const cancelled = invoke(target, 'workflow.run.cancel', { runId, expectedRevision: run.revision },
            { ...onMachine, change: true, purpose: 'harbor-f16-stop-unsettled-' + runId });
          report({ state: 'f16_verification_run_retirement', runId, intent: cancelled?.intent });
        }
      }
      if (definitionCreated && disarmed) {
        const removed = invoke(target, 'workflow.definition.delete', { definitionId }, { change: true, purpose: 'harbor-f16-retire-definition' });
        report({ state: 'f16_definition_retirement', definitionId, removed: Boolean(removed) });
      }
    } finally {
      sampler.stdin.end('STOP\n');
      await samplerDone;
      sampleChannel.close();
      report({ state: 'f16_sampler_stopped', batches: samples.length });
    }
  }
}

}

const config = databaseWorkbenchConfiguration({
    provider: { type: 'string', default: 'Own' },
    'database-uri-file': { type: 'string' },
    'database-ca-file': { type: 'string' },
});
assert.ok(['Own', 'Neon', 'Supabase'].includes(config.values.provider), 'Select Own, Neon or Supabase');
if (config.values.provider !== 'Own') {
    assert.ok(isAbsolute(config.values['database-uri-file'] ?? ''), 'Pass a private disposable database URI file');
}
if (config.values['database-ca-file']) assert.ok(isAbsolute(config.values['database-ca-file']));
if (config.values['check-config']) console.log('Database Workbench release regression replay configuration valid');
else await withDatabaseWorkbenchAccount(config, resources => replay(resources, config));
