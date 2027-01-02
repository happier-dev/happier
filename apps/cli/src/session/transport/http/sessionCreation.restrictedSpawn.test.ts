import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { AxiosError } from 'axios';
import {
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  type ExternalActionExecutionAuthorizationV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import {
  decodeExternalActionHttpBodyV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { deriveRestrictedSpawnSessionCreationTagV1, projectConnectedServiceSessionGrantContentV1,
  sealRestrictedSpawnSelectedGrantsV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { PluginConnectedAccountAuthenticationV2Schema, resolveConnectedAccountExportDeclarationV1 }
  from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { PLUGIN_MANIFEST as CLAUDE_MANIFEST } from '@happier-dev/plugins-claude/manifest';
import { PLUGIN_MANIFEST as CODEX_MANIFEST } from '@happier-dev/plugins-codex/manifest';
import { createBrokerRentalSessionSignInSignatureInputV1, sealBrokerRentalSessionSignInV1 } from '@happier-dev/protocol/broker/brokerRentalReceiptV1';
import { deriveManagedRestrictedMachineIdV1 } from '@happier-dev/protocol/machines/enrollmentV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { machineSecretGrantSubjectKey } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { computeSessionSecretGrantRequestDigestV1, sealMachineSessionSecretGrantV1,
  SessionSecretGrantRequestV1Schema } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';

import { createExternalActionAuthorizedRequestHeaders } from '@/api/externalActionExecutionAuthorization';

import { commitRestrictedDaemonSessionBirth, readRestrictedSessionHttpAuthority } from '@/daemon/spawn/commitRestrictedDaemonSessionBirth';
import { HttpStatusError } from '@/api/client/httpStatusError';
import { SessionCreationCorrespondenceConflictError } from '@/api/session/sessionCreationCorrespondenceConflictError';
import {
  SessionInitialAccessServerError,
  SessionTeamCredentialBindingRejectedError,
  SessionTeamCredentialBindingUpdateRequiredError,
} from '@/api/session/sessionCreationInitialAccess';
import { SessionCreationInitialTriggerError } from '@/api/session/sessionCreationInitialTriggerError';
import { SessionCreationPlacementError } from '@/api/session/sessionCreationPlacementError';
import {
  readSessionCreationTerminalSpawnErrorDetail,
  SessionCreationHomeRefusalError,
  SessionCreationManagerRefusedError,
} from '@/api/session/sessionCreationTerminalSpawnErrorDetail';
import { SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { SESSION_RECORD_ASSOCIATION_CONFLICT } from '@happier-dev/protocol/sessions/listing/recordHistory';
import { SESSION_MANAGED_TARGET_BUSY_CODE } from '@happier-dev/protocol/spawnSession';
import { SESSION_METADATA_PRIVACY_UPGRADE_REQUIRED_CODE } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { buildSessionCreationTerminalSpawnErrorResult } from '@/daemon/sessions/onHappySessionWebhook';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { readInstalledRestrictedSessionGrants } from './restrictedSessionGrantRead';
import { postSessionCreationRequest } from './sessionCreation';
import type { HomeReadConnection } from '@/api/client/retryHomeOperation';

const binding = {
  serverIdentityId: 'home', accountId: 'requester', custodianAccountId: 'custodian',
  actionId: 'session.spawn_new', requestId: 'request', requestEnvelopeDigest: 'a'.repeat(64), machineId: 'machine', installationId: 'installation',
} as const;

describe('installed Restricted Session birth', () => {
  it.each(['restart', 'reply lost after commit'] as const)('replays the exact restricted birth after %s', async fault => {
    const rows = new Map<string, string>();
    const exchanges: unknown[] = [];
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      exchanges.push(body);
      if (exchanges.length === 1 && fault === 'restart') {
        res.writeHead(503, { 'Content-Type': 'text/plain', 'X-Happier-Retry-Reason': 'server_restarting', 'Retry-After': '1' });
        res.end('Restarting');
        return;
      }
      const created = !rows.has(body.tag);
      if (created) rows.set(body.tag, 'born-session');
      if (exchanges.length === 1) {
        req.socket.destroy();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ created, session: { id: rows.get(body.tag) } }));
    }).listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing fixture address');
      const online = { phase: 'online', lastConnectedAt: 1 } as const;
      const homeReadConnection: HomeReadConnection = {
        read: () => online,
        subscribe: listener => { listener({ ...online, lastConnectedAt: 2 }); return () => {}; },
      };
      const request = {
        serverUrl: `http://127.0.0.1:${address.port}`, token: 'fixture-installed', restrictedSpawn: binding,
        body: { metadata: { path: '/work/repo' } }, authorizeRequest: () => ({ Authorization: 'Bearer fixture-installed' }),
        homeReadConnection, signal: new AbortController().signal, validateStatus: () => true,
      };
      await expect(postSessionCreationRequest(request)).resolves.toMatchObject({ status: 200,
        data: { created: fault === 'restart', session: { id: 'born-session' } } });
      expect(exchanges).toHaveLength(2);
      expect(exchanges[0]).toEqual(exchanges[1]);
      expect([...rows.keys()]).toEqual([deriveRestrictedSpawnSessionCreationTagV1(binding)]);
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });

  it.each([
    {
      name: 'manager refusal', status: 403,
      requestFields: { manager: { sessionId: 'lead-session', setByAnotherPerson: true } },
      response: { ok: false, error: 'manager_forbidden', reason: 'input' },
      errorClass: SessionCreationManagerRefusedError,
      fields: { refusal: { ok: false, error: 'manager_forbidden', reason: 'input' } },
    },
    {
      name: 'Discussion launch refusal', status: 409,
      response: { error: 'discussion_participant_launch_unavailable' },
      errorClass: HttpStatusError, fields: { code: 'discussion_participant_launch_unavailable' },
    },
    {
      name: 'correspondence conflict', status: 409,
      response: { error: SESSION_RECORD_ASSOCIATION_CONFLICT },
      errorClass: SessionCreationCorrespondenceConflictError, fields: { code: 'creation_conflict' },
    },
    {
      name: 'Team binding update requirement', status: 409,
      response: { error: 'update_required', kind: 'update_required', operation: 'session.spawn_new',
        component: 'server', reason: 'session_team_credential_binding_update_required' },
      errorClass: SessionTeamCredentialBindingUpdateRequiredError, fields: { code: 'update_required' },
    },
    {
      name: 'Team binding refusal', status: 503,
      requestFields: { teamCredentialBindings: [{ teamId: 'team', resourceId: 'resource', resourceRevision: 7 }] },
      response: { error: 'resource_changed' },
      errorClass: SessionTeamCredentialBindingRejectedError,
      fields: { code: 'session_team_credential_binding_rejected', reason: 'resource_changed' },
    },
    {
      name: 'content root upgrade', status: 409,
      response: { error: SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE },
      errorClass: HttpStatusError, fields: { code: SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE },
    },
    {
      name: 'metadata privacy upgrade', status: 409,
      response: { error: 'Upgrade this Session format', code: SESSION_METADATA_PRIVACY_UPGRADE_REQUIRED_CODE },
      errorClass: SessionCreationHomeRefusalError, fields: { code: SESSION_METADATA_PRIVACY_UPGRADE_REQUIRED_CODE },
    },
    {
      name: 'managed target busy', status: 409,
      response: { error: SESSION_MANAGED_TARGET_BUSY_CODE },
      errorClass: HttpStatusError, fields: { code: SESSION_MANAGED_TARGET_BUSY_CODE },
    },
    {
      name: 'initial trigger refusal', status: 409,
      response: { error: 'initial_trigger_admission_failed', code: 'target_unavailable' },
      errorClass: SessionCreationInitialTriggerError, fields: { code: 'target_unavailable' },
    },
    {
      name: 'initial access refusal', status: 503,
      response: { error: 'recipient_changed' },
      errorClass: SessionInitialAccessServerError, fields: { code: 'recipient_changed', status: 503 },
    },
    {
      name: 'confirmed rollback', status: 503,
      response: { error: 'database_transaction_conflict_exhausted', statusCode: 503 },
      errorClass: HttpStatusError, fields: { code: 'database_transaction_conflict_exhausted' },
    },
    {
      name: 'invalid placement', status: 400,
      response: { error: 'invalid-params', code: 'invalid-session-organization-placement' },
      errorClass: SessionCreationPlacementError, fields: { code: 'organization_invalid' },
    },
    {
      name: 'named Home refusal', status: 403,
      response: { error: 'credential_scope_denied' },
      errorClass: SessionCreationHomeRefusalError, fields: { code: 'credential_scope_denied' },
    },
    {
      name: 'named 503 reply', status: 503,
      response: { error: 'session_capacity_exhausted' },
      errorClass: AxiosError, handlesStatusInCaller: true,
      fields: { code: 'ERR_BAD_RESPONSE', response: { status: 503, data: { error: 'session_capacity_exhausted' } } },
    },
  ])('delivers $name through either Axios status policy without waiting for a reconnect', async ({
    status, requestFields, response, errorClass, fields, handlesStatusInCaller,
  }) => {
    let requests = 0;
    const server = createServer((req, res) => {
      requests++;
      req.resume();
      res.writeHead(status, {
        'Content-Type': 'application/json',
        // A confirmed refusal takes priority even when a gateway marks the response for retry.
        ...(status === 503 ? { 'X-Happier-Retry-Reason': 'server_restarting', 'Retry-After': '1' } : {}),
      }).end(JSON.stringify(response));
    }).listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing fixture address');
      const request = {
        serverUrl: `http://127.0.0.1:${address.port}`,
        token: 'fixture-installed', restrictedSpawn: binding,
        body: { metadata: { path: '/work/repo' }, ...requestFields },
        authorizeRequest: () => ({ Authorization: 'Bearer fixture-installed' }),
        homeReadConnection: {
          read: () => ({ phase: 'online', lastConnectedAt: 1 } as const),
          subscribe: () => { throw new Error('A confirmed refusal must not wait for Home'); },
        },
        signal: new AbortController().signal,
      };
      for (const validateStatus of [undefined, () => true]) {
        const outcome = postSessionCreationRequest({ ...request, validateStatus });
        if (handlesStatusInCaller && validateStatus) {
          await expect(outcome).resolves.toMatchObject({ status, data: response });
        } else {
          await expect(outcome).rejects.toBeInstanceOf(errorClass);
          await expect(outcome).rejects.toMatchObject(fields);
        }
      }
      expect(requests).toBe(2);
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });

  it('only opens revision-pinned Saved Secrets for the just-born Session through its signed grant read', async () => {
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(17));
    const seed = new Uint8Array(32).fill(23);
    const recipient = await createXWingDraft11Recipient(seed);
    recipient.secretKey.fill(0);
    const sessionId = 'installed-session';
    const signed = { ...binding, target: { kind: 'machine', machineId: binding.machineId },
      accountEncryptionMode: 'plain', authentication: { kind: 'account', tokenEpoch: 1 } } as const;
    const authorization = { v: 1, token: 'fixture-action', binding: signed } satisfies ExternalActionExecutionAuthorizationV1;
    const sealRevision = (resourceRevision: number, value: string, resourceId = 'secret-resource') => sealMachineSessionSecretGrantV1({ sessionCipher: null,
      issuer: { homeId: binding.serverIdentityId, accountId: binding.accountId },
      subject: { v: 1, kind: 'session', sessionId, machineId: binding.machineId, installationId: binding.installationId,
        credential: { kind: 'savedSecret', resourceId, resourceRevision } },
      installationXWingPublicKey: recipient.publicKey, content: { kind: 'savedSecret', value }, randomBytes,
    });
    const grant = await sealRevision(7, 'session-only');
    let response: unknown = { ok: true, grants: [] };
    let status = 200;
    const proofs: boolean[] = [];
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const frame = decodeExternalActionHttpBodyV1(JSON.parse(Buffer.concat(chunks).toString()));
      const parsed = SessionSecretGrantRequestV1Schema.safeParse(frame?.body);
      if (frame && parsed.success && parsed.data.operation === 'read') {
        const { proof, ...body } = parsed.data;
        const signature = frame.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
        proofs.push(req.method === 'POST' && req.url === `/v1/sessions/${sessionId}/machine-secret-grants`
          && sessTargetMatches(body) && typeof signature === 'string' && verifyExternalActionMachineRequestV1({
            authorizationToken: authorization.token, effectActionId: binding.actionId, target: signed.target,
            installationId: binding.installationId, requestId: binding.requestId, method: 'POST', path: req.url,
            body: parsed.data, publicKey: installation.publicKey, signature,
          }) && verifyMachineInstallationProof({ proof, publicKey: Buffer.from(installation.publicKey).toString('base64url'),
            payload: { version: 1, accountId: binding.custodianAccountId, machineId: binding.machineId, installationId: binding.installationId,
              sessionSecretGrant: { requestBodyDigest: computeSessionSecretGrantRequestDigestV1(body) } } }));
      }
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(response));
    }).listen(0, '127.0.0.1');
    function sessTargetMatches(body: { sessionId: string; machineId: string; installationId: string }) {
      return body.sessionId === sessionId && body.machineId === binding.machineId && body.installationId === binding.installationId;
    }
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing fixture address');
      const read = (credentials: Parameters<typeof readInstalledRestrictedSessionGrants>[0]['credentials'] = [grant.credential]) => readInstalledRestrictedSessionGrants({ readSessionCipher: async () => null, sessionId, binding,
        serverUrl: `http://127.0.0.1:${address.port}`, installationPrivateKey: Buffer.from(installation.secretKey).toString('base64url'),
        installationXWingSeed: seed, credentials,
        authorizeRequest: request => createExternalActionAuthorizedRequestHeaders({ ...request, authorization,
          effectActionId: binding.actionId, target: signed.target, installationId: binding.installationId, privateKey: installation.secretKey }),
      });
      await expect(read()).resolves.toEqual({ missing: [grant.credential] });
      response = { ok: true, grants: [{ ...grant, installationId: 'replacement' }] };
      await expect(read()).resolves.toBeNull();
      response = { ok: true, grants: [{ ...grant, credential: { ...grant.credential, resourceRevision: 8 } }] };
      await expect(read()).resolves.toBeNull();
      for (const other of [await sealRevision(6, 'before the start'), await sealRevision(8, 'another secret', 'other-resource')]) {
        response = { ok: true, grants: [other] };
        await expect(read()).resolves.toEqual({ missing: [grant.credential] });
      }
      response = { ok: true, grants: [grant] };
      const opened = await read();
      if (!opened || 'withheld' in opened || 'missing' in opened || 'refusal' in opened || 'projectAuthenticationFailure' in opened) {
        throw new Error('Expected the opened grants');
      }
      expect([...opened.values()]).toEqual([{ kind: 'savedSecret', value: 'session-only' }]);
      // The person changed the secret since, and their own device brought the new value for this Session.
      response = { ok: true, grants: [await sealRevision(9, 'changed since')] };
      const changed = await read();
      expect(changed instanceof Map && [...changed]).toEqual([[machineSecretGrantSubjectKey(grant), { kind: 'savedSecret', value: 'changed since' }]]);
      expect(proofs).toEqual(Array.from({ length: 7 }, () => true));
      status = 403;
      response = { ok: false, error: 'machine_unavailable' };
      await expect(read()).resolves.toEqual({ refusal: response });
      response = { error: 'credential_scope_denied' };
      await expect(read()).resolves.toEqual({ refusal: response });
      status = 404;
      response = { ok: false, error: 'grant_missing' };
      await expect(read()).resolves.toEqual({ refusal: response });
      status = 200;
      const credential = { kind: 'teamCredential', teamId: 'team', resourceId: 'share', resourceRevision: 7 } as const;
      const teamSubject = { v: 1, kind: 'session', sessionId, machineId: binding.machineId, installationId: binding.installationId, credential };
      response = { ok: true, grants: [], withheld: [{ subject: teamSubject, reason: 'resource_changed' }] };
      await expect(read([credential])).resolves.toEqual({ withheld: 'resource_changed' });
      await expect(read()).resolves.toEqual({ missing: [grant.credential] });
    } finally {
      seed.fill(0);
      installation.secretKey.fill(0);
      server.close();
      server.closeAllConnections();
    }
  });

  it('signs and sends the lead with the admitted spawn tag and preserves Home’s refusal', async () => {
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(17));
    const authorization = {
      v: 1,
      token: 'fixture-action',
      binding: {
        ...binding,
        authentication: { kind: 'account', tokenEpoch: 1 },
        accountEncryptionMode: 'plain',
        target: { kind: 'machine', machineId: binding.machineId },
      },
    } satisfies ExternalActionExecutionAuthorizationV1;
    const received: Array<Readonly<{ body: unknown; method: string | undefined; path: string | undefined }>> = [];
    let status = 200;
    const refusal = { ok: false, error: 'manager_forbidden', reason: 'input' } as const;
    const policyRefusal = { error: 'invalid-params', code: 'storage_policy_requires_e2ee' } as const;
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      received.push({ body: JSON.parse(Buffer.concat(chunks).toString()), method: req.method, path: req.url });
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(status === 200
        ? { created: true, session: { id: 'born-session', encryptionMode: 'plain' } }
        : status === 400 ? policyRefusal : refusal));
    }).listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing fixture address');
      const admitted = { ...authorization, requesterHttpProjection: {
        accountId: binding.accountId,
        serverId: 'server',
        isCurrent: async () => true,
        serverIdentityId: binding.serverIdentityId,
        accountEncryptionMode: 'plain' as const,
        serverHttpBaseUrl: `http://127.0.0.1:${address.port}`,
        createRequestHeaders: async (request: Readonly<{ method: string; path: string; body?: unknown }>) =>
          createExternalActionAuthorizedRequestHeaders({
            ...request,
            authorization,
            effectActionId: binding.actionId,
            target: authorization.binding.target,
            installationId: binding.installationId,
            privateKey: installation.secretKey,
          }),
      } };
      const token = 'fixture-installed';
      const authority = readRestrictedSessionHttpAuthority(admitted, token);
      if (!authority) throw new Error('Missing fixture authority');
      const manager = { sessionId: 'lead-session', setByAnotherPerson: true } as const;
      const request = { authorization: admitted, authority, token, metadata: { path: '/work/repo', host: 'runner' }, manager };
      await expect(commitRestrictedDaemonSessionBirth(request)).resolves.toMatchObject({ sessionId: 'born-session' });
      expect(received).toHaveLength(1);
      const observed = received[0];
      if (!observed?.method || !observed.path) throw new Error('Missing fixture request');
      const frame = decodeExternalActionHttpBodyV1(observed.body);
      if (!frame) throw new Error('Expected the signed Action HTTP frame');
      expect(frame.body).toMatchObject({
        tag: deriveRestrictedSpawnSessionCreationTagV1(binding), metadataLayoutVersion: 1, manager,
      });
      expect(frame.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(authorization.token);
      const signature = frame.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
      expect(typeof signature === 'string' && verifyExternalActionMachineRequestV1({
        authorizationToken: authorization.token,
        effectActionId: binding.actionId,
        target: authorization.binding.target,
        installationId: binding.installationId,
        requestId: binding.requestId,
        method: observed.method,
        path: observed.path,
        body: frame.body,
        publicKey: installation.publicKey,
        signature,
      })).toBe(true);
      status = 403;
      const result = await commitRestrictedDaemonSessionBirth(request).catch(readSessionCreationTerminalSpawnErrorDetail);
      expect(result).toMatchObject({ refusal });
      if (!result || !('kind' in result)) throw new Error('Expected the terminal birth failure');
      expect(SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure(buildSessionCreationTerminalSpawnErrorResult(result))))
        .toEqual({ type: 'error', code: refusal.error, details: refusal, retryable: false, effectAttempted: false });
      expect(decodeExternalActionHttpBodyV1(received[1]?.body)?.body).toEqual(frame.body);

      status = 400;
      const policyError = await commitRestrictedDaemonSessionBirth(request).catch(readSessionCreationTerminalSpawnErrorDetail);
      if (!policyError || !('kind' in policyError)) throw new Error('Expected the Home policy refusal');
      expect(SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure(buildSessionCreationTerminalSpawnErrorResult(policyError))))
        .toMatchObject({ type: 'error', code: 'spawn_failed', retryable: false, launchError: { code: policyRefusal.code } });
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });
  it("reopens a rented computer's Session sign-in through its retained Home grant", async () => {
    const seed = new Uint8Array(32).fill(41);
    const recipient = await createXWingDraft11Recipient(seed);
    recipient.secretKey.fill(0);
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(42));
    const { serverIdentityId: homeId, accountId, custodianAccountId, installationId } = binding;
    const managedId = 'ac65d270-0da8-4734-a083-42598d4bdf73';
    const machineId = deriveManagedRestrictedMachineIdV1({ homeId, accountId: custodianAccountId, managedId, installationId });
    const target = { kind: 'machine', machineId } as const;
    const signed = { ...binding, machineId, target, accountEncryptionMode: 'plain',
      authentication: { kind: 'account', tokenEpoch: 1 } } as const;
    const authorization = { v: 1, token: 'fixture-action', binding: signed } satisfies ExternalActionExecutionAuthorizationV1;
    const sessionId = 'rented-session';
    const facts = { installationId, installationMlDsa65PublicKey: Buffer.from(installation.publicKey).toString('base64url'),
      installationXWingPublicKey: Buffer.from(recipient.publicKey).toString('base64url') };
    const credential = { kind: 'connectedService' as const, accountId: 'rented-account',
      service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } };
    const scope = { kind: 'rental-session-sign-in' as const, homeId, accountId, managedId, machineId, installationId, sessionId,
      ref: { service: credential.service, accountId: credential.accountId }, authenticationModeId: 'oauth',
      brokerId: 'broker', operationId: 'f948908b-3752-4e16-a619-76eb82e3372f',
      entryDigest: Buffer.alloc(32, 3).toString('base64url'),
      installationMlDsa65Pk: facts.installationMlDsa65PublicKey, installationXWingPk: facts.installationXWingPublicKey };
    const payload = { v: 1 as const, values: { accessToken: 'rented-access' } };
    const sealedCredential = await sealBrokerRentalSessionSignInV1({
      scope, credential: payload, recipientXWingPublicKey: recipient.publicKey, randomBytes,
    });
    const brokerSeed = new Uint8Array(32).fill(43);
    const receiptPublicKey = Buffer.from(await deriveAccountMlDsa65PublicKey(brokerSeed)).toString('base64url');
    const message = createBrokerRentalSessionSignInSignatureInputV1(scope, sealedCredential);
    const signature = Buffer.from(await signAccountMlDsa65(message, brokerSeed, randomBytes)).toString('base64url');
    const forged = Buffer.from(await signAccountMlDsa65(message, seed, randomBytes)).toString('base64url');
    const seal = async (signature: string) => {
      const grants = await sealRestrictedSpawnSelectedGrantsV1({ sessionCipher: null, binding: signed, sessionId, randomBytes,
        installation: facts, selected: [{ credential, open: async () => ({ kind: 'brokerConnectedService', authenticationModeId: 'oauth',
          credentialRevision: `csr_${'b'.repeat(22)}`, packet: { scope, sealedCredential, signature } }) }],
      });
      if (!grants) throw new Error('Expected the rental grant to seal');
      return JSON.stringify({ ok: true, grants: grants.grants });
    };
    let stored = await seal(signature);
    expect(stored).not.toContain('rented-access');
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' }).end(stored);
    }).listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing fixture address');
      const read = (readBinding: Parameters<typeof readInstalledRestrictedSessionGrants>[0]['binding'] = signed,
        reopenedSessionId = sessionId) => readInstalledRestrictedSessionGrants({
        rentalBroker: { homeId, machineId, installationId, managedId, brokerId: scope.brokerId, receiptPublicKey },
        readSessionCipher: async () => null, sessionId: reopenedSessionId, binding: readBinding,
        serverUrl: `http://127.0.0.1:${address.port}`, installationPrivateKey: Buffer.from(installation.secretKey).toString('base64url'),
        installationXWingSeed: seed, credentials: [credential],
        authorizeRequest: request => createExternalActionAuthorizedRequestHeaders({ ...request, authorization,
          effectActionId: binding.actionId, target, installationId, privateKey: installation.secretKey }),
      });
      const expected = new Map([[machineSecretGrantSubjectKey({
        v: 1, kind: 'session', sessionId, machineId, installationId, credential,
      }), expect.objectContaining({ kind: 'connectedService', brokerRental: true, payload })]]);
      await expect(read()).resolves.toEqual(expected);
      const laterBinding = { ...signed, requestId: 'later-message' };
      await expect(read(laterBinding)).resolves.toEqual(expected);
      await expect(read({ ...signed, custodianAccountId: 'another-custodian' })).resolves.toBeNull();
      await expect(read(signed, 'another-session')).resolves.toMatchObject({ missing: [credential] });
      stored = await seal(forged);
      await expect(read()).resolves.toBeNull();
    } finally {
      seed.fill(0);
      installation.secretKey.fill(0);
      server.close();
      server.closeAllConnections();
    }
  });

  it("lends a picked sign-in to another person's Machine without its refresh token, and a static key as stored", async () => {
    const seed = new Uint8Array(32).fill(29);
    const recipient = await createXWingDraft11Recipient(seed);
    recipient.secretKey.fill(0);
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(31));
    const sessionId = 'lent-session';
    const nowMs = Date.UTC(2026, 11, 14);
    const expiresAtMs = String(nowMs + 3_600_000);
    const signed = { ...binding, target: { kind: 'machine', machineId: binding.machineId },
      accountEncryptionMode: 'plain', authentication: { kind: 'account', tokenEpoch: 1 } } as const;
    const authorization = { v: 1, token: 'fixture-action', binding: signed } satisfies ExternalActionExecutionAuthorizationV1;
    // The member's stored records, as each Agent's own sign-in stores them: refresh-capable fields included.
    const picks = [
      { manifest: CODEX_MANIFEST, service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, modeId: 'oauth', kind: 'oauth',
        values: { accessToken: 'codex-access', refreshToken: 'codex-refresh', idToken: 'codex-id', expiresAtMs,
          providerAccountId: 'codex-acct', lastRefreshAtMs: String(nowMs),
          auth: JSON.stringify({ tokens: { access_token: 'codex-access', refresh_token: 'codex-refresh' } }) } },
      { manifest: CLAUDE_MANIFEST, service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, modeId: 'api-key', kind: 'token',
        values: { token: 'sk-ant-member' } },
    ] as const;
    const selected = picks.map(pick => {
      const descriptor = pick.manifest.contributes.connectedAccountDescriptors?.find(entry =>
        (entry as { id?: string }).id === pick.service.localId || (entry as { localId?: string }).localId === pick.service.localId);
      const mode = PluginConnectedAccountAuthenticationV2Schema.parse(descriptor?.authentication)
        .modes.find(candidate => candidate.id === pick.modeId);
      if (!mode) throw new Error(`${pick.service.localId} has no ${pick.modeId} sign-in`);
      const lent = projectConnectedServiceSessionGrantContentV1({ ...resolveConnectedAccountExportDeclarationV1(mode, pick.kind),
        authenticationModeId: pick.modeId, credentialRevision: `csr_${'b'.repeat(22)}`, credential: { v: 1, values: pick.values }, configuration: null, nowMs });
      if (!lent.ok) throw new Error(`${pick.service.localId}/${pick.modeId} refused: ${lent.code}`);
      return { credential: { kind: 'connectedService' as const, service: pick.service, accountId: `${pick.service.localId}-member` },
        open: async () => lent.content };
    });
    const set = await sealRestrictedSpawnSelectedGrantsV1({ sessionCipher: null, binding: signed, sessionId, selected, randomBytes,
      installation: { installationId: binding.installationId,
        installationMlDsa65PublicKey: Buffer.from(installation.publicKey).toString('base64url'),
        installationXWingPublicKey: Buffer.from(recipient.publicKey).toString('base64url') } });
    if (!set) throw new Error('Expected the picked accounts to seal');
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, grants: set.grants }));
    }).listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing fixture address');
      const opened = await readInstalledRestrictedSessionGrants({ readSessionCipher: async () => null, sessionId, binding,
        serverUrl: `http://127.0.0.1:${address.port}`, installationPrivateKey: Buffer.from(installation.secretKey).toString('base64url'),
        installationXWingSeed: seed, credentials: selected.map(pick => pick.credential),
        authorizeRequest: request => createExternalActionAuthorizedRequestHeaders({ ...request, authorization,
          effectActionId: binding.actionId, target: signed.target, installationId: binding.installationId, privateKey: installation.secretKey }),
      });
      if (!opened || 'withheld' in opened || 'missing' in opened || 'refusal' in opened || 'projectAuthenticationFailure' in opened) {
        throw new Error('Expected the opened grants');
      }
      const values = [...opened.values()].map(content => content.kind === 'connectedService' ? content.payload.values : null);
      expect(values).toEqual([
        { accessToken: 'codex-access', idToken: 'codex-id', expiresAtMs, providerAccountId: 'codex-acct', lastRefreshAtMs: String(nowMs) },
        { token: 'sk-ant-member' },
      ]);
      // Nothing refresh-capable reaches the Machine, at any depth of any delivered value.
      const keys = (value: unknown): string[] => {
        if (typeof value === 'string') { try { const parsed: unknown = JSON.parse(value); return typeof parsed === 'object' ? keys(parsed) : []; } catch { return []; } }
        if (!value || typeof value !== 'object') return [];
        return Object.entries(value).flatMap(([key, nested]) => [key, ...keys(nested)]);
      };
      expect(values.flatMap(keys).filter(key => /refresh/i.test(key) && key !== 'lastRefreshAtMs')).toEqual([]);
      expect(JSON.stringify(values)).not.toMatch(/refresh-|member@example/);
    } finally {
      seed.fill(0);
      installation.secretKey.fill(0);
      server.close();
      server.closeAllConnections();
    }
  });
});
