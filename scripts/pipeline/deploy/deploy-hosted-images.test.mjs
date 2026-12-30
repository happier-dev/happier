import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { parseEnv } from 'node:util';

const stopFirst = { Parallelism: 1, Order: 'stop-first', FailureAction: 'rollback' };

// Real loopback HTTP is the external Dokploy boundary. Never use real credentials.
async function scenario(t, { sourceType = 'docker', failure = '', images, app = {}, envs = {}, overrides = {},
  rollout = {}, env = 'DATABASE_URL=must-not-be-logged\nREDIS_URL=redis://retained\nRUN_MIGRATIONS=0' } = {}) {
  const calls = [];
  const deployed = new Set();
  let observations = 0;
  let slowReads = 0;
  const requested = new Map();
  const configured = (id) => parseEnv(envs[id] ?? env);
  const replicasOf = (id) => rollout.scaleDown && id === 'api-id' && deployed.has(id) ? 0 : id === 'worker-id' ? (rollout.secondWorkerFor > observations ? 2 : 1)
    : id === 'api-two' && rollout.secondApiFor > observations ? 2 : Object.keys(envs).length ? 1 : 2;
  const asList = (values) => Object.entries(values).map(([name, value]) => `${name}=${value}`);
  // The settings a deployment asked for, with the socket paths the service or its replica had before.
  const runs = (id, part) => ({ ...requested.get(id), ...(id === rollout.oldSockets?.id && (part === 'task' ? rollout.oldSockets.task : rollout.oldSockets.serviceFor > observations)
    ? { HAPPIER_AUTOMATION_WORKER_API_SOCKETS: '/run/old/api.sock' } : {}) });
  // Swarm runs what the last applied deployment asked for; a held update leaves the old service in place.
  const applied = (id) => deployed.has(id) && !(rollout.heldFor > observations);
  const generationOf = (id) => applied(id) && !rollout.rollback && !rollout.missingService ? 8 : rollout.missingService ? undefined : 7;
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, 'http://localhost');
    calls.push({ route: url.pathname, body: body ? JSON.parse(body) : null });
    assert.equal(req.headers['x-api-key'], 'fixture-secret');
    res.setHeader('content-type', 'application/json');
    if (url.pathname.endsWith(failure) && failure) {
      res.writeHead(500).end(JSON.stringify({ secret: 'must-not-be-logged' }));
    } else if (url.pathname.endsWith('application.one')) {
      res.end(JSON.stringify({ sourceType, password: 'must-not-be-logged', env: envs[url.searchParams.get('applicationId')] ?? env, appName: url.searchParams.get('applicationId'), serverId: 'host-id',
        ...(url.searchParams.get('applicationId') === 'worker-id' ? { replicas: 1, updateConfigSwarm: stopFirst, rollbackConfigSwarm: stopFirst } : { replicas: replicasOf(url.searchParams.get('applicationId')) }), ...app }));
    } else if (url.pathname.endsWith('docker.getConfig')) {
      assert.equal(url.searchParams.get('serverId'), 'host-id');
      const id = url.searchParams.get('containerId');
      const image = (images ?? { api: 'ghcr.io/happier-dev/relay-server:0.2.0-preview-abc', worker: 'ghcr.io/happier-dev/relay-server:0.2.0-preview-abc' })[id?.startsWith('worker') ? 'worker' : 'api'];
      if (rollout.readDenied) res.writeHead(403).end('{}');
      // Dokploy answers 200 without a body when Docker knows no such service.
      else if (rollout.missingService && (!deployed.has(id) || rollout.slowCreate && slowReads++ === 0) && !/-(task|container)$/.test(id)) res.end();
      else if (id?.endsWith('-container')) res.end(JSON.stringify({ Config: { Image: image }, State: { Running: true, Health: rollout.noHealth || rollout.noServiceHealthcheck ? undefined : { Status: rollout.unhealthy && id.endsWith('-2-container') ? 'unhealthy' : rollout.starting && observations === 1 ? 'starting' : 'healthy' } } }));
      else if (id?.endsWith('-task')) {
        const appName = id.replace(/-[12]-task$/, '');
        const taskGeneration = rollout.oldGeneration && observations === 1 && id.endsWith('-2-task') ? 7 : generationOf(appName);
        res.end(JSON.stringify({ Spec: { ForceUpdate: taskGeneration, ContainerSpec: { Image: rollout.mixed && id.endsWith('-2-task') ? 'ghcr.io/happier-dev/relay-server:old' : image,
        Env: asList(applied(appName) && !((rollout.staleTask || rollout.settling && observations === 1) && id.endsWith('-2-task')) ? runs(appName, 'task') : configured(appName)) } }, Status: { State: 'running', ContainerStatus: { ContainerID: id.replace('-task', '-container') } } }));
      } else {
        if (deployed.has(id)) observations++;
        const deployedImage = rollout.sameImage || applied(id) && (!rollout.pending || observations > 1) ? image : 'ghcr.io/happier-dev/relay-server:previous';
        res.end(JSON.stringify({ Version: { Index: applied(id) ? 2 : 1 }, Spec: { TaskTemplate: { ForceUpdate: generationOf(id), ContainerSpec: { Image: deployedImage, Env: rollout.staleServiceSettings && observations === 1 ? null : asList(applied(id) ? runs(id, 'service') : configured(id)), ...(rollout.noServiceHealthcheck ? {} : { Healthcheck: { Interval: 1000000 } }) } }, ...(rollout.noServiceHealthcheck ? { UpdateConfig: { Monitor: 1000000 } } : {}), Mode: { Replicated: { Replicas: rollout.scaledZero ? 0 : replicasOf(id) } } }, UpdateStatus: rollout.missingService || rollout.settling && observations === 1 ? undefined : { State: deployed.has(id) && rollout.rollback ? 'rollback_completed' : (observations === 1 && rollout.pending || rollout.oldSockets?.id === id && applied(id) && rollout.oldSockets.serviceFor > observations) ? 'updating' : 'completed' } }));
      }
    } else if (url.pathname.endsWith('docker.getServiceContainersByAppName')) {
      const id = url.searchParams.get('appName');
      res.end(JSON.stringify(Array.from({ length: replicasOf(id) }, (_, index) => index + 1).map(n => ({ containerId: `${id}-${n}-task`, state: 'running', currentState: 'Running' }))));
    } else if (url.pathname.endsWith('application.deploy')) { deployed.add(JSON.parse(body).applicationId); res.end(); }
    else {
      if (url.pathname.endsWith('application.update')) requested.set(JSON.parse(body).applicationId, parseEnv(JSON.parse(body).env));
      res.end('true');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const child = spawn(process.execPath, [
    'scripts/pipeline/deploy/deploy-hosted-images.mjs', '--images', JSON.stringify(images ?? {
      api: 'ghcr.io/happier-dev/relay-server:0.2.0-preview-abc',
      worker: 'ghcr.io/happier-dev/relay-server:0.2.0-preview-abc',
    }),
  ], { env: { ...process.env, DOKPLOY_API_URL: `http://127.0.0.1:${server.address().port}`,
    DOKPLOY_API_KEY: 'fixture-secret', DOKPLOY_API_APPLICATION_ID: 'api-id',
    DOKPLOY_WORKER_APPLICATION_ID: 'worker-id', DOKPLOY_UI_APPLICATION_ID: 'ui-id',
    DOKPLOY_UI_SERVER_URL: 'https://api.example.test', ...overrides }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const code = await new Promise((resolve) => child.on('close', resolve));
  assert.doesNotMatch(output, /fixture-secret|must-not-be-logged/);
  return { calls, code, output, observations };
}

test('alpha routes only exact alpha images to alpha Dokploy applications', async (t) => {
  const images = { api: `ghcr.io/happier-dev/relay-server:0.3.0-alpha-${'a'.repeat(40)}` };
  const accepted = await scenario(t, { images, overrides: { DEPLOY_ENVIRONMENT: 'alpha' } });
  assert.equal(accepted.code, 0);
  assert.ok(accepted.calls.some(({ route }) => route.endsWith('application.deploy')));
  const legacy = await scenario(t, { images, overrides: { DEPLOY_ENVIRONMENT: 'preview' } });
  assert.equal(legacy.code, 1);
  assert.deepEqual(legacy.calls, []);
  const wrongRing = await scenario(t, { overrides: { DEPLOY_ENVIRONMENT: 'alpha' } });
  assert.equal(wrongRing.code, 1);
  assert.deepEqual(wrongRing.calls, []);
});

const neverDeployed = { applicationStatus: 'idle', healthCheckSwarm: { Interval: 1000000 } };

test('the first deployment creates a service that Docker does not know yet', async (t) => {
  const { calls, code, output } = await scenario(t, { app: neverDeployed, rollout: { missingService: true, slowCreate: true } });
  assert.equal(code, 0, output);
  assert.deepEqual(calls.filter((call) => call.route.endsWith('application.deploy')).map((call) => call.body.applicationId), ['api-id', 'worker-id']);
  assert.match(output, /rollout confirmed: worker/);
});

test('a deployed application without a readable service is refused before any write', async (t) => {
  const { calls, code } = await scenario(t, { app: { ...neverDeployed, applicationStatus: 'done' }, rollout: { missingService: true } });
  assert.equal(code, 1);
  assert.ok(calls.every((call) => call.body === null));
});

test('the alpha server serves the community catalogue and creates no Accounts', async (t) => {
  const alphaImage = `ghcr.io/happier-dev/relay-server:0.3.0-alpha-${'a'.repeat(40)}`;
  const env = 'AUTH_ANONYMOUS_SIGNUP_ENABLED=true\nAUTH_SIGNUP_PROVIDERS=github';
  const alpha = await scenario(t, { env, images: { api: alphaImage, worker: alphaImage }, overrides: { DEPLOY_ENVIRONMENT: 'alpha' } });
  assert.equal(alpha.code, 0, alpha.output);
  const updates = alpha.calls.filter((call) => call.route.endsWith('application.update'));
  assert.equal(updates.length, 2);
  for (const { body } of updates) {
    const written = parseEnv(body.env);
    assert.equal(written.HAPPIER_PUBLIC_RELEASE_CHANNEL, 'alpha');
    assert.equal(written.HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED, 'true');
    assert.equal(written.AUTH_ANONYMOUS_SIGNUP_ENABLED, 'false');
    assert.equal(written.AUTH_SIGNUP_PROVIDERS, '');
    assert.equal(written.HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__PROVISION_ENABLED, 'false');
  }
  const other = await scenario(t, { env });
  for (const { body } of other.calls.filter((call) => call.route.endsWith('application.update'))) {
    assert.equal(parseEnv(body.env).AUTH_ANONYMOUS_SIGNUP_ENABLED, 'true');
  }
});

test('deploys API and worker exact images while retaining Dokploy registry credentials', async (t) => {
  const { calls, code, output } = await scenario(t);
  assert.equal(code, 0, output);
  const updates = calls.filter((call) => call.route.endsWith('application.update')).map((call) => call.body);
  assert.equal(updates.length, 2);
  for (const [index, role] of ['api', 'worker'].entries()) {
    assert.equal(updates[index].dockerImage, 'ghcr.io/happier-dev/relay-server:0.2.0-preview-abc');
    assert.match(updates[index].env, /DATABASE_URL=must-not-be-logged/);
    assert.match(updates[index].env, /RUN_MIGRATIONS=0/);
    const env = parseEnv(updates[index].env);
    assert.equal(env.HAPPIER_SERVER_FLAVOR, 'full');
    assert.equal(env.HAPPIER_DB_PROVIDER, 'postgres');
    assert.equal(env.HAPPIER_SERVER_UI_REQUIRED, '0');
    assert.equal(env.SERVER_ROLE, role);
  }
  assert.deepEqual(calls.filter((call) => call.route.endsWith('application.deploy')).map((call) => call.body.applicationId), ['api-id', 'worker-id']);
});

test('an unmigrated Git source refuses deployment before any write', async (t) => {
  const { calls, code } = await scenario(t, { sourceType: 'github' });
  assert.notEqual(code, 0);
  assert.ok(calls.length > 0);
  assert.ok(calls.every((call) => call.body === null));
});

test('redeployment preserves env added after a previous runtime override block', async (t) => {
  const rollout = {}, env = 'DATABASE_URL=must-not-be-logged\n# Happier image runtime configuration\nSERVER_ROLE=old\n# End Happier image runtime configuration\nADDED_LATER=retained\n';
  const result = await scenario(t, { env });
  assert.equal(result.code, 0, result.output);
  for (const call of result.calls.filter((call) => call.route.endsWith('application.update'))) {
    assert.equal(parseEnv(call.body.env).ADDED_LATER, 'retained');
    assert.equal(call.body.env.split('# Happier image runtime configuration').length, 2);
  }
});

test('UI uses the public generic webapp image and runtime server URL', async (t) => {
  const result = await scenario(t, { images: { ui: 'ghcr.io/happier-dev/webapp:0.2.0-preview-abc' } });
  assert.equal(result.code, 0, result.output);
  const update = result.calls.find((call) => call.route.endsWith('application.update')).body;
  assert.equal(update.applicationId, 'ui-id');
  assert.equal(parseEnv(update.env).HAPPIER_WEBAPP_SERVER_URL, 'https://api.example.test');
  assert.equal(parseEnv(update.env).DATABASE_URL, 'must-not-be-logged');
});

test('the alpha web App names no Home; an address the operator set stays', async (t) => {
  const ui = `ghcr.io/happier-dev/webapp:0.3.0-alpha-${'a'.repeat(40)}`;
  const earlier = '\n# Happier image runtime configuration\nHAPPIER_WEBAPP_SERVER_URL="https://earlier.example.test"\n# End Happier image runtime configuration\n';
  for (const [env, serverUrl] of [[`KEPT=1${earlier}`, undefined], [`HAPPIER_WEBAPP_SERVER_URL=https://operator.example.test${earlier}`, 'https://operator.example.test']]) {
    for (const DOKPLOY_UI_SERVER_URL of ['', 'https://api.example.test']) {
      const { calls, code, output } = await scenario(t, { env, images: { ui }, overrides: { DEPLOY_ENVIRONMENT: 'alpha', DOKPLOY_UI_SERVER_URL } });
      assert.equal(code, 0, output);
      const update = calls.find((call) => call.route.endsWith('application.update')).body;
      assert.equal(parseEnv(update.env).HAPPIER_WEBAPP_SERVER_URL, serverUrl);
    }
  }
});

test('an image update failure stops before triggering deployment and redacts response bodies', async (t) => {
  const { calls, code, output } = await scenario(t, { failure: 'application.update' });
  assert.notEqual(code, 0);
  assert.match(output, /500/);
  assert.ok(!calls.some((call) => call.route.endsWith('application.deploy')));
});

test('manual rollback deploys API before worker regardless of JSON key order', async (t) => {
  const result = await scenario(t, { images: {
    worker: 'ghcr.io/happier-dev/relay-server:0.2.0-preview-abc',
    api: 'ghcr.io/happier-dev/relay-server:0.2.0-preview-abc',
  } });
  assert.equal(result.code, 0, result.output);
  assert.deepEqual(result.calls.filter((call) => call.route.endsWith('application.deploy')).map((call) => call.body.applicationId), ['api-id', 'worker-id']);
});

test('missing operator credentials fails visibly before any request', async (t) => {
  const result = await scenario(t, { overrides: { DOKPLOY_API_KEY: '' } });
  assert.notEqual(result.code, 0);
  assert.match(result.output, /DOKPLOY_API_KEY/);
  assert.deepEqual(result.calls, []);
});

test('missing target UI URL fails before writing application configuration', async (t) => {
  const result = await scenario(t, { images: { ui: 'ghcr.io/happier-dev/webapp:0.2.0-preview-abc' },
    overrides: { DOKPLOY_UI_SERVER_URL: '' } });
  assert.notEqual(result.code, 0);
  assert.match(result.output, /DOKPLOY_UI_SERVER_URL/);
  assert.ok(result.calls.every((call) => call.body === null));
});

const unconfigured = { DOKPLOY_API_URL: '', DOKPLOY_API_KEY: '', DOKPLOY_API_APPLICATION_ID: '', DOKPLOY_WORKER_APPLICATION_ID: '', DOKPLOY_UI_APPLICATION_ID: '' };

test('a non-production environment without hosted applications skips deployment like the webhook path', async (t) => {
  const { calls, code, output } = await scenario(t, { overrides: { ...unconfigured, DEPLOY_ENVIRONMENT: 'preview' } });
  assert.equal(code, 0, output);
  assert.equal(calls.length, 0);
  assert.match(output, /::notice::/);
});

test('production without hosted applications still fails instead of silently skipping', async (t) => {
  for (const environment of ['production', undefined]) {
    const overrides = { ...unconfigured, ...(environment ? { DEPLOY_ENVIRONMENT: environment } : {}) };
    const { calls, code } = await scenario(t, { overrides });
    assert.equal(code, 1);
    assert.equal(calls.length, 0);
  }
});


test('server rollout waits for the old image to change and observes every replica health and exact image', async (t) => {
  const result = await scenario(t, { rollout: { pending: true } });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /rollout pending: api/);
  assert.match(result.output, /rollout confirmed: api/);
  assert.match(result.output, /rollout confirmed: worker/);
});

test('a Swarm rollback fails deployment instead of reporting the accepted trigger as success', async (t) => {
  const result = await scenario(t, { rollout: { rollback: true } });
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /rollback_completed/);
  assert.equal(result.calls.filter(call => call.route.endsWith('application.deploy')).length, 1);
});

