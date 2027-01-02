import { X509Certificate } from 'node:crypto';
import dns from 'node:dns';
import { readFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:https';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getCACertificates, setDefaultCACertificates, type TLSSocket } from 'node:tls';
import { describe, expect, it, vi } from 'vitest';
import { createHomeQrReverseInviteV2, encodeHomeQrInviteV2Payload } from '@happier-dev/protocol';
import {
  ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1,
  buildAccountDirectoryHomeHttpPathV1,
  buildAccountDirectoryLinkHttpPathV1,
} from '@happier-dev/protocol/auth/accountDirectory';
import { ACCOUNT_DIRECTORY_PRIVATE_LABEL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { parseOrganizationPolicyV1 } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';

import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveCurrentCliHomeTargetWithProfile } from '@/server/homeTarget';
import { describeCliHomeQrAcquisitionFailure, parseCliDirectHomeQrTaskStreamEvent, runCliDirectHomeQr } from '@/auth/directHomeQr/runCliDirectHomeQr';
import { signInWithCliHomeCertificate } from '@/auth/cliHomeCertificateSignIn';
import { resolveCliHomeCertificateTarget } from '@/auth/resolveCliHomeCertificateTarget';
import { configuration, reloadConfiguration } from '@/configuration';
import { readMachineRegistration, updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { prepareDaemonHomeIrohTransport, resolveCurrentDaemonHomeProfile } from '@/daemon/peer/iroh/daemonHomeIrohTransport';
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
import { handleAuthCliCommand, handleAuthCommand } from './auth';
import { handleAuthRequest } from './auth/request';
import { handleAuthWait } from './auth/wait';
import { handleHomeCommand } from './home';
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

const storedHomeToken = `e30.${Buffer.from(JSON.stringify({
  sub: 'fixture-stored-account', provenance: { v: 1, kind: 'account', authority: 'present_user' },
})).toString('base64url')}.fixture`;

const certificateHomeIdentity = 'srv_certificate_home';
const issuerIdentity = 'srv_fixture_account_service';
const issuerSigning = {
  keyId: '0'.repeat(64),
  publicKeyBase64Url: Buffer.alloc(1952).toString('base64url'),
};
const directoryLinkPath = buildAccountDirectoryLinkHttpPathV1(issuerIdentity);

type RedirectedPath = typeof directoryLinkPath | '/v1/features' | '/v1/features/authenticated' | '/v1/auth/entry' | '/v1/auth/request/status';
type KeptAddressOrder = 'add then observe' | 'observe then set';
type RecordedRequest = Readonly<{
  route: 'saved' | 'announced';
  path: string | undefined;
  method?: string;
  presentedClientCertificate: boolean;
  authenticated: boolean;
}>;

async function withCertificateHome(run: (home: Readonly<{
  saved: string;
  announced: string;
  profileId: string;
  caCertificatePath: string;
  homeDir: string;
  output: ReturnType<typeof captureConsoleLogAndMuteStdout>;
  requests: readonly RecordedRequest[];
  countGatewayConnections(): number;
  answerAnnouncedAs(identity: string): void;
  answerSavedAs(identity: string): void;
  publishSavedEndpoint(): void;
  redirectSavedRead(path: RedirectedPath, sameOrigin?: boolean): void;
}>) => Promise<void>, options: Readonly<{
  keptAddressOrder: KeptAddressOrder;
  acceptAnnouncedCertificate?: boolean;
  requirePlainProvision?: boolean;
  acceptSavedCertificate?: boolean;
  unknownMethod?: boolean;
  admitSavedAddress?: boolean;
  acceptSavedBearer?: boolean;
  declineAnnouncedAddress?: boolean;
  setByUrl?: 'fresh' | 'existing' | 'unadvertised';
  publicSplitGateway?: boolean;
  publicCanonicalOnly?: boolean;
  publicDescriptorMismatch?: 'canonical' | 'identity';
  recommendSelfSignInService?: boolean;
}>): Promise<void> {
  await withTempDir('happier-kept-home-address-', async homeDir => {
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
      'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_AUTH_METHOD', 'NO_PROXY']);
    const output = captureConsoleLogAndMuteStdout();
    const previousExitCode = process.exitCode;
    const trusted = getCACertificates('default');
    const savedHostname = options.setByUrl ? 'kept-home.example.test' : '127.0.0.1';
    const lookup = dns.lookup;
    const [server, client] = await Promise.all([
      createEphemeralTlsServerFixture({ additionalDnsNames: options.setByUrl ? [savedHostname] : [] }),
      createEphemeralTlsServerFixture({ usage: 'client' }),
    ]);
    const [key, cert, serverCA, clientCA, clientCertificate] = await Promise.all([
      readFile(server.privateKeyPath), readFile(server.leafCertificatePath),
      readFile(server.caCertificatePath, 'utf8'), readFile(client.caCertificatePath), readFile(client.leafCertificatePath),
    ]);
    const clientFingerprint = new X509Certificate(clientCertificate).fingerprint256;
    let gatewayConnections = 0;
    let announced: string;
    let canonical: string;
    let savedAddress: string;
    let announcedIdentity = certificateHomeIdentity;
    let savedIdentity = certificateHomeIdentity;
    let admitsSavedAddress = options.admitSavedAddress;
    let revision = 1;
    let savedRedirect: { path: RedirectedPath; sameOrigin: boolean } | undefined;
    const acceptsCertificate = (route: RecordedRequest['route']) => route === 'announced'
      ? options.acceptAnnouncedCertificate : options.acceptSavedCertificate;
    let pairingStatusReads = 0;
    const requests: RecordedRequest[] = [];
    const gateways = (['announced', 'saved'] as const).map(route => createServer({
      key, cert, ca: clientCA, requestCert: true, rejectUnauthorized: false,
    }, async (request, response) => {
      const socket = request.socket as TLSSocket;
      const presentedClientCertificate = socket.authorized && socket.getPeerCertificate().fingerprint256 === clientFingerprint;
      requests.push({ route, path: request.url, presentedClientCertificate, authenticated: Boolean(request.headers.authorization),
        ...(request.url === directoryLinkPath ? { method: request.method } : {}) });
      response.setHeader('content-type', 'application/json');
      if (route === 'saved' && savedRedirect && request.url?.split('?')[0] === savedRedirect.path) {
        response.writeHead(302, { location: savedRedirect.sameOrigin ? '/v1/features-alias' : `${announced}${request.url}` }).end();
        return;
      }
      if (options.publicSplitGateway && route === 'saved' && request.url === '/v1/auth/request') {
        response.end(JSON.stringify({ expiresAt: Date.now() + 60_000 }));
      } else if (options.publicSplitGateway && route === 'saved' && request.url?.startsWith('/v1/auth/request/status?')) {
        response.end(JSON.stringify({ status: ++pairingStatusReads === 1 ? 'pending' : 'not_found' }));
      } else if (request.url === '/v1/auth/entry') {
        response.end(JSON.stringify({ v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null,
          ...(options.recommendSelfSignInService ? { signInService: { v: 1, mode: 'self' } } : {}),
          actions: [{ kind: 'authenticate', methodId: options.unknownMethod ? 'email' : 'mtls', action: 'login',
            mode: 'keyless', origin: 'home', presentation: { displayName: 'Authentication' } }],
        }));
      } else if (request.url === '/v1/auth/mtls') {
        if (acceptsCertificate(route) && presentedClientCertificate) {
          if (options.requirePlainProvision) {
            const body: Buffer[] = [];
            for await (const chunk of request) body.push(Buffer.from(chunk));
            if (JSON.parse(Buffer.concat(body).toString('utf8')).provisionPlain !== true) {
              response.writeHead(403).end(JSON.stringify({ error: 'keyed-authentication-required' }));
              return;
            }
          }
          response.end(JSON.stringify({ success: true, token: acceptedCertificateToken }));
        } else {
          response.writeHead(401).end();
        }
      } else if (request.url === '/v1/account/profile?projection=self'
        && (admitsSavedAddress || options.acceptSavedBearer) && route === 'saved' && request.headers.authorization) {
        response.end(JSON.stringify({ id: request.headers.authorization === `Bearer ${storedHomeToken}`
          ? 'fixture-stored-account' : 'fixture-certificate-account' }));
      } else if ((acceptsCertificate(route) || (route === 'saved' && options.acceptSavedBearer)
        || (options.acceptAnnouncedCertificate && options.publicSplitGateway)) && request.url === '/v1/account/encryption') {
        response.end(JSON.stringify({ mode: 'plain', updatedAt: 1 }));
      } else if (request.method === 'POST' && request.url === '/v1/machines'
        && (((acceptsCertificate(route) || (options.acceptAnnouncedCertificate && options.publicSplitGateway))
          && request.headers.authorization === `Bearer ${acceptedCertificateToken}`)
          || (route === 'saved' && options.acceptSavedBearer && request.headers.authorization === `Bearer ${storedHomeToken}`))) {
        const body: Buffer[] = [];
        for await (const chunk of request) body.push(Buffer.from(chunk));
        const machine = JSON.parse(Buffer.concat(body).toString('utf8'));
        response.end(JSON.stringify({ machine: { ...machine, daemonState: machine.daemonState ?? null, metadataVersion: 1, daemonStateVersion: 0 } }));
      } else if (request.url === '/v1/auth/request' && request.method === 'POST') {
        request.resume();
        response.end(JSON.stringify({ state: 'requested', expiresAt: Date.now() + 240_000 }));
      } else if (request.url?.startsWith('/v1/auth/request/status?')) {
        response.end(JSON.stringify({ status: 'not_found', declined: true }));
      } else if (request.url === directoryLinkPath && request.headers.authorization) {
        request.resume();
        if (request.method === 'PUT') {
          response.end(JSON.stringify({ v: 1, issuerServerIdentityId: issuerIdentity, issuerSubjectId: 'fixture-account',
            issuerSigningKeyId: issuerSigning.keyId, issuerSigningPublicKeyBase64Url: issuerSigning.publicKeyBase64Url }));
        } else {
          response.end(JSON.stringify({ v: 1, deleted: true, issuerServerIdentityId: issuerIdentity }));
        }
      } else if (request.url === '/v1/auth/pairing/start' && request.method === 'POST') {
        request.resume();
        response.writeHead(409).end();
      } else if (request.url?.startsWith('/v1/features')) {
        response.end(JSON.stringify({
          features: { auth: { pairing: { boundQrV2: { enabled: true } } } },
          capabilities: {
            ...CURRENT_HOME_CAPABILITIES,
            ...(options.recommendSelfSignInService ? { accountDirectory: {
              version: 1, homeDirectory: true, homeEnrollment: true,
              homeLoginAssertion: { keyId: '0'.repeat(64), publicKeyBase64Url: Buffer.alloc(1952).toString('base64url') },
            } } : {}),
            serverIdentity: { serverIdentityId: route === 'announced' ? announcedIdentity : savedIdentity },
            server: options.setByUrl === 'unadvertised' ? {} : { canonicalServerUrl: canonical },
          },
          ...(options.publicSplitGateway || request.headers.authorization ? { homeConnectionDescriptor: {
            v: 1,
            revision,
            homeServerIdentityId: options.publicDescriptorMismatch === 'identity' ? 'srv_other_certificate_home' : certificateHomeIdentity,
            canonicalServerUrl: options.publicDescriptorMismatch === 'canonical' ? 'https://other.example.test' : canonical,
            endpoints: [{ kind: 'https', url: announced },
              ...(admitsSavedAddress ? [{ kind: 'https', url: savedAddress }] : [])],
          } } : {}),
        }));
      } else if (request.url === '/health' || (request.url === '/v1/auth/ping' && request.headers.authorization)) {
        response.end(JSON.stringify({ ok: true }));
      } else {
        response.writeHead(404).end();
      }
    }));
    gateways[0].on('connection', () => { gatewayConnections += 1; });
    try {
      const [announcedOrigin, saved] = await Promise.all(gateways.map(async (gateway, index) => {
        await new Promise<void>(resolve => gateway.listen(0, '127.0.0.1', resolve));
        const address = gateway.address();
        if (!address || typeof address === 'string') throw new Error('Gateway did not bind');
        return `https://${index === 0 ? '127.0.0.1' : savedHostname}:${address.port}`;
      }));
      if (options.setByUrl) {
        // URL-only set keeps a public-looking HTTPS alias. Resolve it to the TLS fixture.
        dns.lookup = ((hostname, ...args) =>
          Reflect.apply(lookup, dns, [hostname === savedHostname ? '127.0.0.1' : hostname, ...args])) as typeof lookup;
      }
      announced = announcedOrigin;
      canonical = options.publicSplitGateway && !options.publicCanonicalOnly ? 'https://canonical.example.test' : announced;
      savedAddress = saved;
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined,
        HAPPIER_AUTH_METHOD: undefined, NO_PROXY: options.setByUrl ? `127.0.0.1,${savedHostname}` : '127.0.0.1' });
      setDefaultCACertificates([...trusted, serverCA]);
      reloadConfiguration();
      if (options.acceptAnnouncedCertificate) {
        await handleServerCommand(['add', '--name', 'Declared Gateway', '--server-url', announced, '--no-use', '--yes', '--json',
          '--client-certificate', client.leafCertificatePath, '--client-key', client.privateKeyPath]);
        expect(JSON.parse(output.logs.join('\n'))).toMatchObject({ ok: true, kind: 'server_add' });
        output.logs.length = 0;
      }
      if (options.setByUrl) {
        const set = ['set', '--server-url', saved, '--json'];
        if (options.setByUrl === 'existing') {
          await handleServerCommand([...set, '--server-id', 'custom']);
          output.logs.length = 0;
        }
        await handleServerCommand(set);
        expect(JSON.parse(output.logs.join('\n'))).toMatchObject({ ok: true, kind: 'server_set', data: { profile: { id: 'custom' } } });
      } else if (options.declineAnnouncedAddress) {
        const restoreTty = setStdioTtyForTest({ stdin: true, stdout: true });
        let canonicalQuestionAsked = false;
        terminal.answer = question => {
          expect(question).toContain(canonical);
          canonicalQuestionAsked = true;
          return 'no';
        };
        try {
          await handleServerCommand(['add', '--name', 'Certificate Home', '--server-url', saved, '--use',
            ...(options.acceptSavedCertificate
              ? ['--client-certificate', client.leafCertificatePath, '--client-key', client.privateKeyPath] : [])]);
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
      const { id: profileId } = await getServerProfile(options.setByUrl ? 'custom' : 'Certificate Home');
      reloadConfiguration();
      await run({ saved, announced, profileId, caCertificatePath: server.caCertificatePath, homeDir, output, requests, countGatewayConnections: () => gatewayConnections,
        answerAnnouncedAs(identity) { announcedIdentity = identity; },
        answerSavedAs(identity) { savedIdentity = identity; },
        publishSavedEndpoint() { admitsSavedAddress = true; revision += 1; },
        redirectSavedRead(path, sameOrigin = false) {
          savedRedirect = { path, sameOrigin };
        },
      });
    } finally {
      if (options.setByUrl) dns.lookup = lookup;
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

  it.each([
    { answer: 'no', fresh: false }, { answer: 'yes', fresh: false },
    { answer: 'headless', fresh: false }, { answer: 'unknown method', fresh: false },
    { answer: 'no', fresh: true }, { answer: 'yes', fresh: true },
    { answer: 'yes', fresh: true, publicOnly: true },
  ] as const)('opens the declared gateway only after yes during CLI login ($answer, first login: $fresh, case %#)', async (scenario) => {
    const { answer, fresh } = scenario;
    const admitSavedAddress = fresh && !('publicOnly' in scenario);
    await withCertificateHome(async ({ saved, announced, profileId, requests, output, countGatewayConnections }) => {
      if (!fresh) {
        await observeServerProfileHomeConnection({ profileId, serverUrl: saved, token: storedHomeToken });
      } else {
        expect(await getServerProfile(profileId)).toMatchObject({ serverUrl: saved });
        expect((await getServerProfile(profileId)).homeConnectionDescriptor).toBeUndefined();
      }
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
      const errors = vi.spyOn(console, 'error').mockImplementation((...args) => { output.logs.push(args.join(' ')); });
      const command = () => handleAuthCommand(['login', '--no-daemon-start']);
      try {
        if (answer === 'yes') {
          await expect.soft(command()).resolves.toBeUndefined();
          expect.soft((await readStoredCredentialCustodyForServerId(profileId))?.token === acceptedCertificateToken).toBe(true);
          expect.soft((await readMachineRegistration(profileId)).confirmedByServer).toBe(true);
        } else {
          output.logs.length = 0;
          await expect.soft(command()).rejects.toThrow('fixture exit:1');
          expect.soft(await readStoredCredentialCustodyForServerId(profileId)).toBeNull();
          expect.soft(output.logs.some(line => line.includes(announced))).toBe(true);
        }
        expect.soft(prompts).toBe(answer === 'headless' || answer === 'unknown method' ? 0 : 1);
        expect.soft(paths('saved').slice(0, 2)).toEqual(answer === 'headless' ? ['/v1/features'] : ['/v1/features', '/v1/auth/entry']);
        expect.soft(paths('saved')).not.toContain('/v1/auth/mtls');
        if (answer === 'yes') {
          expect.soft(paths('announced').slice(0, 2)).toEqual(['/v1/features', '/v1/auth/mtls']);
          const claimRoute = paths(fresh ? 'saved' : 'announced');
          expect.soft(claimRoute).toContain('/v1/features/authenticated');
          expect.soft(claimRoute.filter(path => path === '/v1/machines')).toHaveLength(1);
          expect.soft(requests.slice(before).filter(request => request.route === 'announced'
            && request.path === '/v1/auth/mtls' && request.presentedClientCertificate)).toHaveLength(1);
        } else {
          expect.soft(countGatewayConnections()).toBe(connectionsBefore);
          expect.soft(paths('announced')).toEqual([]);
        }
        if (answer === 'yes') {
          reloadConfiguration();
          output.logs.length = 0;
          const statusStart = requests.length;
          const statusConnections = countGatewayConnections();
          await handleAuthCommand(['status', '--json']);
          const status: unknown = JSON.parse(output.logs.join(''));
          expect.soft(countGatewayConnections()).toBe(statusConnections);
          const statusRequests = requests.slice(statusStart).map(request => `${request.route}:${request.path?.split('?')[0]}`);
          expect.soft(status).toMatchObject({
            ok: true, kind: 'auth_status', data: { authenticated: true, machineRegistered: true },
          });
          expect.soft(statusRequests).toEqual([
            'saved:/v1/features', 'saved:/v1/features/authenticated', 'saved:/v1/account/profile',
          ]);
          expect.soft((await readStoredCredentialCustodyForServerId(profileId))?.token === acceptedCertificateToken).toBe(true);
          expect.soft((await readMachineRegistration(profileId)).confirmedByServer).toBe(true);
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
    }, {
      keptAddressOrder: 'add then observe', acceptAnnouncedCertificate: answer === 'yes', unknownMethod: answer === 'unknown method',
      declineAnnouncedAddress: fresh, publicSplitGateway: fresh, admitSavedAddress, acceptSavedBearer: answer === 'yes',
    });
  }, 60_000);

  it.each([
    { kept: 'admitted' },
    { kept: 'admitted without certificate sign-in', unknownMethod: true },
    { kept: 'unlisted' },
    { kept: 'unlisted', interactive: true },
    { kept: 'unlisted', publicCanonicalOnly: true },
    { kept: 'unlisted', publicCanonicalOnly: true, interactive: true },
    { kept: 'unlisted', mismatch: 'canonical' },
    { kept: 'unlisted', mismatch: 'identity' },
    { kept: 'authenticated exclusion', excluded: true },
  ] satisfies readonly Readonly<{
    kept: string; unknownMethod?: boolean; interactive?: boolean; publicCanonicalOnly?: boolean;
    mismatch?: 'canonical' | 'identity'; excluded?: boolean;
  }>[])('uses the kept route for ordinary login ($kept, case %#)', async (scenario) => {
    const { kept, unknownMethod, interactive = false, publicCanonicalOnly, mismatch, excluded } = scenario;
    await withCertificateHome(async ({ saved, announced, profileId, requests, output, countGatewayConnections }) => {
      if (excluded) {
        const fixtureToken = 'fixture-kept-home';
        await observeServerProfileHomeConnection({ profileId, serverUrl: saved, token: fixtureToken });
        expect((await getServerProfile(profileId)).homeConnectionDescriptor).toBeDefined();
        reloadConfiguration();
      }
      const restoreTty = setStdioTtyForTest({ stdin: interactive, stdout: interactive });
      const rawMode = Object.getOwnPropertyDescriptor(process.stdin, 'setRawMode');
      if (interactive) {
        terminal.choose = () => 'web';
        Object.defineProperty(process.stdin, 'setRawMode', { value() {}, configurable: true });
      }
      const env = createEnvKeyScope(['HAPPIER_AUTH_POLL_INTERVAL_MS', 'HAPPIER_AUTH_WAIT_TIMEOUT_MS', 'HAPPIER_NO_BROWSER_OPEN']);
      const exit = vi.spyOn(process, 'exit').mockImplementation(code => { throw new Error(`fixture exit:${code}`); });
      const before = requests.length;
      const connectionsBefore = countGatewayConnections();
      env.patch({ HAPPIER_AUTH_POLL_INTERVAL_MS: '5', HAPPIER_AUTH_WAIT_TIMEOUT_MS: '2000', HAPPIER_NO_BROWSER_OPEN: '1' });
      try {
        output.logs.length = 0;
        await expect(handleAuthCommand(['login', '--no-daemon-start'])).rejects.toThrow('fixture exit:1');
        const webLink = output.logs.find(line => line.includes('/terminal/connect#'));
        const requestPaths = requests.slice(before).map(request => [request.route, request.path?.split('?')[0]]);
        if (!excluded) {
          expect.soft(webLink && new URLSearchParams(new URL(webLink).hash.slice(1)).get('server')).toBe(saved);
          expect.soft(requestPaths.filter(([, pathname]) => pathname?.startsWith('/v1/auth/request'))).toEqual([
            ['saved', '/v1/auth/request'],
            ['saved', '/v1/auth/request/status'], ['saved', '/v1/auth/request/status'],
          ]);
        } else {
          expect.soft(webLink).toBeUndefined();
          expect.soft(requestPaths).toEqual([['saved', '/v1/features']]);
        }
        expect.soft(output.logs.some(line => line.includes(announced))).toBe(Boolean(excluded));
        expect.soft(countGatewayConnections()).toBe(connectionsBefore);
        expect.soft(resolveServerHttpBaseUrl()).toBe(saved);
      } finally {
        exit.mockRestore();
        env.restore();
        terminal.choose = undefined;
        if (rawMode) Object.defineProperty(process.stdin, 'setRawMode', rawMode);
        else Reflect.deleteProperty(process.stdin, 'setRawMode');
        restoreTty();
      }
    }, {
      keptAddressOrder: 'add then observe', declineAnnouncedAddress: true, publicSplitGateway: true,
      admitSavedAddress: kept.startsWith('admitted'), unknownMethod, publicCanonicalOnly, publicDescriptorMismatch: mismatch,
    });
  }, 60_000);

  it('uses the kept certificate address on first login with canonical-only publication', async () => {
    await withCertificateHome(async ({ saved, profileId, requests, countGatewayConnections }) => {
      const restoreTty = setStdioTtyForTest({ stdin: true, stdout: true });
      const rawMode = Object.getOwnPropertyDescriptor(process.stdin, 'setRawMode');
      Object.defineProperty(process.stdin, 'setRawMode', { value() {}, configurable: true });
      const exit = vi.spyOn(process, 'exit').mockImplementation(code => { throw new Error(`fixture exit:${code}`); });
      const before = requests.length;
      const connectionsBefore = countGatewayConnections();
      const offeredMethods: string[] = [];
      const questions: string[] = [];
      terminal.choose = methods => {
        if (offeredMethods.length) return null;
        offeredMethods.push(...methods);
        return 'certificate';
      };
      terminal.answer = question => {
        questions.push(question);
        return 'no';
      };
      try {
        await expect.soft(handleAuthCommand(['login', '--no-daemon-start'])).resolves.toBeUndefined();
        expect.soft(offeredMethods).toContain('certificate');
        expect.soft(questions).toEqual([]);
        expect.soft(requests.slice(before).filter(request => request.path === '/v1/auth/mtls')).toEqual([
          { route: 'saved', path: '/v1/auth/mtls', presentedClientCertificate: true, authenticated: false },
        ]);
        expect.soft((await readStoredCredentialCustodyForServerId(profileId))?.token === acceptedCertificateToken).toBe(true);
        expect.soft(countGatewayConnections()).toBe(connectionsBefore);
        expect.soft(resolveServerHttpBaseUrl()).toBe(saved);
      } finally {
        exit.mockRestore();
        terminal.choose = undefined;
        terminal.answer = undefined;
        if (rawMode) Object.defineProperty(process.stdin, 'setRawMode', rawMode);
        else Reflect.deleteProperty(process.stdin, 'setRawMode');
        restoreTty();
      }
    }, { keptAddressOrder: 'add then observe', declineAnnouncedAddress: true,
      publicSplitGateway: true, publicCanonicalOnly: true, acceptSavedCertificate: true });
  }, 60_000);

  it.each([
    { entry: 'login', sameOrigin: true }, { entry: 'named setup', sameOrigin: true },
    { entry: 'login', sameOrigin: false }, { entry: 'named setup', sameOrigin: false },
  ])('discovers a URL-only kept Home at $entry with same-origin redirect=$sameOrigin', async ({ entry, sameOrigin }) => {
    await withCertificateHome(async ({ saved, profileId, requests, output, countGatewayConnections, redirectSavedRead }) => {
      const login = entry === 'login';
      const restoreTty = setStdioTtyForTest({ stdin: !login, stdout: !login });
      terminal.answer = () => 'no';
      const env = createEnvKeyScope(['HAPPIER_AUTH_POLL_INTERVAL_MS', 'HAPPIER_AUTH_WAIT_TIMEOUT_MS', 'HAPPIER_NO_BROWSER_OPEN']);
      env.patch({ HAPPIER_AUTH_POLL_INTERVAL_MS: '5', HAPPIER_AUTH_WAIT_TIMEOUT_MS: '2000', HAPPIER_NO_BROWSER_OPEN: '1' });
      const exit = vi.spyOn(process, 'exit').mockImplementation(code => { throw new Error(`fixture exit:${code}`); });
      const before = requests.length;
      const connectionsBefore = countGatewayConnections();
      redirectSavedRead('/v1/features', sameOrigin);
      try {
        output.logs.length = 0;
        const command = login ? handleAuthCommand(['login', '--no-daemon-start'])
          : handleSetupCommand(['--home', profileId, '--skip-daemon', '--skip-providers'], {
            listInstalledAgentIdsFn: async () => [],
            runHappyCliStepFn: async () => 1,
          });
        const failure = await command.then(() => null, (error: unknown) => error);
        const paths = requests.slice(before).map(request => request.path?.split('?')[0]);
        if (sameOrigin) {
          expect.soft(paths.slice(0, 3)).toEqual([
            '/v1/features', '/v1/features-alias', login ? '/v1/auth/request' : '/v1/auth/entry',
          ]);
          if (login) {
            const link = output.logs.find(line => line.includes('/terminal/connect#'));
            expect.soft(link && new URLSearchParams(new URL(link).hash.slice(1)).get('server')).toBe(saved);
          }
        } else {
          expect.soft(paths).toEqual(['/v1/features']);
          if (login) expect.soft(failure).toMatchObject({ message: 'fixture exit:1' });
          else expect.soft(failure).toMatchObject({ code: 'credential_request_redirect_refused', status: 302 });
        }
        expect.soft(countGatewayConnections()).toBe(connectionsBefore);
      } finally {
        exit.mockRestore();
        env.restore();
        terminal.answer = undefined;
        restoreTty();
      }
    }, { keptAddressOrder: 'add then observe', declineAnnouncedAddress: true,
      publicSplitGateway: true, publicCanonicalOnly: true });
  }, 60_000);

  it.each([
    ...(['login', 'named setup'] as const).flatMap(entry => [
      { entry, read: '/v1/auth/entry', admission: 'public only' },
      { entry, read: '/v1/auth/entry', admission: 'credentials allowed' },
      { entry, read: '/v1/features', admission: 'credentials allowed' },
    ] as const),
    { entry: 'named setup self service', read: '/v1/auth/entry', admission: 'credentials allowed' },
    { entry: 'stored login', read: '/v1/features/authenticated', admission: 'credentials allowed' },
    { entry: 'stored login', read: '/v1/features/authenticated', admission: 'public only' },
    { entry: 'email login', read: '/v1/features', admission: 'credentials allowed' },
  ] as const)('refuses a $read redirect from B to G during $entry ($admission)', async ({ entry, read, admission }) => {
    const chooseSelf = entry === 'named setup self service';
    const hasSavedSignIn = entry === 'stored login';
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

  it.each([
    { order: 'decline on add' },
    { order: 'repeat named set' },
    { order: 'fresh URL set', setByUrl: 'fresh' },
    { order: 'existing URL set', setByUrl: 'existing' },
    { order: 'unadvertised URL set', setByUrl: 'unadvertised' },
  ] as const)('reloads at the intended address after exact observation ($order)', async ({ order, ...options }) => {
    await withCertificateHome(async ({ saved, announced, profileId, requests, output, countGatewayConnections }) => {
      if (order === 'repeat named set') {
        output.logs.length = 0;
        await handleServerCommand(['set', '--server-id', profileId, '--server-url', saved, '--json']);
        expect(JSON.parse(output.logs.join('\n'))).toMatchObject({ ok: true, kind: 'server_set' });
        reloadConfiguration();
      }
      expect(resolveServerHttpBaseUrl()).toBe(saved);
      const observed = await observeServerProfileHomeConnection({ profileId, serverUrl: saved, token: 'fixture-kept-home' });
      expect(observed.profile.homeConnectionDescriptor?.canonicalServerUrl).toBe(announced);
      reloadConfiguration();
      output.logs.length = 0;
      const before = requests.length;
      const connectionsBefore = countGatewayConnections();
      const intended = order === 'unadvertised URL set' ? announced : saved;
      expect.soft(resolveServerHttpBaseUrl()).toBe(intended);
      await handleServerCommand(['test', '--json']);
      expect.soft(JSON.parse(output.logs.join('\n'))).toMatchObject({
        ok: true, kind: 'server_test', data: { ok: true, url: intended + '/health' },
      });
      expect.soft(requests.slice(before).map(request => request.route)).toEqual([intended === saved ? 'saved' : 'announced']);
      if (intended === saved) {
        const target = await resolveTerminalAuthHomeTarget();
        if (!target) throw new Error('Missing Home target');
        const confirmGateway = vi.fn(async () => false);
        await expect.soft(signInWithCliHomeCertificate({
          method: 'certificate', target, canonicalServerUrl: target.canonicalAuthUrl,
          runtime: { runtimeOrigin: saved, carrier: 'https', authenticatedCredentialDestination: null },
          serverId: profileId, serverIdentityId: certificateHomeIdentity, automatic: false, confirmGateway, current: () => true,
        })).resolves.toEqual({ kind: 'destination_unavailable', gatewayUrl: announced });
        expect.soft(confirmGateway).toHaveBeenCalledExactlyOnceWith(announced);
        expect(countGatewayConnections()).toBe(connectionsBefore);
      }
    }, { keptAddressOrder: 'add then observe', declineAnnouncedAddress: !('setByUrl' in options), ...options });
  });

  it.each(['no', 'yes', 'headless', 'admitted B', 'stored B', 'locked B', 'active B'] as const)('uses the kept address through setup (%s)', async answer => {
    await withCertificateHome(async ({ saved, announced, profileId, requests, output, countGatewayConnections }) => {
      const usesStoredBearer = answer === 'admitted B' || answer === 'stored B' || answer === 'active B';
      if (usesStoredBearer) {
        await writeCredentialsTokenOnlyForServerId(profileId, { token: storedHomeToken });
        if (answer !== 'stored B') {
          await updateMachineRegistration(current => ({ ...current, machineId: 'fixture-registered-machine', confirmedByServer: true }), profileId);
        }
      }
      await observeServerProfileHomeConnection({ profileId, serverUrl: saved, token: storedHomeToken });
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
      let offeredCertificate = false;
      const questions = new Set<string>();
      terminal.choose = methods => {
        if (offeredCertificate || !methods.includes('certificate')) return null;
        offeredCertificate = true;
        return 'certificate';
      };
      terminal.answer = question => {
        if (questions.has(question)) throw new Error('Setup repeated a prompt without advancing');
        questions.add(question);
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
        expect.soft(namedPrompts).toBe(headless || usesStoredBearer || answer === 'locked B' ? 0 : 1);
        if (usesStoredBearer) {
          const savedRequests = requests.slice(before);
          expect.soft(savedRequests.some(request => request.route === 'saved'
            && request.path === '/v1/account/profile?projection=self' && request.authenticated)).toBe(true);
          expect.soft(savedRequests.filter(request => request.path === '/v1/machines')).toHaveLength(answer === 'stored B' ? 1 : 0);
          expect.soft(savedRequests.some(request => request.presentedClientCertificate)).toBe(false);
          expect.soft((await readMachineRegistration(profileId)).confirmedByServer).toBe(true);
        } else if (!headless) {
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
          if (!usesStoredBearer) expect.soft(output.logs.some(line => line.includes(announced))).toBe(true);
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
      acceptSavedBearer: answer === 'yes' || answer === 'stored B' || answer === 'active B',
      declineAnnouncedAddress: answer === 'admitted B' || answer === 'stored B' || answer === 'active B',
    });
  });

  it('keeps daemon startup at the chosen HTTPS address when a different Home answers', async () => {
    await withCertificateHome(async ({ saved, profileId, requests, countGatewayConnections, answerSavedAs }) => {
      const token = 'fixture-kept-home';
      await writeCredentialsTokenOnlyForServerId(profileId, { token });
      await observeServerProfileHomeConnection({ profileId, serverUrl: saved, token });
      reloadConfiguration();
      const profile = await resolveCurrentDaemonHomeProfile();
      expect(profile.homeConnectionDescriptorAuthority).toBe('exact');

      const connectionsBefore = countGatewayConnections();
      const start = () => prepareDaemonHomeIrohTransport({ runtime: null, profile, token });
      const verifyKeptHome = async () => {
        const transport = await start();
        try {
          expect(resolveServerHttpBaseUrl()).toBe(saved);
          expect(transport.authenticatedHomeServerIdentityId).toBe(certificateHomeIdentity);
        } finally {
          await transport.release();
        }
      };
      await verifyKeptHome();
      expect(countGatewayConnections()).toBe(connectionsBefore);

      answerSavedAs('srv_other_certificate_home');
      const before = requests.length;
      const cancellation = new AbortController();
      const observeUnavailable = vi.fn(() => cancellation.abort());
      const preparation = prepareDaemonHomeIrohTransport({
        runtime: null, profile, token, signal: cancellation.signal, observeUnavailable,
      });
      await expect.soft(preparation.then(async transport => { await transport.release(); })).rejects.toThrow();
      expect.soft(observeUnavailable).toHaveBeenCalledWith(expect.objectContaining({
        status: 'auth_failed', reasonCode: 'home_identity_mismatch',
      }));
      expect.soft(requests.slice(before)).toEqual([
        { route: 'saved', path: '/v1/features', presentedClientCertificate: false, authenticated: false },
      ]);
      expect.soft(countGatewayConnections()).toBe(connectionsBefore);

      answerSavedAs(certificateHomeIdentity);
      await verifyKeptHome();
    }, { keptAddressOrder: 'add then observe', declineAnnouncedAddress: true });
  });

  it('refuses a scripted request whose kept address is outside the enrollment destinations', async () => {
    await withCertificateHome(async ({ saved, announced, profileId, requests, countGatewayConnections }) => {
      await observeServerProfileHomeConnection({ profileId, serverUrl: saved, token: 'fixture-kept-home' });
      reloadConfiguration();
      const before = requests.length;
      const connectionsBefore = countGatewayConnections();

      await expect.soft(handleAuthRequest(['--json'])).rejects.toMatchObject({
        code: 'HOME_CREDENTIAL_DESTINATION_UNVERIFIED', message: expect.stringContaining(announced),
      });
      expect.soft(requests.slice(before).filter(request => request.path === '/v1/auth/request')).toEqual([]);
      expect(countGatewayConnections()).toBe(connectionsBefore);
    }, { keptAddressOrder: 'add then observe', declineAnnouncedAddress: true });
  });

  it('refuses retained wait at an unadmitted kept address after the person changes the saved route', async () => {
    await withCertificateHome(async ({ saved, announced, profileId, output, requests, countGatewayConnections }) => {
      await observeServerProfileHomeConnection({ profileId, serverUrl: announced, token: 'fixture-kept-home' });
      reloadConfiguration();
      output.logs.length = 0;
      await handleAuthRequest(['--json']);
      const { publicKey } = JSON.parse(output.logs.join('\n'));
      expect(typeof publicKey).toBe('string');
      expect(requests.some(request => request.route === 'announced' && request.path === '/v1/auth/request')).toBe(true);
      await writeCredentialsTokenOnlyForServerId(profileId, { token: 'fixture-kept-home' });
      output.logs.length = 0;
      await handleServerCommand(['set', '--server-id', profileId, '--server-url', saved, '--json']);
      expect(JSON.parse(output.logs.join('\n'))).toMatchObject({ ok: true, kind: 'server_set' });
      reloadConfiguration();
      await expect(resolveCurrentCliHomeTargetWithProfile()).resolves.toMatchObject({
        keptEnrollment: { kind: 'public_only', applicationUrl: saved, gatewayUrl: announced },
      });
      const before = requests.length;
      const connectionsBefore = countGatewayConnections();

      await expect.soft(handleAuthWait(['--json', '--public-key', publicKey])).rejects.toMatchObject({
        code: 'HOME_CREDENTIAL_DESTINATION_UNVERIFIED', message: expect.stringContaining(announced),
      });
      expect.soft(requests.slice(before).filter(request => request.path?.startsWith('/v1/auth/request/status'))).toEqual([]);
      expect(countGatewayConnections()).toBe(connectionsBefore);
    }, { keptAddressOrder: 'observe then set' });
  });

  it.each(['admitted', 'unlisted', 'redirected', 'different Home'] as const)(
    'acquires direct QR at the kept address only when admitted and verified (%s)', async route => {
      await withCertificateHome(async ({ saved, announced, profileId, requests, countGatewayConnections, answerSavedAs, redirectSavedRead }) => {
        const token = 'fixture-kept-home';
        await writeCredentialsTokenOnlyForServerId(profileId, { token });
        await observeServerProfileHomeConnection({ profileId, serverUrl: saved, token });
        reloadConfiguration();
        if (route === 'redirected') redirectSavedRead('/v1/features/authenticated');
        if (route === 'different Home') answerSavedAs('srv_different_home');
        const before = requests.length;
        const connectionsBefore = countGatewayConnections();

        const pairing = runCliDirectHomeQr({ profileRef: profileId, copyLink: true });
        const result = route === 'redirected'
          ? await pairing.catch((error: unknown) => error)
          : await pairing;
        const reads = requests.slice(before);
        expect.soft(countGatewayConnections()).toBe(connectionsBefore);
        expect.soft(reads.every(request => request.route === 'saved')).toBe(true);
        if (route === 'admitted') {
          expect(result).toEqual({ kind: 'failed', status: 409 });
          expect(reads.some(request => request.path === '/v1/auth/pairing/start' && request.authenticated)).toBe(true);
        } else {
          if (route === 'redirected') expect.soft(result).toMatchObject({ code: 'credential_request_redirect_refused' });
          if (route === 'unlisted') expect.soft(result).toMatchObject({
            kind: 'carrier_failed', reason: 'fail_closed', gatewayUrl: announced,
          });
          expect(reads.some(request => request.path === '/v1/auth/pairing/start')).toBe(false);
          if (route !== 'redirected') expect(reads.some(request => request.authenticated)).toBe(false);
        }
      }, { keptAddressOrder: 'add then observe', declineAnnouncedAddress: true, admitSavedAddress: route !== 'unlisted' });
    },
  );

  it.each(['admitted', 'unlisted', 'stale descriptor', 'different Home', 'redirected discovery', 'redirected write', 'managed policy'] as const)(
    'uses the invocation Home for link and unlink (%s)', async scenario => {
    const admitSavedAddress = scenario === 'admitted';
    await withCertificateHome(async ({
      saved, profileId, requests, homeDir, output,
      answerSavedAs, redirectSavedRead, publishSavedEndpoint, countGatewayConnections,
    }) => {
      const { getActiveServerProfile } = await import('@/server/serverProfiles');
      const { createCliAccountServiceSessionOwner } = await import('@/auth/accountService/cliAccountServiceSession');
      const { dispatchCli } = await import('@/cli/dispatch');
      const environment = createEnvKeyScope(['HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
        'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
      const focusRequests: string[] = [];
      const publishedRevisions: number[] = [];
      const previousPolicy = configuration.organizationPolicy;
      const focusServer = createHttpServer((request, response) => {
        focusRequests.push(request.url ?? '');
        response.setHeader('content-type', 'application/json');
        if (request.url?.startsWith('/v1/features')) {
          response.end(JSON.stringify({ features: {}, capabilities: {
            ...CURRENT_HOME_CAPABILITIES, server: { canonicalServerUrl: focusUrl },
            serverIdentity: { serverIdentityId: 'srv_focused_home' },
          } }));
        } else response.writeHead(409).end();
      });
      const issuerServer = createHttpServer(async (request, response) => {
        response.setHeader('content-type', 'application/json');
        if (request.url === '/v1/features') {
          response.end(JSON.stringify({ features: {}, capabilities: {
            ...CURRENT_HOME_CAPABILITIES,
            accountDirectory: { version: 1, homeDirectory: true, homeEnrollment: true, homeLoginAssertion: issuerSigning },
            serverIdentity: { serverIdentityId: issuerIdentity }, server: { canonicalServerUrl: issuerUrl },
          } }));
        } else if (request.url === ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1 && request.headers.authorization) {
          response.end(JSON.stringify({ v: 1, accountId: 'fixture-account', encryptionMode: 'plain',
            displayName: null, avatar: null, linkedAuthenticationMethods: [] }));
        } else if (request.url === ACCOUNT_DIRECTORY_PRIVATE_LABEL_RECIPIENT_CENSUS_PATH && request.headers.authorization) {
          request.resume();
          response.end(JSON.stringify({ contentEncryptionMode: 'plain', recipients: [] }));
        } else if (request.url === buildAccountDirectoryHomeHttpPathV1(certificateHomeIdentity) && request.method === 'PUT'
            && request.headers.authorization) {
          const chunks: Buffer[] = [];
          for await (const chunk of request) chunks.push(Buffer.from(chunk));
          const { label, connectionDescriptor } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          publishedRevisions.push(connectionDescriptor.revision);
          response.end(JSON.stringify({ v: 1, homeServerIdentityId: certificateHomeIdentity, canonicalServerUrl: connectionDescriptor.canonicalServerUrl,
            label: { content: label.content, recipientEnvelope: null }, connectionDescriptor,
            createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_000_000, preferred: false }));
        } else response.writeHead(404).end();
      });
      async function listen(server: ReturnType<typeof createHttpServer>) {
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Fixture did not bind');
        return `http://127.0.0.1:${address.port}`;
      }
      const [focusUrl, issuerUrl] = await Promise.all([listen(focusServer), listen(issuerServer)]);
      try {
        const token = 'fixture-kept-home';
        await writeCredentialsTokenOnlyForServerId(profileId, { token });
        await observeServerProfileHomeConnection({ profileId, serverUrl: saved, token });
        const focus = await addServerProfile({ name: 'Focused Home', serverUrl: focusUrl, webappUrl: focusUrl, use: true });
        await writeCredentialsTokenOnlyForServerId(focus.id, { token: 'fixture-focus-home' });
        reloadConfiguration();
        const session = createCliAccountServiceSessionOwner({ happyHomeDir: homeDir });
        const service = await session.selectService({ endpoint: issuerUrl, serverIdentityId: issuerIdentity,
          canonicalServerUrl: issuerUrl,
          advertisedMethods: { keyLoginAvailable: true, oauthProviderIds: [], preferredProvisionProviderId: null } });
        await session.replaceCredential({ service, credential: { token: 'fixture-service' } });

        const before = requests.length;
        async function run(...args: string[]) {
          output.logs.length = 0;
          try {
            await dispatchCli({ args, rawArgv: args, terminalRuntime: null });
          } finally {
            environment.restore();
            reloadConfiguration();
          }
        }
        if (scenario === 'stale descriptor') publishSavedEndpoint();
        if (scenario === 'different Home') answerSavedAs('srv_different_home');
        if (scenario === 'redirected discovery') redirectSavedRead('/v1/features');
        if (scenario === 'redirected write') redirectSavedRead(directoryLinkPath);
        const refusal = scenario === 'different Home' ? 'identity_mismatch'
          : scenario === 'managed policy' ? 'organization_policy_locked'
          : scenario === 'redirected discovery' || scenario === 'redirected write' ? 'credential_request_redirect_refused'
          : null;
        const gatewayConnectionsBefore = countGatewayConnections();
        if (refusal) {
          // Explicit --home goes through the command owner rather than the prefix selector.
          for (const command of ['link-account', 'unlink-account']) {
            if (scenario === 'managed policy') {
              Object.defineProperty(configuration, 'organizationPolicy', { value: parseOrganizationPolicyV1(JSON.stringify({
                schemaVersion: 1, organization: 'Example', home: { url: focusUrl, locked: true },
              })) });
            }
            await run('home', command, '--home', profileId, '--json');
            expect.soft(JSON.parse(output.logs.join('\n'))).toMatchObject({ ok: false, error: { code: refusal } });
          }
          expect.soft(publishedRevisions).toEqual([]);
          expect.soft(countGatewayConnections()).toBe(gatewayConnectionsBefore);
          expect.soft(focusRequests).toEqual([]);
          const observed = requests.slice(before);
          expect.soft(observed.every(request => request.route === 'saved' && !request.presentedClientCertificate)).toBe(true);
          if (scenario === 'managed policy') expect.soft(observed).toEqual([]);
          if (scenario !== 'redirected write') expect.soft(observed.some(request => request.authenticated)).toBe(false);
          else expect.soft(observed.filter(request => request.path === directoryLinkPath).map(request => request.method)).toEqual(['PUT', 'DELETE']);
          return;
        }
        if (admitSavedAddress) await run('--server', profileId, 'home', 'pair-device', '--copy-link');
        await run('--server-url', saved, 'home', 'link-account');
        expect.soft(output.logs.join('\n')).toContain('This Home is now available on your other devices.');
        await run('--server', profileId, 'home', 'unlink-account');
        expect.soft(output.logs.join('\n')).toContain('Stopped future account-based sign-in for this Home.');
        expect.soft(requests.slice(before)).toEqual(expect.arrayContaining([
          expect.objectContaining({ route: 'saved', path: directoryLinkPath, method: 'PUT', authenticated: true }),
          expect.objectContaining({ route: 'saved', path: directoryLinkPath, method: 'DELETE', authenticated: true }),
        ]));
        expect.soft(countGatewayConnections()).toBe(gatewayConnectionsBefore);
        expect.soft(requests.slice(before).every(request => request.route === 'saved' && !request.presentedClientCertificate)).toBe(true);
        expect.soft(publishedRevisions).toEqual([scenario === 'stale descriptor' ? 2 : 1]);
        expect.soft((await getServerProfile(profileId)).homeConnectionDescriptor?.revision)
          .toBe(scenario === 'stale descriptor' ? 2 : 1);
        expect.soft(requests.slice(before).some(request => request.path === '/v1/auth/pairing/start')).toBe(admitSavedAddress);
        expect.soft(focusRequests).toEqual([]);
        expect((await getActiveServerProfile()).id).toBe(focus.id);

        const beforeExplicit = requests.length;
        await run('home', 'unlink-account', '--home', profileId);
        expect.soft(requests.slice(beforeExplicit)).toEqual(expect.arrayContaining([
          expect.objectContaining({ route: 'saved', path: directoryLinkPath, method: 'DELETE', authenticated: true }),
        ]));
        await run('home', 'pair-device', '--copy-link');
        expect(focusRequests).toContain('/v1/features/authenticated');
        expect((await getActiveServerProfile()).id).toBe(focus.id);
      } finally {
        Object.defineProperty(configuration, 'organizationPolicy', { value: previousPolicy });
        await Promise.all([focusServer, issuerServer].map(server => new Promise<void>(resolve => server.close(() => resolve()))));
      }
    }, { keptAddressOrder: 'add then observe', declineAnnouncedAddress: true, admitSavedAddress });
  });

  it('refuses stdin approval at a public-only kept address and names its gateway', async () => {
    await withCertificateHome(async ({ saved, announced, profileId, output, requests, countGatewayConnections }) => {
      const token = 'fixture-kept-home';
      await writeCredentialsTokenOnlyForServerId(profileId, { token });
      const { profile } = await observeServerProfileHomeConnection({ profileId, serverUrl: saved, token });
      reloadConfiguration();
      const home = profile.homeConnectionDescriptor;
      if (!home) throw new Error('Missing fixture Home descriptor');
      const { invite } = await createHomeQrReverseInviteV2({ home, nowMs: Date.now() });
      const payload = encodeHomeQrInviteV2Payload(invite);
      const stdin = new PassThrough();
      const input = vi.spyOn(process, 'stdin', 'get').mockReturnValue(stdin as unknown as typeof process.stdin);
      const exit = vi.spyOn(process, 'exit').mockImplementation(code => { throw Object.assign(new Error('CLI exited'), { code }); });
      stdin.end(`happier:///pair?v=2&payload=${encodeURIComponent(payload)}\n`);
      const before = requests.length;
      const connectionsBefore = countGatewayConnections();
      output.logs.length = 0;
      try {
        const args = ['auth', 'approve', '--request-json-stdin', '--confirm', '--json'];
        await expect(handleAuthCliCommand({ args, rawArgv: args, terminalRuntime: null }))
          .rejects.toMatchObject({ code: 1 });
        expect(requests.slice(before).some(request => request.authenticated)).toBe(false);
        expect(countGatewayConnections()).toBe(connectionsBefore);
        expect(JSON.parse(output.logs.join('\n'))).toMatchObject({
          success: false,
          error: {
            code: 'HOME_CREDENTIAL_DESTINATION_UNVERIFIED',
            gatewayUrl: announced,
            message: expect.stringContaining(announced),
          },
        });
      } finally {
        input.mockRestore();
        exit.mockRestore();
      }
    }, { keptAddressOrder: 'add then observe', declineAnnouncedAddress: true });
  });

  it.each(['public-only', 'admitted'] as const)('reports the %s kept address outcome through the SSH pairing task stream', async route => {
    await withCertificateHome(async ({ saved, announced, profileId, output, requests, countGatewayConnections }) => {
      const token = 'fixture-kept-home';
      await writeCredentialsTokenOnlyForServerId(profileId, { token });
      await observeServerProfileHomeConnection({ profileId, serverUrl: saved, token });
      reloadConfiguration();
      const before = requests.length;
      const connectionsBefore = countGatewayConnections();
      output.logs.length = 0;

      await handleHomeCommand(['pair-device', '--system-task-stream']);
      expect(output.logs).toHaveLength(1);
      const event = parseCliDirectHomeQrTaskStreamEvent(output.logs[0]!, Date.now(), certificateHomeIdentity);
      expect(event?.kind).toBe('home_pair_device.result');
      if (event?.kind !== 'home_pair_device.result') throw new Error('Missing pairing task result');
      const reads = requests.slice(before);
      expect(countGatewayConnections()).toBe(connectionsBefore);
      if (route === 'admitted') {
        expect(event.result).toEqual({ kind: 'failed', status: 409 });
        expect(reads).toContainEqual({
          route: 'saved', path: '/v1/auth/pairing/start', presentedClientCertificate: false, authenticated: true,
        });
      } else {
        expect(reads.some(request => request.authenticated)).toBe(false);
        expect(event.result).toEqual({
          kind: 'carrier_failed', reason: 'fail_closed', carrierFailure: { attemptedCarrier: 'none', reason: 'unknown' },
          gatewayUrl: announced,
        });
        if (event.result.kind !== 'carrier_failed') throw new Error('Missing carrier refusal');
        expect(describeCliHomeQrAcquisitionFailure(event.result)).toContain(announced);
      }
    }, { keptAddressOrder: 'add then observe', declineAnnouncedAddress: true, admitSavedAddress: route === 'admitted' });
  });

  it.each([false, true])('creates and resumes at an admitted kept address (status redirect: %s)', async redirect => {
    await withCertificateHome(async ({ saved, profileId, output, requests, countGatewayConnections, redirectSavedRead }) => {
      await observeServerProfileHomeConnection({ profileId, serverUrl: saved, token: 'fixture-kept-home' });
      reloadConfiguration();
      output.logs.length = 0;
      const before = requests.length;
      const connectionsBefore = countGatewayConnections();
      await handleAuthRequest(['--json']);
      const { publicKey } = JSON.parse(output.logs.join('\n'));
      expect(typeof publicKey).toBe('string');
      reloadConfiguration();
      if (redirect) redirectSavedRead('/v1/auth/request/status');
      const wait = handleAuthWait(['--json', '--public-key', publicKey]);
      if (redirect) await expect.soft(wait).rejects.toMatchObject({ code: 'credential_request_redirect_refused', status: 302 });
      else await expect(wait).rejects.toMatchObject({ code: 'AUTH_REQUEST_DECLINED' });

      const enrollmentRequests = requests.slice(before).filter(request => request.path?.startsWith('/v1/auth/request'));
      expect(enrollmentRequests.map(({ route, path }) => [route, path?.split('?')[0]])).toEqual([
        ['saved', '/v1/auth/request'], ['saved', '/v1/auth/request/status'],
      ]);
      expect(countGatewayConnections()).toBe(connectionsBefore);
    }, { keptAddressOrder: 'add then observe', declineAnnouncedAddress: true, admitSavedAddress: true });
  });
});

it.skipIf(process.platform === 'win32')('accepts a newcomer certificate confirmation after the real sign-in menu', async () => {
  await withCertificateHome(async ({ caCertificatePath, homeDir, profileId }) => {
    const driver = String.raw`
import errno, fcntl, os, pty, select, signal, struct, sys, termios, time

pid, terminal = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 100, 0, 0))
    os.execv(sys.argv[1], sys.argv[1:])

seen = b''
questions = [(b'Esc cancels.', b'3'),
             (b'New here? This makes an Account without end-to-end encryption. [y/N]? ', b'y\r')]
deadline = time.monotonic() + 40
try:
    while time.monotonic() < deadline:
        if not select.select([terminal], [], [], max(0, deadline - time.monotonic()))[0]:
            break
        try:
            seen += os.read(terminal, 2048)
        except OSError as error:
            if error.errno != errno.EIO:
                raise
            break
        if questions and questions[0][0] in seen:
            _, answer = questions.pop(0)
            assert os.write(terminal, answer) == len(answer)
            if not questions:
                deadline = time.monotonic() + 8
    print({2: 'no menu', 1: 'no question', 0: 'answer sent'}[len(questions)])
finally:
    os.close(terminal)
    if os.waitpid(pid, os.WNOHANG)[0] == 0:
        os.kill(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
`;
    const { stdout } = await promisify(execFile)('python3', [
      '-c', driver, process.execPath, '--conditions=happier-source',
      '--import', '../../packages/cli-common/registerSourceRuntime.mjs',
      'src/index.ts', 'auth', 'login', '--no-daemon-start',
    ], {
      cwd: fileURLToPath(new URL('../../../', import.meta.url)),
      env: {
        PATH: process.env.PATH, HOME: homeDir, HAPPIER_HOME_DIR: homeDir, HAPPIER_NO_BROWSER_OPEN: '1',
        NO_PROXY: '127.0.0.1', TERM: 'xterm-256color', NODE_EXTRA_CA_CERTS: caCertificatePath,
        NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE,
      },
    });
    expect(stdout.trim()).toBe('answer sent');
    const credential = await readStoredCredentialCustodyForServerId(profileId);
    expect(credential?.token === acceptedCertificateToken).toBe(true);
  }, { keptAddressOrder: 'observe then set', acceptAnnouncedCertificate: true, requirePlainProvision: true });
}, 60_000);
