import { z } from 'zod/mini';

import { ACCOUNT_SETTING_ARTIFACTS, accountSettingsParse, readAccountSettingValueForBackendTarget } from '@happier-dev/protocol/account/settings/accountSettings';
import { readBackendTargetKeyV2, type BackendTargetRefV2Input } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';

import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { AccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { AccountSettingsStaleError } from '@/settings/accountSettings/accountSettingsRefreshError';

const revision = z.number().check(z.int(), z.nonnegative());
const id = z.string().check(z.minLength(1));

export const ProtectedSessionLiveSettingsSchema = lazyZodSchema(() => z.strictObject({
  settingsVersion: revision,
  sessionPendingQueueDeliveryTiming: ACCOUNT_SETTING_ARTIFACTS.shape.sessionPendingQueueDeliveryTiming,
  readyIncludeMessageText: z.boolean(),
  coordinationAutonomousCheckIn: z.optional(ACCOUNT_SETTING_ARTIFACTS.shape.coordinationAutonomousCheckIn),
}));

export type ProtectedSessionLiveSettings = z.infer<typeof ProtectedSessionLiveSettingsSchema>;

export const ProtectedSessionRunSettingsSchema = lazyZodSchema(() => {
  const fields = ACCOUNT_SETTING_ARTIFACTS.shape;
  return z.strictObject({
    actionsSettingsV1: fields.actionsSettingsV1,
    codingPromptBehaviorV1: fields.codingPromptBehaviorV1,
    executionRunsNotifyParentOnCompletionDefault: fields.executionRunsNotifyParentOnCompletionDefault,
    providerDefaultModelSelectionsByAgentTargetKeyV1: fields.providerDefaultModelSelectionsByAgentTargetKeyV1,
    settingsWithheld: z.optional(z.literal(true)),
  });
});

export type ProtectedSessionRunSettings = z.infer<typeof ProtectedSessionRunSettingsSchema>;

export function projectProtectedSessionRunSettings({ settings, settingsWithheld }: Pick<ActiveAccountSettingsSnapshot, 'settings'>
  & Pick<ProtectedSessionRunSettings, 'settingsWithheld'>): ProtectedSessionRunSettings {
  return {
    actionsSettingsV1: settings.actionsSettingsV1,
    codingPromptBehaviorV1: settings.codingPromptBehaviorV1,
    executionRunsNotifyParentOnCompletionDefault: settings.executionRunsNotifyParentOnCompletionDefault,
    providerDefaultModelSelectionsByAgentTargetKeyV1: settings.providerDefaultModelSelectionsByAgentTargetKeyV1,
    ...(settingsWithheld ? { settingsWithheld } : {}),
  };
}

export function projectProtectedSessionLiveSettings(snapshot: Readonly<{
  settingsVersion: number;
  settings: Pick<ActiveAccountSettingsSnapshot['settings'], 'sessionPendingQueueDeliveryTiming' | 'notificationsSettingsV1'>
    & Pick<ProtectedSessionLiveSettings, 'coordinationAutonomousCheckIn'>;
  settingsWithheld?: true;
}>): ProtectedSessionLiveSettings {
  return {
    settingsVersion: snapshot.settingsVersion,
    sessionPendingQueueDeliveryTiming: snapshot.settings.sessionPendingQueueDeliveryTiming,
    readyIncludeMessageText: snapshot.settings.notificationsSettingsV1.readyIncludeMessageText,
    ...(!snapshot.settingsWithheld && snapshot.settings.coordinationAutonomousCheckIn
      ? { coordinationAutonomousCheckIn: snapshot.settings.coordinationAutonomousCheckIn } : {}),
  };
}

export const SessionHostRequesterSettingsSchema = lazyZodSchema(() => {
  const fields = ACCOUNT_SETTING_ARTIFACTS.shape;
  return z.strictObject({
    accountId: id,
    serverId: id,
    homeServerIdentityId: z.optional(id),
    sessionId: id,
    launchPlacement: z.optional(z.strictObject({ projectKey: id, workspaceId: id })),
    versionFloor: revision,
    admitted: z.optional(z.strictObject({
      version: revision,
      loadedAtMs: revision,
      values: z.strictObject({
        backendEnabledByTargetKey: z.optional(fields.backendEnabledByTargetKey),
        sessionDefaultPermissionModeByTargetKey: z.optional(fields.sessionDefaultPermissionModeByTargetKey),
        sessionPendingQueueDeliveryTiming: z.optional(fields.sessionPendingQueueDeliveryTiming),
        coordinationAutonomousCheckIn: z.optional(fields.coordinationAutonomousCheckIn),
        notificationsSettingsV1: z.optional(z.strictObject({ readyIncludeMessageText: z.boolean() })),
        sessionIdleCompactionEnabledByTargetKey: z.optional(fields.sessionIdleCompactionEnabledByTargetKey),
        sessionIdleCompactionMinContextTokensByTargetKey: z.optional(fields.sessionIdleCompactionMinContextTokensByTargetKey),
        sessionIdleCompactionCacheWindowOverrideMsByTargetKey: z.optional(fields.sessionIdleCompactionCacheWindowOverrideMsByTargetKey),
      }),
    })),
  });
});

export type SessionHostRequesterSettings = z.infer<typeof SessionHostRequesterSettingsSchema>;

/** Project only startup preferences consumed by this runner and its selected backend. */
export function projectSessionHostRequesterSettings(
  scope: Omit<SessionHostRequesterSettings, 'admitted'>,
  snapshot: ActiveAccountSettingsSnapshot | null | undefined,
  target: BackendTargetRefV2Input,
  settingsWithheld?: true,
): SessionHostRequesterSettings {
  if (snapshot?.source !== 'network') return scope;
  const targetKey = readBackendTargetKeyV2(target);
  const backendEnabled = readAccountSettingValueForBackendTarget(snapshot.settings, 'backendEnabledByTargetKey', target);
  const permissionMode = readAccountSettingValueForBackendTarget(snapshot.settings, 'sessionDefaultPermissionModeByTargetKey', target);
  const idleEnabled = readAccountSettingValueForBackendTarget(snapshot.settings, 'sessionIdleCompactionEnabledByTargetKey', target);
  const idleMinimum = readAccountSettingValueForBackendTarget(snapshot.settings, 'sessionIdleCompactionMinContextTokensByTargetKey', target);
  const idleWindow = readAccountSettingValueForBackendTarget(snapshot.settings, 'sessionIdleCompactionCacheWindowOverrideMsByTargetKey', target);
  const { settingsVersion, sessionPendingQueueDeliveryTiming, readyIncludeMessageText, coordinationAutonomousCheckIn } =
    projectProtectedSessionLiveSettings({ ...snapshot, settingsWithheld });
  return SessionHostRequesterSettingsSchema.parse({
    ...scope,
    admitted: { version: settingsVersion, loadedAtMs: snapshot.loadedAtMs, values: {
      ...(targetKey && backendEnabled !== undefined ? { backendEnabledByTargetKey: { [targetKey]: backendEnabled } } : {}),
      ...(targetKey && permissionMode !== undefined ? { sessionDefaultPermissionModeByTargetKey: { [targetKey]: permissionMode } } : {}),
      sessionPendingQueueDeliveryTiming,
      ...(coordinationAutonomousCheckIn ? { coordinationAutonomousCheckIn } : {}),
      notificationsSettingsV1: { readyIncludeMessageText },
      ...(targetKey && idleEnabled !== undefined ? { sessionIdleCompactionEnabledByTargetKey: { [targetKey]: idleEnabled } } : {}),
      ...(targetKey && idleMinimum !== undefined ? { sessionIdleCompactionMinContextTokensByTargetKey: { [targetKey]: idleMinimum } } : {}),
      ...(targetKey && idleWindow !== undefined ? { sessionIdleCompactionCacheWindowOverrideMsByTargetKey: { [targetKey]: idleWindow } } : {}),
    } },
  });
}

/** Invocation-local values, with no raw settings, key, catalog reader, refresh or publication. */
export function readSessionHostRequesterSettingsContext(settings: SessionHostRequesterSettings | undefined): AccountSettingsContext | undefined {
  if (!settings?.admitted) return undefined;
  return {
    source: 'network', sessionHostLaunchOnly: true, settings: accountSettingsParse(settings.admitted.values),
    settingsVersion: settings.admitted.version, loadedAtMs: settings.admitted.loadedAtMs,
    settingsSecretsReadKeys: [], whenRefreshed: null,
  };
}

export function createSessionLaunchSettingsStaleError(): AccountSettingsStaleError {
  const error = new AccountSettingsStaleError();
  return Object.assign(error, {
    failureCause: { code: error.code, phase: 'client_start', failureReason: 'unknown', retryable: true } as const,
  });
}
