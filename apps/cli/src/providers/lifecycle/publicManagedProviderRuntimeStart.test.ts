import { describe, expect, it, vi } from 'vitest';

import { PluginError } from '@happier-dev/plugin-sdk';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';

import type {
  ConnectedAccountsService } from '@happier-dev/plugin-sdk/connected-accounts';
import type { ManagedProviderRuntime } from '@happier-dev/plugin-sdk/providers';
import type {
  ManagedServiceHandle,
  ManagedServices,
} from '@happier-dev/plugin-sdk/managed-services';
import {
  PROVIDER_WIRE_PROTOCOL_LIMITS_V1,
  ProviderConnectionIdSchema,
} from '@happier-dev/protocol';

import type { ResolvedManagedProviderRuntime } from '@/plugins/projection/registry/types';
import { createManagedPluginSourceCustody } from '@/plugins/runtime/lifecycle/contributions/runtimeIdentity.testkit';
import { logger } from '@/ui/logger';
import { CLIPROXYAPI_PROVIDER_CONTRIBUTION } from '../../../../../packages/plugins/cliproxyapi/src/provider/contribution';
import { CLIPROXYAPI_PUBLIC_MANAGED_PROVIDER_RUNTIME } from '../../../../../packages/plugins/cliproxyapi/src/provider/publicManagedRuntime';

import { createProviderLaunchResourceScope } from './resourceScope';
import { startPublicManagedProviderRuntime } from './publicManagedProviderRuntimeStart';

function connectedAccounts(): ConnectedAccountsService {
  return Object.freeze({
    async getBinding() { return null; },
    async requestSelection() { throw new Error('selection is unavailable during activation'); },
    async materialize() { throw new Error('no materialization expected'); },
    listAccounts: async () => {
        throw new Error('Connected Account listing is outside this fixture');
    },
    materializeListedAccount: async () => {
        throw new Error('Exact-listed Connected Account materialization is outside this fixture');
    },
    watch() { return Object.freeze({ dispose() {} }); },
  });
}

function managedServiceHandle(
  dispose: ManagedServiceHandle['dispose'] = vi.fn(async () => undefined),
): ManagedServiceHandle {
  const snapshot = Object.freeze({
    id: 'cliproxyapi',
    state: 'healthy' as const,
    mode: 'spawn' as const,
    baseUrl: 'http://127.0.0.1:45123',
    startedAtMs: 10,
    lastHealthyAtMs: 11,
    diagnostics: Object.freeze([]),
    diagnosticsTruncated: false,
  });
  return Object.freeze({
    snapshot: () => snapshot,
    observe(listener: Parameters<ManagedServiceHandle['observe']>[0]) {
      listener(snapshot);
      return Object.freeze({ dispose() {} });
    },
    async waitUntilHealthy() { return snapshot; },
    async request() { throw new Error('Unexpected managed service request'); },
    async stop() { return Object.freeze({ status: 'stopped' as const }); },
    dispose,
  });
}

function managedServices(): ManagedServices {
  const unavailable = async (): Promise<never> => {
    throw new Error('not used');
  };
  return Object.freeze({
    dependencies: Object.freeze({
      status: unavailable,
      ensure: unavailable,
      update: unavailable,
      remove: unavailable,
    }),
    supervise: unavailable,
    observeWorkload: unavailable,
  });
}

function resolvedRuntime(
  runtime: ManagedProviderRuntime,
  isCurrent: () => boolean = () => true,
): ResolvedManagedProviderRuntime {
  return Object.freeze({
    runtime,
    activationOccurrenceId: 'activation-7',
    sourceCustody: createManagedPluginSourceCustody('immutable-7'),
    isCurrent,
  });
}

