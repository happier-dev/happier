import { AxiosError, AxiosHeaders } from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol';

import { createPluginWebhookActionExecutor } from './pluginWebhookActionExecutor';

const transportMocks = vi.hoisted(() => ({
  request: vi.fn(),
  createPublisherHeader: vi.fn(),
}));

vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { ...actual.default, request: transportMocks.request } };
});
vi.mock('@/plugins/installations/publisherProof', () => ({
  createDefaultPluginInstallationPublisherHeader: transportMocks.createPublisherHeader,
}));

const credentials = {
  token: 'token_test',
  encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(1) },
};
const callerMaterialization = {
  pluginId: 'happier.channels',
  machineId: 'machine-caller',
  materializationId: 'materialization-caller',
} as const;
const correspondenceSetup = {
  kind: 'accountEndpointV1',
  credential: 'serverGenerated',
} as const;

describe('createPluginWebhookActionExecutor', () => {
  it('preserves the Home conflict when rotating a stale webhook credential revision', async () => {
    transportMocks.request.mockImplementationOnce(async ({ validateStatus }) => {
      const response = {
        status: 409, statusText: 'Conflict', data: { error: 'resource_changed' },
        headers: new AxiosHeaders(), config: { headers: new AxiosHeaders() },
      };
      if (validateStatus(response.status)) return response;
      throw new AxiosError('Request failed with status code 409', AxiosError.ERR_BAD_REQUEST, response.config, undefined, response);
    });

    await expect(createPluginWebhookActionExecutor({ credentials })({
      actionId: 'plugin.webhook.endpoint.credential.rotate',
      input: { webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw', expectedRevision: 1 },
      caller: { kind: 'host' },
    })).resolves.toMatchObject({
      ok: false,
      errorCode: 'resource_changed',
      failureCause: { errorCode: 'resource_changed', httpStatus: 409 },
    });
  });

  it.each([undefined, 'account_automation'] as const)('tells the Home when no person asked to change who may write (%s)', async authorityCeiling => {
    const result = { webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw', revision: 2, routingPolicy: { kind: 'telegramSenderPairingV1' } };
    transportMocks.request.mockReset().mockResolvedValueOnce({ status: 200, data: result });
    await expect(createPluginWebhookActionExecutor({ credentials })({
      actionId: 'plugin.webhook.endpoint.routingPolicy.update',
      input: { webhookEndpointId: result.webhookEndpointId, pairing: { kind: 'confirm', chatId: '42' } },
      caller: { kind: 'host' }, ...(authorityCeiling ? { authorityCeiling } : {}),
    })).resolves.toEqual(result);
    expect(transportMocks.request.mock.calls[0]![0].headers['x-happier-authority-ceiling']).toBe(authorityCeiling);
  });

  it('signs and sends the exact stamped caller materialization on the correspondence HTTP path', async () => {
    transportMocks.createPublisherHeader.mockResolvedValueOnce('publisher-proof');
    transportMocks.request.mockResolvedValueOnce({
      status: 200,
      data: {
        kind: 'ready',
        webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        revision: 1,
        readiness: 'providerConfirmationRequired',
      },
    });
    const executor = createPluginWebhookActionExecutor({
      credentials,
      revalidateCallerMaterialization: async () => true,
    });
    const input = {
      webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
      webhookContribution: { pluginId: 'acme.github', localId: 'issues' },
      targetMaterialization: { machineId: 'machine-1', materializationId: 'materialization-1', pluginId: 'acme.github' },
      sourceInstanceId: 'source-1',
      setup: correspondenceSetup,
    };

    await expect(executor({
      actionId: 'plugin.webhook.endpoint.checkCorrespondence',
      input,
      caller: {
        kind: 'plugin',
        pluginId: 'happier.channels',
        materialization: callerMaterialization,
      },
    })).resolves.toEqual({
      kind: 'ready',
      webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
      revision: 1,
      readiness: 'providerConfirmationRequired',
    });

    const body = {
      caller: {
        ...callerMaterialization,
      },
      input,
    };
    expect(transportMocks.createPublisherHeader).toHaveBeenCalledWith({
      method: 'POST',
      path: '/v1/plugins/webhooks/endpoints/check-correspondence',
      body,
    });
    expect(transportMocks.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: expect.stringMatching(/\/v1\/plugins\/webhooks\/endpoints\/check-correspondence$/u),
        method: 'POST',
        data: body,
        headers: expect.objectContaining({
          [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: 'publisher-proof',
        }),
      }),
    );
  });

  it('signs and sends the stamped caller materialization on the target-convergence HTTP path', async () => {
    transportMocks.request.mockClear();
    transportMocks.createPublisherHeader.mockClear();
    transportMocks.createPublisherHeader.mockResolvedValueOnce('publisher-proof');
    transportMocks.request.mockResolvedValueOnce({
      status: 200,
      data: {
        kind: 'converged',
        webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        revision: 7,
        targetMaterialization: { machineId: 'machine-2', materializationId: 'materialization-2', pluginId: 'acme.github' },
        targetIntentEpoch: 5,
      },
    });
    const executor = createPluginWebhookActionExecutor({
      credentials,
      revalidateCallerMaterialization: async () => true,
    });
    const input = {
      webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
      webhookContribution: { pluginId: 'acme.github', localId: 'issues' },
      sourceInstanceId: 'source-1',
      setup: correspondenceSetup,
      desiredTargetMaterialization: { machineId: 'machine-2', materializationId: 'materialization-2', pluginId: 'acme.github' },
      targetIntentEpoch: 5,
    };

    await expect(executor({
      actionId: 'plugin.webhook.endpoint.convergeTarget',
      input,
      caller: {
        kind: 'plugin',
        pluginId: 'happier.channels',
        materialization: callerMaterialization,
      },
    })).resolves.toMatchObject({ kind: 'converged', revision: 7 });

    const body = { caller: { ...callerMaterialization }, input };
    expect(transportMocks.createPublisherHeader).toHaveBeenCalledWith({
      method: 'POST',
      path: '/v1/plugins/webhooks/endpoints/converge-target',
      body,
    });
    expect(transportMocks.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: expect.stringMatching(/\/v1\/plugins\/webhooks\/endpoints\/converge-target$/u),
        method: 'POST',
        data: body,
        headers: expect.objectContaining({
          [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: 'publisher-proof',
        }),
      }),
    );
  });

  it('routes present-user operations with host provenance and plugin correspondence with stamped caller identity', async () => {
    const execute = vi.fn(async (_actionId: string) => ({ kind: 'ok' }));
    const revalidateCallerMaterialization = vi.fn(async () => true);
    const executor = createPluginWebhookActionExecutor({
      credentials,
      transport: { execute },
      revalidateCallerMaterialization,
    });
    const input = { webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw' };

    await executor({
      actionId: 'plugin.webhook.endpoint.read',
      input,
      caller: { kind: 'host' },
    });
    await executor({
      actionId: 'plugin.webhook.endpoint.checkCorrespondence',
      input: {
        ...input,
        webhookContribution: { pluginId: 'acme.github', localId: 'issues' },
        targetMaterialization: { machineId: 'machine-1', materializationId: 'materialization-1', pluginId: 'acme.github' },
        sourceInstanceId: 'source-1',
        setup: correspondenceSetup,
      },
      caller: {
        kind: 'plugin',
        pluginId: 'happier.channels',
        materialization: callerMaterialization,
      },
    });

    expect(execute).toHaveBeenNthCalledWith(1, 'plugin.webhook.endpoint.read', input, {});
    expect(execute).toHaveBeenNthCalledWith(
      2,
      'plugin.webhook.endpoint.checkCorrespondence',
      expect.objectContaining({ webhookEndpointId: input.webhookEndpointId }),
      {
        caller: {
          ...callerMaterialization,
        },
      },
    );
    expect(revalidateCallerMaterialization).toHaveBeenCalledOnce();
    expect(revalidateCallerMaterialization).toHaveBeenCalledWith(callerMaterialization);
  });

  it('fails closed before transport when the stamped caller materialization is absent or no longer current', async () => {
    const execute = vi.fn();
    const executor = createPluginWebhookActionExecutor({
      credentials,
      transport: { execute },
      revalidateCallerMaterialization: async () => false,
    });

    await expect(executor({
      actionId: 'plugin.webhook.endpoint.checkCorrespondence',
      input: {
        webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        webhookContribution: { pluginId: 'acme.github', localId: 'issues' },
        targetMaterialization: { machineId: 'machine-1', materializationId: 'materialization-1', pluginId: 'acme.github' },
        sourceInstanceId: 'source-1',
        setup: correspondenceSetup,
      },
      caller: {
        kind: 'plugin',
        pluginId: 'happier.channels',
        materialization: callerMaterialization,
      },
    })).resolves.toMatchObject({
      ok: false,
      errorCode: 'plugin_webhook_caller_materialization_unavailable',
    });
    expect(execute).not.toHaveBeenCalled();

    await expect(executor({
      actionId: 'plugin.webhook.endpoint.checkCorrespondence',
      input: {
        webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        webhookContribution: { pluginId: 'acme.github', localId: 'issues' },
        targetMaterialization: { machineId: 'machine-1', materializationId: 'materialization-1', pluginId: 'acme.github' },
        sourceInstanceId: 'source-1',
        setup: correspondenceSetup,
      },
      caller: { kind: 'plugin', pluginId: 'happier.channels' },
    })).resolves.toMatchObject({
      ok: false,
      errorCode: 'plugin_webhook_caller_materialization_unavailable',
    });
  });

  it('fails closed before transport when the resolved runtime has no currentness owner', async () => {
    const execute = vi.fn();
    const executor = createPluginWebhookActionExecutor({
      credentials,
      transport: { execute },
    });

    await expect(executor({
      actionId: 'plugin.webhook.endpoint.checkCorrespondence',
      input: {
        webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        webhookContribution: { pluginId: 'acme.github', localId: 'issues' },
        targetMaterialization: { machineId: 'machine-1', materializationId: 'materialization-1', pluginId: 'acme.github' },
        sourceInstanceId: 'source-1',
        setup: correspondenceSetup,
      },
      caller: {
        kind: 'plugin',
        pluginId: 'happier.channels',
        materialization: callerMaterialization,
      },
    })).resolves.toMatchObject({
      ok: false,
      errorCode: 'plugin_webhook_caller_materialization_unavailable',
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it('fails closed when caller surface provenance does not match the Action contract', async () => {
    const execute = vi.fn();
    const executor = createPluginWebhookActionExecutor({ credentials, transport: { execute } });

    await expect(executor({
      actionId: 'plugin.webhook.endpoint.read',
      input: { webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw' },
      caller: { kind: 'plugin', pluginId: 'acme.plugin' },
    })).resolves.toMatchObject({ ok: false, errorCode: 'plugin_webhook_caller_surface_mismatch' });
    // A host caller cannot borrow the plugin-surface convergence either: its
    // authorization is the stamped plugin materialization, and a host stamp
    // has none to sign.
    const hostStampedPluginSurfaceRequest = {
      actionId: 'plugin.webhook.endpoint.convergeTarget',
      input: {
        webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        webhookContribution: { pluginId: 'acme.github', localId: 'issues' },
        sourceInstanceId: 'source-1',
        setup: correspondenceSetup,
        desiredTargetMaterialization: { machineId: 'machine-2', materializationId: 'materialization-2', pluginId: 'acme.github' },
        targetIntentEpoch: 5,
      },
      caller: { kind: 'host' },
    } as unknown as Parameters<typeof executor>[0]; // Exercise the untyped Action transport boundary that TypeScript callers cannot construct.
    await expect(executor(hostStampedPluginSurfaceRequest)).resolves.toMatchObject({ ok: false, errorCode: 'plugin_webhook_caller_surface_mismatch' });
    await expect(executor({
      actionId: 'plugin.webhook.endpoint.checkCorrespondence',
      input: {
        webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        webhookContribution: { pluginId: 'acme.github', localId: 'issues' },
        targetMaterialization: { machineId: 'machine-1', materializationId: 'materialization-1', pluginId: 'acme.github' },
        sourceInstanceId: 'source-1',
        setup: correspondenceSetup,
      },
      caller: { kind: 'host' },
    })).resolves.toMatchObject({ ok: false, errorCode: 'plugin_webhook_caller_surface_mismatch' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('rejects caller identity embedded in plugin Action input before constructing the private transport body', async () => {
    transportMocks.request.mockClear();
    transportMocks.createPublisherHeader.mockClear();
    const executor = createPluginWebhookActionExecutor({
      credentials,
      revalidateCallerMaterialization: async () => true,
    });
    const forgedInput = {
      webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
      webhookContribution: { pluginId: 'acme.github', localId: 'issues' },
      targetMaterialization: { machineId: 'machine-1', materializationId: 'materialization-1', pluginId: 'acme.github' },
      sourceInstanceId: 'source-1',
      setup: correspondenceSetup,
      caller: { pluginId: 'forged.plugin', materializationId: 'forged-materialization' },
    };

    await expect(executor({
      actionId: 'plugin.webhook.endpoint.checkCorrespondence',
      input: forgedInput,
      caller: {
        kind: 'plugin',
        pluginId: 'happier.channels',
        materialization: callerMaterialization,
      },
    })).rejects.toThrow();
    expect(transportMocks.createPublisherHeader).not.toHaveBeenCalled();
    expect(transportMocks.request).not.toHaveBeenCalled();
  });
});
