import { X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { getCACertificates, setDefaultCACertificates, type TLSSocket } from 'node:tls';
import { describe, expect, it, vi } from 'vitest';
import { parseOrganizationPolicyV1 } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';

import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { signInWithCliHomeCertificate } from '@/auth/cliHomeCertificateSignIn';
import { resolveCliHomeCertificateTarget } from '@/auth/resolveCliHomeCertificateTarget';
import { configuration, reloadConfiguration } from '@/configuration';
import { readMachineRegistration, updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { readStoredCredentialCustodyForServerId, writeCredentialsTokenOnlyForServerId } from '@/persistence';
import { observeServerProfileHomeConnection } from '@/server/profileObservation';
import { addServerProfile, getServerProfile } from '@/server/serverProfiles';
import { applyEphemeralServerSelectionFromPrefixArgs, runWithServerProfileSelection } from '@/server/serverSelection';
import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleLogAndMuteStdout } from '@/testkit/logger/captureOutput';
import { setStdioTtyForTest } from '@/testkit/process/stdio';
import { resolveTerminalAuthHomeTarget } from '@/ui/authHomeTarget';
import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { handleAuthCommand } from './auth';
import { handleServerCommand } from './server';
import { handleSetupCommand } from './setup';

const terminal = vi.hoisted(() => ({
  choose: undefined as ((methods: readonly string[]) => 'certificate' | 'web' | null) | undefined,
  answer: undefined as ((question: string) => string) | undefined,
}));
vi.mock('ink', async importOriginal => ({
  ...await importOriginal<typeof import('ink')>(),
  render(element: { props: {
    certificateMethods?: readonly string[];
    onSelect(method: 'certificate' | 'web'): void;
    onCancel(): void;
  } }) {
    queueMicrotask(() => {
      const { certificateMethods, onSelect, onCancel } = element.props;
      const choice = terminal.choose?.(certificateMethods ?? []);
      if (choice) onSelect(choice);
      else onCancel();
    });
    return { unmount() {} };
  },
}));
vi.mock('@/terminal/prompts/promptInput', async importOriginal => {
  const actual = await importOriginal<typeof import('@/terminal/prompts/promptInput')>();
  const promptInput: typeof actual.promptInput = async (question, options) => terminal.answer
    ? terminal.answer(question) : await actual.promptInput(question, options);
  return { ...actual, promptInput };
});

const acceptedCertificateToken = `e30.${Buffer.from(JSON.stringify({
  sub: 'fixture-certificate-account', provenance: { v: 1, kind: 'account', authority: 'present_user' },
})).toString('base64url')}.fixture`;

const certificateHomeIdentity = 'srv_certificate_home';

type DiscoveryPath = '/v1/features' | '/v1/features/authenticated' | '/v1/auth/entry';
type KeptAddressOrder = 'add then observe' | 'observe then set';
type RecordedRequest = Readonly<{ route: 'saved' | 'announced'; path: string | undefined; presentedClientCertificate: boolean }>;

async function withCertificateHome(run: (home: Readonly<{
  saved: string;
  announced: string;
  profileId: string;
  output: ReturnType<typeof captureConsoleLogAndMuteStdout>;
  requests: readonly RecordedRequest[];
  countGatewayConnections(): number;
  answerAnnouncedAs(identity: string): void;
  redirectSavedRead(path: DiscoveryPath): void;
}>) => Promise<void>, options: Readonly<{
  keptAddressOrder: KeptAddressOrder;
  acceptAnnouncedCertificate?: boolean;
  unknownMethod?: boolean;
  admitSavedAddress?: boolean;
  declineAnnouncedAddress?: boolean;
  recommendSelfSignInService?: boolean;
}>): Promise<void> {
  await withTempDir('happier-kept-home-address-', async homeDir => {
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
      'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_AUTH_METHOD', 'NO_PROXY']);
    const output = captureConsoleLogAndMuteStdout();
    const previousExitCode = process.exitCode;
    const trusted = getCACertificates('default');
    const [server, client] = await Promise.all([
      createEphemeralTlsServerFixture(), createEphemeralTlsServerFixture({ usage: 'client' }),
    ]);
    const [key, cert, serverCA, clientCA, clientCertificate] = await Promise.all([
      readFile(server.privateKeyPath), readFile(server.leafCertificatePath),
      readFile(server.caCertificatePath, 'utf8'), readFile(client.caCertificatePath), readFile(client.leafCertificatePath),
    ]);
    const clientFingerprint = new X509Certificate(clientCertificate).fingerprint256;
    let gatewayConnections = 0;
    let announced: string;
    let savedAddress: string;
    let announcedIdentity = certificateHomeIdentity;
    let savedRedirect: DiscoveryPath | undefined;
    const requests: RecordedRequest[] = [];
    const gateways = (['announced', 'saved'] as const).map(route => createServer({
      key, cert, ca: clientCA, requestCert: true, rejectUnauthorized: false,
    }, async (request, response) => {
      const socket = request.socket as TLSSocket;
      const presentedClientCertificate = socket.authorized && socket.getPeerCertificate().fingerprint256 === clientFingerprint;
      requests.push({ route, path: request.url, presentedClientCertificate });
      response.setHeader('content-type', 'application/json');
      if (route === 'saved' && savedRedirect && request.url === savedRedirect) {
        response.writeHead(302, { location: `${announced}${savedRedirect}` }).end();
        return;
      }
      if (request.url === '/v1/auth/entry') {
        response.end(JSON.stringify({ v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null,
          ...(options.recommendSelfSignInService ? { signInService: { v: 1, mode: 'self' } } : {}),
          actions: [{ kind: 'authenticate', methodId: options.unknownMethod ? 'email' : 'mtls', action: 'login',
            mode: 'keyless', origin: 'home', presentation: { displayName: 'Authentication' } }],
        }));
      } else if (request.url === '/v1/auth/mtls') {
        if (route === 'announced' && options.acceptAnnouncedCertificate && presentedClientCertificate) {
          response.end(JSON.stringify({ success: true, token: acceptedCertificateToken }));
        } else {
          response.writeHead(401).end();
        }
      } else if (request.url === '/v1/account/profile?projection=self' && options.admitSavedAddress
        && route === 'saved' && request.headers.authorization) {
        response.end(JSON.stringify({ id: 'fixture-certificate-account' }));
      } else if (options.acceptAnnouncedCertificate && route === 'announced' && request.url === '/v1/account/encryption') {
        response.end(JSON.stringify({ mode: 'plain', updatedAt: 1 }));
      } else if (options.acceptAnnouncedCertificate && route === 'announced'
        && request.method === 'POST' && request.url === '/v1/machines' && request.headers.authorization === `Bearer ${acceptedCertificateToken}`) {
        const body: Buffer[] = [];
        for await (const chunk of request) body.push(Buffer.from(chunk));
        const machine = JSON.parse(Buffer.concat(body).toString('utf8'));
        response.end(JSON.stringify({ machine: { ...machine, daemonState: machine.daemonState ?? null, metadataVersion: 1, daemonStateVersion: 0 } }));
      } else if (request.url?.startsWith('/v1/features')) {
        response.end(JSON.stringify({
          features: {},
          capabilities: {
            ...CURRENT_HOME_CAPABILITIES,
            ...(options.recommendSelfSignInService ? { accountDirectory: {
              version: 1, homeDirectory: true, homeEnrollment: true,
              homeLoginAssertion: { keyId: '0'.repeat(64), publicKeyBase64Url: Buffer.alloc(32).toString('base64url') },
            } } : {}),
            serverIdentity: { serverIdentityId: route === 'announced' ? announcedIdentity : certificateHomeIdentity },
            server: { canonicalServerUrl: announced },
          },
          ...(request.headers.authorization ? { homeConnectionDescriptor: {
            v: 1, revision: 1, homeServerIdentityId: certificateHomeIdentity, canonicalServerUrl: announced,
            endpoints: [{ kind: 'https', url: announced },
              ...(options.admitSavedAddress ? [{ kind: 'https', url: savedAddress }] : [])],
          } } : {}),
        }));
      } else if (request.url === '/health') {
        response.end(JSON.stringify({ ok: true }));
      } else {
        response.writeHead(404).end();
      }
    }));
    gateways[0].on('connection', () => { gatewayConnections += 1; });
    try {
      const [announcedOrigin, saved] = await Promise.all(gateways.map(async gateway => {
        await new Promise<void>(resolve => gateway.listen(0, '127.0.0.1', resolve));
        const address = gateway.address();
        if (!address || typeof address === 'string') throw new Error('Gateway did not bind');
        return `https://127.0.0.1:${address.port}`;
      }));
      announced = announcedOrigin;
      savedAddress = saved;
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined,
        HAPPIER_AUTH_METHOD: undefined, NO_PROXY: '127.0.0.1' });
      setDefaultCACertificates([...trusted, serverCA]);
      reloadConfiguration();
      if (options.acceptAnnouncedCertificate) {
        await handleServerCommand(['add', '--name', 'Declared Gateway', '--server-url', announced, '--no-use', '--yes', '--json',
          '--client-certificate', client.leafCertificatePath, '--client-key', client.privateKeyPath]);
        expect(JSON.parse(output.logs.join('\n'))).toMatchObject({ ok: true, kind: 'server_add' });
        output.logs.length = 0;
      }
      if (options.declineAnnouncedAddress) {
        const restoreTty = setStdioTtyForTest({ stdin: true, stdout: true });
        let canonicalQuestionAsked = false;
        terminal.answer = question => {
          expect(question).toContain(announced);
          canonicalQuestionAsked = true;
          return 'no';
        };
        try {
          await handleServerCommand(['add', '--name', 'Certificate Home', '--server-url', saved, '--use']);
        } finally {
          terminal.answer = undefined;
          restoreTty();
        }
        expect(canonicalQuestionAsked).toBe(true);
      } else {
        await handleServerCommand(['add', '--name', 'Certificate Home', '--server-url',
          options.keptAddressOrder === 'add then observe' ? saved : announced, '--use', '--yes', '--json',
          '--client-certificate', client.leafCertificatePath, '--client-key', client.privateKeyPath]);
        expect(JSON.parse(output.logs.join('\n'))).toMatchObject({ ok: true, kind: 'server_add' });
      }
      const { id: profileId } = await getServerProfile('Certificate Home');
      reloadConfiguration();
      await run({ saved, announced, profileId, output, requests, countGatewayConnections: () => gatewayConnections,
        answerAnnouncedAs(identity) { announcedIdentity = identity; },
        redirectSavedRead(path) { savedRedirect = path; },
      });
    } finally {
      setDefaultCACertificates(trusted);
      output.restore();
      process.exitCode = previousExitCode;
      env.restore();
      reloadConfiguration();
      await Promise.all(gateways.map(async gateway => {
        if (!gateway.listening) return;
        gateway.closeAllConnections();
        await new Promise(resolve => gateway.close(resolve));
      }));
      await Promise.all([server.cleanup(), client.cleanup()]);
    }
  });
}