describe('public managed Provider runtime start coordinator', () => {
  it('G1 retains shared consumer cleanup through session disposal without process adoption', async () => {
    const dispose = vi.fn(async () => undefined);
    const service = managedServiceHandle(dispose);
    const runtime = resolvedRuntime({ start: async () => ({
      service,
      endpoints: [{ endpointTemplateId: 'responses', endpoint: { kind: 'servicePath', path: '/v1' } }],
    }) });
    const scope = createProviderLaunchResourceScope();
    const result = await startPublicManagedProviderRuntime({
      identity: { pluginId: 'cliproxyapi', localId: 'cliproxyapi' },
      request: { reason: 'sessionDemand', connectionId: ProviderConnectionIdSchema.parse('connection-1'), connectionRevision: 1, endpointTemplateIds: ['responses'] },
      acquireRuntime: async () => runtime,
      connectedAccounts: connectedAccounts(),
      custody: {
        lifetime: 'sharedConsumer',
        managedServices: managedServices(),
        projectEndpointAccess: async () => ({ access: 'consumer-access', isCurrent: () => true }),
      },
      isAuthorizationCurrent: () => true,
      revalidateAuthorization: async () => true,
      signal: new AbortController().signal,
      launchResourceScope: scope,
    });
    expect(result).toMatchObject({ ok: true, access: 'consumer-access' });
    expect(dispose).not.toHaveBeenCalled();
    await scope.transfer()?.();
    expect(dispose).toHaveBeenCalledOnce();
  });
  it('snapshots the authorized request before invoking plugin code', async () => {
    const dispose = vi.fn(async () => undefined);
    const service = managedServiceHandle(dispose);
    const endpointTemplateIds = ['responses'];
    const request = {
      reason: 'explicitStartLocal' as const,
      endpointTemplateIds,
    };
    const start = vi.fn<ManagedProviderRuntime['start']>(async (received) => {
      endpointTemplateIds[0] = 'not-authorized';
      expect(received).not.toBe(request);
      expect(Object.isFrozen(received)).toBe(true);
      expect(Object.isFrozen(received.endpointTemplateIds)).toBe(true);
      return Object.freeze({
        service,
        endpoints: Object.freeze([Object.freeze({
          endpointTemplateId: 'not-authorized',
          endpoint: Object.freeze({ kind: 'servicePath' as const, path: '/v1' }),
        })]),
      });
    });
    const runtime = resolvedRuntime(Object.freeze({ start }));

    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request,
      acquireRuntime: async () => runtime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({
        managedServices: managedServices(),
        projectEndpointAccess: vi.fn(),
      }),
      isAuthorizationCurrent: () => true,
      revalidateAuthorization: async () => true,
      signal: new AbortController().signal,
      launchResourceScope: createProviderLaunchResourceScope(),
    });

    expect(result).toEqual({ ok: false, code: 'managed_provider_result_invalid' });
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('rejects an unknown reason before runtime acquisition', async () => {
    const acquireRuntime = vi.fn();
    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: {
        reason: 'unknown-reason',
        connectionId: ProviderConnectionIdSchema.parse('connection-1'),
        connectionRevision: 4,
        endpointTemplateIds: ['responses'],
      } as never,
      acquireRuntime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({
        managedServices: managedServices(),
        projectEndpointAccess: vi.fn(),
      }),
      isAuthorizationCurrent: () => true,
      revalidateAuthorization: async () => true,
      signal: new AbortController().signal,
      launchResourceScope: createProviderLaunchResourceScope(),
    });

    expect(result).toEqual({ ok: false, code: 'managed_provider_request_invalid' });
    expect(acquireRuntime).not.toHaveBeenCalled();
  });

  it('reports a pre-aborted invocation before runtime acquisition', async () => {
    const controller = new AbortController();
    controller.abort('cancelled before admission');
    const acquireRuntime = vi.fn();
    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: Object.freeze({
        reason: 'explicitStartLocal' as const,
        endpointTemplateIds: Object.freeze(['responses']),
      }),
      acquireRuntime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({
        managedServices: managedServices(),
        projectEndpointAccess: vi.fn(),
      }),
      isAuthorizationCurrent: () => true,
      revalidateAuthorization: async () => true,
      signal: controller.signal,
      launchResourceScope: createProviderLaunchResourceScope(),
    });

    expect(result).toEqual({ ok: false, code: 'managed_provider_start_aborted' });
    expect(acquireRuntime).not.toHaveBeenCalled();
  });

  it('reports cancellation when initial runtime acquisition settles unavailable after abort', async () => {
    const controller = new AbortController();
    const acquireRuntime = vi.fn(async () => {
      controller.abort('cancelled while acquiring runtime');
      return null;
    });

    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: Object.freeze({
        reason: 'explicitStartLocal' as const,
        endpointTemplateIds: Object.freeze(['responses']),
      }),
      acquireRuntime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({
        managedServices: managedServices(),
        projectEndpointAccess: vi.fn(),
      }),
      isAuthorizationCurrent: () => true,
      revalidateAuthorization: async () => true,
      signal: controller.signal,
      launchResourceScope: createProviderLaunchResourceScope(),
    });

    expect(result).toEqual({ ok: false, code: 'managed_provider_start_aborted' });
    expect(acquireRuntime).toHaveBeenCalledOnce();
  });

  it('preserves a missing custody helper as runtime unavailable', async () => {
    const runtime = resolvedRuntime(Object.freeze({
      start: async () => {
        throw new PluginError({
          code: 'plugin_managed_server_custody_failed',
          message: 'Managed server process-tree custody helper is unavailable on Windows',
        });
      },
    }));

    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: Object.freeze({
        reason: 'explicitStartLocal' as const,
        endpointTemplateIds: Object.freeze(['responses']),
      }),
      acquireRuntime: async () => runtime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({
        managedServices: managedServices(),
        projectEndpointAccess: vi.fn(),
      }),
      isAuthorizationCurrent: () => true,
      revalidateAuthorization: async () => true,
      signal: new AbortController().signal,
      launchResourceScope: createProviderLaunchResourceScope(),
    });

    expect(result).toMatchObject({
      ok: false,
      code: 'managed_provider_runtime_unavailable',
    });
  });

  it('preserves packaged runtime binary absence as runtime unavailable', async () => {
    const runtime = resolvedRuntime(Object.freeze({
      start: async () => {
        throw new PluginError({
          code: 'plugin_packaged_runtime_binary_unavailable',
          message: 'runtime installation is unavailable',
        });
      },
    }));

    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: Object.freeze({ reason: 'explicitStartLocal' as const, endpointTemplateIds: Object.freeze(['responses']) }),
      acquireRuntime: async () => runtime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({ managedServices: managedServices(), projectEndpointAccess: vi.fn() }),
      isAuthorizationCurrent: () => true,
      revalidateAuthorization: async () => true,
      signal: new AbortController().signal,
      launchResourceScope: createProviderLaunchResourceScope(),
    });

    expect(result).toMatchObject({ ok: false, code: 'managed_provider_runtime_unavailable' });
  });

  it.each([
    'Managed server job custody could not be established',
    'Managed server process identity could not be captured safely',
    'Managed server custody could not be established',
  ])('keeps transient managed custody failure retryable (%s)', async (message) => {
    const runtime = resolvedRuntime(Object.freeze({
      start: async () => {
        throw new PluginError({ code: 'plugin_managed_server_custody_failed', message });
      },
    }));

    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: Object.freeze({ reason: 'explicitStartLocal' as const, endpointTemplateIds: Object.freeze(['responses']) }),
      acquireRuntime: async () => runtime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({ managedServices: managedServices(), projectEndpointAccess: vi.fn() }),
      isAuthorizationCurrent: () => true,
      revalidateAuthorization: async () => true,
      signal: new AbortController().signal,
      launchResourceScope: createProviderLaunchResourceScope(),
    });

    expect(result).toMatchObject({ ok: false, code: 'managed_provider_start_failed' });
  });

  it.each([
    { error: new AggregateError([new PluginError({ code: 'plugin_managed_service_establishment_failed', message: 'Managed authentication refused',
      failureCause: { phase: 'providers.authenticate', errorClass: 'Error', errorCode: 'provider_endpoint_auth_required',
        nativeErrorCode: 'GATEWAY_AUTH_DENIED', httpStatus: 401 },
    }), new Error('Secondary cleanup failure')]), expected: { phase: 'runtime_start', errorClass: 'Error', errorCode: 'plugin_managed_service_establishment_failed', message: 'Managed authentication refused' } },
    { error: new PluginError({ code: 'plugin_managed_service_establishment_failed', message: 'Managed process exited', details: {
      establishmentFailure: { cause: 'process_exited', exitCode: 17, signal: 'SIGTERM', lastStderrLine: 'Error: bind failed; Authorization: Bearer fixture-secret\nsecond stderr line' },
    } }), expected: { phase: 'runtime_start', errorClass: 'Error', errorCode: 'plugin_managed_service_establishment_failed', exitCode: 17, signal: 'SIGTERM', message: 'Managed process exited', stderrLine: expect.stringContaining('Error: bind failed') } },
    { error: Object.assign(new Error('Managed runtime failed'), { name: 'private name', code: 'private code',
      details: { establishmentFailure: { exitCode: 'private exit', signal: 'private signal' } },
    }), expected: { phase: 'runtime_start', errorClass: 'Error', message: 'Managed runtime failed' } },
  ])('retains sanitized runtime startup cause ($expected.errorCode)', async ({ error, expected }) => {
    const runtime = resolvedRuntime(Object.freeze({ start: async () => { throw error; } }));
    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: Object.freeze({ reason: 'explicitStartLocal' as const, endpointTemplateIds: Object.freeze(['responses']) }),
      acquireRuntime: async () => runtime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({ managedServices: managedServices(), projectEndpointAccess: vi.fn() }),
      isAuthorizationCurrent: () => true,
      revalidateAuthorization: async () => true,
      signal: new AbortController().signal,
      launchResourceScope: createProviderLaunchResourceScope(),
    });
    expect(result).toEqual({ ok: false, code: 'managed_provider_start_failed', startupFailure: {
      ...expected, failureCause: normalizeActionExecutorThrownError(
        error instanceof AggregateError ? error.errors[0] : error, 'providers.runtime_start',
      ).failureCause,
    } });
    expect(JSON.stringify(result)).not.toContain('private');
    expect(JSON.stringify(result)).not.toContain('fixture-secret');
    if (result.ok) throw new Error('Expected runtime startup refusal');
    expect(result.startupFailure?.stderrLine ?? '').not.toMatch(/[\r\n]/u);
  });

  it('retains a redacted single-line cause for the recorded plain runtime_start Error shape', async () => {
    const runtime = resolvedRuntime(Object.freeze({ start: async () => {
      throw new Error('CLIProxyAPI managed wrapper identity mismatch; Authorization: Bearer fixture-secret\nignored second line');
    } }));
    const result = await startPublicManagedProviderRuntime({
      identity: { pluginId: 'cliproxyapi', localId: 'cliproxyapi' },
      request: { reason: 'explicitStartLocal', endpointTemplateIds: ['responses'] },
      acquireRuntime: async () => runtime, connectedAccounts: connectedAccounts(),
      custody: { managedServices: managedServices(), projectEndpointAccess: vi.fn() },
      isAuthorizationCurrent: () => true, revalidateAuthorization: async () => true,
      signal: new AbortController().signal, launchResourceScope: createProviderLaunchResourceScope(),
    });
    expect(result).toMatchObject({ ok: false, code: 'managed_provider_start_failed', startupFailure: {
      phase: 'runtime_start', errorClass: 'Error', message: expect.stringContaining('CLIProxyAPI managed wrapper identity mismatch'),
    } });
    expect(JSON.stringify(result)).not.toContain('fixture-secret');
    if (result.ok) throw new Error('Expected runtime startup refusal');
    expect(result.startupFailure?.message ?? '').not.toMatch(/[\r\n]/u);
  });

  it('reports cancellation after Provider admission without misclassifying it as authorization drift', async () => {
    const controller = new AbortController();
    const dispose = vi.fn(async () => undefined);
    const service = managedServiceHandle(dispose);
    const runtime = resolvedRuntime(Object.freeze({
      start: async () => {
        controller.abort('cancelled after Provider admission');
        return Object.freeze({
          service,
          endpoints: Object.freeze([Object.freeze({
            endpointTemplateId: 'responses',
            endpoint: Object.freeze({ kind: 'servicePath' as const, path: '/v1' }),
          })]),
        });
      },
    }));
    const projectEndpointAccess = vi.fn();

    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: Object.freeze({
        reason: 'explicitStartLocal' as const,
        endpointTemplateIds: Object.freeze(['responses']),
      }),
      acquireRuntime: async () => runtime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({
        managedServices: managedServices(),
        projectEndpointAccess,
      }),
      isAuthorizationCurrent: () => true,
      revalidateAuthorization: async () => true,
      signal: controller.signal,
      launchResourceScope: createProviderLaunchResourceScope(),
    });

    expect(result).toEqual({ ok: false, code: 'managed_provider_start_aborted' });
    expect(projectEndpointAccess).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('reports cancellation before classifying a malformed result', async () => {
    const controller = new AbortController();
    const runtime = resolvedRuntime(Object.freeze({
      start: async () => {
        controller.abort('cancelled while Provider result settled');
        return null as never;
      },
    }));

    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: Object.freeze({
        reason: 'explicitStartLocal' as const,
        endpointTemplateIds: Object.freeze(['responses']),
      }),
      acquireRuntime: async () => runtime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({
        managedServices: managedServices(),
        projectEndpointAccess: vi.fn(),
      }),
      isAuthorizationCurrent: () => true,
      revalidateAuthorization: async () => true,
      signal: controller.signal,
      launchResourceScope: createProviderLaunchResourceScope(),
    });

    expect(result).toEqual({ ok: false, code: 'managed_provider_start_aborted' });
  });

  it('reports cancellation during endpoint-access projection and retires the admitted service', async () => {
    const controller = new AbortController();
    const dispose = vi.fn(async () => undefined);
    const service = managedServiceHandle(dispose);
    const runtime = resolvedRuntime(Object.freeze({
      start: async () => Object.freeze({
        service,
        endpoints: Object.freeze([Object.freeze({
          endpointTemplateId: 'responses',
          endpoint: Object.freeze({ kind: 'servicePath' as const, path: '/v1' }),
        })]),
      }),
    }));
    const projectEndpointAccess = vi.fn(async () => {
      controller.abort('cancelled while projecting endpoint access');
      return null;
    });

    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: Object.freeze({
        reason: 'explicitStartLocal' as const,
        endpointTemplateIds: Object.freeze(['responses']),
      }),
      acquireRuntime: async () => runtime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({ managedServices: managedServices(), projectEndpointAccess }),
      isAuthorizationCurrent: () => true,
      revalidateAuthorization: async () => true,
      signal: controller.signal,
      launchResourceScope: createProviderLaunchResourceScope(),
    });

    expect(result).toEqual({ ok: false, code: 'managed_provider_start_aborted' });
    expect(projectEndpointAccess).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('invokes the exact acquired public runtime once and publishes only a current opaque SVC09 projection', async () => {
    const service = managedServiceHandle();
    const start = vi.fn<ManagedProviderRuntime['start']>(async () => Object.freeze({
      service,
      endpoints: Object.freeze([
        Object.freeze({
          endpointTemplateId: 'responses',
          endpoint: Object.freeze({ kind: 'servicePath' as const, path: '/v1' }),
        }),
      ]),
    }));
    const acquired = resolvedRuntime(Object.freeze({ start }));
    const acquireRuntime = vi.fn(async () => acquired);
    const revalidateAuthorization = vi.fn(async () => true);
    const projectionCleanup = vi.fn(async () => undefined);
    const projectEndpointAccess = vi.fn(async () => Object.freeze({
      access: Object.freeze({ kind: 'opaque-endpoint-access' as const }),
      isCurrent: () => true,
      cleanup: projectionCleanup,
    }));
    const launchResourceScope = createProviderLaunchResourceScope();
    const accounts = connectedAccounts();
    const services = managedServices();

    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: Object.freeze({
        reason: 'catalogProbe' as const,
        connectionId: ProviderConnectionIdSchema.parse('connection-1'),
        connectionRevision: 4,
        endpointTemplateIds: Object.freeze(['responses']),
      }),
      acquireRuntime,
      connectedAccounts: accounts,
      custody: Object.freeze({ managedServices: services, projectEndpointAccess }),
      isAuthorizationCurrent: () => true,
      revalidateAuthorization,
      signal: new AbortController().signal,
      launchResourceScope,
    });

    expect(result).toMatchObject({
      ok: true,
      access: { kind: 'opaque-endpoint-access' },
    });
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'catalogProbe',
        connectionId: ProviderConnectionIdSchema.parse('connection-1'),
        connectionRevision: 4,
        endpointTemplateIds: ['responses'],
      }),
      expect.objectContaining({
        connectedAccounts: accounts,
        managedServices: services,
      }),
    );
    // Admitted once: the runtime is acquired once and never re-acquired to re-compare it.
    expect(acquireRuntime).toHaveBeenCalledTimes(1);
    expect(revalidateAuthorization).toHaveBeenCalledOnce();
    expect(projectEndpointAccess).toHaveBeenCalledWith(expect.objectContaining({
      service,
      endpoints: [{ endpointTemplateId: 'responses', servicePath: '/v1' }],
    }));
    expect(result.ok && result.isCurrent()).toBe(true);

    await launchResourceScope.release();
    expect(projectionCleanup).toHaveBeenCalledTimes(1);
  });

  it.each(['runtime', 'projection'] as const)('finishes admitted startup when policy changes during %s, then refuses the next start', async changeAt => {
    let allowed = true;
    const dispose = vi.fn(async () => undefined);
    const service = managedServiceHandle(dispose);
    const runtime = resolvedRuntime({ start: async () => {
      if (changeAt === 'runtime') allowed = false;
      return { service, endpoints: [{ endpointTemplateId: 'responses', endpoint: { kind: 'servicePath', path: '/v1' } }] };
    } });
    const scope = createProviderLaunchResourceScope();
    const revalidateAuthorization = vi.fn(async () => allowed);
    const input = {
      identity: { pluginId: 'cliproxyapi', localId: 'cliproxyapi' },
      request: { reason: 'explicitStartLocal' as const, endpointTemplateIds: ['responses'] },
      acquireRuntime: async () => runtime,
      connectedAccounts: connectedAccounts(),
      custody: {
        managedServices: managedServices(),
        projectEndpointAccess: async () => {
          if (changeAt === 'projection') allowed = false;
          return { access: 'admitted-access', isCurrent: () => true };
        },
      },
      isAuthorizationCurrent: () => true,
      revalidateAuthorization,
      signal: new AbortController().signal,
      launchResourceScope: scope,
    };
    const result = await startPublicManagedProviderRuntime(input);
    expect(result).toMatchObject({ ok: true, access: 'admitted-access' });
    expect(dispose).not.toHaveBeenCalled();
    expect(revalidateAuthorization).toHaveBeenCalledOnce();
    await expect(startPublicManagedProviderRuntime({ ...input, launchResourceScope: createProviderLaunchResourceScope() }))
      .resolves.toMatchObject({ ok: false, code: 'managed_provider_authorization_changed' });
    await scope.release();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('accepts an additive trusted managed endpoint result and retains lifecycle custody', async () => {
    const dispose = vi.fn(async () => undefined);
    const service = managedServiceHandle(dispose);
    const endpointResult = Object.freeze({
      service,
      endpoints: Object.freeze([Object.freeze({
        endpointTemplateId: 'responses',
        endpoint: Object.freeze({
          kind: 'servicePath' as const,
          path: '/v1',
          pluginMetadata: Object.freeze({ source: 'cliproxyapi' }),
        }),
        pluginMetadata: Object.freeze({ feature: 'responses' }),
      })]),
      pluginMetadata: Object.freeze({ version: 2 }),
    });
    const projectEndpointAccess = vi.fn(async () => Object.freeze({
      access: Object.freeze({ kind: 'opaque-endpoint-access' as const }),
      isCurrent: () => true,
    }));
    const launchResourceScope = createProviderLaunchResourceScope();
    const runtime = resolvedRuntime(Object.freeze({ start: async () => endpointResult }));

    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: Object.freeze({
        reason: 'explicitStartLocal' as const,
        endpointTemplateIds: Object.freeze(['responses']),
      }),
      acquireRuntime: async () => runtime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({
        managedServices: managedServices(),
        projectEndpointAccess,
      }),
      isAuthorizationCurrent: () => true,
      revalidateAuthorization: async () => true,
      signal: new AbortController().signal,
      launchResourceScope,
    });

    expect(result).toMatchObject({
      ok: true,
    });
    expect(projectEndpointAccess).toHaveBeenCalledOnce();

    await launchResourceScope.release();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('rejects a reordered runtime result and disposes the returned handle exactly once', async () => {
    const dispose = vi.fn(async () => undefined);
    const service = managedServiceHandle(dispose);
    const runtime = resolvedRuntime(Object.freeze({
      start: async () => Object.freeze({
        service,
        endpoints: Object.freeze([
          Object.freeze({
            endpointTemplateId: 'chat',
            endpoint: Object.freeze({ kind: 'servicePath' as const, path: '/chat' }),
          }),
          Object.freeze({
            endpointTemplateId: 'responses',
            endpoint: Object.freeze({ kind: 'servicePath' as const, path: '/v1' }),
          }),
        ]),
      }),
    }));
    const projectEndpointAccess = vi.fn();

    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: Object.freeze({
        reason: 'explicitStartLocal' as const,
        endpointTemplateIds: Object.freeze(['responses', 'chat']),
      }),
      acquireRuntime: async () => runtime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({
        managedServices: managedServices(),
        projectEndpointAccess,
      }),
      isAuthorizationCurrent: () => true,
      revalidateAuthorization: async () => true,
      signal: new AbortController().signal,
      launchResourceScope: createProviderLaunchResourceScope(),
    });

    expect(result).toEqual({ ok: false, code: 'managed_provider_result_invalid' });
    expect(projectEndpointAccess).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('accepts a nonempty request-ordered endpoint subset and retains ordinary cleanup custody', async () => {
    const dispose = vi.fn(async () => undefined);
    const service = managedServiceHandle(dispose);
    const runtime = resolvedRuntime(Object.freeze({
      start: async () => Object.freeze({
        service,
        endpoints: Object.freeze([Object.freeze({
          endpointTemplateId: 'chat',
          endpoint: Object.freeze({ kind: 'servicePath' as const, path: '/chat' }),
        })]),
      }),
    }));
    const projectEndpointAccess = vi.fn(async () => Object.freeze({
      access: Object.freeze({ kind: 'opaque-endpoint-access' as const }),
      isCurrent: () => true,
    }));
    const launchResourceScope = createProviderLaunchResourceScope();

    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: Object.freeze({
        reason: 'explicitStartLocal' as const,
        endpointTemplateIds: Object.freeze(['responses', 'chat']),
      }),
      acquireRuntime: async () => runtime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({
        managedServices: managedServices(),
        projectEndpointAccess,
      }),
      isAuthorizationCurrent: () => true,
      revalidateAuthorization: async () => true,
      signal: new AbortController().signal,
      launchResourceScope,
    });

    expect(result).toMatchObject({
      ok: true,
    });
    expect(projectEndpointAccess).toHaveBeenCalledWith(expect.objectContaining({
      endpoints: [{ endpointTemplateId: 'chat', servicePath: '/chat' }],
    }));

    await launchResourceScope.release();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('starts every endpoint the Protocol lets one Provider declare', async () => {
    const endpointTemplateIds = Object.freeze(
      Array.from(
        { length: PROVIDER_WIRE_PROTOCOL_LIMITS_V1.maxProtocolsPerDeclaration },
        (_unused, index) => `endpoint-${index}`,
      ),
    );
    const dispose = vi.fn(async () => undefined);
    const service = managedServiceHandle(dispose);
    const runtime = resolvedRuntime(Object.freeze({
      start: async () => Object.freeze({
        service,
        endpoints: Object.freeze(endpointTemplateIds.map((endpointTemplateId) => (
          Object.freeze({
            endpointTemplateId,
            endpoint: Object.freeze({
              kind: 'servicePath' as const,
              path: `/${endpointTemplateId}`,
            }),
          })
        ))),
      }),
    }));
    const projectEndpointAccess = vi.fn(async () => Object.freeze({
      access: Object.freeze({ kind: 'opaque-endpoint-access' as const }),
      isCurrent: () => true,
    }));
    const launchResourceScope = createProviderLaunchResourceScope();

    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: Object.freeze({
        reason: 'explicitStartLocal' as const,
        endpointTemplateIds,
      }),
      acquireRuntime: async () => runtime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({
        managedServices: managedServices(),
        projectEndpointAccess,
      }),
      isAuthorizationCurrent: () => true,
      revalidateAuthorization: async () => true,
      signal: new AbortController().signal,
      launchResourceScope,
    });

    expect(endpointTemplateIds.length).toBeGreaterThan(4);
    expect(result).toMatchObject({ ok: true });
    expect(projectEndpointAccess).toHaveBeenCalledWith(expect.objectContaining({
      endpoints: endpointTemplateIds.map((endpointTemplateId) => ({
        endpointTemplateId,
        servicePath: `/${endpointTemplateId}`,
      })),
    }));

    await launchResourceScope.release();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('rejects an endpoint id that was not requested and disposes the returned handle', async () => {
    const dispose = vi.fn(async () => undefined);
    const service = managedServiceHandle(dispose);
    const runtime = resolvedRuntime(Object.freeze({
      start: async () => Object.freeze({
        service,
        endpoints: Object.freeze([Object.freeze({
          endpointTemplateId: 'invented',
          endpoint: Object.freeze({ kind: 'servicePath' as const, path: '/v1' }),
        })]),
      }),
    }));
    const projectEndpointAccess = vi.fn();

    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: Object.freeze({
        reason: 'explicitStartLocal' as const,
        endpointTemplateIds: Object.freeze(['responses', 'chat']),
      }),
      acquireRuntime: async () => runtime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({
        managedServices: managedServices(),
        projectEndpointAccess,
      }),
      isAuthorizationCurrent: () => true,
      revalidateAuthorization: async () => true,
      signal: new AbortController().signal,
      launchResourceScope: createProviderLaunchResourceScope(),
    });

    expect(result).toEqual({ ok: false, code: 'managed_provider_result_invalid' });
    expect(projectEndpointAccess).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('rejects a non-string endpoint id returned across the plugin boundary', async () => {
    const dispose = vi.fn(async () => undefined);
    const service = managedServiceHandle(dispose);
    const endpoint = Object.freeze({
      endpointTemplateId: 42 as never,
      endpoint: Object.freeze({ kind: 'servicePath' as const, path: '/v1' }),
    });
    const runtime = resolvedRuntime(Object.freeze({
      start: async () => Object.freeze({
        service,
        endpoints: Object.freeze([endpoint]),
      }),
    }));
    const projectEndpointAccess = vi.fn();

    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: Object.freeze({
        reason: 'explicitStartLocal' as const,
        endpointTemplateIds: Object.freeze(['responses']),
      }),
      acquireRuntime: async () => runtime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({
        managedServices: managedServices(),
        projectEndpointAccess,
      }),
      isAuthorizationCurrent: () => true,
      revalidateAuthorization: async () => true,
      signal: new AbortController().signal,
      launchResourceScope: createProviderLaunchResourceScope(),
    });

    expect(result).toEqual({ ok: false, code: 'managed_provider_result_invalid' });
    expect(projectEndpointAccess).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('rejects a duplicated returned endpoint id and disposes the returned handle', async () => {
    const dispose = vi.fn(async () => undefined);
    const service = managedServiceHandle(dispose);
    const runtime = resolvedRuntime(Object.freeze({
      start: async () => Object.freeze({
        service,
        endpoints: Object.freeze([
          Object.freeze({
            endpointTemplateId: 'responses',
            endpoint: Object.freeze({ kind: 'servicePath' as const, path: '/v1' }),
          }),
          Object.freeze({
            endpointTemplateId: 'responses',
            endpoint: Object.freeze({ kind: 'servicePath' as const, path: '/v1' }),
          }),
        ]),
      }),
    }));
    const projectEndpointAccess = vi.fn();

    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: Object.freeze({
        reason: 'explicitStartLocal' as const,
        endpointTemplateIds: Object.freeze(['responses', 'chat']),
      }),
      acquireRuntime: async () => runtime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({
        managedServices: managedServices(),
        projectEndpointAccess,
      }),
      isAuthorizationCurrent: () => true,
      revalidateAuthorization: async () => true,
      signal: new AbortController().signal,
      launchResourceScope: createProviderLaunchResourceScope(),
    });

    expect(result).toEqual({ ok: false, code: 'managed_provider_result_invalid' });
    expect(projectEndpointAccess).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('rejects a returned managed service handle without request before endpoint publication', async () => {
    const dispose = vi.fn(async () => undefined);
    const { request: _request, ...serviceWithoutRequest } = managedServiceHandle(dispose);
    const service = Object.freeze(serviceWithoutRequest);
    const runtime = resolvedRuntime(Object.freeze({
      start: async () => Object.freeze({
        service: service as never,
        endpoints: Object.freeze([Object.freeze({
          endpointTemplateId: 'responses',
          endpoint: Object.freeze({ kind: 'servicePath' as const, path: '/v1' }),
        })]),
      }),
    }));
    const projectEndpointAccess = vi.fn();
    const release = vi.fn();
    const launchResourceScope = createProviderLaunchResourceScope();
    launchResourceScope.register(release);

    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: Object.freeze({
        reason: 'explicitStartLocal' as const,
        endpointTemplateIds: Object.freeze(['responses']),
      }),
      acquireRuntime: async () => runtime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({
        managedServices: managedServices(),
        projectEndpointAccess,
      }),
      isAuthorizationCurrent: () => true,
      revalidateAuthorization: async () => true,
      signal: new AbortController().signal,
      launchResourceScope,
    });

    expect(result).toEqual({ ok: false, code: 'managed_provider_result_invalid' });
    expect(projectEndpointAccess).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
    expect(dispose).not.toHaveBeenCalled();
  });

  it('keeps endpoint-path safety when the trusted result carries additive fields', async () => {
    const dispose = vi.fn(async () => undefined);
    const service = managedServiceHandle(dispose);
    const runtime = resolvedRuntime(Object.freeze({
      start: async () => Object.freeze({
        service,
        endpoints: Object.freeze([
          Object.freeze({
            endpointTemplateId: 'responses',
            endpoint: Object.freeze({ kind: 'servicePath' as const, path: '/v1?unsafe' }),
            pluginMetadata: Object.freeze({ feature: 'responses' }),
          }),
        ]),
        pluginMetadata: Object.freeze({ version: 2 }),
      }),
    }));

    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: Object.freeze({
        reason: 'explicitStartLocal' as const,
        endpointTemplateIds: Object.freeze(['responses']),
      }),
      acquireRuntime: async () => runtime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({
        managedServices: managedServices(),
        projectEndpointAccess: vi.fn(),
      }),
      isAuthorizationCurrent: () => true,
      revalidateAuthorization: async () => true,
      signal: new AbortController().signal,
      launchResourceScope: createProviderLaunchResourceScope(),
    });

    expect(result).toEqual({ ok: false, code: 'managed_provider_result_invalid' });
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('accepts a long service path that stays on the loopback service origin, and still refuses one that leaves it', async () => {
    const start = async (path: string) => {
      const dispose = vi.fn(async () => undefined);
      const service = managedServiceHandle(dispose);
      const runtime = resolvedRuntime(Object.freeze({
        start: async () => Object.freeze({
          service,
          endpoints: Object.freeze([Object.freeze({
            endpointTemplateId: 'responses',
            endpoint: Object.freeze({ kind: 'servicePath' as const, path }),
          })]),
        }),
      }));
      const projectEndpointAccess = vi.fn(async () => Object.freeze({
        access: Object.freeze({ kind: 'opaque-endpoint-access' as const }),
        isCurrent: () => true,
        cleanup: async () => undefined,
      }));
      const result = await startPublicManagedProviderRuntime({
        identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
        request: Object.freeze({ reason: 'explicitStartLocal' as const, endpointTemplateIds: Object.freeze(['responses']) }),
        acquireRuntime: async () => runtime,
        connectedAccounts: connectedAccounts(),
        custody: Object.freeze({ managedServices: managedServices(), projectEndpointAccess }),
        isAuthorizationCurrent: () => true,
        revalidateAuthorization: async () => true,
        signal: new AbortController().signal,
        launchResourceScope: createProviderLaunchResourceScope(),
      });
      return { result, projectEndpointAccess };
    };
    const longPath = `/v1/${'a'.repeat(4_096)}`;
    const accepted = await start(longPath);
    expect(accepted.result).toMatchObject({ ok: true });
    expect(accepted.projectEndpointAccess).toHaveBeenCalledWith(expect.objectContaining({
      endpoints: [{ endpointTemplateId: 'responses', servicePath: longPath }],
    }));
    await expect(start('//attacker.example/v1')).resolves.toMatchObject({ result: { ok: false, code: 'managed_provider_result_invalid' } });
  });

  it('rejects late settlement after authorization changes and publishes no endpoint access', async () => {
    const dispose = vi.fn(async () => undefined);
    const service = managedServiceHandle(dispose);
    let current = true;
    const runtime = resolvedRuntime(Object.freeze({
      start: async () => {
        current = false;
        return Object.freeze({
          service,
          endpoints: Object.freeze([
            Object.freeze({
              endpointTemplateId: 'responses',
              endpoint: Object.freeze({ kind: 'servicePath' as const, path: '/v1' }),
            }),
          ]),
        });
      },
    }), () => current);
    const projectEndpointAccess = vi.fn();

    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: Object.freeze({
        reason: 'sessionDemand' as const,
        connectionId: ProviderConnectionIdSchema.parse('connection-1'),
        connectionRevision: 4,
        endpointTemplateIds: Object.freeze(['responses']),
      }),
      acquireRuntime: async () => runtime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({
        managedServices: managedServices(),
        projectEndpointAccess,
      }),
      isAuthorizationCurrent: () => current,
      revalidateAuthorization: async () => current,
      signal: new AbortController().signal,
      launchResourceScope: createProviderLaunchResourceScope(),
    });

    expect(result).toEqual({ ok: false, code: 'managed_provider_authorization_changed' });
    expect(projectEndpointAccess).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('aborts the invocation before failure cleanup retires Provider-owned resources', async () => {
    let current = true;
    const dispose = vi.fn(async () => undefined);
    const start: ManagedProviderRuntime['start'] = async (_request, context) => {
      const service = managedServiceHandle(async () => {
        if (!context.signal.aborted) {
          throw new Error('cleanup ran before invocation fencing');
        }
        await dispose();
      });
      current = false;
      return Object.freeze({
        service,
        endpoints: Object.freeze([Object.freeze({
          endpointTemplateId: 'responses',
          endpoint: Object.freeze({ kind: 'servicePath' as const, path: '/v1' }),
        })]),
      });
    };
    const runtime = resolvedRuntime(Object.freeze({
      start,
    }), () => current);

    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: Object.freeze({
        reason: 'explicitStartLocal' as const,
        endpointTemplateIds: Object.freeze(['responses']),
      }),
      acquireRuntime: async () => runtime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({
        managedServices: managedServices(),
        projectEndpointAccess: vi.fn(),
      }),
      isAuthorizationCurrent: () => current,
      revalidateAuthorization: async () => current,
      signal: new AbortController().signal,
      launchResourceScope: createProviderLaunchResourceScope(),
    });

    expect(result).toEqual({ ok: false, code: 'managed_provider_authorization_changed' });
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('leaves an adopted Session service with runner custody when the daemon projection retires', async () => {
    const dispose = vi.fn(async () => undefined);
    const service = managedServiceHandle(dispose);
    const projectionCleanup = vi.fn(async () => undefined);
    const runtime = resolvedRuntime(Object.freeze({
      start: async () => Object.freeze({
        service,
        endpoints: Object.freeze([Object.freeze({
          endpointTemplateId: 'responses',
          endpoint: Object.freeze({ kind: 'servicePath' as const, path: '/v1' }),
        })]),
      }),
    }));
    const launchResourceScope = createProviderLaunchResourceScope();
    const adoptService = vi.fn(async () => undefined);

    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: Object.freeze({
        reason: 'sessionDemand' as const,
        connectionId: ProviderConnectionIdSchema.parse('connection-1'),
        connectionRevision: 4,
        endpointTemplateIds: Object.freeze(['responses']),
      }),
      acquireRuntime: async () => runtime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({
        managedServices: managedServices(),
        adoptService,
        projectEndpointAccess: async () => Object.freeze({
          access: Object.freeze({ kind: 'runner-owned-access' as const }),
          isCurrent: () => true,
          cleanup: projectionCleanup,
        }),
      }),
      isAuthorizationCurrent: () => true,
      revalidateAuthorization: async () => true,
      signal: new AbortController().signal,
      launchResourceScope,
    });

    expect(result).toMatchObject({ ok: true });
    expect(adoptService).toHaveBeenCalledWith('cliproxyapi');

    const retireDaemonProjection = launchResourceScope.transfer();
    await retireDaemonProjection?.();

    expect(projectionCleanup).toHaveBeenCalledOnce();
    expect(dispose).not.toHaveBeenCalled();
  });

  it('fails and cleans an unadopted Session service when custody adoption is unavailable', async () => {
    const dispose = vi.fn(async () => undefined);
    const service = managedServiceHandle(dispose);
    const runtime = resolvedRuntime(Object.freeze({
      start: async () => Object.freeze({
        service,
        endpoints: Object.freeze([Object.freeze({
          endpointTemplateId: 'responses',
          endpoint: Object.freeze({ kind: 'servicePath' as const, path: '/v1' }),
        })]),
      }),
    }));

    const result = await startPublicManagedProviderRuntime({
      identity: Object.freeze({ pluginId: 'cliproxyapi', localId: 'cliproxyapi' }),
      request: Object.freeze({
        reason: 'sessionDemand' as const,
        connectionId: ProviderConnectionIdSchema.parse('connection-1'),
        connectionRevision: 4,
        endpointTemplateIds: Object.freeze(['responses']),
      }),
      acquireRuntime: async () => runtime,
      connectedAccounts: connectedAccounts(),
      custody: Object.freeze({
        managedServices: managedServices(),
        projectEndpointAccess: async () => Object.freeze({
          access: Object.freeze({ kind: 'runner-owned-access' as const }),
          isCurrent: () => true,
        }),
      }),
      isAuthorizationCurrent: () => true,
      revalidateAuthorization: async () => true,
      signal: new AbortController().signal,
      launchResourceScope: createProviderLaunchResourceScope(),
    });

    expect(result).toEqual({
      ok: false,
      code: 'managed_provider_custody_adoption_failed',
    });
    expect(dispose).toHaveBeenCalledOnce();
  });

});

