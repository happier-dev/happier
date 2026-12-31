import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { seedCurrentLocalPathPluginFixture } from '@/plugins/store/registry/currentState.testkit';

import { reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleLogAndMuteStdout } from '@/testkit/logger/captureOutput';

const { authenticateDeclaredAcpAgentMock, resolveMergedContributionRegistryMock, callExactMachineRpc, resolveDaemon } = vi.hoisted(() => ({
  authenticateDeclaredAcpAgentMock: vi.fn(),
  callExactMachineRpc: vi.fn(),
  resolveDaemon: vi.fn(),
  resolveMergedContributionRegistryMock: vi.fn(),
}));

vi.mock('@/agent/acp/authenticateDeclaredAcpAgent', () => ({
  authenticateDeclaredAcpAgent: authenticateDeclaredAcpAgentMock,
}));

vi.mock('@/plugins/projection/registry/createResolvedContributionRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/plugins/projection/registry/createResolvedContributionRegistry')>();
  return {
    ...actual,
    resolveMergedContributionRegistry: resolveMergedContributionRegistryMock,
  };
});

vi.mock('@/daemon/multiDaemon', () => ({ resolveLiveDaemonControlTargetForServer: resolveDaemon }));
vi.mock('@/session/transport/rpc/machineRpc', () => ({ callExactMachineRpc }));
vi.mock('@/persistence', async importOriginal => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials: async () => ({ token: 'fixture-token' }),
}));

import { handleAgentsCommand } from './agents';

