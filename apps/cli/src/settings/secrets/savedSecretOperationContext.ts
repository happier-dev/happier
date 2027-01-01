import { createActionExecuteFailureError, type ActionExecuteFailure, type RequesterAccountMaterialUnavailableDetailsV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { isDeepStrictEqual } from 'node:util';

import type { ProfileCatalogSnapshotV1 } from '@happier-dev/protocol/profiles/profileCatalogV1';
import type { NotificationChannelCatalogSnapshotV1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import type { AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import type { McpServerCatalogSnapshotV1 } from '@happier-dev/protocol/mcp/servers/serverCatalogV1';
import type { SelectedProviderConnectionV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import type { ProviderConnectionsCatalogSnapshotV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import type { ConnectedAccountCatalogSnapshotV1 } from '@happier-dev/protocol/connect/connectedAccountCatalogV1';
import { readPromptLibraryCatalogRecordV1, type PromptLibraryCatalogSnapshotV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';

import type { ConnectedAccountCatalogKeyV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';

import { accountSettingsKeysChanged, type ActiveAccountSettingsKeys, type ActiveAccountSettingsSnapshotListener } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

import type { StoredCredentials } from '@/persistence';
import { logger } from '@/ui/logger';
import { runConnectedAccountBindingStage } from '@/daemon/connectedServices/purposeBindings/bindingDiagnostics';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { replaceSavedSecretCatalogInSnapshot, withdrawSavedSecretCatalogInSnapshot, type ActiveAccountSettingsSnapshot, replaceProfileCatalogInSnapshot, replaceProviderConnectionsCatalogInSnapshot, preserveAccountCatalogsInSnapshot, preserveConnectedAccountCatalogCleanup, replaceNotificationChannelCatalogInSnapshot, resolveAcpCatalogRevisionAdmission } from "@/settings/accountSettings/activeAccountSettingsSnapshot";
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';

import type { SavedSecretCatalogResourceInputV1, SavedSecretCatalogState } from './savedSecretCatalog';
import type { TargetSecretSourcesV1 } from '@/plugins/runtime/lifecycle/contributions/targetSecretSources';

type RetainLaunchCatalogObservation = () => import('@/api/client/accountEncryptionCurrentnessObservation').RetainedLaunchCatalogObservation;
type LaunchCatalogRead = () => boolean;
type PromptLibraryLaunchReads = Readonly<{ skillRules?: LaunchCatalogRead; roleOverrides?: LaunchCatalogRead }>;
type LaunchCatalogCapture = (key: import('@/api/client/accountEncryptionCurrentnessObservation').RequesterLaunchCatalog) => LaunchCatalogRead | undefined;
export type RequesterLaunchCatalogRevisions = Readonly<{ mcp?: number; skillRules?: number }>;

/** Invocation-owned Account custody; it never publishes to the daemon Account. */
export type SavedSecretOperationContextV1 = Readonly<{
  /** Existing authenticated Machine ingress, retained only in host-private invocation custody. */
  machineAdmission?: Readonly<Pick<NonNullable<RpcHandlerContext['machineAdmission']>, 'actorAccountId' | 'custodianAccountId'>
    & Partial<Pick<NonNullable<RpcHandlerContext['machineAdmission']>, 'role'>>>;
  /** The executing runtime's already held contribution projection. */
  secretSources?: TargetSecretSourcesV1;
  credentials: StoredCredentials;
  /** The admitted Provider projection or Load root can consume this installation-sealed connection. */
  selectedProviderConnection?: SelectedProviderConnectionV1;
  serverHttpBaseUrl: string;
  /** The person's own Settings can't be read on this installation; the snapshot holds stand-in rows. */
  settingsWithheld?: true;
  /** This installation holds no sign-in of the person's connected accounts. */
  accountMaterialWithheld?: true;
  readSnapshot(): ActiveAccountSettingsSnapshot | null;
  /** The already-open Account Settings document, if this invocation has one. */
  readCapturedRawSettings(): ActiveAccountSettingsSnapshot['rawSettings'];
  /** A service effect can demand Settings using the already-admitted Account. */
  prepareSettings?(signal?: AbortSignal): Promise<void>;
  subscribeAccountSettings(listener: () => void, keys: ActiveAccountSettingsKeys): () => void;
  isCurrent(signal?: AbortSignal): Promise<boolean>;
  replaceAccountSettings(snapshot: ActiveAccountSettingsSnapshot, signal?: AbortSignal): Promise<boolean>;
  commitProfileCatalog(input: Readonly<{ expectedSettingsVersion: number; catalog: ProfileCatalogSnapshotV1 }>): Promise<boolean>;
  commitApprovalProfileCatalog(catalog: NonNullable<ActiveAccountSettingsSnapshot['approvalProfileCatalog']>): Promise<boolean>;
  commitNotificationChannelCatalog(input: Readonly<{ expectedSettingsVersion: number; catalog: NotificationChannelCatalogSnapshotV1; signal?: AbortSignal }>): Promise<boolean>;
  commitAcpCatalog(input: Readonly<{ catalog: AcpCatalogSnapshotV1 }>): Promise<AcpCatalogSnapshotV1 | null>;
  captureLaunchCatalogRead?: LaunchCatalogCapture;
  retainLaunchCatalogObservation?: RetainLaunchCatalogObservation;
  readLaunchCatalogRevisions?(): RequesterLaunchCatalogRevisions;
  isRoleOverridesCurrent?(): boolean;
  commitMcpCatalog(catalog: McpServerCatalogSnapshotV1, launchRead?: LaunchCatalogRead, signal?: AbortSignal): Promise<boolean>;
  commitProviderConnectionsCatalog(input: Readonly<{ expectedSettingsVersion: number; catalog: ProviderConnectionsCatalogSnapshotV1 }>): Promise<boolean>;
  commitConnectedAccountCatalog(input: Readonly<{ key: ConnectedAccountCatalogKeyV1; catalog: ConnectedAccountCatalogSnapshotV1 }>): Promise<boolean>;
  commitPromptLibraryCatalog(input: Readonly<{ expectedSettingsVersion: number; catalog: PromptLibraryCatalogSnapshotV1;
    launchReads?: PromptLibraryLaunchReads; signal?: AbortSignal }>): Promise<boolean>;
  commitCatalog(input: Readonly<{ resources: readonly SavedSecretCatalogResourceInputV1[]; state: SavedSecretCatalogState }>): boolean;
  withdrawCatalog(): void;
}>;

/** Each holder retires its own keys; borrowed catalogs must not share mutable buffers. */
export function captureInvocationSecretMaterial(
  snapshot: ActiveAccountSettingsSnapshot,
  retainedResources?: ActiveAccountSettingsSnapshot['savedSecretResources'],
): ActiveAccountSettingsSnapshot {
  const resources = snapshot.savedSecretResources;
  if (resources === retainedResources || !resources?.some(resource => resource.resourceDataKey)) return snapshot;
  return { ...snapshot, savedSecretResources: resources.map(resource => resource.resourceDataKey
    ? { ...resource, resourceDataKey: new Uint8Array(resource.resourceDataKey) } : resource) };
}

export function createRequesterSettingsUnavailableFailure(requirement: RequesterAccountMaterialUnavailableDetailsV1['requirement'],
  reason?: typeof REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1): ActionExecuteFailure {
  const errorCode = 'requester_account_material_unavailable';
  return {
    ok: false, errorCode, error: errorCode, details: { requirement }, effectAttempted: false,
    failureCause: {
      phase: 'requester.settings',
      errorClass: 'Error',
      errorCode,
      httpStatus: null,
      nativeErrorReason: reason ?? requirement,
    },
  };
}

export function createRequesterSettingsUnavailableError(requirement: RequesterAccountMaterialUnavailableDetailsV1['requirement'],
  reason?: typeof REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1) {
  return createActionExecuteFailureError(createRequesterSettingsUnavailableFailure(requirement, reason));
}

export function createInvocationSavedSecretOperationContextV1(input: Readonly<{
  machineAdmission?: SavedSecretOperationContextV1['machineAdmission'] | null;
  secretSources?: TargetSecretSourcesV1;
  credentials: StoredCredentials;
  snapshot: ActiveAccountSettingsSnapshot | null;
  settingsWithheld?: boolean;
  accountMaterialWithheld?: true;
  loadSettingsSnapshot?: () => Promise<ActiveAccountSettingsSnapshot>;
  selectedProviderConnection?: SelectedProviderConnectionV1;
  captureLaunchCatalogRead?: LaunchCatalogCapture;
  retainLaunchCatalogObservation?: RetainLaunchCatalogObservation;
  /** A long-lived Session refreshes source observations without replacing an in-flight reader. */
  readSourceSnapshot?: () => ActiveAccountSettingsSnapshot | null;
  serverHttpBaseUrl: string;
  isCurrent(signal?: AbortSignal): Promise<boolean>;
}>): SavedSecretOperationContextV1 {
  const scopeKey = input.snapshot || input.loadSettingsSnapshot
    ? resolveAccountSettingsScopeKey(input.credentials) : undefined;
  if (input.snapshot && input.snapshot.scopeKey !== scopeKey) {
    throw new Error('saved_secret_account_snapshot_unavailable');
  }
  // A requester Session runner holds the daemon's admission in its private credential custody.
  const requester = input.credentials.requesterSessionCredentialScope?.requesterSession;
  const machineAdmission = input.machineAdmission === undefined && requester?.machineAdmission
    ? { actorAccountId: requester.attribution.accountId, ...requester.machineAdmission } : input.machineAdmission;
  /** "All machines" means the requester's own. Another person's Machine needs its own grant. */
  const foreignMachine = Boolean(machineAdmission && machineAdmission.actorAccountId !== machineAdmission.custodianAccountId);
  const grantedHere = (catalog: ProviderConnectionsCatalogSnapshotV1): ProviderConnectionsCatalogSnapshotV1 =>
    foreignMachine && (catalog.status === 'ready' || catalog.status === 'partial') && catalog.catalog.accountGrants.length
      ? { ...catalog, catalog: { ...catalog.catalog, accountGrants: [] } } : catalog;
  const captureSnapshot = (next: ActiveAccountSettingsSnapshot): ActiveAccountSettingsSnapshot => {
    if (!foreignMachine) return next;
    const incumbent = next.providerConnectionsCatalog;
    const providerConnectionsCatalog = incumbent && grantedHere(incumbent);
    return next.requiresMachineGrant && providerConnectionsCatalog === incumbent ? next
      : { ...next, requiresMachineGrant: next.requiresMachineGrant ?? true, ...(providerConnectionsCatalog ? { providerConnectionsCatalog } : {}) };
  };
  let snapshot: ActiveAccountSettingsSnapshot | null = input.snapshot ? captureSnapshot(captureInvocationSecretMaterial(input.snapshot)) : null;
  let mcpLaunchRead: LaunchCatalogRead | undefined;
  let skillRulesLaunchRead: LaunchCatalogRead | undefined;
  let roleOverridesLaunchRead: LaunchCatalogRead | undefined;
  const settingsListeners = new Set<ActiveAccountSettingsSnapshotListener>();
  const replaceSnapshot = (replacement: ActiveAccountSettingsSnapshot | null) => {
    const previous = snapshot;
    const next = replacement && captureSnapshot(replacement);
    snapshot = next;
    if (previous?.mcpServerCatalog !== next?.mcpServerCatalog) mcpLaunchRead = undefined;
    if (previous?.promptLibraryCatalog !== next?.promptLibraryCatalog) {
      skillRulesLaunchRead = undefined;
      roleOverridesLaunchRead = undefined;
    }
    if (previous === next) return;
    for (const listener of settingsListeners) {
      try { listener(previous, next); } catch { logger.debug('[Settings] Captured subscriber failed'); }
    }
  };
  let sourceSnapshot = input.snapshot;
  let acpRevision = snapshot?.acpCatalog && 'revision' in snapshot.acpCatalog && typeof snapshot.acpCatalog.revision === 'number'
    ? snapshot.acpCatalog.revision : undefined;
  let mcpRevision = snapshot?.mcpServerCatalog?.status === 'ready' && typeof snapshot.mcpServerCatalog.revision === 'number'
    ? snapshot.mcpServerCatalog.revision : undefined;
  const readLaunchCatalogRevisions = (): RequesterLaunchCatalogRevisions => {
    const current = readSnapshot();
    if (!current) return {};
    const mcp = current.mcpServerCatalog;
    const library = current.promptLibraryCatalog;
    const skillRules = library && skillRulesLaunchRead?.()
      ? readPromptLibraryCatalogRecordV1({ catalog: library, key: 'skill-rules' }) : undefined;
    return {
      ...(mcp?.status === 'ready' && mcp.authority === 'active' && typeof mcp.revision === 'number'
        && mcpLaunchRead?.() ? { mcp: mcp.revision } : {}),
      ...(skillRules?.status === 'ready' && skillRules.authority === 'active' && typeof skillRules.revision === 'number'
        ? { skillRules: skillRules.revision } : {}),
    };
  };
  const subscribeAccountSettings = (listener: () => void, keys: ActiveAccountSettingsKeys) => {
    if (!snapshot) return () => undefined;
    const changed: ActiveAccountSettingsSnapshotListener = (previous, next) => {
      if (accountSettingsKeysChanged(previous, next, keys)) listener();
    };
    settingsListeners.add(changed);
    return () => { settingsListeners.delete(changed); };
  };
  const retire = () => {
    if (snapshot) withdrawSavedSecretCatalogInSnapshot(snapshot);
    replaceSnapshot(null);
    settingsListeners.clear();
  };
  const readSnapshot = () => {
    if (!snapshot || !input.readSourceSnapshot) return snapshot;
    const next = input.readSourceSnapshot();
    if (!next || next.scopeKey !== scopeKey) {
      retire();
      return null;
    }
    if (next !== sourceSnapshot) {
      const captured = captureInvocationSecretMaterial(
        preserveAccountCatalogsInSnapshot(snapshot, next, sourceSnapshot ?? undefined), snapshot.savedSecretResources);
      const { savedSecretResources } = replaceSavedSecretCatalogInSnapshot(snapshot, { resources: captured.savedSecretResources ?? [], state: captured.savedSecretCatalogState ?? 'temporarily_unavailable' });
      const refreshed = captured.savedSecretResources ? { ...captured, savedSecretResources } : captured;
      const admission = refreshed.acpCatalog ? resolveAcpCatalogRevisionAdmission({ catalog: refreshed.acpCatalog,
        retainedRevision: acpRevision, settingsVersion: refreshed.settingsVersion }) : null;
      sourceSnapshot = next;
      replaceSnapshot(admission?.status === 'stale' ? { ...refreshed, acpCatalog: snapshot.acpCatalog } : refreshed);
      if (admission?.status === 'admitted') acpRevision = admission.revision;
      if (snapshot.mcpServerCatalog?.status === 'ready' && typeof snapshot.mcpServerCatalog.revision === 'number') {
        mcpRevision = Math.max(mcpRevision ?? 0, snapshot.mcpServerCatalog.revision);
      }
    }
    return snapshot;
  };
  let settingsLoad: Promise<void> | undefined;
  let settingsLoadRetired = false;
  const loadSettingsSnapshot = input.loadSettingsSnapshot;
  const settingsUnavailable = () => input.credentials.encryptionUnavailable
    ? createActionExecuteFailureError(input.credentials.encryptionUnavailable)
    : createRequesterSettingsUnavailableError('requester_account_settings',
      input.settingsWithheld ? REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 : undefined);
  const prepareSettings = (input.settingsWithheld || loadSettingsSnapshot) ? async (signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (input.settingsWithheld) throw settingsUnavailable();
    if (!loadSettingsSnapshot) return;
    if (settingsLoadRetired) throw createRequesterSettingsUnavailableError('requester_account_settings');
    if (!settingsLoad) {
      settingsLoad = loadSettingsSnapshot().then(next => {
        if (settingsLoadRetired || !scopeKey || next.scopeKey !== scopeKey) {
          throw createRequesterSettingsUnavailableError('requester_account_settings');
        }
        replaceSnapshot(captureInvocationSecretMaterial(next));
      });
    }
    await settingsLoad;
    signal?.throwIfAborted();
  } : undefined;
  const isCurrent = async (signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (settingsLoadRetired) return false;
    if (!input.snapshot && !snapshot) return await input.isCurrent(signal);
    if (!readSnapshot()) return false;
    // A failed observation grants no access, but also proves no revocation.
    // Preserve its typed cause and allow the same captured custody to recover.
    const current = await runConnectedAccountBindingStage('account_currentness', () => input.isCurrent(signal));
    // Canceling this reader is not evidence that the shared custody retired.
    signal?.throwIfAborted();
    if (!current && snapshot) {
      if (loadSettingsSnapshot) settingsLoadRetired = true;
      retire();
    }
    return current && readSnapshot() !== null;
  };
  const withdrawCatalog = () => {
    if (loadSettingsSnapshot) {
      settingsLoadRetired = true;
      retire();
    } else if (snapshot) replaceSnapshot(withdrawSavedSecretCatalogInSnapshot(snapshot));
  };
  return Object.freeze({
    ...(machineAdmission ? { machineAdmission: Object.freeze({
      actorAccountId: machineAdmission.actorAccountId,
      custodianAccountId: machineAdmission.custodianAccountId,
      ...(machineAdmission.role ? { role: machineAdmission.role } : {}),
    }) } : {}),
    ...(input.secretSources ? { secretSources: input.secretSources } : {}),
    credentials: input.credentials,
    ...(input.selectedProviderConnection ? { selectedProviderConnection: input.selectedProviderConnection } : {}),
    serverHttpBaseUrl: input.serverHttpBaseUrl,
    ...(input.settingsWithheld ? { settingsWithheld: true as const } : {}),
    ...(input.accountMaterialWithheld ? { accountMaterialWithheld: true as const } : {}),
    ...(prepareSettings ? { prepareSettings } : {}),
    readCapturedRawSettings: () => input.settingsWithheld ? undefined : readSnapshot()?.rawSettings,
    readSnapshot: () => {
      if (input.snapshot || snapshot) return readSnapshot();
      throw settingsUnavailable();
    },
    ...(input.retainLaunchCatalogObservation ? { retainLaunchCatalogObservation: input.retainLaunchCatalogObservation } : {}),
    ...(input.captureLaunchCatalogRead ? {
      captureLaunchCatalogRead: input.captureLaunchCatalogRead,
      readLaunchCatalogRevisions,
      isRoleOverridesCurrent: () => roleOverridesLaunchRead?.() ?? false,
    } : {}),
    subscribeAccountSettings,
    isCurrent,
    replaceAccountSettings: async (next: ActiveAccountSettingsSnapshot, signal?: AbortSignal) => {
      signal?.throwIfAborted();
      if (next.scopeKey !== scopeKey || !readSnapshot() || !snapshot) return false;
      // A new Account's Settings are version zero, as is a snapshot that was never read.
      if (next.settingsVersion <= snapshot.settingsVersion
        && (snapshot.source !== 'none' || next.source !== 'network')) return true;
      const captured = captureInvocationSecretMaterial(next, snapshot.savedSecretResources);
      const resources = captured.savedSecretResources ?? snapshot.savedSecretResources ?? [];
      const catalog = replaceSavedSecretCatalogInSnapshot(snapshot, {
        resources, state: next.savedSecretCatalogState ?? snapshot.savedSecretCatalogState ?? 'temporarily_unavailable',
      });
      const refreshed = preserveAccountCatalogsInSnapshot(snapshot, { ...next,
        savedSecretResources: catalog.savedSecretResources, savedSecretCatalogState: catalog.savedSecretCatalogState });
      const admission = refreshed.acpCatalog ? resolveAcpCatalogRevisionAdmission({ catalog: refreshed.acpCatalog,
        retainedRevision: acpRevision, settingsVersion: refreshed.settingsVersion }) : null;
      replaceSnapshot(admission?.status === 'stale' ? { ...refreshed, acpCatalog: snapshot.acpCatalog } : refreshed);
      if (admission?.status === 'admitted') acpRevision = admission.revision;
      return true;
    },
    commitProfileCatalog: async (profile: Parameters<SavedSecretOperationContextV1['commitProfileCatalog']>[0]) => {
      if (!readSnapshot() || !snapshot || snapshot.settingsVersion !== profile.expectedSettingsVersion) return false;
      replaceSnapshot(replaceProfileCatalogInSnapshot(snapshot, profile.catalog));
      return true;
    },
    commitApprovalProfileCatalog: async catalog => {
      if (!await isCurrent() || !snapshot) return false;
      if (!isDeepStrictEqual(snapshot.approvalProfileCatalog, catalog)) replaceSnapshot({ ...snapshot, approvalProfileCatalog: catalog });
      return true;
    },
    commitAcpCatalog: async ({ catalog }: Parameters<SavedSecretOperationContextV1['commitAcpCatalog']>[0]) => {
      if (!await isCurrent() || !snapshot) return null;
      const admission = resolveAcpCatalogRevisionAdmission({ catalog, retainedRevision: acpRevision,
        settingsVersion: snapshot.settingsVersion });
      if (admission.status === 'stale') return null;
      acpRevision = admission.revision;
      if (snapshot.acpCatalog && isDeepStrictEqual(snapshot.acpCatalog, catalog)) return snapshot.acpCatalog;
      replaceSnapshot({ ...snapshot, acpCatalog: catalog });
      return catalog;
    },
    commitMcpCatalog: async (catalog, launchRead, signal) => {
      if (!await isCurrent(signal) || !snapshot) return false;
      // Nothing saved yet is an ordinary answer, unless this operation already saw a saved row.
      if (catalog.status === 'ready' && catalog.revision === 'absent'
        && (catalog.authority !== 'active' || mcpRevision !== undefined)) return false;
      if (catalog.status === 'ready' && typeof catalog.revision === 'number') {
        if (mcpRevision !== undefined && catalog.revision < mcpRevision) return false;
        mcpRevision = catalog.revision;
      }
      if (!isDeepStrictEqual(snapshot.mcpServerCatalog, catalog)) {
        replaceSnapshot({ ...snapshot, mcpServerCatalog: catalog });
      }
      if (launchRead?.()) mcpLaunchRead = launchRead;
      return true;
    },
    commitProviderConnectionsCatalog: async ({ catalog: observed, expectedSettingsVersion }: Parameters<SavedSecretOperationContextV1['commitProviderConnectionsCatalog']>[0]) => {
      const catalog = grantedHere(observed);
      if (!await isCurrent() || !snapshot) return false;
      if ((catalog.status === 'ready' || catalog.status === 'partial') && catalog.revision === 'absent'
        && snapshot.settingsVersion !== expectedSettingsVersion) return false;
      if (!isDeepStrictEqual(snapshot.providerConnectionsCatalog, catalog)) replaceSnapshot(replaceProviderConnectionsCatalogInSnapshot(snapshot, catalog));
      return true;
    },
    commitConnectedAccountCatalog: async ({ key, catalog }: Parameters<SavedSecretOperationContextV1['commitConnectedAccountCatalog']>[0]) => {
      if (!readSnapshot() || !snapshot || catalog.status === 'ready' && catalog.record.key !== key) return false;
      const facet = key === 'configurations' ? 'connectedConfigurationCatalog' : 'connectedPurposeCatalog';
      const observed = preserveConnectedAccountCatalogCleanup(snapshot[facet], catalog);
      if (!isDeepStrictEqual(snapshot[facet], observed)) replaceSnapshot({ ...snapshot, [facet]: observed });
      return true;
    },
    commitNotificationChannelCatalog: async (notification: Parameters<SavedSecretOperationContextV1['commitNotificationChannelCatalog']>[0]) => {
      if (!await isCurrent(notification.signal) || !snapshot || snapshot.settingsVersion !== notification.expectedSettingsVersion) return false;
      replaceSnapshot(replaceNotificationChannelCatalogInSnapshot(snapshot, notification.catalog));
      return await isCurrent(notification.signal) && snapshot !== null && snapshot.settingsVersion === notification.expectedSettingsVersion;
    },
    commitPromptLibraryCatalog: async ({ catalog, expectedSettingsVersion, launchReads, signal }) => {
      if (!await isCurrent(signal) || !snapshot || snapshot.settingsVersion !== expectedSettingsVersion) return false;
      if (!isDeepStrictEqual(snapshot.promptLibraryCatalog, catalog)) replaceSnapshot({ ...snapshot, promptLibraryCatalog: catalog });
      if (launchReads?.skillRules?.()) skillRulesLaunchRead = launchReads.skillRules;
      if (launchReads?.roleOverrides?.()) roleOverridesLaunchRead = launchReads.roleOverrides;
      return true;
    },
    commitCatalog: (catalog: Parameters<SavedSecretOperationContextV1['commitCatalog']>[0]) => {
      if (!snapshot) return false;
      replaceSnapshot(replaceSavedSecretCatalogInSnapshot(snapshot, catalog));
      return true;
    },
    withdrawCatalog,
  });
}
