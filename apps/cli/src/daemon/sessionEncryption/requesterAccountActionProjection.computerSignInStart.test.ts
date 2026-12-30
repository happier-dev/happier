import { describe, expect, it } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import type { StoredCredentials } from '@/persistence';
import { startsOnComputerSignIn } from './requesterAccountActionProjection';

const signIn = (accountId: string) =>
  `header.${Buffer.from(
    JSON.stringify({
      sub: accountId,
      provenance: { v: 1, kind: 'account', authority: 'present_user' },
    }),
  ).toString('base64url')}.signature`;

/** A start the person's app sent, as Home admitted it on the computer of `custodianAccountId`. */
function appStart(
  input: Readonly<{
    accountId: string;
    custodianAccountId: string;
    apiToken?: boolean;
    askedBySession?: boolean;
    /** The person whose message the asking Session was working on. */
    turnRequester?: string;
  }>,
) {
  const principal = input.apiToken
    ? {
        principalId: input.accountId,
        credentialId: '00000000-0000-4000-8000-000000000034',
        grant: API_TOKEN_FULL_GRANT_V1,
      }
    : { authentication: { kind: 'account' as const, tokenEpoch: 1 } };
  return ExternalActionExecutionAuthorizationV1Schema.parse({
    v: 1,
    token: 'home-invocation',
    binding: {
      accountId: input.accountId,
      ...principal,
      actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
      requestId: 'request',
      requestEnvelopeDigest: 'A'.repeat(43),
      serverIdentityId: 'srv_home',
      target: { kind: 'machine', machineId: 'machine' },
      custodianAccountId: input.custodianAccountId,
      accountEncryptionMode: 'plain',
      machineId: 'machine',
      installationId: 'installation',
      ...(input.askedBySession
        ? {
            sessionActionOrigin: {
              v: 1,
              caller: { kind: 'session', sessionId: 'asking-session', starterDepth: 0, turnDepth: 0 },
              sourceTurnId: 'turn',
              sourceInputId: 'input',
              callerPermissionMode: 'default',
              requestId: 'request',
              ...(input.turnRequester
                ? {
                    actionRequestAttributionV1: {
                      requestRef: 'input',
                      requester: { serverId: 'srv_home', accountId: input.turnRequester },
                      persona: { serverId: 'srv_home', sessionId: 'asking-session' },
                      origin: null,
                    },
                  }
                : {}),
            },
            sessionActionSource: { machineId: 'machine', installationId: 'installation' },
          }
        : {}),
    },
  });
}

const published = (
  contentKeyFingerprint: string | null,
): AccountEncryptionCurrentnessResponse => ({
  mode: contentKeyFingerprint ? 'e2ee' : 'plain',
  version: 1,
  signingKeyFingerprint: null,
  contentKeyFingerprint,
  updatedAt: 1,
});

/** The content-key fingerprint Home publishes for an Account whose keys are `credentials`. */
function fingerprintOf(credentials: StoredCredentials): string {
  const material = resolveCliAccountScopedCryptoMaterial(
    credentials,
    'exclude',
  );
  if (!material || material.type === 'contentRoot')
    throw new Error('test keys must be an ordinary Account secret');
  const snapshot = createAccountScopedCryptoMaterialSnapshotV1({
    accountEncryptionMode: 'e2ee',
    material,
  });
  return convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
    snapshot.contentPublicKeyFingerprint,
  );
}

describe('an app start on the person’s own computer', () => {
  const plainComputer: StoredCredentials = {
    token: signIn('alice'),
    encryption: null,
  };
  const keys = (fill: number): StoredCredentials => ({
    token: signIn('alice'),
    encryption: { type: 'legacy', secret: new Uint8Array(32).fill(fill) },
  });

  it.each([
    {
      name: 'runs on the computer’s sign-in for the same Account',
      authorization: appStart({
        accountId: 'alice',
        custodianAccountId: 'alice',
      }),
      stored: plainComputer,
      currentness: published(null),
      expected: true,
    },
    {
      name: 'runs on the computer’s sign-in when the person’s own Session asked for it',
      authorization: appStart({
        accountId: 'alice',
        custodianAccountId: 'alice',
        askedBySession: true,
      }),
      stored: keys(7),
      currentness: published(fingerprintOf(keys(7))),
      expected: true,
    },
    {
      // Whose request it is travels with the new Session's first message, not with the sign-in.
      name: 'runs on the computer’s sign-in when a guest’s message made the person’s own Session ask',
      authorization: appStart({
        accountId: 'alice',
        custodianAccountId: 'alice',
        askedBySession: true,
        turnRequester: 'guest',
      }),
      stored: keys(7),
      currentness: published(fingerprintOf(keys(7))),
      expected: true,
    },
    {
      name: 'keeps another person’s sign-in when their Session asked for it',
      authorization: appStart({
        accountId: 'bob',
        custodianAccountId: 'alice',
        askedBySession: true,
      }),
      stored: plainComputer,
      currentness: published(null),
      expected: false,
    },
    {
      name: 'keeps the API token it was admitted with',
      authorization: appStart({
        accountId: 'alice',
        custodianAccountId: 'alice',
        apiToken: true,
      }),
      stored: plainComputer,
      currentness: published(null),
      expected: false,
    },
    {
      name: 'keeps its own sign-in on another person’s computer',
      authorization: appStart({
        accountId: 'bob',
        custodianAccountId: 'alice',
      }),
      stored: plainComputer,
      currentness: published(null),
      expected: false,
    },
    {
      name: 'keeps its own sign-in when the computer is signed in to another Account',
      authorization: appStart({
        accountId: 'alice',
        custodianAccountId: 'alice',
      }),
      stored: { token: signIn('carol'), encryption: null },
      currentness: published(null),
      expected: false,
    },
    {
      name: 'runs on the computer’s sign-in when its keys are the ones Home publishes',
      authorization: appStart({
        accountId: 'alice',
        custodianAccountId: 'alice',
      }),
      stored: keys(7),
      currentness: published(fingerprintOf(keys(7))),
      expected: true,
    },
    {
      name: 'keeps its own sign-in when the computer’s keys are not the ones Home publishes',
      authorization: appStart({
        accountId: 'alice',
        custodianAccountId: 'alice',
      }),
      stored: keys(7),
      currentness: published(fingerprintOf(keys(8))),
      expected: false,
    },
    {
      name: 'keeps its own sign-in when the computer holds no keys for an encrypted Account',
      authorization: appStart({
        accountId: 'alice',
        custodianAccountId: 'alice',
      }),
      stored: plainComputer,
      currentness: published(fingerprintOf(keys(8))),
      expected: false,
    },
  ])('$name', async ({ authorization, stored, currentness, expected }) => {
    expect(
      await startsOnComputerSignIn(
        { authorization, accountEncryptionCurrentness: currentness },
        stored,
      ),
    ).toBe(expected);
  });
});