test('new settings on an unchanged image are confirmed only when the service and its replicas run them', async (t) => {
  const old = 'HAPPIER_SERVER_FLAVOR=light\nDATABASE_URL=must-not-be-logged';
  const held = await scenario(t, { env: old, rollout: { sameImage: true, heldFor: 3 } });
  assert.equal(held.code, 0, held.output);
  assert.ok(held.observations >= 3, 'the old service must not be reported as the new one');
  assert.match(held.output, /pending: api/);
  const settling = await scenario(t, { env: old, rollout: { sameImage: true, settling: true } });
  assert.equal(settling.code, 0, settling.output);
  assert.match(settling.output, /pending: api starting/);
  const stale = await scenario(t, { env: old, rollout: { sameImage: true, staleTask: true } });
  assert.equal(stale.code, 1);
  assert.match(stale.output, /replica settings mismatch: api/);
});

test('forced redeploy waits for a new completed generation and its own tasks', async (t) => {
  const images = { api: 'ghcr.io/happier-dev/relay-server:0.2.0-preview-abc' };
  const first = await scenario(t, { images });
  assert.equal(first.code, 0, first.output);
  const env = first.calls.find((call) => call.route.endsWith('application.update')).body.env;

  for (const phase of [{ heldFor: 2 }, { settling: true }, { oldGeneration: true }]) {
    const { code, output, observations } = await scenario(t, { images, env, rollout: { sameImage: true, ...phase } });
    assert.equal(code, 0, output);
    assert.equal(observations, 2, JSON.stringify(phase));
    assert.match(output, /rollout pending: api[\s\S]*rollout confirmed: api/);
  }
});

