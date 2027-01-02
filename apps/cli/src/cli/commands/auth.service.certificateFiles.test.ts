import { randomBytes } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { createKeyChallengeProofSigningInputV3, KeyChallengeV2AuthRequestSchema } from '@happier-dev/protocol/auth/keyChallenge';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { DEFAULT_AUTH_CAPABILITIES } from '@happier-dev/protocol/features';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { enrollAccountFromRecoverySecretV1, type AccountPqEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { once } from 'node:events';
import { copyFile, readFile, unlink } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { getCACertificates, setDefaultCACertificates, type TLSSocket } from 'node:tls';
import { createHomeCredentialDestinationDigestV1 } from '@happier-dev/protocol';
import { fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import {
  ACCOUNT_DIRECTORY_MAX_HOME_LOGIN_CREDENTIAL_PLAINTEXT_BYTES,
  AccountDirectoryHomePutRequestV1Schema,
  type AccountDirectoryHomeEntryV1,
  buildAccountDirectoryHomeLoginAssertionHttpPathV1,
  getHomeLoginAdmissionId,
  HomeLoginAssertionV1Schema,
  AccountDirectoryLinkPutRequestV1Schema,
  buildAccountDirectoryHomeHttpPathV1,
  buildAccountDirectoryLinkHttpPathV1,
} from '@happier-dev/protocol/auth/accountDirectory';
import { readHomeEnrollmentTokenRecipient } from '@happier-dev/protocol/crypto/homeEnrollmentTokenRecipient';
import { sealHomeEnrollmentTokenOther } from '@happier-dev/protocol/crypto/homeEnrollmentTokenOther';
import { ACCOUNT_DIRECTORY_PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, ACCOUNT_DIRECTORY_PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1, ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import { resolveInstalledOrganizationPolicy } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { expect, it, vi } from 'vitest';

import { runCliAccountServiceSetupEntry } from '@/auth/accountService/cliAccountServiceSetupEntry';
import { createCliAccountServiceSessionOwner } from '@/auth/accountService/cliAccountServiceSession';
import { linkCliHomeToAccountService, unlinkCliHomeFromAccountService } from '@/auth/accountService/linkCliHomeToAccountService';
import { configuration, reloadConfiguration } from '@/configuration';
import { readStoredCredentialCustodyForServerId, writeStoredCredentialsForServerId } from '@/persistence';
import { addServerProfile, adoptServerProfileHomeConnectionDescriptor, getActiveServerProfile, listServerProfiles, removeServerProfile } from '@/server/serverProfiles';
import { runWithServerProfileSelection } from '@/server/serverSelection';
import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { HOME_CARRIER_ADMISSION_HEADER, openHomeCarrierAdmission } from '@/utils/proxy/homeCarrierAdmission';
import { createAccountServiceTransportFetch, fetchWithConfiguredHomeTransport } from '@/utils/proxy/resolveHomeTransportForUrl';
import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { handleAuthServiceCommand } from './auth/service';
import { handleHomeCliCommand } from './home';

const serverIdentityId = 'srv_directory_certificate';
const homeServerIdentityId = 'srv_linked_certificate_home';
const advertisedMethods = { keyLoginAvailable: false, oauthProviderIds: [], preferredProvisionProviderId: null };
const homeLinkPath = buildAccountDirectoryLinkHttpPathV1(serverIdentityId);
const directoryHomePath = buildAccountDirectoryHomeHttpPathV1(homeServerIdentityId);
const fixtureAccess = (sub: string) => `fixture.${Buffer.from(JSON.stringify({ sub, exp: 1 })).toString('base64url')}.fixture`;
const access = fixtureAccess('account-fixture');
const otherAccountAccess = fixtureAccess('different-account');

async function createDirectoryRecipient(recoverySecret: Uint8Array, directorySigningKey: Uint8Array) {
  const accountId = 'account-fixture';
  const ed25519Pk = encodeBase64(directorySigningKey, 'base64url');
  const facts = { homeId: serverIdentityId, accountId, ed25519Pk, predecessorInstallations: [] };
  let enrollment: AccountPqEnrollmentV1 | undefined;
  await enrollAccountFromRecoverySecretV1({
    ...facts, recoverySecret, randomBytes: bytes => new Uint8Array(bytes).fill(42), credentialIsCurrent: async () => true,
    mutate: async request => {
      if (request.operation === 'prepare_pq_enrollment') return { status: 'ready', ...facts };
      const { mlDsa65Pk, xWingDraft11Pk, incumbentSignature, possessionSignature } = request;
      enrollment = { binding: { v: 1, ...facts, mlDsa65Pk, xWingDraft11Pk }, incumbentSignature, possessionSignature };
      return { status: 'enrolled', enrollment };
    },
  });
  if (!enrollment) throw new Error('Missing fixture Account enrollment');
  return {
    account: { kind: 'account', accountId, firstName: null, lastName: null, username: null, avatarUrl: null },
    readiness: { status: 'unavailable', reason: 'encryption_setup_required' },
    envelopeStatus: 'missing', signedXWingRecipient: enrollment, recipientEd25519Pk: ed25519Pk,
  };
}

async function withCertificateGateway(
  options: { listedHomeLabel?: NonNullable<AccountDirectoryHomeEntryV1['label']>; recoverySecret?: Uint8Array; keyLoginAvailable?: boolean; preferredMountedHome?: () => string; otherHomeRevision?: number; initiallyActive?: boolean; mount?: string; replacementService?: boolean; action?: 'login' | 'provision'; failure?: 'missing' | 'expired' | 'unreadable' | 'untrusted'; removeAfter?: string; resetBootstrap?: boolean; refuse?: (path: string) => { status: number; body?: string } | undefined; admitHomeRequest?: (header: string | string[] | undefined) => boolean },
  run: (input: { origin: string; homeDir: string; otherOrigin: string; replacementOrigin: string; replacementCalls: string[]; otherRequests: boolean[]; homeLinks: unknown[]; calls: { path: string; body: unknown }[]; tlsFailures: () => number }) => Promise<void>,
) {
  const directorySigningKey = options.recoverySecret && tweetnacl.sign.keyPair.fromSeed(options.recoverySecret).publicKey;
  const keyLoginAvailable = options.keyLoginAvailable ?? Boolean(directorySigningKey);
  const keyChallenges = new Map<string, { expectedAccountId?: string }>();
  const recipient = options.recoverySecret && directorySigningKey
    ? await createDirectoryRecipient(options.recoverySecret, directorySigningKey)
    : null;
  const [server, client, unrelatedClient] = await Promise.all([
    createEphemeralTlsServerFixture(),
    createEphemeralTlsServerFixture({ usage: 'client' }),
    createEphemeralTlsServerFixture({ usage: 'client' }),
  ]);
  const [cert, key, serverCA, clientCA] = await Promise.all([
    readFile(server.leafCertificatePath), readFile(server.privateKeyPath), readFile(server.caCertificatePath, 'utf8'),
    readFile((options.failure === 'untrusted' ? unrelatedClient : client).caCertificatePath),
  ]);
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
    'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'NO_PROXY', 'no_proxy']);
  const trust = getCACertificates('default');
  const exitCode = process.exitCode;
  const calls: { path: string; body: unknown }[] = [];
  let failures = 0;
  let origin = '';
  let otherOrigin = '';
  let replacementOrigin = '';
  const replacementCalls: string[] = [];
  let savedKeyPath = '';
  const otherRequests: boolean[] = [];
  const homeLinks: unknown[] = [];
  const mountedHomeDescriptor = (address: string, identity: string) => ({
    v: 1 as const, homeServerIdentityId: identity, canonicalServerUrl: address,
    revision: identity === homeServerIdentityId ? options.otherHomeRevision ?? 1 : 1,
    endpoints: [{ kind: 'https' as const, url: address }],
  });
  const replyMountedHome = async (
    path: string, body: unknown, address: string, identity: string, request: IncomingMessage, response: ServerResponse,
  ) => {
    const json = (payload: unknown) => response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(payload));
    const descriptor = mountedHomeDescriptor(address, identity);
    const homeAccess = `fixture.${Buffer.from(JSON.stringify({
      sub: 'account-fixture', iss: identity,
      provenance: { v: 1, kind: 'account', authority: 'present_user' },
    })).toString('base64url')}.fixture`;
    if (path === '/v1/features' || path === '/v1/features/authenticated') {
      return json({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: identity },
        server: { canonicalServerUrl: address } }, homeConnectionDescriptor: descriptor });
    }
    if (path === '/v1/auth/home-login') {
      const assertion = HomeLoginAssertionV1Schema.parse((body as { assertion: unknown }).assertion);
      const recipient = readHomeEnrollmentTokenRecipient(assertion.clientBoxPublicKeyBase64);
      if (!recipient) throw new Error('Invalid requester key');
      const now = Date.now();
      const sealed = await sealHomeEnrollmentTokenOther({
        purpose: 'home-directory-approval',
        admission: { homeId: identity, accountId: 'account-fixture', admissionId: getHomeLoginAdmissionId(assertion) },
        plaintext: new TextEncoder().encode(JSON.stringify({ token: homeAccess })),
        maxPlaintextBytes: ACCOUNT_DIRECTORY_MAX_HOME_LOGIN_CREDENTIAL_PLAINTEXT_BYTES,
        recipientPublicKey: recipient.publicKey,
        randomBytes,
      });
      return json({ v: 1, homeServerIdentityId: identity, homeAccountId: 'account-fixture',
        sealedHomeTokenBase64Url: encodeBase64(sealed, 'base64url'), issuedAtMs: now, expiresAtMs: now + 30_000 });
    }
    if (path === '/probe') return response.writeHead(204).end();
    if (request.headers.authorization !== `Bearer ${homeAccess}`) return response.writeHead(403).end();
    if (path === '/v1/account/profile?projection=self') return json({ id: 'account-fixture' });
    if (path === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 1 });
    if (path === homeLinkPath && request.method === 'PUT') {
      const { relink: _relink, ...link } = AccountDirectoryLinkPutRequestV1Schema.parse(body);
      homeLinks.push(link);
      return json(link);
    }
    if (path === homeLinkPath && request.method === 'DELETE') {
      return json({ v: 1, deleted: true, issuerServerIdentityId: serverIdentityId });
    }
    if (path === '/v1/machines' && request.method === 'POST') {
      const { id, metadata, dataEncryptionKey } = body as Record<string, unknown>;
      return json({ machine: { id, metadata, dataEncryptionKey, daemonState: null, active: false,
        createdAt: 1, updatedAt: 1, metadataVersion: 1, daemonStateVersion: 0 } });
    }
    return response.writeHead(404).end();
  };
  const other = createServer({ cert, key, ca: clientCA, requestCert: true, rejectUnauthorized: false }, async (request, response) => {
    otherRequests.push(Object.keys((request.socket as TLSSocket).getPeerCertificate()).length > 0);
    const json = (payload: unknown) => response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(payload));
    if (request.url === '/to-service') return response.writeHead(302, { location: `${origin}/probe` }).end();
    if (request.url === '/carrier') {
      return response.writeHead(options.admitHomeRequest?.(request.headers[HOME_CARRIER_ADMISSION_HEADER]) ? 204 : 403).end();
    }
    if (request.url === '/v1/features') {
      return json({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeServerIdentityId },
        server: { canonicalServerUrl: otherOrigin } } });
    }
    if (request.url === homeLinkPath && request.method === 'DELETE') {
      if (request.headers.authorization !== 'Bearer fixture-home') return response.writeHead(403).end();
      return json({ v: 1, deleted: true, issuerServerIdentityId: serverIdentityId });
    }
    if (request.url === homeLinkPath && request.method === 'PUT') {
      if (request.headers.authorization !== 'Bearer fixture-home') return response.writeHead(403).end();
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const { relink: _relink, ...link } = AccountDirectoryLinkPutRequestV1Schema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      homeLinks.push(link);
      if (options.removeAfter === homeLinkPath) await unlink(savedKeyPath);
      return json(link);
    }
    return response.writeHead(204).end();
  });
  const serveAccountService = async (request: IncomingMessage, response: ServerResponse, replacement: boolean) => {
    const requestPath = request.url ?? '';
    if (options.preferredMountedHome && requestPath.startsWith('/other/')) {
      otherRequests.push(Object.keys((request.socket as TLSSocket).getPeerCertificate()).length > 0);
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown : null;
      const refusal = options.refuse?.(requestPath);
      if (refusal) return response.writeHead(refusal.status, { 'Content-Type': 'application/json' }).end(refusal.body);
      return replyMountedHome(requestPath.slice('/other'.length), body, otherOrigin, homeServerIdentityId, request, response);
    }
    const mount = replacement ? '' : (options.mount ?? '');
    if (!requestPath.startsWith(`${mount}/`)) return response.writeHead(404).end();
    const path = requestPath.slice(mount.length);
    const serviceIdentity = replacement ? 'srv_directory_replacement' : serverIdentityId;
    const serviceEndpoint = replacement ? replacementOrigin : origin;
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown : null;
    if (replacement) replacementCalls.push(path);
    else calls.push({ path, body });
    if (path === options.removeAfter) await unlink(savedKeyPath);
    const json = (payload: unknown) => response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(payload));
    if (!(request.socket as TLSSocket).authorized) return response.writeHead(403).end();
    const refusal = options.refuse?.(path);
    if (refusal) {
      return response.writeHead(refusal.status, { 'Content-Type': 'application/json' }).end(refusal.body);
    }
    if (options.preferredMountedHome && [serverIdentityId, homeServerIdentityId].some(identity =>
      path === buildAccountDirectoryHomeLoginAssertionHttpPathV1(identity))) {
      const identity = path === buildAccountDirectoryHomeLoginAssertionHttpPathV1(serverIdentityId) ? serverIdentityId : homeServerIdentityId;
      const descriptor = mountedHomeDescriptor(identity === serverIdentityId ? origin : otherOrigin, identity);
      const { clientBoxPublicKeyBase64 } = body as { clientBoxPublicKeyBase64: string };
      const now = Date.now();
      return json({ v: 1, purpose: 'happier.home-login', issuerServerIdentityId: serverIdentityId,
        issuerSubjectId: 'account-fixture', audienceHomeServerIdentityId: identity,
        credentialDestinationDigestBase64Url: createHomeCredentialDestinationDigestV1(descriptor),
        clientBoxPublicKeyBase64, issuedAtMs: now, expiresAtMs: now + 120_000,
        keyId: 'a'.repeat(64), signatureBase64Url: 'A'.repeat(4412) });
    }
    const challenge = {
      challengeId: `directory_certificate_recovery_${keyChallenges.size}`, nonce: 'bm9uY2U',
      audience: { origin: new URL(serviceEndpoint).origin, serverIdentityId: serviceIdentity },
      issuedAt: new Date(0).toISOString(), expiresAt: new Date(60_000).toISOString(),
    };
    switch (path) {
      case '/redirect': return response.writeHead(307, { location: otherOrigin }).end();
      case '/same-origin-307': return response.writeHead(307, { location: '/same-origin-308' }).end();
      case '/same-origin-308': return response.writeHead(308, { location: '/probe' }).end();
      case '/probe': return response.writeHead(204).end();
      case '/v1/features':
        return json({ accountServicePresentation: { v: 1, displayName: 'Certificate Directory' }, features: {}, capabilities: {
          ...CURRENT_HOME_CAPABILITIES,
          ...(options.keyLoginAvailable !== undefined ? { auth: { ...DEFAULT_AUTH_CAPABILITIES, methods: [
            { id: 'key_challenge', actions: [{ id: 'login', mode: 'keyed', enabled: keyLoginAvailable }] },
          ] } } : {}),
          serverIdentity: { serverIdentityId: serviceIdentity },
          server: { canonicalServerUrl: serviceEndpoint },
          accountDirectory: { version: 1, homeDirectory: true, homeEnrollment: true, deviceApproval: true,
            homeLoginAssertion: { keyId: 'a'.repeat(64), publicKeyBase64Url: 'A'.repeat(2603) } },
        }, ...(options.preferredMountedHome ? {
          homeConnectionDescriptor: mountedHomeDescriptor(origin, serverIdentityId),
        } : {}) });
      case '/v1/auth/entry': {
        const tuple = { methodId: 'mtls', action: options.action ?? 'login', mode: 'keyless' };
        return json({ v: 1, scope: { kind: 'home' }, state: 'ready', autoRedirect: tuple,
          actions: [
            { ...tuple, kind: 'authenticate', origin: 'home', presentation: { displayName: 'Certificate' } },
            ...(keyLoginAvailable ? [{ methodId: 'key_challenge', action: 'login', mode: 'keyed',
              kind: 'authenticate', origin: 'home', presentation: { displayName: 'Account key' } }] : []),
          ] });
      }
      case '/v1/auth/mtls': return json({ success: true, token: access });
      case '/v1/auth/account-directory/challenge':
        keyChallenges.set(challenge.challengeId, { expectedAccountId: (body as { expectedAccountId?: string }).expectedAccountId });
        return json(challenge);
      case '/v1/auth/account-directory': {
        const proof = KeyChallengeV2AuthRequestSchema.parse(body);
        const accountId = directorySigningKey && proof.publicKey === encodeBase64(directorySigningKey)
          ? 'account-fixture' : 'different-account';
        const issued = keyChallenges.get(proof.challengeId);
        const locator = decodeBase64(proof.publicKey);
        if (proof.proofSuite !== 'ed25519' || !issued || issued.expectedAccountId !== proof.expectedAccountId
          || (issued.expectedAccountId && issued.expectedAccountId !== accountId) || !tweetnacl.sign.detached.verify(
          createKeyChallengeProofSigningInputV3({
            proofSuite: proof.proofSuite, purpose: 'account_directory', credentialKind: 'account_directory', locator,
            challenge: { ...challenge, challengeId: proof.challengeId, expectedAccountId: issued.expectedAccountId, requireExistingAccount: true },
          }),
          decodeBase64(proof.signature), locator,
        )) return response.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Invalid signature' }));
        return json({ token: accountId === 'account-fixture' ? access : otherAccountAccess });
      }
      case ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1:
        if (options.resetBootstrap) return request.socket.destroy();
        return json({ token: access, refreshCredential: 'fixture-refresh' });
      case ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1: return json({ token: access, refreshCredential: 'fixture-refresh' });
      case '/v1/account-directory/me': return json({ v: 1,
        accountId: request.headers.authorization === `Bearer ${otherAccountAccess}` ? 'different-account' : 'account-fixture',
        encryptionMode: directorySigningKey ? 'e2ee' : 'plain',
        displayName: null, avatar: null, linkedAuthenticationMethods: [] });
      case '/v1/account-directory/homes': {
        const preferred = options.preferredMountedHome?.();
        const descriptors = preferred ? [mountedHomeDescriptor(origin, serverIdentityId), mountedHomeDescriptor(otherOrigin, homeServerIdentityId)]
          : options.listedHomeLabel ? [mountedHomeDescriptor(otherOrigin, homeServerIdentityId)] : [];
        const homes = descriptors
          .map(connectionDescriptor => ({
            v: 1, homeServerIdentityId: connectionDescriptor.homeServerIdentityId,
            canonicalServerUrl: connectionDescriptor.canonicalServerUrl, connectionDescriptor,
            label: options.listedHomeLabel ?? null, preferred: connectionDescriptor.homeServerIdentityId === preferred, createdAtMs: 1, updatedAtMs: 1,
          }));
        return json({ v: 1, homes, preferredHomeServerIdentityId: preferred ?? null });
      }
      case ACCOUNT_DIRECTORY_PRIVATE_LABEL_RECIPIENT_CENSUS_PATH:
        if (request.headers.authorization !== `Bearer ${access}`) return response.writeHead(403).end();
        return json({ contentEncryptionMode: 'plain', recipients: [] });
      case ACCOUNT_DIRECTORY_PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH:
        if (request.headers.authorization !== `Bearer ${access}`) return response.writeHead(403).end();
        return json({ contentEncryptionMode: 'e2ee', recipients: recipient ? [recipient] : [] });
      case directoryHomePath:
      case buildAccountDirectoryHomeHttpPathV1(serverIdentityId): {
        if (request.headers.authorization !== `Bearer ${access}`) return response.writeHead(403).end();
        const { connectionDescriptor, label } = AccountDirectoryHomePutRequestV1Schema.parse(body);
        return json({ v: 1, homeServerIdentityId: connectionDescriptor.homeServerIdentityId, canonicalServerUrl: connectionDescriptor.canonicalServerUrl, connectionDescriptor,
          label: { content: label.content, recipientEnvelope: label.recipients[0]?.envelope ?? null }, preferred: false, createdAtMs: 1, updatedAtMs: 1 });
      }
      default: return options.preferredMountedHome
        ? replyMountedHome(path, body, origin, serverIdentityId, request, response)
        : response.writeHead(404).end();
    }
  };
  const mutualTls = { cert, key, ca: clientCA, requestCert: true, rejectUnauthorized: true };
  const gateway = createServer({ ...mutualTls, rejectUnauthorized: !options.preferredMountedHome }, (request, response) => serveAccountService(request, response, false));
  const replacementGateway = options.replacementService
    ? createServer(mutualTls, (request, response) => serveAccountService(request, response, true))
    : null;
  const listeners = replacementGateway ? [gateway, other, replacementGateway] : [gateway, other];
  gateway.on('tlsClientError', () => { failures += 1; });
  try {
    await Promise.all(listeners.map(listener => {
      listener.listen(0, '127.0.0.1');
      return once(listener, 'listening');
    }));
    if (replacementGateway) replacementOrigin = `https://127.0.0.1:${(replacementGateway.address() as AddressInfo).port}`;
    otherOrigin = `https://127.0.0.1:${(other.address() as AddressInfo).port}`;
    origin = `https://127.0.0.1:${(gateway.address() as AddressInfo).port}${options.mount ?? ''}`;
    if (options.preferredMountedHome) otherOrigin = `${new URL(origin).origin}/other`;
    setDefaultCACertificates([...trust, serverCA]);
    await withTempDir('happier-directory-certificate-files-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined,
        NO_PROXY: '127.0.0.1', no_proxy: undefined });
      reloadConfiguration();
      const certificatePath = options.failure === 'missing' ? join(homeDir, 'missing.pem')
        : options.failure === 'unreadable' ? homeDir : client.leafCertificatePath;
      savedKeyPath = join(homeDir, 'client-key.pem');
      await copyFile(client.privateKeyPath, savedKeyPath);
      await addServerProfile({ name: 'Certificate Home', serverUrl: origin, webappUrl: origin, use: options.initiallyActive ?? true,
        clientCertificate: { origin: new URL(origin).origin, certificatePath, keyPath: savedKeyPath } });
      if (replacementOrigin) {
        await addServerProfile({ name: 'Replacement Service', serverUrl: replacementOrigin, webappUrl: replacementOrigin, use: false,
          clientCertificate: { origin: replacementOrigin, certificatePath, keyPath: savedKeyPath } });
      }
      reloadConfiguration();
      if (options.failure === 'expired') vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * 24 * 60 * 60 * 1_000);
      await run({ origin, homeDir, otherOrigin, replacementOrigin, replacementCalls, otherRequests, homeLinks, calls, tlsFailures: () => failures });
    });
  } finally {
    vi.restoreAllMocks();
    process.exitCode = exitCode;
    setDefaultCACertificates(trust);
    env.restore();
    reloadConfiguration();
    await Promise.all(listeners.map(listener =>
      new Promise<void>(resolve => { listener.close(() => resolve()); listener.closeAllConnections(); })));
    await Promise.all([server, client, unrelatedClient].map(fixture => fixture.cleanup()));
  }
}