it.each([
  ['acquire', 'managed_provider_runtime_unavailable'],
  ['authorization', 'managed_provider_authorization_changed'],
  ['projection', 'managed_provider_endpoint_access_unavailable'],
  ['adoption', 'managed_provider_custody_adoption_failed'],
] as const)('retains the sanitized %s failure in the managed startup result', async (phase, code) => {
  const failure = Object.assign(new TypeError('Authorization: Bearer private-fixture-value'), { code: 'ECONNREFUSED' });
  const scope = createProviderLaunchResourceScope();
  const service = managedServiceHandle();
  const runtime = resolvedRuntime({ start: async () => ({ service,
    endpoints: [{ endpointTemplateId: 'responses', endpoint: { kind: 'servicePath', path: '/v1' } }] }) });
  const result = await startPublicManagedProviderRuntime({
    identity: { pluginId: 'cliproxyapi', localId: 'cliproxyapi' },
    request: { reason: 'sessionDemand', connectionId: ProviderConnectionIdSchema.parse('connection-1'),
      connectionRevision: 1, endpointTemplateIds: ['responses'] },
    acquireRuntime: async () => { if (phase === 'acquire') throw failure; return runtime; },
    connectedAccounts: connectedAccounts(),
    custody: { managedServices: managedServices(),
      projectEndpointAccess: async () => { if (phase === 'projection') throw failure;
        return { access: {}, cleanup: async () => {}, isCurrent: () => true }; },
      adoptService: async () => { if (phase === 'adoption') throw failure; } },
    isAuthorizationCurrent: () => true,
    revalidateAuthorization: async () => { if (phase === 'authorization') throw failure; return true; },
    signal: new AbortController().signal, launchResourceScope: scope,
  });
  expect(result).toMatchObject({ ok: false, code, startupFailure: {
    failureCause: { errorClass: 'TypeError', errorCode: 'ECONNREFUSED' } } });
  expect(JSON.stringify(result)).not.toContain('private-fixture-value');
});

