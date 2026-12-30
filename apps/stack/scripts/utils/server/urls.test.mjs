import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createBuiltinRelayAccessSelection } from '@happier-dev/cli-common/relayAccess';

import { getPublicServerUrlEnvOverride, getWebappUrlEnvOverride, resolveServerUrls, resolveStackServerEndpoint } from './urls.mjs';
import { buildServerRuntimeEnv } from './server_env.mjs';
import { sanitizeStackTestRunnerEnv } from '../test/test_env.mjs';

async function createIsolatedStackStorage(t) {
  const storageDir = await mkdtemp(join(tmpdir(), 'hstack-server-urls-storage-'));
  t.after(async () => {
    await rm(storageDir, { recursive: true, force: true });
  });
  return {
    storageDir,
    stackName: `stack-${basename(storageDir)}`,
  };
}

async function writeStackEnvAtStorageRoot(storageDir, stackName, contents) {
  const stackDir = join(storageDir, stackName);
  await mkdir(stackDir, { recursive: true });
  await writeFile(join(stackDir, 'env'), contents, 'utf-8');
}

test('a fresh named Stack resolves its configured Home before falling back to a local port', async (t) => {
  const { storageDir, stackName } = await createIsolatedStackStorage(t);
  const input = { env: {
    HAPPIER_STACK_STORAGE_DIR: storageDir,
    HAPPIER_STACK_STACK: stackName,
    HAPPIER_SERVER_URL: 'https://another-stack.example.test',
  }, runtimeState: null };
  assert.equal((await resolveStackServerEndpoint(input)).internalServerUrl, 'http://127.0.0.1:3005');
  await writeStackEnvAtStorageRoot(storageDir, stackName, [
    'HAPPIER_SERVER_URL=https://fresh-home.example.test/',
    'HAPPIER_PUBLIC_SERVER_URL=https://public-home.example.test/',
    'HAPPIER_STACK_SERVER_PORT=3005',
  ].join('\n'));
  const endpoint = await resolveStackServerEndpoint(input);
  assert.equal(endpoint.internalServerUrl, 'https://fresh-home.example.test');
  assert.equal(endpoint.publicServerUrl, 'https://public-home.example.test');
  assert.equal(endpoint.port, 443);
  assert.equal(endpoint.runtimePort, null);
});

