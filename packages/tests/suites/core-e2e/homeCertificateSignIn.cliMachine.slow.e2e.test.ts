import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

import {
  readStoredMachineRegistration,
  resolveMachineRegistrationPath,
  resolveRegisteredMachineId,
} from '@happier-dev/cli-common/firstPartyRuntime/cliMachineRegistration';
import { expect, test } from 'vitest';

import { decodeJwtPayload, readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { decodeStoredCredentials, type Settings } from '../../../../apps/cli/src/persistence';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { repoRootDir } from '../../src/testkit/paths';
import { resolveCliTestLaunchSpec, type CliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { sanitizeCliTestEnv } from '../../src/testkit/process/cliTestEnv';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { createStrictHomeGatewayFixture } from '../../src/testkit/tls/strictHomeGateway';
import { connectToStrictHomeGateway } from '../../src/testkit/tls/strictHomeGatewayClient';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const testDir = createRunDirs({ runLabel: 'core' }).testDir('home-certificate-cli-machine');

async function selectCertificateEnrollment(launch: CliTestLaunchSpec, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const { spawn } = await import('@homebridge/node-pty-prebuilt-multiarch');
  signal.throwIfAborted();
  // The pseudoterminal stringifies undefined entries. Omit them to preserve the saved Home selection.
  // Under CI the terminal interface draws nothing before it ends, so the choice would never appear.
  const terminalEnv = Object.fromEntries(Object.entries({ ...env, ...launch.env, CI: 'false', CONTINUOUS_INTEGRATION: 'false' }).filter(([, value]) => value !== undefined));
  const terminal = spawn(launch.command, [
    ...launch.args, 'auth', 'login', '--no-daemon-start', '--no-open',
  ], { cwd: launch.cwd ?? repoRootDir(), env: terminalEnv, name: 'xterm-256color', cols: 120, rows: 40 });
  const abort = () => terminal.kill();
  signal.addEventListener('abort', abort, { once: true });
  let selected = false;
  let screen = '';
  const data = terminal.onData(chunk => {
    if (selected) return;
    screen = (screen + chunk).slice(-4096);
    const option = /([1-9])\.\s+Client certificate and recovery key/u.exec(screen.replace(/\x1b\[[0-?]*[ -/]*[@-~]/gu, ''));
    if (!option) return;
    selected = true;
    screen = '';
    terminal.write(option[1]);
  });
  try {
    // The terminal displays the newly issued recovery key. Only retain the selection and exit status.
    return await new Promise<{ selected: boolean; exitCode: number }>(resolve => {
      terminal.onExit(({ exitCode }) => resolve({ selected, exitCode }));
    });
  } finally {
    data.dispose();
    signal.removeEventListener('abort', abort);
  }
}

test('a fresh CLI certificate sign-in persists a terminal credential and registers a Machine through strict nginx', async ({ signal }) => {
  const [protectedPort, homePort] = await Promise.all([reserveAvailablePort(), reserveAvailablePort()]);
  const origin = `https://127.0.0.1:${protectedPort}`;
  const endpoint = `${origin}/home`;
  const cliHomeDir = join(testDir, 'cli-home');
  const home = await startServerLight({
    testDir: join(testDir, 'server'), dbProvider: 'sqlite', port: homePort,
    extraEnv: {
      HAPPIER_PUBLIC_SERVER_URL: endpoint,
      HAPPIER_CANONICAL_SERVER_URL: endpoint,
      HAPPIER_SERVER_TRUST_PROXY: '127.0.0.1',
      HAPPIER_FEATURE_AUTH_MTLS__ENABLED: '1',
      HAPPIER_FEATURE_AUTH_MTLS__MODE: 'forwarded',
      HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: '1',
      HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FORMAT: 'nginx_escaped_pem',
      HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: 'subject_cn',
      HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: '1',
      HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '0',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'required_e2ee',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',
      HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED: '0',
    },
  });
  let gateway: Awaited<ReturnType<typeof createStrictHomeGatewayFixture>> | undefined;
  let launch: CliTestLaunchSpec | undefined;
  try {
    gateway = await createStrictHomeGatewayFixture({
      protectedPort, homeUrl: home.baseUrl, ordinaryHomeUrl: home.baseUrl, nginxForwardedFormat: 'nginx_escaped_pem',
    });
    await mkdir(cliHomeDir, { recursive: true, mode: 0o700 });
    const env = sanitizeCliTestEnv({
      ...process.env,
      HOME: cliHomeDir,
      USERPROFILE: cliHomeDir,
      HAPPIER_HOME_DIR: cliHomeDir,
      HAPPIER_SERVER_URL: undefined,
      HAPPIER_LOCAL_SERVER_URL: undefined,
      HAPPIER_PUBLIC_SERVER_URL: undefined,
      HAPPIER_WEBAPP_URL: undefined,
      HAPPIER_AUTH_METHOD: undefined,
      HAPPIER_VARIANT: 'dev',
      HAPPIER_NO_BROWSER_OPEN: '1',
      HAPPIER_DISABLE_CAFFEINATE: '1',
      HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
      NODE_EXTRA_CA_CERTS: gateway.serverCaPath,
    });
    launch = await resolveCliTestLaunchSpec({ testDir, env }, { preferSourceEntrypoint: true });
    const added = await runCliJson({
      cliLaunchSpec: launch, label: 'save-home', testDir, cliHomeDir, env, serverUrl: endpoint, webappUrl: origin,
      args: [
        'server', 'add', '--name', 'Certificate QA Home', '--server-url', endpoint, '--local-server-url', endpoint,
        '--webapp-url', origin, '--client-certificate', gateway.identities.A.chainPath,
        '--client-key', gateway.identities.A.keyPath, '--use', '--json',
      ],
    });
    expect(added).toMatchObject({ ok: true, kind: 'server_add' });
    const { activeServerId } = JSON.parse(await readFile(join(cliHomeDir, 'settings.json'), 'utf8')) as Settings;
    if (!activeServerId) throw new Error('CLI did not select the certificate Home');
    const serversDir = join(cliHomeDir, 'servers');
    const credentialPath = join(serversDir, activeServerId, 'access.key');
    await expect(readFile(credentialPath)).rejects.toMatchObject({ code: 'ENOENT' });

    expect(await selectCertificateEnrollment(launch, env, signal)).toEqual({ selected: true, exitCode: 0 });
    const credential = decodeStoredCredentials(JSON.parse(await readFile(credentialPath, 'utf8')));
    if (!credential) throw new Error('CLI did not persist a valid credential');
    expect(credential.encryption?.type).toBe('dataKey');
    expect(decodeJwtPayload(credential.token)?.provenance).toMatchObject({
      kind: 'terminal', authority: 'account_automation',
    });
    const registration = await readStoredMachineRegistration(resolveMachineRegistrationPath(serversDir, activeServerId));
    const machineId = registration && resolveRegisteredMachineId(registration, readAccountIdFromToken(credential.token));
    if (!machineId) throw new Error('CLI did not persist the registered Machine identity');
    const client = await connectToStrictHomeGateway(gateway, 'protected', 'A');
    expect(await client.requestJson(`${endpoint}/v1/machines/${encodeURIComponent(machineId)}`, {
      headers: { authorization: `Bearer ${credential.token}` }, signal,
    })).toMatchObject({ status: 200, data: { machine: { id: machineId } } });
    await expect.poll(() => gateway?.observations()).toEqual(expect.arrayContaining([
      expect.objectContaining({ port: protectedPort, peer: 'A', method: 'POST', route: 'prefixed_auth', status: 200 }),
      expect.objectContaining({ port: protectedPort, peer: 'A', method: 'POST', route: 'prefixed_machines', status: 200 }),
    ]));
  } finally {
    await Promise.all([
      home.stop(), gateway?.stop(), launch?.cleanup?.(), rm(cliHomeDir, { recursive: true, force: true }),
    ]);
  }
});
