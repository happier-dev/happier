import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAccountSettingsScope, useSetting } from './settingsReadHooks';
export { useAccountSettingsScope } from './settingsReadHooks';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { normalizeMachineIdentityString } from '@/sync/domains/machines/identity/machineIdentityTypes';

import type { LocalSettings } from '../domains/settings/localSettings';
import type {
  Settings,
  SettingsWriteDelta,
} from '../domains/settings/settings';
import { settingsDefaults, settingsParse } from '../domains/settings/settings';
import type { VoiceSettings } from '../domains/settings/voiceSettings';
import { voiceSettingsEditRegistry } from '@/voice/settings/voiceSettingsEdit';
import { captureConversationLanguagePreferenceOwner } from '@/voice/settings/language/conversationLanguage';
import { isLaunchProfileV2, type AiLaunchProfile, type AiLaunchProfileSourceV1 } from '@happier-dev/protocol/profiles/read';
import { getProfileCatalogSnapshot } from './settings/profileCatalogSnapshot';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import type { ArtifactSharingResourceV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { LaunchProfileV2Schema } from '@happier-dev/protocol/profiles/v2/schema';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import type { ProfileLegacyCloneSourceV1, ProfileRecordV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import type { ProfileBuiltinEnabledResultV1, ProfileOperationResult, ProfileRemovalResult, ProfileSaveResultV1 } from '@happier-dev/protocol/profiles/profileOperations';
import type {
  CurrentSessionAuthoringSelectionsRuntimeProjection,
} from '../domains/settings/sessionAuthoringSelectionPersistence';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { favoriteModelRefIdentityKey, ModelFavoriteMutationV1Schema } from '@happier-dev/protocol/providers/modelFavoritesV1';
import type { AuthoringMemory } from './domains/authoringMemory';
import type { AuthoringMemoryDelta } from '@/sync/engine/authoringMemory/authoringMemorySync';
import { PROFILE_ACTION_OUTPUT_SCHEMAS_V1, type ProfileActionRequestV1 } from '@happier-dev/protocol/profiles/profileActionsV1';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { ActionApprovalContinuation } from '@/components/approvals/actionApprovalContinuation';
import type { SessionReminderPresetIntent } from '@happier-dev/protocol/account/settings/sessionReminderPresetsV1';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import type { SettingsAnalyticsSource } from '@/track/settingsAnalytics/types';
import { getStorage, useStorage } from '@/sync/domains/state/storageStore';
import { areAccountSettingsScopesEqual, type AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { BUILT_IN_SETTINGS_DECLARATIONS_V1 } from '@happier-dev/protocol/actions/settings/settingsDeclarations';
import { SettingsDeclarationValueV1Schema } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';
import { useSettingActionWriter } from '@/components/settings/catalog/useSettingActionWriter';
import { HappyError } from '@/utils/errors/errors';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { requireActionSuccess, type UiActionOperation } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

function applyLocalSettingsFromStore(delta: Partial<LocalSettings>, source: SettingsAnalyticsSource): void {
  getStorage().getState().applyLocalSettings(delta, { source });
}

export function applyLocalSettingsFromDesktopMcpBridge(delta: Partial<LocalSettings>): void {
  applyLocalSettingsFromStore(delta, 'ui');
}

function useAccountSettingsMutationSnapshot(): Readonly<{
  scope: AccountSettingsScope | null;
  version: number | null;
}> {
  return useStorage(useShallow((state) => ({
    scope: state.settingsScope,
    version: state.settingsVersion,
  })));
}

export type SettingsWrite = SettingsWriteDelta | ((current: Settings) => SettingsWriteDelta | null);

// Only a whole-value binding names the public intent from its storage key. Compound,
// secret and operational owners retain their own ingress rather than guessing an intent.
type BuiltInSettingDeclaration = (typeof BUILT_IN_SETTINGS_DECLARATIONS_V1)[number];
const directAccountSettingDeclarationsByKey = new Map<string, BuiltInSettingDeclaration>();
const directLocalSettingDeclarationsByKey = new Map<string, BuiltInSettingDeclaration>();
for (const declaration of BUILT_IN_SETTINGS_DECLARATIONS_V1) {
  const binding = declaration.storage;
  if (!binding?.key || binding.kind || binding.path || binding.owner
    || binding.access !== 'read_write' || declaration.sensitive) {
    continue;
  }
  if (binding.scope === 'account' && !directAccountSettingDeclarationsByKey.has(binding.key)) {
    directAccountSettingDeclarationsByKey.set(binding.key, declaration);
  } else if (binding.scope === 'local' && !directLocalSettingDeclarationsByKey.has(binding.key)) {
    directLocalSettingDeclarationsByKey.set(binding.key, declaration);
  }
}

const NOOP_UNSUBSCRIBE = () => {};
const NOOP_SUBSCRIBE = () => NOOP_UNSUBSCRIBE;
const ZERO_REVISION = () => 0;

export function useApplySettings(): (change: SettingsWrite) => Promise<void> {
  const expectedSettingsScope = useAccountSettingsScope();
  const writeSetting = useSettingActionWriter();
  const apply = React.useCallback(async (change: SettingsWrite) => {
    let delta: SettingsWriteDelta;
    if (typeof change === 'function') {
      const current = getStorage().getState();
      if (!(current.settingsScope === null && expectedSettingsScope === null)
        && !areAccountSettingsScopesEqual(expectedSettingsScope, current.settingsScope)) {
        throw new HappyError('action_account_scope_changed', false, { code: 'action_account_scope_changed' });
      }
      const next = change(current.settings);
      if (!next) return;
      delta = next;
    } else {
      delta = change;
    }
    const declaredWrites = (Object.keys(delta) as Array<keyof SettingsWriteDelta>).map(key => {
      // Equivalent declaration aliases share this same whole-value intent.
      const declaration = directAccountSettingDeclarationsByKey.get(key);
      if (!declaration) throw new HappyError('setting_not_found', false, { code: 'setting_not_found' });
      const stored = delta[key];
      const value = declaration.storage?.invertBoolean && typeof stored === 'boolean' ? !stored : stored;
      const parsed = SettingsDeclarationValueV1Schema.safeParse(value);
      if (!parsed.success) throw new HappyError('invalid_setting_value', false, { code: 'invalid_setting_value' });
      return { declaration, value: parsed.data };
    });
    for (const { declaration, value } of declaredWrites) {
      requireActionSuccess(await writeSetting(declaration, value));
    }
  }, [expectedSettingsScope, writeSetting]);
  return React.useCallback((change: SettingsWrite) => {
    const operation = apply(change);
    fireAndForget(operation, { tag: 'settings.apply' });
    return operation;
  }, [apply]);
}

function showSettingWriteFailure(failure: unknown): void {
  fireAndForget(import('@/components/settings/shell/writeFailure').then(({ presentSettingWriteFailure }) => {
    presentSettingWriteFailure(failure);
  }), { tag: 'settings.write.feedback' });
}

const pendingMachineFavoriteWrites = new Map<string, Promise<void>>();

export function useMachineFavorites(newFavoritePosition: 'first' | 'last' = 'last') {
  const ids = useSetting('favoriteMachines');
  const scope = useAccountSettingsScope();
  const applySettings = useApplySettings();
  const toggle = React.useCallback((id: string) => {
    const machineId = normalizeMachineIdentityString(id);
    if (!scope || !machineId) return;
    const key = serverAccountScopeKeySuffix(scope);
    const write = () => applySettings(({ favoriteMachines }) => {
      if (favoriteMachines.includes(machineId)) {
        return { favoriteMachines: favoriteMachines.filter(favoriteId => favoriteId !== machineId) };
      }
      return { favoriteMachines: newFavoritePosition === 'first'
        ? [machineId, ...favoriteMachines]
        : [...favoriteMachines, machineId] };
    });
    const previous = pendingMachineFavoriteWrites.get(key);
    // The declared setting takes a whole value. Wait for its write to publish before
    // reading the next value, including when the presses come from different pickers.
    const settled = (previous ? previous.then(write) : write()).then(() => {}, showSettingWriteFailure);
    pendingMachineFavoriteWrites.set(key, settled);
    void settled.then(() => {
      if (pendingMachineFavoriteWrites.get(key) === settled) pendingMachineFavoriteWrites.delete(key);
    });
  }, [scope, applySettings, newFavoritePosition]);
  return [ids, toggle] as const;
}

/** Voice editors submit their change, not a stale replacement of the Account-owned profile. */
export function useApplyVoiceSettingsEdit(): (before: VoiceSettings, next: VoiceSettings) => Promise<void> {
  const expectedScope = useAccountSettingsScope();
  const { execute } = useMountedActionExecution(expectedScope);
  const providerId = useStorage((state) => state.settings.voice.providerId, { settings: ['voice'] });
  const registryRevision = React.useSyncExternalStore(
    voiceSettingsEditRegistry.subscribe ?? NOOP_SUBSCRIBE,
    voiceSettingsEditRegistry.getRevision ?? ZERO_REVISION,
    voiceSettingsEditRegistry.getRevision ?? ZERO_REVISION,
  );
  const languageOwnerIsCurrent = React.useMemo(
    () => captureConversationLanguagePreferenceOwner(providerId, voiceSettingsEditRegistry),
    [providerId, registryRevision],
  );
  return React.useCallback(async (before: VoiceSettings, next: VoiceSettings) => {
    const current = getStorage().getState();
    if (!expectedScope || !areAccountSettingsScopesEqual(expectedScope, current.settingsScope)) {
      throw new Error('Account settings scope changed');
    }
    requireActionSuccess(await execute('settings.set', { anchor: 'voiceConversations.edit', value: null }, {
      retainInvocation: true,
      executorOptions: { voiceSettingsEdit: { before, next, isLanguageOwnerCurrent: languageOwnerIsCurrent } },
    }));
  }, [execute, expectedScope, languageOwnerIsCurrent]);
}

export function useApplyAuthoringMemoryDelta(): (delta: AuthoringMemoryDelta) => Promise<void> {
  const expectedSettingsScope = useAccountSettingsScope();
  return React.useCallback(async (delta: AuthoringMemoryDelta) => {
    await getSyncSingleton().applyAuthoringMemoryDelta(delta, { expectedSettingsScope });
  }, [expectedSettingsScope]);
}

/**
 * Both reminder menus submit the same semantic Settings intent. Admission and approval precede
 * the portable preset reducer and the existing Account CAS writer.
 */
export function useApplySessionReminderPresetIntent(): (intent: SessionReminderPresetIntent) => Promise<void> {
  const expectedScope = useAccountSettingsScope();
  const { execute } = useMountedActionExecution(expectedScope);
  return React.useCallback(async (intent: SessionReminderPresetIntent) => {
    const current = getStorage().getState();
    if (!expectedScope || !areAccountSettingsScopesEqual(expectedScope, current.settingsScope)) {
      throw new Error('Account settings scope changed before saving reminder presets');
    }
    requireActionSuccess(await execute('settings.set', { anchor: 'session.reminderPresets', value: intent }));
  }, [execute, expectedScope]);
}

export type ProfileActionExecutionOptions = Readonly<{
  /** The Account that owns the write. Omitted uses the focused Account; `null` is a surface with no Account yet. */
  scope?: ServerAccountScope | null;
  onApprovalPending?: (registration: ActionApprovalContinuation) => void;
}>;

export function useApplyProfileSave(options?: ProfileActionExecutionOptions): (input: Readonly<{
  profile: AiLaunchProfile;
  secretBindings?: Readonly<ProfileRecordV1['secretBindings']>;
  expectedRevision?: number | 'absent';
  legacyCloneSource?: ProfileLegacyCloneSourceV1;
  builtinNames?: readonly string[];
  owner?: Extract<ArtifactOwnerV1, { kind: 'team' }>;
}>) => Promise<ProfileSaveResultV1> {
  const execute = useProfileActionExecute(options);
  return React.useCallback(async input => {
    if (input.owner) {
      if (!isLaunchProfileV2(input.profile)) return { status: 'invalid', reason: 'legacy-creation-unsupported' };
      return PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.create'].parse(await execute({ actionId: 'launch_profiles.create',
        input: { profile: createStoredReadSchema(LaunchProfileV2Schema).parse(input.profile), expectedRevision: 'absent', owner: input.owner } }));
    }
    const { promptStack: _retainedStack, skillSeeds: _retainedSkills, ...profile } = input.profile;
    return PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.save'].parse(
      await execute({ actionId: 'launch_profiles.save', input: { id: profile.id, profile,
        expectedRevision: input.expectedRevision ?? input.profile.profileRecordRevision ?? 'absent',
        ...(input.secretBindings ? { secretBindings: { ...input.secretBindings } } : {}),
        ...(input.legacyCloneSource ? { legacyCloneSource: input.legacyCloneSource } : {}),
        ...(profile.revision ? { expectedArtifactRevision: profile.revision } : {}),
      } }));
  }, [execute]);
}

