import { describe, expect, it, vi } from 'vitest';
import { ChildProcess, type spawn } from 'node:child_process';
import { createProviderCliAttachSurface } from '@/session/attach/providerCliAttach';
import { createTerminalLauncherFixture } from '@/testkit/process/terminalLauncher';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { AgentRuntime, AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ScopedSettingsService } from '@happier-dev/plugin-sdk/settings';

import type { ResolvedAgentRuntimeContribution } from '../../../plugins/projection/registry/types';
import { HostTerminalModelSelectionBlockedError } from '../session/terminal/contract';
import { createHostTerminalTranscriptFollowService } from '../session/terminal/transcriptFollow';
import { resolveBackendExecutionSurfacesFromNativeAgentRuntime } from './backendEngineSurfaceBindings';

type AgentRuntimeForkRequest = Parameters<
  NonNullable<NonNullable<NonNullable<AgentRuntime['surfaces']>['fork']>['fork']>
>[0];

function createBackend(): ResolvedAgentRuntimeContribution {
  return {
    id: 'acme.runtime.backend',
    agentId: 'acme.runtime.provider',
    provenance: 'external',
    source: { kind: 'path' },
    definition: {
      kindVersion: 1,
      id: 'acme.runtime.backend',
      agentId: 'acme.runtime.provider',
    },
    runtimeKind: 'custom',
    capabilities: {
      executionRun: { supported: false },
        session: {
          media: {
            acceptsImageInput: { supported: false },
            emitsSessionMedia: { supported: false },
            nativeImageGeneration: { supported: false },
          },
          contextCompaction: {
            events: { supported: false },
            manualTrigger: { supported: false },
            transcriptInference: { supported: false },
          },
        },
      },
    surfaceHandlers: [],
    pluginId: 'acme.runtime',
    manifestPath: '/plugins/acme.runtime/.happier-plugin/plugin.json',
    daemonEntryPath: '/plugins/acme.runtime/daemon.mjs',
  };
}

async function allowCurrentPublisherEffect<T>(
  localEffect: () => Promise<T>,
): Promise<Readonly<{ status: 'completed'; value: T }>> {
  return {
    status: 'completed',
    value: await localEffect(),
  };
}