test('passive named-stack URL resolution leaves the Tailscale command and unconfigured relay providers unloaded', async (t) => {
  const { storageDir, stackName } = await createIsolatedStackStorage(t);
  const urlsModule = new URL('./urls.mjs', import.meta.url).href;
  const commandModule = new URL('../../tailscale.mjs', import.meta.url).href;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { registerHooks } from 'node:module';
    let commandLoads = 0;
    let relayImplementationLoads = 0;
    registerHooks({
      load(url, context, nextLoad) {
        if (url === ${JSON.stringify(commandModule)}) commandLoads++;
        if (['/relayAccess/catalog.js', '/relayAccess/registry.js', '/plugins/contributions/accessProviders.js']
          .some(suffix => url.endsWith(suffix))) relayImplementationLoads++;
        return nextLoad(url, context);
      },
    });
    const { resolveServerUrls } = await import(${JSON.stringify(urlsModule)});
    const { internalServerUrl, publicServerUrlSource } = await resolveServerUrls({
      serverPort: 43123, allowEnable: false,
    });
    console.log(JSON.stringify({ internalServerUrl, publicServerUrlSource, commandLoads, relayImplementationLoads }));
  `], { encoding: 'utf8', env: {
    ...sanitizeStackTestRunnerEnv(process.env, { isolatedStackRoot: storageDir }),
    HOME: join(storageDir, 'home'),
    HAPPIER_HOME_DIR: join(storageDir, 'cli'),
    HAPPIER_STACK_STORAGE_DIR: storageDir,
    HAPPIER_STACK_STACK: stackName,
  } });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout.trim()), {
    internalServerUrl: 'http://127.0.0.1:43123',
    publicServerUrlSource: 'default',
    commandLoads: 0,
    relayImplementationLoads: 0,
  });
});

test('canonical URL owner preserves the configured signing identity across server projection', async (t) => {
  const { storageDir, stackName } = await createIsolatedStackStorage(t);
  const canonical = ['https:', '', 'signing.example.test'].join('/');
  const ingress = ['https:', '', 'ingress.example.test'].join('/');
  await writeStackEnvAtStorageRoot(storageDir, stackName, [
    `HAPPIER_CANONICAL_SERVER_URL=${canonical}`,
    `HAPPIER_PUBLIC_SERVER_URL=${ingress}`,
  ].join('\n'));
  const env = {
    HOME: join(storageDir, 'home'),
    HAPPIER_STACK_STACK: stackName,
    HAPPIER_STACK_STORAGE_DIR: storageDir,
    HAPPIER_CANONICAL_SERVER_URL: canonical,
    HAPPIER_PUBLIC_SERVER_URL: ingress,
    HAPPIER_STACK_TAILSCALE_PREFER_PUBLIC_URL: '0',
    HAPPIER_STACK_TAILSCALE_SERVE: '0',
  };
  const urls = await resolveServerUrls({ env, serverPort: 43123, allowEnable: false });
  const serverEnv = buildServerRuntimeEnv({ baseEnv: env, serverPort: 43123, ...urls });
  assert.equal(urls.canonicalServerUrl === canonical, true,
    'the configured signing identity must not become the public ingress');
  assert.equal(serverEnv.HAPPIER_CANONICAL_SERVER_URL === urls.canonicalServerUrl, true,
    'server projection must consume the same canonical decision');
  assert.equal(urls.publicServerUrl === ingress, true,
    'selecting signing identity must preserve public ingress');
});

test('daemon-only canonical selection consumes the same signing identity as local startup', async (t) => {
  const { storageDir, stackName } = await createIsolatedStackStorage(t);
  const stackDir = join(storageDir, stackName);
  const canonical = ['https:', '', 'signing.example.test'].join('/');
  const ingress = ['https:', '', 'forward.example.test'].join('/');
  await writeStackEnvAtStorageRoot(storageDir, stackName,
    `HAPPIER_CANONICAL_SERVER_URL=${canonical}\nHAPPIER_STACK_REPO_DIR=${storageDir}\n`);
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    const probeEnv = { ...process.env };
    let probePhase = 'import';
    try {
      const { recordStackRuntimeStart } = await import(process.env.HSTACK_STATE_MODULE);
      const { resolveServerUrls } = await import(process.env.HSTACK_URLS_MODULE);
      probePhase = 'record';
      await recordStackRuntimeStart(probeEnv.HAPPIER_STACK_RUNTIME_STATE_PATH, {
        stackName: probeEnv.HAPPIER_STACK_STACK, ownerPid: process.pid,
        serverConnection: { internalServerUrl: probeEnv.HAPPIER_PUBLIC_SERVER_URL,
          publicServerUrl: probeEnv.HAPPIER_PUBLIC_SERVER_URL },
      });
      probePhase = 'resolve';
      const urls = await resolveServerUrls({ env: probeEnv, allowEnable: false });
      console.log(JSON.stringify({
        liveConnectionUsed: urls.internalServerUrl === probeEnv.HAPPIER_PUBLIC_SERVER_URL,
        canonicalMatches: urls.canonicalServerUrl === probeEnv.HAPPIER_CANONICAL_SERVER_URL,
      }));
    } catch (error) {
      console.log(JSON.stringify({
        probePhase, errorName: error.name,
        errorCode: /^[A-Z_]+$/.test(error.code ?? '') ? error.code : null,
        errorSites: String(error.stack ?? '').split('\\n').slice(1)
          .map(frame => frame.match(/([A-Za-z_]+\\.mjs:\\d+:\\d+)/)?.[1]).filter(Boolean),
      }));
      process.exitCode = 1;
    }
  `], { encoding: 'utf8', env: {
    ...sanitizeStackTestRunnerEnv(process.env, { isolatedStackRoot: storageDir }),
    HOME: join(storageDir, 'home'),
    HAPPIER_STACK_STACK: stackName,
    HAPPIER_STACK_STORAGE_DIR: storageDir,
    HAPPIER_STACK_ENV_FILE: join(stackDir, 'env'),
    HAPPIER_STACK_REPO_DIR: storageDir,
    HAPPIER_STACK_RUNTIME_STATE_PATH: join(stackDir, 'stack.runtime.json'),
    HAPPIER_STACK_CLI_HOME_DIR: join(stackDir, 'cli'),
    HAPPIER_STACK_PROCESS_KIND: 'infra',
    HAPPIER_CANONICAL_SERVER_URL: canonical,
    HAPPIER_PUBLIC_SERVER_URL: ingress,
    HSTACK_STATE_MODULE: new URL('../stack/runtime_state.mjs', import.meta.url).href,
    HSTACK_URLS_MODULE: new URL('./urls.mjs', import.meta.url).href,
  } });
  assert.equal(result.status, 0, 'the real native owner probe must complete: ' + result.stdout.trim());
  const observed = JSON.parse(result.stdout.trim());
  assert.equal(observed.liveConnectionUsed, true, 'the real runtime connection must be admitted');
  assert.equal(observed.canonicalMatches, true, 'native and local startup must consume the same identity');
});