/** One thin mounted ingress; Profile decisions remain in the admitted domain owner. */
export function useProfileActionExecute(options?: ProfileActionExecutionOptions) {
  const focusedScope = useAccountSettingsScope();
  const { execute } = useMountedActionExecution(options?.scope === undefined ? focusedScope : options.scope, options);
  return React.useCallback(async (request: Extract<ProfileActionRequestV1, { input: unknown }>, operation?: Pick<UiActionOperation, 'confirmed'>): Promise<unknown> => {
    const result = await execute(request.actionId, request.input, operation);
    if (!result.ok) throw createActionExecuteFailureError(result);
    return result.result;
  }, [execute]);
}

/** Favorite callers retain their Settings projection; each changed id is an admitted semantic intent. */
export function useProfileFavoriteIdsMutable(): [Settings['favoriteProfiles'],
  (value: Settings['favoriteProfiles'] | ((current: Settings['favoriteProfiles']) => Settings['favoriteProfiles'] | null)) => Promise<void>] {
  const favorites = useSetting('favoriteProfiles');
  const execute = useProfileActionExecute();
  const replace = React.useCallback(async (value: Settings['favoriteProfiles'] | ((current: Settings['favoriteProfiles']) => Settings['favoriteProfiles'] | null)) => {
    const next = typeof value === 'function' ? value(favorites) : value;
    if (next === null) return;
    const before = new Set(favorites);
    const after = new Set(next);
    for (const id of new Set([...before, ...after])) {
      if (before.has(id) === after.has(id)) continue;
      const result = PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.favorite.set'].parse(
        await execute({ actionId: 'launch_profiles.favorite.set', input: { id, favorite: after.has(id) } }));
      if (result.status !== 'updated') throw new Error(result.status === 'conflict' ? 'profile_revision_conflict' : result.reason);
    }
  }, [execute, favorites]);
  return [favorites, replace];
}

