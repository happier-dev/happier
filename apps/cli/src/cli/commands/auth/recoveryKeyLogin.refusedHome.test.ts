import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1 } from "@happier-dev/protocol/auth/accountPasswordCredential";
import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { randomBytes } from 'node:crypto';
import axios from '@/api/client/credentialAxios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { MachineSignInRePairRequiredError, MachineSignInRePairUnavailableError } from '@/api/machine/machineRegistrationErrors';
import { configuration, reloadConfiguration } from '@/configuration';
import * as persistence from '@/persistence';
import { adoptServerProfileHomeConnectionDescriptor, getActiveServerProfile, setServerProfileEndpointsById } from '@/server/serverProfiles';
import { handleServerCommand } from '../server';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import * as uiAuth from '@/ui/auth';
import * as recoveryKeySignInAllowed from '@/auth/assertRecoveryKeySignInAllowed';
import { handleAuthEmailNativeCommand } from './nativeEmail';

const originalAdapter = axios.defaults.adapter;
const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL',
  'HAPPIER_WEBAPP_URL', 'HAPPIER_ACTIVE_SERVER_ID']);
const homeId = 'srv_recovery_refused_home';
const ownerUrl = 'https://saved-home.example.test';
const token = `e30.${Buffer.from(JSON.stringify({ sub: 'acc-recovery-refused-home' })).toString('base64url')}.sig`;
let homeDir: string;
let signInActive = false;
let output: string[] = [];

beforeEach(async () => {
  homeDir = await createTempDir('recovery-key-refused-home-');
  env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://recovery-login.example.test',
    HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
  reloadConfiguration();
  signInActive = false;
  output = [];
  vi.spyOn(recoveryKeySignInAllowed, 'assertRecoveryKeySignInAllowed').mockResolvedValue();
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk, encodingOrCb, cb) => {
    output.push(String(chunk));
    (typeof encodingOrCb === 'function' ? encodingOrCb : cb)?.();
    return true;
  }) as typeof process.stdout.write);
});

afterEach(async () => {
  axios.defaults.adapter = originalAdapter;
  process.exitCode = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  env.restore();
  reloadConfiguration();
  await removeTempDir(homeDir);
});

/** One Account on a Home that publishes `canonicalServerUrl` and this Iroh endpoint. */
function serveHome(canonicalServerUrl: string, endpointId: string) {
  const origin = new URL(configuration.serverUrl).origin;
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async url => Response.json({
    features: {},
    capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeId } },
    ...(new URL(String(url)).pathname === '/v1/features/authenticated' ? { homeConnectionDescriptor: { v: 1,
      homeServerIdentityId: homeId, canonicalServerUrl, revision: 2,
      endpoints: [{ kind: 'https', url: canonicalServerUrl }, { kind: 'iroh', endpointId }] } } : {}),
  })));
  axios.defaults.adapter = async config => {
    const path = new URL(axios.getUri(config)).pathname;
    const reply = (status: number, data: unknown) => ({ status, statusText: 'OK', headers: {}, config, data });
    if (path === '/v1/auth/challenge') {
      return reply(200, { challengeId: 'ch-1', nonce: Buffer.from(randomBytes(32)).toString('base64'),
        issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
        audience: { serverIdentityId: homeId, origin } });
    }
    if (path === '/v1/auth') {
      if ((JSON.parse(String(config.data)) as { proofSuite?: string }).proofSuite === 'ml-dsa-65') {
        return reply(401, { error: 'Invalid signature' });
      }
      signInActive = true;
      return reply(200, { success: true, token });
    }
    if (path === '/v1/auth/email/prelogin') return reply(200, { v: 1, kind: 'password_sign_in', kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" } });
    if (path === '/v1/auth/email/login') {
      signInActive = true;
      return reply(200, { token });
    }
    // An older Home without this answer. A Home that answers "plain" makes a person confirm first, which --json can't.
    if (path === '/v1/account/encryption/currentness') return reply(404, { error: 'Not found' });
    if (path === ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1) {
      signInActive = false;
      return reply(200, { status: 'signed_out' });
    }
    throw new Error(`Unexpected request: ${config.method} ${path}`);
  };
}

async function run(...command: string[]) {
  output = [];
  await handleAuthEmailNativeCommand([...command, '--json']);
  return JSON.parse(output.join(''));
}

const login = (...options: string[]) => run('recovery-key', 'login', '--key', formatRecoveryKey(randomBytes(32)), ...options);
const emailLogin = () => run('login', '--email', 'person@example.test', '--password', 'private-password');

it('leaves no Machine or sign-in behind when this computer refuses to save the Home, and names the saved address', async () => {
  await setServerProfileEndpointsById({ id: 'owner', serverUrl: ownerUrl, webappUrl: ownerUrl });
  await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: 'owner', observation: 'exact',
    descriptor: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: ownerUrl, revision: 1,
      endpoints: [{ kind: 'https', url: ownerUrl }, { kind: 'iroh', endpointId: 'b'.repeat(64) }] } });
  serveHome(ownerUrl, 'c'.repeat(64));
  const register = vi.spyOn(uiAuth, 'registerMachineWithAuthenticatedHomeRuntime').mockResolvedValue({ machineId: 'machine-1' });

  const result = await login();

  expect(result).toMatchObject({ ok: false, error: { code: 'identity_mismatch', phase: 'credential_persistence' } });
  expect(register).not.toHaveBeenCalled();
  expect(signInActive).toBe(false);
  expect(await persistence.readStoredCredentialCustodyForServerId(configuration.activeServerId)).toBeNull();
});