test('the endpoint owner uses the live external connection on a daemon-only host instead of its stale local port', async (t) => {
  const { storageDir, stackName } = await createIsolatedStackStorage(t);
  const runtimeState = {
    ownerPid: process.pid,
    ports: { server: 3010 },
    processes: { daemonPid: process.pid },
    placement: { server: 'external', daemon: 'local' },
    serverConnection: {
      internalServerUrl: 'http://127.0.0.1:3020',
      publicServerUrl: 'http://happier-qa.localhost:3020',
    },
  };
  const input = {
    stackName,
    env: { HAPPIER_STACK_STACK: stackName, HAPPIER_STACK_STORAGE_DIR: storageDir, HAPPIER_STACK_SERVER_PORT: '3010' },
    runtimeState,
    // Substitute only OS process liveness/ownership; endpoint selection remains real.
    trustOptions: { isPidAliveImpl: () => true, isPidOwnedByStackImpl: async () => true },
  };
  const endpoint = await resolveStackServerEndpoint(input);
  assert.equal(endpoint.internalServerUrl, runtimeState.serverConnection.internalServerUrl);
  assert.equal(endpoint.port, 3020);
  assert.equal(endpoint.runtimePort, null, 'an external connection is not a local listener');
  assert.equal(endpoint.publicServerUrl, runtimeState.serverConnection.publicServerUrl);
  const restarted = await resolveStackServerEndpoint({ ...input, runtimeState: {
    ...runtimeState, serverConnection: { internalServerUrl: 'https://home.example.test', publicServerUrl: 'https://home.example.test' },
  } });
  assert.equal(restarted.internalServerUrl, 'https://home.example.test');
  assert.equal(restarted.port, 443);
  assert.equal((await resolveStackServerEndpoint({ ...input,
    trustOptions: { ...input.trustOptions, isPidAliveImpl: () => false },
  })).port, 3010, 'stopped runtime connection must not override current configuration');
});

test('resolveStackServerEndpoint refuses to route auth to a default port when remote listener ownership is inconclusive', async (t) => {
  const { storageDir, stackName } = await createIsolatedStackStorage(t);
  await writeStackEnvAtStorageRoot(storageDir, stackName, 'HAPPIER_STACK_SERVER_PORT=3005\n');
  const input = {
    env: { HAPPIER_STACK_STACK: stackName, HAPPIER_STACK_STORAGE_DIR: storageDir },
    runtimeState: {
      ownerPid: process.pid, processes: {}, ports: { server: 23456 },
      placement: { server: 'mac-host' },
      remoteTargets: { 'mac-host': { services: { server: true } } },
    },
    trustOptions: {
      isPidAliveImpl: () => true,
      isPidOwnedByStackImpl: async () => true,
      listenerOwnershipOptions: {
        listenerTotalTimeoutMs: 30,
        listListenPidsWithStatusImpl: async () => ({ status: 'timeout', supported: true, pids: [], reason: 'listener-discovery-timeout' }),
      },
    },
  };
  await assert.rejects(resolveStackServerEndpoint(input), { code: 'ELISTENERDISCOVERYINCONCLUSIVE' });
  const diagnostic = await resolveStackServerEndpoint({
    ...input, defaultPort: null,
    trustOptions: { ...input.trustOptions, throwOnInconclusive: false },
  });
  assert.equal(diagnostic.runtimePort, null);
});

