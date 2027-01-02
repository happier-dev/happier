import { z } from 'zod/mini';

import { ACCOUNT_SETTING_ARTIFACTS, accountSettingsParse, readAccountSettingValueForBackendTarget } from '@happier-dev/protocol/account/settings/accountSettings';
import { SessionApprovalProfilePolicyV1Schema } from '@happier-dev/protocol/actions/approvalProfileActionRowV1';
import { readBackendTargetKeyV2, type BackendTargetRefV2Input } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { SessionHelperConnectedAccountDefaultsV1Schema, type RestrictedSessionStartValuesV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import { CodingPromptBehaviorV1Schema } from '@happier-dev/protocol/prompts/codingPromptBehaviorV1';
import { RoleLeftOutV1Schema } from '@happier-dev/protocol/prompts/roles/roleLeftOutV1';

import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { AccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { AccountSettingsStaleError } from '@/settings/accountSettings/accountSettingsRefreshError';
import type { createRequesterAccountSettingsPublication } from '@/settings/accountSettings/requesterAccountSettingsPublication';

const revision = z.number().check(z.int(), z.nonnegative());
const id = z.string().check(z.minLength(1));

export const ProtectedSessionLiveSettingsSchema = lazyZodSchema(() => z.strictObject({
  settingsVersion: revision,
  sessionPendingQueueDeliveryTiming: ACCOUNT_SETTING_ARTIFACTS.shape.sessionPendingQueueDeliveryTiming,
  sessionPendingQueueDrainMode: z.optional(z.literal('drain_all')),
  readyIncludeMessageText: z.boolean(),
  coordinationAutonomousCheckIn: z.optional(ACCOUNT_SETTING_ARTIFACTS.shape.coordinationAutonomousCheckIn),
  /** Null represents an unreadable stored choice. A readable unlimited choice has maxRounds: null. */
  automaticFixRounds: z.optional(z.nullable(ACCOUNT_SETTING_ARTIFACTS.shape.automaticFixRounds)),
  /** Which Actions this person's Agent is offered. The daemon still decides every call. */
  actionsSettingsV1: z.optional(ACCOUNT_SETTING_ARTIFACTS.shape.actionsSettingsV1),
  /** This computer can't read these Settings: they change when the person's App sends newer choices, not when the Account does. */
  settingsWithheld: z.optional(z.literal(true)),
}));

export type ProtectedSessionLiveSettings = z.infer<typeof ProtectedSessionLiveSettingsSchema>;

/** Null withdraws Settings while the daemon observes the Account. Undefined retires the carrier. */
export type ObserveProtectedSessionLiveSettings = (
  listener: (settings: ProtectedSessionLiveSettings | null | undefined) => void,
) => () => void;

export const ProtectedSessionRunSettingsSchema = lazyZodSchema(() => {
  const fields = ACCOUNT_SETTING_ARTIFACTS.shape;
  return z.strictObject({
    actionsSettingsV1: fields.actionsSettingsV1,
    codingPromptBehaviorV1: fields.codingPromptBehaviorV1,
    executionRunsNotifyParentOnCompletionDefault: fields.executionRunsNotifyParentOnCompletionDefault,
    providerDefaultModelSelectionsByAgentTargetKeyV1: fields.providerDefaultModelSelectionsByAgentTargetKeyV1,
    defaultsByAgentTargetKey: z.optional(SessionHelperConnectedAccountDefaultsV1Schema),
    sessionPendingQueueDrainMode: z.optional(z.literal('drain_all')),
    settingsWithheld: z.optional(z.literal(true)),
    /** Present when this person's start brought their Roles, and names those that could not come along. */
    rolesLeftOut: z.optional(z.array(RoleLeftOutV1Schema)),
  });
});

export type ProtectedSessionRunSettings = z.infer<typeof ProtectedSessionRunSettingsSchema>;

export function projectProtectedSessionRunSettings({ settings, settingsWithheld, rolesLeftOut, startValues }: Pick<ActiveAccountSettingsSnapshot, 'settings'>
  & Pick<ProtectedSessionRunSettings, 'settingsWithheld' | 'rolesLeftOut'>
  & { startValues?: RestrictedSessionStartValuesV1 }): ProtectedSessionRunSettings {
  return {
    actionsSettingsV1: settings.actionsSettingsV1,
    codingPromptBehaviorV1: (settingsWithheld ? startValues?.codingPromptBehaviorV1 : undefined)
      ?? settings.codingPromptBehaviorV1,
    executionRunsNotifyParentOnCompletionDefault: settings.executionRunsNotifyParentOnCompletionDefault,
    providerDefaultModelSelectionsByAgentTargetKeyV1: settingsWithheld
      ? startValues?.providerDefaultModelSelectionsByAgentTargetKeyV1 ?? {}
      : settings.providerDefaultModelSelectionsByAgentTargetKeyV1,
    ...(settingsWithheld && startValues?.defaultsByAgentTargetKey ? { defaultsByAgentTargetKey: startValues.defaultsByAgentTargetKey } : {}),
    ...(!settingsWithheld && settings.sessionPendingQueueDrainMode === 'drain_all'
      ? { sessionPendingQueueDrainMode: 'drain_all' as const } : {}),
    ...(settingsWithheld ? { settingsWithheld } : {}),
    ...(rolesLeftOut ? { rolesLeftOut } : {}),
  };
}

/** A helper uses only its admitted start's defaults for the selected Agent. */
export function projectProtectedScopedHelperRunSettings(
  startValues: RestrictedSessionStartValuesV1 | undefined,
  targetKey: string,
): ProtectedSessionRunSettings {
  const connectedServices = startValues?.defaultsByAgentTargetKey?.[targetKey];
  const modelSelection = startValues?.providerDefaultModelSelectionsByAgentTargetKeyV1?.[targetKey];
  return projectProtectedSessionRunSettings({
    settings: accountSettingsParse({}),
    settingsWithheld: true,
    startValues: {
      codingPromptBehaviorV1: startValues?.codingPromptBehaviorV1,
      ...(connectedServices ? { defaultsByAgentTargetKey: { [targetKey]: connectedServices } } : {}),
      ...(modelSelection ? { providerDefaultModelSelectionsByAgentTargetKeyV1: { [targetKey]: modelSelection } } : {}),
    },
  });
}

export function projectProtectedSessionLiveSettings(snapshot: Readonly<{
  settingsVersion: number;
  rawSettings?: ActiveAccountSettingsSnapshot['rawSettings'];
  settings: Pick<ActiveAccountSettingsSnapshot['settings'], 'sessionPendingQueueDeliveryTiming' | 'notificationsSettingsV1'>
    & Pick<ProtectedSessionLiveSettings, 'coordinationAutonomousCheckIn' | 'actionsSettingsV1'>
    & Partial<Pick<ActiveAccountSettingsSnapshot['settings'], 'sessionPendingQueueDrainMode'>>;
  settingsWithheld?: true;
}>): ProtectedSessionLiveSettings {
  const automaticFixRounds = !snapshot.settingsWithheld && snapshot.rawSettings && Object.hasOwn(snapshot.rawSettings, 'automaticFixRounds')
    ? ACCOUNT_SETTING_ARTIFACTS.shape.automaticFixRounds.safeParse(snapshot.rawSettings.automaticFixRounds)
    : undefined;
  return {
    settingsVersion: snapshot.settingsVersion,
    sessionPendingQueueDeliveryTiming: snapshot.settings.sessionPendingQueueDeliveryTiming,
    ...(!snapshot.settingsWithheld && snapshot.settings.sessionPendingQueueDrainMode === 'drain_all'
      ? { sessionPendingQueueDrainMode: 'drain_all' as const } : {}),
    readyIncludeMessageText: snapshot.settings.notificationsSettingsV1.readyIncludeMessageText,
    ...(!snapshot.settingsWithheld && snapshot.rawSettings && Object.hasOwn(snapshot.rawSettings, 'coordinationAutonomousCheckIn')
      && snapshot.settings.coordinationAutonomousCheckIn
      ? { coordinationAutonomousCheckIn: snapshot.settings.coordinationAutonomousCheckIn } : {}),
    ...(automaticFixRounds ? { automaticFixRounds: automaticFixRounds.success ? automaticFixRounds.data : null } : {}),
    ...(snapshot.settings.actionsSettingsV1 ? { actionsSettingsV1: snapshot.settings.actionsSettingsV1 } : {}),
    ...(snapshot.settingsWithheld ? { settingsWithheld: snapshot.settingsWithheld } : {}),
  };
}

/** Forward each settled revision. Only a change to the consumed keys reopens the policy projection. */
export function subscribeProtectedSessionLiveSettings(
  publication: Pick<ReturnType<typeof createRequesterAccountSettingsPublication>, 'subscribe' | 'subscribeConvergence'>,
  readSnapshot: () => ActiveAccountSettingsSnapshot | null,
  listener: (settings: ProtectedSessionLiveSettings | null) => void,
  settingsWithheld?: true,
): () => void {
  let projection: ProtectedSessionLiveSettings | null = null;
  const readProjection = () => {
    const snapshot = readSnapshot();
    projection = snapshot?.source === 'network' ? projectProtectedSessionLiveSettings({ ...snapshot, settingsWithheld }) : null;
  };
  readProjection();
  const releaseKeys = publication.subscribe(readProjection, {
    rawSettings: ['coordinationAutonomousCheckIn', 'automaticFixRounds'],
    settings: ['sessionPendingQueueDeliveryTiming', 'sessionPendingQueueDrainMode', 'notificationsSettingsV1', 'actionsSettingsV1'],
  });
  const releaseConvergence = publication.subscribeConvergence(version => {
    listener(version !== null && projection ? { ...projection, settingsVersion: version } : null);
  });
  return () => { releaseKeys(); releaseConvergence(); };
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
    approvalProfile: z.optional(z.nullable(SessionApprovalProfilePolicyV1Schema)),
    /** The daemon withheld Account Settings at admission. Live convergence does not change this. */
    settingsWithheld: z.optional(z.literal(true)),
    admitted: z.optional(z.strictObject({
      version: revision,
      loadedAtMs: revision,
      values: z.strictObject({
        backendEnabledByTargetKey: z.optional(fields.backendEnabledByTargetKey),
        sessionDefaultPermissionModeByTargetKey: z.optional(fields.sessionDefaultPermissionModeByTargetKey),
        sessionPendingQueueDeliveryTiming: z.optional(fields.sessionPendingQueueDeliveryTiming),
        sessionPendingQueueDrainMode: z.optional(z.literal('drain_all')),
        coordinationAutonomousCheckIn: z.optional(fields.coordinationAutonomousCheckIn),
        automaticFixRounds: z.optional(z.nullable(fields.automaticFixRounds)),
        actionsSettingsV1: z.optional(fields.actionsSettingsV1),
        codingPromptBehaviorV1: z.optional(CodingPromptBehaviorV1Schema),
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
  scope: Omit<SessionHostRequesterSettings, 'admitted' | 'settingsWithheld'>,
  snapshot: ActiveAccountSettingsSnapshot | null | undefined,
  target: BackendTargetRefV2Input,
  settingsWithheld?: true,
  startValues?: RestrictedSessionStartValuesV1,
): SessionHostRequesterSettings {
  const launch = settingsWithheld ? { ...scope, settingsWithheld } : scope;
  if (snapshot?.source !== 'network') return launch;
  const codingPromptBehaviorV1 = settingsWithheld ? startValues?.codingPromptBehaviorV1 : snapshot.settings.codingPromptBehaviorV1;
  const targetKey = readBackendTargetKeyV2(target);
  const backendEnabled = readAccountSettingValueForBackendTarget(snapshot.settings, 'backendEnabledByTargetKey', target);
  const permissionMode = readAccountSettingValueForBackendTarget(snapshot.settings, 'sessionDefaultPermissionModeByTargetKey', target);
  const idleEnabled = readAccountSettingValueForBackendTarget(snapshot.settings, 'sessionIdleCompactionEnabledByTargetKey', target);
  const idleMinimum = readAccountSettingValueForBackendTarget(snapshot.settings, 'sessionIdleCompactionMinContextTokensByTargetKey', target);
  const idleWindow = readAccountSettingValueForBackendTarget(snapshot.settings, 'sessionIdleCompactionCacheWindowOverrideMsByTargetKey', target);
  const {
    settingsVersion, sessionPendingQueueDeliveryTiming, sessionPendingQueueDrainMode, readyIncludeMessageText,
    coordinationAutonomousCheckIn, automaticFixRounds, actionsSettingsV1,
  } = projectProtectedSessionLiveSettings({ ...snapshot, settingsWithheld });
  return SessionHostRequesterSettingsSchema.parse({
    ...launch,
    admitted: { version: settingsVersion, loadedAtMs: snapshot.loadedAtMs, values: {
      ...(targetKey && backendEnabled !== undefined ? { backendEnabledByTargetKey: { [targetKey]: backendEnabled } } : {}),
      ...(targetKey && permissionMode !== undefined ? { sessionDefaultPermissionModeByTargetKey: { [targetKey]: permissionMode } } : {}),
      sessionPendingQueueDeliveryTiming,
      ...(sessionPendingQueueDrainMode ? { sessionPendingQueueDrainMode } : {}),
      ...(coordinationAutonomousCheckIn ? { coordinationAutonomousCheckIn } : {}),
      ...(automaticFixRounds === undefined ? {} : { automaticFixRounds }),
      ...(actionsSettingsV1 ? { actionsSettingsV1 } : {}),
      ...(codingPromptBehaviorV1 ? { codingPromptBehaviorV1 } : {}),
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
