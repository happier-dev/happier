import { describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import {
  PROVIDER_BROKER_OPEN_HTTP_PATH_V1,
  ProviderBrokerActionOpenResponseV3Schema,
  type ProviderBrokerActionOpenRequestV3,
  type ProviderBrokerActionOpenResponseV3,
} from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import {
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
} from '@happier-dev/protocol/actions/externalActionApi';
import { decodeExternalActionHttpBodyV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ApiClient } from '@/api/api';
import { openTeamCredentialProviderBroker } from '@/api/client/providerBrokerApi';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { logger } from '@/ui/logger';
import { executeTeamCredentialBrokerAction } from './teamCredentialActionClient';
import { providerBrokerApplicationFailureBody } from './providerBrokerApplicationFailure';
import { createTeamCredentialDeploymentSourceHandoff } from './teamCredentialDeploymentSourceHandoff';

const actionInput = {
  teamId: 'team', selection: { source: 'team_resource', resourceId: 'resource', deliveryMode: 'brokered' },
  action: { pluginId: 'acme.cloud', localId: 'options' },
  purpose: { consumer: { pluginId: 'acme.cloud', localId: 'options' }, purpose: 'cloud-api' },
  pluginVersion: '1.0.0', operationId: 'operation', input: {},
  initiatorMachineId: 'consumer',
} as const;

function opened(): Extract<ProviderBrokerActionOpenResponseV3, { ok: true }> {
  return {
    ok: true,
    authority: {
      payload: { v: 3, aud: 'happier-provider-broker-action-v3', grantId: 'grant', issuedAt: 1, expiresAt: 2,
        teamId: 'team', resourceId: 'resource',
        inputDigest: computeActionInputApprovalDigestV1('acme.cloud/actions/options', {}),
        source: { v: 1, kind: 'connected_account', target: { kind: 'account',
          account: { service: { pluginId: 'acme.cloud', localId: 'cloud' }, accountId: 'source-account' } }, credentialIncarnation: 'incarnation' },
        consumer: { kind: 'action_operation', operationId: actionInput.operationId,
          actionId: 'acme.cloud/actions/options', pluginVersion: actionInput.pluginVersion, purpose: actionInput.purpose },
        declaration: { version: '1.0.0', manifestDigestSha256: `sha256:${'a'.repeat(64)}` },
        initiator: { accountId: 'requester', machineId: 'consumer', endpointId: 'a'.repeat(64) },
        target: { custodianAccountId: 'custodian', machineId: 'broker', endpointId: 'b'.repeat(64) } },
      signature: { alg: 'ml-dsa-65', keyId: 'key', valueBase64Url: Buffer.alloc(3309).toString('base64url') },
    },
    target: { custodianAccountId: 'custodian', brokerMachineId: 'broker', endpointId: 'b'.repeat(64),
      endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } },
  };
}