test('resolveStackServerEndpoint completes the established Stack observation budget for a slow owned remote forward', async (t) => {
  const { storageDir, stackName } = await createIsolatedStackStorage(t);
  await writeStackEnvAtStorageRoot(storageDir, stackName, 'HAPPIER_STACK_SERVER_PORT=3005\n');
  const endpoint = await resolveStackServerEndpoint({
    env: { HAPPIER_STACK_STACK: stackName, HAPPIER_STACK_STORAGE_DIR: storageDir },
    runtimeState: {
      ownerPid: process.pid, processes: {}, ports: { server: 23456 },
      placement: { server: 'mac-host' }, remoteTargets: { 'mac-host': { services: { server: true } } },
    },
    trustOptions: {
      isPidAliveImpl: () => true,
      isPidOwnedByStackImpl: async () => true,
      listenerOwnershipOptions: {
        // The OS probe is slower than the old 750ms fast probe, within Stack info's existing 5s budget.
        listListenPidsWithStatusImpl: async () => {
          await new Promise(resolve => setTimeout(resolve, 1000));
          return { status: 'ok', supported: true, pids: [process.pid] };
        },
        isPidOwnedByStackImpl: async () => true,
        getProcessGroupIdImpl: async () => process.pid,
      },
    },
  });
  assert.equal(endpoint.internalServerUrl, 'http://127.0.0.1:23456');
});

test('resolveStackServerEndpoint verifies recorded remote forward custody when broad discovery times out', async (t) => {
  const { storageDir, stackName } = await createIsolatedStackStorage(t);
  const forwardPid = process.pid + 100;
  const input = {
    env: { HAPPIER_STACK_STACK: stackName, HAPPIER_STACK_STORAGE_DIR: storageDir },
    runtimeState: {
      ownerPid: process.pid, processes: {}, ports: { server: 23456 },
      placement: { server: 'mac-host' },
      remoteTargets: { 'mac-host': { services: { server: true }, forwardPid } },
    },
    trustOptions: {
      isPidAliveImpl: () => true,
      isPidOwnedByStackImpl: async () => true,
      listenerOwnershipOptions: {
        listenerTotalTimeoutMs: 30,
        // Only the OS listener/identity boundaries are substituted.
        listListenPidsWithStatusImpl: async (_port, { candidatePids }) => candidatePids?.includes(forwardPid)
          ? { status: 'ok', supported: true, pids: [forwardPid] }
          : { status: 'timeout', supported: true, pids: [], reason: 'listener-discovery-timeout' },
        isPidOwnedByStackImpl: async () => true,
        getProcessGroupIdImpl: async () => forwardPid,
      },
    },
  };
  assert.equal((await resolveStackServerEndpoint(input)).runtimePort, 23456);
  assert.equal((await resolveStackServerEndpoint({ ...input, trustOptions: {
    ...input.trustOptions, isPidAliveImpl: pid => pid !== forwardPid,
  } })).runtimePort, null);
  assert.equal((await resolveStackServerEndpoint({ ...input, trustOptions: {
    ...input.trustOptions, listenerOwnershipOptions: {
      ...input.trustOptions.listenerOwnershipOptions, isPidOwnedByStackImpl: async () => false,
    },
  } })).runtimePort, null);
  assert.equal((await resolveStackServerEndpoint({ ...input, trustOptions: {
    ...input.trustOptions, listenerOwnershipOptions: {
      ...input.trustOptions.listenerOwnershipOptions,
      listListenPidsWithStatusImpl: async () => ({ status: 'ok', supported: true, pids: [] }),
    },
  } })).runtimePort, null);
  assert.equal((await resolveStackServerEndpoint({ ...input, trustOptions: {
    ...input.trustOptions, listenerOwnershipOptions: {
      ...input.trustOptions.listenerOwnershipOptions,
      listListenPidsWithStatusImpl: async () => ({ status: 'ok', supported: true, pids: [forwardPid + 1] }),
    },
  } })).runtimePort, null);
});

