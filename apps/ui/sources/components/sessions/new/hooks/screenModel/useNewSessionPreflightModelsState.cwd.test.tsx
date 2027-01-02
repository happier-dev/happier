import { installNewSessionPreflightHarness } from '@/dev/testkit/harness/newSessionPreflightHarness';
import { standardCleanup } from '@/dev/testkit';
import * as React from 'react';
import { describe, expect, it, vi, afterAll, afterEach, beforeEach } from 'vitest';
import renderer, { act } from 'react-test-renderer';
import { resetDynamicModelProbeCacheForTests } from '@/sync/domains/models/dynamicModelProbeCache';
import { flushHookEffects, renderHook, renderScreen } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { NEW_SESSION_MODEL_PROBE_TIMEOUT_MS } from '@/components/sessions/new/modules/newSessionCapabilityProbeTimeoutMs';
import { AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { AgentModelsProbeObservationSchema } from '@happier-dev/protocol/capabilities/agentProbeObservation';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE } from '@/dev/testkit/fixtures/pluginProviderDaemonProjection';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const { capabilityRpc } = vi.hoisted(() => ({ capabilityRpc: vi.fn(async (_machineId: any, _request: any, _options: any) => ({ ok: true as const, result: { availableModels: [{ id: 'model-a', name: 'Model A' }], supportsFreeform: false } })) }));

const preflight = await installNewSessionPreflightHarness((...args) => capabilityRpc(...args));
const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { useNewSessionPreflightModelsState } = await import('./useNewSessionPreflightModelsState');
const probeCache = await import('@/sync/domains/models/dynamicModelProbeCache');
const { storage } = await import('@/sync/domains/state/storageStore');
const { t } = await import('@/text');
beforeEach(async () => {
    await preflight.reset();
    probeCache.resetDynamicModelProbeCacheForTests();
});
afterEach(standardCleanup);
afterAll(() => preflight.dispose());

