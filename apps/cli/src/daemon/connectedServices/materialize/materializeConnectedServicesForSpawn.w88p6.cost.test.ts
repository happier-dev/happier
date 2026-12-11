import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  manifestReads: 0,
  inFlightWarmPrep: 0,
  maxInFlightWarmPrep: 0,
}));

vi.mock('../stateSharing/connectedServiceStateSharingManifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../stateSharing/connectedServiceStateSharingManifest')>();
  return {
    ...actual,
    readConnectedServiceStateSharingManifest: vi.fn(async (...args: Parameters<typeof actual.readConnectedServiceStateSharingManifest>) => {
      state.manifestReads += 1;
      state.inFlightWarmPrep += 1;
      state.maxInFlightWarmPrep = Math.max(state.maxInFlightWarmPrep, state.inFlightWarmPrep);
      await new Promise(resolve => setTimeout(resolve, 6));
      try {
        return await actual.readConnectedServiceStateSharingManifest(...args);
      } finally {
        state.inFlightWarmPrep -= 1;
      }
    }),
  };
});

vi.mock('../stateSharing/materializeConnectedServiceNativeHomeCredentials', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../stateSharing/materializeConnectedServiceNativeHomeCredentials')>();
  return {
    ...actual,
    readConnectedServiceNativeHomeCredentialFiles: vi.fn(async (...args: Parameters<typeof actual.readConnectedServiceNativeHomeCredentialFiles>) => {
      state.inFlightWarmPrep += 1;
      state.maxInFlightWarmPrep = Math.max(state.maxInFlightWarmPrep, state.inFlightWarmPrep);
      await new Promise(resolve => setTimeout(resolve, 6));
      try {
        return await actual.readConnectedServiceNativeHomeCredentialFiles(...args);
      } finally {
        state.inFlightWarmPrep -= 1;
      }
    }),
  };
});

import { createForegroundPurposeOwnerFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.connectedServices.testkit';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveSelectedBuiltInContributions } from '@/plugins/projection/registry/selected';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn } from '../requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { materializeConnectedServicesForSpawn } from './materializeConnectedServicesForSpawn';

describe('materializeConnectedServicesForSpawn native-home cold/warm cost contract (W88-P6 W5)', () => {
  let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
  const cleanupDirs: string[] = [];
  const cleanupFns: Array<() => Promise<void> | void> = [];

  beforeAll(async () => {
    const contributes = createResolvedContributionRegistry(resolveSelectedBuiltInContributions({
      agentIdentity: { pluginId: 'happier.agent.kimi', localId: 'kimi' },
    }));
    runtime = await createAdmittedPluginRuntimeFixture({
      controller: pluginReloadController,
      runtimeOptions: {
        contributes,
        pluginIds: ['happier.agent.kimi'],
        scopedActionRuntime: { credentials: null, actionsSettingsProvider: createActionSettingsProvider() },
      },
    });
  });

  afterEach(async () => {
    for (const fn of cleanupFns.splice(0)) await fn();
    for (const dir of cleanupDirs.splice(0)) await rm(dir, { recursive: true, force: true });
    state.manifestReads = 0;
    state.inFlightWarmPrep = 0;
    state.maxInFlightWarmPrep = 0;
  });

  afterAll(async () => { await runtime?.dispose(); });

  it('skips ENOENT manifest read on cold native-home spawn and overlaps previousManifest + previousCredentials reads on warm spawn', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-w5-spawn-cost-'));
    cleanupDirs.push(root);
    const nativeHome = join(root, 'native');
    await mkdir(nativeHome);
    await writeFile(join(nativeHome, 'config.toml'), '[mcp]\n');

    const declaration = resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn({
      agentId: 'kimi', contributions: runtime.registry.contributes,
    })!;
    const scope = declaration.fileMaterializationPurposes[0]!;
    const fixture = createForegroundPurposeOwnerFixture({
      consumer: scope.purpose.consumer, purpose: scope.purpose.purpose, service: scope.serviceRefs[0]!, accountId: 'acct-w5',
      materializeAccount: async ({ request }) => {
        if (request.kind === 'environment') return { kind: 'environment', env: { HAPPIER_KIMI_ACCESS_TOKEN: 'tok' } };
        return { kind: 'files', files: { 'config.toml': Buffer.from('[mcp]\n# acct-w5\n') } };
      },
    });
    const sessionId = 'sess-w5-cold-warm';
    const lease = fixture.owner.activateSessionPurposeBindings({ sessionId, purposes: declaration.purposes, bindings: [fixture.binding] });
    cleanupFns.push(() => lease.dispose());

    const runSpawn = () => materializeConnectedServicesForSpawn({
      agentId: 'kimi', materializationKey: sessionId, purposeBindingSessionId: sessionId,
      activeServerDir: join(root, 'server'), baseDir: join(root, 'materialized'), recordsByServiceId: new Map(),
      connectedAccountsOwner: fixture.owner,
      connectedAccountMaterializationAuthority: { kind: 'qualified', purposeBindings: [fixture.binding], requestAuthPurposeBindings: [] },
      qualifiedPurposeBindingSnapshot: { ...declaration, bindings: [fixture.binding] },
      processEnv: { KIMI_CODE_HOME: nativeHome },
      accountSettings: { connectedServicesProviderStateSharingSettingsV1: { v: 1,
        defaults: { configMode: 'copied', stateMode: 'isolated' }, byAgentId: {}, acknowledgedRisksByAgentId: {},
      } },
    });

    // Cold start: nativeRoot does not exist yet -> 0 wasted ENOENT manifest reads
    state.manifestReads = 0;
    const cold = await runSpawn();
    expect(cold).toBeTruthy();
    if (cold?.cleanupOnExit) cleanupFns.push(() => cold.cleanupOnExit!());
    expect(state.manifestReads).toBe(0);

    // Warm start: nativeRoot exists -> previousManifest & previousCredentials overlap concurrently (maxInFlightWarmPrep >= 2)
    state.manifestReads = 0;
    state.maxInFlightWarmPrep = 0;
    const warm = await runSpawn();
    expect(warm).toBeTruthy();
    expect(state.manifestReads).toBe(1);
    expect(state.maxInFlightWarmPrep).toBeGreaterThanOrEqual(2);
  });
});