it('keeps the proven service Home certificate through directory setup and later commands', async () => {
  let preferred = serverIdentityId;
  await withCertificateGateway({ mount: '/service', initiallyActive: false, preferredMountedHome: () => preferred },
    async ({ origin, otherOrigin, otherRequests, calls }) => {
      const saved = (await listServerProfiles()).find(profile => profile.serverUrl === origin);
      if (!saved?.clientCertificate) throw new Error('Expected the saved certificate profile');
      await handleAuthServiceCommand(['use', origin], undefined, {
        isInteractiveTerminal: () => true, promptInput: async () => '',
      });
      expect(process.exitCode).toBeUndefined();
      const { handleSetupCommand } = await import('./setup');
      const setupThroughDirectory = async () => {
        reloadConfiguration();
        await handleSetupCommand(['--skip-daemon', '--skip-providers'], {
          readCredentialsFn: async () => null,
          isInteractiveTerminalFn: () => true,
          listInstalledAgentIdsFn: async () => [],
          promptInputFn: async prompt => prompt.includes('How would you like to set up this computer?') ? 'f' : 'x',
        });
      };
      await setupThroughDirectory();
      const profiles = await listServerProfiles();
      expect(profiles.filter(profile => profile.serverUrl === origin).map(profile => profile.id)).toEqual([saved.id]);
      expect(process.exitCode).toBeUndefined();
      expect(profiles.filter(profile => profile.serverUrl === origin)).toEqual([
        expect.objectContaining({ id: saved.id, clientCertificate: saved.clientCertificate,
          homeConnectionDescriptor: expect.objectContaining({ homeServerIdentityId: serverIdentityId }) }),
      ]);
      expect(calls.map(call => call.path)).toEqual(expect.arrayContaining([
        '/v1/auth/home-login', '/v1/features/authenticated', '/v1/account/encryption', '/v1/machines',
      ]));
      const other = profiles.find(profile => profile.serverUrl === otherOrigin);
      if (!other) throw new Error('Expected the other directory Home');
      expect(other.clientCertificate).toBeUndefined();
      const probe = (id: string, url: string) => runWithServerProfileSelection(id, async () =>
        (await fetchWithConfiguredHomeTransport(`${url}/probe`)).status);
      await expect(probe(saved.id, origin)).resolves.toBe(204);
      await expect(probe(other.id, otherOrigin)).resolves.toBe(204);

      await setupThroughDirectory();
      expect(process.exitCode).toBeUndefined();
      expect((await getActiveServerProfile()).id).toBe(saved.id);
      expect((await listServerProfiles()).filter(profile => profile.serverUrl === origin)).toHaveLength(1);
      await expect(linkCliHomeToAccountService({ homeServerIdentityId: serverIdentityId, relink: false }))
        .resolves.toMatchObject({ kind: 'linked' });
      await expect(unlinkCliHomeFromAccountService({ homeServerIdentityId: serverIdentityId }))
        .resolves.toMatchObject({ kind: 'unlinked' });

      preferred = homeServerIdentityId;
      await setupThroughDirectory();
      expect(process.exitCode).toBeUndefined();
      expect((await getActiveServerProfile()).id).toBe(other.id);
      reloadConfiguration();
      await handleAuthServiceCommand(['status'], undefined, {
        isInteractiveTerminal: () => true, promptInput: async () => '',
      });
      expect(process.exitCode).toBeUndefined();
      await handleAuthServiceCommand(['use', origin], undefined, {
        isInteractiveTerminal: () => true, promptInput: async () => '',
      });
      expect(process.exitCode).toBeUndefined();
      await expect(linkCliHomeToAccountService({ homeServerIdentityId, relink: false }))
        .resolves.toMatchObject({ kind: 'linked' });
      expect((await getActiveServerProfile()).id).toBe(other.id);
      expect(otherRequests.length).toBeGreaterThan(1);
      expect(otherRequests).not.toContain(true);
    });
}, 60_000);