test('getPublicServerUrlEnvOverride prefers HAPPIER_PUBLIC_SERVER_URL over HAPPIER_STACK_SERVER_URL when both are stack-local', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hstack-server-urls-'));
  const envPath = join(dir, 'stack.env');
  await writeFile(
    envPath,
    [
      'HAPPIER_PUBLIC_SERVER_URL=https://public.stack.example.test',
      'HAPPIER_STACK_SERVER_URL=http://127.0.0.1:3005',
    ].join('\n'),
    'utf-8'
  );

  const out = getPublicServerUrlEnvOverride({
    env: {
      HAPPIER_STACK_STACK: 'dev-built',
      HAPPIER_STACK_ENV_FILE: envPath,
      HAPPIER_PUBLIC_SERVER_URL: 'https://public.stack.example.test',
      HAPPIER_STACK_SERVER_URL: 'http://127.0.0.1:3005',
    },
    serverPort: 3005,
  });

  assert.equal(out.envPublicUrl, 'https://public.stack.example.test');
  assert.equal(out.publicServerUrl, 'https://public.stack.example.test');
});

test('getPublicServerUrlEnvOverride falls back to HAPPIER_STACK_SERVER_URL when no public URL is set', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hstack-server-urls-'));
  const envPath = join(dir, 'stack.env');
  await writeFile(envPath, 'HAPPIER_STACK_SERVER_URL=https://stack-share.example.test\n', 'utf-8');

  const out = getPublicServerUrlEnvOverride({
    env: {
      HAPPIER_STACK_STACK: 'dev-built',
      HAPPIER_STACK_ENV_FILE: envPath,
      HAPPIER_STACK_SERVER_URL: 'https://stack-share.example.test',
    },
    serverPort: 3005,
  });

  assert.equal(out.envPublicUrl, 'https://stack-share.example.test');
  assert.equal(out.publicServerUrl, 'https://stack-share.example.test');
});

test('getPublicServerUrlEnvOverride expands ~/ explicit env file overrides against HOME', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hstack-server-urls-'));
  const homeDir = join(dir, 'home');
  const envPath = join(homeDir, '.happier', 'stacks', 'dev', 'env');
  await mkdir(join(homeDir, '.happier', 'stacks', 'dev'), { recursive: true });
  await writeFile(envPath, 'HAPPIER_STACK_SERVER_URL=https://stack-share.example.test\n', 'utf-8');

  const out = getPublicServerUrlEnvOverride({
    env: {
      HOME: homeDir,
      HAPPIER_STACK_STACK: 'dev',
      HAPPIER_STACK_ENV_FILE: '~/.happier/stacks/dev/env',
      HAPPIER_STACK_SERVER_URL: 'https://stack-share.example.test',
    },
    serverPort: 3005,
  });

  assert.equal(out.envPublicUrl, 'https://stack-share.example.test');
  assert.equal(out.publicServerUrl, 'https://stack-share.example.test');
});

test('getPublicServerUrlEnvOverride ignores a leaked global HAPPIER_PUBLIC_SERVER_URL when the stack env does not set one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hstack-server-urls-'));
  const envPath = join(dir, 'stack.env');
  await writeFile(
    envPath,
    [
      'HAPPIER_STACK_STACK=main',
      'HAPPIER_STACK_SERVER_PORT=4102',
      'HAPPIER_STACK_TAILSCALE_PREFER_PUBLIC_URL=0',
      'HAPPIER_STACK_TAILSCALE_SERVE=0',
      '',
    ].join('\n'),
    'utf-8'
  );

  const out = getPublicServerUrlEnvOverride({
    env: {
      HAPPIER_STACK_STACK: 'main',
      HAPPIER_STACK_ENV_FILE: envPath,
      HAPPIER_PUBLIC_SERVER_URL: 'https://public.machine.example.test',
    },
    serverPort: 4102,
  });

  assert.equal(out.envPublicUrl, '');
  assert.equal(out.publicServerUrl, 'http://localhost:4102');
});

test('getPublicServerUrlEnvOverride uses HAPPIER_STACK_STORAGE_DIR when resolving fallback stack env paths', async (t) => {
  const { storageDir, stackName } = await createIsolatedStackStorage(t);
  await writeStackEnvAtStorageRoot(
    storageDir,
    stackName,
    [
      'HAPPIER_STACK_SERVER_PORT=4102',
      'HAPPIER_STACK_TAILSCALE_PREFER_PUBLIC_URL=0',
      'HAPPIER_STACK_TAILSCALE_SERVE=0',
      '',
    ].join('\n')
  );

  const out = getPublicServerUrlEnvOverride({
    env: {
      HAPPIER_STACK_STACK: stackName,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      HAPPIER_PUBLIC_SERVER_URL: 'https://public.machine.example.test',
    },
    serverPort: 4102,
  });

  assert.equal(out.envPublicUrl, '');
  assert.equal(out.publicServerUrl, 'http://localhost:4102');
});