type ReviewedProfileDeletion = number | Pick<AiLaunchProfileSourceV1, 'profileRecordRevision' | 'artifactId' | 'revision'>;

/** Team Presets are deleted at the Artifact. Personal Presets remove this Account's reviewed row. */
export function readReviewedProfileRemovalInput(profileId: string, reviewed: ReviewedProfileDeletion | undefined,
    artifact: Pick<ArtifactSharingResourceV1, 'artifactId' | 'owner'> | undefined) {
  const source = typeof reviewed === 'object' ? reviewed : undefined;
  if (artifact?.owner?.kind === 'team') {
    return source?.revision && { id: profileId, artifactId: artifact.artifactId, expectedArtifactRevision: source.revision };
  }
  const expectedRevision = typeof reviewed === 'number' ? reviewed : source?.profileRecordRevision;
  return expectedRevision === undefined ? undefined : { id: profileId, expectedRevision };
}

export function useDeleteAiLaunchProfile(options?: ProfileActionExecutionOptions): (profileId: string, reviewed?: ReviewedProfileDeletion,
  operation?: Pick<UiActionOperation, 'confirmed'>) => Promise<ProfileRemovalResult> {
  const focusedScope = useAccountSettingsScope();
  const scope = options?.scope === undefined ? focusedScope : options.scope;
  const execute = useProfileActionExecute(options);
  return React.useCallback(async (profileId: string, reviewed?: ReviewedProfileDeletion, operation?: Pick<UiActionOperation, 'confirmed'>) => {
    const source = typeof reviewed === 'object' ? reviewed : undefined;
    const artifact = source?.artifactId ? getProfileCatalogSnapshot(scope)?.artifactsById.get(source.artifactId) : undefined;
    const input = readReviewedProfileRemovalInput(profileId, reviewed, artifact);
    if (!input) throw new Error('profile_review_unavailable');
    const result = PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.delete'].parse(
      await execute({ actionId: 'launch_profiles.delete', input }, operation));
    requireUpdatedProfileOperation(result);
    return result;
  }, [execute, scope]);
}