test('a worker that could run twice is refused before any write', async (t) => {
  const never = { applicationStatus: 'idle', healthCheckSwarm: { Interval: 1000000 } };
  for (const app of [
    { replicas: 2 }, { modeSwarm: { Replicated: { Replicas: 2 } } }, { modeSwarm: { Global: {} } },
    { updateConfigSwarm: null }, { updateConfigSwarm: { ...stopFirst, Order: 'start-first' } }, { rollbackConfigSwarm: null },
    { ...never, replicas: 2 }, { ...never, updateConfigSwarm: null },
  ]) {
    const result = await scenario(t, { app, images: { worker: 'ghcr.io/happier-dev/relay-server:0.2.0-preview-abc' }, rollout: { missingService: 'applicationStatus' in app } });
    assert.equal(result.code, 1, JSON.stringify(app));
    assert.match(result.output, /exactly one worker/);
    assert.ok(result.calls.every((call) => call.body === null));
  }
});

test('a second worker that still runs keeps the rollout pending', async (t) => {
  const result = await scenario(t, { images: { worker: 'ghcr.io/happier-dev/relay-server:0.2.0-preview-abc' }, rollout: { secondWorkerFor: 3 } });
  assert.equal(result.code, 0, result.output);
  assert.ok(result.observations >= 3, 'two healthy workers must not be reported as one');
  assert.match(result.output, /pending: worker/);
});