describe('resolveBackendExecutionSurfacesFromNativeAgentRuntime', () => {
  it('binds read-only existing-state resolution and refuses a result from a retired Agent generation', async () => {
    let current = true;
    const runtime = {
      executionRuns: { open: async () => { throw new Error('Native execution was not requested'); } },
      surfaces: { handoff: {
        exportBundle: async () => ({ ok: false as const, code: 'target_import_failed' as const }),
        importBundle: async () => ({ ok: false as const, code: 'target_import_failed' as const }),
        resolveExistingState: async (_request: unknown, context: import('@happier-dev/plugin-sdk').PluginInvocationContext) => {
          expect(Reflect.get(context, 'cwd')).toBe('/target');
          current = false;
          return { ok: false as const, code: 'existing_session_state_unavailable' as const };
        },
      } },
    };
    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({ backend: createBackend(), runtime,
      agentId: 'acme.runtime.provider', isCurrent: () => current, declaredAgentSurfaceFamilies: new Set(), diagnostics: [],
      createAgentRuntimeSurfaceInvocationContext: async ({ cwd }) => ({ cwd, signal: new AbortController().signal,
        plugin: { id: 'acme.runtime', version: '1.0.0' }, contribution: { kind: 'agent', localId: 'acme' },
        services: {} } as unknown as import('@happier-dev/plugin-sdk').PluginInvocationContext),
    });
    expect(surfaces.handoff?.resolveExistingState).toBeTypeOf('function');
    await expect(surfaces.handoff!.resolveExistingState!({ sessionId: 'native', metadata: {}, targetDirectory: '/target' })).rejects.toThrow('retired runtime generation');
  });
  it('retains concrete host attach readiness and fences its leased generation', async () => {
    let current = true;
    const children: ChildProcess[] = [];
    const attach = createProviderCliAttachSurface({
      agentId: 'codex',
      resolveTarget: () => ({ ok: true, value: { threadId: 'thread-projected' } }),
      createArgs: (target) => ['resume', target.threadId],
      resolveLaunchSpec: () => ({ source: 'managed', resolvedPath: '/managed/codex', command: '/managed/codex', args: [] }),
      spawnProcess: (() => {
        const { child } = createTerminalLauncherFixture({ autoReady: false });
        children.push(child);
        return child;
      }) as typeof spawn,
    });
    const runtime = { ...createNativeRuntime(async () => { throw new Error('Unused terminal surface'); }), surfaces: { attach } };
    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(), runtime, agentId: 'codex', isCurrent: () => current,
      declaredAgentSurfaceFamilies: new Set(), diagnostics: [],
    });
    if (!surfaces.attach?.attachManaged) throw new Error('Concrete managed attach operation was lost');
    let ready = false;
    const completion = surfaces.attach.attachManaged({ sessionId: 'session-projected', metadata: {}, onAttached: async () => { ready = true; } });
    await vi.waitFor(() => expect(children).toHaveLength(1));
    expect(ready).toBe(false);
    children[0]!.emit('message', { type: 'terminal-native-spawned' });
    await vi.waitFor(() => expect(ready).toBe(true));
    children[0]!.emit('exit', 0, null);
    await expect(completion).resolves.toEqual({ ok: true, value: { exitCode: 0 } });
    current = false;
    await expect(surfaces.attach.attachManaged({ sessionId: 'session-projected', metadata: {}, onAttached: async () => undefined })).rejects.toThrow('retired runtime generation');
    expect(children).toHaveLength(1);
  });

  function createNativeRuntime(
    resolveLaunch: NonNullable<NonNullable<AgentRuntime['surfaces']>['terminal']>['resolveLaunch'],
  ): AgentRuntime {
    return {
      executionRuns: {
        open: async () => ({
          send: async () => ({ status: 'admitted' }),
          stop: async () => ({ status: 'requested' }),
          watch: () => ({ dispose: () => undefined }),
          dispose: async () => undefined,
        }),
      },
      surfaces: { terminal: { resolveLaunch } },
    };
  }

  it('projects a runtime-provided attach surface without requiring terminal support', async () => {
    const attach = {
      attach: vi.fn(async () => ({ ok: true as const, value: { exitCode: 0 } })),
    } satisfies NonNullable<NonNullable<AgentRuntime['surfaces']>['attach']>;
    const runtime: AgentRuntime = {
      executionRuns: {
        open: async () => ({
          send: async () => ({ status: 'admitted' }),
          stop: async () => ({ status: 'requested' }),
          watch: () => ({ dispose: () => undefined }),
          dispose: async () => undefined,
        }),
      },
      surfaces: { attach },
    };

    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime,
      agentId: 'acme.runtime.provider',
      isCurrent: () => true,
      declaredAgentSurfaceFamilies: new Set(),
      diagnostics: [],
    });

    await expect(surfaces.attach!.attach({ sessionId: 'session-1', metadata: {} }))
      .resolves.toEqual({ ok: true, value: { exitCode: 0 } });
    expect(attach.attach).toHaveBeenCalledWith({ sessionId: 'session-1', metadata: {} });
    expect(surfaces.terminalRuntime).toBeNull();
    await expect(surfaces.resolveTerminalPresentation?.({})).resolves.toEqual({ kind: 'none' });

    const runnerSurfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime: { ...runtime, surfaces: {} },
      hostExecutionSurfaces: surfaces,
      agentId: 'acme.runtime.provider',
      isCurrent: () => true,
      declaredAgentSurfaceFamilies: new Set(),
      diagnostics: [],
    });
    await expect(runnerSurfaces.resolveTerminalPresentation?.({})).resolves.toEqual({ kind: 'none' });

    const narrowedRunnerSurfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime: {
        surfaces: {},
        sessions: {
          resolveTerminalPresentation: async () => ({ kind: 'none' }),
          open: () => { throw new Error('not opened'); },
        },
      },
      hostExecutionSurfaces: surfaces,
      agentId: 'acme.runtime.provider',
      isCurrent: () => true,
      declaredAgentSurfaceFamilies: new Set(),
      diagnostics: [],
    });
    await expect(narrowedRunnerSurfaces.resolveTerminalPresentation?.({})).rejects.toThrow('admitted invocation context');
  });

  it("asks the person who starts, not the Machine's own Account, for the Agent's Account settings", async () => {
    const account = (mode: string) => ({ get: async () => mode }) as unknown as ScopedSettingsService;
    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime: {
        surfaces: {},
        sessions: {
          resolveTerminalPresentation: async (_selection, { settings }) => ({ kind: 'none',
            environmentOverlay: { MODE: String(await settings.forScope({ kind: 'account' }).get('mode')) } }),
          open: () => { throw new Error('not opened'); },
        },
      },
      hostExecutionSurfaces: { attach: { attach: async () => ({ ok: true as const, value: { exitCode: 0 } }) } },
      agentId: 'acme.runtime.provider',
      isCurrent: () => true,
      declaredAgentSurfaceFamilies: new Set(),
      diagnostics: [],
      terminalPresentationFeatures: { isEnabled: () => false },
      createAgentRuntimeSurfaceInvocationContext: async () => (
        { services: { settings: { forScope: () => account('owner') } } } as unknown as PluginInvocationContext),
    });
    await expect(surfaces.resolveTerminalPresentation?.({})).resolves.toMatchObject({ environmentOverlay: { MODE: 'owner' } });
    await expect(surfaces.resolveTerminalPresentation?.({}, () => account('guest')))
      .resolves.toMatchObject({ environmentOverlay: { MODE: 'guest' } });
  });

  it('does not grant terminal presentation to absent or undeclared terminal surfaces', async () => {
    const runtime = createNativeRuntime(async () => { throw new Error('not launched'); });
    for (const surfaces of [undefined, runtime.surfaces]) {
      const projected = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
        backend: createBackend(),
        runtime: { ...runtime, surfaces },
        agentId: 'acme.runtime.provider',
        isCurrent: () => true,
        declaredAgentSurfaceFamilies: new Set(),
        diagnostics: [],
      });
      await expect(projected.resolveTerminalPresentation?.({})).resolves.toEqual({ kind: 'none' });
    }
  });

  it('binds author-owned handoff and replay fork operations to one host-approved invocation context', async () => {
    const services = { exec: { source: 'host-approved' } };
    const createAgentRuntimeSurfaceInvocationContext = vi.fn(async (request: Readonly<{
      cwd: string;
      happierSessionId?: string;
    }>) => {
      return {
        plugin: { id: 'acme.runtime', version: '1.0.0' },
        contribution: {
          id: 'acme.runtime.provider',
          qualifiedId: 'acme.runtime/agents/acme.runtime.provider',
        },
        surface: 'agent' as const,
        ...(request.happierSessionId ? { session: { id: request.happierSessionId } } : {}),
        signal: new AbortController().signal,
        services,
      } as unknown as import('@happier-dev/plugin-sdk').PluginInvocationContext;
    });
    const exportBundle = vi.fn(async (
      request: Readonly<{ sessionId: string }>,
      context: import('@happier-dev/plugin-sdk').PluginInvocationContext,
    ) => {
      expect(request.sessionId).toBe('vendor-session-1');
      expect(context.session).toBeUndefined();
      expect(context.services).toBe(services);
      return { ok: true as const, value: { bundle: { agentId: 'acme.runtime' } } };
    });
    const resolveReplayChildLaunch = vi.fn(async (
      _request: unknown,
      context: import('@happier-dev/plugin-sdk').PluginInvocationContext,
    ) => {
      expect(context.session?.id).toBe('happier-parent-session-1');
      expect(context.services).toBe(services);
      return { environmentVariables: { ACME_REPLAY: '1' } };
    });
    const runtime = {
      executionRuns: {
        open: async () => ({
          send: async () => ({ status: 'admitted' as const }),
          stop: async () => ({ status: 'requested' as const }),
          watch: () => ({ dispose: () => undefined }),
          dispose: async () => undefined,
        }),
      },
      surfaces: {
        handoff: {
          exportBundle,
          importBundle: async () => ({
            ok: false as const,
            code: 'bundle_invalid' as const,
            message: 'not exercised',
          }),
        },
        fork: { resolveReplayChildLaunch },
      },
    } satisfies AgentRuntime;

    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime,
      agentId: 'acme.runtime.provider',
      isCurrent: () => true,
      declaredAgentSurfaceFamilies: new Set(),
      diagnostics: [],
      createAgentRuntimeSurfaceInvocationContext,
    });

    expect(surfaces.handoff).not.toBeNull();
    await expect(surfaces.handoff!.exportBundle({
      sessionId: 'vendor-session-1',
      metadata: {},
      directory: '/repo',
    })).resolves.toEqual({
      ok: true,
      value: { bundle: { agentId: 'acme.runtime' } },
    });
    expect(surfaces.fork).not.toBeNull();
    await expect(surfaces.fork!.resolveReplayChildLaunch!({
      parentSessionId: 'happier-parent-session-1',
      parentMetadata: {},
      directory: '/repo',
      forkPoint: { kind: 'latest' },
    })).resolves.toEqual({ environmentVariables: { ACME_REPLAY: '1' } });
    expect(exportBundle).toHaveBeenCalledOnce();
    expect(resolveReplayChildLaunch).toHaveBeenCalledOnce();
    expect(createAgentRuntimeSurfaceInvocationContext).toHaveBeenNthCalledWith(1, { cwd: '/repo' });
    expect(createAgentRuntimeSurfaceInvocationContext).toHaveBeenNthCalledWith(2, {
      cwd: '/repo',
      happierSessionId: 'happier-parent-session-1',
    });
  });

  it('binds focused Agent-owned handoff overlays through the current invocation boundary', async () => {
    const services = { exec: { source: 'host-approved' } };
    const createAgentRuntimeSurfaceInvocationContext = vi.fn(async () => ({
      plugin: { id: 'acme.runtime', version: '1.0.0' },
      contribution: {
        id: 'acme.runtime.provider',
        qualifiedId: 'acme.runtime/agents/acme.runtime.provider',
      },
      surface: 'agent' as const,
      signal: new AbortController().signal,
      services,
    } as unknown as import('@happier-dev/plugin-sdk').PluginInvocationContext));
    const extractMediaScannableRecords = vi.fn(async (
      request: Readonly<{ bundle: Readonly<Record<string, unknown>> }>,
      context: import('@happier-dev/plugin-sdk').PluginInvocationContext,
    ) => {
      expect(context.services).toBe(services);
      expect(request).toEqual({ bundle: { agentId: 'opaque' } });
      return [{ path: '/media/image.png' }];
    });
    const buildRuntimeLocalMetadata = vi.fn(async (
      request: Readonly<Record<string, unknown>>,
      context: import('@happier-dev/plugin-sdk').PluginInvocationContext,
    ) => {
      expect(context.services).toBe(services);
      expect(request).toMatchObject({
        identity: { vendorResumeId: 'vendor-session-1' },
        runtimeDescriptorV1: { agentId: 'acme.runtime.provider' },
      });
      return { externalSessionSource: { kind: 'acmeConfig' } };
    });
    const resolveNativeTranscriptPathCandidate = vi.fn(async (
      request: Readonly<Record<string, unknown>>,
      context: import('@happier-dev/plugin-sdk').PluginInvocationContext,
    ) => {
      expect(context.services).toBe(services);
      expect(request).toMatchObject({
        identity: { vendorResumeId: 'vendor-session-1' },
        runtimeDescriptorV1: { agentId: 'acme.runtime.provider' },
      });
      return { path: '/codex/sessions/rollout.jsonl', containmentRoot: '/codex' };
    });
    const runtime = {
      executionRuns: {
        open: async () => ({
          send: async () => ({ status: 'admitted' as const }),
          stop: async () => ({ status: 'requested' as const }),
          watch: () => ({ dispose: () => undefined }),
          dispose: async () => undefined,
        }),
      },
      surfaces: {
        handoff: {
          exportBundle: async () => ({ ok: false as const, code: 'bundle_invalid' as const }),
          importBundle: async () => ({ ok: false as const, code: 'bundle_invalid' as const }),
          extractMediaScannableRecords,
          buildRuntimeLocalMetadata,
          resolveNativeTranscriptPathCandidate,
        },
      },
    } as unknown as AgentRuntime;
    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime,
      agentId: 'acme.runtime.provider',
      isCurrent: () => true,
      declaredAgentSurfaceFamilies: new Set(),
      diagnostics: [],
      createAgentRuntimeSurfaceInvocationContext,
    });
    const handoff = surfaces.handoff as unknown as Readonly<{
      extractMediaScannableRecords(request: Readonly<{ bundle: Readonly<Record<string, unknown>> }>): Promise<readonly unknown[]>;
      buildRuntimeLocalMetadata(request: Readonly<Record<string, unknown>>): Promise<Readonly<Record<string, unknown>> | null>;
      resolveNativeTranscriptPathCandidate(request: Readonly<Record<string, unknown>>): Promise<Readonly<Record<string, unknown>> | null>;
    }>;

    await expect(handoff.extractMediaScannableRecords({ bundle: { agentId: 'opaque' } }))
      .resolves.toEqual([{ path: '/media/image.png' }]);
    await expect(handoff.buildRuntimeLocalMetadata({
      identity: { vendorResumeId: 'vendor-session-1' },
      runtimeDescriptorV1: { v: 1, agentId: 'acme.runtime.provider', agent: {} },
    })).resolves.toEqual({ externalSessionSource: { kind: 'acmeConfig' } });
    await expect(handoff.resolveNativeTranscriptPathCandidate({
      identity: { v: 1, vendorResumeId: 'vendor-session-1' },
      runtimeDescriptorV1: { v: 1, agentId: 'acme.runtime.provider', agent: {} },
    })).resolves.toEqual({ path: '/codex/sessions/rollout.jsonl', containmentRoot: '/codex' });
    expect(createAgentRuntimeSurfaceInvocationContext).toHaveBeenCalledTimes(3);
    expect(createAgentRuntimeSurfaceInvocationContext).toHaveBeenCalledWith({ cwd: process.cwd() });
  });

  it('rejects a focused handoff overlay result after its runtime generation retires', async () => {
    let isCurrent = true;
    let resolveExtraction!: (value: readonly unknown[]) => void;
    const pendingExtraction = new Promise<readonly unknown[]>((resolve) => {
      resolveExtraction = resolve;
    });
    const runtime = {
      executionRuns: {
        open: async () => ({
          send: async () => ({ status: 'admitted' as const }),
          stop: async () => ({ status: 'requested' as const }),
          watch: () => ({ dispose: () => undefined }),
          dispose: async () => undefined,
        }),
      },
      surfaces: {
        handoff: {
          exportBundle: async () => ({ ok: false as const, code: 'bundle_invalid' as const }),
          importBundle: async () => ({ ok: false as const, code: 'bundle_invalid' as const }),
          extractMediaScannableRecords: async () => await pendingExtraction,
        },
      },
    } as unknown as AgentRuntime;
    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime,
      agentId: 'acme.runtime.provider',
      isCurrent: () => isCurrent,
      declaredAgentSurfaceFamilies: new Set(),
      diagnostics: [],
      createAgentRuntimeSurfaceInvocationContext: async () => ({} as never),
    });
    const handoff = surfaces.handoff as unknown as Readonly<{
      extractMediaScannableRecords(request: Readonly<{ bundle: Readonly<Record<string, unknown>> }>): Promise<readonly unknown[]>;
    }>;

    const extraction = handoff.extractMediaScannableRecords({ bundle: { agentId: 'opaque' } });
    isCurrent = false;
    resolveExtraction([]);

    await expect(extraction).rejects.toThrow(/retired runtime generation/i);
  });

  it('cancels the plugin fork with the host Action signal', async () => {
    const controller = new AbortController();
    const cancelled = new DOMException('Fork cancelled', 'AbortError');
    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime: {
        executionRuns: { open: async () => { throw new Error('unexpected Run open'); } },
        surfaces: { fork: { fork: async (_request, context) => {
          controller.abort(cancelled);
          context.signal.throwIfAborted();
          return { providerSessionId: 'native-child', launch: {} };
        } } },
      },
      agentId: 'acme.runtime.provider',
      isCurrent: () => true,
      declaredAgentSurfaceFamilies: new Set(),
      diagnostics: [],
      createAgentRuntimeSurfaceInvocationContext: async () => ({ signal: new AbortController().signal } as never),
    });
    const request = {
      parentSessionId: 'parent-session',
      parentMetadata: {},
      directory: '/repo',
      forkPoint: { kind: 'latest' as const },
      signal: controller.signal,
    };

    await expect(surfaces.fork!.fork!(request)).rejects.toBe(cancelled);
  });

  it('projects host ACP fork operations through the author-owned fork boundary', async () => {
    const signal = new AbortController().signal;
    const fork = vi.fn(async (request: AgentRuntimeForkRequest) => {
      const loaded = await request.acp?.loadSession({
        backendId: 'acme.runtime.backend',
        directory: '/repo',
        providerSessionId: 'parent-provider-session',
      });
      const forked = await request.acp?.forkSession({
        backendId: 'acme.runtime.backend',
        directory: '/repo',
        sourceProviderSessionId: 'parent-provider-session',
      });

      expect(loaded).toEqual({
        ok: true,
        value: { providerSessionId: 'parent-provider-session' },
      });
      expect(forked).toEqual({
        ok: true,
        value: { providerSessionId: 'child-provider-session' },
      });

      return {
        providerSessionId: 'child-provider-session',
        launch: {
          sessionStateUpdates: [{
            fieldId: 'identity.providerSessionId' as const,
            value: 'child-provider-session',
          }],
        },
      };
    });
    const runtime = {
      executionRuns: {
        open: async () => ({
          send: async () => ({ status: 'admitted' as const }),
          stop: async () => ({ status: 'requested' as const }),
          watch: () => ({ dispose: () => undefined }),
          dispose: async () => undefined,
        }),
      },
      surfaces: { fork: { fork } },
    } satisfies AgentRuntime;
    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime,
      agentId: 'acme.runtime.provider',
      isCurrent: () => true,
      declaredAgentSurfaceFamilies: new Set(),
      diagnostics: [],
      createAgentRuntimeSurfaceInvocationContext: async () => ({ signal } as never),
    });

    await expect(surfaces.fork!.fork!({
      parentSessionId: 'parent-session',
      parentMetadata: {},
      directory: '/repo',
      forkPoint: { kind: 'latest' },
      acp: {
        loadSession: async (request) => {
          expect(request.signal).toBe(signal);
          return {
            ok: true as const,
            value: {
              providerSessionId: 'parent-provider-session',
              sessionStateUpdates: [{
                fieldId: 'intent.model' as const,
                value: { v: 1, modelId: 'host-model', updatedAt: 1 },
              }],
            },
          };
        },
        forkSession: async (request) => {
          expect(request.signal).toBe(signal);
          return {
            ok: true as const,
            value: {
              providerSessionId: 'child-provider-session',
              sessionStateUpdates: [{
                fieldId: 'intent.model' as const,
                value: { v: 1, modelId: 'host-model', updatedAt: 1 },
              }],
            },
          };
        },
      },
    })).resolves.toEqual({
      providerSessionId: 'child-provider-session',
      launch: {
        sessionStateUpdates: [{
          fieldId: 'identity.providerSessionId',
          value: 'child-provider-session',
        }],
      },
    });
  });

  it('rejects a handoff result that resolves after its runtime generation retires', async () => {
    let isCurrent = true;
    let resolveExport!: (value: Readonly<{
      ok: true;
      value: Readonly<{ bundle: Readonly<Record<string, never>> }>;
    }>) => void;
    const pendingExport = new Promise<Readonly<{
      ok: true;
      value: Readonly<{ bundle: Readonly<Record<string, never>> }>;
    }>>((resolve) => {
      resolveExport = resolve;
    });
    const runtime = {
      executionRuns: {
        open: async () => ({
          send: async () => ({ status: 'admitted' as const }),
          stop: async () => ({ status: 'requested' as const }),
          watch: () => ({ dispose: () => undefined }),
          dispose: async () => undefined,
        }),
      },
      surfaces: {
        handoff: {
          exportBundle: async () => await pendingExport,
          importBundle: async () => ({
            ok: false as const,
            code: 'bundle_invalid' as const,
            message: 'not exercised',
          }),
        },
      },
    } satisfies AgentRuntime;
    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime,
      agentId: 'acme.runtime.provider',
      isCurrent: () => isCurrent,
      declaredAgentSurfaceFamilies: new Set(),
      diagnostics: [],
      createAgentRuntimeSurfaceInvocationContext: async () => ({} as never),
    });

    const exportOperation = surfaces.handoff!.exportBundle({
      sessionId: 'session-1',
      metadata: {},
      directory: '/repo',
    });
    isCurrent = false;
    resolveExport({ ok: true, value: { bundle: {} } });

    await expect(exportOperation).rejects.toThrow(/retired runtime generation/i);
  });

  it('rejects an attach result that resolves after its runtime generation retires', async () => {
    let isCurrent = true;
    let resolveAttach!: (value: Readonly<{ ok: true; value: Readonly<{ exitCode: number | null }> }>) => void;
    const pendingAttach = new Promise<Readonly<{ ok: true; value: Readonly<{ exitCode: number | null }> }>>((resolve) => {
      resolveAttach = resolve;
    });
    const runtime = {
      executionRuns: {
        open: async () => ({
          send: async () => ({ status: 'admitted' as const }),
          stop: async () => ({ status: 'requested' as const }),
          watch: () => ({ dispose: () => undefined }),
          dispose: async () => undefined,
        }),
      },
      surfaces: {
        attach: {
          attach: async () => await pendingAttach,
        },
      },
    } satisfies AgentRuntime;
    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime,
      agentId: 'acme.runtime.provider',
      isCurrent: () => isCurrent,
      declaredAgentSurfaceFamilies: new Set(),
      diagnostics: [],
      createAgentRuntimeSurfaceInvocationContext: async () => ({} as never),
    });

    const attachOperation = surfaces.attach!.attach({ sessionId: 'session-1', metadata: {} });
    isCurrent = false;
    resolveAttach({ ok: true, value: { exitCode: 0 } });

    await expect(attachOperation).rejects.toThrow(/retired runtime generation/i);
  });

  it('rejects an attach availability result that resolves after its runtime generation retires', async () => {
    let isCurrent = true;
    let resolveAvailability!: (value: Readonly<{ available: true }>) => void;
    const pendingAvailability = new Promise<Readonly<{ available: true }>>((resolve) => {
      resolveAvailability = resolve;
    });
    const runtime = {
      executionRuns: {
        open: async () => ({
          send: async () => ({ status: 'admitted' as const }),
          stop: async () => ({ status: 'requested' as const }),
          watch: () => ({ dispose: () => undefined }),
          dispose: async () => undefined,
        }),
      },
      surfaces: {
        attach: {
          evaluateAvailability: async () => await pendingAvailability,
          attach: async () => ({ ok: true as const, value: { exitCode: 0 } }),
        },
      },
    } satisfies AgentRuntime;
    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime,
      agentId: 'acme.runtime.provider',
      isCurrent: () => isCurrent,
      declaredAgentSurfaceFamilies: new Set(),
      diagnostics: [],
      createAgentRuntimeSurfaceInvocationContext: async () => ({} as never),
    });

    const availabilityOperation = surfaces.attach!.evaluateAvailability!({
      operation: 'attach',
      sessionId: 'session-1',
      metadata: {},
    });
    isCurrent = false;
    resolveAvailability({ available: true });

    await expect(availabilityOperation).rejects.toThrow(/retired runtime generation/i);
  });

  it('refuses to start an attach for an already retired runtime generation', async () => {
    const attach = vi.fn(async () => ({ ok: true as const, value: { exitCode: 0 } }));
    const runtime = {
      executionRuns: {
        open: async () => ({
          send: async () => ({ status: 'admitted' as const }),
          stop: async () => ({ status: 'requested' as const }),
          watch: () => ({ dispose: () => undefined }),
          dispose: async () => undefined,
        }),
      },
      surfaces: { attach: { attach } },
    } satisfies AgentRuntime;
    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime,
      agentId: 'acme.runtime.provider',
      isCurrent: () => false,
      declaredAgentSurfaceFamilies: new Set(),
      diagnostics: [],
      createAgentRuntimeSurfaceInvocationContext: async () => ({} as never),
    });

    await expect(surfaces.attach!.attach({ sessionId: 'session-1', metadata: {} }))
      .rejects.toThrow(/retired runtime generation/i);
    expect(attach).not.toHaveBeenCalled();
  });

  it.each([
    { qualified: true, failCleanup: false },
    { qualified: false, failCleanup: false },
    { qualified: true, failCleanup: true },
  ])('keeps the terminal result in host orchestration (qualified=$qualified, cleanup fails=$failCleanup)', async ({ qualified, failCleanup }) => {
    const resolveLaunch = vi.fn(async () => ({
      argv: ['terminal', '--model', 'fast'],
      requiredFiles: ['/fixture/private-mcp.json'],
      environment: {
        values: { AGENT_MODE: 'terminal' },
        unset: ['REMOVE_ME'],
      },
      process: {
        stdio: 'inherit' as const,
        windowsHide: true,
        windowsVerbatimArguments: false,
      },
      presentation: {
        onLaunch: { target: 'local' as const, reason: 'terminal_started' },
        onExit: { target: 'remote' as const, reason: 'terminal_finished' },
      },
      resultMetadata: {
        sessionStateUpdates: [{
          fieldId: 'identity.providerSessionId' as const,
          value: 'provider-session-1',
        }],
      },
    }));
    const resolveAgentCliExecutable = vi.fn(async () => ({
      executable: {
        path: '/opt/happier/agent',
      },
      args: ['host-prefix'],
      source: 'managed',
      resolvedPath: '/opt/happier/agent',
      ...(qualified ? { providerExitOwnership: 'direct' as const } : {}),
    }));
    const executionObservations: unknown[] = [];
    const exitCode = failCleanup ? 0 : 7;
    const waitForTermination = vi.fn(async () => ({ type: 'exited' as const, code: exitCode }));
    const stop = vi.fn(async () => undefined);
    const launch = vi.fn(async () => ({ pid: 123, waitForTermination, stop }));
    const publishControlState = vi.fn<(
      projection: Readonly<{ target: 'local' | 'remote'; reason?: string }>,
    ) => Promise<void>>(async () => undefined);
    const releaseActiveBindings = vi.fn(async () => undefined);
    const host = {
      input: { subscribe: vi.fn() },
      switching: { register: vi.fn() },
      process: { resolveAgentCliExecutable, launch },
      projection: {
        publishControlState,
        publishProviderSessionId: vi.fn(),
        publishSubagentStarted: vi.fn(),
        publishSubagentCompleted: vi.fn(),
      },
      transcriptFollow: {
        bindProviderSession: vi.fn(),
        releaseActiveBindings,
      },
    };
    const diagnostics: Parameters<typeof resolveBackendExecutionSurfacesFromNativeAgentRuntime>[0]['diagnostics'] = [];
    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime: createNativeRuntime(resolveLaunch),
      agentId: 'acme.runtime.provider',
      isCurrent: () => true,
      declaredAgentSurfaceFamilies: new Set(['terminalRuntime']),
      diagnostics,
    });
    await expect(surfaces.resolveTerminalPresentation?.({})).resolves.toEqual({ kind: 'none' });
    const signal = new AbortController().signal;
    const terminalConfiguration = {
      mode: { value: null, updatedAtMs: 0 },
      model: { value: 'fast', updatedAtMs: 1 },
      permissionIntent: { value: 'safe-yolo' as const, updatedAtMs: 2 },
      options: {},
    };
    const terminalLaunchMetadata = {
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'acme.runtime.provider',
        agent: { providerSessionId: 'provider-session-1' },
      },
      permissionMode: 'read-only',
      codexArgs: ['--dangerous-raw-argument'],
      claudeArgs: ['--dangerous-raw-argument'],
      terminalRuntime: { print: true },
      antigravity: { print: true },
      model: 'fast',
      externalSessionOperation: { operationClaimId: 'legacy-private-claim' },
      externalSessionOperationV1: {
        v: 1,
        progress: {
          operationId: 'operation-private',
          revision: 3,
          retryable: true,
        },
      },
      externalSessionOperationPresentationV1: {
        v: 1,
        operationId: 'operation-private',
        revision: 3,
        kind: 'materialize',
        status: 'running',
        phase: 'publishing',
      },
      compatibilityMetadata: { owner: 'private' },
      ownerProjection: { owner: 'private' },
      operationClaimId: 'claim-private',
      fence: { token: 'fence-private' },
      paths: { staging: '/private/staging' },
      host: { pid: 123 },
      runtime: { custody: 'host-private' },
      custody: { generation: 'private' },
    } as const;

    await expect(surfaces.terminalRuntime?.launch?.({
      sessionId: 'session-1',
      metadata: terminalLaunchMetadata,
      configuration: terminalConfiguration,
      modelSelection: {
        agentTargetKey: 'backend:acme.runtime.provider',
        providerConnectionId: null,
        modelId: 'fast',
      },
      runWithCurrentPublisherPermit: allowCurrentPublisherEffect,
      directory: '/repo',
      env: { HOST_ENV: 'one' },
      isolation: { env: { ISOLATED_ENV: 'two' }, unsetEnvKeys: ['HOST_REMOVE'] },
      signal,
      host,
      async observeTerminalExecution(observation: Parameters<NonNullable<AgentSessionRuntime['observeTerminalExecution']>>[0]) {
        executionObservations.push(observation);
        if (failCleanup && observation.kind === 'provider_stopped') throw new Error('Hook directory removal failed');
      },
    })).resolves.toEqual({
      type: 'process_exited',
      exitCode,
      sessionStateUpdates: [{
        fieldId: 'identity.providerSessionId',
        value: 'provider-session-1',
      }],
    });
    const preparedPlan = await resolveLaunch.mock.results[0]?.value;
    expect(executionObservations).toEqual([
      { kind: 'started', plan: preparedPlan },
      qualified
        ? { kind: 'provider_stopped', plan: preparedPlan, exitCode, signal: null }
        : { kind: 'observation_lost', plan: preparedPlan },
    ]);
    expect(Reflect.get(Object(executionObservations[0]), 'plan')).toBe(preparedPlan);
    expect(diagnostics).toEqual([]);
    expect(resolveLaunch).toHaveBeenCalledWith({
      sessionId: 'session-1',
      cwd: '/repo',
      launchEnvironment: { values: { HOST_ENV: 'one', ISOLATED_ENV: 'two' }, unset: ['HOST_REMOVE'] },
      metadata: {
        runtimeDescriptorV1: {
          v: 1,
          agentId: 'acme.runtime.provider',
          agent: { providerSessionId: 'provider-session-1' },
        },
      },
      configuration: terminalConfiguration,
      modelSelection: {
        agentTargetKey: 'backend:acme.runtime.provider',
        providerConnectionId: null,
        modelId: 'fast',
      },
    });
    expect(terminalLaunchMetadata).toEqual({
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'acme.runtime.provider',
        agent: { providerSessionId: 'provider-session-1' },
      },
      permissionMode: 'read-only',
      codexArgs: ['--dangerous-raw-argument'],
      claudeArgs: ['--dangerous-raw-argument'],
      terminalRuntime: { print: true },
      antigravity: { print: true },
      model: 'fast',
      externalSessionOperation: { operationClaimId: 'legacy-private-claim' },
      externalSessionOperationV1: {
        v: 1,
        progress: {
          operationId: 'operation-private',
          revision: 3,
          retryable: true,
        },
      },
      externalSessionOperationPresentationV1: {
        v: 1,
        operationId: 'operation-private',
        revision: 3,
        kind: 'materialize',
        status: 'running',
        phase: 'publishing',
      },
      compatibilityMetadata: { owner: 'private' },
      ownerProjection: { owner: 'private' },
      operationClaimId: 'claim-private',
      fence: { token: 'fence-private' },
      paths: { staging: '/private/staging' },
      host: { pid: 123 },
      runtime: { custody: 'host-private' },
      custody: { generation: 'private' },
    });
    expect(resolveAgentCliExecutable).toHaveBeenCalledWith({
      agentId: 'acme.runtime.provider',
      cwd: '/repo',
      env: { HOST_ENV: 'one', ISOLATED_ENV: 'two', AGENT_MODE: 'terminal' },
      signal,
    });
    expect(launch).toHaveBeenCalledWith({
      executable: {
        path: '/opt/happier/agent',
      },
      args: ['host-prefix', 'terminal', '--model', 'fast'],
      requiredFiles: ['/fixture/private-mcp.json'],
      cwd: '/repo',
      env: { HOST_ENV: 'one', ISOLATED_ENV: 'two', AGENT_MODE: 'terminal' },
      unsetEnvKeys: ['HOST_REMOVE', 'REMOVE_ME'],
      stdio: 'inherit',
      windowsHide: true,
      windowsVerbatimArguments: false,
      signal,
    });
    expect(publishControlState.mock.calls.map(([projection]) => projection)).toEqual([
      { target: 'local', reason: 'terminal_started' },
      { target: 'remote', reason: 'terminal_finished' },
    ]);
    expect(waitForTermination).toHaveBeenCalledOnce();
    expect(stop).not.toHaveBeenCalled();
    // ES-PEP-EU2: the launch surface is no longer a second terminal-follow
    // lifecycle owner. The admission barrier binds before launch, races the
    // ready binding against it, and releases exactly once. (Previously this
    // asserted `toHaveBeenCalledOnce()` here.)
    expect(releaseActiveBindings).not.toHaveBeenCalled();
  });

  it('rejects non-identity Session-state updates from terminal Agent leaves', async () => {
    const resolveLaunch = vi.fn().mockResolvedValue({
      argv: ['terminal'],
      resultMetadata: {
        sessionStateUpdates: [{
          fieldId: 'runtime.externalSessionOperation',
          value: null,
        }],
      },
    });
    const runtime = createNativeRuntime(resolveLaunch);
    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime,
      agentId: 'acme.runtime.provider',
      isCurrent: () => true,
      declaredAgentSurfaceFamilies: new Set(['terminalRuntime']),
      diagnostics: [],
    });

    await expect(surfaces.terminalRuntime?.launch?.({
      sessionId: 'session-private-state',
      metadata: {},
      modelSelection: null,
      runWithCurrentPublisherPermit: allowCurrentPublisherEffect,
      directory: '/repo',
      env: {},
      host: {
        input: { subscribe: vi.fn() },
        switching: { register: vi.fn() },
        process: {
          resolveAgentCliExecutable: vi.fn(async () => ({
            executable: { path: '/agent' },
            args: [],
            source: 'managed' as const,
            resolvedPath: '/agent',
          })),
          launch: vi.fn(),
        },
        projection: {
          publishControlState: vi.fn(),
          publishProviderSessionId: vi.fn(),
          publishSubagentStarted: vi.fn(),
          publishSubagentCompleted: vi.fn(),
        },
        transcriptFollow: { bindProviderSession: vi.fn(), releaseActiveBindings: vi.fn() },
      },
    })).rejects.toThrow(/unsupported field.*runtime\.externalSessionOperation/i);
  });

  it('does not let a later follow binding delay input return for an already launched process', async () => {
    let finishProcess!: () => void;
    const processFinished = new Promise<void>((resolve) => {
      finishProcess = resolve;
    });
    let inputHandler: ((trigger: { sequence: number }) => void | Promise<void>) | undefined;
    let resolveLaterFollow!: () => void;
    const laterFollow = new Promise<void>((resolve) => {
      resolveLaterFollow = resolve;
    });
    const unsubscribeInput = vi.fn();
    const unsubscribeSwitch = vi.fn();
    const followProviderSession = vi.fn(async (request: Readonly<{
      providerSessionId: string;
    }>) => {
      if (request.providerSessionId === 'provider-session-2') {
        await laterFollow;
      }
      return {
        status: 'following' as const,
        startingCursor: null,
        subscription: { dispose: vi.fn(async () => undefined) },
      };
    });
    const transcriptFollow = createHostTerminalTranscriptFollowService({
      loadCommittedLocalIdBaseline: async () => ({
        localIds: new Set<string>(),
        complete: true,
      }),
      followProviderSession,
      signal: new AbortController().signal,
      publish: vi.fn(async () => undefined),
    });
    await expect(transcriptFollow.bindProviderSession({
      agentId: 'acme.runtime.provider',
      providerSessionId: 'provider-session-1',
    })).resolves.toMatchObject({ status: 'following' });
    const stop = vi.fn(async () => finishProcess());
    const host = {
      input: {
        subscribe: vi.fn((handler: typeof inputHandler) => {
          inputHandler = handler;
          return { unsubscribe: unsubscribeInput };
        }),
      },
      switching: {
        register: vi.fn(() => ({ unsubscribe: unsubscribeSwitch })),
      },
      process: {
        resolveAgentCliExecutable: vi.fn(async () => ({
          executable: {
            path: '/opt/happier/agent',
          },
          args: [],
          source: 'managed',
          resolvedPath: '/opt/happier/agent',
        })),
        launch: vi.fn(async () => ({
          pid: 123,
          waitForTermination: async () => {
            await processFinished;
            return { type: 'exited' as const, code: 0 };
          },
          stop,
        })),
      },
      projection: {
        publishControlState: vi.fn(),
        publishProviderSessionId: vi.fn(),
        publishSubagentStarted: vi.fn(),
        publishSubagentCompleted: vi.fn(),
      },
      transcriptFollow,
    };
    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime: createNativeRuntime(() => ({ argv: ['--terminal'] })),
      agentId: 'acme.runtime.provider',
      isCurrent: () => true,
      declaredAgentSurfaceFamilies: new Set(['terminalRuntime']),
      diagnostics: [],
    });

    const result = surfaces.terminalRuntime!.launch!({
      sessionId: 'session-1',
      metadata: {},
      modelSelection: null,
      runWithCurrentPublisherPermit: allowCurrentPublisherEffect,
      directory: '/repo',
      host,
    });
    await vi.waitFor(() => expect(host.process.launch).toHaveBeenCalledOnce());
    let laterBinding: ReturnType<typeof transcriptFollow.bindProviderSession> | null = null;
    let inputReturn: Promise<void> | null = null;
    try {
      if (!inputHandler) throw new Error('host input subscription was not installed');
      laterBinding = transcriptFollow.bindProviderSession({
        agentId: 'acme.runtime.provider',
        providerSessionId: 'provider-session-2',
      });
      await vi.waitFor(() => expect(followProviderSession).toHaveBeenCalledTimes(2));
      let laterBindingSettled = false;
      void laterBinding.then(() => {
        laterBindingSettled = true;
      });
      await Promise.resolve();
      expect(laterBindingSettled).toBe(false);

      inputReturn = Promise.resolve(inputHandler({ sequence: 1 }));
      await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
      await inputReturn;
      await expect(result).resolves.toEqual({
        type: 'control_returned',
        reason: 'pending_input',
      });
      expect(unsubscribeInput).toHaveBeenCalledOnce();
      expect(unsubscribeSwitch).toHaveBeenCalledOnce();
    } finally {
      resolveLaterFollow();
      if (laterBinding) await laterBinding;
      finishProcess();
      if (inputReturn) await inputReturn;
      await result;
      await transcriptFollow.releaseActiveBindings();
    }
  });

  it.each(['switch', 'retry', 'natural_exit'] as const)('settles terminal control after physical stop outcome=%s', async outcome => {
    const failedStop = outcome !== 'switch';
    let finishProcess!: () => void;
    const processFinished = new Promise<void>((resolve) => {
      finishProcess = resolve;
    });
    let switchHandler: ((request: { target: 'local' | 'remote' | 'unknown' }) => boolean | Promise<boolean>) | undefined;
    const stopFailure = new Error('physical control stop rejected');
    const stop = vi.fn(async () => finishProcess());
    if (failedStop) stop.mockRejectedValueOnce(stopFailure);
    let inputHandler: (() => void | Promise<void>) | undefined;
    const host = {
      input: {
        subscribe: vi.fn((handler: typeof inputHandler) => { inputHandler = handler; return { unsubscribe: vi.fn() }; }),
      },
      switching: {
        register: vi.fn((handler: typeof switchHandler) => {
          switchHandler = handler;
          return { unsubscribe: vi.fn() };
        }),
      },
      process: {
        resolveAgentCliExecutable: vi.fn(async () => ({
          executable: {
            path: '/opt/happier/agent',
          },
          args: [],
          source: 'managed',
          resolvedPath: '/opt/happier/agent',
        })),
        launch: vi.fn(async () => ({
          pid: 123,
          waitForTermination: async () => {
            await processFinished;
            return { type: 'exited' as const, code: 0 };
          },
          stop,
        })),
      },
      projection: {
        publishControlState: vi.fn(),
        publishProviderSessionId: vi.fn(),
        publishSubagentStarted: vi.fn(),
        publishSubagentCompleted: vi.fn(),
      },
    };
    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime: createNativeRuntime(() => ({ argv: ['--terminal'] })),
      agentId: 'acme.runtime.provider',
      isCurrent: () => true,
      declaredAgentSurfaceFamilies: new Set(['terminalRuntime']),
      diagnostics: [],
    });

    const result = surfaces.terminalRuntime!.launch!({
      sessionId: 'session-1',
      metadata: {},
      modelSelection: null,
      runWithCurrentPublisherPermit: allowCurrentPublisherEffect,
      directory: '/repo',
      host,
    });
    try {
      await vi.waitFor(() => expect(switchHandler).toBeTypeOf('function'));
      if (failedStop) await expect(inputHandler?.()).rejects.toBe(stopFailure);
      if (outcome === 'natural_exit') {
        finishProcess();
        await expect(result).resolves.toEqual({ type: 'process_exited', exitCode: 0 });
      } else {
        const accepted = await switchHandler?.({ target: 'remote' });
        expect(accepted).toBe(true);
        await expect(result).resolves.toEqual({
          type: 'control_returned',
          reason: failedStop ? 'pending_input' : 'switch_requested',
        });
        if (!failedStop) expect(stop).toHaveBeenCalledOnce();
      }
    } finally { finishProcess(); await result.catch(() => undefined); }
  });

  it('never releases terminal transcript follow bindings the admission barrier owns', async () => {
    let finishProcess!: () => void;
    const processFinished = new Promise<void>((resolve) => {
      finishProcess = resolve;
    });
    let inputHandler: (() => void | Promise<void>) | undefined;
    const releaseFailure = new Error('terminal follow close failed');
    const releaseActiveBindings = vi.fn(async () => {
      throw releaseFailure;
    });
    const publishControlState = vi.fn();
    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime: createNativeRuntime(() => ({
        argv: ['--terminal'],
        presentation: {
          onExit: { target: 'remote' as const, reason: 'terminal_finished' },
        },
      })),
      agentId: 'acme.runtime.provider',
      isCurrent: () => true,
      declaredAgentSurfaceFamilies: new Set(['terminalRuntime']),
      diagnostics: [],
    });

    const result = surfaces.terminalRuntime!.launch!({
      sessionId: 'session-1',
      metadata: {},
      modelSelection: null,
      runWithCurrentPublisherPermit: allowCurrentPublisherEffect,
      directory: '/repo',
      host: {
        input: {
          subscribe: vi.fn((handler: typeof inputHandler) => {
            inputHandler = handler;
            return { unsubscribe: vi.fn() };
          }),
        },
        switching: { register: vi.fn(() => ({ unsubscribe: vi.fn() })) },
        process: {
          resolveAgentCliExecutable: vi.fn(async () => ({
            executable: {
              path: '/opt/happier/agent',
            },
            args: [],
            source: 'managed',
            resolvedPath: '/opt/happier/agent',
          })),
          launch: vi.fn(async () => ({
            pid: 123,
            waitForTermination: async () => {
              await processFinished;
              return { type: 'exited' as const, code: 0 };
            },
            stop: vi.fn(async () => finishProcess()),
          })),
        },
        projection: {
          publishControlState,
          publishProviderSessionId: vi.fn(),
          publishSubagentStarted: vi.fn(),
          publishSubagentCompleted: vi.fn(),
        },
        transcriptFollow: {
          bindProviderSession: vi.fn(),
          releaseActiveBindings,
        },
      },
    });
    await vi.waitFor(() => expect(inputHandler).toBeTypeOf('function'));
    await inputHandler?.();

    // ES-PEP-EU2: exactly one owner releases the binding, and it is the barrier
    // that admitted it. This surface must not touch it at all, so a release
    // that would fail here is never invoked and cannot fail the launch.
    // (Previously this asserted `rejects.toBe(releaseFailure)` and
    // `releaseActiveBindings` being called once.)
    await expect(result).resolves.toEqual({
      type: 'control_returned',
      reason: 'pending_input',
    });
    expect(releaseActiveBindings).not.toHaveBeenCalled();
    expect(releaseFailure).toBeInstanceOf(Error);
    expect(publishControlState).toHaveBeenCalledWith({
      target: 'remote',
      reason: 'terminal_finished',
    });
  });

  it('rejects a retired generation before asking its native leaf for a launch plan', async () => {
    const resolveLaunch = vi.fn(async () => ({ argv: [] }));
    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime: createNativeRuntime(resolveLaunch),
      agentId: 'acme.runtime.provider',
      isCurrent: () => false,
      declaredAgentSurfaceFamilies: new Set(['terminalRuntime']),
      diagnostics: [],
    });

    await expect(surfaces.terminalRuntime?.launch?.({
      sessionId: 'session-1',
      metadata: {},
      modelSelection: null,
      runWithCurrentPublisherPermit: allowCurrentPublisherEffect,
      directory: '/repo',
    })).rejects.toThrow(/retired runtime generation/i);
    expect(resolveLaunch).not.toHaveBeenCalled();
  });

  it.each([false, true])('preserves stale launch failure when physical cleanup fails=%s', async (cleanupFails) => {
    let current = true;
    const cleanupFailure = new Error('stale process cleanup rejected');
    const stop = vi.fn(async () => {
      if (cleanupFails) throw cleanupFailure;
    });
    const observeTerminalExecution = vi.fn(async (_observation: unknown) => undefined);
    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime: createNativeRuntime(() => ({ argv: ['--terminal'] })),
      agentId: 'acme.runtime.provider',
      isCurrent: () => current,
      declaredAgentSurfaceFamilies: new Set(['terminalRuntime']),
      diagnostics: [],
    });
    const launch = surfaces.terminalRuntime!.launch!({
      sessionId: 'session-1',
      metadata: {},
      modelSelection: null,
      directory: '/repo',
      runWithCurrentPublisherPermit: allowCurrentPublisherEffect,
      observeTerminalExecution,
      host: {
        input: { subscribe: vi.fn() },
        switching: { register: vi.fn() },
        process: {
          resolveAgentCliExecutable: async () => ({
            executable: { path: '/opt/happier/agent' },
            args: [], source: 'managed', resolvedPath: '/opt/happier/agent',
          }),
          launch: async () => {
            current = false;
            return { pid: 123, stop, waitForTermination: async () => ({ type: 'exited', code: 0 }) };
          },
        },
        projection: {
          publishControlState: vi.fn(), publishProviderSessionId: vi.fn(),
          publishSubagentStarted: vi.fn(), publishSubagentCompleted: vi.fn(),
        },
      },
    });
    const failure: unknown = await launch.catch((error: unknown) => error);
    if (cleanupFails) {
      expect(failure).toBeInstanceOf(AggregateError);
      if (!(failure instanceof AggregateError)) throw new Error('cleanup failure was lost');
      expect(failure.errors).toEqual([failure.cause, cleanupFailure]);
      expect(failure.cause).toBeInstanceOf(Error);
      expect(String(failure.cause)).toMatch(/retired runtime generation/i);
    } else {
      expect(failure).toBeInstanceOf(Error);
      expect(String(failure)).toMatch(/retired runtime generation/i);
    }
    expect(stop).toHaveBeenCalledOnce();
    expect(observeTerminalExecution.mock.calls.map(([observation]) => observation)).toEqual([
      expect.objectContaining({ kind: 'launch_failed' }),
    ]);
  });

  it('refuses to spawn after async launch preparation when publisher authority is no longer current', async () => {
    let releaseExecutableResolution: () => void = () => {
      throw new Error('executable resolution was not waiting');
    };
    const executableResolution = new Promise<void>((resolve) => {
      releaseExecutableResolution = resolve;
    });
    let publisherCurrent = true;
    const processLaunch = vi.fn(async () => ({
      pid: 123,
      waitForTermination: async () => ({
        type: 'exited' as const,
        code: 0,
      }),
      stop: vi.fn(async () => undefined),
    }));
    const resolveAgentCliExecutable = vi.fn(async () => {
      await executableResolution;
      return {
        executable: {
          path: '/opt/happier/agent',
        },
        args: [],
        source: 'managed' as const,
        resolvedPath: '/opt/happier/agent',
      };
    });
    const runWithCurrentPublisherPermit = vi.fn(async <T>(
      localEffect: () => Promise<T>,
    ) => {
      if (!publisherCurrent) return { status: 'blocked' as const };
      return {
        status: 'completed' as const,
        value: await localEffect(),
      };
    });
    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime: createNativeRuntime(() => ({ argv: ['--terminal'] })),
      agentId: 'acme.runtime.provider',
      isCurrent: () => true,
      declaredAgentSurfaceFamilies: new Set(['terminalRuntime']),
      diagnostics: [],
    });
    const launch = surfaces.terminalRuntime!.launch!({
      sessionId: 'session-1',
      metadata: {},
      modelSelection: null,
      directory: '/repo',
      runWithCurrentPublisherPermit,
      host: {
        input: { subscribe: vi.fn() },
        switching: { register: vi.fn() },
        process: {
          resolveAgentCliExecutable,
          launch: processLaunch,
        },
        projection: {
          publishControlState: vi.fn(),
          publishProviderSessionId: vi.fn(),
          publishSubagentStarted: vi.fn(),
          publishSubagentCompleted: vi.fn(),
        },
      },
    });

    await vi.waitFor(() => {
      expect(resolveAgentCliExecutable).toHaveBeenCalledOnce();
    });
    publisherCurrent = false;
    releaseExecutableResolution();

    await expect(launch).rejects.toBeInstanceOf(
      HostTerminalModelSelectionBlockedError,
    );
    expect(runWithCurrentPublisherPermit).toHaveBeenCalledOnce();
    expect(processLaunch).not.toHaveBeenCalled();
  });

  it('coalesces concurrent launches for one session into one serving process owner', async () => {
    let finishProcess!: () => void;
    const processFinished = new Promise<void>((resolve) => {
      finishProcess = resolve;
    });
    const resolveLaunch = vi.fn(async () => ({ argv: ['--terminal'] }));
    const processLaunch = vi.fn(async () => ({
      pid: 123,
      waitForTermination: async () => {
        await processFinished;
        return { type: 'exited' as const, code: 0 };
      },
      stop: vi.fn(async () => undefined),
    }));
    const host = {
      input: { subscribe: vi.fn() },
      switching: { register: vi.fn() },
      process: {
        resolveAgentCliExecutable: vi.fn(async () => ({
          executable: {
            path: '/opt/happier/agent',
          },
          args: [],
          source: 'managed',
          resolvedPath: '/opt/happier/agent',
        })),
        launch: processLaunch,
      },
      projection: {
        publishControlState: vi.fn(),
        publishProviderSessionId: vi.fn(),
        publishSubagentStarted: vi.fn(),
        publishSubagentCompleted: vi.fn(),
      },
    };
    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime: createNativeRuntime(resolveLaunch),
      agentId: 'acme.runtime.provider',
      isCurrent: () => true,
      declaredAgentSurfaceFamilies: new Set(['terminalRuntime']),
      diagnostics: [],
    });
    const launchRequest = {
      sessionId: 'session-1',
      metadata: {},
      modelSelection: null,
      runWithCurrentPublisherPermit: allowCurrentPublisherEffect,
      directory: '/repo',
      host,
    };

    const first = surfaces.terminalRuntime!.launch!(launchRequest);
    const duplicate = surfaces.terminalRuntime!.launch!(launchRequest);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    finishProcess();

    await expect(Promise.all([first, duplicate])).resolves.toEqual([
      { type: 'process_exited', exitCode: 0 },
      { type: 'process_exited', exitCode: 0 },
    ]);
    expect(resolveLaunch).toHaveBeenCalledOnce();
    expect(processLaunch).toHaveBeenCalledOnce();
  });

  it('rejects a post-reload duplicate instead of joining the retired generation launch', async () => {
    let current = true;
    let finishProcess!: () => void;
    const processFinished = new Promise<void>((resolve) => {
      finishProcess = resolve;
    });
    const resolveLaunch = vi.fn(async () => ({ argv: ['--terminal'] }));
    const processLaunch = vi.fn(async () => ({
      pid: 123,
      waitForTermination: async () => {
        await processFinished;
        return { type: 'exited' as const, code: 0 };
      },
      stop: vi.fn(async () => undefined),
    }));
    const host = {
      input: { subscribe: vi.fn() },
      switching: { register: vi.fn() },
      process: {
        resolveAgentCliExecutable: vi.fn(async () => ({
          executable: {
            path: '/opt/happier/agent',
          },
          args: [],
          source: 'managed',
          resolvedPath: '/opt/happier/agent',
        })),
        launch: processLaunch,
      },
      projection: {
        publishControlState: vi.fn(),
        publishProviderSessionId: vi.fn(),
        publishSubagentStarted: vi.fn(),
        publishSubagentCompleted: vi.fn(),
      },
    };
    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime: createNativeRuntime(resolveLaunch),
      agentId: 'acme.runtime.provider',
      isCurrent: () => current,
      declaredAgentSurfaceFamilies: new Set(['terminalRuntime']),
      diagnostics: [],
    });
    const launchRequest = {
      sessionId: 'session-1',
      metadata: {},
      modelSelection: null,
      runWithCurrentPublisherPermit: allowCurrentPublisherEffect,
      directory: '/repo',
      host,
    };

    const activeLaunch = surfaces.terminalRuntime!.launch!(launchRequest);
    await vi.waitFor(() => expect(processLaunch).toHaveBeenCalledOnce());
    current = false;

    const duplicateOutcome = surfaces.terminalRuntime!.launch!(launchRequest).then(
      () => 'resolved' as const,
      (error: unknown) => error instanceof Error && /retired runtime generation/i.test(error.message)
        ? 'retired' as const
        : 'unexpected-error' as const,
    );
    const outcomeBeforeProcessExit = await Promise.race([
      duplicateOutcome,
      new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 0)),
    ]);
    finishProcess();
    await expect(activeLaunch).rejects.toThrow(/retired runtime generation/i);
    await duplicateOutcome;
    expect(outcomeBeforeProcessExit).toBe('retired');
    expect(resolveLaunch).toHaveBeenCalledOnce();
    expect(processLaunch).toHaveBeenCalledOnce();
  });

  it('restores the leaf-declared exit presentation when host process launch fails', async () => {
    const executionObservations: unknown[] = [];
    const resolveLaunch = vi.fn(async () => ({
      argv: [],
      presentation: {
        onLaunch: { target: 'local' as const },
        onExit: { target: 'remote' as const },
      },
    }));
    const publishControlState = vi.fn<(
      projection: Readonly<{ target: 'local' | 'remote'; reason?: string }>,
    ) => Promise<void>>(async () => undefined);
    const surfaces = resolveBackendExecutionSurfacesFromNativeAgentRuntime({
      backend: createBackend(),
      runtime: createNativeRuntime(resolveLaunch),
      agentId: 'acme.runtime.provider',
      isCurrent: () => true,
      declaredAgentSurfaceFamilies: new Set(['terminalRuntime']),
      diagnostics: [],
    });

    await expect(surfaces.terminalRuntime?.launch?.({
      sessionId: 'session-1',
      metadata: {},
      modelSelection: null,
      runWithCurrentPublisherPermit: allowCurrentPublisherEffect,
      directory: '/repo',
      observeTerminalExecution: (observation: Parameters<NonNullable<AgentSessionRuntime['observeTerminalExecution']>>[0]) => { executionObservations.push(observation); },
      host: {
        input: { subscribe: vi.fn() },
        switching: { register: vi.fn() },
        process: {
          resolveAgentCliExecutable: vi.fn(async () => ({
            executable: {
              path: '/opt/happier/agent',
            },
            args: [],
            source: 'managed',
            resolvedPath: '/opt/happier/agent',
          })),
          launch: vi.fn(async () => { throw new Error('spawn failed'); }),
        },
        projection: {
          publishControlState,
          publishProviderSessionId: vi.fn(),
          publishSubagentStarted: vi.fn(),
          publishSubagentCompleted: vi.fn(),
        },
      },
    })).rejects.toThrow('spawn failed');
    expect(executionObservations).toEqual([{ kind: 'launch_failed', plan: await resolveLaunch.mock.results[0]?.value }]);
    expect(publishControlState.mock.calls.map(([projection]) => projection)).toEqual([
      { target: 'local' },
      { target: 'remote' },
    ]);
  });
});
