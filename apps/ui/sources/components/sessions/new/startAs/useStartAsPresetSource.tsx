import * as React from 'react';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readApprovalInvolvementChoiceV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { getProfileDefaultBackendTarget } from '@happier-dev/protocol/profiles/profileCompatibility';

import { PresetMark } from '@/components/profiles/PresetMark';
import { approvalInvolvementTitle } from '@/components/settings/levels/approvalInvolvementWords';
import { getProfileDisplayName } from '@/components/profiles/profileDisplay';
import { type PresentedProfile, useProfilesListModel } from '@/components/profiles/useProfilesListModel';
import type { AIBackendProfile } from '@/sync/domains/profiles/profileCompatibility';
import type { ProfileEnabledById } from '@/sync/domains/profiles/profileEnablement';
import { getPermissionModeLabel } from '@/sync/domains/permissions/permissionModeOptions';
import { t } from '@/text';

import {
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
    const profiles: PresentedProfile[] = [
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
      const level = readApprovalInvolvementChoiceV1(profile.settings);
      const sets: StartAsFact[] = [
        {
          id: 'agent',
          label: t('newSession.startAs.agent'),
          value: describeProfileFacts(profile),
        },
        ...(level ? [{ id: 'permission', label: t('newSession.startAs.permission'), value: approvalInvolvementTitle(level) }] : []),
        ...(permission
          ? [
              {
                id: level ? 'permissionMode' : 'permission',
                label: level ? t('agentInput.permissionMode.title') : t('newSession.startAs.permission'),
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
          <PresetMark presetId={profile.id} />
        ),
        ...(reason ? { unavailable: { reason } } : {}),
        details: {
          ...(profile.description ? { description: profile.description } : {}),
          sections: [],
          ...(isDefault ? {} : { startsWith: sets }),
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
  ]);
}
