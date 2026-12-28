import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { createFiniteExecutionRunHostRuntime, type AgentRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol';

import { reloadConfiguration } from '@/configuration';
import { resolveExecutionRunRoleV1 } from '@/agent/executionRuns/profiles/review/reviewRole';
import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { createBundledPluginPublicationFsFixture } = await import('@/plugins/projection/registry/builtIn/locators.testkit');
  return createBundledPluginPublicationFsFixture(actual);
});

// The daemon control route is a separate process. Its reply represents an isolated home.
vi.mock('@/daemon/controlClient', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  requestExecutionRunConnectedServicesMaterialization: (async input => {
    const connectedServicesBindings = ConnectedServiceBindingsV2Schema.parse(input.connectedServices);
    return { ok: true, result: {
      activationId: '00000000-0000-4000-8000-000000000001', env: {}, connectedServicesBindings,
      registration: { v: 1, runKey: input.runId, agentId: input.agentId, materializationKey: input.runId,
        connectedServicesBindings, connectedServiceSelectionsEnv: {}, sessionDirectory: null, materializedRoot: null },
    } };
  }) satisfies typeof import('@/daemon/controlClient')['requestExecutionRunConnectedServicesMaterialization'],
  releaseExecutionRunConnectedServices: async () => ({ ok: true, released: true }),
}));

it('carries the recorded Review requester through the bridge to the plugin, including an unnamed admission', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-review-requester-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const admittedAccounts: (string | undefined)[] = [];
  const open: NonNullable<AgentRuntime['executionRuns']>['open'] = (request, context) => {
    if (request.kind !== 'create') throw new Error('Expected a new Review');
    admittedAccounts.push(context.requesterAccount?.accountId);
    return createFiniteExecutionRunHostRuntime({
      request, signal: context.signal,
      unsupportedSendDiagnostic: { code: 'unsupported', severity: 'error' },
      mapFailure: error => ({ code: 'fixture_failure', severity: 'error', message: String(error) }),
      async execute({ emit }) {
        emit({ kind: 'output-delta', channel: 'assistant', text: '{"summary":"Reviewed","findings":[]}' });
        return { status: 'complete' };
      },
    });
  };
  const plugin = definePlugin({ id: 'test.review-requester', version: '0.0.0', displayName: 'Review requester',
    entrypoints: { daemon: './daemon.mjs' }, agents: { reviewer: {
      declaration: { title: 'Reviewer', runtime: { kind: 'custom' }, primary: 'executionRuns',
        capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true, workspaceWrites: 'deny' } } },
      factory: () => ({ executionRuns: { open } }),
    } } });
  let fixture: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
  let bridge: ExecutionRunHostBridge | undefined;
  vi.stubEnv('HAPPIER_HOME_DIR', directory);
  reloadConfiguration();
  try {
    fixture = await createAuthoredAdmittedPluginRuntimeFixture({
      happyHomeDir: directory, controller: pluginReloadController,
      runtimeOptions: { agentIsolation: {
        requesterIdentity: selectHostRequesterExecutionIdentity({ hostHomeServerIdentityId: 'fixture-home',
          hostAccountAgent: { accountId: 'installed-account', custodianAccountId: 'installed-account',
            machineId: 'fixture-machine', installationId: 'fixture-installation' } }),
        read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
      } },
      plugins: [{
        manifest: plugin.manifest,
        files: { 'daemon.mjs': 'export function activate() {}' },
        instantiateCommittedModule: () => ({ activate: plugin.activate }),
      }],
    });
    const engineRegistry = await resolveCliEngineRegistry({ runtimeRegistry: fixture.registry });
    const profileCatalog = await engineRegistry.resolveExecutionRunProfileCatalog();
    const role = resolveExecutionRunRoleV1({ roleId: 'reviewer', accountRoleOverrides: { status: 'ready', overrides: {} } });
    if (!role) throw new Error('Missing fixture Reviewer role');
    bridge = new ExecutionRunHostBridge({
      parentProvider: 'codex', cwd: directory, happyHomeDir: directory, runtimeAccountId: 'installed-account', machineId: 'fixture-machine',
      sendAcp: async () => {}, resolveExecutionRunProfileCatalog: () => ({ engineRegistry, profileCatalog }),
    });
    for (const admittedAccountId of ['guest-account', null] as const) {
      const started = await bridge.start({
        sessionId: null, intent: 'review', admittedAccountId, instructions: 'Review this guidance for clarity.',
        backendTarget: { kind: 'agent', identity: { pluginId: plugin.manifest.id, localId: 'reviewer' } },
        permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
        roleId: role.roleId, resolvedRole: role,
      });
      await bridge.waitForTerminal(started.runId);
      expect(bridge.getStructuredMeta(started.runId), JSON.stringify(bridge.getPublic(started.runId))).toMatchObject({
        kind: 'review_findings.v2', payload: { summary: 'Reviewed', findings: [] },
      });
    }
    expect(admittedAccounts).toEqual(['guest-account', undefined]);
  } finally {
    await bridge?.dispose();
    await fixture?.dispose();
    vi.unstubAllEnvs();
    reloadConfiguration();
  }
});