it.each([
  { certificateFirst: false, certificateActive: false },
  { certificateFirst: true, certificateActive: false },
  { certificateFirst: false, certificateActive: true },
])('reuses the saved directory Home at its certificate address ($certificateFirst, $certificateActive)', async ({
  certificateFirst, certificateActive,
}) => {
  let preferred = serverIdentityId;
  await withCertificateGateway({ mount: '/service', initiallyActive: false, preferredMountedHome: () => preferred },
    async ({ origin, otherOrigin, otherRequests }) => {
      const service = (await listServerProfiles()).find(profile => profile.serverUrl === origin);
      if (!service?.clientCertificate) throw new Error('Expected the service certificate profile');
      const ordinaryUrl = 'https://home-b.example.test';
      const saveOrdinary = () => addServerProfile({
        name: 'Home B', serverUrl: ordinaryUrl, webappUrl: ordinaryUrl, use: false,
      });
      const saveCertificate = () => addServerProfile({
        name: 'Home G', serverUrl: otherOrigin, webappUrl: otherOrigin, use: certificateActive,
        clientCertificate: service.clientCertificate,
      });
      const [first, second] = certificateFirst
        ? [await saveCertificate(), await saveOrdinary()]
        : [await saveOrdinary(), await saveCertificate()];
      const [ordinary, certificate] = certificateFirst ? [second, first] : [first, second];
      expect(ordinary.homeConnectionDescriptor).toBeUndefined();
      expect(certificate.homeConnectionDescriptor).toBeUndefined();
      reloadConfiguration();
      await handleAuthServiceCommand(['use', origin], undefined, {
        isInteractiveTerminal: () => true, promptInput: async () => '',
      });
      expect(process.exitCode).toBeUndefined();
      const entry = {
        context: { kind: 'none' },
        // The enrollment owner registers the machine. This caller needs no service or agent setup.
        continueMachineAndService: async () => ({ kind: 'continued' as const }),
      } as const;
      await expect(runCliAccountServiceSetupEntry(entry)).resolves.toMatchObject({
        kind: 'home_entered', profileId: service.id,
      });
      expect(otherRequests).toEqual([]);
      const profiles = await listServerProfiles();
      expect(profiles.filter(profile => profile.serverUrl === otherOrigin).map(profile => profile.id))
        .toEqual([certificate.id]);
      expect(profiles.find(profile => profile.id === certificate.id)).toEqual(certificate);
      expect(profiles.find(profile => profile.id === ordinary.id)).toEqual(ordinary);
      expect(await readStoredCredentialCustodyForServerId(certificate.id)).toBeNull();

      preferred = homeServerIdentityId;
      reloadConfiguration();
      await expect(runCliAccountServiceSetupEntry(entry)).resolves.toMatchObject({
        kind: 'home_entered', profileId: certificate.id,
      });
      expect(otherRequests.length).toBeGreaterThan(0);
      expect(otherRequests).not.toContain(false);
      expect(await readStoredCredentialCustodyForServerId(certificate.id)).not.toBeNull();
      expect(await readStoredCredentialCustodyForServerId(ordinary.id)).toBeNull();
      expect((await listServerProfiles()).find(profile => profile.id === ordinary.id)).toEqual(ordinary);
    });
}, 60_000);