describe('finite Team broker Action client', () => {
  it('opens an Action v3 grant over HTTP with the signed requester authority', async () => {
    const grant = opened();
    const { resourceId, initiator, consumer, inputDigest } = grant.authority.payload;
    const request: ProviderBrokerActionOpenRequestV3 = {
      v: 3, resourceId, initiatorMachineId: initiator.machineId, consumer, inputDigest,
    };
    const proof = {
      [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: 'synthetic-action-authorization',
      [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: 'synthetic-machine-signature',
      [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: consumer.actionId,
      [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: 'synthetic-action-target',
    };
    const requests: unknown[] = [];
    const server = createServer(async (incoming, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
      requests.push({
        method: incoming.method,
        url: incoming.url,
        bearer: incoming.headers.authorization,
        signed: decodeExternalActionHttpBodyV1(JSON.parse(Buffer.concat(chunks).toString('utf8'))),
      });
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(grant));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing Home listener');
      const api = await ApiClient.create({ token: 'daemon-token', encryption: null });
      const parseOpenResponse = vi.spyOn(ProviderBrokerActionOpenResponseV3Schema, 'parse');
      const close = vi.fn(async () => { throw new Error('test carrier teardown failure'); });
      const diagnostic = vi.spyOn(logger, 'warnLocalFile');
      try {
        await expect(runWithServerHttpBaseUrl(`http://127.0.0.1:${address.port}`, () =>
          executeTeamCredentialBrokerAction({ ...actionInput, signal: new AbortController().signal,
            openBroker: (openRequest, signal) => api.openTeamCredentialProviderBroker(openRequest, { requestHeaders: proof, signal }),
            openTunnel: async ({ brokerOpen }) => {
              expect(brokerOpen).toEqual(grant);
              return { localPort: 1234, localCapability: 'capability', observedPath: 'direct', retire: async () => {}, close };
            },
            fetchImpl: async () => Response.json({ ok: true, execution: { ok: true, result: {} } }),
          }))).resolves.toEqual({ ok: true, result: {} });
        expect(close).toHaveBeenCalledOnce();
        expect(diagnostic).toHaveBeenCalledWith('[provider-broker-action]', { stage: 'close', outcome: 'failed' });
        expect(parseOpenResponse).toHaveBeenCalledTimes(1);
      } finally {
        diagnostic.mockRestore();
        parseOpenResponse.mockRestore();
      }
      expect(requests).toEqual([{
        method: 'POST', url: PROVIDER_BROKER_OPEN_HTTP_PATH_V1,
        bearer: undefined, signed: { headers: proof, body: request },
      }]);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });

  it('surfaces the Home HTTP authentication refusal for an unsigned v3 open', async () => {
    const { resourceId, initiator, consumer, inputDigest } = opened().authority.payload;
    const request: ProviderBrokerActionOpenRequestV3 = {
      v: 3, resourceId, initiatorMachineId: initiator.machineId, consumer, inputDigest,
    };
    const server = createServer((incoming, response) => {
      incoming.resume();
      response.writeHead(incoming.headers.authorization ? 500 : 401);
      response.end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing Home listener');
      await expect(openTeamCredentialProviderBroker({
        token: 'daemon-token', request, serverBaseUrl: `http://127.0.0.1:${address.port}`,
      })).rejects.toMatchObject({ response: { status: 401 } });
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });

  it.each(['open', 'execute'] as const)('retains the typed cause from a broker %s refusal', async phase => {
    const failureCause = { phase: 'provider.source_open', errorClass: 'Error', errorCode: 'ECONNRESET', httpStatus: null } as const;
    const refusal = { ok: false as const, reasonCode: 'broker_unavailable' as const, failureCause };
    await expect(executeTeamCredentialBrokerAction({ ...actionInput, signal: new AbortController().signal,
      openBroker: async () => phase === 'open' ? refusal : opened(),
      openTunnel: async () => ({ localPort: 1234, localCapability: 'capability', observedPath: 'direct',
        retire: async () => {}, close: async () => { throw new Error('test carrier teardown failure'); } }),
      fetchImpl: async () => Response.json(refusal, { status: 503 }),
    })).rejects.toMatchObject({ code: 'broker_unavailable', data: { failureCause } });
  });

  it('carries the shared credential cap and reset time from Home before opening a carrier', async () => {
    const usageLimit = { metric: 'inference_requests', remaining: '0', resetsAtUtc: '2027-01-01T00:00:00.000Z' } as const;
    const refusal = { ok: false, reasonCode: 'team_credential_usage_limit', usageLimit } as const;
    const openTunnel = vi.fn(async () => { throw new Error('unexpected tunnel'); });
    await expect(executeTeamCredentialBrokerAction({ ...actionInput, signal: new AbortController().signal,
      openBroker: async () => refusal, openTunnel,
    })).rejects.toMatchObject({
      code: refusal.reasonCode,
      message: providerBrokerApplicationFailureBody(refusal, actionInput.selection.resourceId).error.message,
      data: { details: { usageLimit } },
    });
    expect(openTunnel).not.toHaveBeenCalled();
  });

  it('refuses a folder upload when the admitted credential is on a different Machine', async () => {
    const admit = vi.fn(async () => { throw new Error('unexpected source access'); });
    const openTunnel = vi.fn(async () => { throw new Error('unexpected tunnel'); });
    await expect(executeTeamCredentialBrokerAction({ ...actionInput, signal: new AbortController().signal,
      deploymentSourceHandoff: createTeamCredentialDeploymentSourceHandoff(),
      deploymentSource: { source: { identity: { environmentId: 'environment', deploymentId: 'deployment' }, admit } },
      openBroker: async () => opened(), openTunnel,
    })).rejects.toMatchObject({ code: 'deployment_target_role_unavailable' });
    expect(openTunnel).not.toHaveBeenCalled();
    expect(admit).not.toHaveBeenCalled();
  });

  it('keeps a Home refusal typed and never opens a credential fallback', async () => {
    let tunnels = 0;
    await expect(executeTeamCredentialBrokerAction({
      teamId: 'team', selection: { source: 'team_resource', resourceId: 'resource', deliveryMode: 'brokered' },
      action: { pluginId: 'acme.cloud', localId: 'options' },
      purpose: { consumer: { pluginId: 'acme.cloud', localId: 'options' }, purpose: 'cloud-api' },
      pluginVersion: '1.0.0', operationId: 'operation', input: {}, signal: new AbortController().signal,
      initiatorMachineId: 'consumer',
      openBroker: async () => ({ ok: false, reasonCode: 'resource_forbidden' }),
      openTunnel: async () => { tunnels += 1; throw new Error('unexpected tunnel'); },
    })).rejects.toMatchObject({ code: 'resource_forbidden' });
    expect(tunnels).toBe(0);
  });

  it('preserves the declared Action failure and closes its finite carrier', async () => {
    const execution = { ok: false, errorCode: 'provider_quota_exhausted', error: 'Provider quota exhausted',
      details: { name: 'PluginError', code: 'provider_quota_exhausted', retryable: true, details: { remedy: 'change-plan' } } } as const;
    const requests: unknown[] = [];
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ ok: true, execution }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing Action listener');
    let closed = false;
    try {
      await expect(executeTeamCredentialBrokerAction({ ...actionInput, signal: new AbortController().signal,
        // Home and the native carrier are network/OS boundaries. The client
        // parsing and HTTP execution path remain real in this focused check.
        openBroker: async () => opened(), openTunnel: async () => ({ localPort: address.port,
          localCapability: 'local-capability', observedPath: 'direct', retire: async () => undefined,
          close: async () => { closed = true; } }),
      })).resolves.toEqual(execution);
      expect(requests).toEqual([{ input: {} }]);
      expect(closed).toBe(true);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });

  it('refuses a grant for different reviewed operands before a carrier or handler effect', async () => {
    const original = opened();
    const authority = { ...original, authority: { ...original.authority, payload: { ...original.authority.payload,
      inputDigest: computeActionInputApprovalDigestV1('acme.cloud/actions/options', { changed: true }) } } };
    let effects = 0;
    await expect(executeTeamCredentialBrokerAction({ ...actionInput, signal: new AbortController().signal,
      openBroker: async () => authority,
      beforeHandlerInvocation: () => { effects += 1; },
      openTunnel: async () => { effects += 1; throw new Error('unexpected carrier'); },
    })).rejects.toMatchObject({ code: 'broker_binding_changed' });
    expect(effects).toBe(0);
  });
});
