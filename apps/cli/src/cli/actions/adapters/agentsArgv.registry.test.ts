import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import axios from 'axios';
import { managedAcpInstallId } from '@happier-dev/cli-common/agents';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createRegistryHostV1, BUILT_IN_REGISTRY_SOURCES_V1 } from '@happier-dev/protocol/registries';
import { ACP_REGISTRY_V1_FIXTURE } from '../../../../../../packages/protocol/src/registries/formats/fixtures/acpRegistryV1Fixture';
import { AcpCatalogSettingsV1Schema } from '@happier-dev/protocol/acp/catalog/settingsV1';
import { AgentsAcpBackendsInstallFromRegistryOutputV1Schema } from '@happier-dev/protocol/acp/catalog/registry/registryInstallActionV1';
import { projectAcpCatalogForMachineInventory } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import type { CapabilitiesDetectRequest } from '@/capabilities/types';
import { CHECKLIST_IDS } from '@/capabilities/checklistIds';
import type { AcpBackendDefinitionV1 } from '@happier-dev/protocol/acp/catalog/settingsV1';
import type { AgentInstallJobOutcome } from '@happier-dev/protocol/daemon/agent-install-jobs';
import type { ActionCliExecutionDeps } from '../executeCommand';
import { tryHandleAgentCliCommand } from './agentsArgv';
import { handleActionsCommand } from '@/cli/commands/actions';
import { handleAgentsCommand } from '@/cli/commands/agents';
import { buildAgentBackendInventoryItems } from '@/session/actions/inventory/buildAgentBackendInventoryItems';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createCapabilitiesService } from '@/capabilities/service';
import { createAcpAgentInventoryCapability } from '@/capabilities/registry/machineAgentsInventory';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { configuration, reloadConfiguration } from '@/configuration';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleLogAndMuteStdout } from '@/testkit/logger/captureOutput';

const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); process.exitCode = 0; await Promise.all(roots.splice(0).map(removeTempDir)); });

