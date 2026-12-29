import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { getProfileDefaultBackendTarget } from '@happier-dev/protocol/profiles/profileCompatibility';

import { getProfileDisplayName } from '@/components/profiles/profileDisplay';
import { useProfilesListModel } from '@/components/profiles/useProfilesListModel';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import type { AIBackendProfile } from '@/sync/domains/profiles/profileCompatibility';
import type { ProfileEnabledById } from '@/sync/domains/profiles/profileEnablement';
import { getPermissionModeLabel } from '@/sync/domains/permissions/permissionModeOptions';
import { t } from '@/text';

import { StartAsFacts } from './StartAsDetails';
import {
  START_AS_ICONS,
  type StartAsFact,
  type StartAsRow,
  type StartAsSource,
} from './startAsPickerTypes';

export type StartAsPresetSourceParams = Readonly<{
  profiles: AIBackendProfile[];
  favoriteProfileIds: string[];
  profileEnabledById?: ProfileEnabledById;
  machineId: string | null;
  serverId?: string | null;
  catalog?: Readonly<{
    status: 'loading' | 'ready' | 'partial' | 'unavailable';
    hasCompleteData: boolean;
    retry: () => void;
  }>;
  /** The Preset a new Session starts as when nothing is chosen ("Code"): it carries the "Default" tag. */
  defaultPresetId: string;
  /** Why a Preset cannot start here (a missing secret, an Agent this Machine lacks); null when it can. */
  describeUnavailable?: (profile: AIBackendProfile) => string | null;
  /** "From Acme" for a Team's Preset. */
  describeTeam?: (profile: AIBackendProfile) => string | undefined;
  /** One more thing to know about a Preset that can be chosen (why its last start failed). */
  describeNote?: (profile: AIBackendProfile) => string | null;
  onEditPreset?: (profile: AIBackendProfile) => void;
}>;

export type StartAsPresetSource = Readonly<{
  source: StartAsSource;
  /** The profile behind each row, so a choice reaches the composer's `onPressProfile` with the real record. */
  profileById: ReadonlyMap<string, AIBackendProfile>;
}>;

/**
 * Presets as Start as rows, from the one profile list owner (`useProfilesListModel`): Happier's (Code leads),
 * favourites, yours, then shared, each once, with the summary every profile list uses.
 */
export function useStartAsPresetSource(
  params: StartAsPresetSourceParams,
): StartAsPresetSource {
  const { theme } = useUnistyles();
  const model = useProfilesListModel({
    customProfiles: params.profiles,
    favoriteProfileIds: params.favoriteProfileIds,
    profileEnabledById: params.profileEnabledById,
    machineId: params.machineId,
    serverId: params.serverId,
  });
  const { describeProfile, describeProfileFacts, groups } = model;
  const { defaultPresetId, describeNote, describeTeam, describeUnavailable, onEditPreset } = params;
  const { hasCompleteData = true, status, retry } = params.catalog ?? {};
  return React.useMemo((): StartAsPresetSource => {
    const profileById = new Map<string, AIBackendProfile>();
    const profiles = [
      ...groups.builtInProfiles,
      ...groups.favoriteProfiles,
      ...groups.customProfiles,
      ...groups.sharedProfiles,
    ].filter(
      (profile) => !profileById.has(profile.id) && Boolean(profileById.set(profile.id, profile)),
    );
    const rows = profiles.map((profile): StartAsRow => {
      const isDefault = profile.id === defaultPresetId;
      const reason = describeUnavailable?.(profile) ?? null;
      const tag = isDefault ? t('newSession.startAs.default') : describeTeam?.(profile);
      const target = getProfileDefaultBackendTarget(profile);
      const targetPermission = target ? profile.defaultPermissionModeByTargetKey?.[buildBackendTargetKeyV2(target)] : undefined;
      const permission = targetPermission ?? profile.defaultPermissionMode;
      const sets: StartAsFact[] = [
        {
          id: 'agent',
          label: t('newSession.startAs.agent'),
          value: describeProfileFacts(profile),
        },
        ...(permission
          ? [
              {
                id: 'permission',
                label: t('newSession.startAs.permission'),
                value: getPermissionModeLabel(permission),
              },
            ]
          : []),
      ];
      return {
        kind: 'preset',
        id: profile.id,
        title: getProfileDisplayName(profile),
        ...(tag ? { tag } : {}),
        summary: [describeProfile(profile), describeNote?.(profile)].filter(Boolean).join(' · '),
        mark: (
          <Icon
            name={isDefault ? START_AS_ICONS.defaultPreset : START_AS_ICONS.preset}
            size={ICON_SIZE.sm}
            color={theme.colors.text.secondary}
          />
        ),
        ...(reason ? { unavailable: { reason } } : {}),
        details: {
          ...(profile.description ? { description: profile.description } : {}),
          sections: isDefault
            ? []
            : [
                {
                  id: 'sets',
                  title: t('newSession.startAs.sets'),
                  content: <StartAsFacts facts={sets} />,
                },
              ],
          setsFactIds: isDefault ? [] : sets.map((fact) => fact.id),
        },
        // The variables a Preset sets are read on its own page, for Happier's own Presets too.
        ...(onEditPreset && (!profile.isBuiltIn || profile.environmentVariables.length > 0)
          ? { onEdit: () => onEditPreset(profile) }
          : {}),
      };
    });
    const source: StartAsSource = !retry || (status === 'ready' && hasCompleteData) ? { status: 'ready', rows }
      : status === 'loading' ? { status: 'loading', rows }
      : { status: 'failed', rows, message: t('common.unavailable'), retry };
    return { source, profileById };
  }, [
    defaultPresetId,
    describeNote,
    describeProfile,
    describeProfileFacts,
    describeTeam,
    describeUnavailable,
    groups,
    hasCompleteData,
    onEditPreset,
    retry,
    status,
    theme.colors.text.secondary,
  ]);
}
