import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';

import { reloadConfiguration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { resolveExternalActionServerRequestHeaders } from './externalActionExecutionAuthorization';

const target = { kind: 'machine' as const, machineId: 'signing-machine' };
const currentnessPath = '/v1/account/encryption/currentness';
const env = createEnvKeyScope(['HAPPIER_HOME_DIR']);
let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'installation-signing-'));
  env.patch({ HAPPIER_HOME_DIR: home });
  reloadConfiguration();
});
afterEach(async () => {
  env.restore();
  reloadConfiguration();
  await rm(home, { recursive: true, force: true });
});

const rootFor = (installationId: string, kind: 'token' | 'account' = 'token') => ExternalActionExecutionAuthorizationV1Schema.parse({
  v: 1, token: `root-${installationId}`, binding: {
    accountId: 'requester', custodianAccountId: 'installed', serverIdentityId: 'srv_signing_home',
    machineId: target.machineId, installationId, actionId: 'action.invoke', requestId: 'signing-request',
    requestEnvelopeDigest: 'e'.repeat(43), target, accountEncryptionMode: 'plain',
    ...(kind === 'token' ? { principalId: 'requester', credentialId: 'token-credential', grant: API_TOKEN_FULL_GRANT_V1 }
      : { authentication: { kind: 'account', tokenEpoch: 1 } }),
  },
});

/** A caller that was handed no signing key, as the Session transport's deps were; it still names the Home it talks to. */
const read = (authorization: ReturnType<typeof rootFor>, homeIdentityId: string | null = 'srv_signing_home') => resolveExternalActionServerRequestHeaders({
  context: { externalActionExecutionAuthorization: authorization } as never,
  effectActionId: 'action.invoke', method: 'GET', path: currentnessPath, daemonToken: 'installed-daemon-token',
  ...(homeIdentityId === null ? {} : { serverIdentityId: homeIdentityId }),
});

describe('the installation signs for its own admitted root, decided where the headers are made', () => {
  it('signs as the root when the caller passed no key and the root names this installation', async () => {
    const installation = await readOrCreateInstallationIdentity();
    const authorization = rootFor(installation.installationId);
    Object.defineProperty(authorization, 'requesterHttpProjection', { enumerable: false, value: {
      accountId: 'requester', serverId: 'home', serverIdentityId: 'srv_signing_home', serverHttpBaseUrl: 'https://home.test',
      accountEncryptionMode: 'plain', isCurrent: async () => true, createRequestHeaders: async () => null,
    } });
    const signed = read(authorization);
    expect(signed).toMatchObject({ ok: true });
    if (!('headers' in signed)) throw new Error('Expected signed headers');
    expect(Object.keys(signed.headers).some(name => name.toLowerCase() === 'authorization')).toBe(false);
    expect(JSON.stringify(signed.headers)).not.toContain('installed-daemon-token');
    const signature = Object.entries(signed.headers).find(([name]) => name.includes('signature'))?.[1];
    expect(verifyExternalActionMachineRequestV1({ authorizationToken: authorization.token, target,
      installationId: installation.installationId, requestId: authorization.binding.requestId, effectActionId: 'action.invoke',
      method: 'GET', path: currentnessPath, body: undefined, signature: signature!,
      publicKey: Buffer.from(readInstallationMlDsa65PublicKey(installation), 'base64url') })).toBe(true);
  });

  it('keeps the lender bearer out of a guest Workflow message step’s currentness request', async () => {
    const installation = await readOrCreateInstallationIdentity();
    const root = rootFor(installation.installationId, 'account');
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
      ...root,
      binding: {
        ...root.binding,
        actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
        restrictedTarget: true,
        enrolledWorkflowRunStep: { runId: 'pressed-run', creationKey: root.binding.requestId, pressed: true },
      },
    });
    const sessionTarget = { kind: 'session' as const, sessionId: 'guest-session' };
    const signed = resolveExternalActionServerRequestHeaders({
      context: { externalActionExecutionAuthorization: authorization, externalActionTarget: sessionTarget },
      effectActionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
      method: 'GET',
      path: currentnessPath,
      daemonToken: 'installed-daemon-token',
      serverIdentityId: 'srv_signing_home',
    });
    if (!signed.ok) throw new Error('Expected signed headers');
    const signature = Object.entries(signed.headers).find(([name]) => name.includes('signature'))?.[1];
    expect(verifyExternalActionMachineRequestV1({
      authorizationToken: authorization.token, target: sessionTarget, installationId: installation.installationId,
      requestId: authorization.binding.requestId, effectActionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
      method: 'GET', path: currentnessPath, body: undefined, signature: signature!,
      publicKey: Buffer.from(readInstallationMlDsa65PublicKey(installation), 'base64url'),
    })).toBe(true);
    expect(signed.headers).not.toHaveProperty('Authorization');
  });

  it('preserves the installed bearer on an enrolled Workflow Session start', async () => {
    const installation = await readOrCreateInstallationIdentity();
    const root = rootFor(installation.installationId, 'account');
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
      ...root,
      binding: {
        ...root.binding,
        actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
        restrictedTarget: true,
        enrolledWorkflowRunStep: { runId: 'pressed-run', creationKey: root.binding.requestId, pressed: true },
      },
    });
    expect(resolveExternalActionServerRequestHeaders({
      context: { externalActionExecutionAuthorization: authorization, externalActionTarget: target },
      effectActionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
      method: 'POST',
      path: '/v1/sessions',
      daemonToken: 'installed-daemon-token',
      serverIdentityId: 'srv_signing_home',
    })).toMatchObject({ ok: true, headers: { Authorization: 'Bearer installed-daemon-token' } });
  });

  it('refuses, with no signature, a root that names another installation', async () => {
    await readOrCreateInstallationIdentity();
    expect(read(rootFor('another-installation'))).toMatchObject({ ok: false, reason: 'signing_key_missing' });
  });

  it('refuses a root for one Home when the caller talks to another Home, or names none, before any signature is made', async () => {
    const installation = await readOrCreateInstallationIdentity();
    const authorization = rootFor(installation.installationId);
    expect(read(authorization, 'srv_another_home')).toMatchObject({ ok: false, reason: 'dependency_home_identity_mismatch' });
    expect(read(authorization, null)).toMatchObject({ ok: false, reason: 'dependency_home_identity_mismatch' });
  });
});