test('getPublicServerUrlEnvOverride ignores a leaked global HAPPIER_PUBLIC_SERVER_URL for non-main stacks when no stack env file exists', async (t) => {
  const { storageDir, stackName } = await createIsolatedStackStorage(t);
  const out = getPublicServerUrlEnvOverride({
    env: {
      HAPPIER_STACK_STACK: stackName,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      HAPPIER_PUBLIC_SERVER_URL: 'https://public.machine.example.test',
    },
    serverPort: 4102,
  });

  assert.equal(out.envPublicUrl, '');
  assert.equal(out.publicServerUrl, 'http://localhost:4102');
});

test('getWebappUrlEnvOverride uses HAPPIER_STACK_STORAGE_DIR when resolving fallback stack env paths', async (t) => {
  const { storageDir, stackName } = await createIsolatedStackStorage(t);
  await writeStackEnvAtStorageRoot(
    storageDir,
    stackName,
    [
      'HAPPIER_STACK_SERVER_PORT=4102',
      'HAPPIER_STACK_TAILSCALE_PREFER_PUBLIC_URL=0',
      'HAPPIER_STACK_TAILSCALE_SERVE=0',
      '',
    ].join('\n')
  );

  const out = getWebappUrlEnvOverride({
    env: {
      HAPPIER_STACK_STACK: stackName,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      HAPPIER_WEBAPP_URL: 'https://hosted.example.test',
    },
  });

  assert.equal(out.envWebappUrl, '');
});

test('getWebappUrlEnvOverride ignores a leaked global HAPPIER_WEBAPP_URL when no stack env file exists', async (t) => {
  const { storageDir, stackName } = await createIsolatedStackStorage(t);
  const out = getWebappUrlEnvOverride({
    env: {
      HAPPIER_STACK_STACK: stackName,
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      HAPPIER_WEBAPP_URL: 'https://hosted.example.test',
    },
  });

  assert.equal(out.envWebappUrl, '');
});

