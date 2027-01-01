import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { answerOtherComputerSignIn, createOtherComputerSignInToken } from '@/testkit/http/otherComputerSignIn';
import axios from 'axios';
import nacl from 'tweetnacl';
import { x25519 } from '@noble/curves/ed25519';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ExternalActionRequestEnvelopeV2Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { openExternalActionInvocationTransportKeyV1, openExternalActionRequesterAccountContextV1, openManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { openExternalActionRequestV2, prepareExternalActionResponseV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { StoredCredentials } from '@/persistence';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowListResponseV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { dispatchOriginalAccountAction } from './externalActionExecutionAuthorization';

afterEach(() => vi.restoreAllMocks());

describe('CLI dispatchOriginalAccountAction Link-only Guest deployment read carrier', () => {
  const serverIdentityId = 'srv_cli_link_guest';
  const serverHttpBaseUrl = 'https://cli-link-guest.test';
  const guestAccountId = 'guest-account';
  const ownerAccountId = 'owner-account';
  const hostMachineId = 'controller-machine-1';
  const installationId = 'inst-controller-1';

  function makeGuestCredentials(): { credentials: StoredCredentials } {
    const token = `e30.${Buffer.from(JSON.stringify({
      sub: guestAccountId,
      tokenEpoch: 2,
      provenance: { v: 1, kind: 'account', authority: 'present_user' },
    })).toString('base64url')}.signature`;
    const machineKey = new Uint8Array(32).fill(42);
    return {
      credentials: {
        token,
        encryption: { type: 'dataKey', machineKey, publicKey: x25519.getPublicKey(machineKey), contentRoot: deriveAccountContentRootV2(machineKey) },
      },
    };
  }

  /** The guest's own Account reads. An encrypted call to another person's Machine reads both before Home mints it. */
  async function readGuestAccount(url: string, credentials: StoredCredentials) {
    if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: credentials.encryption ? 'e2ee' : 'plain', updatedAt: 1 } };
    if (url.endsWith('/v1/account/encryption/currentness')) return createAccountEncryptionCurrentnessRequestFixture(credentials)();
    if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: null, version: 0 } };
    return null;
  }

  function readGuestProjectRows(url: unknown) {
    return String(url).endsWith(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`)
      ? { status: 200, data: ProjectAccountRowListResponseV1Schema.parse({ status: 'listed', coverage: 'complete', rows: [] }) }
      : null;
  }

  function makeDatabaseStatementInput() {
    const action = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1)!;
    return {
      action,
      input: {
        target: {
          kind: 'managed_deployment' as const,
          environment: { serverId: serverIdentityId, projectSourceId: 'source-1', environmentId: 'env-1' },
          targetLinkId: 'link-data-1',
          contribution: { pluginId: 'happier.neon', contributionId: 'database' },
          platformProjectId: 'proj-1',
          branchId: 'main',
          database: 'neondb',
        },
        statement: 'SELECT 1',
        mode: 'read' as const,
      },
    };
  }

  it.each([
    { mode: 'e2ee', restricted: false, own: false },
    { mode: 'e2ee', restricted: true, own: false },
    { mode: 'plain', restricted: false, own: false },
    { mode: 'plain', restricted: true, own: false },
    { mode: 'plain', restricted: false, own: true },
  ] as const)('opens a $mode read after inventory returns 404 (restricted: $restricted, own: $own)', async ({ mode, restricted, own }) => {
    const guest = makeGuestCredentials().credentials;
    const credentials = mode === 'plain' ? { ...guest, encryption: null } : guest;
    const daemonSignKey = installationKeyPairFixture(new Uint8Array(32).fill(7));
    const input = makeDatabaseStatementInput();
    const expectedAdmission = projectDeploymentReadAdmissionV1('action.invoke', input);
    const requestId = 'req-link-guest-1';

    let relayFailure: unknown;
    let mintedCount = 0;
    let relayedRequest: ReturnType<typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse> | null = null;

    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const targetUrl = String(url);
      const account = await readGuestAccount(targetUrl, credentials);
      if (account) return account;
      if (targetUrl.includes('/v1/machines/')) {
        return { status: 404, data: { error: 'machine_not_found' } };
      }
      throw new Error(`Unexpected GET ${targetUrl}`);
    });

    vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      const rows = readGuestProjectRows(url);
      if (rows) return rows;
      const targetUrl = String(url);
      const otherComputerSignIn = answerOtherComputerSignIn(targetUrl, body, config);
      if (otherComputerSignIn) return otherComputerSignIn;
      if (targetUrl.endsWith('/v1/actions/action.invoke/execution-authorization')) {
        mintedCount += 1;
        const req = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return {
          status: 200,
          data: {
            v: 1,
            token: 'home-signed-link-carrier-token',
            binding: {
              serverIdentityId,
              accountId: guestAccountId,
              authentication: { kind: 'account', tokenEpoch: 2 },
              actionId: 'action.invoke',
              contributedActionId: DATABASE_STATEMENT_RUN_ACTION_ID_V1,
              requestId,
              target: { kind: 'machine', machineId: hostMachineId },
              machineId: hostMachineId,
              custodianAccountId: own ? guestAccountId : ownerAccountId,
              installationId,
              accountEncryptionMode: mode,
              admittedMachineRole: own ? 'manage' : 'use',
              deploymentReadAdmission: expectedAdmission,
              ...(restricted ? { restrictedTarget: true } : {}),
              ...(req.envelope.v === 2 && req.envelope.machineRuntimeDemand ? { machineRuntimeDemand: req.envelope.machineRuntimeDemand } : {}),
              requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(req.envelope),
            },
            installationRecipient: installationRecipientAnswerFixture(daemonSignKey, installationId),
          },
        };
      }
      if (targetUrl.endsWith('/v1/actions/action.invoke')) {
        try {
        const req = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        relayedRequest = req;
        // The relayed root is only what the Home signed.
        expect(req.executionAuthorization?.installationRecipient).toBeUndefined();
        const recipient = { authorization: req.executionAuthorization!, machineId: hostMachineId, installationId,
          serverIdentityId, installationXWing: installationXWingFixture(daemonSignKey.secretKey) };
        const openedContext = openExternalActionRequesterAccountContextV1({ ...recipient, purpose: { kind: 'external_action' } });
        // Both carriers use a one-request key. Only Full can carry a sign-in.
        const controller = openManagedControllerActionCodecV1({ ...recipient, includeInvocation: true });
        if (restricted) {
          expect(openedContext).toBeNull();
          expect(req.executionAuthorization?.invocationTransportKey).toBeUndefined();
          expect(controller?.invocation?.requesterPolicy?.actionChoices).toBeDefined();
        } else {
          if (own) expect(openedContext).toBeNull();
          else expect(openedContext).not.toBeNull();
          expect(controller).toBeNull();
        }
        const material = restricted ? controller?.material : openExternalActionInvocationTransportKeyV1(recipient);
        if (!material) throw new Error('Expected the one-use key of this call');
        const requestEnvelope = ExternalActionRequestEnvelopeV2Schema.parse(req.envelope);
        const binding = {
          serverIdentityId,
          accountId: guestAccountId,
          authentication: { kind: 'account' as const, tokenEpoch: 2 },
          actionId: 'action.invoke' as const,
          requestId,
          target: { kind: 'machine' as const, machineId: hostMachineId },
        };
        const openedReq = openExternalActionRequestV2({
          projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
          envelope: requestEnvelope,
          material,
          binding,
        });
        expect(openedReq).not.toBeNull();
        const responseEnvelope = prepareExternalActionResponseV2({
          binding,
          material,
          request: requestEnvelope,
          executedMachineId: hostMachineId,
          execution: { ok: true, result: { rows: [[1]] } },
          randomBytes: nacl.randomBytes,
        });
        return { status: 200, data: responseEnvelope.response };
        } catch (error) { relayFailure = error; throw error; }
      }
      throw new Error(`Unexpected POST ${targetUrl}`);
    });

    const result = await dispatchOriginalAccountAction({
      actionId: 'action.invoke',
      input,
      requestId,
      target: { kind: 'machine', machineId: hostMachineId },
      credentials,
      serverIdentityId,
      serverHttpBaseUrl,
      isCurrent: async () => true,
    });

    if (relayFailure) throw relayFailure;
    expect(mintedCount, JSON.stringify(result)).toBe(1);
    expect(result).toEqual({ ok: true, result: { rows: [[1]] } });
    expect(relayedRequest).not.toBeNull();
  });

  it('still refuses non-Link-carrier actions at dispatch.machine_selection when GET /v1/machines/<host> returns 404', async () => {
    const { credentials } = makeGuestCredentials();
    const postSpy = vi.spyOn(axios, 'post');
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const targetUrl = String(url);
      const account = await readGuestAccount(targetUrl, credentials);
      if (account) return account;
      if (targetUrl.includes('/v1/machines/')) return { status: 404, data: { error: 'machine_not_found' } };
      throw new Error(`Unexpected GET ${targetUrl}`);
    });

    const result = await dispatchOriginalAccountAction({
      actionId: 'plugins.uninstall',
      input: { pluginId: 'example.plugin' },
      requestId: 'req-non-carrier-1',
      target: { kind: 'machine', machineId: hostMachineId },
      credentials,
      serverIdentityId,
      serverHttpBaseUrl,
      isCurrent: async () => true,
    });

    expect(postSpy).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, errorCode: 'access_denied', effectAttempted: false });
  });

  it('fails closed when the Home names no keys', async () => {
    const { credentials } = makeGuestCredentials();
    const input = makeDatabaseStatementInput();
    const expectedAdmission = projectDeploymentReadAdmissionV1('action.invoke', input);
    const requestId = 'req-missing-key-1';

    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const targetUrl = String(url);
      const account = await readGuestAccount(targetUrl, credentials);
      if (account) return account;
      if (targetUrl.includes('/v1/machines/')) return { status: 404, data: { error: 'machine_not_found' } };
      throw new Error(`Unexpected GET ${targetUrl}`);
    });

    const postSpy = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      const rows = readGuestProjectRows(url);
      if (rows) return rows;
      const otherComputerSignIn = answerOtherComputerSignIn(String(url), body, config);
      if (otherComputerSignIn) return otherComputerSignIn;
      if (String(url).endsWith('/v1/actions/action.invoke/execution-authorization')) {
        const req = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return {
          status: 200,
          data: {
            v: 1,
            token: 'home-signed-token',
            binding: {
              serverIdentityId,
              accountId: guestAccountId,
              authentication: { kind: 'account', tokenEpoch: 2 },
              actionId: 'action.invoke',
              contributedActionId: DATABASE_STATEMENT_RUN_ACTION_ID_V1,
              requestId,
              target: { kind: 'machine', machineId: hostMachineId },
              machineId: hostMachineId,
              custodianAccountId: ownerAccountId,
              installationId,
              accountEncryptionMode: 'e2ee',
              admittedMachineRole: 'use',
              deploymentReadAdmission: expectedAdmission,
              ...(req.envelope.v === 2 && req.envelope.machineRuntimeDemand ? { machineRuntimeDemand: req.envelope.machineRuntimeDemand } : {}),
              requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(req.envelope),
            },
          },
        };
      }
      throw new Error(`Should not relay when installation key is missing: ${String(url)}`);
    });

    const result = await dispatchOriginalAccountAction({
      actionId: 'action.invoke',
      input,
      requestId,
      target: { kind: 'machine', machineId: hostMachineId },
      credentials,
      serverIdentityId,
      serverHttpBaseUrl,
      isCurrent: async () => true,
    });

    expect(postSpy.mock.calls.filter(([url]) => String(url).endsWith('/v1/actions/action.invoke/execution-authorization'))).toHaveLength(1);
    expect(result).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
  });

  it.each(['automation', 'api token'] as const)('carries %s to a Link host only as its own authority or not at all', async caller => {
    const credentials: StoredCredentials = { ...makeGuestCredentials().credentials,
      ...(caller === 'api token' ? { credentialProvenance: 'api_token' as const } : {}) };
    const machineKeyPair = installationKeyPairFixture();
    const input = makeDatabaseStatementInput();
    const expectedAdmission = projectDeploymentReadAdmissionV1('action.invoke', input);
    const requestId = 'req-automation-refusal-1';

    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const targetUrl = String(url);
      const account = await readGuestAccount(targetUrl, credentials);
      if (account) return account;
      if (targetUrl.includes('/v1/machines/')) return { status: 404, data: { error: 'machine_not_found' } };
      throw new Error(`Unexpected GET ${targetUrl}`);
    });

    let mintHeaders: Record<string, unknown> | undefined;
    let relayed: ReturnType<typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse> | undefined;
    const postSpy = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      const rows = readGuestProjectRows(url);
      if (rows) return rows;
      if (String(url).endsWith('/v1/actions/action.invoke/execution-authorization')) {
        mintHeaders = (config?.headers ?? {}) as Record<string, unknown>;
        const req = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return {
          status: 200,
          data: {
            v: 1,
            token: 'home-signed-token',
            installationRecipient: installationRecipientAnswerFixture(machineKeyPair, installationId),
            binding: {
              serverIdentityId,
              accountId: guestAccountId,
              authentication: { kind: 'account', tokenEpoch: 2 },
              actionId: 'action.invoke',
              contributedActionId: DATABASE_STATEMENT_RUN_ACTION_ID_V1,
              requestId,
              target: { kind: 'machine', machineId: hostMachineId },
              machineId: hostMachineId,
              custodianAccountId: ownerAccountId,
              installationId,
              accountEncryptionMode: 'e2ee',
              admittedMachineRole: 'use',
              deploymentReadAdmission: expectedAdmission,
              ...(req.envelope.v === 2 && req.envelope.machineRuntimeDemand ? { machineRuntimeDemand: req.envelope.machineRuntimeDemand } : {}),
              requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(req.envelope),
            },
          },
        };
      }
      const otherComputerSignIn = answerOtherComputerSignIn(String(url), body, config);
      if (otherComputerSignIn) return otherComputerSignIn;
      relayed = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      return { status: 409, data: { error: 'invalid_request', code: 'action_not_admitted', requestId } };
    });

    const result = await dispatchOriginalAccountAction({
      actionId: 'action.invoke',
      input,
      requestId,
      target: { kind: 'machine', machineId: hostMachineId },
      credentials,
      invocation: { surface: 'cli', caller: { kind: 'host' }, authority: 'account_automation' },
      serverIdentityId,
      serverHttpBaseUrl,
      isCurrent: async () => true,
    });

    expect(mintHeaders?.['x-happier-authority-ceiling'], JSON.stringify(result)).toBe('account_automation');
    if (caller === 'api token') {
      // An API token has no sign-in to seal, so nothing reaches the other person's Machine.
      expect(postSpy.mock.calls.filter(([url]) => String(url).endsWith('/v1/actions/action.invoke/execution-authorization'))).toHaveLength(1);
      expect(result).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
      return;
    }
    expect(result).toMatchObject({ ok: false, errorCode: 'action_not_admitted' });
    expect(openExternalActionRequesterAccountContextV1({ authorization: relayed?.executionAuthorization,
      purpose: { kind: 'external_action' }, machineId: hostMachineId, installationId, serverIdentityId,
      installationXWing: installationXWingFixture(machineKeyPair.secretKey), includeInvocation: true }))
      .toMatchObject({ credentials: { token: createOtherComputerSignInToken(guestAccountId, hostMachineId) }, invocation: { authority: 'account_automation' } });
  });
});