it('keeps the startup refusal when releasing launch resources also fails', async ({ onTestFinished }) => {
  const warning = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => undefined);
  onTestFinished(() => warning.mockRestore());
  const scope = createProviderLaunchResourceScope();
  scope.register(() => {
    throw Object.assign(new Error('Authorization: Bearer private-fixture-value'), { code: 'EIO' });
  });
  const result = await startPublicManagedProviderRuntime({
    identity: { pluginId: 'cliproxyapi', localId: 'cliproxyapi' },
    request: { reason: 'sessionDemand', connectionId: ProviderConnectionIdSchema.parse('connection-1'),
      connectionRevision: 1, endpointTemplateIds: ['responses'] },
    acquireRuntime: async () => {
      throw Object.assign(new TypeError('Runtime acquisition failed'), { code: 'ECONNREFUSED' });
    },
    connectedAccounts: connectedAccounts(),
    custody: { managedServices: managedServices(), projectEndpointAccess: async () => null },
    isAuthorizationCurrent: () => true,
    revalidateAuthorization: async () => true,
    signal: new AbortController().signal,
    launchResourceScope: scope,
  });
  expect(result).toMatchObject({ ok: false, code: 'managed_provider_runtime_unavailable',
    startupFailure: { failureCause: { errorCode: 'ECONNREFUSED' } } });
  expect(warning).toHaveBeenCalledWith(expect.any(String), {
    startFailureCode: 'managed_provider_runtime_unavailable', errorClass: 'Error', errorCode: 'EIO',
  });
  expect(JSON.stringify(result)).not.toContain('private-fixture-value');
});