it('tells a person who reinstalled the Home how to replace the saved entry', async () => {
  const serverUrl = new URL(configuration.serverUrl).origin;
  const serverId = configuration.activeServerId;
  await setServerProfileEndpointsById({ id: serverId, serverUrl, webappUrl: serverUrl, use: true });
  await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: serverId, observation: 'exact',
    descriptor: { v: 1, homeServerIdentityId: 'srv_before_reinstall', canonicalServerUrl: serverUrl, revision: 1,
      endpoints: [{ kind: 'https', url: serverUrl }] } });
  serveHome(serverUrl, 'b'.repeat(64));

  const result = await login();

  expect(result).toMatchObject({ ok: false, error: { code: 'home-identity-mismatch' } });
  expect(signInActive).toBe(false);

  const [, remove, set] = result.error.message.match(/run "happier server (remove [^"]+)", then "happier server (set [^"]+)", and sign in again\.$/);
  await handleServerCommand(remove.split(' '));
  expect(await getActiveServerProfile({ required: false })).toBeNull();
  await handleServerCommand(set.split(' '));

  vi.spyOn(uiAuth, 'registerMachineWithAuthenticatedHomeRuntime').mockResolvedValue({ machineId: 'machine-1' });
  env.patch({ HAPPIER_SERVER_URL: undefined });
  reloadConfiguration();
  expect(await login()).toMatchObject({ ok: true, data: { serverId: (await getActiveServerProfile()).id } });
  expect((await getActiveServerProfile()).serverUrl).toBe(serverUrl);
});

it('signs in with the printed option when the Home is saved at this same address under another entry', async () => {
  const serverUrl = new URL(configuration.serverUrl).origin;
  await setServerProfileEndpointsById({ id: 'owner', serverUrl, webappUrl: serverUrl });
  await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: 'owner', observation: 'exact',
    descriptor: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: serverUrl, revision: 1,
      endpoints: [{ kind: 'https', url: serverUrl }, { kind: 'iroh', endpointId: 'b'.repeat(64) }] } });
  serveHome(serverUrl, 'c'.repeat(64));
  vi.spyOn(uiAuth, 'registerMachineWithAuthenticatedHomeRuntime').mockResolvedValue({ machineId: 'machine-1' });

  const refused = await login();
  expect(refused).toMatchObject({ ok: false, error: { code: 'identity_mismatch' } });
  const option = refused.error.message.match(/add (.+)$/)[1].split(' ');
  expect(await login(...option)).toMatchObject({ ok: true, data: { serverId: 'owner' } });
});

