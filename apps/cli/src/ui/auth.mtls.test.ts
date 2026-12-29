import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { verifyAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { AccountPqEnrollmentV1Schema, verifyAccountPqEnrollmentV1, type AccountPqEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { MachineContentRootUpgradeOperationV1Schema, type MachineContentRootUpgradeOperationV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import { createKeyChallengeProofSigningInputV3, createMtlsAccountEnrollmentContinuationV1 } from '@happier-dev/protocol/auth/keyChallenge';
import { resolveInstalledOrganizationPolicy } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { configuration, reloadConfiguration } from '@/configuration';
import { readCliHomeCertificateMethods } from '@/auth/cliHomeCertificateSignIn';
import { clearCredentials, hasDeliberateHomeSignOut, readStoredCredentials } from '@/persistence';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { setStdioTtyForTest } from '@/testkit/process/stdio';
import { resolveCliHomeTarget } from '@/server/homeTarget';
import { prepareConfiguredManagedCertificateForUrl } from '@/utils/proxy/resolveHomeTransportForUrl';
import { authAndSetupMachineIfNeeded, doAuth } from './auth';

const terminal = vi.hoisted(() => ({
  choice: 'certificate-enroll',
  offered: undefined as ReadonlyArray<string> | undefined,
  answers: [] as string[],
  beforeAnswer: undefined as (() => void) | undefined,
}));
const platform = vi.hoisted(() => ({ prepareManagedHomeHttps: vi.fn(), stopManagedHomeHttps: vi.fn() }));
vi.mock('@happier-dev/iroh-native/node', async importOriginal => ({
  ...await importOriginal<typeof import('@happier-dev/iroh-native/node')>(),
  resolveIrohNodeAddonPath: () => import.meta.filename,
  loadIrohNodeNativeAtPath: () => ({ available: true, native: platform }),
}));
vi.mock('@/terminal/prompts/promptInput', async importOriginal => ({
  ...await importOriginal<typeof import('@/terminal/prompts/promptInput')>(),
  // The terminal is the boundary: each question takes the person's next answer.
  promptInput: async () => {
    terminal.beforeAnswer?.();
    const answer = terminal.answers.shift();
    if (answer === undefined) throw new Error('Unexpected terminal question');
    return answer;
  },
}));
vi.mock('ink', () => ({
  // Exercise the real chooser options at the terminal renderer boundary.
  render(element: { props: {
    certificateMethods?: ReadonlyArray<string>;
    onSelect(method: string): void;
    onCancel(): void;
  } }) {
    const { certificateMethods, onSelect, onCancel } = element.props;
    terminal.offered = certificateMethods;
    queueMicrotask(() => {
      if (terminal.choice === 'cancel') return onCancel();
      onSelect(certificateMethods?.includes(terminal.choice) ? terminal.choice : 'web');
    });
    return { unmount() {} };
  },
}));

afterEach(() => {
  terminal.choice = 'certificate-enroll';
  terminal.offered = undefined;
  terminal.answers = [];
  terminal.beforeAnswer = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  { name: 'waits for a manual choice during forced reauthentication even when the Home offers automatic certificate entry', automatic: false, force: true },
  { name: 'does not move this Machine to a sign-in that automatic certificate entry made without a person', automatic: true, force: false },
  { name: 'keeps a deliberate sign-out when the sign-in chooser is cancelled', automatic: false, force: false },
])('$name', async ({ automatic, force }) => {
  const root = await createTempDir('happier-cli-mtls-force-');
  const gateway = 'https://forced-certificate-entry.example.test';
  const previousPolicy = configuration.organizationPolicy;
  const env = createEnvKeyScope([
    'HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_ACTIVE_SERVER_ID',
    'HAPPIER_AUTH_METHOD', 'HAPPIER_TAILSCALE_AUTO_PUBLIC_URL', 'NO_PROXY',
  ]);
  const previousTty = setStdioTtyForTest({ stdin: true, stdout: true });
  const rawMode = Object.getOwnPropertyDescriptor(process.stdin, 'setRawMode');
  Object.defineProperty(process.stdin, 'setRawMode', { value() {}, configurable: true });
  terminal.choice = 'cancel';
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('test-command-exit'); });
  const seen: string[] = [];
  const registrations: Array<Record<string, unknown>> = [];
  const listener = createServer(async (request, response) => {
    if (request.headers['x-happier-home-client-certificate-admission'] !== 'signed-local-admission') {
      response.writeHead(403).end();
      return;
    }
    seen.push(request.url ?? '');
    const instruction = { methodId: 'mtls', action: 'login', mode: 'keyless' };
    const path = request.url?.split('?')[0];
    if (automatic && path === '/v1/auth/mtls') {
      const provenance = { v: 1, kind: 'terminal', authority: 'account_automation' };
      const claims = Buffer.from(JSON.stringify({ sub: 'certificate-account', provenance, extras: { sid: 'new-sign-in' } })).toString('base64url');
      response.setHeader('content-type', 'application/json').end(JSON.stringify({ success: true, token: `e30.${claims}.fixture` }));
    } else if (automatic && path === '/v1/account/encryption') {
      response.setHeader('content-type', 'application/json').end(JSON.stringify({ mode: 'plain', updatedAt: 1 }));
    } else if (automatic && path === '/v1/machines/existing-machine') {
      response.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'not_found' }));
    } else if (automatic && path === '/v1/machines') {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      registrations.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      response.writeHead(403, { 'content-type': 'application/json' })
        .end(JSON.stringify({ error: 'invalid-params', reason: 'machine_registration_sign_in_required' }));
    } else if (path === '/v1/features' || (automatic && path === '/v1/features/authenticated')) {
      response.setHeader('content-type', 'application/json').end(JSON.stringify({
        features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: 'srv_certificate_force' }, server: { canonicalServerUrl: gateway } },
      }));
    } else if (request.url === '/v1/auth/entry') {
      response.setHeader('content-type', 'application/json').end(JSON.stringify({
        v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: automatic || force ? instruction : null,
        actions: [{ ...instruction, kind: 'authenticate', origin: 'home', presentation: { displayName: 'Client certificate' } }],
      }));
    } else {
      response.writeHead(403).end();
    }
  });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address() as AddressInfo;
  platform.prepareManagedHomeHttps.mockResolvedValue({ handle: 'force-test', port, capability: 'signed-local-admission' });
  platform.stopManagedHomeHttps.mockResolvedValue(undefined);
  try {
    env.patch({
      HAPPIER_HOME_DIR: root, HAPPIER_SERVER_URL: gateway, HAPPIER_LOCAL_SERVER_URL: undefined,
      HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_AUTH_METHOD: undefined, HAPPIER_TAILSCALE_AUTO_PUBLIC_URL: '0',
      NO_PROXY: new URL(gateway).host,
    });
    reloadConfiguration();
    Object.defineProperty(configuration, 'organizationPolicy', { value: resolveInstalledOrganizationPolicy({
      file: { status: 'present', raw: JSON.stringify({
        schemaVersion: 4, organization: 'Example',
        home: { url: gateway, locked: true, clientCertificate: { reference: 'managed-force-test', locked: true } },
      }) },
    }) });
    const { handleAuthLogin } = await import('@/cli/commands/auth/login');
    const serverId = configuration.activeServerId;
    await clearCredentials({ serverId, deliberateSignOut: true });
    await expect(hasDeliberateHomeSignOut(serverId)).resolves.toBe(true);
    if (automatic) {
      const { updateMachineRegistration } = await import('@/daemon/machineIdentity/machineRegistrationStore');
      await updateMachineRegistration(() => ({ accountId: 'certificate-account', machineId: 'existing-machine', confirmedByServer: true }));
      await (await import('@/daemon/identity/store')).readOrCreateInstallationIdentity();
      await expect(handleAuthLogin(['--no-daemon-start'])).rejects.toThrow('test-command-exit');
      expect(terminal.offered).toBeUndefined();
      expect(registrations, `Reached Home paths: ${seen.join(', ')}`).toHaveLength(1);
      expect(registrations[0]).toMatchObject({ id: 'existing-machine' });
      expect(registrations[0]).not.toHaveProperty('rePairSignIn');
      await expect(readStoredCredentials()).resolves.not.toBeNull();
      await expect(hasDeliberateHomeSignOut(serverId)).resolves.toBe(false);
      return;
    }
    await expect(handleAuthLogin(force ? ['--force', '--no-daemon-start'] : ['--no-daemon-start'])).rejects.toThrow('test-command-exit');
    expect(seen).toContain('/v1/auth/entry');
    expect(seen).not.toContain('/v1/auth/mtls');
    expect(terminal.offered).toContain('certificate');
    await expect(readStoredCredentials()).resolves.toBeNull();
    await expect(hasDeliberateHomeSignOut(serverId)).resolves.toBe(true);
    await expect(authAndSetupMachineIfNeeded()).rejects.toThrow('You are signed out of this Home.');
  } finally {
    if (rawMode) Object.defineProperty(process.stdin, 'setRawMode', rawMode);
    else delete (process.stdin as { setRawMode?: unknown }).setRawMode;
    previousTty();
    Object.defineProperty(configuration, 'organizationPolicy', { value: previousPolicy });
    env.restore();
    reloadConfiguration();
    prepareConfiguredManagedCertificateForUrl('https://unrelated.example.test', 'home');
    await new Promise<void>(resolve => listener.close(() => resolve()));
    await removeTempDir(root);
  }
});