it('continues directory setup when two saved entries at the same address have no certificate files', async () => {
  await withCertificateGateway({ mount: '/service', preferredMountedHome: () => homeServerIdentityId },
    async ({ origin, otherOrigin }) => {
      const first = await addServerProfile({
        name: 'First Home', serverUrl: otherOrigin, webappUrl: otherOrigin, use: false,
      });
      const second = await addServerProfile({
        name: 'Second Home', serverUrl: otherOrigin, webappUrl: otherOrigin, use: false,
      });
      reloadConfiguration();
      await handleAuthServiceCommand(['use', origin], undefined, {
        isInteractiveTerminal: () => true, promptInput: async () => '',
      });
      expect(process.exitCode).toBeUndefined();
      await expect(runCliAccountServiceSetupEntry({
        context: { kind: 'none' },
        continueMachineAndService: async () => ({ kind: 'continued' }),
      })).resolves.toMatchObject({ kind: 'home_entered', homeServerIdentityId });
      const active = await getActiveServerProfile();
      expect(active.serverUrl).toBe(otherOrigin);
      expect(active.homeConnectionDescriptor?.homeServerIdentityId).toBe(homeServerIdentityId);
      expect(await readStoredCredentialCustodyForServerId(active.id)).not.toBeNull();
      const profiles = await listServerProfiles();
      expect(profiles).toEqual(expect.arrayContaining([first, second]));
    });
}, 60_000);

it('keeps the identity owner when directory setup reports a new address already saved separately', async () => {
  await withCertificateGateway({ mount: '/service', preferredMountedHome: () => homeServerIdentityId, otherHomeRevision: 2 },
    async ({ origin, otherOrigin }) => {
      const oldAddress = 'https://old-home.example.test';
      const { profile: owner } = await adoptServerProfileHomeConnectionDescriptor({
        descriptor: {
          v: 1, homeServerIdentityId, canonicalServerUrl: oldAddress, revision: 1,
          endpoints: [{ kind: 'https', url: oldAddress }],
        },
        suggestedName: 'Home X',
        observation: 'exact',
      });
      const unbound = await addServerProfile({
        name: 'Home Y', serverUrl: otherOrigin, webappUrl: otherOrigin, use: false,
      });
      expect(owner.serverUrl).toBe(oldAddress);
      expect(unbound.homeConnectionDescriptor).toBeUndefined();
      reloadConfiguration();
      await handleAuthServiceCommand(['use', origin], undefined, {
        isInteractiveTerminal: () => true, promptInput: async () => '',
      });
      expect(process.exitCode).toBeUndefined();
      await expect(runCliAccountServiceSetupEntry({
        context: { kind: 'none' },
        continueMachineAndService: async () => ({ kind: 'continued' }),
      })).resolves.toMatchObject({ kind: 'home_entered', profileId: owner.id });
      expect(await getActiveServerProfile()).toMatchObject({
        id: owner.id, serverUrl: otherOrigin,
        homeConnectionDescriptor: { homeServerIdentityId, revision: 2 },
      });
      expect(await readStoredCredentialCustodyForServerId(owner.id)).not.toBeNull();
      expect(await readStoredCredentialCustodyForServerId(unbound.id)).toBeNull();
      expect((await listServerProfiles()).find(profile => profile.id === unbound.id)).toEqual(unbound);
    });
}, 60_000);

it.each(['registration', 'material'] as const)('prints the saved Home in the setup retry after a committed %s failure', async stage => {
  let failing = true;
  let registrationFailed = false;
  let redemptionCount = 0;
  let completedRegistrations = 0;
  let modeFailures = 0;
  await withCertificateGateway({
    mount: '/service',
    preferredMountedHome: () => homeServerIdentityId,
    refuse: path => {
      if (path === '/other/v1/auth/home-login') redemptionCount += 1;
      if (!failing) {
        if (path === '/other/v1/machines') completedRegistrations += 1;
        return undefined;
      }
      if (stage === 'material' && path === '/other/v1/account/encryption') {
        modeFailures += 1;
        return { status: 503 };
      }
      if (stage === 'registration' && path === '/other/v1/machines') {
        registrationFailed = true;
        return { status: 503 };
      }
      if (registrationFailed && path === '/other/v1/features') return { status: 503 };
      return undefined;
    },
  }, async ({ origin, otherOrigin }) => {
    const focused = await getActiveServerProfile();
    await handleAuthServiceCommand(['use', origin], undefined, {
      isInteractiveTerminal: () => true, promptInput: async () => '',
    });
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { handleSetupCommand } = await import('./setup');
    let retryPrompts = 0;
    await handleSetupCommand(['--skip-daemon', '--skip-providers'], {
      isInteractiveTerminalFn: () => true,
      listInstalledAgentIdsFn: async () => [],
      promptInputFn: async prompt => {
        if (prompt.includes('How would you like to set up this computer?')) return 'f';
        if (prompt.includes('encryption mode could not be checked') && retryPrompts++ === 0) return 'r';
        return 'x';
      },
    });
    const saved = (await listServerProfiles()).find(profile => profile.serverUrl === otherOrigin);
    if (!saved) throw new Error('Expected the committed Home profile');
    expect(process.exitCode).toBe(1);
    expect((await getActiveServerProfile()).id).toBe(focused.id);
    expect(redemptionCount).toBe(1);
    expect(stage === 'registration' ? registrationFailed : modeFailures > 1).toBe(true);
    const messages = output.mock.calls.flat().join(' ').replace(/\x1b\[[0-9;]*m/gu, '');
    const profileRef = /happier(?:-[a-z]+)? setup --home ([a-z0-9_.-]+)/u.exec(messages)?.[1];
    expect(profileRef).toBe(saved.id);
    if (!profileRef) throw new Error('Expected the setup retry to specify a Home');
    failing = false;
    process.exitCode = undefined;
    reloadConfiguration();
    const { captureStdoutJsonOutput } = await import('@/testkit/logger/captureOutput');
    const plan = captureStdoutJsonOutput();
    try {
      await handleSetupCommand(['plan', '--home', profileRef, '--json', '--skip-daemon', '--skip-providers']);
      expect(plan.json()).toMatchObject({ ok: true, data: { relayUrl: otherOrigin } });
      expect(redemptionCount).toBe(1);
    } finally {
      plan.restore();
    }
    const authEnv = createEnvKeyScope(['HAPPIER_AUTH_METHOD', 'HAPPIER_AUTH_WAIT_TIMEOUT_MS']);
    try {
      await handleSetupCommand(['--home', profileRef, '--skip-daemon', '--skip-providers'], {
        isInteractiveTerminalFn: () => true,
        listInstalledAgentIdsFn: async () => [],
        promptInputFn: async () => { throw new Error('Stored sign-in should resume without a selection prompt'); },
        runHappyCliStepFn: async (argv) => {
          expect(argv.slice(0, 2)).toEqual(['auth', 'login']);
          expect(argv).toContain('--no-daemon-start');
          const { handleAuthLogin } = await import('./auth/login');
          await handleAuthLogin([...argv.slice(2)]);
          return 0;
        },
      });
      expect(process.exitCode ?? 0).toBe(0);
      expect(completedRegistrations).toBe(1);
      expect(redemptionCount).toBe(1);
    } finally {
      authEnv.restore();
    }
  });
}, 60_000);

it('contacts the named Home using its own certificate selection before setup chooses a sign-in route', async () => {
  await withCertificateGateway({ mount: '/service', preferredMountedHome: () => homeServerIdentityId },
    async ({ otherOrigin, otherRequests }) => {
      const focused = await getActiveServerProfile();
      const named = await addServerProfile({
        name: 'Other Home', serverUrl: otherOrigin, webappUrl: otherOrigin, use: false,
      });
      const { handleSetupCommand } = await import('./setup');
      await handleSetupCommand(['--home', named.id, '--skip-daemon', '--skip-providers'], {
        isInteractiveTerminalFn: () => true,
        promptInputFn: async () => { throw new Error('Cancel before authentication'); },
        listInstalledAgentIdsFn: async () => [],
      }).catch(error => {
        if (!(error instanceof Error) || error.message !== 'Cancel before authentication') throw error;
      });
      expect(otherRequests.length).toBeGreaterThan(0);
      expect(otherRequests).not.toContain(true);
      expect((await getActiveServerProfile()).id).toBe(focused.id);
    });
}, 60_000);

it('honors a global named Home during setup planning and deterministic setup', async () => {
  await withCertificateGateway({}, async ({ otherOrigin }) => {
    const named = await getActiveServerProfile();
    const focused = await addServerProfile({ name: 'Other Home', serverUrl: otherOrigin, webappUrl: otherOrigin, use: true });
    const { dispatchCli } = await import('@/cli/dispatch');
    const run = async (args: string[]) => {
      const output = captureStdoutJsonOutput<unknown>();
      const exitCode = process.exitCode;
      try {
        await dispatchCli({ args, rawArgv: args, terminalRuntime: null });
        return output.json();
      } finally {
        output.restore();
        process.exitCode = exitCode;
      }
    };
    expect(await run(['--server', named.name, 'setup', 'plan', '--json', '--skip-daemon', '--skip-providers']))
      .toMatchObject({ ok: true, data: { relayUrl: named.serverUrl } });
    expect(await run(['--server', named.name, 'setup', '--yes', '--json', '--skip-daemon', '--skip-providers']))
      .toMatchObject({ ok: false, error: {
        code: 'interactive_approval_required', continuation: expect.stringContaining(`--server ${named.id} setup`),
      } });
    expect((await getActiveServerProfile()).id).toBe(focused.id);
  });
}, 60_000);

it('finds Homes through the retained sign-in service when the build has no default', async () => {
  await withCertificateGateway({}, async ({ origin, calls }) => {
    const build = createEnvKeyScope(['HAPPIER_BUILD_DEFAULT_PROFILE_JSON']);
    try {
      build.patch({ HAPPIER_BUILD_DEFAULT_PROFILE_JSON: undefined });
      reloadConfiguration();
      await expect(runCliAccountServiceSetupEntry({
        endpoint: origin, stopAfter: 'sign_in', promptInputFn: async () => 'yes',
      })).resolves.toEqual({ kind: 'signed_in', endpoint: origin });

      reloadConfiguration();
      const { handleSetupCommand } = await import('./setup');
      const childCommands: string[][] = [];
      await handleSetupCommand(['--skip-daemon', '--skip-providers'], {
        readCredentialsFn: async () => null,
        readMachineRegistrationFn: async () => ({}),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async prompt => prompt.includes('How would you like to set up this computer?') ? '' : 'x',
        runHappyCliStepFn: async args => { childCommands.push([...args]); return 0; },
      });

      expect(calls.filter(call => call.path === '/v1/account-directory/homes')).toHaveLength(1);
      expect(calls.filter(call => call.path === '/v1/auth/mtls')).toHaveLength(1);
      expect(childCommands).toEqual([]);
    } finally {
      build.restore();
    }
  });
}, 60_000);

it('signs in at a mounted Account Service and uses it to find Homes on the next command', async () => {
  await withCertificateGateway({ mount: '/mount' }, async ({ origin, homeDir, calls }) => {
    await handleAuthServiceCommand(['use', origin], undefined, {
      isInteractiveTerminal: () => true, promptInput: async () => '',
    });
    const owner = createCliAccountServiceSessionOwner({ happyHomeDir: homeDir });
    const service = await owner.readSelection();
    expect(service).toMatchObject({ endpoint: origin, canonicalServerUrl: origin, serverIdentityId });
    expect(service && await owner.readCredential(service)).toMatchObject({ token: access });

    reloadConfiguration();
    await expect(runCliAccountServiceSetupEntry({ promptInputFn: async () => 'x' }))
      .resolves.toMatchObject({ kind: 'account_connected_no_homes' });
    expect(calls.filter(call => call.path === '/v1/auth/mtls')).toHaveLength(1);
    expect(calls.filter(call => call.path === '/v1/account-directory/homes')).toHaveLength(1);
  });
}, 60_000);

it('uses the sign-in service chosen in another terminal while the setup menu is open', async () => {
  await withCertificateGateway({ replacementService: true }, async ({ origin, homeDir, calls, replacementOrigin, replacementCalls }) => {
    const build = createEnvKeyScope(['HAPPIER_BUILD_DEFAULT_PROFILE_JSON']);
    try {
      build.patch({ HAPPIER_BUILD_DEFAULT_PROFILE_JSON: undefined });
      reloadConfiguration();
      await expect(runCliAccountServiceSetupEntry({
        endpoint: origin, stopAfter: 'sign_in', promptInputFn: async () => 'yes',
      })).resolves.toEqual({ kind: 'signed_in', endpoint: origin });

      const session = createCliAccountServiceSessionOwner({ happyHomeDir: homeDir });
      const { handleSetupCommand } = await import('./setup');
      await handleSetupCommand(['--skip-daemon', '--skip-providers'], {
        readCredentialsFn: async () => null,
        readMachineRegistrationFn: async () => ({}),
        isInteractiveTerminalFn: () => true,
        promptInputFn: async question => {
          if (!question.includes('How would you like to set up this computer?')) return 'x';
          await handleAuthServiceCommand(['use', replacementOrigin], undefined, {
            isInteractiveTerminal: () => true, promptInput: async () => 'yes',
          });
          const newerSelection = await session.readSelection();
          expect(newerSelection?.endpoint).toBe(replacementOrigin);
          expect(Boolean(newerSelection && await session.readCredential(newerSelection))).toBe(true);
          calls.length = 0;
          return 'find';
        },
      });

      const selection = await session.readSelection();
      expect(calls.map(call => call.path)).toEqual([]);
      expect(replacementCalls.filter(path => path === '/v1/account-directory/homes')).toHaveLength(1);
      expect(selection?.endpoint).toBe(replacementOrigin);
      expect(Boolean(selection && await session.readCredential(selection))).toBe(true);
    } finally {
      build.restore();
    }
  });
}, 60_000);

it('keeps the previous service and sign-in until the replacement sign-in succeeds', async () => {
  let refuseSignIn = false;
  await withCertificateGateway({
    replacementService: true,
    action: 'provision',
    refuse: path => refuseSignIn && path === '/v1/auth/mtls'
      ? { status: 409, body: JSON.stringify({ error: 'identity-changed' }) }
      : undefined,
  }, async ({ origin, homeDir, replacementOrigin, replacementCalls }) => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    const use = (endpoint: string, answer: string) => handleAuthServiceCommand(['use', endpoint], undefined, {
      isInteractiveTerminal: () => true,
      promptInput: async () => answer,
    });
    const reopen = () => createCliAccountServiceSessionOwner({ happyHomeDir: homeDir });
    await use(origin, 'yes');
    expect(output.mock.calls.flat().join('\n')).toContain(`Signed in to ${origin}.`);
    const earlier = await reopen().readSelection();
    if (!earlier) throw new Error('Expected the earlier service to be selected');
    const earlierCredential = await reopen().readCredential(earlier);
    expect(Boolean(earlierCredential)).toBe(true);

    output.mockClear();
    await use(replacementOrigin, 'x');
    expect(output.mock.calls.flat().join('\n')).toContain('Sign-in was cancelled.');
    expect(replacementCalls).not.toContain('/v1/auth/mtls');
    output.mockClear();
    await handleAuthServiceCommand(['status']);
    expect(output.mock.calls.flat().join('\n')).toContain(`Endpoint: ${origin}`);
    expect(await reopen().readSelection()).toEqual(earlier);
    expect(await reopen().readCredential(earlier)).toEqual(earlierCredential);

    refuseSignIn = true;
    output.mockClear();
    await use(replacementOrigin, 'yes');
    expect(replacementCalls).toContain('/v1/auth/mtls');
    expect(output.mock.calls.flat().join('\n')).toContain('answered with a different identity');
    expect(await reopen().readSelection()).toEqual(earlier);
    expect(await reopen().readCredential(earlier)).toEqual(earlierCredential);

    refuseSignIn = false;
    output.mockClear();
    await use(replacementOrigin, 'yes');
    expect(output.mock.calls.flat().join('\n')).toContain(`Signed in to ${replacementOrigin}.`);
    const replacement = await reopen().readSelection();
    expect(replacement?.endpoint).toBe(replacementOrigin);
    expect(Boolean(replacement && await reopen().readCredential(replacement))).toBe(true);
    await expect(reopen().readCredential(earlier)).resolves.toBeNull();

    output.mockClear();
    const unexpectedPrompt = vi.fn(async () => 'x');
    await handleAuthServiceCommand(['use', replacementOrigin], undefined, {
      isInteractiveTerminal: () => true, promptInput: unexpectedPrompt,
    });
    expect(output.mock.calls.flat().join('\n')).toContain(`Signed in to ${replacementOrigin}.`);
    expect(unexpectedPrompt).not.toHaveBeenCalled();
  });
}, 60_000);