describe('happier agents --json', () => {
  let home = '';
  let envScope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'PATH']);

  async function seedAdmittedAgent(): Promise<void> {
    const pluginRoot = join(home, 'admitted-agent');
    const manifest = PluginManifestV2Schema.parse(createPluginManifestV2Fixture({
      id: 'acme.agents-list',
      contributes: { agents: [{
        id: 'listed', title: 'Admitted Agent', runtime: { kind: 'custom' }, primary: 'sessions',
        capabilities: { surfaces: ['terminal'], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
        cli: {
          executable: { binaryName: 'admitted-agent', sourcePreference: 'system-first', acceptsJavaScriptFileOverride: false },
          install: { manual: { kind: 'none' } },
          auth: { support: 'login_terminal', loginLaunches: [{ kind: 'primary', args: ['login'] }] },
        },
      }] },
    }));
    await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
    await writeFile(join(pluginRoot, '.happier-plugin', 'plugin.json'), JSON.stringify(manifest));
    await writeFile(join(pluginRoot, 'daemon.mjs'), 'export function activate() {}\n');
    await seedCurrentLocalPathPluginFixture({ happyHomeDir: home, pluginRoot, pluginId: manifest.id, manifestVersion: manifest.version, devWatch: true });
  }

  beforeEach(async () => {
    authenticateDeclaredAcpAgentMock.mockReset();
    authenticateDeclaredAcpAgentMock.mockResolvedValue(undefined);
    callExactMachineRpc.mockReset();
    resolveDaemon.mockReset();
    resolveDaemon.mockResolvedValue({ machineId: 'local-machine' });
    resolveMergedContributionRegistryMock.mockReset();
    envScope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'PATH']);
    home = await createTempDir('happier-agents-json-');
    envScope.patch({ HAPPIER_HOME_DIR: home, PATH: '' });
    reloadConfiguration();

    resolveMergedContributionRegistryMock.mockResolvedValue({
      agents: [
        {
          id: 'acme.providers.list',
          provenance: 'first_party',
          source: { kind: 'bundled' },
          definition: {
            kindVersion: 1,
            id: 'acme.providers.list',
            ownedBackendIds: [],
          },
          runtimeSpec: {
            kindVersion: 1,
            id: 'acme.providers.list',
            title: 'Acme Providers List',
            binaryName: 'acme-providers-list',
            sourcePreferenceDefault: 'system-first',
            managedInstall: {
              kind: 'managed_package',
              packageName: '@acme/providers-list',
              binaryName: 'acme-providers-list',
            },
            manualInstallKind: 'command',
            manualInstallRecipes: null,
            acceptsJavaScriptFileOverride: false,
          },
        },
      ],
      runtimeAdaptersByBackendId: new Map(),
      catalogEntriesById: {},
      agentDefinitionsById: new Map(),
            pluginDiagnosticsByPluginId: {},
    });

    callExactMachineRpc.mockImplementation(async ({ request: { id, method } }: { request: { id: string; method: string } }) => {
      if (id !== 'cli.acme.providers.list') {
        return { ok: false, error: { code: 'unsupported-capability', message: id } };
      }
      if (method === 'probeModels') {
        return {
          ok: true,
          result: {
            provider: 'acme.providers.list',
            source: 'dynamic',
            supportsFreeform: true,
            availableModels: [{ id: 'model-a', name: 'Model A' }],
          },
        };
      }
      if (method === 'probeModes') {
        return {
          ok: true,
          result: {
            provider: 'acme.providers.list',
            source: 'static',
            availableModes: [],
          },
        };
      }
      if (method === 'probeConfigOptions') {
        return {
          ok: true,
          result: {
            provider: 'acme.providers.list',
            source: 'static',
            configOptions: [],
          },
        };
      }
      return { ok: false, error: { code: 'unsupported-method', message: method } };
    });
  });

  afterEach(async () => {
    envScope.restore();
    reloadConfiguration();
    if (home) await removeTempDir(home);
  });

  it('prints an agents_list JSON envelope', async () => {
    await seedAdmittedAgent();
    const output = captureConsoleLogAndMuteStdout();
    try {
      await handleAgentsCommand(['list', '--json']);
      const parsed = JSON.parse(output.logs.join('\n').trim());
      expect(parsed.v).toBe(1);
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('agents_list');
      expect(Array.isArray(parsed.data?.agents)).toBe(true);
      expect(parsed.data.agents.length).toBeGreaterThan(0);
      const first = parsed.data.agents.find((row: { id: string }) => row.id === 'acme.agents-list/listed');
      expect(first).toEqual(expect.objectContaining({
        id: 'acme.agents-list/listed',
        title: 'Admitted Agent',
        // PATH is empty and the declaration has no managed install, so the admitted Agent is listed but not installed.
        installed: false,
      }));
      expect(first.source === null || typeof first.source === 'string').toBe(true);
      expect(first.command === null || typeof first.command === 'string').toBe(true);
    } finally {
      output.restore();
    }
  });

  it.each([false, true])('uses the right installation status for a launcher (image marker: %s)', async marked => {
    await seedAdmittedAgent();
    const windows = process.platform === 'win32';
    const bin = join(home, 'bin');
    await mkdir(bin);
    const command = join(bin, windows ? 'admitted-agent.cmd' : 'admitted-agent');
    await writeFile(command, windows
      ? `@echo off\r\n${marked ? 'rem ascii-harness-shim\r\n' : ''}npx -y admitted-agent\r\n`
      : `#!/bin/sh\n${marked ? '# ascii-harness-shim\n' : ''}exec npx -y admitted-agent\n`, { mode: 0o755 });
    envScope.patch({ PATH: bin });

    const output = captureConsoleLogAndMuteStdout();
    try {
      await handleAgentsCommand(['status', '--json']);
      const parsed = JSON.parse(output.logs.join('\n').trim());
      expect(parsed.v).toBe(1);
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('agents_status');
      expect(parsed.data.agents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: 'acme.agents-list/listed',
            title: 'Admitted Agent',
            installed: !marked,
            command: marked ? null : command,
          }),
        ]),
      );
    } finally {
      output.restore();
    }
  });

  it('projects admitted Agent declarations into the help page', async () => {
    await seedAdmittedAgent();
    const output = captureConsoleLogAndMuteStdout();
    try {
      await handleAgentsCommand(['help']);
      const text = output.logs.join('\n');
      expect(text).toContain('Available agents:');
      expect(text).toContain('Admitted Agent');
      expect(text).toContain('acme.agents-list/listed');
      expect(text).toContain('happier agents install acme.agents-list/listed');
    } finally {
      output.restore();
    }
  });

  it('routes managed ACP login through the declared authentication owner', async () => {
    const output = captureConsoleLogAndMuteStdout();
    try {
      await handleAgentsCommand(['auth', 'login', 'acme.providers.list']);

      expect(authenticateDeclaredAcpAgentMock).toHaveBeenCalledWith(expect.objectContaining({
        agentId: 'acme.providers.list',
        registry: expect.any(Object),
        cwd: expect.any(String),
        env: process.env,
        signal: expect.any(AbortSignal),
        onStderr: expect.any(Function),
      }));
      expect(output.logs.join('\n')).toContain('login completed');
    } finally {
      output.restore();
    }
  });

  it('prints an agents_probe JSON envelope using the canonical capability probes', async () => {
    const output = captureConsoleLogAndMuteStdout();
    try {
      await handleAgentsCommand(['probe', 'acme.providers.list', '--json']);
      const parsed = JSON.parse(output.logs.join('\n').trim());
      expect(parsed.v).toBe(1);
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('agents_probe');
      expect(callExactMachineRpc).toHaveBeenCalledWith(expect.objectContaining({
        machineId: 'local-machine', method: RPC_METHODS.CAPABILITIES_INVOKE,
        request: expect.objectContaining({ id: 'cli.acme.providers.list', method: 'probeModels' }),
      }));
      expect(parsed.data).toEqual({
        agentId: 'acme.providers.list',
        title: 'Acme Providers List',
        probes: {
          models: {
            provider: 'acme.providers.list',
            source: 'dynamic',
            supportsFreeform: true,
            availableModels: [{ id: 'model-a', name: 'Model A' }],
          },
          modes: {
            provider: 'acme.providers.list',
            source: 'static',
            availableModes: [],
          },
          configOptions: {
            provider: 'acme.providers.list',
            source: 'static',
            configOptions: [],
          },
        },
      });
    } finally {
      output.restore();
    }
  });

  it('names the required local daemon when a model probe cannot reach it', async () => {
    resolveDaemon.mockResolvedValue(null);
    const output = captureConsoleLogAndMuteStdout();
    const exitCode = process.exitCode;
    try {
      await handleAgentsCommand(['probe', 'acme.providers.list', '--models', '--json']);
      expect(JSON.parse(output.logs.join('\n'))).toMatchObject({
        ok: false, error: { code: 'daemon_unavailable', message: expect.stringContaining('daemon') },
      });
      expect(callExactMachineRpc).not.toHaveBeenCalled();
    } finally {
      process.exitCode = exitCode;
      output.restore();
    }
  });

  it('prints the redacted model refresh detail after the typed failure', async () => {
    const { probeAgentModelsBestEffort } = await import('@/capabilities/probes/agentModelsProbe');
    const id = 'acme.providers.list';
    const catalogEntry = {
      id, cliSubcommand: id, vendorResumeSupport: 'unsupported',
      getPreflightSessionControlsProbeAdapter: async () => ({
        probeModelsRaw: async () => ({
          source: 'unavailable', availableModels: [], refreshError: true,
          refreshErrorMessage: 'Cannot verify the computer certificate.\nProvider: Bearer fixture-private-value',
          failureCause: {
            phase: 'client_start', code: 'agent_startup_rpc_rejected', failureReason: 'session_configuration_invalid',
          },
        }),
      }),
    } as const;
    callExactMachineRpc.mockImplementation(async () => ({
      ok: true, result: await probeAgentModelsBestEffort({ agentId: id, catalogEntry, cwd: home }),
    }));
    const output = captureConsoleLogAndMuteStdout();
    try {
      await handleAgentsCommand(['probe', id, '--models']);
      const text = output.logs.join('\n');
      expect(text).toContain('(unavailable)');
      expect(text).toContain('failed to load configuration');
      expect(text).toContain('Cannot verify the computer certificate.');
      expect(text.indexOf('failed to load configuration')).toBeLessThan(text.indexOf('Cannot verify the computer certificate.'));
      expect(text).toContain('Provider: Bearer [REDACTED]');
      expect(text).not.toContain('fixture-private-value');

      output.logs.length = 0;
      await handleAgentsCommand(['probe', id, '--models', '--json']);
      expect(JSON.parse(output.logs.join('\n')).data.probes.models.refreshErrorMessage)
        .toBe('Cannot verify the computer certificate.\nProvider: Bearer [REDACTED]');
    } finally {
      output.restore();
    }
  });

  it('plans an admitted Agent install locally for agents install --dry-run', async () => {
    const output = captureConsoleLogAndMuteStdout();
    try {
      await handleAgentsCommand(['install', 'acme.providers.list', '--dry-run', '--json']);
      const parsed = JSON.parse(output.logs.join('\n').trim());
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('agents_install');
      expect(parsed.data.agentId).toBe('acme.providers.list');
      expect(parsed.data.plan).toEqual(expect.objectContaining({
        agentId: 'acme.providers.list',
        installMode: 'managed_package',
      }));
    } finally {
      output.restore();
    }
  });

  it('prints a typed agents_install JSON error for unknown agent ids', async () => {
    const output = captureConsoleLogAndMuteStdout();
    try {
      await handleAgentsCommand(['install', 'missing.provider', '--dry-run', '--json']);
      const parsed = JSON.parse(output.logs.join('\n').trim());
      expect(parsed.ok).toBe(false);
      expect(parsed.kind).toBe('agents_install');
      expect(parsed.error).toEqual({
        code: 'unknown_agent',
        message: 'Unknown agent id: missing.provider',
        agentId: 'missing.provider',
      });
    } finally {
      output.restore();
    }
  });

  it('prints the same typed agent id on agents_probe JSON errors', async () => {
    const output = captureConsoleLogAndMuteStdout();
    try {
      await handleAgentsCommand(['probe', 'missing.provider', '--json']);
      const parsed = JSON.parse(output.logs.join('\n').trim());
      expect(parsed.ok).toBe(false);
      expect(parsed.kind).toBe('agents_probe');
      expect(parsed.error).toEqual({
        code: 'unknown_agent',
        message: 'Unknown agent id: missing.provider',
        agentId: 'missing.provider',
      });
    } finally {
      output.restore();
    }
  });
});