export function requireUpdatedProfileOperation(result: ProfileOperationResult | ProfileBuiltinEnabledResultV1 | ProfileRemovalResult): void {
  if (result.status !== 'updated' && result.status !== 'preference-updated') {
    throw new Error(result.status === 'conflict' ? 'profile_revision_conflict' : result.reason);
  }
}

/**
 * Apply a typed Favorite replacement against the explicitly observed Account
 * Settings scope. A membership or chosen effort change enters the canonical favorite
 * Action, whose Account CAS preserves opaque and unrelated favorites.
 */
export function useApplyFavoriteModelSelectionReplacementIntent(): (
  input: Readonly<{
    base: CurrentSessionAuthoringSelectionsRuntimeProjection['currentFavoriteModelSelectionsV1'];
    proposed: CurrentSessionAuthoringSelectionsRuntimeProjection['currentFavoriteModelSelectionsV1'];
  }>,
) => Promise<void> {
  const scope = useAccountSettingsScope();
  const { execute } = useMountedActionExecution(scope);
  return React.useCallback(async (input) => {
    const key = (value: typeof input.base[number]) => favoriteModelRefIdentityKey(value.selection.ref);
    const before = new Map(input.base.map(selection => [key(selection), selection]));
    const after = new Set(input.proposed.map(key));
    for (const selection of input.base.filter(value => !after.has(key(value)))) {
      const result = await execute('models.favorite.set', ModelFavoriteMutationV1Schema.parse({ selection, favorite: false }));
      if (!result.ok) throw createActionExecuteFailureError(result);
    }
    for (const selection of input.proposed) {
      const previous = before.get(key(selection));
      const sameEffort = selection.reasoningEffort === undefined || previous?.reasoningEffort === selection.reasoningEffort;
      const sameBinding = selection.connectedAccountBinding === undefined
        || sameStrictJsonValue(previous?.connectedAccountBinding, selection.connectedAccountBinding);
      if (previous && sameEffort && sameBinding) continue;
      const result = await execute('models.favorite.set', ModelFavoriteMutationV1Schema.parse({ selection, favorite: true }));
      if (!result.ok) throw createActionExecuteFailureError(result);
    }
  }, [execute]);
}

