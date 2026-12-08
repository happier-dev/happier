import axios from 'axios';
import nacl from 'tweetnacl';
import { x25519 } from '@noble/curves/ed25519';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { openExternalActionRequestV2, prepareExternalActionResponseV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { StoredCredentials } from '@/persistence';
import { dispatchOriginalAccountAction } from './externalActionExecutionAuthorization';

afterEach(() => vi.restoreAllMocks());

describe('CLI dispatchOriginalAccountAction Link-only Guest deployment read carrier', () => {
  const serverIdentityId = 'srv_cli_link_guest';
  const serverHttpBaseUrl = 'https://cli-link-guest.test';
  const guestAccountId = 'guest-account';
  const ownerAccountId = 'owner-account';
  const hostMachineId = 'controller-machine-1';
  const installationId = 'inst-controller-1';

  function makeGuestCredentials(): { credentials: StoredCredentials; machineKey: Uint8Array } {
    const token = `e30.${Buffer.from(JSON.stringify({
      sub: guestAccountId,
      tokenEpoch: 2,
      provenance: { v: 1, kind: 'account', authority: 'present_user' },
    })).toString('base64url')}.signature`;
    const machineKey = new Uint8Array(32).fill(42);
    return {
      machineKey,
      credentials: {
        token,
        encryption: { type: 'dataKey', machineKey, publicKey: x25519.getPublicKey(machineKey) },
      },
    };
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

  it('falls through 404 GET /v1/machines/<host> to Home mint, strips deploymentReadCarrierInstallationPublicKey, and seals requesterAccountContext', async () => {
    const { credentials, machineKey } = makeGuestCredentials();
    const daemonSignKey = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(7));
    const input = makeDatabaseStatementInput();
    const expectedAdmission = projectDeploymentReadAdmissionV1('action.invoke', input);
    const requestId = 'req-link-guest-1';

    let mintedCount = 0;
    let relayedRequest: ReturnType<typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse> | null = null;

    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const targetUrl = String(url);
      if (targetUrl.endsWith('/v1/account/encryption')) {
        return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      }
      if (targetUrl.includes('/v1/machines/')) {
        return { status: 404, data: { error: 'machine_not_found' } };
      }
      throw new Error(`Unexpected GET ${targetUrl}`);
    });

    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      const targetUrl = String(url);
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
              custodianAccountId: ownerAccountId,
              installationId,
              accountEncryptionMode: 'e2ee',
              admittedMachineRole: 'use',
              deploymentReadAdmission: expectedAdmission,
              ...(req.envelope.v === 2 && req.envelope.machineRuntimeDemand ? { machineRuntimeDemand: req.envelope.machineRuntimeDemand } : {}),
              requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(req.envelope),
            },
            deploymentReadCarrierInstallationPublicKey: encodeBase64(daemonSignKey.publicKey, 'base64url'),
          },
        };
      }
      if (targetUrl.endsWith('/v1/actions/action.invoke')) {
        const req = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        relayedRequest = req;
        // Must have stripped deploymentReadCarrierInstallationPublicKey before relay!
        expect(req.executionAuthorization?.deploymentReadCarrierInstallationPublicKey).toBeUndefined();
        // Must have sealed requesterAccountContext to the daemon's installation public key!
        expect(req.executionAuthorization?.requesterAccountContext).toBeDefined();
        const openedContext = openExternalActionRequesterAccountContextV1({
          authorization: req.executionAuthorization!,
          purpose: { kind: 'external_action' },
          machineId: hostMachineId,
          installationId,
          serverIdentityId,
          installationPrivateKey: daemonSignKey.secretKey,
        });
        expect(openedContext).not.toBeNull();
        expect(req.envelope.v).toBe(2);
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
          envelope: req.envelope,
          material: { type: 'dataKey', machineKey },
          binding,
        });
        expect(openedReq).not.toBeNull();
        const responseEnvelope = prepareExternalActionResponseV2({
          binding,
          material: { type: 'dataKey', machineKey },
          request: req.envelope,
          executedMachineId: hostMachineId,
          execution: { ok: true, result: { rows: [[1]] } },
          randomBytes: nacl.randomBytes,
        });
        return { status: 200, data: responseEnvelope.response };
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

    expect(mintedCount).toBe(1);
    expect(result).toEqual({ ok: true, result: { rows: [[1]] } });
    expect(relayedRequest).not.toBeNull();
  });

  it('still refuses non-Link-carrier actions at dispatch.machine_selection when GET /v1/machines/<host> returns 404', async () => {
    const { credentials } = makeGuestCredentials();
    const postSpy = vi.spyOn(axios, 'post');
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const targetUrl = String(url);
      if (targetUrl.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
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

  it('fails closed when Home mint omits deploymentReadCarrierInstallationPublicKey', async () => {
    const { credentials } = makeGuestCredentials();
    const input = makeDatabaseStatementInput();
    const expectedAdmission = projectDeploymentReadAdmissionV1('action.invoke', input);
    const requestId = 'req-missing-key-1';

    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const targetUrl = String(url);
      if (targetUrl.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      if (targetUrl.includes('/v1/machines/')) return { status: 404, data: { error: 'machine_not_found' } };
      throw new Error(`Unexpected GET ${targetUrl}`);
    });

    const postSpy = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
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

    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
  });

  it('refuses sealing on Link-carrier dispatch when invocation.authority is account_automation and authority is undefined', async () => {
    const { credentials } = makeGuestCredentials();
    const machineKeyPair = nacl.sign.keyPair();
    const input = makeDatabaseStatementInput();
    const expectedAdmission = projectDeploymentReadAdmissionV1('action.invoke', input);
    const requestId = 'req-automation-refusal-1';

    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const targetUrl = String(url);
      if (targetUrl.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      if (targetUrl.includes('/v1/machines/')) return { status: 404, data: { error: 'machine_not_found' } };
      throw new Error(`Unexpected GET ${targetUrl}`);
    });

    let mintHeaders: Record<string, unknown> | undefined;
    const postSpy = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      if (String(url).endsWith('/v1/actions/action.invoke/execution-authorization')) {
        mintHeaders = (config?.headers ?? {}) as Record<string, unknown>;
        const req = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return {
          status: 200,
          data: {
            v: 1,
            token: 'home-signed-token',
            deploymentReadCarrierInstallationPublicKey: Buffer.from(machineKeyPair.publicKey).toString('base64url'),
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
      throw new Error(`Should not relay when invocation.authority is account_automation: ${String(url)}`);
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

    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(mintHeaders?.['x-happier-authority-ceiling']).toBe('account_automation');
    expect(result).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
  });
});