describe('useNewSessionPreflightModelsState', () => {
  it('passes params.cwd through to capabilities.invoke(cli.* probeModels)', async () => {

    capabilityRpc.mockClear();
    resetDynamicModelProbeCacheForTests();

    function Harness() {
      useNewSessionPreflightModelsState({
        backendTarget: { kind: 'backend', backendId: 'opencode' },
        selectedMachineId: 'machine-1',
        capabilityServerId: preflight.serverId,
        cwd: '/repo',
      });
      return null;
    }

    let root!: renderer.ReactTestRenderer;
    root = (await renderScreen(React.createElement(Harness))).tree;
    await waitForHomeGovernance(() => expect(capabilityRpc).toHaveBeenCalledTimes(1));
    await act(async () => {
      root.unmount();
    });

    expect(capabilityRpc).toHaveBeenCalledTimes(1);
    const request = capabilityRpc.mock.calls[0]?.[1];
    expect(request).toMatchObject({
      id: 'cli.opencode',
      method: 'probeModels',
      params: expect.objectContaining({ cwd: '/repo' }),
    });
  });

  it.each([
    ['agent_startup_transport_failed', 'managed_service.health', 'plugin_managed_server_process_exited',
      'SQLiteError: table account_state already exists', 'OpenCode stopped before it was ready.'],
    [undefined, 'capabilities.preflight.models', 'plugin_exec_system_tool_unavailable',
      'No runnable executable for opencode-cli-v2 was found on this machine.',
      'No runnable executable for opencode-cli-v2 was found on this machine.'],
  ])('explains a failed OpenCode model list (%s)', async (code, phase, errorCode, reason, headline) => {
    const observation = AgentModelsProbeObservationSchema.parse({
      source: 'unavailable', availableModels: [], supportsFreeform: true, refreshError: true,
      failureCause: { ...(code ? { code } : {}), phase: 'client_start', failureReason: 'unknown', providerErrorCode: errorCode,
        providerErrorMessage: reason, actionCause: { phase, errorClass: 'Error', errorCode, httpStatus: null } },
    });
    capabilityRpc.mockResolvedValueOnce({ ok: true, result: observation } as never);
    const hook = await renderHook(() => useNewSessionPreflightModelsState({
      backendTarget: { kind: 'backend', backendId: 'opencode' },
      selectedMachineId: 'machine-1', capabilityServerId: preflight.serverId, cwd: '/repo',
    }));
    try {
      await waitForHomeGovernance(() => expect(hook.getCurrent().probe.refreshErrorMessage).toBe(headline));
    } finally { await hook.unmount(); }
  });

  it('probes a caller-named externally installed Agent under its own id', async () => {

    capabilityRpc.mockClear();
    resetDynamicModelProbeCacheForTests();

    function Harness() {
      useNewSessionPreflightModelsState({
        backendTarget: { kind: 'backend', backendId: 'acme-external-agent' },
        runtimeCarrierAgentId: 'acme-external-agent' as never,
        selectedMachineId: 'machine-1',
        capabilityServerId: preflight.serverId,
      });
      return null;
    }

    let root!: renderer.ReactTestRenderer;
    root = (await renderScreen(React.createElement(Harness))).tree;
    await waitForHomeGovernance(() => expect(capabilityRpc).toHaveBeenCalledTimes(1));
    await act(async () => {
      root.unmount();
    });

    expect(capabilityRpc).toHaveBeenCalledTimes(1);
    expect(capabilityRpc.mock.calls[0]?.[1]).toMatchObject({
      id: 'cli.acme-external-agent',
      method: 'probeModels',
    });
  });

  it('forwards probeContext.capabilityParams to capabilities.invoke(... probeModels)', async () => {

    capabilityRpc.mockClear();
    resetDynamicModelProbeCacheForTests();

    function Harness() {
      useNewSessionPreflightModelsState({
        backendTarget: { kind: 'backend', backendId: 'codex' },
        selectedMachineId: 'machine-1',
        capabilityServerId: preflight.serverId,
        cwd: '/repo',
        probeContext: {
          cacheKeySuffixParts: ['appServer'],
          capabilityParams: { profileId: 'profile-a' },
        },
      } as any);
      return null;
    }

    let root!: renderer.ReactTestRenderer;
    root = (await renderScreen(React.createElement(Harness))).tree;
    await waitForHomeGovernance(() => expect(capabilityRpc).toHaveBeenCalledTimes(1));
    await act(async () => {
      root.unmount();
    });

    expect(capabilityRpc).toHaveBeenCalledTimes(1);
    const request = capabilityRpc.mock.calls[0]?.[1];
    expect(request).toMatchObject({
      id: 'cli.codex',
      method: 'probeModels',
      params: expect.objectContaining({
        cwd: '/repo',
        profileId: 'profile-a',
      }),
    });
  });

  it.each([
    { title: 'says plainly that a shared computer lists no models of their own Agent, without a Retry that cannot help',
      isShared: true, cause: 'account-settings-unavailable', text: 'agentInput.model.unavailable', retry: false },
    { title: 'keeps Retry for another cause on a shared computer', isShared: true, cause: 'catalog-stale', text: 'settings.acpCatalogUnavailable', retry: true },
    { title: 'keeps Retry on their own computer', isShared: false, cause: 'account-settings-unavailable', text: 'settings.acpCatalogUnavailable', retry: true },
  ] as const)('$title', async ({ isShared, cause, text, retry }) => {
    capabilityRpc.mockReset();
    // What the computer answers for a saved Agent it may not look up.
    capabilityRpc.mockResolvedValue({ ok: false, error: { code: 'ACP_CATALOG_UNAVAILABLE', message: 'ACP_CATALOG_UNAVAILABLE', failureCause: {
      phase: 'client_start', failureReason: 'unknown', code: 'ACP_CATALOG_UNAVAILABLE', providerErrorCode: cause } } } as never);
    const machine = createMachineFixture({ id: 'chosen-machine', activeAt: Date.now(), isShared,
      ...(isShared ? { access: { custodian: { accountId: 'foreign-custodian', displayName: 'Machine owner' }, role: 'use', resourceMode: 'plain', accessState: 'ready' } } : {}) });
    act(() => {
      storage.setState({ machines: {}, profileScope: { serverId: preflight.serverId, accountId: 'preflight-account' } });
      storage.getState().applyMachines([machine], true);
    });
    const hook = await renderHook(() => useNewSessionPreflightModelsState({
      backendTarget: { kind: 'backend', backendId: 'opencode' },
      selectedMachineId: machine.id, capabilityServerId: preflight.serverId, cwd: '/repo',
    }));
    await waitForHomeGovernance(() => expect(hook.getCurrent().probe).toMatchObject({ phase: 'idle', failed: true }));
    const { probe, preflightModels } = hook.getCurrent();
    expect(probe.refreshErrorMessage).toBe(t(text));
    expect(probe.onRefresh !== undefined).toBe(retry);
    // No list is not "no models": the picker keeps its entry for a typed model.
    expect(preflightModels?.unavailable).not.toBe(true);
    await hook.unmount();
  });

  it('keeps the personal Agent model picker quiet before starting on a shared computer', async () => {
    const { createFilesystemEffectByteOwner } = await import(new URL('../../../../../../../cli/src/rpc/handlers/fileSystem/filesystemEffectBytes.ts', import.meta.url).href);
    const { FilesystemEffectConfigurationSchema } = await import(new URL('../../../../../../../cli/src/rpc/handlers/fileSystem/filesystemEffectOperation.ts', import.meta.url).href);
    const { resolveSessionCreationAgentTarget } = await import(new URL('../../../../../../../cli/src/session/creation/resolveSessionCreationAgentTarget.ts', import.meta.url).href);
    const { useNewSessionScreenPreflightState } = await import('./useNewSessionScreenPreflightState');
    const { buildNewSessionAgentPickerOptionInteractions } = await import('./buildNewSessionAgentPickerOptionInteractions');
    const { getResolvedBackendCatalogEntries } = await import('@/agents/backendCatalog/getResolvedBackendCatalogEntries');
    const backendTarget = { kind: 'agent', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: 'private-acp' } as const;
    const target = resolveSessionCreationAgentTarget(backendTarget);
    if (!target) throw new Error('Configured Agent is not installed');
    const machine = createMachineFixture({
      id: 'guest-workstation', activeAt: Date.now(), isShared: true,
      access: { custodian: { accountId: 'foreign-custodian', displayName: 'Machine owner' }, role: 'use', resourceMode: 'plain', accessState: 'ready' },
    });
    act(() => {
      storage.setState({ machines: {}, profileScope: { serverId: preflight.serverId, accountId: 'preflight-account' } });
      storage.getState().applyMachines([machine], true);
    });
    const catalog = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{ id: 'private-acp', name: 'private-acp',
      title: 'Private ACP', launch: { kind: 'command', command: 'private-acp', args: [] }, createdAt: 1, updatedAt: 1 }] });
    const projection = PluginProjectionV2Schema.parse({ ...PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE,
      installedPackagesById: { [CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1.pluginId]: {
        id: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1.pluginId, displayName: 'Configured ACP', version: '1.0.0',
        enabled: true, source: { kind: 'path', locator: '/plugins/custom-acp' } } },
      agentsById: { 'custom-acp': { id: 'custom-acp', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1,
        title: 'Configured ACP', catalogAgentId: 'codex' } } });
    preflight.network.setHttpResponder(async input => {
      const url = input instanceof Request ? input.url : String(input);
      if (new URL(url, 'https://new-session-preflight.test').pathname === '/v1/account/entity-rows/acp') {
        return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: catalog } });
      }
      return preflight.respondHttp(url);
    });
    preflight.network.setRpcResponder(async request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
      ? { protocolVersion: 1, projection } : preflight.respondRpc(request));

    const child = createFilesystemEffectByteOwner(FilesystemEffectConfigurationSchema.parse({
      workingDirectory: '/repo', accessPolicy: { kind: 'osUser' }, requesterAccountId: 'preflight-account',
      capabilityAgentInstallExecutionScope: 'member',
    }));
    const reply = vi.fn(async (_machineId: string, input: unknown) =>
      child.execute({ kind: 'filesystem.rpc', method: RPC_METHODS.CAPABILITIES_INVOKE, input }));
    preflight.setCapabilityResponder(reply);
    const params = {
      backendTarget,
      runtimeCarrierAgentId: target.agentId,
      selectedMachineId: machine.id, capabilityServerId: preflight.serverId, cwd: '/repo',
    } as const;
    try {
      const session = await renderHook(() => useNewSessionPreflightModelsState({
        ...params, backendTarget: { kind: 'backend', backendId: 'private-acp', configuredBackendId: 'private-acp', sourceKind: 'configured' },
      }));
      try {
        await waitForHomeGovernance(() => expect(reply).toHaveBeenCalledWith(
          machine.id, expect.objectContaining({ method: 'probeModels' }), expect.anything(),
        ));
        await expect(reply.mock.results[0]?.value).resolves.toMatchObject({ ok: false, error: {
          code: 'ACP_CATALOG_UNAVAILABLE', failureCause: { providerErrorCode: 'account-settings-unavailable' },
        } });
        await waitForHomeGovernance(() => expect(session.getCurrent().probe.refreshErrorMessage).toBe(t('agentInput.model.unavailable')));
        expect(session.getCurrent().probe.onRefresh).toBeUndefined();
      } finally { await session.unmount(); }
      resetDynamicModelProbeCacheForTests();
      reply.mockClear();
      const draft = await renderHook(() => useNewSessionScreenPreflightState(params));
      try {
        await waitForHomeGovernance(() => expect(reply).toHaveBeenCalledWith(
          machine.id, expect.objectContaining({ method: 'probeModels' }), expect.anything(),
        ));
        await waitForHomeGovernance(() => expect(draft.getCurrent().modelOptionsProbeState.namesPending).toBe(false));
        expect(draft.getCurrent().preflightModels).toBeNull();
        expect(draft.getCurrent().modelOptionsProbeState).toMatchObject({ phase: 'idle', failed: false });
        expect(draft.getCurrent().modelOptionsProbeState.refreshErrorMessage).toBeUndefined();
        expect(draft.getCurrent().modelOptionsProbeState.onRefresh).toBeUndefined();
      } finally { await draft.unmount(); }
      const entry = getResolvedBackendCatalogEntries({
        enabledAgentIds: [],
        acpCatalogSnapshot: { status: 'ready', revision: 1, record: catalog },
        mergedProviderProjectionById: null,
      }).find(item => item.kind === 'configuredBackend');
      if (!entry) throw new Error('Configured Agent missing from the catalog');
      const detail = buildNewSessionAgentPickerOptionInteractions({
        entry, disabled: false, selectedMachineId: machine.id, capabilityServerId: preflight.serverId,
        selectedPath: '/repo', connectedServices: null,
        getEngineSelectionForTargetKey: () => ({ modelId: 'default', sessionModeId: null, configOverrides: {} }),
        selectBackendTarget: () => {}, selectEngineSelection: () => {},
      }).renderDetailContent?.({ onRequestClose: () => {} });
      if (!React.isValidElement(detail)) throw new Error('Draft Agent picker detail missing');
      const picker = await renderScreen(detail);
      try {
        await waitForHomeGovernance(() => {
          expect(picker.getTextContent()).toContain(t('agentInput.model.useCliSettings'));
          expect(reply).toHaveBeenCalledWith(
            machine.id, expect.objectContaining({ method: 'probeConfigOptions' }), expect.anything(),
          );
        });
        expect(picker.findByTestId('model-picker-overlay-probe-failure')).toBeNull();
      } finally { await picker.unmount(); }
    } finally { await child.dispose(); }
  });

  describe('with an account of the person picked on somebody else\'s computer', () => {
    beforeEach(() => { capabilityRpc.mockReset(); capabilityRpc.mockResolvedValue({ ok: true, result: { availableModels: [{ id: 'model-a', name: 'Model A' }], supportsFreeform: false } }); });
    const shared = createMachineFixture({ id: 'foreign-machine', activeAt: Date.now(), isShared: true,
      access: { custodian: { accountId: 'foreign-custodian', displayName: 'Machine owner' }, role: 'use', resourceMode: 'e2ee', accessState: 'ready' } });
    const own = createMachineFixture({ id: 'own-machine', activeAt: Date.now() });
    const picked = { source: 'connected', selection: 'profile', profileId: 'journey' } as const;
    const listModels = async (machines: (typeof own)[], binding: typeof picked | Readonly<{ source: 'native' }> = picked) => {
      act(() => {
        storage.setState({ machines: {}, profileScope: { serverId: preflight.serverId, accountId: 'preflight-account' } });
        storage.getState().applyMachines(machines, true);
      });
      const probeContext = { cacheKeySuffixParts: [binding.source], capabilityParams: {
        connectedServices: { v: 2 as const, bindingsByServiceId: { 'happier.agent.droid/factory-cloud': binding } } } };
      return await renderHook(() => useNewSessionPreflightModelsState({
        backendTarget: { kind: 'backend', backendId: 'droid' },
        selectedMachineId: shared.id,
        capabilityServerId: preflight.serverId,
        cwd: '/home/owner/repo',
        includeConfiguredDefaultModel: true,
        probeContext,
      }));
    };

    it('asks the person\'s own computer, without the other computer\'s folder', async () => {
      const hook = await listModels([shared, own]);
      await waitForHomeGovernance(() => expect(hook.getCurrent().preflightModels?.availableModels).toHaveLength(1));
      expect(capabilityRpc.mock.calls.map(([machineId]) => machineId)).toEqual([own.id]);
      expect(capabilityRpc.mock.calls[0]?.[1].params).toMatchObject({ connectedServices: { bindingsByServiceId: { 'happier.agent.droid/factory-cloud': picked } } });
      expect(capabilityRpc.mock.calls[0]?.[1].params).not.toHaveProperty('cwd');
      expect(capabilityRpc.mock.calls[0]?.[1].params).not.toHaveProperty('includeConfiguredDefaultModel');
      await hook.unmount();
    });

    it('says that a computer of their own is needed when none is online', async () => {
      capabilityRpc.mockResolvedValue({ ok: false, error: { code: 'connected-service-preflight-failed' } } as never);
      const hook = await listModels([shared, createMachineFixture({ id: 'own-stopped', active: false, activeAt: 1 })]);
      await waitForHomeGovernance(() => expect(hook.getCurrent().probe.failed).toBe(true));
      expect(hook.getCurrent().probe.refreshErrorMessage).toBe(t('settingsProviders.errors.ownComputerNeededDescription'));
      await hook.unmount();
    });

    it('names the own computer that lacks the Agent', async () => {
      capabilityRpc.mockResolvedValue({ ok: true, result: { source: 'unavailable', availableModels: [], supportsFreeform: true,
        failureCause: { phase: 'client_start', failureReason: 'unknown', code: 'agent_cli_missing' } } } as never);
      const hook = await listModels([shared, { ...own, metadata: { ...own.metadata!, displayName: 'Desk' } }]);
      await waitForHomeGovernance(() => expect(hook.getCurrent().probe.refreshErrorMessage)
        .toBe(t('settingsAgents.detailPage.notInstalledOnMachine', { machine: 'Desk' })));
      await hook.unmount();
    });

    it('leaves the other computer\'s own sign-in to that computer', async () => {
      const hook = await listModels([shared, own], { source: 'native' });
      await waitForHomeGovernance(() => expect(capabilityRpc).toHaveBeenCalled());
      expect(capabilityRpc.mock.calls[0]?.[0]).toBe(shared.id);
      expect(capabilityRpc.mock.calls[0]?.[1].params).toMatchObject({ cwd: '/home/owner/repo' });
      await hook.unmount();
    });
  });

  it('returns an idle empty state when no backend target is provided', async () => {

    capabilityRpc.mockClear();
    resetDynamicModelProbeCacheForTests();

    let latest: any = null;
    function Harness() {
      latest = useNewSessionPreflightModelsState({
        backendTarget: null as any,
        selectedMachineId: 'machine-1',
        capabilityServerId: preflight.serverId,
        cwd: '/repo',
      });
      return null;
    }

    let root!: renderer.ReactTestRenderer;
    root = (await renderScreen(React.createElement(Harness))).tree;
    await act(async () => {
      root.unmount();
    });

    expect(capabilityRpc).not.toHaveBeenCalled();
    expect(latest.preflightModels).toBeNull();
    expect(latest.modelOptions).toEqual([]);
    expect(latest.probe.phase).toBe('idle');
  });

  it('uses the extended model-probe timeout for slow provider model discovery', async () => {
    const probeStartedAt = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(probeStartedAt);
    try {
      capabilityRpc.mockClear();
      resetDynamicModelProbeCacheForTests();

      let latest: any = null;
      function Harness() {
        latest = useNewSessionPreflightModelsState({
          backendTarget: { kind: 'backend', backendId: 'codex' },
          selectedMachineId: 'machine-1',
          capabilityServerId: preflight.serverId,
          cwd: '/repo',
        });
        return null;
      }

      let root!: renderer.ReactTestRenderer;
      root = (await renderScreen(React.createElement(Harness))).tree;
      await waitForHomeGovernance(async () => {
        await flushHookEffects();
        expect(latest.modelOptions.map((option: { value: string }) => option.value).slice(0, 2))
          .toEqual(['default', 'model-a']);
      });
      await act(async () => {
        root.unmount();
      });

      expect(capabilityRpc).toHaveBeenCalledTimes(1);
      const request = capabilityRpc.mock.calls[0]?.[1];
      const options = capabilityRpc.mock.calls[0]?.[2];
      expect(request?.params?.timeoutMs).toBe(NEW_SESSION_MODEL_PROBE_TIMEOUT_MS);
      expect(options?.timeoutMs).toBeNull();
      const values = (latest?.modelOptions ?? []).map((option: any) => option.value);
      expect(values.slice(0, 2)).toEqual(['default', 'model-a']);
    } finally {
      clock.mockRestore();
    }
  });

  it('does not synthesize a legacy compat sentinel for configured backend targets without a runtime carrier', async () => {

    capabilityRpc.mockClear();
    resetDynamicModelProbeCacheForTests();

    let latest: any = null;
    function Harness() {
      latest = useNewSessionPreflightModelsState({
        backendTarget: { kind: 'backend', backendId: 'review-bot', configuredBackendId: 'review-bot', sourceKind: 'configured' },
        selectedMachineId: 'machine-1',
        capabilityServerId: preflight.serverId,
        cwd: '/repo',
      });
      return null;
    }

    let root!: renderer.ReactTestRenderer;
    root = (await renderScreen(React.createElement(Harness))).tree;
    await act(async () => {
      root.unmount();
    });

    expect(capabilityRpc).not.toHaveBeenCalled();
    expect(latest.preflightModels).toBeNull();
    expect(latest.modelOptions).toEqual([]);
    expect(latest.probe.phase).toBe('idle');
  });

  it('discovers and selects a configured Agent favorite on a cold open', async () => {
    capabilityRpc.mockClear();
    resetDynamicModelProbeCacheForTests();
    const catalog = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{ id: 'review-bot', name: 'review-bot',
      title: 'Review Bot', launch: { kind: 'command', command: 'review-bot', args: [] }, createdAt: 1, updatedAt: 1 }] });
    const projection = PluginProjectionV2Schema.parse({ ...PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE,
      installedPackagesById: { [CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1.pluginId]: {
        id: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1.pluginId, displayName: 'Configured ACP', version: '1.0.0',
        enabled: true, source: { kind: 'path', locator: '/plugins/custom-acp' } } },
      agentsById: { 'custom-acp': { id: 'custom-acp', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1,
        title: 'Configured ACP', catalogAgentId: 'codex' } } });
    preflight.network.setHttpResponder(async input => {
      const url = input instanceof Request ? input.url : String(input);
      if (new URL(url, 'https://new-session-preflight.test').pathname === '/v1/account/entity-rows/acp') {
        return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: catalog } });
      }
      return preflight.respondHttp(url);
    });
    preflight.network.setRpcResponder(async request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
      ? { protocolVersion: 1, projection } : preflight.respondRpc(request));

    const { getResolvedBackendCatalogEntries } = await import('@/agents/backendCatalog/getResolvedBackendCatalogEntries');
    const { NewSessionFavoriteModelsDetail } = await import('../../components/NewSessionFavoriteModelsDetail');
    const entry = getResolvedBackendCatalogEntries({
      enabledAgentIds: [],
      acpCatalogSnapshot: { status: 'ready', revision: 1, record: catalog },
      mergedProviderProjectionById: null,
    }).find(item => item.kind === 'configuredBackend');
    if (!entry) throw new Error('Configured Agent missing from the catalog');
    const selection = { v: 1 as const, updatedAt: 1,
      ref: { agentTargetKey: entry.backendTargetKey, providerConnectionId: null, modelId: 'model-a' } };
    const onSelectFavoriteModel = vi.fn();
    const screen = await renderScreen(<NewSessionFavoriteModelsDetail
      favoriteModelSelections={[{ selection }]}
      resolvedBackendEntries={[entry]}
      selectedBackendTargetKey={entry.backendTargetKey}
      selectedModelId="default"
      selectedMachineId="machine-1"
      capabilityServerId={preflight.serverId}
      projectionCurrent
      cwd="/repo"
      settings={{}}
      onSelectFavoriteModel={onSelectFavoriteModel}
      onToggleFavoriteModel={vi.fn()}
    />);
    await waitForHomeGovernance(() => expect(capabilityRpc).toHaveBeenCalledTimes(1));
    const { OptionPickerOverlay } = await import('@/components/sessions/pickers/OptionPickerOverlay');
    const option = JSON.stringify([entry.backendTargetKey, null, 'model-a']);
    const findPicker = () => screen.tree.root.findByType(OptionPickerOverlay);
    await waitForHomeGovernance(() => {
      const rows = findPicker().props.options;
      const row = rows.find(row => row.value === option);
      expect(row).toBeDefined();
      expect(row?.disabled ?? false).toBe(false);
    });
    await act(async () => findPicker().props.onSelect(option));
    expect(onSelectFavoriteModel.mock.calls[0]?.[0].backendTargetKey).toBe(entry.backendTargetKey);
    expect(onSelectFavoriteModel.mock.calls[0]?.[1].ref).toEqual(selection.ref);
    const request = capabilityRpc.mock.calls[0]?.[1];
    expect(request?.id).toBe('cli.codex');
    expect(request?.method).toBe('probeModels');
    expect(request?.params?.cwd).toBe('/repo');
    expect(request?.params?.backendTarget?.configuredBackendId).toBe('review-bot');
  });
});
