import { parseArgs, parseEnv } from 'node:util';
import { HOSTED_IMAGE_REPOSITORIES, isExactHostedImage } from '../docker/hosted-images.mjs';

// The hosted alpha server serves the community catalogue; it creates no Accounts.
const ALPHA_SERVER_OPTIONS = {
  // Runners and hosted guests follow this channel; the server's default is stable.
  HAPPIER_PUBLIC_RELEASE_CHANNEL: 'alpha',
  HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true',
  AUTH_ANONYMOUS_SIGNUP_ENABLED: 'false',
  AUTH_SIGNUP_PROVIDERS: '',
  HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__PROVISION_ENABLED: 'false',
};

// Change the image and its documented runtime options; retain operator env bytes.
// API basis: https://docs.dokploy.com/docs/api/reference-application (2026-11-03).
const { values } = parseArgs({ options: { images: { type: 'string' } } });
try {
  const images = JSON.parse(values.images ?? '{}');
  // Same contract as trigger-webhooks.mjs: only production refuses an unconfigured target.
  const environment = process.env.DEPLOY_ENVIRONMENT;
  const hasApplication = Object.keys(images).some((service) => process.env[`DOKPLOY_${service.toUpperCase()}_APPLICATION_ID`]);
  if (environment && environment !== 'production' && !hasApplication) {
    console.log(`::notice::No Dokploy applications configured for environment '${environment}'. Skipping hosted image deployment.`);
    process.exit(0);
  }
  const base = process.env.DOKPLOY_API_URL;
  const key = process.env.DOKPLOY_API_KEY;
  if (!base || !key) throw new Error('DOKPLOY_API_URL and DOKPLOY_API_KEY are required');
  const headers = { 'x-api-key': key, 'content-type': 'application/json' };
  if (process.env.CF_WEBHOOK_DEPLOY_CLIENT_ID) {
    headers['CF-Access-Client-Id'] = process.env.CF_WEBHOOK_DEPLOY_CLIENT_ID;
    headers['CF-Access-Client-Secret'] = process.env.CF_WEBHOOK_DEPLOY_CLIENT_SECRET ?? '';
  }
  async function request(route, body) {
    let response;
    try {
      response = await fetch(`${base.replace(/\/$/, '')}/api/${route}`, {
        method: body ? 'POST' : 'GET', headers, ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new Error('Dokploy request failed; check deployment connectivity');
    }
    if (!response.ok) throw new Error(`Dokploy ${route.split('?')[0]} request failed (${response.status})`);
    // Dokploy v0.32.1's deploy mutation returns void. Only the read needs data.
    if (body) return;
    const text = await response.text();
    // docker.getConfig answers without a body when Docker knows no such object.
    if (!text) return;
    try { return JSON.parse(text); } catch { throw new Error('Invalid Dokploy response'); }
  }
  // Dokploy v0.32.1 docker.getConfig returns `docker inspect` for service,
  // task and container IDs. docker.read is required on the existing API key.
  const inspect = (id, serverId) => request(`docker.getConfig?${new URLSearchParams({ containerId: id, ...(serverId ? { serverId } : {}) })}`);
  // Swarm lists the variables as NAME=value, in the service and in every task.
  const hasOptions = (container, options) => {
    const running = new Set(container?.Env);
    return Object.entries(options).every(([name, value]) => running.has(`${name}=${value}`));
  };
  const matchesImage = (actual, expected) => actual === expected || (!expected.includes('@') && actual?.startsWith(`${expected}@sha256:`));
  // Dokploy supplies start-first only when the entire config is absent.
  const usesStopFirst = (config) => config != null && ['', 'stop-first'].includes(config.Order ?? '');
  async function waitForRollout(target) {
    for (;;) {
      const service = await inspect(target.appName, target.serverId);
      if (!service?.Spec) {
        if (!target.firstDeployment) throw new Error(`Dokploy rollout service is unavailable: ${target.name}`);
        await new Promise(resolve => setTimeout(resolve, target.observationIntervalMs));
        continue;
      }
      target.firstDeployment = false;
      // A rollback can restore the old ForceUpdate, but still changes the service version.
      const changed = service.Version?.Index !== target.previousVersion;
      const state = service.UpdateStatus?.State;
      if (changed && (state === 'paused' || state?.startsWith('rollback'))) {
        throw new Error(`Dokploy rollout failed: ${target.name} ${state}`);
      }
      const taskTemplate = service.Spec.TaskTemplate;
      const generation = taskTemplate?.ForceUpdate ?? 0;
      // Initial service creation has no earlier generation or update status.
      const creating = target.previousGeneration === undefined;
      const fresh = creating || generation > target.previousGeneration;
      const completed = state === 'completed' || (creating && !state);
      const container = taskTemplate?.ContainerSpec;
      if (fresh && completed && matchesImage(container?.Image, target.dockerImage)) {
        if (!hasOptions(container, target.options)) throw new Error(`Dokploy rollout service settings mismatch: ${target.name}`);
        const replicas = service.Spec.Mode?.Replicated?.Replicas;
        if (replicas === 0) throw new Error(`Dokploy rollout requires a replicated service with running replicas: ${target.name}`);
        const tasks = await request(`docker.getServiceContainersByAppName?${new URLSearchParams({ appName: target.appName, ...(target.serverId ? { serverId: target.serverId } : {}) })}`);
        if (!Array.isArray(tasks)) throw new Error(`Invalid Dokploy rollout task response: ${target.name}`);
        const running = tasks.filter(task => task.state === 'running');
        // A second worker still runs the timers, a second replica of a split API shares its socket path, however healthy they are.
        if (running.length === replicas && (!target.single || replicas === 1)) {
          let ready = true;
          for (const task of running) {
            const current = await inspect(task.containerId, target.serverId);
            const taskSpec = current?.Spec;
            if (taskSpec && (taskSpec.ForceUpdate ?? 0) !== generation) { ready = false; break; }
            const spec = taskSpec?.ContainerSpec;
            const mismatch = !matchesImage(spec?.Image, target.dockerImage) ? 'image' : !hasOptions(spec, target.options) && 'settings';
            if (mismatch) {
              if (state === 'completed') throw new Error(`Dokploy rollout replica ${mismatch} mismatch: ${target.name}`);
              // During first-time creation, Swarm may still be starting the service.
              ready = false;
              break;
            }
            if (current.Status?.State !== 'running') { ready = false; break; }
            const containerId = current.Status.ContainerStatus?.ContainerID;
            if (!containerId) throw new Error(`Dokploy rollout container read path is unavailable: ${target.name}`);
            const replica = await inspect(containerId, target.serverId);
            const health = replica?.State?.Health;
            if (!health) {
              // A declared check must be observable. Without one (the precheck accepted the
              // update monitor), the completed Swarm update on the exact image is the signal.
              if (container?.Healthcheck) throw new Error(`Dokploy rollout requires a readable container health check: ${target.name}`);
              if (!replica?.State?.Running) ready = false;
              continue;
            }
            if (health.Status === 'unhealthy') throw new Error(`Dokploy rollout replica is unhealthy: ${target.name}`);
            if (!replica.State.Running || health.Status !== 'healthy') ready = false;
          }
          if (ready) {
            console.log(`Dokploy rollout confirmed: ${target.name} ${target.dockerImage}`);
            return;
          }
        }
      }
      console.log(`Dokploy rollout pending: ${target.name} ${state ?? 'starting'}`);
      // The service owns the observation cadence; the containing deploy job owns
      // the deadline. No independent attempt budget or shorter timeout.
      await new Promise(resolve => setTimeout(resolve, target.observationIntervalMs));
    }
  }
  const targets = Object.entries(images).flatMap(([service, dockerImage]) => {
    if (!Object.hasOwn(HOSTED_IMAGE_REPOSITORIES, service)) throw new Error('Invalid hosted deployment service');
    if (!isExactHostedImage(service, dockerImage)) {
      throw new Error('Hosted deployment requires an exact versioned GHCR image');
    }
    const isAlphaImage = /^(?:[^:]+):[^:@]+-alpha-[a-f0-9]{40}(?:@sha256:[a-f0-9]{64})?$/.test(dockerImage);
    if ((environment === 'alpha') !== isAlphaImage) {
      throw new Error('Hosted image release channel does not match the alpha deployment boundary');
    }
    // The API can be several applications, comma-separated: a Swarm replica can't have a socket path of its own.
    const ids = String(process.env[`DOKPLOY_${service.toUpperCase()}_APPLICATION_ID`] ?? '').split(',').map((id) => id.trim()).filter(Boolean);
    if (!ids.length) throw new Error(`Missing Dokploy application ID for ${service}`);
    if (service !== 'api' && ids.length > 1) throw new Error(`Invalid Dokploy application IDs for ${service}`);
    return ids.map((applicationId, index) => ({ service, name: index ? `${service} ${index + 1}` : service, applicationId, dockerImage,
      single: service === 'worker' || ids.length > 1 }));
  });
  if (!targets.length) throw new Error('No hosted images selected');
  if (new Set(targets.map(({ applicationId }) => applicationId)).size !== targets.length) throw new Error('Each hosted service needs a Dokploy application of its own');
  // JSON key order is caller-controlled during manual redeploys and rollbacks.
  targets.sort((left, right) => Number(right.service === 'api') - Number(left.service === 'api'));
  // Verify the operator switched every selected app before changing any image.
  for (const target of targets) {
    const app = await request(`application.one?applicationId=${encodeURIComponent(target.applicationId)}`);
    if (app.sourceType !== 'docker') throw new Error('Switch selected Dokploy applications to Docker source before deploying');
    if (target.service !== 'ui') {
      if (!app.appName) throw new Error(`Missing Dokploy appName for rollout observation: ${target.service}`);
      target.appName = app.appName;
      target.serverId = app.serverId;
      const service = await inspect(target.appName, target.serverId);
      // Dokploy creates the service at the first deployment; until then its own settings describe it.
      target.firstDeployment = !service && ['idle', 'error'].includes(app.applicationStatus);
      const replicas = target.firstDeployment ? app.replicas : service?.Spec?.Mode?.Replicated?.Replicas;
      if (!Number.isInteger(replicas) || replicas < 1) throw new Error(`Dokploy rollout requires a replicated service with running replicas: ${target.service}`);
      const interval = target.firstDeployment
        ? app.healthCheckSwarm?.Interval || app.updateConfigSwarm?.Monitor
        : service.Spec.TaskTemplate?.ContainerSpec?.Healthcheck?.Interval || service.Spec.UpdateConfig?.Monitor;
      if (!(interval > 0)) throw new Error(`Dokploy rollout requires a configured health interval or update monitor: ${target.service}`);
      // The worker owns the timers. Dokploy applies its own mode and update order, start-first by default.
      const configured = app.modeSwarm ? app.modeSwarm.Replicated?.Replicas : app.replicas;
      if (target.service === 'api' && target.single && configured !== 1) {
        throw new Error('Several API applications need one replica each');
      }
      if (target.service === 'worker' && (configured !== 1
        || !usesStopFirst(app.updateConfigSwarm) || !usesStopFirst(app.rollbackConfigSwarm))) {
        throw new Error('Hosted deployment requires exactly one worker: set one replica and stop-first for its updates and rollbacks');
      }
      target.observationIntervalMs = interval / 1_000_000;
      target.previousVersion = service?.Version?.Index;
      target.previousGeneration = service ? (service.Spec.TaskTemplate?.ForceUpdate ?? 0) : undefined;
    }
    // An alpha build names no hosted Home while the alpha server creates no Accounts.
    const namesHome = environment !== 'alpha';
    const options = target.service === 'ui'
      ? (namesHome ? { HAPPIER_WEBAPP_SERVER_URL: process.env.DOKPLOY_UI_SERVER_URL } : {})
      : { HAPPIER_SERVER_FLAVOR: 'full', HAPPIER_DB_PROVIDER: 'postgres', HAPPIER_SERVER_UI_REQUIRED: '0', HAPPIER_SERVER_UI_DIR: '', SERVER_ROLE: target.service, HAPPIER_SOCKET_ADAPTER: 'redis-streams',
        ...(environment === 'alpha' ? ALPHA_SERVER_OPTIONS : {}) };
    if (target.service === 'ui' && namesHome && !options.HAPPIER_WEBAPP_SERVER_URL) throw new Error('DOKPLOY_UI_SERVER_URL is required');
    target.options = options;
    const marker = '\n# Happier image runtime configuration\n';
    // Replace only our block, preserving operator additions before or after it.
    const endMarker = '# End Happier image runtime configuration\n';
    const original = String(app.env ?? '').replace(/\n# Happier image runtime configuration\n[\s\S]*?\n# End Happier image runtime configuration\n/, '\n');
    target.env = original + (original.endsWith('\n') ? '' : '\n') + marker.slice(1)
      + Object.entries(options).map(([name, value]) => `${name}=${JSON.stringify(value)}`).join('\n') + '\n' + endMarker;
  }
  const apis = targets.filter(({ service }) => service === 'api');
  if (apis.length > 1) {
    const socketsOf = ({ env }) => String(parseEnv(env).HAPPIER_AUTOMATION_WORKER_API_SOCKETS ?? '');
    const sockets = (target) => socketsOf(target).split(',').map((path) => path.trim()).filter(Boolean);
    const own = apis.map(sockets);
    const paths = own.flat();
    const worker = targets.find(({ service }) => service === 'worker');
    if (own.some((list) => list.length !== 1 || !list[0].startsWith('/')) || new Set(paths).size !== apis.length
      || (worker && [...sockets(worker)].sort().join() !== [...paths].sort().join())) {
      throw new Error('Each API application needs its own absolute HAPPIER_AUTOMATION_WORKER_API_SOCKETS path, and the worker needs all of them');
    }
    // The operator's own paths decide the routing, so the rollout must show them running too.
    for (const target of worker ? [...apis, worker] : apis) target.options = { ...target.options, HAPPIER_AUTOMATION_WORKER_API_SOCKETS: socketsOf(target) };
  }
  for (const target of targets) {
    const { service, name, applicationId, dockerImage, env } = target;
    await request('application.update', { applicationId, dockerImage, env });
    await request('application.deploy', { applicationId, title: `Release ${dockerImage}` });
    console.log(`Dokploy deployment requested: ${name} ${dockerImage}`);
    if (service !== 'ui') await waitForRollout(target);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Hosted image deployment failed');
  process.exitCode = 1;
}