const socket = (paths) => `HAPPIER_AUTOMATION_WORKER_API_SOCKETS=${paths}`;
const splitEnvs = { 'api-id': socket('/run/one/api.sock'), 'api-two': socket('/run/two/api.sock'), 'worker-id': socket('/run/one/api.sock,/run/two/api.sock') };
const twoApis = { DOKPLOY_API_APPLICATION_ID: 'api-id, api-two' };

test('two API applications are rolled out one after the other, before the worker', async (t) => {
  const envs = { 'api-id': socket('/run/one/api.sock'), 'api-two': socket('/run/two/api.sock'), 'worker-id': socket('/run/one/api.sock,/run/two/api.sock') };
  const { calls, code, output } = await scenario(t, { envs, overrides: twoApis });
  assert.equal(code, 0, output);
  assert.deepEqual(calls.filter((call) => call.route.endsWith('application.deploy')).map((call) => call.body.applicationId), ['api-id', 'api-two', 'worker-id']);
  assert.ok(output.indexOf('rollout confirmed: api ') < output.indexOf('deployment requested: api 2 '), output);
  for (const { body } of calls.filter((call) => call.route.endsWith('application.update'))) {
    const written = parseEnv(body.env);
    assert.equal(written.SERVER_ROLE, body.applicationId === 'worker-id' ? 'worker' : 'api');
    assert.equal(written.HAPPIER_AUTOMATION_WORKER_API_SOCKETS, parseEnv(envs[body.applicationId]).HAPPIER_AUTOMATION_WORKER_API_SOCKETS);
  }
});

