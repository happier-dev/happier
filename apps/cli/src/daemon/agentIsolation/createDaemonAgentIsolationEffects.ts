import { join } from 'node:path';
import { getFirstPartyComponentCatalogEntry, resolveFirstPartyInstallLayout, resolveManagedCliReleaseChannelSync } from '@happier-dev/cli-common/firstPartyRuntime';
import { getMachineAdminAccessV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import type { MachineAgentIsolationStatusV1 } from '@happier-dev/protocol/machines/agentIsolationV1';
import type { PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';
import type { ApiMachineClient } from '@/api/apiMachine';
import type { DaemonMachineAdminAccessRoutes } from '@/rpc/handlers/daemonMachineAdminAccess';
import { logger } from '@/ui/logger';
import { isCanonicalAbsolutePathInsideRoot, resolveHomeDirFromEnvironment } from '@/utils/path/expandHomeDirPath';
import type { LiveWorkProducerV1 } from '../lifecycle/managedActivity';
import type { AgentIsolationEffectDependencies } from './agentIsolationProvisioner';
import { observeUnqualifiedAgentIsolationNativeReadiness } from './agentIsolationReadiness';
import { resolveAgentIsolationMemberCliRuntime } from './memberCliRuntime';

const UNCHECKED = { kind: 'unavailable', code: 'provisioning_unavailable' } as const satisfies MachineAgentIsolationStatusV1;

/** The daemon's exact-Machine metadata and Workspace census remain authorities. */
export function createDaemonAgentIsolationEffects(input: Readonly<{
  getMachineClient(): Pick<ApiMachineClient, 'getMachineMetadataSnapshot' | 'compareAndSwapMachineMetadata' | 'publishAgentIsolationStatus'
    | 'getAgentIsolationSnapshot' | 'getAgentIsolationPublicationVersion'> | null;
  adminAccess: Pick<DaemonMachineAdminAccessRoutes, 'target' | 'observer'>;
  readRoots: AgentIsolationEffectDependencies['readRoots'];
  subscribeRoots?: AgentIsolationEffectDependencies['subscribeRoots'];
  trackedSessions: Pick<ReadonlyMap<unknown, unknown>, 'size'>;
  sessionChanges?: Pick<LiveWorkProducerV1, 'subscribe'>;
  protectedRoots: readonly string[];
  privateRoots: readonly string[];
  legacyPluginCodeRoot?: string;
  releaseChannel?: PublicReleaseRingId;
  /** The file sync engine's own installer; a daemon start already runs it, and both share one download. */
  prepareSyncEngine?(): Promise<unknown>;
  readMemberBindingScope?: AgentIsolationEffectDependencies['readMemberBindingScope'];
}>): AgentIsolationEffectDependencies {
  const channel = input.releaseChannel
    ?? resolveManagedCliReleaseChannelSync({ processEnv: process.env, argv: process.argv }).ringId;
  const layout = resolveFirstPartyInstallLayout({ componentId: 'happier-cli', channel });
  const installedCli = join(layout.currentPath, getFirstPartyComponentCatalogEntry('happier-cli').binaryRelativePath);
  const mutagenLayout = resolveFirstPartyInstallLayout({ componentId: 'mutagen-engine', channel });
  const memberCliRuntime = process.platform === 'linux'
    ? resolveAgentIsolationMemberCliRuntime(installedCli, { sourceMutagenInstallRoot: mutagenLayout.installRoot })
    : undefined;
  const sharedCliRuntime = memberCliRuntime && [...input.privateRoots, resolveHomeDirFromEnvironment()]
    .some(root => isCanonicalAbsolutePathInsideRoot(root, installedCli)) ? memberCliRuntime : undefined;
  input.sessionChanges?.subscribe(() => {
    if (input.trackedSessions.size !== 0) return;
    const client = input.getMachineClient();
    if (!client) return;
    const { enabled, status } = client.getAgentIsolationSnapshot();
    if (status.kind !== 'applying' || status.phase !== 'runtime_replacement') return;
    void (async () => {
      // Turned on, the last replaced Session was all the check waited for.
      const settled: MachineAgentIsolationStatusV1 = !enabled ? { kind: 'disabled' }
        : await observeUnqualifiedAgentIsolationNativeReadiness({ snapshot: { enabled, status: UNCHECKED }, effects }) ?? UNCHECKED;
      await client.publishAgentIsolationStatus(settled, state => {
        const current = client.getAgentIsolationSnapshot();
        // Evaluate in the publication drain: a queued retirement cannot overwrite
        // a later Apply, a changed policy, or another runtime's retained status.
        return input.trackedSessions.size === 0 && current.enabled === enabled
          && current.status.kind === 'applying' && current.status.phase === 'runtime_replacement'
          && state.agentIsolation?.kind === 'applying' && state.agentIsolation.phase === 'runtime_replacement';
      });
    })().catch(() => logger.warnLocalFile('[agentIsolation] Failed to publish retired runtime status'));
  });
  const { prepareSyncEngine } = input;
  // One attempt for every check of a plan. Agents also run without the engine, so a failed
  // download doesn't stop the review, and a later check must not succeed where the plan did not.
  let syncEngineAttempt: Promise<void> | undefined;
  const effects: AgentIsolationEffectDependencies = { platform: process.platform, installedCli, memberCliRuntime, sharedCliRuntime,
    ...(prepareSyncEngine ? { prepareSyncEngine: () => syncEngineAttempt ??= prepareSyncEngine().then(() => undefined, error =>
      logger.warnLocalFile('[agentIsolation] File sync engine is not installed yet', error)) } : {}),
    legacyPluginCodeRoot: input.legacyPluginCodeRoot, readRoots: input.readRoots,
    ...(input.subscribeRoots ? { subscribeRoots: input.subscribeRoots } : {}), nativeReadiness: { privateRoots: input.privateRoots },
    // Retained entries remain in custody until the existing exit observer
    // finishes retirement. A requested stop, pause or unknown identity is live.
    readSessionsToReplace: () => input.trackedSessions.size,
    protectedRoots: memberCliRuntime ? [...input.protectedRoots, memberCliRuntime.root] : input.protectedRoots,
    readMemberBindingScope: input.readMemberBindingScope,
    readDaemonObservation: () => input.adminAccess.observer.read(),
    elevation: { get installationId() { return input.adminAccess.target()?.installationId ?? ''; }, installedCli,
      readPolicy: async () => {
        const current = await getMachineAdminAccessV1({
          read: async () => input.getMachineClient()?.getMachineMetadataSnapshot() ?? { status: 'unavailable' },
          compareAndSwap: async () => ({ status: 'unavailable' }),
        });
        if (current.status !== 'ready') throw new Error('machine_admin_access_policy_unavailable');
        return current.policy;
      },
      observe: async () => input.adminAccess.observer.read() ?? (await input.adminAccess.observer.inspect()).observation,
    },
    readStatusVersion: () => input.getMachineClient()?.getAgentIsolationPublicationVersion(),
    publishStatus: async (status, shouldPublish) => {
      const client = input.getMachineClient();
      if (!client) throw new Error('machine_agent_isolation_publication_unavailable');
      await client.publishAgentIsolationStatus(status, shouldPublish && (state => shouldPublish(state.agentIsolation)));
    },
  };
  return effects;
}