it('leaves the first service unselected when sign-in is cancelled', async () => {
  await withCertificateGateway({ action: 'provision' }, async ({ origin, homeDir, calls }) => {
    await handleAuthServiceCommand(['use', origin], undefined, {
      isInteractiveTerminal: () => true,
      promptInput: async () => 'x',
    });
    expect(process.exitCode).toBe(1);
    expect(calls.some(call => call.path === '/v1/auth/mtls')).toBe(false);
    const session = createCliAccountServiceSessionOwner({ happyHomeDir: homeDir });
    await expect(session.readSelection()).resolves.toBeNull();
  });
}, 60_000);

it.each(['login', 'provision'] as const)('uses the saved certificate files for a separate service %s', async action => {
  await withCertificateGateway({ action }, async ({ origin, homeDir, calls, tlsFailures }) => {
    // The control uses the same server and files through the established Home transport.
    expect((await fetchWithConfiguredHomeTransport(`${origin}/probe`)).status).toBe(204);
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    const prompt = vi.fn(async () => 'yes');
    await handleAuthServiceCommand(['use', origin], undefined, { isInteractiveTerminal: () => true, promptInput: prompt });
    expect(output.mock.calls.flat().join('\n')).toContain(`Signed in to ${origin}.`);
    expect(tlsFailures()).toBe(0);
    const session = createCliAccountServiceSessionOwner({ happyHomeDir: homeDir });
    const selected = await session.readSelection();
    expect(selected).toMatchObject({ endpoint: origin, serverIdentityId });
    expect(Boolean(selected && (await session.readCredential(selected))?.refreshCredential)).toBe(true);
    expect(calls).toContainEqual({ path: '/v1/auth/mtls', body: {
      credentialKind: 'account_directory', ...(action === 'provision' ? { provisionPlain: true } : {}),
    } });
    expect(calls).toContainEqual({ path: ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1, body: {} });
    expect(prompt).toHaveBeenCalledTimes(action === 'provision' ? 1 : 0);
    await handleAuthServiceCommand(['status']);
    expect(output.mock.calls.flat().join('\n')).toContain('Selected sign-in service: Certificate Directory');
    output.mockClear();
    await handleAuthServiceCommand(['use', origin], undefined, { isInteractiveTerminal: () => false });
    expect(output.mock.calls.flat().join('\n')).toContain(`Signed in to ${origin}.`);
    expect(calls.filter(call => call.path === ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1)).toHaveLength(1);
  });
}, 60_000);

it.each([
  [ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1, 401, '<html>Gateway denied</html>'],
  [ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1, 403, undefined],
  ['/v1/account-directory/me', 401, undefined],
  ['/v1/account-directory/me', 403, '{}'],
  ['/v1/account-directory/me', 200, '<html>Sign in to the gateway</html>'],
  ['/v1/account-directory/me', 204, undefined],
  ['/v1/account-directory/me', 401, '{"error":"invalid_token","upstream":"gateway"}'],
  ['/v1/account-directory/me', 403, '{"error":"provider-required"}'],
] as const)('keeps the saved sign-in on an ambiguous %s %i and reuses it after recovery', async (refusedPath, status, body) => {
  let denied = false;
  await withCertificateGateway({ refuse: path => denied && path === refusedPath ? { status, ...(body === undefined ? {} : { body }) } : undefined },
    async ({ origin, homeDir, calls }) => {
      const session = createCliAccountServiceSessionOwner({ happyHomeDir: homeDir });
      const entry = { endpoint: origin, stopAfter: 'sign_in' as const };
      const promptInputFn = vi.fn(async () => 'yes');
      await expect(runCliAccountServiceSetupEntry({ ...entry, promptInputFn })).resolves.toMatchObject({ kind: 'signed_in' });
      const selected = await session.readSelection();
      if (!selected) throw new Error('Expected the service to be selected');
      const saved = await session.readCredential(selected);
      expect(saved).toMatchObject({ refreshCredential: expect.any(String) });

      denied = true;
      await expect(runCliAccountServiceSetupEntry({ ...entry, promptInputFn })).resolves.toEqual({ kind: 'account_service_unavailable' });
      await expect(session.readCredential(selected)).resolves.toEqual(saved);
      expect(calls.filter(call => call.path === '/v1/auth/mtls')).toHaveLength(1);

      denied = false;
      reloadConfiguration();
      await expect(runCliAccountServiceSetupEntry({ stopAfter: 'sign_in' })).resolves.toEqual({ kind: 'signed_in', endpoint: origin });
      expect(calls.filter(call => call.path === '/v1/auth/mtls')).toHaveLength(1);
    });
}, 60_000);

