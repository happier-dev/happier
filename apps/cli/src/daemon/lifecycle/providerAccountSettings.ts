import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveHomeDirFromEnvironment } from '@/utils/path/expandHomeDirPath';
import { listExistingConnectedServiceHomeSelections } from '@/daemon/connectedServices/homes/inventory';
import { isDeepStrictEqual } from 'node:util';
import type { JsonValue, Disposable } from '@happier-dev/plugin-sdk';
import type { ApiMachineClient } from '@/api/apiMachine';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { getActiveAccountSettingsSnapshot, subscribeActiveAccountSettingsKeys } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { listConnectedServiceMaterializedIdentityRoots } from '@/daemon/connectedServices/materialize/cleanup/ConnectedServiceMaterializedHomeCleanupScheduler';
import { resolveConnectedServiceNativeHomeRoot } from '@/daemon/connectedServices/stateSharing/applyConnectedServiceStateSharingDescriptor';
import { subscribeProviderAccountSettingsMaterializations } from './providerAccountSettingsMaterializations';
import packageJson from '../../../package.json' with { type: 'json' };

export function createProviderAccountSettingsController(params: Readonly<{
  scopeKey: string;
  processEnv: NodeJS.ProcessEnv;
  materializationBaseDir: string;
  activeServerDir: string;
  apiMachine: Pick<ApiMachineClient, 'updateDaemonState'>;
  onError: (error: unknown) => void;
}>) {
  let stopped = false;
  let activeRun: Promise<void> | null = null;
  let queuedRefresh: Readonly<{
    promise: Promise<void>;
    resolve: () => void;
    reject: (error: unknown) => void;
  }> | null = null;
  let boundLease: PluginRuntimeRegistryLease | null = null;
  let watches: Disposable[] = [];
  let settingIds: string[] = [];
  const isCurrentAccount = () => !stopped && getActiveAccountSettingsSnapshot()?.scopeKey === params.scopeKey;
  const disposeWatches = async () => {
    const previous = watches; watches = [];
    await Promise.all(previous.map(watch => watch.dispose()));
  };
  const executePass = async (): Promise<void> => {
    if (!isCurrentAccount()) return;
    const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
    let releaseLease = true;
    try {
      const declarations = lease.registry.contributes.agents.filter(agent => agent.richDefinition?.definition.accountSettings);
      if (boundLease?.registry !== lease.registry) {
        await disposeWatches();
        await boundLease?.release();
        boundLease = lease; releaseLease = false;
        settingIds = [...new Set(declarations.flatMap(agent => agent.richDefinition!.definition.accountSettings!.settingLocalIds))];
        for (const agent of declarations) {
          const ids = agent.richDefinition!.definition.accountSettings!.settingLocalIds;
          if (!agent.pluginId) continue;
          const service = lease.registry.createPluginSettingsService?.({ pluginId: agent.pluginId, scope: { kind: 'account' } });
          if (service) watches.push(service.watch(change => {
            if (change.changedIds.some(id => ids.includes(id))) void refresh().catch(params.onError);
          }));
        }
      }
      // Hoist directory enumeration lazily once per refresh pass across declarations.
      let materializedRootsPromise: ReturnType<typeof listConnectedServiceMaterializedIdentityRoots> | null = null;
      let homeSelectionsPromise: ReturnType<typeof listExistingConnectedServiceHomeSelections> | null = null;
      const readMaterializedRoots = () => (materializedRootsPromise ??= listConnectedServiceMaterializedIdentityRoots(params.materializationBaseDir));
      const readHomeSelections = () => (homeSelectionsPromise ??= listExistingConnectedServiceHomeSelections(params.activeServerDir));
      const reports: Record<string, JsonValue> = {};
      for (const declaration of declarations) {
        if (!isCurrentAccount()) return;
        try {
          const entry = await lease.registry.acquireAgentCatalogEntry?.(declaration.id);
          if (!entry?.applyAccountSettings) throw new Error('Declared Agent Account settings hook is unavailable');
          const descriptor = await entry.getConnectedServiceStateSharingDescriptor?.();
          const nativeHome = descriptor?.nativeHome;
          if (!nativeHome) throw new Error('Agent Account settings home descriptor is unavailable');
          const targets = [{ id: 'native', directory: resolveConnectedServiceNativeHomeRoot({ nativeHome,
            sourceEnvironment: params.processEnv,
            homeDir: resolveHomeDirFromEnvironment(params.processEnv),
          }) }];
          const [materializedRoots, homeSelections] = await Promise.all([
            readMaterializedRoots(),
            readHomeSelections(),
          ]);
          const statDir = (directory: string) => lstat(directory).catch((error: unknown) => {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
            throw error;
          });
          const materializedProbes = Promise.all(materializedRoots.map(async root => {
            const directory = join(root.path, declaration.id);
            const observed = await statDir(directory);
            return observed?.isDirectory() ? { id: root.name, directory } : null;
          }));
          let selectionTargets: readonly ({ id: string; directory: string } | null)[] = [];
          if (homeSelections.length > 0) {
            // Only Claude declares Account settings today, and it names its materialized home. An Agent
            // without one fails this Agent's report as before rather than silently skipping its homes.
            const materializedDirectoryName = nativeHome.materializedDirectoryName;
            if (!materializedDirectoryName) throw new Error('Agent Account settings materialized home is undeclared');
            selectionTargets = await Promise.all(homeSelections.map(async selection => {
              const directory = join(selection.directory, declaration.id, materializedDirectoryName);
              const observed = await statDir(directory);
              return observed?.isDirectory()
                ? { id: `${selection.serviceDirectoryName}:${selection.kind}:${selection.selectionId}`, directory }
                : null;
            }));
          }
          for (const target of await materializedProbes) {
            if (target) targets.push(target);
          }
          for (const target of selectionTargets) {
            if (target) targets.push(target);
          }
          if (!isCurrentAccount()) return;
          reports[declaration.id] = await entry.applyAccountSettings(targets);
        } catch (error) {
          params.onError(error);
          reports[declaration.id] = { status: 'error', reason: 'provider_settings_failed' };
        }
      }
      if (!isCurrentAccount()) return;
      await params.apiMachine.updateDaemonState(state => {
        const source = typeof state?.startedAt === 'number' && Number.isFinite(state.startedAt)
          ? { pid: process.pid, cliVersion: packageJson.version, startedAt: state.startedAt } : undefined;
        if (state && isDeepStrictEqual(state.providerSettingsV1, reports)
          && isDeepStrictEqual(state.providerSettingsSourceV1, source)) return state;
        return { ...state, status: state?.status ?? 'running', providerSettingsV1: reports, providerSettingsSourceV1: source };
      });
    } finally {
      if (releaseLease) await lease.release();
    }
  };
  // Single-flight + one coalesced trailing pass: overlapping triggers while a refresh
  // is running collapse onto one rerun instead of stacking N sequential full passes.
  const launchPass = (): Promise<void> => {
    const run = executePass();
    activeRun = run;
    const onSettled = () => {
      if (activeRun !== run) return;
      const next = queuedRefresh;
      queuedRefresh = null;
      if (next) {
        launchPass().then(next.resolve, next.reject);
      } else {
        activeRun = null;
      }
    };
    void run.then(onSettled, onSettled);
    return run;
  };
  const refresh = (): Promise<void> => {
    if (!activeRun) return launchPass();
    if (!queuedRefresh) {
      let resolve!: () => void;
      let reject!: (error: unknown) => void;
      const promise = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      queuedRefresh = { promise, resolve, reject };
    }
    return queuedRefresh.promise;
  };
  const unsubscribers = [
    subscribeActiveAccountSettingsKeys(() => ({ settings: settingIds, rawSettings: settingIds }), () => {
      void refresh().catch(params.onError);
    }),
    pluginReloadController.subscribe(() => { void refresh().catch(params.onError); }),
    subscribeProviderAccountSettingsMaterializations(async materialization => {
      if (materialization.activeServerDir === params.activeServerDir) await refresh().catch(params.onError);
    }),
  ];
  return {
    refresh,
    stop: async () => {
      stopped = true;
      for (const unsubscribe of unsubscribers) unsubscribe();
      while (activeRun) {
        await activeRun.catch(() => {});
      }
      await disposeWatches();
      await boundLease?.release(); boundLease = null;
    },
  };
}