it('reports a failed Gateway disposal beside the typed readiness refusal', async ({ onTestFinished }) => {
  const warning = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => undefined);
  onTestFinished(() => warning.mockRestore());
  const [purpose] = CLIPROXYAPI_PROVIDER_CONTRIBUTION.connectedAccounts;
  const service = managedServiceHandle(async () => {
    throw Object.assign(new Error('private-fixture-cleanup-detail'), { code: 'EIO' });
  });
  const result = await startPublicManagedProviderRuntime({
    identity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
    request: { reason: 'explicitStartLocal', endpointTemplateIds: [purpose.endpointTemplateIds[0]!] },
    acquireRuntime: async () => resolvedRuntime(CLIPROXYAPI_PUBLIC_MANAGED_PROVIDER_RUNTIME),
    connectedAccounts: {
      ...connectedAccounts(),
      getBinding: async id => id === purpose.purpose ? {
        purpose: id, service: purpose.service, account: { service: purpose.service, accountId: 'fixture-account' },
        target: { kind: 'account', displayName: 'Fixture' },
      } : null,
    },
    custody: {
      managedServices: {
        ...managedServices(),
        supervise: async () => ({
          ...service,
          snapshot: () => ({ ...service.snapshot(), state: 'running', lastHealthyAtMs: null }),
          waitUntilHealthy: async () => { throw new PluginError({ code: 'plugin_managed_service_health_timeout' }); },
        }),
      },
      projectEndpointAccess: async () => null,
    },
    isAuthorizationCurrent: () => true,
    revalidateAuthorization: async () => true,
    signal: new AbortController().signal,
    launchResourceScope: createProviderLaunchResourceScope(),
  });

  expect(result).toMatchObject({ ok: false, code: 'managed_provider_start_failed',
    startupFailure: { failureCause: {
      phase: 'providers.cliproxyapi.readiness',
      errorCode: 'plugin_managed_service_health_timeout',
    } } });
  expect(warning).toHaveBeenCalledWith('[Provider] Managed runtime rollback failed', {
    startFailureCode: 'managed_provider_start_failed', errorClass: 'Error', errorCode: 'EIO',
  });
});