/**
 * Apply a typed remembered-selection intent through the per-scope row CAS owner.
 * Opaque scope carriers remain unowned by this UI.
 */
export function useApplyRememberedEngineSelectionReplacementIntent(): (
  input: Readonly<{
    base: AuthoringMemory['currentRememberedEngineSelectionsByScopeV1'];
    proposed: AuthoringMemory['currentRememberedEngineSelectionsByScopeV1'];
  }>,
) => Promise<void> {
  const applyAuthoringMemory = useApplyAuthoringMemoryDelta();
  return React.useCallback(async (input) => {
    await applyAuthoringMemory({ rememberedEngineSelectionReplacement: input });
  }, [applyAuthoringMemory]);
}

export function useApplyLocalSettings(): (delta: Partial<LocalSettings>) => void {
  const writeSetting = useSettingActionWriter();
  const apply = React.useCallback(async (delta: Partial<LocalSettings>) => {
    const declaredWrites = (Object.keys(delta) as Array<keyof LocalSettings>).flatMap(key => {
      const declaration = directLocalSettingDeclarationsByKey.get(key);
      if (!declaration) return [];
      const stored = delta[key];
      const value = declaration.storage?.invertBoolean && typeof stored === 'boolean' ? !stored : stored;
      const parsed = SettingsDeclarationValueV1Schema.safeParse(value);
      return parsed.success ? [{ declaration, value: parsed.data }] : [];
    });
    for (const { declaration, value } of declaredWrites) {
      requireActionSuccess(await writeSetting(declaration, value));
    }
  }, [writeSetting]);
  return React.useCallback((delta: Partial<LocalSettings>) => apply(delta).catch(showSettingWriteFailure), [apply]);
}
