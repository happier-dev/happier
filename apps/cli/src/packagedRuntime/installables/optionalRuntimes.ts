import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { StoredCredentials } from '@/persistence';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { canUseLocalRuntimeAccount } from '@/daemon/lifecycle/requesterWorkAttribution';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { readActiveMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { constants, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';

import {
  getFirstPartyComponentCatalogEntry,
  ensureInstalledFirstPartyComponent,
  resolveFirstPartyVersionInstallPath,
} from '@happier-dev/cli-common/firstPartyRuntime';
import { BUILT_IN_INSTALLABLES_REGISTRY, MACHINE_TOOL_INSTALLABLE_DESCRIPTORS } from '@happier-dev/protocol/installables';
import { INSTALLABLE_KEYS } from '@happier-dev/protocol/installables/keys';
import type { CliAcquisitionProgress, InstallableDependencyDescriptor } from '@happier-dev/protocol';

import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { resolveAuthoritativePackagedRuntimeProjectRoot } from '@/packagedRuntime/authoritativeRuntimeRoot';

import type { RuntimeInstallableAdapter, RuntimeInstallableInstallResult } from './registry';

type MachineToolInstallableKey = (typeof MACHINE_TOOL_INSTALLABLE_DESCRIPTORS)[number]['key'];

export type OptionalRuntimeKey =
  | typeof INSTALLABLE_KEYS.LOCAL_EMBEDDINGS
  | typeof INSTALLABLE_KEYS.LOCAL_VOICE_RUNTIME
  | MachineToolInstallableKey;

function isMachineTool(key: string): key is MachineToolInstallableKey {
  return MACHINE_TOOL_INSTALLABLE_DESCRIPTORS.some((descriptor) => descriptor.key === key);
}

function componentIdFor(key: OptionalRuntimeKey) {
  const source = BUILT_IN_INSTALLABLES_REGISTRY.descriptorsByKey[key]?.descriptor.source;
  if (source?.kind !== 'first_party_runtime') throw new Error(`No first-party runtime descriptor exists for "${key}"`);
  return source.componentId;
}

function installParameters(key: OptionalRuntimeKey) {
  return {
    componentId: componentIdFor(key),
    versionId: configuration.currentCliVersion,
    channel: configuration.publicReleaseRing,
    processEnv: { ...process.env, HAPPIER_HOME_DIR: configuration.happyHomeDir },
  };
}

function resolveEntryPath(key: OptionalRuntimeKey, root: string): string {
  const component = getFirstPartyComponentCatalogEntry(componentIdFor(key));
  if (component.nodeEntrypointRelativePath) return join(root, component.nodeEntrypointRelativePath);
  return join(root, `${component.binaryRelativePath}${process.platform === 'win32' ? '.exe' : ''}`);
}

function entryAccessMode(key: OptionalRuntimeKey): number {
  return getFirstPartyComponentCatalogEntry(componentIdFor(key)).nodeEntrypointRelativePath || process.platform === 'win32'
    ? constants.F_OK : constants.X_OK;
}

async function resolveInstalledOptionalRuntimeLocation(key: OptionalRuntimeKey) {
  if (key === INSTALLABLE_KEYS.IROH_NATIVE) {
    const { resolveIrohNodeAddonPath, SUPPORTED_IROH_NODE_TARGETS } = await import('@happier-dev/iroh-native/node');
    if (!SUPPORTED_IROH_NODE_TARGETS.some((target) => target === `${process.platform}-${process.arch}`)) return null;
    const binPath = resolveIrohNodeAddonPath();
    if (existsSync(binPath)) return { binPath, installDir: dirname(dirname(binPath)) };
  }
  // Source bundles already retain the CLI's pinned native dependency tree. Their
  // package version is not a published release identity, so use that tree through
  // the same owner as detection, explicit installation and first-use loading.
  if (key === INSTALLABLE_KEYS.LOCAL_VOICE_RUNTIME || key === INSTALLABLE_KEYS.LOCAL_EMBEDDINGS) {
    const runtime = resolveAuthoritativePackagedRuntimeProjectRoot({ moduleUrl: import.meta.url });
    if (runtime?.provenance === 'source-module' || runtime?.provenance === 'source-snapshot') {
      const entry = getFirstPartyComponentCatalogEntry(componentIdFor(key)).nodeEntrypointRelativePath;
      if (entry) {
        try {
          const requireFromRuntime = createRequire(join(runtime.root, 'package.json'));
          // Dependency resolution also reaches workspace installs. Transformers exports a
          // CommonJS entry beside the canonical ESM runtime that the workers import.
          const binPath = key === INSTALLABLE_KEYS.LOCAL_EMBEDDINGS
            ? join(dirname(requireFromRuntime.resolve('@huggingface/transformers')), basename(entry))
            : requireFromRuntime.resolve(entry.replace(/^node_modules\//, ''));
          await access(binPath, constants.F_OK);
          return { binPath, installDir: runtime.root };
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== 'MODULE_NOT_FOUND' && code !== 'ENOENT' && code !== 'EACCES') throw error;
        }
      }
    }
  }
  const installDir = resolveFirstPartyVersionInstallPath(installParameters(key));
  const path = resolveEntryPath(key, installDir);
  try {
    await access(path, entryAccessMode(key));
    return { binPath: path, installDir };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'EACCES') return null;
    throw error;
  }
}

export async function resolveInstalledOptionalRuntime(key: OptionalRuntimeKey): Promise<string | null> {
  return (await resolveInstalledOptionalRuntimeLocation(key))?.binPath ?? null;
}

function installLogPath(key: OptionalRuntimeKey): string {
  return join(configuration.logsDir, `install-dep-${key}-${configuration.currentCliVersion}.log`);
}

type OptionalRuntimeInstallOutcome = RuntimeInstallableInstallResult & Readonly<{ binPath?: string }>;

// The same explicit install and first-use callers share the existing installable operation.
// Scope includes the home and CLI version because independent runtimes can coexist.
type RuntimeInstallProgress = (progress: CliAcquisitionProgress) => void;

const installs = new Map<string, Readonly<{
  promise: Promise<OptionalRuntimeInstallOutcome>;
  listeners: Set<RuntimeInstallProgress>;
}>>();
const installSuccessListeners = new Set<(key: OptionalRuntimeKey) => void>();

export function subscribeOptionalRuntimeInstallSuccess(
  listener: (key: OptionalRuntimeKey) => void,
): () => void {
  installSuccessListeners.add(listener);
  return () => installSuccessListeners.delete(listener);
}

function publishOptionalRuntimeInstallSuccess(key: OptionalRuntimeKey): void {
  for (const listener of installSuccessListeners) {
    try {
      listener(key);
    } catch (error) {
      logger.warn(`[optional-runtime] ${key} install-success listener failed: ${String(error)}`);
    }
  }
}

function operationKey(key: OptionalRuntimeKey): string {
  return JSON.stringify([key, configuration.happyHomeDir, configuration.currentCliVersion, configuration.publicReleaseRing]);
}

export function isOptionalRuntimeInstalling(key: OptionalRuntimeKey): boolean {
  return installs.has(operationKey(key));
}

function installOptionalRuntimeInternal(
  key: OptionalRuntimeKey,
  options?: Readonly<{ skipPrecheck?: boolean; announceFetch?: boolean; onProgress?: RuntimeInstallProgress }>,
): Promise<OptionalRuntimeInstallOutcome> {
  const identity = operationKey(key);
  const existing = installs.get(identity);
  if (existing) {
    if (options?.onProgress) existing.listeners.add(options.onProgress);
    return existing.promise;
  }
  const listeners = new Set<RuntimeInstallProgress>();
  if (options?.onProgress) listeners.add(options.onProgress);
  const promise = (async (): Promise<OptionalRuntimeInstallOutcome> => {
    const logPath = installLogPath(key);
    try {
      await mkdir(dirname(logPath), { recursive: true });
      await writeFile(logPath, `Installing ${key} for CLI ${configuration.currentCliVersion}\n`);
      let installed = options?.skipPrecheck ? null : await resolveInstalledOptionalRuntime(key);
      const alreadyInstalled = installed !== null;
      if (!installed) {
        if (options?.announceFetch) process.stderr.write(`fetching ${key}\n`);
        await ensureInstalledFirstPartyComponent({
          ...installParameters(key),
          exactVersion: true,
          onProgress: (progress) => {
            for (const listener of listeners) {
              try {
                listener(progress);
              } catch {
                logger.warn(`[optional-runtime] ${key} install progress listener failed`);
              }
            }
          },
          validatePayload: async (root) => {
            await access(resolveEntryPath(key, root), entryAccessMode(key));
          },
        });
        installed = await resolveInstalledOptionalRuntime(key);
      }
      if (!installed) throw new Error(`Installed ${key} has no usable runtime entry point`);
      await writeFile(logPath, `${alreadyInstalled ? 'Already installed' : 'Installed'} ${key} for CLI ${configuration.currentCliVersion}\n`);
      publishOptionalRuntimeInstallSuccess(key);
      return { ok: true, logPath, binPath: installed };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.warn(`[optional-runtime] ${key} installation failed: ${errorMessage}`);
      await writeFile(logPath, `${errorMessage}\n`).catch((logError: unknown) => {
        logger.warn(`[optional-runtime] Could not write install log: ${String(logError)}`);
      });
      return { ok: false, errorMessage, logPath };
    }
  })().finally(() => {
    if (installs.get(identity)?.promise === promise) installs.delete(identity);
  });
  installs.set(identity, { promise, listeners });
  return promise;
}

export function installOptionalRuntime(key: OptionalRuntimeKey): Promise<RuntimeInstallableInstallResult> {
  return installOptionalRuntimeInternal(key);
}

export async function getOptionalRuntimeStatus(key: OptionalRuntimeKey) {
  const location = await resolveInstalledOptionalRuntimeLocation(key);
  const binPath = location?.binPath ?? null;
  const logPath = installLogPath(key);
  const hasLog = await access(logPath).then(() => true, () => false);
  return {
    installed: binPath !== null,
    installDir: location?.installDir ?? resolveFirstPartyVersionInstallPath(installParameters(key)),
    binPath,
    installedVersion: binPath ? configuration.currentCliVersion : null,
    sourceKind: 'first_party_runtime' as const,
    lastInstallLogPath: hasLog ? logPath : null,
    lastBackgroundUpdateCheckAtMs: null,
    runtimeState: isOptionalRuntimeInstalling(key) ? 'downloading' : binPath ? 'ready' : 'unavailable',
  };
}

export function createOptionalRuntimeInstallable(key: OptionalRuntimeKey): RuntimeInstallableAdapter {
  return {
    key,
    capabilityId: `dep.${key}`,
    detectCapabilityStatus: () => getOptionalRuntimeStatus(key),
    detectLaunchResolution: async () => ({
      availability: await resolveInstalledOptionalRuntime(key)
        ? { ok: true }
        : { ok: false, errorMessage: `${key} is not installed for CLI ${configuration.currentCliVersion}; install it in machine settings before offline use.` },
      canAutoInstall: true,
      canBackgroundAutoUpdate: false,
    }),
    installOrUpgrade: () => installOptionalRuntime(key),
    // Optional components are pinned to the invoking CLI, not a rolling tool release.
    runBackgroundAutoUpdateCheck: async () => {},
  };
}

export type OptionalRuntimeInvocationRequester = Readonly<{
  approvalContext?: Parameters<typeof canUseLocalRuntimeAccount>[0];
  requesterAccount?: SavedSecretOperationContextV1;
  installedCredentials?: StoredCredentials | null;
  machineId?: string | null;
  serverId?: string;
}>;

function runtimeInstallForbidden() {
  return new PluginError({ code: 'local_inference_runtime_install_forbidden',
    message: 'The requester cannot automatically install the local ML runtime on this Machine.' });
}

async function readInvocationInstallSettings(requester: OptionalRuntimeInvocationRequester) {
  const { canUseLocalRuntimeAccount, projectRpcRequesterWorkAttribution } = await import('@/daemon/lifecycle/requesterWorkAttribution');
  const { approvalContext, requesterAccount, installedCredentials, machineId, serverId } = requester;
  const attribution = projectRpcRequesterWorkAttribution(approvalContext, approvalContext?.serverId ?? serverId);
  const actor = attribution?.accountId ?? approvalContext?.machineAdmission?.actorAccountId
    ?? approvalContext?.externalActionExecutionAuthorization?.binding.accountId ?? approvalContext?.runtimeAccountId;
  const admittedMachine = attribution?.machineId ?? approvalContext?.machineAdmission?.machineId
    ?? approvalContext?.externalActionExecutionAuthorization?.binding.machineId;
  if (!machineId || (admittedMachine && admittedMachine !== machineId)) throw runtimeInstallForbidden();
  if (requesterAccount) {
    const accountId = readAccountIdFromToken(requesterAccount.credentials.token);
    if (!accountId || (actor && actor !== accountId)
      || (requesterAccount.machineAdmission && requesterAccount.machineAdmission.actorAccountId !== accountId)) {
      throw runtimeInstallForbidden();
    }
    return { accountSettings: requesterAccount.readSnapshot(), machineId };
  }
  if (!installedCredentials || configuration.activeServerId !== serverId
    || !await canUseLocalRuntimeAccount(approvalContext, readAccountIdFromToken(installedCredentials.token), serverId)) {
    throw runtimeInstallForbidden();
  }
  const { getActiveAccountSettingsSnapshot } = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
  const snapshot = getActiveAccountSettingsSnapshot();
  return {
    accountSettings: snapshot?.scopeKey === resolveAccountSettingsScopeKey(installedCredentials) ? snapshot : null,
    machineId,
  };
}

export async function ensureOptionalRuntime(
  key: OptionalRuntimeKey,
  requester?: OptionalRuntimeInvocationRequester,
  signal?: AbortSignal,
  options?: Readonly<{ onNeedsInstall?: () => void; onProgress?: RuntimeInstallProgress }>,
): Promise<string> {
  signal?.throwIfAborted();
  const existing = await resolveInstalledOptionalRuntime(key);
  if (existing) return existing;
  options?.onNeedsInstall?.();
  const machineTool = isMachineTool(key);
  const invocation = !machineTool && requester ? await readInvocationInstallSettings(requester) : null;
  const snapshot = invocation
    ? invocation.accountSettings
    : (await import('@/settings/accountSettings/activeAccountSettingsSnapshot')).getActiveAccountSettingsSnapshot();
  const accountSettings = snapshot?.source === 'none' ? null : snapshot;
  if (!machineTool && !accountSettings) {
    if (requester) throw runtimeInstallForbidden();
    throw new Error(`${key} automatic installation is deferred until account settings are available`);
  }
  const machineId = invocation?.machineId ?? (accountSettings ? await readActiveMachineId() : null) ?? '';
  signal?.throwIfAborted();
  // Forward the already-established missing state and verified post-install binPath within this single operation.
  let installedBinPath: string | null = null;
  const baseAdapter = createOptionalRuntimeInstallable(key);
  const operationAdapter: RuntimeInstallableAdapter = {
    ...baseAdapter,
    detectLaunchResolution: async () => ({
      availability: installedBinPath
        ? { ok: true }
        : { ok: false, errorMessage: `${key} is not installed for CLI ${configuration.currentCliVersion}; install it in machine settings before offline use.` },
      canAutoInstall: true,
      canBackgroundAutoUpdate: false,
    }),
    installOrUpgrade: async () => {
      const onProgress = options?.onProgress;
      const outcome = await installOptionalRuntimeInternal(key, {
        skipPrecheck: true,
        announceFetch: machineTool,
        ...(onProgress ? { onProgress: (progress) => { if (!signal?.aborted) onProgress(progress); } } : {}),
      });
      if (outcome.ok && outcome.binPath) installedBinPath = outcome.binPath;
      return outcome;
    },
  };
  const { ensureRuntimeInstallablesForLaunch } = await import('./ensureForLaunch');
  const result = await ensureRuntimeInstallablesForLaunch({
    installableKeys: [key],
    settings: accountSettings?.settings,
    machineId,
  }, {
    getRuntimeInstallableAdapter: async () => operationAdapter,
  });
  if (!result.ok) {
    if (!machineTool && requester && result.autoInstallRefused) throw runtimeInstallForbidden();
    const detail = result.logPath ? `${result.errorMessage} (install log: ${result.logPath})` : result.errorMessage;
    if (machineTool && !result.autoInstallRefused) {
      const name = BUILT_IN_INSTALLABLES_REGISTRY.descriptorsByKey[key]?.descriptor.display.name ?? key;
      throw new Error(`${name} is unavailable. Try again when online, or install it in machine settings. ${detail}`);
    }
    throw new Error(detail);
  }
  const installed = installedBinPath ?? await resolveInstalledOptionalRuntime(key);
  if (!installed) throw new Error(`${key} installation did not provide its runtime entry point`);
  return installed;
}

export function getOptionalRuntimeInstallableAdapter(descriptor: InstallableDependencyDescriptor): RuntimeInstallableAdapter | null {
  const key = descriptor.key;
  if (descriptor.source.kind !== 'first_party_runtime') return null;
  if (
    key !== INSTALLABLE_KEYS.LOCAL_EMBEDDINGS
    && key !== INSTALLABLE_KEYS.LOCAL_VOICE_RUNTIME
    && !isMachineTool(key)
  ) return null;
  if (descriptor.source.componentId !== componentIdFor(key)) return null;
  return createOptionalRuntimeInstallable(key);
}
