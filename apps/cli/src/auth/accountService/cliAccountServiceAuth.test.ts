import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import tweetnacl from 'tweetnacl';
import { ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountDirectory';
import { createExternalOAuthFinalizeContinuationV1, ExternalOAuthFinalizeAuthRequestSchema } from '@happier-dev/protocol/auth/externalOAuth';
import { createKeyChallengeProofSigningInputV3, createMtlsAccountEnrollmentContinuationV1 } from '@happier-dev/protocol/auth/keyChallenge';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { describe, expect, it, vi } from 'vitest';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { verifyAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1, computeAccountRecoveryHistoryDigestV1, createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { createDirectoryEnrollmentFixture } from '@/testkit/auth/directoryEnrollment';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { sealAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65, verifyAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { openCliPrivateLabel } from '@/api/privateLabels';

import {
  authenticateCliAccountService,
  parseCliAccountServiceRecoveryKey,
} from './cliAccountServiceAuth';

const openBrowserMock = vi.hoisted(() => vi.fn(async () => false));

vi.mock('@/ui/openBrowser', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/ui/openBrowser')>()),
  openBrowser: openBrowserMock,
}));

vi.mock('@/cloud/loopbackOauthPkce', () => ({
  captureLoopbackOauthRedirect: vi.fn(async (opts: Readonly<{
    resolveAuthorizationUrl(callbackOrigin: string): Promise<string>;
    openAuthorizationUrl(url: string): Promise<void>;
  }>) => {
    // The real owner starts its listener, resolves the authorization URL and
    // hands it to the browser before it waits for the callback.
    await opts.openAuthorizationUrl(await opts.resolveAuthorizationUrl('http://127.0.0.1:34567'));
    return {
      pending: 'pending_headless',
      purpose: 'account_directory',
      credentialTarget: 'account_directory',
      endpointUrl: 'https://accounts.example.test',
      endpointServerIdentityId: 'srv_accounts',
      canonicalServerUrl: 'https://accounts.example.test',
    };
  }),
}));

const selection = {
  endpoint: 'https://accounts.example.test',
  serverIdentityId: 'srv_accounts',
  canonicalServerUrl: 'https://accounts.example.test',
  advertisedMethods: {
    keyLoginAvailable: true,
    oauthProviderIds: ['github'],
    preferredProvisionProviderId: 'github',
  },
} as const;

function directoryAccount(accountId = 'directory-e2ee', encryptionMode: 'plain' | 'e2ee' = 'e2ee') {
  return { v: 1, accountId, encryptionMode, displayName: null, avatar: null, linkedAuthenticationMethods: [] };
}

const freshDirectoryToken = `header.${Buffer.from(JSON.stringify({ sub: 'directory-e2ee' })).toString('base64url')}.signature`;
const enrollmentPath = '/v1/account/encryption';

function freshEnrollment() {
  return createDirectoryEnrollmentFixture(selection.serverIdentityId, 'directory-e2ee', freshDirectoryToken);
}

function keyChallenge(challengeId: string) {
  return {
    challengeId, nonce: 'bm9uY2U',
    audience: { origin: selection.canonicalServerUrl, serverIdentityId: selection.serverIdentityId },
    issuedAt: new Date(0).toISOString(), expiresAt: new Date(60_000).toISOString(),
  };
}

describe('CLI Account Service recovery-key representation', () => {
  it('accepts canonical display and raw forms without lossy cleanup', () => {
    const bytes = Uint8Array.from({ length: 32 }, (_, index) => index);
    expect(parseCliAccountServiceRecoveryKey(
      'AAAQE-AYEAU-DAOCA-JBIFQ-YDIOB-4IBCE-QTCQK-RMFYY-DENBW-HA5DY-PQ',
    )).toEqual(bytes);
    expect(parseCliAccountServiceRecoveryKey(
      'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=',
    )).toEqual(bytes);
    expect(parseCliAccountServiceRecoveryKey(
      'AAECAwQFBg!cICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8',
    )).toBeNull();
  });
});

describe('CLI Account Service authentication', () => {
  it('requests a Directory-only certificate credential at the selected service without an unlock', async () => {
    const observed: unknown[] = [];
    const result = await authenticateCliAccountService({
      service: { ...selection, endpoint: selection.endpoint + '/directory' },
      method: { kind: 'certificate', action: 'login', mode: 'keyed' },
    }, {
      request: async (route, init) => {
        observed.push([route, JSON.parse(String(init?.body))]);
        return Response.json({ success: true, token: 'directory-credential' });
      },
    });
    expect(result).toEqual({ kind: 'authenticated', credential: { token: 'directory-credential' } });
    expect(observed).toEqual([['/v1/auth/mtls', { credentialKind: 'account_directory' }]]);
  });

  it.each([false, true])('sends explicit Plain provisioning only after consent (%s)', async accepted => {
    const bodies: unknown[] = [];
    const result = await authenticateCliAccountService({
      service: selection, method: { kind: 'certificate', action: 'provision', mode: 'keyless' },
    }, {
      prompt: async () => accepted ? 'yes' : '',
      request: async (_, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json({ success: true, token: 'directory-credential' });
      },
    });
    expect(result.kind).toBe(accepted ? 'authenticated' : 'cancelled');
    expect(bodies).toEqual(accepted ? [{ credentialKind: 'account_directory', provisionPlain: true }] : []);
  });

  it.each(['', '/mount'])('enrolls a new encrypted Directory Account with an origin-bound claim at %s', async (mount) => {
    const code = 'directory-only-enrollment-claim';
    const challenge = keyChallenge('directory_certificate_challenge');
    const continuation = createMtlsAccountEnrollmentContinuationV1(code);
    const paths: string[] = [];
    let acceptedProof = false;
    const enrollment = freshEnrollment();
    const result = await authenticateCliAccountService({
      service: { ...selection, endpoint: selection.endpoint + mount, canonicalServerUrl: selection.canonicalServerUrl + mount }, method: { kind: 'certificate', action: 'provision', mode: 'keyed' },
    }, {
      prompt: async () => 'yes',
      request: async (route, init) => {
        paths.push(route);
        if (route === enrollmentPath) return enrollment.request(init);
        const body = JSON.parse(String(init?.body));
        if (route === '/v1/auth/mtls') {
          if (body.credentialKind !== 'account_directory' || body.provisionE2ee !== true || !body.proofHash) {
            return Response.json({ error: 'not-eligible' }, { status: 403 });
          }
          return Response.json({ success: true, pending: code });
        }
        if (route === '/v1/auth/challenge') {
          if (JSON.stringify(body.continuation) !== JSON.stringify(continuation)) return new Response(null, { status: 400 });
          return Response.json(challenge);
        }
        if (route !== '/v1/auth/mtls/claim' || body.purpose !== 'account_directory' || body.code !== code
          || body.provisionE2ee !== true || !body.proof || body.challengeId !== challenge.challengeId) {
          return new Response(null, { status: 400 });
        }
        const locator = decodeBase64(body.publicKey);
        acceptedProof = tweetnacl.sign.detached.verify(createKeyChallengeProofSigningInputV3({
          proofSuite: 'ed25519', purpose: continuation.kind, credentialKind: 'account_directory',
          continuation: continuation.digest, challenge, locator,
        }), decodeBase64(body.signature), locator);
        if (acceptedProof) enrollment.created(body.publicKey);
        return acceptedProof
          ? Response.json({ success: true, token: freshDirectoryToken })
          : Response.json({ error: 'invalid-code' }, { status: 401 });
      },
    });
    expect(enrollment.read()).toMatchObject({ binding: { mlDsa65Pk: expect.any(String), xWingDraft11Pk: expect.any(String) } });
    expect(paths).toEqual(['/v1/auth/mtls', '/v1/auth/challenge', '/v1/auth/mtls/claim', enrollmentPath, enrollmentPath]);
    expect(acceptedProof).toBe(true);
    expect(result).toMatchObject({
      kind: 'authenticated', credential: { token: freshDirectoryToken },
    });
    if (result.kind === 'authenticated') {
      expect(result.credential.accountContentRoot?.length).toBe(32);
      expect(result.recoveryKey?.length).toBe(32);
    }
  });

  it('keeps the Directory purpose when an older service refuses certificate sign-in', async () => {
    const calls: unknown[] = [];
    const result = await authenticateCliAccountService({
      service: selection, method: { kind: 'certificate', action: 'login', mode: 'keyless' },
    }, {
      request: async (route, init) => {
        calls.push([route, JSON.parse(String(init?.body))]);
        return Response.json({ error: 'invalid-step-up-request' }, { status: 400 });
      },
    });
    expect(result).toEqual({ kind: 'update_required' });
    expect(calls).toEqual([['/v1/auth/mtls', { credentialKind: 'account_directory' }]]);
  });

  it.each([200, 503])('opens existing Directory labels and ends the temporary sign-in (logout status %s)', async (logoutStatus) => {
    const accountId = 'account-directory-1';
    const oldSecret = new Uint8Array(32).fill(17);
    const winningSecret = new Uint8Array(32).fill(18);
    const predecessorRoot = deriveAccountContentRootV2(oldSecret);
    const winningRoot = deriveAccountContentRootV2(winningSecret);
    const locator = tweetnacl.sign.keyPair.fromSeed(oldSecret).publicKey;
    const scope = { accountId, homeId: selection.serverIdentityId, locator };
    const legacyContentKey = deriveAccountMachineKeyFromRecoverySecret(oldSecret);
    const history = sealAccountRecoveryHistoryV1({ scope, recoverySecret: winningSecret, legacyContentKey,
      legacySecretboxKey: oldSecret, predecessorContentRoots: [predecessorRoot], randomBytes: tweetnacl.randomBytes });
    const seed = deriveAccountSigningSeedV2(winningSecret);
    const publicKey = await deriveAccountMlDsa65PublicKey(seed);
    const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(winningRoot));
    const binding = { v: 2 as const, homeId: scope.homeId, accountId, ed25519Pk: encodeBase64(locator, 'base64url'),
      mlDsa65Pk: encodeBase64(publicKey, 'base64url'), xWingDraft11Pk: encodeBase64(recipient.publicKey, 'base64url'),
      previousBindingDigest: computeAccountRecoveryHistoryDigestV1(predecessorRoot), historyDigest: computeAccountRecoveryHistoryDigestV1(history),
      expectedPasswordRevision: null, passwordEnvelopeDigest: null };
    const possessionSignature = encodeBase64(await signAccountMlDsa65(createAccountRecoveryRotationPossessionSigningInputV1(binding), seed, randomBytes), 'base64url');
    const jwt = (kind: string) => `e30.${Buffer.from(JSON.stringify({ sub: accountId, extras: { kind } })).toString('base64url')}.signature`;
    const directoryToken = jwt('account_directory');
    const ordinaryToken = jwt('terminal');
    let temporarySignInActive = false;
    let logoutAttempts = 0;
    const issue = (directory: boolean) => ({
      challengeId: directory ? 'directory_challenge_rotated' : 'ordinary_challenge_rotated', nonce: 'bm9uY2U',
      audience: { origin: selection.canonicalServerUrl, serverIdentityId: selection.serverIdentityId },
      issuedAt: new Date(0).toISOString(), expiresAt: new Date(60_000).toISOString(),
    });
    const request = async (path: string, init?: RequestInit) => {
      if (path === ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1) {
        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${directoryToken}`);
        return Response.json(directoryAccount(accountId));
      }
      if (path === ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1) {
        expect(init?.method).toBe('POST');
        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${ordinaryToken}`);
        logoutAttempts += 1;
        if (logoutStatus !== 200) return Response.json({}, { status: logoutStatus });
        temporarySignInActive = false;
        return Response.json({ status: 'signed_out' });
      }
      const directory = path.includes('account-directory');
      const body = JSON.parse(String(init?.body));
      if (path.endsWith('/challenge')) {
        expect(body).toEqual(directory ? {} : { expectedAccountId: accountId });
        return Response.json(issue(directory));
      }
      if (path === '/v1/auth' || path === '/v1/auth/account-directory') {
        expect(body).toMatchObject({ publicKey: encodeBase64(locator), proofSuite: 'ml-dsa-65', requireExistingAccount: true });
        expect(await verifyAccountMlDsa65(createKeyChallengeProofSigningInputV3({
          proofSuite: 'ml-dsa-65', purpose: directory ? 'account_directory' : 'account',
          credentialKind: directory ? 'account_directory' : 'terminal', locator,
          challenge: { ...issue(directory), requireExistingAccount: true, ...(directory ? {} : { expectedAccountId: accountId }) },
        }), decodeBase64(body.signature), publicKey)).toBe(true);
        if (!directory) temporarySignInActive = true;
        return Response.json({ token: directory ? directoryToken : ordinaryToken });
      }
      expect(path).toBe(ACCOUNT_RECOVERY_HISTORY_PATH_V1);
      expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${ordinaryToken}`);
      expect(body).toEqual({ homeId: scope.homeId, accountId, locator: binding.ed25519Pk });
      return Response.json({ binding, possessionSignature, historyCapsule: encodeBase64(history, 'base64url') });
    };
    const recovered = await authenticateCliAccountService({
      service: selection, method: { kind: 'key' },
      key: parseCliAccountServiceRecoveryKey(formatRecoveryKey(winningSecret, locator)) ?? undefined,
    }, { request });
    expect(recovered).toMatchObject({ kind: 'authenticated', credential: { token: directoryToken } });
    if (recovered.kind !== 'authenticated') throw new Error('Tagged recovery did not authenticate');

    const labelBinding = { entity: 'account_directory_home', field: 'label', id: 'srv_existing' } as const;
    const dataKey = new Uint8Array(32).fill(23);
    const legacyRecipient = tweetnacl.box.keyPair.fromSecretKey(legacyContentKey).publicKey;
    const label = sealPrivateLabelV1({ mode: 'e2ee', binding: labelBinding, value: 'Existing Home', dataKey,
      recipients: [{ accountId, envelope: {
        encryptedDataKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'private-label', suite: 'legacy', dataKey, recipientPublicKey: legacyRecipient, randomBytes: tweetnacl.randomBytes })),
        recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(legacyRecipient),
      } }], randomBytes: tweetnacl.randomBytes });
    expect(openCliPrivateLabel({ binding: labelBinding, label: projectPrivateLabelForRecipientV1({ stored: label, recipientAccountId: accountId }),
      accountKey: recovered.credential.accountContentPrivateKey,
      readPolicy: { kind: 'account-owned', contentEncryptionMode: 'e2ee' } })).toBe('Existing Home');
    expect(recovered.credential).toHaveProperty('accountContentRoot', winningRoot);
    expect(logoutAttempts).toBe(1);
    expect(temporarySignInActive).toBe(logoutStatus !== 200);
  });

  it.each([
    { status: 200, crossOrigin: false },
    { status: 302, crossOrigin: true },
    { status: 307, crossOrigin: true },
    { status: 307, crossOrigin: false },
  ])('scopes a credential proof redirect ($status, cross-origin=$crossOrigin)', async ({ status, crossOrigin }) => {
    let secondHopRequests = 0;
    let secondHopBodyPresent = false;
    let proofReceived = false;
    let endpoint = '';
    const server = createServer(async (request, response) => {
      if (request.url === ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1) {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(directoryAccount()));
        return;
      }
      if (request.url === '/redirected') {
        secondHopRequests += 1;
        for await (const chunk of request) secondHopBodyPresent ||= chunk.length > 0;
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ token: 'redirected-directory-token' }));
        return;
      }
      if (request.url?.endsWith('/challenge')) {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({
          challengeId: 'challenge_redirect', nonce: 'bm9uY2U',
          audience: { origin: endpoint, serverIdentityId: selection.serverIdentityId },
          issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
        }));
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      proofReceived = typeof body.signature === 'string' && typeof body.publicKey === 'string';
      response.writeHead(status, status === 200
        ? { 'Content-Type': 'application/json' }
        : { Location: `${crossOrigin ? endpoint.replace('127.0.0.1', '127.0.0.2') : endpoint}/redirected` });
      response.end(JSON.stringify({ token: 'restricted-directory-token' }));
    });
    await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing HTTP test address');
    endpoint = `http://127.0.0.1:${address.port}`;
    try {
      const recoveryKey = new Uint8Array(32).fill(7);
      const result = authenticateCliAccountService({
        service: { ...selection, endpoint, canonicalServerUrl: endpoint },
        method: { kind: 'key' }, key: recoveryKey,
      });
      if (status === 200) {
        await expect(result).resolves.toEqual({ kind: 'authenticated', credential: {
          token: 'restricted-directory-token', accountContentPrivateKey: deriveAccountMachineKeyFromRecoverySecret(recoveryKey),
          accountContentRoot: deriveAccountContentRootV2(recoveryKey),
        } });
      } else if (status === 307 && crossOrigin) {
        await expect(result).rejects.toMatchObject({
          name: 'CredentialRequestRedirectError', code: 'credential_request_redirect_refused', retryable: false, status,
        });
      } else {
        await expect(result).resolves.toEqual({ kind: 'authenticated', credential: {
          token: 'redirected-directory-token', accountContentPrivateKey: deriveAccountMachineKeyFromRecoverySecret(recoveryKey),
          accountContentRoot: deriveAccountContentRootV2(recoveryKey),
        } });
      }
      expect(proofReceived).toBe(true);
      expect(secondHopRequests).toBe(status === 200 || crossOrigin && status === 307 ? 0 : 1);
      expect(secondHopBodyPresent).toBe(status === 307 && !crossOrigin);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('applies redirect refusal to an injected request before error mapping', async () => {
    let redirectMode: RequestInit['redirect'];
    const request = async (_path: string, init?: RequestInit) => {
      redirectMode = init?.redirect;
      return new Response(null, { status: 307, headers: { Location: 'https://other.example.test/?secret=private' } });
    };
    await expect(authenticateCliAccountService({
      service: selection, method: { kind: 'key' }, key: new Uint8Array(32).fill(7),
    }, { request })).rejects.toMatchObject({ code: 'credential_request_redirect_refused', retryable: false, status: 307 });
    expect(redirectMode).toBe('manual');
  });

  it('uses the dedicated V2 Account Directory challenge and retains the derived Account content key with its restricted token', async () => {
    let issuedCount = 0;
    const request = vi.fn(async (path: string, init?: RequestInit) => {
      if (path === ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1) return Response.json(directoryAccount());
      if (path.endsWith('/challenge')) return new Response(JSON.stringify({
        challengeId: `directory-challenge-${++issuedCount}`,
        nonce: 'bm9uY2U',
        audience: { origin: selection.canonicalServerUrl, serverIdentityId: selection.serverIdentityId },
        issuedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }), { status: 200 });
      const proof: unknown = JSON.parse(String(init?.body));
      if (issuedCount === 1) {
        expect(proof).toMatchObject({
          challengeId: 'directory-challenge-1', proofSuite: 'ml-dsa-65', signature: expect.stringMatching(/^.{4412}$/),
        });
        expect(proof).not.toHaveProperty('contentPublicKeySig');
        return new Response(JSON.stringify({ error: 'Invalid signature' }), { status: 401 });
      }
      expect(proof).toMatchObject({ challengeId: 'directory-challenge-2', proofSuite: 'ed25519', contentPublicKeySig: expect.any(String) });
      return new Response(JSON.stringify({ token: 'restricted-directory-token' }), { status: 200 });
    });

    const recoveryKey = new Uint8Array(32).fill(7);
    const result = await authenticateCliAccountService({
      service: selection,
      method: { kind: 'key' },
      key: recoveryKey,
    }, { request });

    expect(result).toEqual({ kind: 'authenticated', credential: {
      token: 'restricted-directory-token', accountContentPrivateKey: deriveAccountMachineKeyFromRecoverySecret(recoveryKey),
      accountContentRoot: deriveAccountContentRootV2(recoveryKey),
    } });
    expect(request.mock.calls.map(([path]) => path)).toEqual([
      '/v1/auth/account-directory/challenge',
      '/v1/auth/account-directory',
      '/v1/auth/account-directory/challenge',
      '/v1/auth/account-directory',
      ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1,
    ]);
  });

  it.each([null, 'different-account', 'directory-plain'])('preserves verified Plain custody with prior Account %s', async (priorAccountId) => {
    const token = 'restricted-plain-directory-token';
    const request = async (path: string, init?: RequestInit) => {
      if (path === '/v1/auth/account-directory/challenge') return Response.json({
        challengeId: 'challenge_plain_account', nonce: 'bm9uY2U',
        audience: { origin: selection.canonicalServerUrl, serverIdentityId: selection.serverIdentityId },
        issuedAt: new Date(0).toISOString(), expiresAt: new Date(60_000).toISOString(),
      });
      if (path === '/v1/auth/account-directory') return Response.json({ token });
      expect(path).toBe(ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1);
      expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${token}`);
      return Response.json(directoryAccount('directory-plain', 'plain'));
    };

    const outcome = authenticateCliAccountService({
      service: selection, method: { kind: 'key' }, key: new Uint8Array(32).fill(7),
    }, { request, readPriorCredential: async () => priorAccountId ? {
      token: `e30.${Buffer.from(JSON.stringify({ sub: priorAccountId })).toString('base64url')}.signature`,
      accountContentPrivateKey: new Uint8Array(32).fill(8),
    } : null });
    if (priorAccountId === 'directory-plain') {
      await expect(outcome).rejects.toMatchObject({ code: 'account_mode_downgrade_unverified' });
    } else {
      await expect(outcome).resolves.toEqual({ kind: 'authenticated', credential: { token } });
    }
  });

  it('provisions a new key Account through the exact Directory purpose and returns generated recovery material', async () => {
    const generatedRecoveryKey = new Uint8Array(32).fill(13);
    let proof: Record<string, string> = {};
    const enrollment = freshEnrollment();
    const request = vi.fn(async (path: string, init?: RequestInit) => {
      if (path === enrollmentPath) return enrollment.request(init);
      if (path === ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1) return Response.json(directoryAccount());
      if (path.endsWith('/challenge')) return new Response(JSON.stringify({
        challengeId: 'challenge_new_account',
        nonce: 'bm9uY2U',
        audience: { origin: selection.canonicalServerUrl, serverIdentityId: selection.serverIdentityId },
        issuedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }), { status: 200 });
      proof = JSON.parse(String(init?.body));
      enrollment.created(proof.publicKey!);
      return Response.json({ token: freshDirectoryToken });
    });

    await expect(authenticateCliAccountService({
      service: selection,
      method: { kind: 'key', action: 'provision', mode: 'keyed' },
    }, {
      request,
      randomBytes: () => generatedRecoveryKey,
    })).resolves.toEqual({
      kind: 'authenticated',
      credential: {
        token: freshDirectoryToken,
        accountContentPrivateKey: deriveAccountMachineKeyFromRecoverySecret(generatedRecoveryKey),
        accountContentRoot: deriveAccountContentRootV2(generatedRecoveryKey),
      },
      recoveryKey: generatedRecoveryKey,
    });
    expect(proof).not.toHaveProperty('requireExistingAccount');
    // The Home makes an encrypted Account only with the content key the new key itself vouches for.
    const contentPublicKey = decodeBase64(proof.contentPublicKey ?? '');
    expect(contentPublicKey).toEqual(tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(generatedRecoveryKey)).publicKey);
    expect(verifyAccountContentKeyBindingV1({ accountSigningPublicKey: tweetnacl.sign.keyPair.fromSeed(generatedRecoveryKey).publicKey,
      contentPublicKey, signature: decodeBase64(proof.contentPublicKeySig ?? '') })).not.toBeNull();
  });

  it('finalizes provider OAuth only after the loopback callback repeats the exact Account Service binding', async () => {
    const request = vi.fn(async (path: string) => {
      if (path.includes('/params?')) return new Response(JSON.stringify({
        url: 'https://github.example.test/authorize',
        purpose: 'account_directory',
        credentialTarget: 'account_directory',
        endpointUrl: selection.endpoint,
        endpointServerIdentityId: selection.serverIdentityId,
        canonicalServerUrl: selection.canonicalServerUrl,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }), { status: 200 });
      return new Response(JSON.stringify({ success: true, token: 'oauth-directory-token' }), { status: 200 });
    });
    const result = await authenticateCliAccountService({
      service: selection,
      method: { kind: 'provider', providerId: 'github', action: 'login', mode: 'keyless' },
    }, {
      request,
      randomBytes: () => new Uint8Array(32).fill(9),
      runBrowserCallback: async ({ expected, resolveAuthorizationUrl }) => {
        await resolveAuthorizationUrl('http://127.0.0.1:34567');
        return {
          pending: 'pending_123',
          purpose: 'account_directory',
          credentialTarget: 'account_directory',
          endpointUrl: expected.endpointUrl,
          endpointServerIdentityId: expected.endpointServerIdentityId,
          canonicalServerUrl: expected.canonicalServerUrl,
        };
      },
    });

    expect(result).toEqual({ kind: 'authenticated', credential: { token: 'oauth-directory-token' } });
    expect(request.mock.calls.some(([path]) => path.endsWith('/finalize-keyless'))).toBe(true);
  });

  it.each([
    { action: 'login', refused: false },
    { action: 'provision', refused: false },
    { action: 'provision', refused: true },
  ] as const)('keeps Directory provisioning separate from Home consent ($action, refused=$refused)', async ({ action, refused }) => {
    const finalizations: unknown[] = [];
    const result = await authenticateCliAccountService({
      service: selection,
      method: { kind: 'provider', providerId: 'github', action, mode: 'keyless' },
    }, {
      runBrowserCallback: async ({ expected }) => ({
        ...expected, pending: 'directory-newcomer', provisioning: 'required', provisioningModes: 'plain',
      }),
      request: async (path, init) => {
        if (!path.endsWith('/finalize-keyless')) throw new Error('Unexpected authentication route');
        const body = JSON.parse(String(init?.body));
        finalizations.push(body);
        if (refused) return Response.json({ error: 'not-eligible' }, { status: 403 });
        return body.provisionPlain === true
          ? Response.json({ success: true, token: 'new-directory-token', accountCreated: true })
          : Response.json({ error: 'keyed-authentication-required' }, { status: 403 });
      },
    });

    expect(finalizations).toEqual([expect.objectContaining({ pending: 'directory-newcomer' })]);
    if (action === 'provision') {
      expect(finalizations[0]).toHaveProperty('provisionPlain', true);
      expect(result).toEqual(refused
        ? { kind: 'signup-disabled' }
        : { kind: 'authenticated', credential: { token: 'new-directory-token' } });
    } else {
      expect(finalizations[0]).not.toHaveProperty('provisionPlain');
      expect(result).not.toHaveProperty('credential');
    }
  });

  it('executes an admitted keyed provisioning tuple and returns its recovery key', async () => {
    const operation = createExternalOAuthFinalizeContinuationV1({ providerId: 'github', pending: 'pending_keyed' });
    const challenge = {
      challengeId: 'directory-provision-proof',
      nonce: 'provision-nonce',
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      audience: { origin: selection.canonicalServerUrl, serverIdentityId: selection.serverIdentityId },
    };
    let issued = false;
    const enrollment = freshEnrollment();
    const request = vi.fn(async (path: string, init?: RequestInit) => {
      if (path === enrollmentPath) return enrollment.request(init);
      if (path === ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1) return Response.json(directoryAccount());
      if (path.includes('/params?')) {
        const query = new URL(path, selection.endpoint).searchParams;
        expect(query.get('mode')).toBe('keyed');
        expect(query.get('publicKey')).toBeTruthy();
        expect(query.has('proofHash')).toBe(false);
        return new Response(JSON.stringify({
          url: 'https://github.example.test/authorize',
          purpose: 'account_directory',
          credentialTarget: 'account_directory',
          endpointUrl: selection.endpoint,
          endpointServerIdentityId: selection.serverIdentityId,
          canonicalServerUrl: selection.canonicalServerUrl,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        }), { status: 200 });
      }
      const body: unknown = JSON.parse(String(init?.body));
      if (path === '/v1/auth/challenge') {
        expect(body).toEqual({ continuation: operation });
        issued = true;
        return new Response(JSON.stringify(challenge), { status: 200 });
      }
      expect(path).toBe('/v1/auth/external/github/finalize');
      expect(issued).toBe(true);
      const proof = ExternalOAuthFinalizeAuthRequestSchema.parse(body);
      expect(proof).toMatchObject({ pending: 'pending_keyed', challengeId: challenge.challengeId, proofSuite: 'ed25519' });
      const locator = decodeBase64(proof.publicKey);
      const transcript = createKeyChallengeProofSigningInputV3({
        proofSuite: 'ed25519', purpose: operation.kind, credentialKind: 'account_directory',
        locator, challenge, continuation: operation.digest,
      });
      expect(tweetnacl.sign.detached.verify(transcript, decodeBase64(proof.signature), locator)).toBe(true);
      enrollment.created(proof.publicKey);
      return Response.json({ success: true, token: freshDirectoryToken, accountCreated: true });
    });
    const recoveryKey = new Uint8Array(32).fill(11);

    const result = await authenticateCliAccountService({
      service: selection,
      method: { kind: 'provider', providerId: 'github', action: 'provision', mode: 'keyed' },
    }, {
      request,
      randomBytes: () => recoveryKey,
      runBrowserCallback: async ({ expected, resolveAuthorizationUrl }) => {
        await resolveAuthorizationUrl('http://127.0.0.1:34567');
        return {
          pending: 'pending_keyed',
          purpose: 'account_directory',
          credentialTarget: 'account_directory',
          endpointUrl: expected.endpointUrl,
          endpointServerIdentityId: expected.endpointServerIdentityId,
          canonicalServerUrl: expected.canonicalServerUrl,
        };
      },
    });

    expect(result).toEqual({
      kind: 'authenticated',
      credential: {
        token: freshDirectoryToken,
        accountContentPrivateKey: deriveAccountMachineKeyFromRecoverySecret(recoveryKey),
        accountContentRoot: deriveAccountContentRootV2(recoveryKey),
      },
      recoveryKey,
    });
  });

  async function continueWithGitHub(input: Readonly<{
    action: 'login' | 'provision';
    encryptionMode: 'plain' | 'e2ee';
    finalize: () => Response;
  }>) {
    const paths: string[] = [];
    const outcome = await authenticateCliAccountService({
      service: selection,
      method: { kind: 'provider', providerId: 'github', action: input.action, mode: 'keyed' },
    }, {
      randomBytes: () => new Uint8Array(32).fill(11),
      request: async (path, init) => {
        paths.push(path);
        if (path === ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1) return Response.json(directoryAccount('directory-github', input.encryptionMode));
        if (path === '/v1/auth/challenge') return Response.json(keyChallenge('github-challenge'));
        const proof: Record<string, unknown> = JSON.parse(String(init?.body));
        expect('contentPublicKeySig' in proof).toBe(proof.proofSuite === 'ed25519');
        return input.finalize();
      },
      runBrowserCallback: async ({ expected }) => ({ pending: 'pending_github', ...expected }),
    });
    return { outcome, paths };
  }

  it.each(['login', 'provision'] as const)('keeps the new key away from an Account that already exists (%s)', async (action) => {
    const finalize = () => Response.json({ success: true, token: 'existing-directory-token' });

    expect((await continueWithGitHub({ action, encryptionMode: 'plain', finalize })).outcome)
      .toEqual({ kind: 'authenticated', credential: { token: 'existing-directory-token' } });
    expect((await continueWithGitHub({ action, encryptionMode: 'e2ee', finalize })).outcome)
      .toEqual({ kind: 'key_required' });
  });

  it('does not give a person a recovery key for a new Plain Account', async () => {
    const { outcome } = await continueWithGitHub({ action: 'provision', encryptionMode: 'plain',
      finalize: () => Response.json({ success: true, token: 'new-directory-token', accountCreated: true }) });

    expect(outcome.kind).toBe('authenticated');
    expect('recoveryKey' in outcome).toBe(false);
  });

  it.each(['account key', 'provider'] as const)('still hands over the key of an Account it just made when the service stops answering (%s)', async (way) => {
    const key = new Uint8Array(32).fill(11);
    const enrollment = freshEnrollment();
    const outcome = await authenticateCliAccountService({
      service: selection,
      method: way === 'provider'
        ? { kind: 'provider', providerId: 'github', action: 'provision', mode: 'keyed' }
        : { kind: 'key', action: 'provision', mode: 'keyed' },
    }, {
      randomBytes: () => key,
      request: async (path, init) => {
        if (path === enrollmentPath) return enrollment.request(init);
        if (path === ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1) throw new TypeError('fetch failed');
        if (path === '/v1/auth/challenge' || path === '/v1/auth/account-directory/challenge') return Response.json(keyChallenge('new-account'));
        enrollment.created(JSON.parse(String(init?.body)).publicKey);
        return Response.json({ success: true, token: freshDirectoryToken, accountCreated: true });
      },
      runBrowserCallback: async ({ expected }) => ({ pending: 'pending_github', ...expected }),
    });

    expect(outcome).toEqual({
      kind: 'authenticated',
      credential: {
        token: freshDirectoryToken,
        accountContentPrivateKey: deriveAccountMachineKeyFromRecoverySecret(key),
        accountContentRoot: deriveAccountContentRootV2(key),
      },
      recoveryKey: key,
    });
  });

  describe('when the answer to a sign-up is lost', () => {
    const key = new Uint8Array(32).fill(11);
    const shownKey = formatRecoveryKey(key);
    async function signUp(way: 'account key' | 'provider', service: Readonly<{
      /** The service stores the Account before its answer goes missing. */
      creates: boolean;
      answer: () => Response;
      /** How many questions with the key fail before the service can be reached again. */
      unreachable?: number;
      answers?: readonly string[];
      signal?: AbortSignal;
      refuseEnrollment?: boolean;
    }>) {
      let storedLocator: string | null = null;
      const enrollment = freshEnrollment();
      let unreachable = service.unreachable ?? 0;
      const signUps: string[] = [];
      const keySignIns: Array<Record<string, unknown>> = [];
      const events: string[] = [];
      const answers = [...service.answers ?? []];
      const outcome = await authenticateCliAccountService({
        service: selection,
        method: way === 'provider'
          ? { kind: 'provider', providerId: 'github', action: 'provision', mode: 'keyed' }
          : { kind: 'key', action: 'provision', mode: 'keyed' },
        signal: service.signal,
      }, {
        randomBytes: () => key.slice(),
        request: async (path, init) => {
          if (path === enrollmentPath) return service.refuseEnrollment
            ? Response.json({ error: 'temporary_unavailable' }, { status: 503 })
            : enrollment.request(init);
          if (path === ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1) return Response.json(directoryAccount());
          if (path.endsWith('/challenge')) return Response.json(keyChallenge('sign-up'));
          const body: Record<string, unknown> = JSON.parse(String(init?.body));
          if (path === '/v1/auth/account-directory' && body.requireExistingAccount) {
            keySignIns.push(body);
            if (unreachable-- > 0) throw new TypeError('fetch failed');
            if (body.proofSuite !== 'ed25519') return Response.json({ error: 'Invalid signature' }, { status: 401 });
            return body.publicKey === storedLocator
              ? Response.json({ token: freshDirectoryToken })
              : Response.json({ error: 'account-not-found' }, { status: 401 });
          }
          signUps.push(path);
          if (service.creates) {
            storedLocator = String(body.publicKey);
            enrollment.created(storedLocator);
          }
          return service.answer();
        },
        runBrowserCallback: async ({ expected }) => ({ pending: 'pending_github', ...expected }),
        write: (line) => { events.push(line.includes(shownKey) ? 'key shown' : 'text'); },
        prompt: async (_question, options) => {
          events.push('question');
          options?.signal?.throwIfAborted();
          const answer = answers.shift();
          if (answer === undefined) throw new Error('Unexpected terminal question');
          return answer;
        },
      });
      expect(signUps).toHaveLength(1);
      return { outcome, events, keySignIns, enrollment };
    }
    const lost = () => { throw new TypeError('fetch failed'); };
    const signedIn = {
      kind: 'authenticated',
      credential: {
        token: freshDirectoryToken,
        accountContentPrivateKey: deriveAccountMachineKeyFromRecoverySecret(key),
        accountContentRoot: deriveAccountContentRootV2(key),
      },
      recoveryKey: key,
    };

    it.each([
      { way: 'provider', name: 'connection breaks', answer: lost },
      { way: 'provider', name: 'answer is cut off', answer: () => new Response('{"success":tr') },
      { way: 'provider', name: 'server error', answer: () => new Response('Bad gateway', { status: 502 }) },
      { way: 'provider', name: 'request arrived twice', answer: () => Response.json({ error: 'invalid-pending' }, { status: 400 }) },
      { way: 'account key', name: 'connection breaks', answer: lost },
      { way: 'account key', name: 'server error', answer: () => Response.json({ error: 'internal' }, { status: 500 }) },
    ] as const)('signs in to the new Account and returns its key ($way, $name)', async ({ way, answer }) => {
      const { outcome, events, keySignIns, enrollment } = await signUp(way, { creates: true, answer });

      expect(outcome).toEqual(signedIn);
      expect(enrollment.read()).toMatchObject({ binding: { mlDsa65Pk: expect.any(String), xWingDraft11Pk: expect.any(String) } });
      expect(events).toEqual([]);
      expect(keySignIns.every((request) => request.requireExistingAccount === true)).toBe(true);
    });

    it.each(['provider', 'account key'] as const)('shows the key once before it asks to check again (%s)', async (way) => {
      const { outcome, events } = await signUp(way, { creates: true, answer: lost, unreachable: 2, answers: ['', 'y'] });

      expect(outcome).toEqual({ ...signedIn, recoveryKeyShown: true });
      expect(events.filter((event) => event !== 'text')).toEqual(['key shown', 'question', 'question']);
    });

    it.each([0, 1])('keeps the recovery key visible exactly once when enrollment fails after a lost reply (%i earlier refusals)', async (unreachable) => {
      const { outcome, events } = await signUp('account key', {
        creates: true, answer: lost, unreachable, answers: ['y'], refuseEnrollment: true,
      });
      expect(outcome.kind).not.toBe('authenticated');
      expect(events.filter(event => event === 'key shown')).toHaveLength(1);
    });

    it('leaves the person with the key when they stop checking', async () => {
      const { outcome, events } = await signUp('provider', { creates: true, answer: lost, unreachable: 1, answers: ['n'] });

      expect(outcome).toEqual({ kind: 'account_service_unavailable' });
      expect(events.filter((event) => event !== 'text')).toEqual(['key shown', 'question']);
    });

    // Also the case of a person whose Account existed before: the new key opens nothing and is never shown.
    it.each(['provider', 'account key'] as const)('shows no key when no Account has it (%s)', async (way) => {
      const { outcome, events } = await signUp(way, { creates: false, answer: lost });

      expect(outcome).toEqual({ kind: 'account_service_unavailable' });
      expect(events).toEqual([]);
    });

    it('still shows the key when the person cancels after the request was sent', async () => {
      const controller = new AbortController();
      const { outcome, events } = await signUp('provider', { creates: true, signal: controller.signal, answer: () => {
        controller.abort();
        throw controller.signal.reason;
      } });

      expect(outcome).toEqual({ kind: 'cancelled' });
      expect(events.filter((event) => event !== 'text')).toEqual(['key shown']);
    });
  });

  // Services from before `accountCreated` also can't check this proof: they refuse before they create an Account.
  it('shows no key when an older Account Service refuses the proof of a new Account', async () => {
    const { outcome, paths } = await continueWithGitHub({ action: 'provision', encryptionMode: 'e2ee',
      finalize: () => Response.json({ error: 'invalid-signature' }, { status: 400 }) });

    expect(outcome).toEqual({ kind: 'account_service_unavailable' });
    expect(paths).not.toContain(ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1);
  });

  it('asks only for an existing Account with an entered key and says when there is none', async () => {
    const key = new Uint8Array(32).fill(7);
    const locator = tweetnacl.sign.keyPair.fromSeed(key).publicKey;
    const proofs: Array<Record<string, unknown>> = [];
    const paths: string[] = [];
    const outcome = await authenticateCliAccountService({ service: selection, method: { kind: 'key', action: 'login', mode: 'keyed' }, key }, {
      request: async (path, init) => {
        paths.push(path);
        if (path.endsWith('/challenge')) return Response.json(keyChallenge('entered-key-challenge'));
        const proof: Record<string, unknown> = JSON.parse(String(init?.body));
        proofs.push(proof);
        // The service has no newer signing key for an unknown Account, so only the older proof verifies.
        return Response.json({ error: proof.proofSuite === 'ed25519' ? 'account-not-found' : 'Invalid signature' }, { status: 401 });
      },
    });

    expect(outcome).toEqual({ kind: 'account-not-found' });
    expect(proofs).toMatchObject([
      { proofSuite: 'ml-dsa-65', requireExistingAccount: true },
      { proofSuite: 'ed25519', requireExistingAccount: true },
    ]);
    // The wish is signed too, or the service would refuse the proof.
    const transcript = createKeyChallengeProofSigningInputV3({ proofSuite: 'ed25519', purpose: 'account_directory',
      credentialKind: 'account_directory', locator, challenge: { ...keyChallenge('entered-key-challenge'), requireExistingAccount: true } });
    expect(tweetnacl.sign.detached.verify(transcript, decodeBase64(String(proofs[1]?.signature)), locator)).toBe(true);
    expect(paths).not.toContain(ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1);
  });

  it.each([
    [400, { error: 'Bad Request' }],
    [401, { error: 'Invalid signature' }],
  ] as const)('does not sign in with an entered key when an older Account Service answers %s', async (status, body) => {
    await expect(authenticateCliAccountService({
      service: selection, method: { kind: 'key', action: 'login', mode: 'keyed' }, key: new Uint8Array(32).fill(7),
    }, {
      request: async (path) => path.endsWith('/challenge')
        ? Response.json(keyChallenge('older-service-challenge'))
        : Response.json(body, { status }),
    })).resolves.toEqual({ kind: 'account_service_unavailable' });
  });

  it('does not finalize a provider callback whose exact destination binding changed', async () => {
    const request = vi.fn(async () => new Response(JSON.stringify({
      url: 'https://github.example.test/authorize',
      purpose: 'account_directory', credentialTarget: 'account_directory',
      endpointUrl: selection.endpoint,
      endpointServerIdentityId: selection.serverIdentityId,
      canonicalServerUrl: selection.canonicalServerUrl,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }), { status: 200 }));
    const result = await authenticateCliAccountService({
      service: selection,
      method: { kind: 'provider', providerId: 'github', action: 'login', mode: 'keyless' },
    }, {
      request,
      randomBytes: () => new Uint8Array(32).fill(9),
      runBrowserCallback: async ({ expected, resolveAuthorizationUrl }) => {
        await resolveAuthorizationUrl('http://127.0.0.1:34567');
        return {
          pending: 'pending_123', purpose: 'account_directory', credentialTarget: 'account_directory',
          endpointUrl: expected.endpointUrl,
          endpointServerIdentityId: 'srv_attacker',
          canonicalServerUrl: expected.canonicalServerUrl,
        };
      },
    });

    expect(result).toEqual({ kind: 'identity_mismatch' });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each(['/other-mount', ':9443/mount'])('refuses a provider return to a different address (%s)', async (changedAddress) => {
    const service = { ...selection, endpoint: selection.endpoint + '/mount', canonicalServerUrl: selection.endpoint + '/mount' };
    const request = vi.fn(async () => Response.json({
      url: 'https://github.example.test/authorize',
      purpose: 'account_directory', credentialTarget: 'account_directory',
      endpointUrl: service.endpoint, endpointServerIdentityId: service.serverIdentityId,
      canonicalServerUrl: service.canonicalServerUrl,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }));
    const result = await authenticateCliAccountService({
      service,
      method: { kind: 'provider', providerId: 'github', action: 'login', mode: 'keyless' },
    }, {
      request,
      runBrowserCallback: async ({ expected, resolveAuthorizationUrl }) => {
        await resolveAuthorizationUrl('http://127.0.0.1:34567');
        return {
          pending: 'pending_123', purpose: 'account_directory', credentialTarget: 'account_directory',
          endpointUrl: expected.endpointUrl,
          endpointServerIdentityId: expected.endpointServerIdentityId,
          canonicalServerUrl: selection.endpoint + changedAddress,
        };
      },
    });
    expect(result.kind).toBe('destination_mismatch');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('refuses to send certificate sign-in over HTTP on loopback', async () => {
    const endpoint = 'http://127.0.0.1:8090/mount';
    const request = vi.fn();
    const result = await authenticateCliAccountService({
      service: { ...selection, endpoint, canonicalServerUrl: endpoint },
      method: { kind: 'certificate', action: 'login', mode: 'keyless' },
    }, { request });
    expect(result.kind).toBe('destination_mismatch');
    expect(request).not.toHaveBeenCalled();
  });

  it('threads provider cancellation into the browser callback owner and never finalizes afterward', async () => {
    const controller = new AbortController();
    const request = vi.fn();

    const result = await authenticateCliAccountService({
      service: selection,
      method: { kind: 'provider', providerId: 'github', action: 'login', mode: 'keyless' },
      signal: controller.signal,
    }, {
      request,
      runBrowserCallback: async ({ signal }) => {
        expect(signal).toBe(controller.signal);
        controller.abort();
        const error = new Error('Authentication cancelled');
        error.name = 'AbortError';
        throw error;
      },
    });

    expect(result).toEqual({ kind: 'cancelled' });
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    { error: 'access_denied', page: 'Authentication cancelled', kind: 'cancelled' },
    { error: 'server_error', page: 'Authentication failed', kind: 'account_service_unavailable' },
  ] as const)('says on the page and in the outcome that a provider answered $error, without finalizing', async ({ error, page, kind }) => {
    const loopback = await vi.importActual<typeof import('@/cloud/loopbackOauthPkce')>('@/cloud/loopbackOauthPkce');
    const { captureLoopbackOauthRedirect } = await import('@/cloud/loopbackOauthPkce');
    vi.mocked(captureLoopbackOauthRedirect).mockImplementationOnce(loopback.captureLoopbackOauthRedirect);
    let callbackOrigin = '';
    let shownPage: Promise<string> | null = null;
    const binding = {
      purpose: 'account_directory',
      credentialTarget: 'account_directory',
      endpointUrl: selection.endpoint,
      endpointServerIdentityId: selection.serverIdentityId,
      canonicalServerUrl: selection.canonicalServerUrl,
    };
    const request = vi.fn(async (_path: string, init?: RequestInit) => {
      callbackOrigin = new Headers(init?.headers).get('Origin') ?? '';
      return Response.json({
        url: 'https://github.example.test/authorize', ...binding,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
    });
    // The person's browser: the provider's answer comes back through the service to this computer.
    openBrowserMock.mockImplementationOnce(async () => {
      shownPage = fetch(`${callbackOrigin}/oauth/github?${new URLSearchParams({ ...binding, error })}`).then(response => response.text());
      return true;
    });

    const result = await authenticateCliAccountService({
      service: selection,
      method: { kind: 'provider', providerId: 'github', action: 'login', mode: 'keyless' },
    }, { request });

    expect(await shownPage).toContain(page);
    expect(await shownPage).not.toContain('Successful');
    expect(result).toEqual({ kind });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('prints the authorization link and keeps waiting when no browser can be opened', async () => {
    openBrowserMock.mockResolvedValue(false);
    const request = vi.fn(async (path: string) => {
      if (path.includes('/params?')) return new Response(JSON.stringify({
        url: 'https://github.example.test/authorize?state=abc',
        purpose: 'account_directory',
        credentialTarget: 'account_directory',
        endpointUrl: selection.endpoint,
        endpointServerIdentityId: selection.serverIdentityId,
        canonicalServerUrl: selection.canonicalServerUrl,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }), { status: 200 });
      return new Response(JSON.stringify({ success: true, token: 'headless-directory-token' }), { status: 200 });
    });
    const written: string[] = [];

    const result = await authenticateCliAccountService({
      service: selection,
      method: { kind: 'provider', providerId: 'github', action: 'login', mode: 'keyless' },
    }, { request, randomBytes: () => new Uint8Array(32).fill(3), write: (line) => { written.push(line); } });

    expect(result).toEqual({ kind: 'authenticated', credential: { token: 'headless-directory-token' } });
    expect(written).toContain('https://github.example.test/authorize?state=abc');
    // The answer comes back to a port on this computer, so a browser elsewhere needs that port.
    expect(written.join('\n')).toContain('34567');
    expect(written.join('\n')).not.toContain('any browser');
  });
});