it('accepts the exact keyed automatic instruction only when the approved Home has a configured certificate', async () => {
  const gateway = 'https://certificate-entry.example.test';
  const carrier = 'http://127.0.0.1:38384';
  const endpointId = 'c'.repeat(64);
  const target = await resolveCliHomeTarget({ kind: 'descriptor', authority: 'trusted_enrollment', descriptor: {
    v: 1, homeServerIdentityId: 'srv_certificate_entry', canonicalServerUrl: gateway, revision: 1,
    endpoints: [{ kind: 'https', url: gateway }, { kind: 'iroh', endpointId }],
  } });
  const selected = {
    target,
    runtime: { carrier: 'iroh', runtimeOrigin: carrier, authenticatedCredentialDestination: { kind: 'iroh', endpointId } },
  } as const;
  const action = { methodId: 'mtls', action: 'provision', mode: 'keyed' };
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async input => {
    expect(String(input)).toBe(`${carrier}/v1/auth/entry`);
    return Response.json({
      v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: action,
      actions: [{ ...action, kind: 'authenticate', origin: 'home', presentation: { displayName: 'Client certificate' } }],
    });
  }));
  const binding = vi.spyOn(configuration, 'readHomeClientCertificateForUrl')
    .mockImplementation(url => url === gateway ? { origin: gateway } : undefined);
  try {
    await expect(readCliHomeCertificateMethods(selected)).resolves.toEqual({
      methods: ['certificate-enroll'], automatic: 'certificate-enroll',
    });
    binding.mockReturnValue(undefined);
    await expect(readCliHomeCertificateMethods(selected)).resolves.toEqual({ methods: ['certificate-enroll'], automatic: null });
  } finally {
    binding.mockRestore();
  }
});