it.each([
  [ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1, 401, { error: 'invalid_refresh_credential' }],
  ['/v1/account-directory/me', 401, { error: 'invalid_token' }],
  ['/v1/account-directory/me', 403, { error: 'not-eligible' }],
  ['/v1/account-directory/me', 403, { error: 'provider-required', provider: 'github' }],
] as const)('clears the saved sign-in on a terminal %s %i refusal %j', async (refusedPath, status, body) => {
  let denied = false;
  await withCertificateGateway({ refuse: path => denied && path === refusedPath ? { status, body: JSON.stringify(body) } : undefined },
    async ({ origin, homeDir }) => {
      const session = createCliAccountServiceSessionOwner({ happyHomeDir: homeDir });
      await expect(runCliAccountServiceSetupEntry({
        endpoint: origin, stopAfter: 'sign_in', promptInputFn: async () => 'yes',
      })).resolves.toMatchObject({ kind: 'signed_in' });
      const selected = await session.readSelection();
      if (!selected) throw new Error('Expected the service to be selected');
      expect(await session.readCredential(selected)).not.toBeNull();

      denied = true;
      reloadConfiguration();
      await expect(runCliAccountServiceSetupEntry({ stopAfter: 'sign_in' })).resolves.toMatchObject({ kind: 'cancelled' });
      await expect(session.readCredential(selected)).resolves.toBeNull();
    });
}, 60_000);

it.each([true, false])('uses files at the exact service address when an entry without files shares it (files active: %s)', async active => {
  await withCertificateGateway({}, async ({ origin }) => {
    const withFiles = await getActiveServerProfile();
    const duplicate = await addServerProfile({
      name: 'Same Address', serverUrl: origin, webappUrl: origin, use: !active,
    });
    reloadConfiguration();
    expect((await getActiveServerProfile()).id).toBe(active ? withFiles.id : duplicate.id);
    expect(duplicate.clientCertificate).toBeUndefined();
    const fetch = createAccountServiceTransportFetch({ endpoint: origin });
    expect((await fetch(`${origin}/probe`)).status).toBe(204);
  });
}, 60_000);