test('two API applications without their own socket paths are refused before any write', async (t) => {
  for (const [one, two, worker] of [
    ['/run/api.sock', '/run/api.sock', '/run/api.sock'],
    ['/run/one.sock', '', '/run/one.sock'],
    ['/run/one.sock', 'two.sock', '/run/one.sock,two.sock'],
    ['/run/one.sock', '/run/two.sock', '/run/one.sock'],
  ]) {
    const envs = { 'api-id': socket(one), 'api-two': socket(two), 'worker-id': socket(worker) };
    const { calls, code, output } = await scenario(t, { envs, overrides: twoApis });
    assert.equal(code, 1, JSON.stringify(envs));
    assert.match(output, /own absolute HAPPIER_AUTOMATION_WORKER_API_SOCKETS path/);
    assert.ok(calls.every((call) => call.body === null));
  }
});

test('a split API with a second replica stays pending until one is left', async (t) => {
  const result = await scenario(t, { envs: splitEnvs, overrides: twoApis, app: { replicas: 1 }, rollout: { secondApiFor: 4 } });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /pending: api 2/);
});

test('split applications are confirmed only on their own socket paths', async (t) => {
  for (const [id, name] of [['api-two', 'api 2'], ['worker-id', 'worker']]) {
    const late = await scenario(t, { envs: splitEnvs, overrides: twoApis, rollout: { oldSockets: { id, serviceFor: 5 } } });
    assert.equal(late.code, 0, late.output);
    assert.match(late.output, new RegExp(`pending: ${name}`));
    const stale = await scenario(t, { envs: splitEnvs, overrides: twoApis, rollout: { oldSockets: { id, task: true } } });
    assert.equal(stale.code, 1, stale.output);
    assert.match(stale.output, new RegExp(`replica settings mismatch: ${name}`));
  }
});