describe('registry Agent CLI through the real registry and Action owners', () => {
  async function fixture(approval = false, observeProgress = false, outcome: AgentInstallJobOutcome = { kind: 'succeeded', version: '3579.7.0' }) {
    let catalog = AcpCatalogSettingsV1Schema.parse({ v: 2, backends: [] });
    let registryPayload: unknown = ACP_REGISTRY_V1_FIXTURE;
    function renameRegistryAgents(name: string, ids: readonly string[]) {
      registryPayload = { ...ACP_REGISTRY_V1_FIXTURE,
        agents: ACP_REGISTRY_V1_FIXTURE.agents.map(agent => ids.includes(agent.id) ? { ...agent, name } : agent) };
    }
    let freshMachine = false;
    const token = 'header.eyJzdWIiOiJhbGljZSJ9.signature';
    const credentials = { token, encryption: null };
    const homes = new Map<string, string>();
    for (const id of ['linux', 'fresh', 'windows-arm']) { const home = await createTempDir('happier-cli-registry-machine-'); roots.push(home); homes.set(id, home); }
    const installs: unknown[] = [];
    const installReads: unknown[] = [];
    const unused = async (): Promise<never> => { throw new Error('Unexpected transport'); };
    const registry = createRegistryHostV1({ host: 'node',
      http: { getJson: async () => ({ ok: true, value: registryPayload, fetchedAt: 10 }), getText: unused, getBytes: unused },
      readSources: async () => BUILT_IN_REGISTRY_SOURCES_V1 });
    const now = Date.now();
    const machine = (id: string, platform: string, arch: string | null, activeAt = Date.now()) => ({ id, kind: 'persistent',
      active: true, activeAt, revokedAt: null, replacedByMachineId: null, storageMode: 'plain', dataEncryptionKey: null,
      metadata: createMachineContentCodec({ encryptionMode: 'plain' }).encodeStored({ host: id, platform, ...(arch ? { arch } : {}),
        happyCliVersion: 'test', homeDir: '/home/worker', happyHomeDir: '/home/worker/.happier' }) });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      const rows = [machine('linux', 'linux', 'x64'), ...(freshMachine ? [machine('fresh', 'linux', 'x64')] : []),
        machine('offline', 'linux', 'x64', now - 60_001), machine('unknown', 'linux', null), machine('windows-arm', 'win32', 'arm64')];
      if (path === '/v1/machines') return { data: rows };
      const row = rows.find(({ id }) => path === `/v1/machines/${id}`);
      if (!row) throw new Error(`Unexpected Account HTTP read: ${path}`);
      return { status: 200, data: { machine: { ...row, metadataVersion: 1, daemonState: null, daemonStateVersion: 0 } } };
    });
    const machineDeps = new Map([...homes].map(([id, home]) => {
      const service = createCapabilitiesService({ capabilities: [createAcpAgentInventoryCapability({ accountId: 'alice',
        env: { HAPPIER_HOME_DIR: home }, platform: id === 'windows-arm' ? 'win32' : 'linux',
        arch: id === 'windows-arm' ? 'arm64' : 'x64' })], checklists: {
          [CHECKLIST_IDS.MACHINE_DETAILS]: [], [CHECKLIST_IDS.NEW_SESSION]: [],
        }, buildContext: async () => ({ cliSnapshot: null }) });
      // Only a signed-out terminal asks a computer directly; with a sign-in the request goes through Home.
      return [id, createCliActionDeps({ token, credentials: undefined, sessionId: '', mode: 'plain', ctx: null,
        machineActionDirectTargetTransport: { machineId: id, invoke: async (method, request) => {
          if (method !== 'capabilities.detect') throw new Error('Unexpected machine transport');
          // The untyped wire request is validated by the real registered capability.
          return service.detect(request as CapabilitiesDetectRequest);
        } } })] as const;
    }));
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      readActionsSettings: () => normalizeActionsSettingsV1({ v: 1,
        approvalWaivedSurfaces: approval ? {} : {
          'agents.acp.backends.installFromRegistry': ['cli'],
          'agents.acp.backends.upsert': ['cli'],
          'machines.agents.install': ['cli'],
          'machines.agents.uninstall': ['cli'],
        },
      }),
      registryActionExecute: ({ actionId, input }) => registry.execute(actionId, input),
      updateAccountAcpCatalogSettings: async ({ mutate }) => {
        catalog = AcpCatalogSettingsV1Schema.parse(mutate(catalog));
        return { ok: true, revision: 1 };
      },
      readAccountAcpCatalog: async () => ({ status: 'ready', revision: 1, record: { v: 1, definitions: catalog.backends } }),
      agentsBackendsList: async () => ({ items: await buildAgentBackendInventoryItems({ includeDisabled: true,
        acpCatalogSnapshot: { status: 'ready', revision: 1, record: { v: 1, definitions: catalog.backends } },
      }) }),
      machinesAgentsList: async (request, context) => {
        const producer = machineDeps.get(request.machineId)?.machinesAgentsList;
        if (!producer) throw new Error('Unexpected machine');
        const projected = projectAcpCatalogForMachineInventory({ status: 'ready', revision: 1, record: { v: 1, definitions: catalog.backends } });
        return producer({ ...request, draftDefinitions: projected.definitions }, context);
      },
      machinesList: createCliActionDeps({ token, credentials, sessionId: '', mode: 'plain', ctx: null }).machinesList,
      machineAgentInstallStart: async request => { installs.push(request); return { ok: true, jobId: `job-${request.machineId}` }; },
      machineAgentInstallRead: async request => {
        installReads.push(request);
        const done = !observeProgress || installReads.length > 1;
        return { ok: true, events: [], steps: [], progress: [], nextCursor: 0, done,
          outcome: done ? outcome : null };
      },
    });
    const createExecutorFn = vi.fn(async () => ({ ...executor, async resolveSessionTarget() { throw new Error('Unexpected Session'); } }));
    const deps: Partial<ActionCliExecutionDeps> = { readCredentialsFn: async () => credentials, createExecutorFn };
    return { catalog: () => catalog, installs, installReads, renameRegistryAgents, run: (argv: readonly string[]) => tryHandleAgentCliCommand({ argv, actionExecutionDeps: deps }),
      invoke: (argv: string[]) => handleActionsCommand(['invoke', ...argv, '--json'], deps),
      setup: async () => {
        const env = createEnvKeyScope(['HAPPIER_HOME_DIR']);
        env.patch({ HAPPIER_HOME_DIR: homes.get('linux')! });
        try {
          reloadConfiguration();
          await updateMachineRegistration(() => ({ machineId: 'linux', accountId: 'alice', confirmedByServer: true }), configuration.activeServerId);
          await handleAgentsCommand(['setup', '--provider', 'codex', '--yes', '--json'], { actionExecutionDeps: deps });
        } finally {
          env.restore();
          reloadConfiguration();
        }
      },
      createExecutorFn,
      enableFreshMachine: () => { freshMachine = true; },
      advanceRegistryPin: () => { registryPayload = { ...ACP_REGISTRY_V1_FIXTURE,
        agents: ACP_REGISTRY_V1_FIXTURE.agents.map(agent => agent.id === 'junie' ? { ...agent, version: '3579.7.1' } : agent) }; },
      markInstalled: async (definition: AcpBackendDefinitionV1) => {
        if (definition.launch.kind !== 'archive') throw new Error('Expected captured archive Agent');
        const current = join(homes.get('linux')!, 'tools', `dep.${managedAcpInstallId({ accountId: 'alice', definitionId: definition.id, version: definition.launch.version })}`, 'current');
        await mkdir(current, { recursive: true });
        await writeFile(join(current, '.happier-managed-version'), JSON.stringify({ definitionId: definition.id, title: definition.title, kind: 'archive', version: definition.launch.version }));
      },
    };
  }

  it.each(['first-use', 'now'] as const)('pins the actual registry read and admits %s through the one confirmed Action', async timing => {
    const owner = await fixture(); const output = captureConsoleLogAndMuteStdout();
    expect(await owner.run(['agents', 'add', 'builtin:acp-registry/junie', '--install', timing, '--json'])).toBe(true);
    const envelope = JSON.parse(String(output.logs.at(-1)));
    expect(envelope, JSON.stringify(envelope)).toMatchObject({ ok: true });
    const outcome = AgentsAcpBackendsInstallFromRegistryOutputV1Schema.parse(envelope.data);
    expect(owner.catalog().backends).toMatchObject([{ id: outcome.definitionId,
      origin: { provenance: { itemId: 'junie', ref: { kind: 'version', version: '3579.7.0' } } } }]);
    expect(outcome.jobs).toEqual(timing === 'now' ? [
      { machineId: 'linux', jobId: 'job-linux' }, { machineId: 'windows-arm', jobId: 'job-windows-arm' },
    ] : []);
    expect(owner.installs).toEqual(timing === 'now' ? ['linux', 'windows-arm'].map(machineId =>
      expect.objectContaining({ machineId, agentId: 'happier.agent.custom-acp/custom-acp', definitionId: outcome.definitionId })) : []);
  });

  it('reuses one admitted executor through an Agent install and its observations', async () => {
    const owner = await fixture(false, true);
    const output = captureConsoleLogAndMuteStdout();
    const input = { machineId: 'linux', agentId: 'codex', intent: 'install', consent: { vendorRecipe: false } };
    expect(await owner.run(['agents', 'install', '--input-json', JSON.stringify(input), '--json'])).toBe(true);
    const outputEnvelope = JSON.parse(String(output.logs.at(-1)));
    expect(outputEnvelope, JSON.stringify(outputEnvelope)).toMatchObject({
      ok: true, data: { agentId: 'codex', jobId: 'job-linux', version: '3579.7.0' },
    });
    expect(owner.installs).toEqual([expect.objectContaining({ machineId: 'linux', agentId: 'codex' })]);
    expect(owner.installReads).toEqual(Array.from({ length: 2 }, () => expect.objectContaining({ machineId: 'linux', jobId: 'job-linux' })));
    expect(owner.createExecutorFn).toHaveBeenCalledOnce();
  });

  it.each(['install', 'setup'] as const)('reports the computer’s typed download failure in agents %s --json', async (command) => {
    const failureCause = { phase: 'agent.install.download', errorClass: 'Error', errorCode: 'ENOTFOUND', httpStatus: null } as const;
    const owner = await fixture(false, false, {
      kind: 'failed', code: 'download_failed', message: 'Agent download failed.', stepId: 'cli.codex', failureCause,
    });
    const output = captureConsoleLogAndMuteStdout();
    try {
      if (command === 'install') {
        const input = { machineId: 'linux', agentId: 'codex', intent: 'install', consent: { vendorRecipe: false } };
        expect(await owner.run(['agents', 'install', '--input-json', JSON.stringify(input), '--json'])).toBe(true);
      } else {
        await owner.setup();
      }
      const envelope = JSON.parse(String(output.logs.at(-1)));
      expect(envelope).toMatchObject(command === 'install'
        ? { ok: false, error: { code: 'download_failed', failureCause } }
        : { ok: false, error: { agents: [{ agentId: 'codex', errorCode: 'download_failed', failureCause }] } });
      expect(process.exitCode).toBe(1);
    } finally { output.restore(); }
  });

  it.each([
    [['--install-on', 'linux']],
    [['--install-on=linux']],
    [['--machine=linux']],
  ])('admits only the Registry Agent install target selected by %j', async (selection) => {
    const owner = await fixture();
    const output = captureConsoleLogAndMuteStdout();
    try {
      await owner.run(['agents', 'add', 'builtin:acp-registry/junie', ...selection, '--json']);
      expect(JSON.parse(String(output.logs.at(-1)))).toMatchObject({
        ok: true, data: { jobs: [{ machineId: 'linux', jobId: 'job-linux' }] },
      });
      expect(owner.installs).toEqual([expect.objectContaining({ machineId: 'linux' })]);
    } finally { output.restore(); }
  });

  it.each([
    ['--install-on=', ''],
    ['--install-on=missing', '"missing"'],
    ['--install-on=linux,missing', 'on "missing" now'],
  ])('refuses Registry Agent install target %s before saving or starting a job', async (selection, missing) => {
    const owner = await fixture();
    const output = captureConsoleLogAndMuteStdout();
    try {
      await owner.run(['agents', 'add', 'builtin:acp-registry/junie', selection, '--json']);
      expect(JSON.parse(String(output.logs.at(-1)))).toMatchObject({ ok: false,
        error: { message: expect.stringContaining(missing) } });
      expect(owner.catalog().backends).toEqual([]);
      expect(owner.installs).toEqual([]);
    } finally { output.restore(); }
  });

  const registryPin = { sourceId: 'builtin:acp-registry', itemId: 'junie', version: '3579.7.0' };
  const machineInput = { machineId: 'linux', agentId: 'codex', intent: 'install' };
  it.each([
    ['registry locator with preview flag', ['agents', 'add', 'builtin:acp-registry/junie', '--dry-run'], 'invalid_arguments'],
    ['registry pin with preview flag', ['agents', 'add', '--from-registry-json', JSON.stringify(registryPin), '--dry-run'], 'invalid_arguments'],
    ['registry JSON with preview flag', ['agents', 'add', '--input-json', JSON.stringify({ fromRegistry: registryPin, installOn: ['linux'] }), '--dry-run'], 'invalid_parameters'],
    ['registry JSON preview', ['agents', 'add', '--input-json', JSON.stringify({ fromRegistry: registryPin, dryRun: true })], 'invalid_parameters'],
    ['machine JSON with preview flag', ['agents', 'install', '--input-json', JSON.stringify(machineInput), '--dry-run'], 'invalid_parameters'],
    ['machine JSON preview', ['agents', 'install', '--input-json', JSON.stringify({ ...machineInput, dryRun: true })], 'invalid_parameters'],
    ['machine update JSON with preview flag', ['agents', 'update', '--input-json', JSON.stringify({ ...machineInput, intent: 'update' }), '--dry-run'], 'invalid_parameters'],
    ['machine remove JSON preview', ['agents', 'remove', '--input-json', JSON.stringify({ machineId: 'linux', agentId: 'codex', dryRun: true })], 'invalid_parameters'],
  ] as const)('refuses %s before starting a job or saving an Agent', async (_label, argv, code) => {
    const owner = await fixture();
    const output = captureConsoleLogAndMuteStdout();
    try {
      expect(await owner.run([...argv, '--json'])).toBe(true);
      expect({ catalog: owner.catalog().backends, installs: owner.installs }).toEqual({ catalog: [], installs: [] });
      expect(JSON.parse(String(output.logs.at(-1)))).toMatchObject({ ok: false, error: { code } });
    } finally {
      output.restore();
    }
  });

  it.each([
    ['agents.acp.backends.installFromRegistry', '--from-registry-json', JSON.stringify(registryPin), 'invalid_arguments'],
    ['machines.agents.install', '--input-json', JSON.stringify({ machineId: 'linux', agentId: 'codex' }), 'invalid_parameters'],
  ])('refuses generic %s with a preview flag', async (actionId, inputFlag, input, code) => {
    const owner = await fixture();
    const output = captureConsoleLogAndMuteStdout();
    try {
      await owner.invoke([actionId, inputFlag, input, '--dry-run', '--yes']);
      expect({ catalog: owner.catalog().backends, installs: owner.installs }).toEqual({ catalog: [], installs: [] });
      expect(JSON.parse(String(output.logs.at(-1)))).toMatchObject({ ok: false, error: { code } });
    } finally {
      output.restore();
    }
  });

  it('previews adding a command Agent without saving it', async () => {
    const owner = await fixture();
    const output = captureConsoleLogAndMuteStdout();
    try {
      expect(await owner.run(['agents', 'add', '--command', 'acp-fixture', '--name', 'preview-agent', '--dry-run', '--json'])).toBe(true);
      const envelope = JSON.parse(String(output.logs.at(-1)));
      expect(envelope, JSON.stringify(envelope)).toMatchObject({ ok: true, data: { dryRun: true, backend: { id: 'preview-agent' } } });
      expect({ catalog: owner.catalog().backends, installs: owner.installs }).toEqual({ catalog: [], installs: [] });
    } finally {
      output.restore();
    }
  });

  it('keeps rejected CLI approval ahead of admission and machine acquisition', async () => {
    const owner = await fixture(true); const output = captureConsoleLogAndMuteStdout();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await owner.run(['agents', 'add', 'builtin:acp-registry/junie', '--install', 'first-use', '--json']);
    expect(owner.catalog().backends).toEqual([]);
    expect(owner.installs).toEqual([]);
    expect(JSON.parse(String(output.logs.at(-1))).ok).toBe(false);
  });

  it('routes a definition version update through registry admission and only its installed machines', async () => {
    const owner = await fixture(); const output = captureConsoleLogAndMuteStdout();
    await owner.run(['agents', 'add', 'builtin:acp-registry/junie', '--install', 'first-use', '--json']);
    const previous = owner.catalog().backends[0];
    if (!previous) throw new Error('Missing admitted Agent');
    await owner.markInstalled(previous);
    owner.advanceRegistryPin(); owner.enableFreshMachine();
    await owner.run(['agents', 'update', previous.id, '--version', '3579.7.1', '--json']);
    const envelope = JSON.parse(String(output.logs.at(-1)));
    expect(envelope, JSON.stringify(envelope)).toMatchObject({ ok: true });
    const outcome = AgentsAcpBackendsInstallFromRegistryOutputV1Schema.parse(envelope.data);
    expect(outcome.definitionId).toBe(previous.id);
    expect(outcome.jobs).toEqual([{ machineId: 'linux', jobId: 'job-linux' }]);
    expect(owner.catalog().backends).toMatchObject([{ id: previous.id,
      origin: { provenance: { ref: { kind: 'version', version: '3579.7.1' } } } }]);
    expect(owner.installs).toEqual([expect.objectContaining({ machineId: 'linux', definitionId: previous.id, intent: 'update' })]);
  });

  it.each(['label', 'id'] as const)('resolves a registry Agent by %s for removal', async (selector) => {
    const owner = await fixture(); const output = captureConsoleLogAndMuteStdout();
    owner.renameRegistryAgents('constructor', ['junie']);
    await owner.run(['agents', 'add', 'builtin:acp-registry/junie', '--install', 'first-use', '--json']);
    const definition = owner.catalog().backends[0];
    if (!definition) throw new Error('Missing admitted Agent');
    expect(definition.title).toBe('constructor');
    await owner.run(['agents', 'remove', selector === 'label' ? definition.title : definition.id, '--machine', 'linux', '--json']);
    expect(owner.installs).toEqual([expect.objectContaining({ machineId: 'linux', definitionId: definition.id,
      agentId: 'custom-acp', intent: 'uninstall' })]);
    expect(JSON.parse(String(output.logs.at(-1)))).toMatchObject({ ok: true, data: { agentId: 'custom-acp' } });
  });

  it('reports an ambiguous registry Agent label before starting removal', async () => {
    const owner = await fixture();
    const output = captureConsoleLogAndMuteStdout();
    try {
      owner.renameRegistryAgents('constructor', ['junie', 'goose']);
      for (const id of ['junie', 'goose']) {
        await owner.run(['agents', 'add', `builtin:acp-registry/${id}`, '--install', 'first-use', '--json']);
      }
      expect(owner.catalog().backends.map(({ title }) => title)).toEqual(['constructor', 'constructor']);
      await expect(owner.run(['agents', 'remove', 'constructor', '--machine', 'linux', '--json']))
        .rejects.toMatchObject({ code: 'ambiguous_agent_name' });
      expect(owner.installs).toEqual([]);
    } finally {
      output.restore();
    }
  });

  it('updates an installed target and installs the same new pin on a fresh target', async () => {
    const owner = await fixture(); const output = captureConsoleLogAndMuteStdout();
    await owner.run(['agents', 'add', 'builtin:acp-registry/junie', '--install', 'first-use', '--json']);
    const previous = owner.catalog().backends[0];
    if (!previous) throw new Error('Missing admitted Agent');
    await owner.markInstalled(previous);
    owner.advanceRegistryPin(); owner.enableFreshMachine();
    await owner.run(['agents', 'add', 'builtin:acp-registry/junie', '--version', '3579.7.1', '--install', 'now', '--json']);
    const envelope = JSON.parse(String(output.logs.at(-1)));
    expect(envelope, JSON.stringify(envelope)).toMatchObject({ ok: true });
    expect(owner.installs).toEqual([
      expect.objectContaining({ machineId: 'linux', definitionId: previous.id, intent: 'update' }),
      expect.objectContaining({ machineId: 'fresh', definitionId: previous.id, intent: 'install' }),
      expect.objectContaining({ machineId: 'windows-arm', definitionId: previous.id, intent: 'install' }),
    ]);
  });
});