it.each([true, false])('follows the printed setup retry without changing focus (saved target: %s)', async savedTarget => {
  let unavailable = true;
  await withCertificateGateway({
    mount: '/service',
    preferredMountedHome: () => homeServerIdentityId,
    refuse: path => unavailable && path === '/other/v1/features' ? { status: 503 } : undefined,
  }, async ({ otherOrigin }) => {
    const focused = await getActiveServerProfile();
    const named = savedTarget ? await addServerProfile({
      name: 'Retry Home', serverUrl: otherOrigin, webappUrl: otherOrigin, use: false,
    }) : undefined;
    const { handleSetupCommand } = await import('./setup');
    const { applyEphemeralServerSelectionFromPrefixArgs } = await import('@/server/serverSelection');
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const run = async (argv: string[], terminal: boolean) => {
      const { selection, rest } = await applyEphemeralServerSelectionFromPrefixArgs(argv);
      expect(rest[0]).toBe('setup');
      return handleSetupCommand(rest.slice(1), {
        isInteractiveTerminalFn: () => terminal,
        listInstalledAgentIdsFn: async () => [],
        runHappyCliStepFn: async args => {
          expect(args.slice(0, 2)).toEqual(['auth', 'login']);
          expect(configuration.serverUrl).toBe(otherOrigin);
          return unavailable ? 1 : 0;
        },
        promptInputFn: async () => { throw new Error('Named setup must keep its target'); },
      }, undefined, selection ?? undefined);
    };
    await run([
      ...(named ? ['--server', named.name] : ['--server-url', otherOrigin]),
      'setup', '--skip-daemon', '--skip-providers',
    ], !named);
    expect(process.exitCode).toBe(1);
    expect((await getActiveServerProfile()).id).toBe(focused.id);
    expect((await listServerProfiles()).some(profile => profile.serverUrl === otherOrigin)).toBe(savedTarget);

    const messages = [...logs.mock.calls, ...errors.mock.calls].flat().join('\n').replace(/\x1b\[[0-9;]*m/gu, '');
    const command = /happier(?:-[a-z]+)? ((?:(?:--server|--server-url) [^\s`]+ )?setup(?: --[a-z-]+)*)/u.exec(messages)?.[1];
    if (!command) throw new Error('Expected a retry command in setup output');
    expect(command.split(' ').slice(0, 3)).toEqual(named
      ? ['--server', named.id, 'setup']
      : ['--server-url', otherOrigin, 'setup']);
    unavailable = false;
    process.exitCode = undefined;
    reloadConfiguration();
    await run(command.split(' '), true);
    expect(process.exitCode ?? 0).toBe(0);
    expect((await getActiveServerProfile()).id).toBe(focused.id);
  });
}, 60_000);

it('uses saved files for Account Service sign-in after the active Home is removed', async () => {
  await withCertificateGateway({}, async ({ origin, otherOrigin, homeDir, calls, tlsFailures }) => {
    expect((await fetchWithConfiguredHomeTransport(`${origin}/probe`)).status).toBe(204);
    const otherHome = await addServerProfile({
      name: 'Active Home', serverUrl: otherOrigin, webappUrl: otherOrigin, use: true,
    });
    reloadConfiguration();
    expect((await removeServerProfile(otherHome.id)).active).toBeNull();
    reloadConfiguration();
    await expect(getActiveServerProfile({ required: false })).resolves.toBeNull();

    await handleAuthServiceCommand(['use', origin], undefined, {
      isInteractiveTerminal: () => true, promptInput: async () => '',
    });
    const session = createCliAccountServiceSessionOwner({ happyHomeDir: homeDir });
    const selected = await session.readSelection();
    expect(selected).toMatchObject({ endpoint: origin, serverIdentityId });
    expect(selected && await session.readCredential(selected)).toMatchObject({ token: access });
    expect(calls).toContainEqual({ path: '/v1/auth/mtls', body: { credentialKind: 'account_directory' } });
    expect(tlsFailures()).toBe(0);
  });
}, 60_000);

it.each([
  ['missing', /none is set up, or its file is missing/u],
  ['expired', /certificate chain is outside its validity period/u],
  ['unreadable', /certificate or private key cannot be read/u],
  ['untrusted', /gateway (refused the configured client certificate|closed the connection)/u],
] as const)('shows the certificate reason when the file is %s', async (failure, reason) => {
  await withCertificateGateway({ failure }, async ({ origin, calls, tlsFailures }) => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    await handleAuthServiceCommand(['use', origin], undefined, { isInteractiveTerminal: () => true, promptInput: async () => 'x' });
    expect(calls).toHaveLength(0);
    if (failure !== 'untrusted') expect(tlsFailures()).toBe(0);
    expect(output.mock.calls.flat().join('\n')).toMatch(reason);
    expect(process.exitCode).toBe(1);
  });
}, 60_000);

it('uses files for the exact port without using the Home grant or forwarding a client certificate on a redirect', async () => {
  await withCertificateGateway({}, async ({ origin, otherOrigin, otherRequests, calls, tlsFailures }) => {
    const originalPolicy = configuration.organizationPolicy;
    Object.defineProperty(configuration, 'organizationPolicy', { value: resolveInstalledOrganizationPolicy({ file: { status: 'present', raw: JSON.stringify({
      schemaVersion: 4, organization: 'Example',
      home: { url: origin, locked: true, clientCertificate: { reference: 'home-only', locked: true } },
    }) } }) });
    try {
      const atService = createAccountServiceTransportFetch({ endpoint: origin, recheck: true });
      expect((await fetchWithCredentialRedirectRefusal(`${origin}/redirect`, undefined, atService)).status).toBe(204);
      expect(otherRequests).toEqual([false]);
      expect((await atService(otherOrigin)).status).toBe(204);
      expect(otherRequests).toEqual([false, false]);
      // The public origin can redirect a credential-free GET, but it cannot request the service's saved certificate.
      await expect(fetchWithCredentialRedirectRefusal(`${otherOrigin}/to-service`, undefined, atService)).rejects.toThrow();
      expect(otherRequests).toEqual([false, false, false]);
      expect(calls.map(call => call.path)).toEqual(['/redirect']);
      expect(tlsFailures()).toBe(1);
    } finally {
      Object.defineProperty(configuration, 'organizationPolicy', { value: originalPolicy });
    }
  });
}, 60_000);

it('uses the separate service files with a different Home locked at startup', async () => {
  await withCertificateGateway({}, async ({ origin, otherOrigin, otherRequests, homeDir, calls }) => {
    const originalPolicy = configuration.organizationPolicy;
    const lockedPolicy = resolveInstalledOrganizationPolicy({ file: { status: 'present', raw: JSON.stringify({
      schemaVersion: 4, organization: 'Example',
      home: { url: otherOrigin, locked: true },
      accountService: { url: origin, locked: true },
    }) } });
    expect(lockedPolicy.status).toBe('loaded');
    Object.defineProperty(configuration, 'organizationPolicy', { value: lockedPolicy });
    try {
      reloadConfiguration();
      expect(configuration.apiServerUrl).toBe(otherOrigin);
      expect(configuration.readHomeClientCertificateForUrl(origin)).toBeUndefined();
      const session = createCliAccountServiceSessionOwner({ happyHomeDir: homeDir });
      await handleAuthServiceCommand(['use', origin], undefined, { isInteractiveTerminal: () => true, promptInput: async () => 'yes' });
      await expect(session.readSelection()).resolves.toMatchObject({ endpoint: origin, serverIdentityId });
      const selected = await session.readSelection();
      if (!selected) throw new Error('Expected the service to be selected');

      reloadConfiguration();
      await handleAuthServiceCommand(['use', origin], undefined, { isInteractiveTerminal: () => false });
      expect(process.exitCode).toBeUndefined();
      await expect(session.readCredential(selected)).resolves.toMatchObject({ refreshCredential: expect.any(String) });
      expect(calls.filter(call => call.path === '/v1/auth/mtls')).toHaveLength(1);
      expect(calls.some(call => call.path === ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1)).toBe(true);
      expect(configuration.apiServerUrl).toBe(otherOrigin);
      expect(configuration.readHomeClientCertificateForUrl(origin)).toBeUndefined();
      expect((await createAccountServiceTransportFetch({ endpoint: otherOrigin })(otherOrigin)).status).toBe(204);
      expect(otherRequests).toEqual([false]);
    } finally {
      Object.defineProperty(configuration, 'organizationPolicy', { value: originalPolicy });
    }
  });
}, 60_000);

it.each(['/v1/features', '/v1/auth/entry'] as const)('shows a missing certificate after %s succeeded', async removeAfter => {
  await withCertificateGateway({ removeAfter }, async ({ origin, homeDir, calls, tlsFailures }) => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    await handleAuthServiceCommand(['use', origin], undefined, { isInteractiveTerminal: () => true, promptInput: async () => 'x' });
    expect(calls.map(call => call.path).at(-1)).toBe(removeAfter);
    expect(tlsFailures()).toBe(0);
    expect(output.mock.calls.flat().join('\n')).toMatch(/none is set up, or its file is missing/u);
    expect(process.exitCode).toBe(1);
    const session = createCliAccountServiceSessionOwner({ happyHomeDir: homeDir });
    const selected = await session.readSelection();
    expect(selected && await session.readCredential(selected)).toBeNull();
  });
}, 60_000);

it('keeps transport protection on the verified Home even when Fetch omits credentials', async () => {
  let admission: ReturnType<typeof openHomeCarrierAdmission> | undefined;
  await withCertificateGateway({ admitHomeRequest: header => admission?.admit(header) !== undefined }, async ({ origin, otherOrigin }) => {
    const atHome = createAccountServiceTransportFetch({ useHomeTransport: true });
    admission = openHomeCarrierAdmission(otherOrigin, () => otherOrigin);
    try {
      expect((await atHome(`${otherOrigin}/carrier`, { credentials: 'omit' })).status).toBe(204);
      expect((await atHome(`${origin}/probe`, { credentials: 'omit' })).status).toBe(204);
    } finally {
      admission.close();
    }
  });
}, 60_000);

it('follows same-origin 307 and 308 responses with the service certificate', async () => {
  await withCertificateGateway({}, async ({ origin, calls }) => {
    const result = await fetchWithCredentialRedirectRefusal(`${origin}/same-origin-307`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fixture: true }),
    }, createAccountServiceTransportFetch({ endpoint: origin }));
    expect(result.status).toBe(204);
    expect(calls).toEqual(['/same-origin-307', '/same-origin-308', '/probe'].map(path => ({ path, body: { fixture: true } })));
  });
}, 60_000);

it.each(['files disappear', 'gateway closes'] as const)('saves the completed sign-in when %s during refresh bootstrap', async failure => {
  const removeFiles = failure === 'files disappear';
  await withCertificateGateway(removeFiles ? { removeAfter: '/v1/auth/mtls' } : { resetBootstrap: true }, async ({ origin, homeDir, calls, tlsFailures }) => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    await handleAuthServiceCommand(['use', origin], undefined, { isInteractiveTerminal: () => true, promptInput: async () => 'x' });
    const session = createCliAccountServiceSessionOwner({ happyHomeDir: homeDir });
    const selected = await session.readSelection();
    expect(selected && await session.readCredential(selected)).toMatchObject({ token: access });
    expect(output.mock.calls.flat().join('\n')).toContain(`Signed in to ${origin}.`);
    expect(calls.map(call => call.path).slice(removeFiles ? -1 : -2)).toEqual(removeFiles
      ? ['/v1/auth/mtls']
      : [ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1, '/v1/account-directory/me']);
    expect(tlsFailures()).toBe(0);
  });
}, 60_000);

it('prints the selected service address before the certificate reason in status', async () => {
  await withCertificateGateway({ failure: 'missing' }, async ({ origin, homeDir, calls }) => {
    const session = createCliAccountServiceSessionOwner({ happyHomeDir: homeDir });
    await session.selectService({ endpoint: origin, canonicalServerUrl: origin, serverIdentityId, advertisedMethods });
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    await handleAuthServiceCommand(['status']);
    expect(output.mock.calls.map(([line]) => line)).toEqual([
      `Selected sign-in service: ${origin}`,
      expect.stringMatching(/none is set up, or its file is missing/u),
    ]);
    expect(process.exitCode).toBe(1);
    expect(calls).toEqual([]);
  });
}, 60_000);

it.each(['available', 'removed after the Home PUT'] as const)('links a Home with the service certificate files %s', async state => {
  await withCertificateGateway({ removeAfter: state === 'available' ? undefined : homeLinkPath }, async ({ origin, homeDir, otherOrigin, calls, homeLinks }) => {
    const session = createCliAccountServiceSessionOwner({ happyHomeDir: homeDir });
    const selection = { endpoint: origin, canonicalServerUrl: origin, serverIdentityId, advertisedMethods };
    await session.selectService(selection);
    await session.replaceCredential({ service: selection, credential: { token: access } });
    const descriptor = { v: 1 as const, homeServerIdentityId, canonicalServerUrl: otherOrigin, revision: 1,
      endpoints: [{ kind: 'https' as const, url: otherOrigin }] };
    const { profile } = await adoptServerProfileHomeConnectionDescriptor({
      descriptor, createIfMissing: true, observation: 'exact', suggestedName: 'Linked Home',
    });
    await writeStoredCredentialsForServerId(profile.id, { token: 'fixture-home', encryption: null });
    const result = await linkCliHomeToAccountService({ homeServerIdentityId, relink: false }).then(
      value => ({ value }),
      (error: unknown) => ({ error }),
    );
    expect(homeLinks).toEqual([expect.objectContaining({ issuerSubjectId: 'account-fixture' })]);
    if (state === 'available') {
      expect(result).toEqual({ value: { kind: 'linked', homeServerIdentityId } });
      expect(calls.map(call => call.path)).toEqual(expect.arrayContaining([ACCOUNT_DIRECTORY_PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, directoryHomePath]));
      expect(calls.find(call => call.path === directoryHomePath)?.body).toMatchObject({
        label: { content: { t: 'plain', v: 'Linked Home' } }, connectionDescriptor: descriptor,
      });
    } else {
      expect(result).toMatchObject({ error: { code: 'client_certificate_unavailable', reason: 'missing' } });
      expect(calls.map(call => call.path)).not.toContain(ACCOUNT_DIRECTORY_PRIVATE_LABEL_RECIPIENT_CENSUS_PATH);
    }
  });
}, 60_000);

it.each(['chosen', 'saved', 'missing', 'unreadable'] as const)('links a Home with the %s Directory name', async name => {
  const recoverySecret = name === 'unreadable' ? new Uint8Array(32).fill(17) : undefined;
  const listedHomeLabel: AccountDirectoryHomeEntryV1['label'] = name === 'missing' ? null : {
    content: name === 'unreadable'
      ? { t: 'encrypted', c: Buffer.alloc(80, 31).toString('base64') }
      : { t: 'plain', v: 'Saved Home name' },
    recipientEnvelope: null,
  };
  await withCertificateGateway({ recoverySecret, listedHomeLabel: listedHomeLabel ?? undefined },
    async ({ origin, otherOrigin, homeDir, homeLinks, calls }) => {
      const session = createCliAccountServiceSessionOwner({ happyHomeDir: homeDir });
      const service = await session.selectService({ endpoint: origin, canonicalServerUrl: origin, serverIdentityId, advertisedMethods });
      if (recoverySecret) {
        const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        await session.replaceCredential({ service, credential: {
          token: access,
          accountContentPrivateKey: deriveAccountMachineKeyFromRecoverySecret(recoverySecret),
          accountContentRoot: deriveAccountContentRootV2(recoverySecret),
        } });
      } else {
        await session.replaceCredential({ service, credential: { token: access } });
      }
      const saved = await addServerProfile({
        name: name === 'chosen' ? 'Chosen Home name' : new URL(otherOrigin).host, serverUrl: otherOrigin, webappUrl: otherOrigin,
      });
      const { profile } = await adoptServerProfileHomeConnectionDescriptor({
        expectedProfileId: saved.id, observation: 'exact',
        descriptor: { v: 1, homeServerIdentityId, canonicalServerUrl: otherOrigin, revision: 1,
          endpoints: [{ kind: 'https', url: otherOrigin }] },
      });
      await writeStoredCredentialsForServerId(profile.id, { token: 'fixture-home', encryption: null });
      await expect(linkCliHomeToAccountService({ homeServerIdentityId, relink: false }))
        .resolves.toEqual({ kind: 'linked', homeServerIdentityId });
      expect(homeLinks).toHaveLength(1);
      const publication = calls.filter(call => call.path === directoryHomePath);
      if (name === 'unreadable') {
        expect(publication).toEqual([]);
      } else {
        const expected = name === 'chosen' ? 'Chosen Home name' : name === 'saved' ? 'Saved Home name' : otherOrigin;
        expect(publication).toEqual([expect.objectContaining({
          body: expect.objectContaining({ label: { content: { t: 'plain', v: expected }, recipients: [] } }),
        })]);
      }
    });
}, 60_000);

it('uses the named Home without files for link and unlink at the focused Home TLS origin', async () => {
  await withCertificateGateway({}, async ({ origin, homeDir, otherOrigin, otherRequests }) => {
    const serviceProfile = await getActiveServerProfile();
    if (!serviceProfile.clientCertificate) throw new Error('Expected the service certificate fixture');
    const focused = await addServerProfile({
      name: 'Focused Home', serverUrl: `${otherOrigin}/focused`, webappUrl: otherOrigin, use: true,
      clientCertificate: { ...serviceProfile.clientCertificate, origin: otherOrigin },
    });
    const descriptor = { v: 1 as const, homeServerIdentityId, canonicalServerUrl: otherOrigin, revision: 1,
      endpoints: [{ kind: 'https' as const, url: otherOrigin }] };
    const { profile } = await adoptServerProfileHomeConnectionDescriptor({
      descriptor, createIfMissing: true, observation: 'exact', suggestedName: 'Linked Home',
    });
    await writeStoredCredentialsForServerId(profile.id, { token: 'fixture-home', encryption: null });
    const session = createCliAccountServiceSessionOwner({ happyHomeDir: homeDir });
    const service = await session.selectService({ endpoint: origin, canonicalServerUrl: origin, serverIdentityId, advertisedMethods });
    await session.replaceCredential({ service, credential: { token: access } });
    reloadConfiguration();

    await expect(linkCliHomeToAccountService({ homeServerIdentityId, relink: false })).resolves.toMatchObject({ kind: 'linked' });
    await expect(unlinkCliHomeFromAccountService({ homeServerIdentityId })).resolves.toMatchObject({ kind: 'unlinked' });
    expect(otherRequests.length).toBeGreaterThan(0);
    expect.soft(otherRequests).not.toContain(true);
    expect((await getActiveServerProfile()).id).toBe(focused.id);
    await fetchWithConfiguredHomeTransport(`${otherOrigin}/focused/peer`);
    expect(otherRequests.at(-1)).toBe(true);
  });
}, 60_000);

it('finishes certificate sign-in after logout and restores encrypted linking only with this Account’s key', async () => {
  const recoverySecret = new Uint8Array(32).fill(17);
  let serviceUnavailable = false;
  await withCertificateGateway({
    recoverySecret,
    refuse: path => serviceUnavailable && path === '/v1/account-directory/me' ? { status: 503 } : undefined,
  }, async ({ origin, homeDir, otherOrigin, homeLinks, calls }) => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    const use = ['use', origin];
    const certificateTerminal = { isInteractiveTerminal: () => true, promptInput: async () => 'c' };
    const session = createCliAccountServiceSessionOwner({ happyHomeDir: homeDir });
    const descriptor = { v: 1 as const, homeServerIdentityId, canonicalServerUrl: otherOrigin, revision: 1,
      endpoints: [{ kind: 'https' as const, url: otherOrigin }] };
    const { profile } = await adoptServerProfileHomeConnectionDescriptor({
      descriptor, createIfMissing: true, observation: 'exact', suggestedName: 'Linked Home',
    });
    await writeStoredCredentialsForServerId(profile.id, { token: 'fixture-home', encryption: null });
    await handleAuthServiceCommand(use, undefined, certificateTerminal);
    const selection = await session.readSelection();
    if (!selection) throw new Error('Certificate sign-in did not save its selection');
    await handleAuthServiceCommand(['logout']);
    expect((await session.readCredential(selection)) === null).toBe(true);
    output.mockClear();
    await handleAuthServiceCommand(use, undefined, certificateTerminal);
    const command = `happier auth service use ${origin} --recovery-key`;
    const missingKey = `This computer can't open your Account's encrypted content yet. To add your recovery key, run: ${command}`;
    const signInOutput = output.mock.calls.flat();
    expect.soft(signInOutput.slice(-2)).toEqual([`Signed in to ${origin}.`, missingKey]);
    expect.soft(calls.filter(call => call.path === '/v1/auth/mtls')).toHaveLength(2);
    expect.soft((await session.readCredential(selection))?.accountContentPrivateKey === undefined).toBe(true);

    const jsonLines: string[] = [];
    const captureStdout: typeof process.stdout.write = (
      chunk: string | Uint8Array,
      encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void),
      callback?: (error?: Error | null) => void,
    ) => {
      jsonLines.push(String(chunk));
      const done = typeof encodingOrCallback === 'function' ? encodingOrCallback : callback;
      done?.();
      return true;
    };
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(captureStdout);
    const context = (args: string[]) => ({ args, rawArgv: args, terminalRuntime: null });
    try {
      await handleHomeCliCommand(context(['home', 'link-account', '--home', homeServerIdentityId, '--json']));
      expect.soft(JSON.parse(jsonLines.pop() ?? 'null')).toMatchObject({
        ok: false, error: { code: 'account_service_content_key_missing', message: missingKey },
      });
      expect(homeLinks).toHaveLength(0);
      const expectedJsonSignIn = {
        v: 1, ok: true, kind: 'account_service_sign_in',
        data: { kind: 'signed_in', endpoint: origin, contentKeyStatus: 'missing' },
      };
      await handleAuthServiceCommand([...use, '--json']);
      expect.soft(jsonLines).toHaveLength(1);
      expect.soft(JSON.parse(jsonLines.pop() ?? 'null')).toEqual(expectedJsonSignIn);
      await handleAuthServiceCommand(['logout']);
      await handleAuthServiceCommand([...use, '--json'], undefined, certificateTerminal);
      expect(jsonLines).toHaveLength(1);
      expect(JSON.parse(jsonLines.pop() ?? 'null')).toEqual(expectedJsonSignIn);
      expect(calls.filter(call => call.path === '/v1/auth/mtls')).toHaveLength(3);
    } finally {
      stdout.mockRestore();
    }

    output.mockClear();
    serviceUnavailable = true;
    await handleAuthServiceCommand(use, undefined, certificateTerminal);
    expect(output.mock.calls.flat()).toContain('The sign-in service did not answer as expected. Check its address and your connection, then try again.');
    expect(output.mock.calls.flat()).not.toContain(missingKey);
    serviceUnavailable = false;

    const recover = async (secret: Uint8Array) => {
      const terminal = { ...certificateTerminal, promptSecretInput: async () => formatRecoveryKey(secret) };
      await handleAuthServiceCommand([...use, '--recovery-key'], undefined, terminal);
    };
    const before = await session.readCredential(selection);
    output.mockClear();
    await recover(new Uint8Array(32).fill(31));
    expect(output.mock.calls.flat()).toContain('No account on that sign-in service uses this account key. Check the key, or that this is the right sign-in service.');
    const after = await session.readCredential(selection);
    expect(after?.token === before?.token && after?.refreshCredential === before?.refreshCredential
      && after?.accountContentPrivateKey === undefined && after?.accountContentRoot === undefined).toBe(true);
    expect(calls.some(call => call.path === '/v1/auth/account-directory')).toBe(true);
    await recover(recoverySecret);
    const key = (await session.readCredential(selection))?.accountContentPrivateKey;
    expect(key !== undefined && Buffer.from(key).equals(deriveAccountMachineKeyFromRecoverySecret(recoverySecret))).toBe(true);
    await expect(linkCliHomeToAccountService({ homeServerIdentityId, relink: false })).resolves.toMatchObject({ kind: 'linked' });
    expect(homeLinks).toEqual([expect.objectContaining({ issuerSubjectId: 'account-fixture' })]);
    const publishedHome = calls.find(call => call.path === buildAccountDirectoryHomeHttpPathV1(homeServerIdentityId));
    expect(publishedHome?.body).toMatchObject({
      label: { recipients: [{ accountId: 'account-fixture' }] },
    });

    await handleAuthServiceCommand(['logout']);
    const afterLogout = await session.readCredential(selection);
    expect(afterLogout === null).toBe(true);
    expect(await session.readSelection()).toEqual(selection);
    await expect(unlinkCliHomeFromAccountService({ homeServerIdentityId })).resolves.toMatchObject({ kind: 'unlinked' });
  });
}, 60_000);

it('omits the recovery instruction for a checked plain certificate Account', async () => {
  await withCertificateGateway({}, async ({ origin }) => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    await handleAuthServiceCommand(['use', origin], undefined, { isInteractiveTerminal: () => true, promptInput: async () => 'c' });
    expect(output.mock.calls.flat().at(-1)).toBe(`Signed in to ${origin}.`);
  });
}, 60_000);

it('explains unavailable recovery keys after certificate sign-in and when linking', async () => {
  await withCertificateGateway({
    recoverySecret: new Uint8Array(32).fill(17), keyLoginAvailable: false,
  }, async ({ origin, otherOrigin, calls, homeLinks }) => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    const use = ['use', origin];
    const terminal = { isInteractiveTerminal: () => true, promptInput: async () => 'c' };
    const refusal = "This Account Service doesn't accept recovery keys.";
    const missing = "This computer can't open your Account's encrypted content yet, and this Account Service doesn't accept recovery keys.";

    await handleAuthServiceCommand(use, undefined, terminal);
    expect.soft(output.mock.calls.flat().slice(-2)).toEqual([`Signed in to ${origin}.`, missing]);

    output.mockClear();
    const promptSecretInput = vi.fn(async () => '');
    await handleAuthServiceCommand([...use, '--recovery-key'], undefined, { ...terminal, promptSecretInput });
    expect.soft(output.mock.calls.flat()).toEqual([refusal]);
    expect(promptSecretInput).not.toHaveBeenCalled();

    const jsonLines: string[] = [];
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk, encoding, callback) => {
      jsonLines.push(String(chunk));
      (typeof encoding === 'function' ? encoding : callback)?.();
      return true;
    });
    try {
      await handleAuthServiceCommand([...use, '--recovery-key', '--json']);
      expect.soft(JSON.parse(jsonLines.pop() ?? 'null')).toMatchObject({
        ok: false, error: { code: 'recovery_key_unavailable', message: refusal },
      });

      const descriptor = { v: 1 as const, homeServerIdentityId, canonicalServerUrl: otherOrigin, revision: 1,
        endpoints: [{ kind: 'https' as const, url: otherOrigin }] };
      const { profile } = await adoptServerProfileHomeConnectionDescriptor({
        descriptor, createIfMissing: true, observation: 'exact', suggestedName: 'Linked Home',
      });
      await writeStoredCredentialsForServerId(profile.id, { token: 'fixture-home', encryption: null });
      const linkStart = calls.length;
      const args = ['home', 'link-account', '--home', homeServerIdentityId, '--json'];
      await handleHomeCliCommand({ args, rawArgv: args, terminalRuntime: null });
      expect.soft(JSON.parse(jsonLines.pop() ?? 'null')).toMatchObject({
        ok: false, error: { code: 'account_service_content_key_missing', message: missing },
      });
      expect(calls.slice(linkStart).map(call => call.path)).not.toContain('/v1/auth/entry');
      expect(homeLinks).toHaveLength(0);
    } finally {
      stdout.mockRestore();
    }
  });
}, 60_000);

it('tells the caller to sign in before adding a recovery key', async () => {
  await withCertificateGateway({ keyLoginAvailable: true }, async ({ origin, calls }) => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    const use = ['use', origin, '--recovery-key'];
    const message = `Sign in first: happier auth service use ${origin}`;
    const promptSecretInput = vi.fn(async () => '');
    await handleAuthServiceCommand(use, undefined, {
      isInteractiveTerminal: () => true, promptInput: async () => 'c', promptSecretInput,
    });
    expect.soft(output.mock.calls.flat()).toEqual([message]);
    expect(promptSecretInput).not.toHaveBeenCalled();

    const jsonLines: string[] = [];
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk, encoding, callback) => {
      jsonLines.push(String(chunk));
      (typeof encoding === 'function' ? encoding : callback)?.();
      return true;
    });
    try {
      await handleAuthServiceCommand([...use, '--json']);
      expect.soft(JSON.parse(jsonLines.pop() ?? 'null')).toMatchObject({
        ok: false, error: { code: 'account_service_sign_in_required', message },
      });
      expect(calls.map(call => call.path)).not.toContain('/v1/auth/account-directory/challenge');
    } finally {
      stdout.mockRestore();
    }
  });
}, 60_000);