test('one application cannot serve two roles', async (t) => {
  const image = 'ghcr.io/happier-dev/relay-server:0.2.0-preview-abc';
  const app = { replicas: 1, updateConfigSwarm: stopFirst, rollbackConfigSwarm: stopFirst };
  for (const [images, overrides] of [
    [{ api: image, worker: image }, { DOKPLOY_WORKER_APPLICATION_ID: 'api-id' }],
    [{ api: image, worker: image }, { DOKPLOY_API_APPLICATION_ID: 'api-id,worker-id' }],
    [{ api: image, ui: 'ghcr.io/happier-dev/webapp:0.2.0-preview-abc' }, { DOKPLOY_UI_APPLICATION_ID: 'api-id' }],
  ]) {
    const { calls, code, output } = await scenario(t, { app, images, overrides });
    assert.equal(code, 1, output);
    assert.match(output, /application of its own/);
    assert.deepEqual(calls, []);
  }
});

test('one application per service is the rule everywhere else', async (t) => {
  for (const overrides of [{ DOKPLOY_WORKER_APPLICATION_ID: 'worker-id,worker-two' }, { DOKPLOY_API_APPLICATION_ID: 'api-id,api-id' }]) {
    const { calls, code } = await scenario(t, { overrides });
    assert.equal(code, 1);
    assert.deepEqual(calls, []);
  }
});