it.each([
  'keyed', 'keyed, key setup refused', 'keyed, computer not confirmed', 'returning encrypted account', 'returning after enrollment closes', 'wrong challenge Home', 'keyless', 'keyless newcomer accepts', 'keyless newcomer declines', 'certificate retries after refusal',
  'keyed, Home without an address', 'challenge hides the address',
  'HTTP-only Home offers certificate sign-in', 'first challenge disconnected', 'first challenge response malformed',
  'untrusted gateway', 'redirected gateway', 'unreachable gateway', 'without a TTY',
  'keyed, answer lost', 'keyed, answer lost and claim sent twice', 'keyed, answer lost and Home away once', 'keyed, answer lost and given up', 'keyed, request lost',
] as const)(
  'uses the exact offered certificate action for %s',
  async scenario => {
    const root = await createTempDir('happier-cli-mtls-entry-');
    const env = createEnvKeyScope([
      'HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_ACTIVE_SERVER_ID',
      'HAPPIER_AUTH_METHOD', 'HAPPIER_NO_BROWSER_OPEN', 'HAPPIER_TAILSCALE_AUTO_PUBLIC_URL',
    ]);
    const interactive = scenario !== 'without a TTY';
    const restoreOnly = scenario === 'returning after enrollment closes';
    const retry = scenario === 'certificate retries after refusal';
    const newcomer = scenario === 'keyless newcomer accepts' || scenario === 'keyless newcomer declines';
    const accepts = scenario === 'keyless newcomer accepts';
    const keyless = scenario === 'keyless' || retry || newcomer;
    if (newcomer) {
      terminal.answers = [accepts ? 'y' : 'n'];
      terminal.beforeAnswer = () => { if (!accepts) terminal.choice = 'cancel'; };
    }
    const restoreTty = setStdioTtyForTest({ stdin: interactive, stdout: interactive });
    terminal.choice = keyless || restoreOnly ? 'certificate' : 'certificate-enroll';
    const rawMode = Object.getOwnPropertyDescriptor(process.stdin, 'setRawMode');
    Object.defineProperty(process.stdin, 'setRawMode', { value() {}, configurable: true });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const lost = scenario.includes('lost');
    const withoutAddress = scenario === 'keyed, Home without an address';
    const creates = scenario === 'keyed' || scenario === 'keyed, key setup refused' || scenario === 'keyed, computer not confirmed' || withoutAddress || lost;
    // Outage of the Home after the claim: how many further requests it leaves unanswered.
    let unanswered = scenario === 'keyed, answer lost and Home away once' ? 1
      : scenario === 'keyed, answer lost and given up' ? Infinity : 0;
    if (scenario === 'keyed, answer lost and Home away once') terminal.answers = ['y'];
    if (scenario === 'keyed, answer lost and given up') terminal.answers = ['n'];
    const keysShown = () => log.mock.calls.filter(([line]) => /Account recovery key:/u.test(String(line)));
    // The terminal can be closed at a question, so the only key is already on screen.
    if (lost) terminal.beforeAnswer = () => expect(keysShown()).toHaveLength(1);
    const keySignIns: Array<Record<string, unknown>> = [];
    let createdLocator: string | null = null;
    vi.spyOn(axios, 'post').mockImplementation(async (url: string, body?: unknown): Promise<unknown> => {
      const answer = (status: number, data: unknown) => ({ status, data, headers: {}, config: {}, statusText: '' });
      const { pathname } = new URL(url);
      if (pathname === machinePath) {
        confirmations.push(MachineContentRootUpgradeOperationV1Schema.parse(body));
        return scenario === 'keyed, computer not confirmed' ? answer(403, { error: 'forbidden' }) : answer(200, { phase: 'ready' });
      }
      if (!creates || !pathname.startsWith('/v1/auth') || pathname === '/v1/auth/request') throw new Error('Unexpected pairing request');
      if (unanswered > 0) {
        unanswered -= 1;
        throw new Error('socket hang up');
      }
      if (pathname === '/v1/auth/challenge') return answer(200, { ...challenge, challengeId: 'key_sign_in_challenge' });
      if (pathname !== '/v1/auth') return answer(200, { status: 'signed_out' });
      const request = body as Record<string, unknown>;
      expect(request.credentialKind).toBeUndefined();
      keySignIns.push(request);
      if (request.expectedAccountId) return answer(200, { success: true, token: certificateToken('account') });
      if (request.proofSuite !== 'ed25519') return answer(401, { error: 'Invalid signature' });
      return request.publicKey === createdLocator
        ? answer(200, { success: true, token })
        : answer(401, { error: 'account-not-found' });
    });
    // The Home accepts the new Account's recipient keys only with both signatures of the key that made it, and lets this
    // computer start Sessions only after it confirmed those keys with that key as well.
    let enrolled: AccountPqEnrollmentV1 | null = null;
    const confirmations: MachineContentRootUpgradeOperationV1[] = [];
    const machinePath = '/v1/machines/certificate-machine/content-root-upgrade';
    vi.spyOn(axios, 'get').mockImplementation(async (url: string): Promise<unknown> => {
      expect(new URL(url).pathname).toBe(machinePath);
      return { status: enrolled ? 200 : 409, data: { enrollment: enrolled, slot: null }, headers: {}, config: {}, statusText: '' };
    });
    vi.spyOn(axios, 'patch').mockImplementation(async (url: string, body?: unknown): Promise<unknown> => {
      const answer = (status: number, data: unknown) => ({ status, data, headers: {}, config: {}, statusText: '' });
      expect(new URL(url).pathname).toBe('/v1/account/encryption');
      if (scenario === 'keyed, key setup refused') return answer(503, { error: 'unavailable' });
      const request = body as Record<string, string>;
      const facts = { homeId: identity, accountId: 'certificate-account', predecessorInstallations: [],
        ed25519Pk: Buffer.from(createdLocator ?? '', 'base64').toString('base64url') };
      if (request.operation === 'prepare_pq_enrollment') return answer(200, { status: 'ready', ...facts });
      const enrollment = {
        binding: { v: 1, ...facts, mlDsa65Pk: request.mlDsa65Pk, xWingDraft11Pk: request.xWingDraft11Pk },
        incumbentSignature: request.incumbentSignature, possessionSignature: request.possessionSignature,
      };
      expect(await verifyAccountPqEnrollmentV1(enrollment, facts)).not.toBeNull();
      enrolled = AccountPqEnrollmentV1Schema.parse(enrollment);
      return answer(200, { status: 'enrolled', enrollment });
    });
    const noCertificateAddress = scenario === 'HTTP-only Home offers certificate sign-in';
    const challengeLost = scenario === 'first challenge disconnected';
    const challengeMalformed = scenario === 'first challenge response malformed';
    const fakeOrigin = noCertificateAddress ? 'http://127.0.0.1:38384' : 'https://certificate-entry.example.test';
    const identity = 'srv_certificate_entry';
    const certificateToken = (credentialKind: 'account' | 'terminal') => `e30.${Buffer.from(JSON.stringify({
      sub: 'certificate-account',
      provenance: { v: 1, kind: credentialKind, authority: credentialKind === 'terminal' ? 'account_automation' : 'present_user' },
      extras: { sid: `certificate-${credentialKind}-sign-in` },
    })).toString('base64url')}.fixture`;
    const token = certificateToken('account');
    const code = 'pending-certificate-enrollment-code';
    const operation = createMtlsAccountEnrollmentContinuationV1(code);
    const challenge = {
      challengeId: 'certificate_enrollment_challenge', nonce: 'bm9uY2U',
      issuedAt: new Date(Date.now() - 10).toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
      audience: { origin: withoutAddress || scenario === 'challenge hides the address' ? null : fakeOrigin,
        serverIdentityId: scenario === 'wrong challenge Home' ? 'srv_other_home' : identity },
    };
    let proofHash = '';
    let claimed = false;
    const requests: string[] = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      expect(url.origin).toBe(fakeOrigin);
      requests.push(url.pathname);
      if (url.pathname === '/v1/features') return Response.json({
        features: {},
        capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: identity },
          server: withoutAddress || noCertificateAddress ? {} : { canonicalServerUrl: fakeOrigin } },
      });
      if (url.pathname === '/v1/auth/entry') return Response.json({
        v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null,
        actions: [{ kind: 'authenticate', methodId: 'mtls',
          action: keyless || restoreOnly ? 'login' : 'provision',
          mode: keyless ? 'keyless' : 'keyed',
          origin: 'home', presentation: { displayName: 'Client certificate' } }],
      });
      if (url.pathname === '/v1/auth/mtls') {
        if (scenario === 'untrusted gateway') {
          terminal.choice = 'web';
          throw new TypeError('fetch failed', { cause: Object.assign(new Error(), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }) });
        }
        if (scenario === 'unreachable gateway') {
          terminal.choice = 'web';
          throw new TypeError('fetch failed', { cause: Object.assign(new Error(), { code: 'ECONNREFUSED' }) });
        }
        if (scenario === 'redirected gateway') {
          terminal.choice = 'web';
          expect(init?.redirect).toBe('manual');
          return new Response(null, { status: 307, headers: { Location: 'https://unrelated.example.test/certificate' } });
        }
        const body = JSON.parse(String(init?.body));
        expect(body.credentialKind).toBeUndefined();
        if (restoreOnly) {
          terminal.choice = 'web';
          return Response.json({ error: 'restore-required' }, { status: 409 });
        }
        if (retry && requests.filter(path => path === '/v1/auth/mtls').length === 1) {
          return Response.json({ error: 'certificate-refused' }, { status: 401 });
        }
        if (newcomer && body.provisionPlain !== true) {
          expect(body).toEqual({});
          // If the chooser comes back without asking, cancel the fixture rather than loop.
          terminal.choice = 'cancel';
          return Response.json({ error: 'keyed-authentication-required' }, { status: 403 });
        }
        if (keyless) {
          return Response.json({ success: true, token: certificateToken(body.credentialKind ?? 'account') });
        }
        expect(body.purpose).toBe(operation.kind);
        if (scenario === 'returning encrypted account') {
          terminal.choice = 'web';
          return Response.json({ error: 'restore-required' }, { status: 409 });
        }
        proofHash = body.proofHash;
        return Response.json({ success: true, pending: code });
      }
      if (url.pathname === '/v1/auth/challenge') {
        terminal.choice = 'web';
        expect(JSON.parse(String(init?.body))).toEqual({ continuation: operation });
        if (challengeLost) {
          throw new TypeError('fetch failed', { cause: Object.assign(new Error(), { code: 'ECONNRESET' }) });
        }
        if (challengeMalformed) return new Response('Home restarting');
        return Response.json(challenge);
      }
      if (url.pathname === '/v1/auth/mtls/claim') {
        const body = JSON.parse(String(init?.body));
        expect(body).toMatchObject({ purpose: operation.kind, code, challengeId: challenge.challengeId, proofSuite: 'ed25519' });
        expect(createHash('sha256').update(body.proof, 'utf8').digest('hex')).toBe(proofHash);
        const locator = decodeBase64(body.publicKey, 'base64');
        expect(body.credentialKind).toBeUndefined();
        const credentialKind = 'account';
        expect(tweetnacl.sign.detached.verify(createKeyChallengeProofSigningInputV3({
          proofSuite: 'ed25519', purpose: operation.kind, credentialKind, locator, challenge, continuation: operation.digest,
        }), decodeBase64(body.signature, 'base64'), locator)).toBe(true);
        expect(verifyAccountContentKeyBindingV1({
          accountSigningPublicKey: locator, contentPublicKey: decodeBase64(body.contentPublicKey, 'base64'),
          signature: decodeBase64(body.contentPublicKeySig, 'base64'),
        })).not.toBeNull();
        claimed = true;
        if (scenario !== 'keyed, request lost') createdLocator = body.publicKey;
        if (scenario === 'keyed, answer lost and claim sent twice') return Response.json({ error: 'invalid-code' }, { status: 401 });
        if (lost) {
          throw new TypeError('fetch failed', { cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) });
        }
        return Response.json({ success: true, token: certificateToken(credentialKind) });
      }
      return Response.json({ error: 'unsupported' }, { status: 404 });
    }));
    try {
      env.patch({
        HAPPIER_HOME_DIR: root, HAPPIER_SERVER_URL: fakeOrigin, HAPPIER_LOCAL_SERVER_URL: undefined,
        HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_AUTH_METHOD: undefined, HAPPIER_NO_BROWSER_OPEN: '1',
        HAPPIER_TAILSCALE_AUTO_PUBLIC_URL: '0',
      });
      reloadConfiguration();
      if (scenario === 'keyed, answer lost and given up' || scenario === 'keyed, request lost') {
        await expect(doAuth({ callerIntent: 'setup-managed' })).rejects.toThrow('fetch failed');
        await expect(readStoredCredentials()).resolves.toBeNull();
        // The only key of an Account that may exist is never dropped; one that was not created has none to keep.
        expect(keysShown()).toHaveLength(scenario === 'keyed, request lost' ? 0 : 1);
        expect(requests.filter(path => path === '/v1/auth/mtls/claim')).toHaveLength(1);
        expect(keySignIns.every(request => request.requireExistingAccount === true)).toBe(true);
        return;
      }
      if (newcomer && !accepts) {
        await expect(doAuth({ callerIntent: 'setup-managed' })).rejects.toThrow('Authentication cancelled');
        expect(terminal.answers).toEqual([]);
        await expect(readStoredCredentials()).resolves.toBeNull();
        expect(requests.filter(path => path === '/v1/auth/mtls')).toHaveLength(1);
        return;
      }
      const outcome = await doAuth({
        callerIntent: 'setup-managed',
        ...(creates ? { onAuthenticated: async () => {
          const { updateMachineRegistration } = await import('@/daemon/machineIdentity/machineRegistrationStore');
          await updateMachineRegistration(() => ({ accountId: 'certificate-account', machineId: 'certificate-machine', confirmedByServer: true }));
        } } : {}),
      });
      if (creates) {
        // A lost answer is settled by signing in with the key already sent, never by claiming again.
        expect(requests.filter(path => path === '/v1/auth/mtls/claim')).toHaveLength(1);
        expect(keySignIns.every(request => request.requireExistingAccount === true || request.expectedAccountId === 'certificate-account')).toBe(true);
        // Only this command ever holds the recovery key, and Sessions of the Account need the keys made from it.
        const setupRefused = scenario === 'keyed, key setup refused';
        expect(enrolled === null).toBe(setupRefused);
        expect(confirmations).toMatchObject(setupRefused ? [] : [{ op: 'acknowledge', ack: { source: 'local-recovery' }, accountSignature: expect.any(String) }]);
        expect(log.mock.calls.some(([line]) => String(line).includes('happier auth recovery-key login')))
          .toBe(setupRefused || scenario === 'keyed, computer not confirmed');
        expect(terminal.answers).toEqual([]);
        expect(claimed, `Reached Home paths: ${requests.join(', ')}`).toBe(true);
        expect(outcome).toMatchObject({ token, encryption: { type: 'dataKey' } });
        await expect(readStoredCredentials()).resolves.toMatchObject({ token, encryption: { type: 'dataKey' } });
        expect(keysShown()).toHaveLength(1);
      } else if (keyless) {
        if (accepts) {
          expect(terminal.answers).toEqual([]);
          expect(requests.filter(path => path === '/v1/auth/mtls')).toHaveLength(2);
        }
        expect(outcome).toMatchObject({ token, encryption: null });
        await expect(readStoredCredentials()).resolves.toMatchObject({ token, encryption: null });
        expect(requests).not.toContain('/v1/auth/challenge');
        if (retry) expect(requests.filter(path => path === '/v1/auth/mtls')).toHaveLength(2);
      } else {
        expect(outcome).toBeNull();
        await expect(readStoredCredentials()).resolves.toBeNull();
        expect(requests).not.toContain('/v1/auth/mtls/claim');
        if (scenario === 'without a TTY') expect(requests).not.toContain('/v1/auth/mtls');
        else if (noCertificateAddress || challengeLost || challengeMalformed) {
          if (noCertificateAddress) {
            expect(terminal.offered).toEqual([]);
            expect(requests).toContain('/v1/auth/entry');
            expect(requests).not.toContain('/v1/auth/mtls');
            expect(log).toHaveBeenCalledWith(expect.stringMatching(/verified HTTPS address/u));
          } else {
            expect(requests).toContain('/v1/auth/challenge');
          }
          expect(log).toHaveBeenCalledWith(expect.stringMatching(/choose another way/iu));
          expect(axios.post).toHaveBeenCalledWith(expect.stringContaining('/v1/auth/request'), expect.anything(), expect.anything());
          expect(keysShown()).toHaveLength(0);
        }
        else if (scenario === 'returning encrypted account' || restoreOnly) {
          expect(log).toHaveBeenCalledWith(expect.stringMatching(/happier auth recovery-key login/u));
          expect(requests).not.toContain('/v1/auth/challenge');
        }
        else if (scenario === 'untrusted gateway' || scenario === 'redirected gateway' || scenario === 'unreachable gateway') {
          expect(log).toHaveBeenCalledWith(expect.stringMatching(/choose another way/iu));
          expect(axios.post).toHaveBeenCalledWith(expect.stringContaining('/v1/auth/request'), expect.anything(), expect.anything());
        }
        else expect(requests).toContain('/v1/auth/challenge');
      }
    } finally {
      if (rawMode) Object.defineProperty(process.stdin, 'setRawMode', rawMode);
      else delete (process.stdin as { setRawMode?: unknown }).setRawMode;
      restoreTty();
      env.restore();
      reloadConfiguration();
      await removeTempDir(root);
    }
  },
);