describe('certificate Home saved at a second HTTPS address', () => {
  it.each(['add then observe', 'observe then set'] as const)(
    'keeps the selected HTTPS address through reload and asks before certificate sign-in at the declared gateway (%s)',
    async keptAddressOrder => {
      await withCertificateHome(async ({ saved, announced, profileId, output, requests, answerAnnouncedAs }) => {
        const token = 'fixture-kept-home';
        await writeCredentialsTokenOnlyForServerId(profileId, { token });
        const observed = await observeServerProfileHomeConnection({
          profileId, serverUrl: keptAddressOrder === 'add then observe' ? saved : announced, token,
        });
        expect(observed.profile.homeConnectionDescriptor?.canonicalServerUrl).toBe(announced);
        if (keptAddressOrder === 'observe then set') {
          output.logs.length = 0;
          await handleServerCommand(['set', '--server-id', profileId, '--server-url', saved, '--json']);
          expect(JSON.parse(output.logs.join('\n'))).toMatchObject({ ok: true, kind: 'server_set' });
        }

        reloadConfiguration();
        output.logs.length = 0;
        let before = requests.length;
        await handleServerCommand(['test', '--json']);
        expect.soft(JSON.parse(output.logs.join('\n'))).toMatchObject({
          ok: true, kind: 'server_test', data: { ok: true, url: saved + '/health' },
        });
        expect.soft(requests.slice(before).map(request => request.route)).toEqual(['saved']);

        const target = await resolveTerminalAuthHomeTarget();
        if (!target) throw new Error('Missing Home target');
        const signIn = async (automatic: boolean, confirmGateway: (url: string) => Promise<boolean>) =>
          signInWithCliHomeCertificate({
            method: 'certificate', target, canonicalServerUrl: target.canonicalAuthUrl,
            runtime: { runtimeOrigin: saved, carrier: 'https', authenticatedCredentialDestination: null },
            serverId: profileId, serverIdentityId: certificateHomeIdentity, automatic, confirmGateway, current: () => true,
          });
        const prompted: string[] = [];
        const answer = (confirmed: boolean) => async (url: string) => {
          prompted.push(url);
          return confirmed;
        };

        before = requests.length;
        await expect.soft(resolveCliHomeCertificateTarget({ serverId: profileId, serverIdentityId: certificateHomeIdentity }))
          .resolves.toEqual({ status: 'unavailable', gatewayUrl: announced });
        await expect.soft(signIn(true, answer(true))).resolves.toEqual({ kind: 'destination_unavailable', gatewayUrl: announced });
        expect.soft(prompted).toEqual([]);
        await expect.soft(signIn(false, answer(false))).resolves.toEqual({ kind: 'destination_unavailable', gatewayUrl: announced });
        expect.soft(prompted).toEqual([announced]);
        expect.soft(requests.length - before).toBe(0);

        before = requests.length;
        await expect.soft(signIn(false, answer(true))).resolves.toEqual({ kind: 'refused' });
        expect.soft(prompted.at(-1)).toBe(announced);
        expect.soft(requests.slice(before).map(request => [request.route, request.path?.split('?')[0]]))
          .toEqual([['announced', '/v1/features'], ['announced', '/v1/auth/mtls']]);

        answerAnnouncedAs('srv_different_home');
        before = requests.length;
        await expect.soft(signIn(false, answer(true))).resolves.toEqual({ kind: 'destination_unavailable' });
        expect.soft(requests.slice(before).map(request => [request.route, request.path?.split('?')[0]]))
          .toEqual([['announced', '/v1/features']]);
        expect.soft(resolveServerHttpBaseUrl()).toBe(saved);

        const previousPolicy = configuration.organizationPolicy;
        before = requests.length;
        const promptCount = prompted.length;
        try {
          Object.defineProperty(configuration, 'organizationPolicy', { value: parseOrganizationPolicyV1(JSON.stringify({
            schemaVersion: 1, organization: 'Example', home: { url: saved, locked: true },
          })) });
          await expect.soft(signIn(false, answer(true))).resolves.toEqual({ kind: 'destination_unavailable', gatewayUrl: announced });
        } finally {
          Object.defineProperty(configuration, 'organizationPolicy', { value: previousPolicy });
        }
        expect.soft(prompted.length).toBe(promptCount);
        expect.soft(requests.length - before).toBe(0);

        output.logs.length = 0;
        before = requests.length;
        const { rest, selection } = await applyEphemeralServerSelectionFromPrefixArgs([
          '--server', profileId, 'server', 'test', '--json',
        ]);
        if (!selection) throw new Error('Missing named Home selection');
        await handleServerCommand(rest.slice(1), selection);
        expect.soft(JSON.parse(output.logs.join('\n'))).toMatchObject({
          ok: true, kind: 'server_test', data: { ok: true, url: saved + '/health' },
        });
        expect.soft(requests.slice(before).map(request => request.route)).toEqual(['saved']);
        expect.soft(resolveServerHttpBaseUrl()).toBe(saved);
      }, { keptAddressOrder });
    },
  );

  it.each(['no', 'yes', 'headless', 'unknown method'] as const)('opens the declared gateway only after the person answers yes during CLI login (%s)', async answer => {
    await withCertificateHome(async ({ saved, announced, profileId, requests, output, countGatewayConnections }) => {
      const fixtureToken = 'fixture-kept-home';
      await writeCredentialsTokenOnlyForServerId(profileId, { token: fixtureToken });
      await observeServerProfileHomeConnection({ profileId, serverUrl: saved, token: fixtureToken });
      reloadConfiguration();

      const restoreTty = setStdioTtyForTest({ stdin: answer !== 'headless', stdout: answer !== 'headless' });
      const rawMode = Object.getOwnPropertyDescriptor(process.stdin, 'setRawMode');
      const before = requests.length;
      const connectionsBefore = countGatewayConnections();
      const paths = (route: 'saved' | 'announced') => requests.slice(before).filter(request => request.route === route)
        .map(request => request.path?.split('?')[0]);
      let choices = 0;
      let prompts = 0;
      terminal.choose = methods => {
        if (++choices > 1) return null;
        if (answer === 'unknown method') {
          expect.soft(methods).toEqual([]);
          expect.soft(paths('announced')).toEqual([]);
          return 'web';
        }
        expect.soft(methods).toContain('certificate');
        expect.soft(paths('announced')).toEqual([]);
        return 'certificate';
      };
      terminal.answer = question => {
        prompts += 1;
        expect.soft(question).toContain(announced);
        expect.soft(countGatewayConnections()).toBe(connectionsBefore);
        expect.soft(paths('announced')).toEqual([]);
        return answer === 'yes' ? 'yes' : 'no';
      };
      Object.defineProperty(process.stdin, 'setRawMode', { value() {}, configurable: true });
      const exit = vi.spyOn(process, 'exit').mockImplementation(code => { throw new Error(`fixture exit:${code}`); });
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        if (answer === 'yes') {
          await handleAuthCommand(['login', '--no-daemon-start']);
          expect.soft((await readStoredCredentialCustodyForServerId(profileId))?.token === acceptedCertificateToken).toBe(true);
          expect.soft((await readMachineRegistration(profileId)).confirmedByServer).toBe(true);
        } else {
          output.logs.length = 0;
          await expect(handleAuthCommand(['login', '--no-daemon-start'])).rejects.toThrow('fixture exit:1');
          expect.soft((await readStoredCredentialCustodyForServerId(profileId))?.token === fixtureToken).toBe(true);
          expect.soft(output.logs.some(line => line.includes(announced))).toBe(true);
        }
        expect.soft(prompts).toBe(answer === 'headless' || answer === 'unknown method' ? 0 : 1);
        expect.soft(paths('saved')).toEqual(answer === 'headless' ? ['/v1/features'] : ['/v1/features', '/v1/auth/entry']);
        if (answer === 'yes') {
          expect.soft(paths('announced').slice(0, 3)).toEqual(['/v1/features', '/v1/auth/mtls', '/v1/features/authenticated']);
          expect.soft(paths('announced').filter(path => path === '/v1/machines')).toHaveLength(1);
          expect.soft(requests.slice(before).filter(request => request.route === 'announced'
            && request.path === '/v1/auth/mtls' && request.presentedClientCertificate)).toHaveLength(1);
        } else {
          expect.soft(countGatewayConnections()).toBe(connectionsBefore);
          expect.soft(paths('announced')).toEqual([]);
        }
        expect.soft(resolveServerHttpBaseUrl()).toBe(saved);
      } finally {
        exit.mockRestore();
        errors.mockRestore();
        terminal.choose = undefined;
        terminal.answer = undefined;
        if (rawMode) Object.defineProperty(process.stdin, 'setRawMode', rawMode);
        else Reflect.deleteProperty(process.stdin, 'setRawMode');
        restoreTty();
      }
    }, { keptAddressOrder: 'add then observe', acceptAnnouncedCertificate: answer === 'yes', unknownMethod: answer === 'unknown method' });
  });


  it.each([
    ...(['login', 'named setup'] as const).flatMap(entry => [
      { entry, read: '/v1/auth/entry', admission: 'public only' },
      { entry, read: '/v1/auth/entry', admission: 'credentials allowed' },
      { entry, read: '/v1/features', admission: 'credentials allowed' },
    ] as const),
    { entry: 'named setup self service', read: '/v1/auth/entry', admission: 'credentials allowed' },
    { entry: 'stored login', read: '/v1/features/authenticated', admission: 'credentials allowed' },
    { entry: 'email login', read: '/v1/features', admission: 'credentials allowed' },
  ] as const)('refuses a $read redirect from B to G during $entry ($admission)', async ({ entry, read, admission }) => {
    const chooseSelf = entry === 'named setup self service';
    const hasSavedSignIn = entry === 'stored login' || admission === 'public only';
    const admitSavedAddress = admission === 'credentials allowed';
    await withCertificateHome(async ({ saved, profileId, requests, countGatewayConnections, redirectSavedRead }) => {
      const token = 'fixture-kept-home';
      if (hasSavedSignIn) await writeCredentialsTokenOnlyForServerId(profileId, { token });
      await observeServerProfileHomeConnection({ profileId, serverUrl: saved, token });
      reloadConfiguration();

      if (!chooseSelf) redirectSavedRead(read);
      const before = requests.length;
      const connectionsBefore = countGatewayConnections();
      const restoreTty = setStdioTtyForTest({ stdin: true, stdout: true });
      const rawMode = Object.getOwnPropertyDescriptor(process.stdin, 'setRawMode');
      Object.defineProperty(process.stdin, 'setRawMode', { value() {}, configurable: true });
      const exit = vi.spyOn(process, 'exit').mockImplementation(code => { throw new Error(`fixture exit:${code}`); });
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      terminal.answer = question => {
        if (chooseSelf && question.includes('Use the recommended sign-in service')) {
          redirectSavedRead(read);
          return 's';
        }
        return 'no';
      };
      try {
        const command = entry === 'login' || entry === 'stored login'
          ? handleAuthCommand(['login', '--no-daemon-start'])
          : entry === 'email login'
            ? handleAuthCommand(['login', '--email', 'fixture@example.com', '--password', 'fixture-password'])
            : handleSetupCommand(['--home', profileId, '--skip-daemon', '--skip-providers'], {
            listInstalledAgentIdsFn: async () => [],
            runHappyCliStepFn: async () => 1,
          });
        const failure = await command.then(() => null, (error: unknown) => error);
        const attempt = read === '/v1/features' ? [['saved', read]] : [['saved', '/v1/features'], ['saved', read]];
        expect.soft(requests.slice(before).map(request => [request.route, request.path]))
          .toEqual(chooseSelf ? [...attempt, ...attempt] : attempt);
        expect.soft(countGatewayConnections()).toBe(connectionsBefore);
        expect.soft((await readStoredCredentialCustodyForServerId(profileId))?.token).toBe(hasSavedSignIn ? token : undefined);
        if (entry === 'email login') await expect(command).resolves.toMatchObject({ code: 'credential_request_redirect_refused' });
        else if (entry === 'login') expect(failure).toMatchObject({ message: 'fixture exit:1' });
        else expect(failure).toMatchObject({ code: 'credential_request_redirect_refused', status: 302 });
      } finally {
        terminal.answer = undefined;
        exit.mockRestore();
        errors.mockRestore();
        if (rawMode) Object.defineProperty(process.stdin, 'setRawMode', rawMode);
        else Reflect.deleteProperty(process.stdin, 'setRawMode');
        restoreTty();
      }
    }, { keptAddressOrder: 'add then observe', admitSavedAddress, recommendSelfSignInService: chooseSelf });
  });

  it('validates the stored sign-in on B when Home admits it', async () => {
    await withCertificateHome(async ({ saved, profileId, requests, output, countGatewayConnections }) => {
      const token = 'fixture-kept-home';
      await writeCredentialsTokenOnlyForServerId(profileId, { token });
      await updateMachineRegistration(current => ({ ...current, machineId: 'fixture-registered-machine', confirmedByServer: true }), profileId);
      await observeServerProfileHomeConnection({ profileId, serverUrl: saved, token });
      reloadConfiguration();
      output.logs.length = 0;
      const before = requests.length;
      const connectionsBefore = countGatewayConnections();
      await handleAuthCommand(['login', '--no-daemon-start']);
      expect(output.logs.some(line => line.includes('Already authenticated'))).toBe(true);
      expect(countGatewayConnections()).toBe(connectionsBefore);
      expect(requests.slice(before).map(request => `${request.route}:${request.path?.split('?')[0]}`))
        .toEqual(['saved:/v1/features', 'saved:/v1/features/authenticated', 'saved:/v1/account/profile']);
      expect(resolveServerHttpBaseUrl()).toBe(saved);
      const confirmGateway = vi.fn(async () => true);
      await expect.soft(resolveCliHomeCertificateTarget({ serverId: profileId, serverIdentityId: certificateHomeIdentity,
        confirmGateway })).resolves.toEqual({ status: 'ready', applicationUrl: saved });
      expect.soft(confirmGateway).not.toHaveBeenCalled();
      expect(countGatewayConnections()).toBe(connectionsBefore);
    }, { keptAddressOrder: 'add then observe', admitSavedAddress: true });
  });

  it('reloads at the address kept when the person declined the canonical Home during server add', async () => {
    await withCertificateHome(async ({ saved, announced, profileId, requests, output, countGatewayConnections }) => {
      await observeServerProfileHomeConnection({ profileId, serverUrl: saved, token: 'fixture-kept-home' });
      reloadConfiguration();
      output.logs.length = 0;
      const before = requests.length;
      const connectionsBefore = countGatewayConnections();
      expect.soft(resolveServerHttpBaseUrl()).toBe(saved);
      await handleServerCommand(['test', '--json']);
      expect.soft(JSON.parse(output.logs.join('\n'))).toMatchObject({
        ok: true, kind: 'server_test', data: { ok: true, url: saved + '/health' },
      });
      expect.soft(requests.slice(before).map(request => request.route)).toEqual(['saved']);
      await expect.soft(resolveCliHomeCertificateTarget({ serverId: profileId, serverIdentityId: certificateHomeIdentity }))
        .resolves.toEqual({ status: 'unavailable', gatewayUrl: announced });
      expect(countGatewayConnections()).toBe(connectionsBefore);
    }, { keptAddressOrder: 'add then observe', declineAnnouncedAddress: true });
  });

  it.each(['no', 'yes', 'headless', 'admitted B', 'locked B', 'active B'] as const)('uses the kept address through setup (%s)', async answer => {
    await withCertificateHome(async ({ saved, announced, profileId, requests, output, countGatewayConnections }) => {
      const fixtureToken = 'fixture-kept-home';
      await writeCredentialsTokenOnlyForServerId(profileId, { token: fixtureToken });
      if (answer === 'admitted B') {
        await updateMachineRegistration(current => ({ ...current, machineId: 'fixture-registered-machine', confirmedByServer: true }), profileId);
      }
      await observeServerProfileHomeConnection({ profileId, serverUrl: saved, token: fixtureToken });
      reloadConfiguration();
      output.logs.length = 0;

      const headless = answer === 'headless';
      const previousPolicy = configuration.organizationPolicy;
      if (answer === 'yes' || answer === 'locked B') {
        const otherUrl = 'https://other.invalid';
        const other = await addServerProfile({ name: 'Other Home', serverUrl: otherUrl, webappUrl: otherUrl, use: true });
        reloadConfiguration();
        expect(configuration.activeServerId).toBe(other.id);
      }
      if (answer === 'locked B') {
        Object.defineProperty(configuration, 'organizationPolicy', { value: parseOrganizationPolicyV1(JSON.stringify({
          schemaVersion: 1, organization: 'Example', home: { url: saved, locked: true },
        })) });
      }
      const restoreTty = setStdioTtyForTest({ stdin: !headless, stdout: !headless });
      const rawMode = Object.getOwnPropertyDescriptor(process.stdin, 'setRawMode');
      Object.defineProperty(process.stdin, 'setRawMode', { value() {}, configurable: true });
      const exit = vi.spyOn(process, 'exit').mockImplementation(code => { throw Object.assign(new Error('Child CLI exited'), { code }); });
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      const before = requests.length;
      const connectionsBefore = countGatewayConnections();
      const gatewayPaths = () => requests.slice(before).filter(request => request.route === 'announced').map(request => request.path);
      let namedPrompts = 0;
      terminal.choose = methods => methods.includes('certificate') ? 'certificate' : null;
      terminal.answer = question => {
        if (!question.includes(announced)) return answer === 'active B' ? 'x' : answer === 'no' ? 's' : 'd';
        expect.soft(countGatewayConnections()).toBe(connectionsBefore);
        expect.soft(gatewayPaths()).toEqual([]);
        namedPrompts += 1;
        return answer === 'yes' ? 'yes' : 'no';
      };
      try {
        if (answer === 'locked B') {
          await expect.soft(runWithServerProfileSelection(profileId, async () => resolveServerHttpBaseUrl())).resolves.toBe(saved);
        }
        const target = answer === 'active B' ? [] : ['--home', profileId];
        await handleSetupCommand([...target, '--skip-daemon', '--skip-providers', ...(headless ? ['--yes'] : [])], {
          listInstalledAgentIdsFn: async () => [],
          runHappyCliStepFn: async argv => {
            if (argv[0] !== 'auth') throw new Error('Unexpected setup child');
            expect.soft(resolveServerHttpBaseUrl()).toBe(saved);
            try {
              await handleAuthCommand([...argv.slice(1)]);
              return 0;
            } catch (error) {
              if (error instanceof Error && error.message === 'Child CLI exited' && 'code' in error && typeof error.code === 'number') return error.code;
              throw error;
            }
          },
        });
        expect.soft(namedPrompts).toBe(headless || answer === 'admitted B' || answer === 'locked B' ? 0 : 1);
        if (!headless) {
          expect.soft(requests.slice(before, before + 2).map(request => [request.route, request.path]))
            .toEqual([['saved', '/v1/features'], ['saved', '/v1/auth/entry']]);
        }
        if (answer === 'yes') {
          expect.soft(gatewayPaths().slice(0, 3)).toEqual(['/v1/features', '/v1/auth/mtls', '/v1/features/authenticated']);
          expect.soft(requests.slice(before).filter(request => request.route === 'announced'
            && request.path === '/v1/auth/mtls' && request.presentedClientCertificate)).toHaveLength(1);
          expect.soft((await readMachineRegistration(profileId)).confirmedByServer).toBe(true);
        } else {
          expect.soft(countGatewayConnections()).toBe(connectionsBefore);
          expect.soft(gatewayPaths()).toEqual([]);
          if (answer !== 'admitted B') expect.soft(output.logs.some(line => line.includes(announced))).toBe(true);
        }
        expect(resolveServerHttpBaseUrl()).toBe(saved);
      } finally {
        Object.defineProperty(configuration, 'organizationPolicy', { value: previousPolicy });
        exit.mockRestore();
        errors.mockRestore();
        terminal.choose = undefined;
        terminal.answer = undefined;
        if (rawMode) Object.defineProperty(process.stdin, 'setRawMode', rawMode);
        else Reflect.deleteProperty(process.stdin, 'setRawMode');
        restoreTty();
      }
    }, {
      keptAddressOrder: 'add then observe', acceptAnnouncedCertificate: answer === 'yes', admitSavedAddress: answer === 'admitted B',
      recommendSelfSignInService: answer === 'no',
    });
  });
});
