import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PLUGIN_MANIFEST as OPENCODE_MANIFEST } from '@happier-dev/plugins-opencode/manifest';
import { createAccountPluginSettingsRecordStorage } from '@/plugins/runtime/context/accountPluginSettingsRecordStorage';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { readConfiguredExternalSessionSettings } from './configuredSourceSettings';
import { publishPluginAccountSettingsWatchInvalidation } from '@/plugins/runtime/context/pluginAccountSettingsChangeBroker';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';
import {
  ExternalSessionAgentIdSchema,
  ExternalSessionRefSchema,
  PluginAgentContributionV2Schema,
  resolveExternalSessionOperationTimelineV1,
  accountSettingsParse,
  ingestPluginManifestV2,
} from '@happier-dev/protocol';

import {
  writeExternalSessionOperationRecord,
} from '@/session/actions/externalSessions/operationRecordStore';
import { describe, expect, it, vi } from 'vitest';

import type { HostExternalSessionsAuthorService } from './privateContract';
import {
  createCurrentGlobalExternalSessionsAuthorBinding,
  createCurrentGlobalExternalSessionsAuthorService,
  createCurrentGlobalExternalSessionsTakeoverAdapter,
  type CurrentGlobalExternalSessionsAuthorService,
} from './currentGlobalAuthorService';
import type { CurrentGlobalExternalSessionsPublicAccess } from './currentGlobalRouting';
import {
  deriveExternalSessionPluginOperationDurableKey,
} from './pluginOperationDurableKey';
import { createExternalSessionHostOperationOwner } from './hostOperationOwner';
import type { ExternalSessionFollowHostOperation } from './followHostOperation';
import type { ExternalSessionExecutionSurface } from './providerOps';
import { notifyActiveAccountConnectedServicesProjection, resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot, subscribeActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

const mocks = vi.hoisted(() => ({
  ensureExternalSessionLink: vi.fn(),
  loadLinkedExternalSession: vi.fn(),
}));

vi.mock('@/api/session/external/linking/ensureExternalSessionLink', () => ({
  ensureExternalSessionLink: mocks.ensureExternalSessionLink,
}));

vi.mock('@/api/session/external/takeover/loadLinkedExternalSession', () => ({
  loadLinkedExternalSession: mocks.loadLinkedExternalSession,
}));

const unavailable = Object.freeze({
  status: 'unavailable' as const,
  code: 'test_unavailable',
});

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

const externalSessionRef = ExternalSessionRefSchema.parse({
  agentId: ExternalSessionAgentIdSchema.parse('codex'),
  sourceId: 'codex:home',
  remoteSessionId: 'remote-1',
});

const configuredAgentDefinition = PluginAgentContributionV2Schema.parse({
  id: 'codex',
  title: 'Codex',
  runtime: { kind: 'custom' },
  primary: 'sessions',
  capabilities: {
    sessions: { open: ['create'], delivery: ['newTurn'], cancel: true },
    surfaces: ['externalSessions'],
  },
  surfaces: {
    externalSession: {
      sources: [{
        sourceKind: 'codexHome',
        terminalFollow: { userRowClassification: 'explicitV1' },
        schema: {
          fields: [
            { name: 'kind', kind: 'literal', value: 'codexHome' },
            { name: 'home', kind: 'enum', values: ['user'] },
          ],
        },
        key: {
          segments: [
            { kind: 'literal', value: 'codexHome' },
            { kind: 'homeMode', field: 'home' },
          ],
        },
        instances: [{ kind: 'default', constants: { home: 'user' } }],
      }],
    },
  },
});

const configuredAgent = Object.freeze({
  id: 'codex',
  identity: Object.freeze({ pluginId: 'happier.codex', localId: 'codex' }),
  richDefinition: Object.freeze({
    provenance: 'first_party' as const,
    definition: configuredAgentDefinition,
  }),
});

const multiSourceConfiguredAgentDefinition = PluginAgentContributionV2Schema.parse({
  ...configuredAgentDefinition,
  surfaces: {
    externalSession: {
      sources: [
        {
          sourceKind: 'codexPrimary',
          terminalFollow: { userRowClassification: 'explicitV1' },
          schema: {
            fields: [{ name: 'kind', kind: 'literal', value: 'codexPrimary' }],
          },
          key: { segments: [{ kind: 'literal', value: 'codexPrimary' }] },
          instances: [{ kind: 'default', constants: {} }],
        },
        {
          sourceKind: 'codexSecondary',
          terminalFollow: { userRowClassification: 'explicitV1' },
          schema: {
            fields: [{ name: 'kind', kind: 'literal', value: 'codexSecondary' }],
          },
          key: { segments: [{ kind: 'literal', value: 'codexSecondary' }] },
          instances: [{ kind: 'default', constants: {} }],
        },
      ],
    },
  },
});

const multiSourceConfiguredAgent = Object.freeze({
  ...configuredAgent,
  richDefinition: Object.freeze({
    provenance: 'first_party' as const,
    definition: multiSourceConfiguredAgentDefinition,
  }),
});

function createAuthorService(
  list: HostExternalSessionsAuthorService['list'],
): HostExternalSessionsAuthorService {
  return Object.freeze({
    capabilities: async () => Object.freeze({
      list: unavailable,
      attach: unavailable,
      takeover: unavailable,
      transcript: unavailable,
      follow: unavailable,
    }),
    list,
    closeList: async () => {},
    attach: vi.fn(async () => Object.freeze({ sessionId: 'test-session' })),
    readTranscript: vi.fn(async () => Object.freeze({
      mode: 'page' as const,
      items: Object.freeze([]),
      nextCursor: null,
    })),
    followTranscript: vi.fn(async () => unavailable),
    takeover: vi.fn(async () => Object.freeze({
      sessionId: 'test-session',
      operationId: 'operation-1',
      revision: 1,
    })),
  });
}

function createCurrentOwner(
  authorService: HostExternalSessionsAuthorService,
): CurrentGlobalExternalSessionsAuthorService {
  return Object.freeze({
    authorService,
    candidateIndexIdentities: Object.freeze([]),
    sourceRefusals: Object.freeze([]),
    bindAuthorService: () => authorService,
    resolveAuthorSource: vi.fn(async () => Object.freeze({
      source: Object.freeze({ kind: 'testSource' }),
      externalLinkedTakeoverWriterSafety: 'unsupported' as const,
    })),
    admitPersistedTakeoverSource: vi.fn(async () => Object.freeze({
      source: Object.freeze({ kind: 'testSource' }),
      externalLinkedTakeoverWriterSafety: 'unsupported' as const,
    })),
    takeoverSourceOps: Object.freeze({
      resolveCurrentSource: vi.fn(async () => Object.freeze({
        source: Object.freeze({ kind: 'testSource' }),
        externalLinkedTakeoverWriterSafety: 'unsupported' as const,
      })),
      ensureLink: vi.fn(async () => Object.freeze({ sessionId: 'test-session' })),
      resolveAgentRoutingId: vi.fn(async () => null),
      deriveTakeoverStartRequest: vi.fn(async () => {
        throw new Error('unused in this harness');
      }),
    }),
    compositionPort: Object.freeze({
      resolveSourceIdentity: vi.fn(async () => Object.freeze({
        status: 'unavailable' as const,
        code: 'test_unavailable',
      })),
      resolveFollowTarget: vi.fn(async () => Object.freeze({
        status: 'unavailable' as const,
        code: 'test_unavailable',
      })),
      followTranscript: vi.fn(async () => Object.freeze({
        status: 'unavailable' as const,
        code: 'test_unavailable',
      })),
    }),
    dispose: vi.fn(),
    bindCallerAuthorService: vi.fn(() => authorService),
  });
}

describe('current-global External Sessions author binding', () => {
  it('activates configured sources before reporting typed unavailable capabilities', async () => {
    const activateConfiguredSources = vi.fn(async () => {});
    const binding = createCurrentGlobalExternalSessionsAuthorBinding({
      pluginId: 'acme.sessions',
      signal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      resolveCurrent: () => null,
      activateConfiguredSources,
    });

    expect(await binding.capabilities()).toEqual({
      list: {
        status: 'unavailable',
        code: 'plugin_external_sources_unavailable',
      },
      attach: {
        status: 'unavailable',
        code: 'plugin_external_sources_unavailable',
      },
      takeover: {
        status: 'unavailable',
        code: 'plugin_external_sources_unavailable',
      },
      transcript: {
        status: 'unavailable',
        code: 'plugin_external_sources_unavailable',
      },
      follow: {
        status: 'unavailable',
        code: 'plugin_external_sources_unavailable',
      },
    });
    expect(activateConfiguredSources).toHaveBeenCalledOnce();
    expect(activateConfiguredSources).toHaveBeenCalledWith(undefined);
  });

  it('reports caller cancellation without activating configured sources', async () => {
    const activateConfiguredSources = vi.fn(async () => {});
    const operation = new AbortController();
    operation.abort();
    const binding = createCurrentGlobalExternalSessionsAuthorBinding({
      pluginId: 'acme.sessions',
      signal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      resolveCurrent: () => null,
      activateConfiguredSources,
    });

    expect(await binding.capabilities({ signal: operation.signal })).toEqual({
      list: { status: 'unavailable', code: 'plugin_operation_aborted' },
      attach: { status: 'unavailable', code: 'plugin_operation_aborted' },
      takeover: { status: 'unavailable', code: 'plugin_operation_aborted' },
      transcript: { status: 'unavailable', code: 'plugin_operation_aborted' },
      follow: { status: 'unavailable', code: 'plugin_operation_aborted' },
    });
    expect(activateConfiguredSources).not.toHaveBeenCalled();
  });

  it('fails closed when exact-demand activation clears the previously current owner', async () => {
    const list = vi.fn(async () => Object.freeze({
      items: Object.freeze([]),
      nextCursor: null,
    }));
    const staleService = createAuthorService(list);
    let current: CurrentGlobalExternalSessionsAuthorService | null =
      createCurrentOwner(staleService);
    const activateConfiguredSources = vi.fn(async (agentId?: string) => {
      expect(agentId).toBe('codex');
      current = null;
    });
    const binding = createCurrentGlobalExternalSessionsAuthorBinding({
      pluginId: 'acme.sessions',
      signal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      resolveCurrent: () => current,
      activateConfiguredSources,
    });

    await expect(binding.list({ agentId: 'codex' })).rejects.toSatisfy((error: unknown) => (
      isPluginError(error)
      && error.code === 'plugin_external_sources_unavailable'
    ));
    expect(activateConfiguredSources).toHaveBeenCalledOnce();
    expect(list).not.toHaveBeenCalled();
  });

  it('routes through the freshly current owner after exact-demand activation replaces it', async () => {
    const staleList = vi.fn(async () => Object.freeze({
      items: Object.freeze([]),
      nextCursor: null,
    }));
    const freshPage = Object.freeze({
      items: Object.freeze([]),
      nextCursor: null,
    });
    const freshList = vi.fn(async () => freshPage);
    let current: CurrentGlobalExternalSessionsAuthorService | null =
      createCurrentOwner(createAuthorService(staleList));
    const freshOwner = createCurrentOwner(createAuthorService(freshList));
    const activateConfiguredSources = vi.fn(async () => {
      current = freshOwner;
    });
    const binding = createCurrentGlobalExternalSessionsAuthorBinding({
      pluginId: 'acme.sessions',
      signal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      resolveCurrent: () => current,
      activateConfiguredSources,
    });

    await expect(binding.list({ agentId: 'codex' })).resolves.toBe(freshPage);
    expect(activateConfiguredSources).toHaveBeenCalledWith('codex');
    expect(staleList).not.toHaveBeenCalled();
    expect(freshList).toHaveBeenCalledOnce();
  });

  it('uses current-public policy for every call while retaining caller-generation custody', async () => {
    const hPage = Object.freeze({ items: Object.freeze([]), nextCursor: null });
    const iPage = Object.freeze({ items: Object.freeze([]), nextCursor: null });
    const hList = vi.fn(async () => hPage);
    const iList = vi.fn(async () => iPage);
    let current: CurrentGlobalExternalSessionsAuthorService | null =
      createCurrentOwner(createAuthorService(hList));
    let publicAccess: CurrentGlobalExternalSessionsPublicAccess = {
      status: 'available',
      scopes: [{ access: ['read', 'write', 'control'] }],
    };
    const binding = createCurrentGlobalExternalSessionsAuthorBinding({
      pluginId: 'acme.sessions',
      signal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      resolveCurrent: () => current,
      activateConfiguredSources: async () => {},
      readCurrentPublicAccess: () => publicAccess,
    });

    await expect(binding.list({ agentId: 'codex' })).resolves.toBe(hPage);

    current = createCurrentOwner(createAuthorService(iList));
    await expect(binding.list({ agentId: 'codex' })).resolves.toBe(iPage);

    publicAccess = { status: 'denied' };
    expect(await binding.capabilities()).toEqual({
      list: { status: 'unavailable', code: 'plugin_service_unavailable' },
      attach: { status: 'unavailable', code: 'plugin_service_unavailable' },
      takeover: { status: 'unavailable', code: 'plugin_service_unavailable' },
      transcript: { status: 'unavailable', code: 'plugin_service_unavailable' },
      follow: { status: 'unavailable', code: 'plugin_service_unavailable' },
    });
    await expect(binding.list({ agentId: 'codex' })).rejects.toMatchObject({
      code: 'plugin_service_unavailable',
    });
    await expect(binding.attach(externalSessionRef)).rejects.toMatchObject({
      code: 'plugin_service_unavailable',
    });
    await expect(binding.readTranscript(externalSessionRef, {
      mode: 'page',
      direction: 'older',
    })).rejects.toMatchObject({
      code: 'plugin_service_unavailable',
    });
    await expect(binding.followTranscript(externalSessionRef, {}, vi.fn())).resolves.toEqual({
      status: 'unavailable',
      code: 'plugin_service_unavailable',
    });
    await expect(binding.takeover(externalSessionRef, {
      targetStorageMode: 'persisted',
      idempotencyKey: 'policy-denied',
    })).rejects.toMatchObject({
      code: 'plugin_service_unavailable',
    });
    expect(hList).toHaveBeenCalledOnce();
    expect(iList).toHaveBeenCalledOnce();
  });

  it.each(['activation', 'leaf'] as const)('admits public read authority once before held %s and preserves the completed result', async (phase) => {
    const entered = deferred();
    const activation = deferred();
    const page = Object.freeze({ items: Object.freeze([]), nextCursor: null });
    const result = deferred<typeof page>();
    const list = vi.fn(async () => {
      if (phase === 'leaf') entered.resolve();
      return await result.promise;
    });
    const owner = createCurrentOwner(createAuthorService(list));
    let access: CurrentGlobalExternalSessionsPublicAccess = { status: 'available', scopes: [{ access: ['read'] }] };
    const readCurrentPublicAccess = vi.fn(() => access);
    const activateConfiguredSources = vi.fn(async () => {
      if (phase === 'activation') {
        entered.resolve();
        await activation.promise;
      }
    });
    const binding = createCurrentGlobalExternalSessionsAuthorBinding({
      pluginId: 'acme.sessions', signal: new AbortController().signal,
      isOccurrenceCurrent: () => true, resolveCurrent: () => owner,
      activateConfiguredSources, readCurrentPublicAccess,
    });
    const pending = binding.list({ agentId: 'codex' });
    const observed = pending.then(value => ({ value }), (error: unknown) => ({ error }));
    await entered.promise;
    access = { status: 'denied' };
    activation.resolve();
    result.resolve(page);
    expect(await observed).toEqual({ value: page });
    expect(readCurrentPublicAccess).toHaveBeenCalledOnce();
    await expect(binding.list({ agentId: 'codex' })).rejects.toMatchObject({ code: 'plugin_service_unavailable' });
    expect(readCurrentPublicAccess).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenCalledOnce();
    expect(activateConfiguredSources).toHaveBeenCalledOnce();
  });

  it('closes a just-opened stream when public read access was withdrawn during opening', async () => {
    const entered = deferred();
    const opened = deferred<Awaited<ReturnType<HostExternalSessionsAuthorService['followTranscript']>>>();
    const dispose = vi.fn(async () => undefined);
    const service = {
      ...createAuthorService(vi.fn(async () => ({ items: [], nextCursor: null }))),
      followTranscript: vi.fn(async () => { entered.resolve(); return await opened.promise; }),
    } satisfies HostExternalSessionsAuthorService;
    const owner = createCurrentOwner(service);
    let access: CurrentGlobalExternalSessionsPublicAccess = { status: 'available', scopes: [{ access: ['read'] }] };
    const binding = createCurrentGlobalExternalSessionsAuthorBinding({
      pluginId: 'acme.sessions', signal: new AbortController().signal,
      isOccurrenceCurrent: () => true, resolveCurrent: () => owner,
      activateConfiguredSources: async () => {}, readCurrentPublicAccess: () => access,
    });
    const pending = binding.followTranscript(externalSessionRef, {}, vi.fn());
    await entered.promise;
    access = { status: 'denied' };
    opened.resolve({ status: 'following', startingCursor: 'cursor-1', subscription: { dispose } });
    await expect(pending).resolves.toEqual({ status: 'unavailable', code: 'plugin_service_unavailable' });
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('maps read operations to Session read and attach/takeover to Session control on the public surface', async () => {
    const page = Object.freeze({ items: Object.freeze([]), nextCursor: null });
    const list = vi.fn(async () => page);
    const service = createAuthorService(list);
    const owner = createCurrentOwner(service);
    let publicAccess: CurrentGlobalExternalSessionsPublicAccess = {
      status: 'available',
      scopes: [{ access: ['read'] }],
    };
    const binding = createCurrentGlobalExternalSessionsAuthorBinding({
      pluginId: 'acme.sessions',
      signal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      resolveCurrent: () => owner,
      activateConfiguredSources: async () => {},
      readCurrentPublicAccess: () => publicAccess,
    });

    // Read operations only need a resolved scope granting Session read.
    await expect(binding.list({ agentId: 'codex' })).resolves.toBe(page);
    await expect(binding.readTranscript(externalSessionRef, {
      mode: 'page',
      direction: 'older',
    })).resolves.toMatchObject({ mode: 'page' });

    // Capabilities and follow are read operations, so the read-only caller
    // observes the underlying service result rather than a scope denial.
    expect(await binding.capabilities()).toEqual({
      list: unavailable,
      attach: unavailable,
      takeover: unavailable,
      transcript: unavailable,
      follow: unavailable,
    });
    await expect(binding.followTranscript(externalSessionRef, {}, vi.fn())).resolves.toEqual(
      unavailable,
    );

    // Control operations still fail closed on read-only scopes.
    await expect(binding.attach(externalSessionRef)).rejects.toMatchObject({
      code: 'plugin_session_scope_unavailable',
    });
    await expect(binding.takeover(externalSessionRef, {
      targetStorageMode: 'persisted',
      idempotencyKey: 'read-only-scopes',
    })).rejects.toMatchObject({ code: 'plugin_session_scope_unavailable' });

    // Control scopes flip the mapping: attach/takeover are admitted and the
    // read side is denied.
    publicAccess = { status: 'available', scopes: [{ access: ['control'] }] };
    await expect(binding.attach(externalSessionRef)).resolves.toEqual({
      sessionId: 'test-session',
    });
    await expect(binding.takeover(externalSessionRef, {
      targetStorageMode: 'persisted',
      idempotencyKey: 'control-only-scopes',
    })).resolves.toMatchObject({ operationId: 'operation-1' });
    await expect(binding.list({ agentId: 'codex' })).rejects.toMatchObject({
      code: 'plugin_session_scope_unavailable',
    });

    // Session write grants nothing on the public External Sessions surface.
    publicAccess = { status: 'available', scopes: [{ access: ['write'] }] };
    await expect(binding.list({ agentId: 'codex' })).rejects.toMatchObject({
      code: 'plugin_session_scope_unavailable',
    });
    await expect(binding.attach(externalSessionRef)).rejects.toMatchObject({
      code: 'plugin_session_scope_unavailable',
    });

    // An available resolution with no applicable scope grants nothing.
    publicAccess = { status: 'available', scopes: [] };
    await expect(binding.attach(externalSessionRef)).rejects.toMatchObject({
      code: 'plugin_session_scope_unavailable',
    });

    expect(list).toHaveBeenCalledTimes(1);
    expect(service.attach).toHaveBeenCalledTimes(1);
    expect(service.takeover).toHaveBeenCalledTimes(1);
  });

  it('fences every new author operation by the caller generation before source activation or effects', async () => {
    const list = vi.fn(async () => Object.freeze({
      items: Object.freeze([]),
      nextCursor: null,
    }));
    const service = createAuthorService(list);
    const owner = createCurrentOwner(service);
    const activateConfiguredSources = vi.fn(async () => {});
    const invocationController = new AbortController();
    let callerGenerationCurrent = true;
    const binding = createCurrentGlobalExternalSessionsAuthorBinding({
      pluginId: 'acme.sessions',
      signal: invocationController.signal,
      isOccurrenceCurrent: () => callerGenerationCurrent,
      resolveCurrent: () => owner,
      activateConfiguredSources,
    });
    const ref = ExternalSessionRefSchema.parse({
      agentId: ExternalSessionAgentIdSchema.parse('codex'),
      sourceId: 'codex:home',
      remoteSessionId: 'remote-1',
    });

    callerGenerationCurrent = false;
    invocationController.abort();

    expect(await binding.capabilities()).toEqual({
      list: { status: 'unavailable', code: 'plugin_generation_retired' },
      attach: { status: 'unavailable', code: 'plugin_generation_retired' },
      takeover: { status: 'unavailable', code: 'plugin_generation_retired' },
      transcript: { status: 'unavailable', code: 'plugin_generation_retired' },
      follow: { status: 'unavailable', code: 'plugin_generation_retired' },
    });
    await expect(binding.list({ agentId: ref.agentId })).rejects.toMatchObject({
      code: 'plugin_generation_retired',
    });
    await expect(binding.attach(ref)).rejects.toMatchObject({
      code: 'plugin_generation_retired',
    });
    await expect(binding.readTranscript(ref, {
      mode: 'page',
      direction: 'older',
    })).rejects.toMatchObject({ code: 'plugin_generation_retired' });
    await expect(binding.followTranscript(ref, {}, vi.fn())).resolves.toEqual({
      status: 'unavailable',
      code: 'plugin_generation_retired',
    });
    await expect(binding.takeover(ref, {
      targetStorageMode: 'persisted',
      idempotencyKey: 'takeover-1',
    })).rejects.toMatchObject({ code: 'plugin_generation_retired' });

    expect(activateConfiguredSources).not.toHaveBeenCalled();
    expect(owner.bindCallerAuthorService).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
    expect(service.attach).not.toHaveBeenCalled();
    expect(service.readTranscript).not.toHaveBeenCalled();
    expect(service.followTranscript).not.toHaveBeenCalled();
    expect(service.takeover).not.toHaveBeenCalled();
  });

  it('accepts structural cancellation options while rejecting unknown keys and invalid signals', async () => {
    const list = vi.fn(async () => Object.freeze({
      items: Object.freeze([]),
      nextCursor: null,
    }));
    const service = createAuthorService(list);
    const owner = createCurrentOwner(service);
    const activateConfiguredSources = vi.fn(async () => {});
    const binding = createCurrentGlobalExternalSessionsAuthorBinding({
      pluginId: 'acme.sessions',
      signal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      resolveCurrent: () => owner,
      activateConfiguredSources,
    });
    let accessorReads = 0;
    const accessorOptions = Object.defineProperty({}, 'signal', {
      enumerable: true,
      get() {
        accessorReads += 1;
        return undefined;
      },
    });
    const takeoverRequest = {
      targetStorageMode: 'persisted',
      idempotencyKey: 'strict-options-takeover',
    } as unknown as Parameters<typeof binding.takeover>[1];

    await expect(binding.attach(externalSessionRef, accessorOptions as never)).resolves.toEqual({
      sessionId: 'test-session',
    });
    expect(accessorReads).toBe(1);

    const attempts = [
      () => binding.capabilities({ extra: true } as never),
      () => binding.list(undefined, { extra: true } as never),
      () => binding.readTranscript(
        externalSessionRef,
        { mode: 'page', direction: 'older' },
        { signal: {} } as never,
      ),
      () => binding.takeover(
        externalSessionRef,
        takeoverRequest,
        { extra: true } as never,
      ),
    ];

    for (const attempt of attempts) {
      await expect(attempt()).rejects.toMatchObject({
        code: 'plugin_external_options_invalid',
      });
    }

    expect(activateConfiguredSources).toHaveBeenCalledOnce();
    expect(owner.bindCallerAuthorService).toHaveBeenCalledOnce();
    expect(list).not.toHaveBeenCalled();
    expect(service.attach).toHaveBeenCalledOnce();
    expect(service.readTranscript).not.toHaveBeenCalled();
    expect(service.takeover).not.toHaveBeenCalled();
  });

  it('reapplies caller cancellation before a late downstream deadline failure', async () => {
    let rejectList: ((error: unknown) => void) | undefined;
    const list = vi.fn(async () => await new Promise<never>((_resolve, reject) => {
      rejectList = reject;
    }));
    const owner = createCurrentOwner(createAuthorService(list));
    const invocationController = new AbortController();
    const binding = createCurrentGlobalExternalSessionsAuthorBinding({
      pluginId: 'acme.sessions',
      signal: invocationController.signal,
      isOccurrenceCurrent: () => true,
      resolveCurrent: () => owner,
      activateConfiguredSources: vi.fn(async () => {}),
    });

    const pending = binding.list();
    await vi.waitFor(() => expect(list).toHaveBeenCalledOnce());
    invocationController.abort();
    rejectList?.(new PluginError({
      code: 'plugin_operation_deadline_exceeded',
      message: 'deadline',
    }));

    await expect(pending).rejects.toMatchObject({
      code: 'plugin_operation_aborted',
    });
  });

  it('does not activate cold sources for pre-aborted list or follow invocations', async () => {
    const sourceOwner = createCurrentOwner(createAuthorService(vi.fn(async () => Object.freeze({
      items: Object.freeze([]),
      nextCursor: null,
    }))));
    let current: CurrentGlobalExternalSessionsAuthorService | null = null;
    const activateConfiguredSources = vi.fn(async () => {
      current = sourceOwner;
    });
    const invocationController = new AbortController();
    invocationController.abort();
    const binding = createCurrentGlobalExternalSessionsAuthorBinding({
      pluginId: 'acme.sessions',
      signal: invocationController.signal,
      isOccurrenceCurrent: () => true,
      resolveCurrent: () => current,
      activateConfiguredSources,
    });

    await expect(binding.list()).rejects.toMatchObject({
      code: 'plugin_operation_aborted',
    });
    await expect(binding.followTranscript(
      ExternalSessionRefSchema.parse({
        agentId: 'codex',
        sourceId: 'codex:home',
        remoteSessionId: 'remote-1',
      }),
      {},
      vi.fn(),
    )).resolves.toEqual({
      status: 'unavailable',
      code: 'plugin_operation_aborted',
    });

    expect(activateConfiguredSources).not.toHaveBeenCalled();
    expect(current).toBeNull();
    expect(sourceOwner.bindCallerAuthorService).not.toHaveBeenCalled();
  });

  it('settles a list promptly on caller abort while unresolved shared activation stays independent and inert', async () => {
    const activation = deferred();
    const list = vi.fn(async () => Object.freeze({
      items: Object.freeze([]),
      nextCursor: null,
    }));
    const owner = createCurrentOwner(createAuthorService(list));
    const operationController = new AbortController();
    const activateConfiguredSources = vi.fn(async () => await activation.promise);
    const binding = createCurrentGlobalExternalSessionsAuthorBinding({
      pluginId: 'acme.sessions',
      signal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      resolveCurrent: () => owner,
      activateConfiguredSources,
    });

    const pending = binding.list(undefined, { signal: operationController.signal });
    await vi.waitFor(() => expect(activateConfiguredSources).toHaveBeenCalledOnce());
    const rejection = expect(pending).rejects.toMatchObject({
      code: 'plugin_operation_aborted',
    });
    operationController.abort();

    await rejection;
    expect(list).not.toHaveBeenCalled();

    activation.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(list).not.toHaveBeenCalled();
  });

  it('keeps a concurrent invocation live when another caller abandons the same unresolved activation demand', async () => {
    const activation = deferred();
    const page = Object.freeze({
      items: Object.freeze([]),
      nextCursor: null,
    });
    const list = vi.fn(async () => page);
    const owner = createCurrentOwner(createAuthorService(list));
    const abandonedController = new AbortController();
    const activateConfiguredSources = vi.fn(async () => await activation.promise);
    const binding = createCurrentGlobalExternalSessionsAuthorBinding({
      pluginId: 'acme.sessions',
      signal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      resolveCurrent: () => owner,
      activateConfiguredSources,
    });

    const abandoned = binding.list(undefined, {
      signal: abandonedController.signal,
    });
    const surviving = binding.list();
    await vi.waitFor(() => expect(activateConfiguredSources).toHaveBeenCalledTimes(2));
    const abandonedRejection = expect(abandoned).rejects.toMatchObject({
      code: 'plugin_operation_aborted',
    });
    abandonedController.abort();

    await abandonedRejection;
    activation.resolve();

    await expect(surviving).resolves.toBe(page);
    expect(list).toHaveBeenCalledOnce();
  });

  it('allows slow source activation while caller cancellation remains authoritative', async () => {
    vi.useFakeTimers();
    try {
      const activation = deferred();
      const service = createAuthorService(vi.fn(async () => Object.freeze({
        items: Object.freeze([]),
        nextCursor: null,
      })));
      const owner = createCurrentOwner(service);
      const activateConfiguredSources = vi.fn(async () => await activation.promise);
      const binding = createCurrentGlobalExternalSessionsAuthorBinding({
        pluginId: 'acme.sessions',
        signal: new AbortController().signal,
        isOccurrenceCurrent: () => true,
        resolveCurrent: () => owner,
        activateConfiguredSources,
      });

      const caller = new AbortController();
      const pending = binding.attach(externalSessionRef, { signal: caller.signal });
      await Promise.resolve();
      expect(activateConfiguredSources).toHaveBeenCalledOnce();
      let settled = false;
      void pending.then(() => { settled = true; }, () => { settled = true; });
      await vi.advanceTimersByTimeAsync(46_000);
      expect(settled).toBe(false);
      expect(service.attach).not.toHaveBeenCalled();
      caller.abort();
      await expect(pending).rejects.toMatchObject({ code: 'plugin_operation_aborted' });
      activation.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(service.attach).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives generation retirement precedence over cancellation and deadline during unresolved activation', async () => {
    vi.useFakeTimers();
    try {
      const activation = deferred();
      const service = createAuthorService(vi.fn(async () => Object.freeze({
        items: Object.freeze([]),
        nextCursor: null,
      })));
      const owner = createCurrentOwner(service);
      const generationController = new AbortController();
      const operationController = new AbortController();
      let generationCurrent = true;
      const binding = createCurrentGlobalExternalSessionsAuthorBinding({
        pluginId: 'acme.sessions',
        signal: generationController.signal,
        isOccurrenceCurrent: () => generationCurrent,
        resolveCurrent: () => owner,
        activateConfiguredSources: vi.fn(async () => await activation.promise),
      });

      const pending = binding.takeover(externalSessionRef, {
        targetStorageMode: 'persisted',
        idempotencyKey: 'takeover-1',
      }, { signal: operationController.signal });
      await Promise.resolve();
      const rejection = expect(pending).rejects.toMatchObject({
        code: 'plugin_generation_retired',
      });
      vi.advanceTimersByTime(60_000);
      operationController.abort();
      generationCurrent = false;
      generationController.abort();

      await rejection;
      expect(service.takeover).not.toHaveBeenCalled();

      activation.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(service.takeover).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('current-global External Sessions takeover source resolution', () => {
  it('keeps configured sources settled through unrelated projection notices and rebuilds on key retirement', async () => {
    resetActiveAccountSettingsSnapshotForTests();
    const snapshot = { source: 'network' as const, scopeKey: 'configured-account', settingsVersion: 1, loadedAtMs: 1,
      settings: accountSettingsParse({}), settingsSecretsReadKeys: [new Uint8Array([1])] };
    setActiveAccountSettingsSnapshot(snapshot);
    const rawWake = vi.fn();
    const unsubscribe = subscribeActiveAccountSettingsSnapshot(rawWake);
    const validateSource = vi.fn<NonNullable<ExternalSessionExecutionSurface['validateSource']>>(async ({ source }) => ({ ok: true, source }));
    const surface: ExternalSessionExecutionSurface = {
      validateSource,
      listCandidates: async () => ({ candidates: [], nextCursor: null }),
      pageTranscript: async () => ({ items: [], nextCursor: null, tailCursor: null, hasMore: false, truncated: false }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    const retirement = new AbortController();
    const service = await createCurrentGlobalExternalSessionsAuthorService({
      resolveCatalogEntry: async () => null,
      agents: [configuredAgent],
      readCredentials: async () => null,
      resolveMachineId: () => null,
      resolveAgentRuntime: () => ({ occurrenceId: 'configured-occurrence',
        sourceCustody: { kind: 'development', registeredRootId: 'configured-source-root' },
        retirementSignal: retirement.signal, isCurrent: () => true, surface }),
      isCurrent: () => true,
    });
    try {
      expect(validateSource).toHaveBeenCalledTimes(1);
      validateSource.mockClear();
      for (let notice = 0; notice < 20; notice++) {
        notifyActiveAccountConnectedServicesProjection(snapshot.scopeKey, [{ pluginId: 'email.test', localId: 'imap-smtp' }]);
      }
      await service.authorService.capabilities();
      expect(validateSource).not.toHaveBeenCalled();
      expect(rawWake).not.toHaveBeenCalled();
      setActiveAccountSettingsSnapshot({ ...snapshot, settingsVersion: 2, settingsSecretsReadKeys: [] });
      await vi.waitFor(() => expect(validateSource).toHaveBeenCalledTimes(1));
      expect(rawWake).toHaveBeenCalledTimes(1);
    } finally { service.dispose(); unsubscribe(); resetActiveAccountSettingsSnapshotForTests(); }
  });

  it('reports current link-admission availability in capabilities and candidate hints', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-current-global-capabilities-'));
    const hostOwner = createExternalSessionHostOperationOwner();
    const executeFollow = vi.fn<ExternalSessionFollowHostOperation['execute']>();
    const installation = await hostOwner.install({
      followOperation: Object.freeze({ execute: executeFollow }),
    });
    try {
      mocks.ensureExternalSessionLink.mockReset();
      mocks.loadLinkedExternalSession.mockReset();
      let machineId: string | null = null;
      const startPluginTakeover = vi.fn(async () => Object.freeze({
        ok: true as const,
        operation: Object.freeze({
          sessionId: 'linked-session-1',
          operationId: 'operation-1',
          revision: 1,
        }),
      }));
      const surface: ExternalSessionExecutionSurface = Object.freeze({
        externalLinkedTakeoverWriterSafety: 'native_prevention',
        // This synthetic runtime admitted a takeover contribution, so its
        // current-global author service may advertise takeover.
        externalSessionTakeoverAdmitted: true as const,
        validateSource: async ({ source }) => ({ ok: true as const, source }),
        listCandidates: async () => ({
          candidates: [{ remoteSessionId: 'remote-1', updatedAtMs: 1 }],
          nextCursor: null,
        }),
        resolveLinkIdentity: async ({ source, remoteSessionId }) => ({
          source,
          remoteSessionId,
        }),
        pageTranscript: async () => ({
          items: [],
          nextCursor: null,
          tailCursor: null,
          hasMore: false,
          truncated: false,
        }),
        readAfterTranscript: async () => ({ outcome: 'already_current' as const }),
      });
      const service = await createCurrentGlobalExternalSessionsAuthorService({
        resolveCatalogEntry: async () => null,
        agents: [configuredAgent],
        activeServerDir,
        readCredentials: async () => ({ token: 'token', encryption: null }),
        resolveMachineId: () => machineId,
        resolveAgentRuntime: () => Object.freeze({
          occurrenceId: 'occurrence-1',
          sourceCustody: { kind: 'managed', immutableGenerationId: 'immutable-generation-1', installSource: 'localPath' } as const,
          retirementSignal: new AbortController().signal,
          isCurrent: () => true,
          surface,
        }),
        externalSessionHostOperationOwner: hostOwner,
        isCurrent: () => true,
      });
      const author = service.bindCallerAuthorService({
        pluginId: 'synthetic.non-bundled',
        contextualTakeover: createCurrentGlobalExternalSessionsTakeoverAdapter({
          activeServerDir,
          pluginId: 'synthetic.non-bundled',
          startDurableTakeover: startPluginTakeover,
          resolveSourceOps: () => service.takeoverSourceOps,
        }),
      });

      expect(await author.capabilities()).toEqual({
        list: { status: 'available' },
        attach: {
          status: 'unavailable',
          code: 'plugin_external_machine_unavailable',
        },
        takeover: {
          status: 'unavailable',
          code: 'plugin_external_machine_unavailable',
        },
        transcript: { status: 'available' },
        follow: {
          status: 'unavailable',
          code: 'plugin_external_machine_unavailable',
        },
      });
      const unavailablePage = await author.list();
      expect(unavailablePage.items[0]).toMatchObject({
        capabilities: ['transcript'],
        takeover: {
          status: 'unavailable',
          code: 'plugin_external_machine_unavailable',
        },
      });
      const ref = unavailablePage.items[0]?.ref;
      if (!ref) throw new Error('expected configured candidate');
      await expect(author.attach(ref)).rejects.toMatchObject({
        code: 'plugin_external_machine_unavailable',
      });
      await expect(author.followTranscript(ref, {}, vi.fn())).resolves.toEqual({
        status: 'unavailable',
        code: 'plugin_external_machine_unavailable',
      });
      await expect(author.takeover(ref, {
        targetStorageMode: 'persisted',
        idempotencyKey: 'takeover-machine-admission',
      })).rejects.toMatchObject({
        code: 'plugin_external_machine_unavailable',
      });
      expect(mocks.ensureExternalSessionLink).not.toHaveBeenCalled();
      expect(executeFollow).not.toHaveBeenCalled();
      expect(startPluginTakeover).not.toHaveBeenCalled();

      machineId = 'machine-1';

      expect(await author.capabilities()).toEqual({
        list: { status: 'available' },
        attach: { status: 'available' },
        takeover: {
          status: 'available',
          storageModes: ['external-linked', 'persisted'],
        },
        transcript: { status: 'available' },
        follow: { status: 'available' },
      });
      const availablePage = await author.list();
      expect(availablePage.items[0]).toMatchObject({
        capabilities: ['attach', 'transcript', 'follow'],
        takeover: {
          status: 'available',
          storageModes: ['external-linked', 'persisted'],
        },
      });
      service.dispose();
    } finally {
      await installation.dispose();
      await hostOwner.retire();
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('agrees between the follow capability and follow execution when host operations were never installed', async () => {
    const activeServerDir = await mkdtemp(
      join(tmpdir(), 'happier-current-global-follow-uninstalled-'),
    );
    // Deliberately NOT installed. The owner object is constructed unconditionally at daemon
    // startup (startDaemon.ts), but a generation is installed into it only during machine-RPC
    // registration. Owner-existence and install-state are different facts, and the states where
    // they differ are real: pre-machine-bootstrap, machine reconnect, and logout/teardown.
    const hostOwner = createExternalSessionHostOperationOwner();
    try {
      mocks.ensureExternalSessionLink.mockReset();
      mocks.loadLinkedExternalSession.mockReset();
      const surface: ExternalSessionExecutionSurface = Object.freeze({
        externalLinkedTakeoverWriterSafety: 'native_prevention',
        validateSource: async ({ source }) => ({ ok: true as const, source }),
        listCandidates: async () => ({
          candidates: [{ remoteSessionId: 'remote-1', updatedAtMs: 1 }],
          nextCursor: null,
        }),
        resolveLinkIdentity: async ({ source, remoteSessionId }) => ({
          source,
          remoteSessionId,
        }),
        pageTranscript: async () => ({
          items: [],
          nextCursor: null,
          tailCursor: null,
          hasMore: false,
          truncated: false,
        }),
        readAfterTranscript: async () => ({ outcome: 'already_current' as const }),
      });
      const service = await createCurrentGlobalExternalSessionsAuthorService({
        resolveCatalogEntry: async () => null,
        agents: [configuredAgent],
        activeServerDir,
        readCredentials: async () => ({ token: 'token', encryption: null }),
        resolveMachineId: () => 'machine-1',
        resolveAgentRuntime: () => Object.freeze({
          occurrenceId: 'occurrence-1',
          sourceCustody: { kind: 'managed', immutableGenerationId: 'immutable-generation-1', installSource: 'localPath' } as const,
          retirementSignal: new AbortController().signal,
          isCurrent: () => true,
          surface,
        }),
        externalSessionHostOperationOwner: hostOwner,
        isCurrent: () => true,
      });
      const author = service.bindCallerAuthorService({
        pluginId: 'synthetic.non-bundled',
        contextualTakeover: createCurrentGlobalExternalSessionsTakeoverAdapter({
          activeServerDir,
          pluginId: 'synthetic.non-bundled',
          startDurableTakeover: vi.fn(),
          resolveSourceOps: () => service.takeoverSourceOps,
        }),
      });
      const capabilities = await author.capabilities();
      const page = await author.list();
      const ref = page.items[0]?.ref;
      if (!ref) throw new Error('expected configured candidate');
      const followed = await author.followTranscript(ref, {}, vi.fn());

      // The capability surface exists so callers can pre-check. It must not advertise an
      // operation that cannot run: capability and execution answer one question and must agree.
      expect({
        capability: capabilities.follow.status,
        execution: followed.status,
      }).toEqual({ capability: 'unavailable', execution: 'unavailable' });

      // ...and the emitted code must not claim retirement. Nothing is retired here: the
      // generation is current, it simply was never installed into the host-operation owner.
      // Reporting `plugin_generation_retired` is what made this failure unattributable and
      // sent the original investigation down the wrong path.
      expect(followed).toMatchObject({
        status: 'unavailable',
        code: 'plugin_external_follow_unavailable',
      });
      service.dispose();
    } finally {
      await hostOwner.retire();
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('keeps the admitted Account and source owner through link, retirement, and durable Start', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-current-global-takeover-'));
    try {
      const events: string[] = [];
      const tokenFor = (sub: string) => `header.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.signature`;
      const credentialsA = { token: tokenFor('takeover-account-a'), encryption: null };
      const credentialsB = { token: tokenFor('takeover-account-b'), encryption: null };
      let selectedCredentials = credentialsA;
      let sourceOwnerAvailable = true;
      const readCredentials = vi.fn(async () => selectedCredentials);
      const selectedSource = Object.freeze({ kind: 'codexSecondary' });
      const resolveLinkIdentity = vi.fn(async (input: Readonly<{
        source: Readonly<{ kind: string }>;
        remoteSessionId: string;
      }>) => Object.freeze({
        source: input.source,
        remoteSessionId: input.remoteSessionId,
      }));
      const surface: ExternalSessionExecutionSurface = Object.freeze({
        validateSource: async ({ source }) => ({ ok: true as const, source }),
        listCandidates: async ({ source }) => ({
          candidates: [{
            remoteSessionId: 'remote-shared',
            title: source.kind,
            updatedAtMs: 1,
          }],
          nextCursor: null,
        }),
        resolveLinkIdentity,
        pageTranscript: async () => ({
          items: [],
          nextCursor: null,
          tailCursor: null,
          hasMore: false,
          truncated: false,
        }),
        readAfterTranscript: async () => ({ outcome: 'already_current' as const }),
      });
      mocks.ensureExternalSessionLink.mockImplementation(async (input: Readonly<{
        source: Readonly<{ kind: string }>;
      }>) => {
        events.push(`link:${input.source.kind}`);
        selectedCredentials = credentialsB;
        sourceOwnerAvailable = false;
        return { sessionId: 'linked-session-1' };
      });
      mocks.loadLinkedExternalSession.mockResolvedValue({
        ok: true,
        session: {
          agentId: 'codex',
          machineId: 'machine-1',
          remoteSessionId: 'remote-shared',
          source: selectedSource,
          linkGeneration: 'link-generation-1',
          sessionPath: '/local/selected/workspace',
          metadata: {
            externalSessionV1: {
              v: 1,
              agentId: 'codex',
              machineId: 'machine-1',
              remoteSessionId: 'remote-shared',
              source: selectedSource,
              linkedAtMs: 1,
              qualifiedIdentity: {
                v: 1,
                agent: { pluginId: 'happier.codex', localId: 'codex' },
                source: { kind: 'codexSecondary', contractVersion: 1 },
              },
            },
          },
          rawSession: null,
        },
      });
      const startPluginTakeover = vi.fn(async () => {
        events.push('start');
        return Object.freeze({
          ok: true as const,
          operation: Object.freeze({
            sessionId: 'linked-session-1',
            operationId: 'operation-1',
            revision: 1,
          }),
        });
      });
      const service = await createCurrentGlobalExternalSessionsAuthorService({
        resolveCatalogEntry: async () => null,
        agents: [multiSourceConfiguredAgent],
        activeServerDir,
        readCredentials,
        resolveMachineId: () => 'machine-1',
        resolveAgentRuntime: () => Object.freeze({
          occurrenceId: 'occurrence-1',
          sourceCustody: { kind: 'managed', immutableGenerationId: 'immutable-generation-1', installSource: 'localPath' } as const,
          retirementSignal: new AbortController().signal,
          isCurrent: () => true,
          surface,
        }),
        isCurrent: () => true,
      });
      const author = createCurrentGlobalExternalSessionsAuthorBinding({
        pluginId: 'synthetic.non-bundled',
        signal: new AbortController().signal,
        isOccurrenceCurrent: () => true,
        activeServerDir,
        takeoverStart: startPluginTakeover,
        resolveCurrent: () => sourceOwnerAvailable ? service : null,
        activateConfiguredSources: async () => {},
      });
      const listed = await author.list();
      expect(listed.items).toHaveLength(2);
      expect(listed.items.map((candidate) => candidate.ref.remoteSessionId)).toEqual([
        'remote-shared',
        'remote-shared',
      ]);
      const selected = listed.items.find(
        (candidate) => candidate.title === 'codexSecondary',
      );
      if (!selected) throw new Error('expected exact secondary-source candidate');
      readCredentials.mockClear();

      await expect(author.takeover(selected.ref, {
        targetStorageMode: 'persisted',
        idempotencyKey: 'takeover-exact-secondary',
      })).resolves.toEqual({
        sessionId: 'linked-session-1',
        operationId: 'operation-1',
        revision: 1,
      });

      expect(resolveLinkIdentity).toHaveBeenCalledOnce();
      expect(resolveLinkIdentity).toHaveBeenCalledWith(
        expect.objectContaining({
          source: selectedSource,
          remoteSessionId: 'remote-shared',
        }),
      );
      expect(mocks.ensureExternalSessionLink).toHaveBeenCalledOnce();
      expect(mocks.ensureExternalSessionLink).toHaveBeenCalledWith(
        expect.objectContaining({ source: selectedSource }),
        expect.anything(),
      );
      expect(mocks.loadLinkedExternalSession).toHaveBeenCalledWith(
        expect.objectContaining({
          expectedIdentity: expect.objectContaining({ source: selectedSource }),
        }),
        expect.anything(),
      );
      expect(events).toEqual(['link:codexSecondary', 'start']);
      expect(readCredentials).toHaveBeenCalledOnce();
      expect(mocks.ensureExternalSessionLink).toHaveBeenCalledWith(
        expect.objectContaining({ credentials: credentialsA }),
        expect.anything(),
      );
      expect(mocks.loadLinkedExternalSession).toHaveBeenCalledWith(
        expect.objectContaining({ credentials: credentialsA }),
        expect.anything(),
      );
      expect(startPluginTakeover).toHaveBeenCalledWith(
        expect.objectContaining({
          request: expect.objectContaining({
            targetDirectory: '/local/selected/workspace',
          }),
        }),
        expect.objectContaining({
          accountScope: expect.objectContaining({ accountSubject: 'takeover-account-a' }),
          sourceAdmission: expect.objectContaining({ credentials: credentialsA }),
        }),
      );
      service.dispose();
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });
});

describe('current-global External Sessions takeover durability', () => {
  it.each([
    { sourceState: 'no configured sources', activationFailure: undefined },
    { sourceState: 'a configured source that cannot activate', activationFailure: 'plugin_agent_activation_failed' },
  ])('settles replay and conflict with $sourceState', async ({ activationFailure }) => {
    const activeServerDir = await mkdtemp(
      join(tmpdir(), 'happier-current-global-sourceless-takeover-'),
    );
    try {
      const pluginId = 'synthetic.non-bundled';
      const callerKey = 'lost-response-key';
      const durableIdempotencyKey =
        deriveExternalSessionPluginOperationDurableKey({
          pluginId,
          callerKey,
        });
      const request = {
        v: 1 as const,
        idempotencyKey: durableIdempotencyKey,
        sessionId: 'linked-session-1',
        source: {
          machineId: 'machine-1',
          remoteSessionId: externalSessionRef.remoteSessionId,
          qualifiedIdentity: {
            v: 1 as const,
            agent: { pluginId: 'happier.codex', localId: 'codex' },
            source: { kind: 'codexHome', contractVersion: 1 as const },
          },
          linkGeneration: 'link-generation-1',
          sourceGeneration: 'source-generation-1',
          sourceCustody: { kind: 'development', registeredRootId: 'source-root-1' } as const,
        },
        plan: 'takeover' as const,
        targetStorageMode: 'persisted' as const,
        targetDirectory: '/local/selected/workspace',
        targetRuntimeMode: 'terminal' as const,
      };
      await writeExternalSessionOperationRecord(activeServerDir, {
        v: 1,
        operationId: 'external-takeover:committed-before-source-removal',
        revision: 4,
        request,
        authorIntent: {
          v: 1,
          surface: 'plugin',
          kind: 'takeover',
          agentId: externalSessionRef.agentId,
          sourceId: externalSessionRef.sourceId,
          remoteSessionId: externalSessionRef.remoteSessionId,
          targetStorageMode: 'persisted',
        },
        status: 'awaiting_user_resume',
        phase: 'validating',
        timeline: resolveExternalSessionOperationTimelineV1(request),
        createdAtMs: 1,
        updatedAtMs: 1,
        priorStableStorage: { state: 'machine_only' },
        currentStorageState: 'machine_only',
        checkpoint: {
          sourcePagesRead: 0,
          stagedItemCount: 0,
          importedItemCount: 0,
          requiredItemFailures: {
            total: 0,
            record: 0,
            media: 0,
            conversion: 0,
            diagnosticsTruncated: false,
            diagnostics: [],
          },
        },
        bindings: { operationClaimId: 'claim-1' },
        progressProjection: { acknowledgedRevision: null },
        canonicalOwnerEvidence: { linkedSessionRevision: 1 },
        fence: { kind: 'none' },
        retryTargetPhase: 'validating',
      });

      const startPluginTakeover = vi.fn();
      let publicAccess: CurrentGlobalExternalSessionsPublicAccess = { status: 'denied' };
      const activateConfiguredSources = vi.fn(async () => {
        if (activationFailure) {
          throw new PluginError({ code: activationFailure, message: activationFailure });
        }
      });
      const binding = createCurrentGlobalExternalSessionsAuthorBinding({
        pluginId,
        signal: new AbortController().signal,
        isOccurrenceCurrent: () => true,
        activeServerDir,
        takeoverStart: startPluginTakeover as never,
        // A removed source and a cold configured source both lack a current owner.
        resolveCurrent: () => null,
        activateConfiguredSources,
        readCurrentPublicAccess: () => publicAccess,
      });

      await expect(binding.takeover(externalSessionRef, {
        targetStorageMode: 'persisted',
        idempotencyKey: callerKey,
      })).rejects.toMatchObject({ code: 'plugin_service_unavailable' });
      publicAccess = { status: 'available', scopes: [{ access: ['read', 'control'] }] };
      await expect(binding.takeover(externalSessionRef, {
        targetStorageMode: 'persisted',
        idempotencyKey: callerKey,
      })).resolves.toEqual({
        sessionId: 'linked-session-1',
        operationId: 'external-takeover:committed-before-source-removal',
        revision: 4,
      });
      await expect(binding.takeover(externalSessionRef, {
        targetStorageMode: 'external-linked',
        idempotencyKey: callerKey,
      })).rejects.toMatchObject({
        code: 'plugin_external_takeover_idempotency_conflict',
      });
      expect(activateConfiguredSources).not.toHaveBeenCalled();

      const sourceErrorCode = activationFailure ?? 'plugin_external_sources_unavailable';
      await expect(binding.takeover(externalSessionRef, {
        targetStorageMode: 'persisted',
        idempotencyKey: 'never-started-key',
      })).rejects.toMatchObject({
        code: sourceErrorCode,
      });
      expect(activateConfiguredSources).toHaveBeenCalledExactlyOnceWith(externalSessionRef.agentId);
      await expect(binding.list()).rejects.toMatchObject({
        code: sourceErrorCode,
      });
      expect(startPluginTakeover).not.toHaveBeenCalled();
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });
});

describe('current-global External Sessions follow lifecycle', () => {
  it('keeps a live follower through a failed settings reread and retires it on a confirmed source change', async () => {
    const manifest = ingestPluginManifestV2(OPENCODE_MANIFEST);
    if (!manifest.ok) throw new Error('OpenCode manifest unavailable');
    const definition = manifest.manifest.contributes.agents.find(agent => agent.id === 'opencode');
    const external = definition?.surfaces?.externalSession;
    if (!definition || !external) throw new Error('Expected the OpenCode source declaration');
    const agent = {
      id: 'opencode', identity: { pluginId: OPENCODE_MANIFEST.id, localId: 'opencode' },
      richDefinition: { provenance: 'first_party' as const, definition: {
        ...definition, surfaces: { externalSession: { ...external, sources: external.sources.map(source => ({
          ...source, terminalFollow: { userRowClassification: 'explicitV1' as const },
        })) } },
      } },
    };
    const accountRecord = { opencodeServerBaseUrl: 'http://127.0.0.1:41011', opencodeCliGeneration: 'stable' };
    let recordUnavailable = false;
    const recordAdapter = createAccountPluginSettingsRecordStorage({
      readCredentials: async () => ({ token: 'token', encryption: null }),
      isCurrentAccount: () => true,
      resolveBaseUrl: () => 'https://follow-settings.test',
      holdReads: true,
      http: {
        get: async (url: string) => {
          if (url.endsWith('/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
          if (recordUnavailable) return { status: 503, data: {} };
          return { status: 200, data: {
            status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, values: { ...accountRecord } } },
          } };
        },
        post: async () => { throw new Error('Follow must only read Settings'); },
      },
    });
    const runtime = await createAdmittedPluginRuntimeFixture({
      runtimeOptions: { pluginIds: [OPENCODE_MANIFEST.id], accountSettingsRecordAdapter: recordAdapter },
    });
    const readConfiguredSettings = vi.fn((signal: AbortSignal) =>
      readConfiguredExternalSessionSettings({ agents: [agent], registry: runtime.registry, signal }),
    );
    const hostOwner = createExternalSessionHostOperationOwner();
    const follower: { signal?: AbortSignal; isCurrent?: () => boolean } = {};
    const installation = await hostOwner.install({ followOperation: { execute: async request => {
      follower.signal = request.retirementSignal;
      follower.isCurrent = request.isCurrent;
      return { status: 'following', startingCursor: 'cursor-1', subscription: { dispose: async () => {} } };
    } } });
    const surface: ExternalSessionExecutionSurface = {
      validateSource: async ({ source }) => ({ ok: true, source }),
      listCandidates: async () => ({ candidates: [{ remoteSessionId: 'remote-1', updatedAtMs: 1 }], nextCursor: null }),
      resolveLinkIdentity: async ({ source, remoteSessionId }) => ({ source, remoteSessionId }),
      pageTranscript: async () => ({ items: [], nextCursor: null, tailCursor: 'cursor-1', hasMore: false, truncated: false }),
      readAfterTranscript: async () => ({ outcome: 'already_current' }),
    };
    mocks.ensureExternalSessionLink.mockResolvedValue({ sessionId: 'linked-session-1' });
    const retirement = new AbortController();
    let service: CurrentGlobalExternalSessionsAuthorService | undefined;
    try {
      setActiveAccountSettingsSnapshot({
        source: 'network', settings: accountSettingsParse({}), settingsVersion: 1,
        loadedAtMs: 1, settingsSecretsReadKeys: [],
      });
      const initialSettings = await readConfiguredSettings(new AbortController().signal);
      expect(initialSettings.get(agent.id)?.opencodeServerBaseUrl).toBe(accountRecord.opencodeServerBaseUrl);
      service = await createCurrentGlobalExternalSessionsAuthorService({
        agents: [agent], resolveCatalogEntry: async () => null, readConfiguredSettings,
        readCredentials: async () => ({ token: 'token', encryption: null }), resolveMachineId: () => 'machine-1',
        resolveAgentRuntime: () => ({ occurrenceId: 'occurrence-1', retirementSignal: retirement.signal,
          sourceCustody: { kind: 'development', registeredRootId: 'configured-source-root' }, surface, isCurrent: () => true }),
        externalSessionHostOperationOwner: hostOwner, isCurrent: () => true,
      });
      const author = service.bindCallerAuthorService({ pluginId: 'synthetic.non-bundled' });
      const ref = (await author.list()).items[0]?.ref;
      if (!ref) throw new Error('Expected the configured candidate');
      const follow = await author.followTranscript(ref, {}, vi.fn());
      expect(follow.status).toBe('following');
      expect(follower.signal?.aborted).toBe(false);
      expect(follower.isCurrent?.()).toBe(true);
      const settlingReads = readConfiguredSettings.mock.calls.length;

      accountRecord.opencodeCliGeneration = 'v2';
      publishPluginAccountSettingsWatchInvalidation({ kind: 'record', pluginId: agent.identity.pluginId, revision: 2 });
      await vi.waitFor(() => expect(readConfiguredSettings.mock.calls.length).toBeGreaterThan(settlingReads));
      expect(follower.signal?.aborted).toBe(false);
      expect(follower.isCurrent?.()).toBe(true);
      const afterRecordHint = readConfiguredSettings.mock.calls.length;

      recordUnavailable = true;
      publishPluginAccountSettingsWatchInvalidation({ kind: 'full' });
      await vi.waitFor(() => expect(readConfiguredSettings.mock.calls.length).toBeGreaterThan(afterRecordHint));
      const failedRead = await readConfiguredSettings.mock.results.at(-1)?.value.catch((error: unknown) => error);
      // Let the subscriber finish processing the read before checking the admitted follower.
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(follower.signal?.aborted).toBe(false);
      expect(follower.isCurrent?.()).toBe(true);
      expect(failedRead).toMatchObject({ code: 'plugin_settings_record_http_error' });

      recordUnavailable = false;
      accountRecord.opencodeServerBaseUrl = 'http://127.0.0.1:41012';
      publishPluginAccountSettingsWatchInvalidation({ kind: 'record', pluginId: agent.identity.pluginId, revision: 3 });
      await vi.waitFor(() => expect(follower.signal?.aborted).toBe(true));
      await vi.waitFor(async () => expect((await author.list()).items[0]?.ref.sourceId).not.toBe(ref.sourceId));
    } finally {
      service?.dispose();
      await installation.dispose();
      await hostOwner.retire();
      resetActiveAccountSettingsSnapshotForTests();
      await runtime.dispose();
    }
  });

  it('retains physical cleanup custody while explicit close fences event delivery', async () => {
    mocks.ensureExternalSessionLink.mockResolvedValue({
      sessionId: 'linked-session-1',
    });
    const hostOwner = createExternalSessionHostOperationOwner();
    let physicalDisposeAttempts = 0;
    const followOperation: ExternalSessionFollowHostOperation = Object.freeze({
      execute: vi.fn(async (request) => {
        let terminated = false;
        const terminate = async (reason: 'disposed' | 'retired') => {
          if (terminated) return;
          terminated = true;
          await request.listener({
            kind: 'terminated',
            reason,
            cursor: 'cursor-1',
          });
        };
        request.retirementSignal?.addEventListener(
          'abort',
          () => { void terminate('retired').catch(() => undefined); },
          { once: true },
        );
        return Object.freeze({
          status: 'following' as const,
          startingCursor: 'cursor-1',
          subscription: Object.freeze({
            dispose: async () => {
              physicalDisposeAttempts += 1;
              terminated = true;
              if (physicalDisposeAttempts <= 2) {
                throw new Error('physical follow disposal rejected');
              }
            },
          }),
        });
      }),
    });
    const installation = await hostOwner.install({
      followOperation,
    });
    const runtimeRetirement = new AbortController();
    const surface: ExternalSessionExecutionSurface = Object.freeze({
      validateSource: async ({ source }) => ({ ok: true as const, source }),
      listCandidates: async () => ({
        candidates: [{ remoteSessionId: 'remote-1', updatedAtMs: 1 }],
        nextCursor: null,
      }),
      resolveLinkIdentity: async ({ source, remoteSessionId }) => ({
        source,
        remoteSessionId,
      }),
      pageTranscript: async () => ({
        items: [],
        nextCursor: null,
        tailCursor: 'cursor-1',
        hasMore: false,
        truncated: false,
      }),
      readAfterTranscript: async () => ({
        outcome: 'already_current' as const,
      }),
    });
    const service = await createCurrentGlobalExternalSessionsAuthorService({
      resolveCatalogEntry: async () => null,
      agents: [configuredAgent],
      readCredentials: async () => ({ token: 'token', encryption: null }),
      resolveMachineId: () => 'machine-1',
      resolveAgentRuntime: () => Object.freeze({
        occurrenceId: 'occurrence-1',
        sourceCustody: { kind: 'managed', immutableGenerationId: 'immutable-generation-1', installSource: 'localPath' } as const,
        retirementSignal: runtimeRetirement.signal,
        isCurrent: () => true,
        surface,
      }),
      externalSessionHostOperationOwner: hostOwner,
      isCurrent: () => true,
    });
    const author = service.bindCallerAuthorService({
      pluginId: 'synthetic.non-bundled',
    });
    const listed = await author.list();
    const ref = listed.items[0]?.ref;
    if (!ref) throw new Error('expected configured candidate');
    const listener = vi.fn(async () => undefined);
    const result = await author.followTranscript(ref, {}, listener);
    expect(result.status).toBe('following');
    if (result.status !== 'following') throw new Error('expected follow');

    await expect(result.subscription.dispose()).rejects.toMatchObject({
      message: 'External Sessions follow cleanup failed',
      errors: [
        expect.objectContaining({ message: 'physical follow disposal rejected' }),
        expect.objectContaining({ message: 'physical follow disposal rejected' }),
      ],
    });
    await expect(result.subscription.dispose()).resolves.toBeUndefined();

    expect(physicalDisposeAttempts).toBe(3);
    expect(listener).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalledWith(expect.objectContaining({
      reason: 'retired',
    }));
    service.dispose();
    await installation.dispose();
    await hostOwner.retire();
  });
});