test('missing Dokploy rollout read permission refuses before mutating application configuration', async (t) => {
  const result = await scenario(t, { rollout: { readDenied: true } });
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /docker.getConfig.*403/);
  assert.ok(result.calls.every(call => call.body === null));
});

test('a completed rollout with a stale replica fails exact-image verification', async (t) => {
  const result = await scenario(t, { rollout: { mixed: true } });
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /replica.*image/);
});

test('unhealthy replicas and missing health checks fail visibly', async (t) => {
  for (const rollout of [{ unhealthy: true }, { noHealth: true }]) {
    const result = await scenario(t, { rollout });
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /health/);
  }
});


test('a service without a health check is confirmed by its completed Swarm update on the exact image', async (t) => {
  // Production worker (2026-12-07): no service or image health check; Swarm's update monitor owns liveness.
  const result = await scenario(t, { rollout: { noServiceHealthcheck: true, pending: true } });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /rollout confirmed: api/);
  assert.match(result.output, /rollout confirmed: worker/);
});

test('container health starting keeps the rollout pending until healthy', async (t) => {
  const result = await scenario(t, { rollout: { starting: true } });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /rollout pending: api/);
  assert.match(result.output, /rollout confirmed: api/);
});

test('a scaled-to-zero server refuses live confirmation before any write', async (t) => {
  const result = await scenario(t, { rollout: { scaledZero: true } });
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /running replicas/);
  assert.ok(result.calls.every(call => call.body === null));
});

test('a fresh completed service with missing settings fails before deploying the worker', async (t) => {
  const { calls, code, output } = await scenario(t, { rollout: { staleServiceSettings: true } });
  assert.equal(code, 1, output);
  assert.match(output, /service settings mismatch: api/);
  assert.deepEqual(calls.filter(call => call.route.endsWith('application.deploy')).map(call => call.body.applicationId), ['api-id']);
});

test('a fresh completed service scaled to zero fails before deploying the worker', async (t) => {
  const { calls, code, output } = await scenario(t, { rollout: { scaleDown: true } });
  assert.equal(code, 1, output);
  assert.match(output, /running replicas: api/);
  assert.deepEqual(calls.filter(call => call.route.endsWith('application.deploy')).map(call => call.body.applicationId), ['api-id']);
});

test('worker preflight accepts explicit update and rollback configs with Docker default order', async (t) => {
  const images = { worker: 'ghcr.io/happier-dev/relay-server:0.2.0-preview-abc' };
  const app = { updateConfigSwarm: { Order: '' }, rollbackConfigSwarm: {} };
  const { code, output } = await scenario(t, { images, app });
  assert.equal(code, 0, output);
  assert.match(output, /rollout confirmed: worker/);
});