test('resolveServerUrls keeps the local origin when a persisted Cloudflare hostname has no verified connector', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hstack-server-urls-relay-'));
  const homeDir = join(dir, 'home');
  const envPath = join(dir, 'stack.env');
  await mkdir(join(homeDir, '.happier', 'relay', 'access'), { recursive: true });
  await writeFile(
    join(homeDir, '.happier', 'relay', 'access', 'local.json'),
    JSON.stringify(createBuiltinRelayAccessSelection('cloudflareNamed', { hostname: 'relay.example.test' }, [
      {
        purpose: 'tunnel.manage',
        credentialRef: {
          kind: 'connectedAccount',
          account: { service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'account-a' },
        },
      },
    ])),
    'utf-8'
  );
  await writeFile(envPath, 'HAPPIER_STACK_SERVER_PORT=3005\n', 'utf-8');

  try {
    const out = await resolveServerUrls({
      env: {
        HOME: homeDir,
        HAPPIER_STACK_STACK: 'dev-built',
        HAPPIER_STACK_ENV_FILE: envPath,
        // Real stacks typically inherit the stack.env values into env via withStackEnv.
        // A desired hostname alone does not establish a verified public endpoint.
        HAPPIER_STACK_SERVER_URL: 'http://127.0.0.1:3005',
        HAPPIER_STACK_TAILSCALE_PREFER_PUBLIC_URL: '0',
        HAPPIER_STACK_TAILSCALE_SERVE: '0',
      },
      serverPort: 3005,
      allowEnable: false,
    });

    assert.equal(out.publicServerUrl, 'http://happier-dev-built.localhost:3005');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('resolveServerUrls ignores persisted tailscale relay access config when stack tailscale public-url preference is disabled', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hstack-server-urls-relay-'));
  const homeDir = join(dir, 'home');
  const binDir = join(dir, 'bin');
  const envPath = join(dir, 'stack.env');
  await mkdir(join(homeDir, '.happier', 'relay', 'access'), { recursive: true });
  await mkdir(binDir, { recursive: true });
  await writeFile(
    join(homeDir, '.happier', 'relay', 'access', 'local.json'),
    JSON.stringify(createBuiltinRelayAccessSelection('tailscaleFunnel')),
    'utf-8'
  );
  const tailscaleBin = join(binDir, 'tailscale');
  await writeFile(
    tailscaleBin,
    [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'if [[ "${1:-}" == "status" && "${2:-}" == "--json" ]]; then',
      "  printf '%s\\n' '{\"BackendState\":\"Running\",\"Self\":{\"DNSName\":\"relay.example.test\"},\"HaveNodeKey\":true}'",
      '  exit 0',
      'fi',
      'if [[ "${1:-}" == "funnel" && "${2:-}" == "status" ]]; then',
      "  printf '%s\\n' 'https://relay.example.test (Funnel on)' '|-- / proxy http://127.0.0.1:3005'",
      '  exit 0',
      'fi',
      'echo "unexpected args: $*" >&2',
      'exit 1',
      '',
    ].join('\n'),
    'utf-8'
  );
  await chmod(tailscaleBin, 0o755);
  await writeFile(envPath, 'HAPPIER_STACK_SERVER_URL=http://127.0.0.1:3005\n', 'utf-8');

  try {
    const out = await resolveServerUrls({
      env: {
        HOME: homeDir,
        HAPPIER_STACK_STACK: 'main',
        HAPPIER_STACK_ENV_FILE: envPath,
        HAPPIER_STACK_TAILSCALE_PREFER_PUBLIC_URL: '0',
        HAPPIER_STACK_TAILSCALE_SERVE: '0',
        HAPPIER_TAILSCALE_BIN: tailscaleBin,
      },
      serverPort: 3005,
      allowEnable: false,
    });

    assert.equal(out.publicServerUrl, 'http://localhost:3005');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('resolveServerUrls prefers the persisted tailscale relay access url when the current upstream matches and tailscale public urls are allowed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hstack-server-urls-relay-'));
  const homeDir = join(dir, 'home');
  const binDir = join(dir, 'bin');
  const envPath = join(dir, 'stack.env');
  await mkdir(join(homeDir, '.happier', 'relay', 'access'), { recursive: true });
  await mkdir(binDir, { recursive: true });
  await writeFile(
    join(homeDir, '.happier', 'relay', 'access', 'local.json'),
    JSON.stringify(createBuiltinRelayAccessSelection('tailscaleFunnel')),
    'utf-8'
  );
  const tailscaleBin = join(binDir, 'tailscale');
  await writeFile(
    tailscaleBin,
    [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'if [[ "${1:-}" == "status" && "${2:-}" == "--json" ]]; then',
      "  printf '%s\\n' '{\"BackendState\":\"Running\",\"Self\":{\"DNSName\":\"relay.example.test\"},\"HaveNodeKey\":true}'",
      '  exit 0',
      'fi',
      'if [[ "${1:-}" == "funnel" && "${2:-}" == "status" ]]; then',
      "  printf '%s\\n' 'https://relay.example.test (Funnel on)' '|-- / proxy http://127.0.0.1:3005'",
      '  exit 0',
      'fi',
      'echo "unexpected args: $*" >&2',
      'exit 1',
      '',
    ].join('\n'),
    'utf-8'
  );
  await chmod(tailscaleBin, 0o755);
  await writeFile(envPath, 'HAPPIER_STACK_SERVER_PORT=3005\n', 'utf-8');

  try {
    const out = await resolveServerUrls({
      env: {
        HOME: homeDir,
        HAPPIER_STACK_STACK: 'main',
        HAPPIER_STACK_ENV_FILE: envPath,
        HAPPIER_STACK_TAILSCALE_PREFER_PUBLIC_URL: '1',
        HAPPIER_STACK_TAILSCALE_SERVE: '0',
        HAPPIER_TAILSCALE_BIN: tailscaleBin,
      },
      serverPort: 3005,
      allowEnable: false,
    });

    assert.equal(out.publicServerUrl, 'https://relay.example.test');
    assert.equal(out.publicServerUrlSource, 'relay-access');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

async function writeFakeTailscaleBin(binDir, dnsName) {
  const tailscaleBin = join(binDir, 'tailscale');
  await writeFile(
    tailscaleBin,
    [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'if [[ "${1:-}" == "status" && "${2:-}" == "--json" ]]; then',
      `  printf '%s\\n' '{"BackendState":"Running","Self":{"DNSName":"${dnsName}"},"HaveNodeKey":true}'`,
      '  exit 0',
      'fi',
      'if [[ "${1:-}" == "funnel" && "${2:-}" == "status" ]]; then',
      `  printf '%s\\n' 'https://${dnsName} (Funnel on)' '|-- / proxy http://127.0.0.1:3005'`,
      '  exit 0',
      'fi',
      'echo "unexpected args: $*" >&2',
      'exit 1',
      '',
    ].join('\n'),
    'utf-8'
  );
  await chmod(tailscaleBin, 0o755);
  return tailscaleBin;
}

test('resolveServerUrls keeps the named-stack canonical origin stable while inferred public ingress rotates', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hstack-server-urls-canonical-'));
  const homeDir = join(dir, 'home');
  const binDir = join(dir, 'bin');
  const envPath = join(dir, 'stack.env');
  await mkdir(join(homeDir, '.happier', 'relay', 'access'), { recursive: true });
  await mkdir(binDir, { recursive: true });
  await writeFile(
    join(homeDir, '.happier', 'relay', 'access', 'local.json'),
    JSON.stringify(createBuiltinRelayAccessSelection('tailscaleFunnel')),
    'utf-8'
  );
  await writeFile(envPath, 'HAPPIER_STACK_SERVER_PORT=3005\n', 'utf-8');

  const env = {
    HOME: homeDir,
    HAPPIER_STACK_STACK: 'agent-qa',
    HAPPIER_STACK_ENV_FILE: envPath,
    HAPPIER_STACK_TAILSCALE_PREFER_PUBLIC_URL: '1',
    HAPPIER_STACK_TAILSCALE_SERVE: '0',
  };

  try {
    const first = await resolveServerUrls({
      env: { ...env, HAPPIER_TAILSCALE_BIN: await writeFakeTailscaleBin(binDir, 'relay-one.example.test') },
      serverPort: 3005,
      allowEnable: false,
    });
    const second = await resolveServerUrls({
      env: { ...env, HAPPIER_TAILSCALE_BIN: await writeFakeTailscaleBin(binDir, 'relay-two.example.test') },
      serverPort: 3005,
      allowEnable: false,
    });

    assert.equal(first.publicServerUrl, 'https://relay-one.example.test');
    assert.equal(second.publicServerUrl, 'https://relay-two.example.test');
    assert.equal(first.canonicalServerUrl, 'http://happier-agent-qa.localhost:3005');
    assert.equal(
      second.canonicalServerUrl,
      first.canonicalServerUrl,
      'a rotating public ingress must never rotate the stack auth audience'
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('resolveServerUrls keeps an explicit operator stack public URL as the canonical origin', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hstack-server-urls-canonical-explicit-'));
  const envPath = join(dir, 'stack.env');
  await writeFile(envPath, 'HAPPIER_PUBLIC_SERVER_URL=https://ops.example.test\n', 'utf-8');

  try {
    const out = await resolveServerUrls({
      env: {
        HOME: join(dir, 'home'),
        HAPPIER_STACK_STACK: 'agent-qa',
        HAPPIER_STACK_ENV_FILE: envPath,
        HAPPIER_PUBLIC_SERVER_URL: 'https://ops.example.test',
      },
      serverPort: 3005,
      allowEnable: false,
    });

    assert.equal(out.publicServerUrl, 'https://ops.example.test');
    assert.equal(out.canonicalServerUrl, 'https://ops.example.test');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('resolveServerUrls keeps the loopback canonical origin for the main stack', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hstack-server-urls-canonical-main-'));
  const envPath = join(dir, 'stack.env');
  await writeFile(envPath, 'HAPPIER_STACK_SERVER_PORT=3005\n', 'utf-8');

  try {
    const out = await resolveServerUrls({
      env: {
        HOME: join(dir, 'home'),
        HAPPIER_STACK_STACK: 'main',
        HAPPIER_STACK_ENV_FILE: envPath,
      },
      serverPort: 3005,
      allowEnable: false,
    });

    assert.equal(out.canonicalServerUrl, 'http://localhost:3005');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