it('completes a second login after saving the Home succeeded and registering the Machine failed', async () => {
  serveHome(new URL(configuration.serverUrl).origin, 'b'.repeat(64));
  vi.spyOn(uiAuth, 'registerMachineWithAuthenticatedHomeRuntime')
    .mockRejectedValueOnce(new Error('Machine registration unavailable'))
    .mockResolvedValue({ machineId: 'machine-1' });

  expect(await login()).toMatchObject({ ok: false, error: { phase: 'machine_registration' } });
  expect(await persistence.readStoredCredentialCustodyForServerId(configuration.activeServerId)).toBeNull();

  expect(await login()).toMatchObject({ ok: true, data: { machineId: 'machine-1' } });
  expect((await persistence.readStoredCredentialCustodyForServerId(configuration.activeServerId))?.token === token).toBe(true);
});

it.each([
  { signIn: 'recovery key', command: () => login() },
  { signIn: 'email and password', command: emailLogin },
].flatMap(item => [
  { ...item, refusal: new MachineSignInRePairRequiredError(), says: '--force --keep-machine-id' },
  { ...item, refusal: new MachineSignInRePairUnavailableError('The Home could not re-pair this sign-in.'), says: 'could not re-pair' },
]))('gives the reason and ends the new sign-in when the Home refuses this Machine: $signIn, $refusal.name', async ({ command, refusal, says }) => {
  serveHome(new URL(configuration.serverUrl).origin, 'b'.repeat(64));
  vi.spyOn(uiAuth, 'registerMachineWithAuthenticatedHomeRuntime').mockRejectedValue(refusal);

  const result = await command();

  expect(result).toMatchObject({ ok: false, error: { code: refusal.code } });
  expect(result.error.message).toContain(says);
  expect(signInActive).toBe(false);
});

it.each([
  { signIn: 'recovery key', command: () => login() },
  { signIn: 'email and password', command: emailLogin },
].flatMap(item => [
  { ...item, home: 'is unreachable', answer: () => Promise.reject(new TypeError('fetch failed')), code: 'home_unreachable', says: /reach/u },
  { ...item, home: 'has a passing error', answer: async () => new Response('{}', { status: 503 }), code: 'home_unreachable', says: /reach/u },
  { ...item, home: 'is too old', answer: async () => new Response('{}', { status: 404 }), code: 'unsupported', says: /Update it/u },
  { ...item, home: 'is not selected', answer: null, code: 'home_not_selected', says: /happier server set/u },
]))('names the cause when the Home $home: $signIn', async ({ command, answer, code, says }) => {
  // An answer is remembered per address, so no case may share one.
  env.patch({ HAPPIER_SERVER_URL: answer ? `https://${randomBytes(8).toString('hex')}.example.test` : undefined });
  reloadConfiguration();
  if (answer) vi.stubGlobal('fetch', vi.fn<typeof fetch>(answer));
  else expect(configuration.serverUrl).toBe('');
  const { error } = await command();
  expect(error.code).toBe(code);
  expect(error.message).toMatch(says);
  if (code !== 'unsupported') expect(error.message).not.toMatch(/[Uu]pdate/u);
});

it('keeps the new email sign-in when it is unknown whether this Machine was registered', async () => {
  serveHome(new URL(configuration.serverUrl).origin, 'b'.repeat(64));
  vi.spyOn(uiAuth, 'registerMachineWithAuthenticatedHomeRuntime').mockRejectedValue(new Error('Machine registration unavailable'));
  expect(await emailLogin()).toMatchObject({ ok: false, error: { code: 'authentication_failed' } });
  expect(signInActive).toBe(true);
});
