import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  readManagedAgentCliInstallMetadata, removeAgentCliManagedInstallForRuntime,
  resolveAgentCliManagedInstallRootForRuntime, resolveManagedToolsRoot,
  managedAcpAccountNamespace, readManagedAcpInstallNamespace,
  readManagedUvAgentMetadata, uninstallManagedUvAgent, type ManagedUvAgentSpec,
} from '@happier-dev/cli-common/agents';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { agentRoutingIdAddressesContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import { readLegacyConfiguredAcpBackendId } from '@happier-dev/protocol/backends/targets/compat/customAcp';
import { readPinnedArchiveManagedVersion, removePinnedArchiveManagedInstall } from '@/packagedRuntime/installables/sourceAdapters/pinnedArchive';
import { resolveTrackedSessionCatalogAgentId } from '@/daemon/sessions/resolveTrackedSessionCatalogAgentId';
import { normalizeDaemonBackendTargetV2Input } from '@/daemon/backendTargetRouting';
import type { TrackedSession } from '@/daemon/types';
import { executeInstallCommand } from '@/capabilities/installJobs/executeInstallCommand';

export type ManagedAcpInstall = Readonly<{
  accountNamespace: string; installId: string;
  definitionId: string; title: string; kind: 'archive' | 'npm' | 'uv'; installRoot: string; version: string;
}>;

async function directories(path: string): Promise<string[]> {
  try { return (await readdir(path, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name); }
  catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
}

export async function listManagedAcpInstalls(params: Readonly<{ env?: NodeJS.ProcessEnv; accountId?: string; accountNamespace?: string }> = {}): Promise<readonly ManagedAcpInstall[]> {
  const tools = resolveManagedToolsRoot(params.env ?? process.env);
  const namespace = params.accountId === undefined ? params.accountNamespace : managedAcpAccountNamespace(params.accountId);
  const [toolDirs, providerDirs] = await Promise.all([
    directories(tools),
    directories(join(tools, 'providers')),
  ]);
  const archiveCandidates = namespace
    ? toolDirs.filter(installId => installId.startsWith(`dep.acp.${namespace}.`))
    : toolDirs;
  const providerCandidates = namespace
    ? providerDirs.filter(id => id.startsWith(`acp.${namespace}.`))
    : providerDirs;
  const [archiveInstalls, providerInstalls] = await Promise.all([
    Promise.all(archiveCandidates.map(async (installId): Promise<ManagedAcpInstall | null> => {
      const metadata = await readPinnedArchiveManagedVersion({ installId, env: params.env });
      const accountNamespace = metadata?.kind === 'archive' && installId.startsWith('dep.')
        ? readManagedAcpInstallNamespace(installId.slice(4), metadata.definitionId, metadata.version) : null;
      if (accountNamespace && metadata?.kind === 'archive') {
        return { accountNamespace, installId, definitionId: metadata.definitionId, title: metadata.title, kind: 'archive', version: metadata.version, installRoot: join(tools, installId) };
      }
      return null;
    })),
    Promise.all(providerCandidates.map(async (id): Promise<ManagedAcpInstall | null> => {
      const runtimeSpec = { id };
      const metadata = await readManagedAgentCliInstallMetadata({ runtimeSpec, env: params.env });
      const accountNamespace = metadata && readManagedAcpInstallNamespace(id, metadata.definitionId, metadata.version);
      if (metadata && accountNamespace) {
        return { ...metadata, accountNamespace, installId: id,
          installRoot: resolveAgentCliManagedInstallRootForRuntime(runtimeSpec, { processEnv: params.env }) };
      }
      return null;
    })),
  ]);
  return [
    ...archiveInstalls.filter((item): item is ManagedAcpInstall => item !== null),
    ...providerInstalls.filter((item): item is ManagedAcpInstall => item !== null),
  ];
}

/** The daemon's actual tracked runner set owns use, including adopted and requester-Account sessions. */
export function isAgentInstallTargetInUse(target: Readonly<{ agentId: string; definitionId?: string }>, sessions: Iterable<TrackedSession>): boolean {
  const configuredTarget = target.definitionId === undefined ? undefined : buildConfiguredAcpAgentSelectionV1(target.definitionId).agentTarget;
  for (const session of sessions) {
    const selected = session.spawnOptions?.agentTarget;
    const descriptor = session.spawnOptions?.runtimeDescriptorV1
      ?? readRuntimeDescriptorV1FromMetadata(session.happySessionMetadataFromLocalWebhook);
    const backend = normalizeDaemonBackendTargetV2Input(session.spawnOptions?.backendTarget);
    if (configuredTarget) {
      const isConfigured = selected && agentRoutingIdAddressesContributionIdentityV1(target.agentId, selected.identity)
        || descriptor && agentRoutingIdAddressesContributionIdentityV1(descriptor.agentId, configuredTarget.identity)
        || backend?.sourceKind === 'configured'
        || readLegacyConfiguredAcpBackendId(session.happySessionMetadataFromLocalWebhook?.flavor) !== null;
      if (!isConfigured) continue;
      const definitionId = selected?.definitionId
        ?? (typeof descriptor?.agent.definitionId === 'string' ? descriptor.agent.definitionId : undefined)
        ?? (backend?.sourceKind === 'configured' ? backend.configuredBackendId ?? backend.backendId : undefined)
        ?? readLegacyConfiguredAcpBackendId(session.happySessionMetadataFromLocalWebhook?.flavor);
      if (!definitionId || definitionId === configuredTarget.definitionId) return true;
    } else if (descriptor?.agentId === target.agentId
      || selected && agentRoutingIdAddressesContributionIdentityV1(target.agentId, selected.identity)
      || resolveTrackedSessionCatalogAgentId(session) === target.agentId) return true;
  }
  return false;
}

async function removeManagedAcpProviderInstall(
  runtimeSpec: Pick<ManagedUvAgentSpec, 'id'>, env: NodeJS.ProcessEnv | undefined, signal: AbortSignal | undefined, uninstallUv: boolean,
) {
  if (uninstallUv) await uninstallManagedUvAgent(runtimeSpec, env ?? process.env, signal, executeInstallCommand);
  return await removeAgentCliManagedInstallForRuntime({ runtimeSpec, env, signal });
}

/** An interrupted uv install can leave its exact pin on disk before inventory can see it. */
export async function removeManagedUvInstallForRepair(params: Readonly<{
  runtimeSpec: ManagedUvAgentSpec; env: NodeJS.ProcessEnv; signal: AbortSignal; isTargetInUse: () => boolean;
}>): Promise<Readonly<{ ok: true } | { ok: false; code: 'not_managed' | 'in_use' }>> {
  const { runtimeSpec, env, signal, isTargetInUse } = params;
  const receipt = await readManagedUvAgentMetadata(runtimeSpec, env);
  signal.throwIfAborted();
  if (isTargetInUse()) return { ok: false, code: 'in_use' };
  return await removeManagedAcpProviderInstall(runtimeSpec, env, signal, receipt !== null);
}

export async function removeManagedAcpInstall(params: Readonly<{
  accountId?: string; accountNamespace?: string; version?: string; installKind?: ManagedAcpInstall['kind'];
  definitionId: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal;
  isDefinitionInUse?: (definitionId: string) => boolean | Promise<boolean>;
}>): Promise<Readonly<{ ok: true } | { ok: false; code: 'not_managed' | 'in_use' }>> {
  params.signal?.throwIfAborted();
  if (!params.isDefinitionInUse || await params.isDefinitionInUse(params.definitionId)) return { ok: false, code: 'in_use' };
  const namespace = params.accountId ? managedAcpAccountNamespace(params.accountId) : params.accountNamespace;
  if (!namespace) return { ok: false, code: 'not_managed' };
  const installs = (await listManagedAcpInstalls({ env: params.env, accountNamespace: namespace })).filter(install =>
    install.definitionId === params.definitionId && (params.version === undefined || install.version === params.version)
    && (params.installKind === undefined || install.kind === params.installKind));
  if (!installs.length) return { ok: false, code: 'not_managed' };
  for (const install of installs) {
    params.signal?.throwIfAborted();
    if (await params.isDefinitionInUse(params.definitionId)) return { ok: false, code: 'in_use' };
    if (install.kind === 'archive') {
      await removePinnedArchiveManagedInstall({ installId: install.installId, env: params.env, signal: params.signal });
    } else {
      await removeManagedAcpProviderInstall({ id: install.installId }, params.env, params.signal, install.kind === 'uv');
    }
  }
  return { ok: true };
}
