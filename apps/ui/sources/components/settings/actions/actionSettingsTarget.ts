import * as React from 'react';
import {
  addApprovalProfileActionsV1,
  resetApprovalProfileActionV1,
  setApprovalProfileActionPolicyV1,
} from '@happier-dev/protocol/actions/actionAudiencePolicy';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/sameStrictJsonValue';
import type { ActionPolicySetInput } from '@happier-dev/protocol/actions/actionPolicyActionFamily';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isActionAllowedByProfileDefaultV1, type ApprovalProfileActionDefaultV1,
  type ReadOnlyActionDefinitionV1 } from '@happier-dev/protocol/actions/actionReadOnlyProfile';
import {
  resolveProfiledActionsSettingsV1,
  type ApprovalProfileActionRowV1,
  type ApprovalProfileSessionAttentionActionIdV1,
  type ApprovalProfileSessionAttentionBoundsV1,
  type ApprovalProfileV1,
  type ReadableApprovalProfileV1,
} from '@happier-dev/protocol/actions/approvalProfiles';
import { toApprovalProfileContentV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import {
  normalizeActionsSettingsV1,
  type ActionSettingsActionId,
  type ActionsSettingsV1,
} from '@happier-dev/protocol/actions/actionSettings';

import { useSetting } from '@/sync/domains/state/storage';
import { useStorage } from '@/sync/domains/state/storageStore';
import { useApprovalProfiles } from '@/hooks/approvals/useApprovalProfiles';
import { useApprovalProfileDraft } from './profile/approvalProfileDrafts';
import { readArtifactAccessCapabilities, type ArtifactAccessCapabilities } from '@/sync/domains/artifacts/artifactAccessCapabilities';

/** Whose Approval settings the Actions screens edit: the Account's own rows, or one saved profile's overlay of them. */
export type ActionSettingsTarget =
  | Readonly<{ kind: 'account' }>
  | Readonly<{ kind: 'profile'; id: string }>;

export const ACCOUNT_ACTION_SETTINGS_TARGET: ActionSettingsTarget =
  Object.freeze({ kind: 'account' });

export type ApprovalProfileCapabilities = ArtifactAccessCapabilities & Readonly<{
  canCopy: boolean;
}>;

type SessionAttentionSettingsIntent = Readonly<{
  actionId: ApprovalProfileSessionAttentionActionIdV1;
  sessionAttention: ApprovalProfileSessionAttentionBoundsV1 | null;
}>;

/** An edit only a profile has: add, reset or choose for several surfaces at once. It starts from the profile's unsaved rules. */
export type ApprovalProfileEditIntent = Readonly<{
  edit: (profile: ApprovalProfileV1, account: ActionsSettingsV1) => ApprovalProfileV1;
}>;

export type ActionSettingsTargetIntent = ActionPolicySetInput | SessionAttentionSettingsIntent | ApprovalProfileEditIntent;
export type ActionSettingsTargetWrite = ActionPolicySetInput | ActionExecuteFailure;

const FORBIDDEN_PROFILE_WRITE: ActionExecuteFailure = { ok: false, errorCode: 'forbidden', error: 'forbidden' };

export function readApprovalProfileCapabilities(profile: ReadableApprovalProfileV1 | null): ApprovalProfileCapabilities | null {
  if (profile === null) return null;
  return { ...readArtifactAccessCapabilities(profile), canCopy: true };
}

/**
 * The settings a target's rows show: the Account's own, or the Account with the profile laid over it by the
 * overlay owner the router uses, so a row reads exactly what the profile's Sessions get.
 */
export function useActionSettingsForTarget(
  target: ActionSettingsTarget,
  options?: Readonly<{ demandProfiles?: boolean }>,
): Readonly<{
  account: ActionsSettingsV1;
  /** The profile with its unsaved edits; `profileRow` is the saved one. */
  profile: ApprovalProfileV1 | null;
  profileRow: ReadableApprovalProfileV1 | null;
  profileCapabilities: ApprovalProfileCapabilities | null;
  profiles: readonly ApprovalProfileV1[];
  profileRows: readonly ReadableApprovalProfileV1[];
  machineApprovalProfiles: Readonly<Record<string, string>>;
  settings: ActionsSettingsV1;
  /**
   * Whether a profile target's own row is known. Until it is, `settings` are only the Account's, so a profile page
   * must not present them as the profile's (QA-B E9); `missing` is a settled catalog without this profile.
   */
  profileStatus: 'ready' | 'loading' | 'unavailable' | 'missing';
  retryProfile: () => Promise<void>;
}> {
  const raw = useSetting('actionsSettingsV1');
  const account = React.useMemo(() => normalizeActionsSettingsV1(raw), [raw]);
  const profileId = target.kind === 'profile' ? target.id : null;
  const { profiles, profileRows, selection, selectionRow: profileRow, machineApprovalProfiles, ready, unavailable, requestCatalog } = useApprovalProfiles(
    profileId, undefined, { demand: target.kind === 'profile' || options?.demandProfiles === true },
  );
  const draft = useApprovalProfileDraft(useStorage(state => state.settingsScope, { settingsScope: true }), profileId);
  const profile = (profileRow ? draft?.profile : undefined) ?? selection?.profile ?? profileRow?.profile ?? null;
  const profileCapabilities = React.useMemo(() => readApprovalProfileCapabilities(profileRow), [profileRow]);
  const settings = React.useMemo(
    () => resolveProfiledActionsSettingsV1(account, profileId, profileId && profile
      ? { boundProfile: { profile, resolution: { status: 'available', requestedId: profileId } } }
      : undefined).settings,
    [account, profile, profileId],
  );
  const profileStatus = target.kind !== 'profile' || profile !== null ? 'ready'
    : unavailable ? 'unavailable' : ready ? 'missing' : 'loading';
  return React.useMemo(
    () => ({ account, profile, profileRow, profileCapabilities, profiles, profileRows, machineApprovalProfiles, settings,
      profileStatus, retryProfile: requestCatalog }),
    [account, profile, profileRow, profileCapabilities, profiles, profileRows, machineApprovalProfiles, settings,
      profileStatus, requestCatalog],
  );
}

/** Whether this profile sets the Action itself, or the Action still follows the Account. */
export function approvalProfileSetsAction(
  profile: ApprovalProfileV1 | null | undefined,
  actionId: string,
): boolean {
  return (
    profile?.actions?.[actionId] !== undefined ||
    profile?.approvalWaivedSurfaces?.[actionId] !== undefined
  );
}

export function approvalProfileControlsAction(
  profile: ApprovalProfileV1 | null | undefined,
  actionDefault: ApprovalProfileActionDefaultV1 | undefined,
  actionId: string,
  definition?: ReadOnlyActionDefinitionV1,
): boolean {
  return approvalProfileSetsAction(profile, actionId)
    || (actionDefault !== undefined && !isActionAllowedByProfileDefaultV1(actionDefault, actionId, definition));
}

/**
 * The write one Settings intent means for a target. The Account takes the intent as it is. A profile takes its own
 * row for that Action, built by the profile owner from the per-surface choice; a profile carries per-surface use and
 * approval, including Session attention bounds. Placements, tool exposure and per-Machine choices stay on the
 * Account settings.
 */
export function resolveActionSettingsTargetWrite(
  params: Readonly<{
    target: ActionSettingsTarget;
    account: ActionsSettingsV1;
    profileRows: readonly ReadableApprovalProfileV1[];
    input: ActionSettingsTargetIntent;
  }>,
): ActionSettingsTargetWrite | null {
  const { target, account, profileRows, input } = params;
  if (target.kind === 'account') return 'sessionAttention' in input || 'edit' in input ? null : input;
  if ('profileChange' in input) {
    const change = input.profileChange;
    if (change.kind === 'create' || change.kind === 'machine_default') return input;
    const row = profileRows.find(candidate => candidate.id === change.id);
    if (!row) return null;
    const capabilities = readApprovalProfileCapabilities(row);
    return (change.kind === 'delete' ? capabilities?.canDelete : capabilities?.canEdit)
      ? input : FORBIDDEN_PROFILE_WRITE;
  }
  const row = profileRows.find((candidate) => candidate.id === target.id);
  if (!row || ('scope' in input && input.scope !== undefined)) return null;
  if (!readApprovalProfileCapabilities(row)?.canEdit) return FORBIDDEN_PROFILE_WRITE;
  const profile = row.profile;
  if ('edit' in input) return { profileChange: { kind: 'update', id: row.id, expectedRevision: row.revision,
    profile: toApprovalProfileContentV1(input.edit(profile, account)) } };
  if ('sessionAttention' in input) {
    const profileWithAction = input.sessionAttention === null
      ? profile : addApprovalProfileActionsV1(account, profile, [input.actionId]);
    const { [input.actionId]: currentRow, ...actions } = profileWithAction.actions ?? {};
    const { sessionAttention: _previous, ...otherPolicy } = currentRow ?? {};
    const nextRow: ApprovalProfileActionRowV1 = input.sessionAttention === null
      ? otherPolicy
      : { ...otherPolicy, sessionAttention: input.sessionAttention };
    // Setting bounds lists the Action with its Account answer; clearing them drops a row that still says only that.
    const listed = addApprovalProfileActionsV1(account, resetApprovalProfileActionV1(profile, input.actionId), [input.actionId]);
    const saysAccountAnswer = input.sessionAttention === null
      && sameStrictJsonValue(nextRow, listed.actions?.[input.actionId])
      && sameStrictJsonValue(profile.approvalWaivedSurfaces?.[input.actionId] ?? [], listed.approvalWaivedSurfaces?.[input.actionId] ?? []);
    if (saysAccountAnswer) return { profileChange: { kind: 'update', id: row.id, expectedRevision: row.revision,
      profile: toApprovalProfileContentV1(resetApprovalProfileActionV1(profile, input.actionId)) } };
    if (Object.keys(nextRow).length > 0) actions[input.actionId] = nextRow;
    return {
      profileChange: {
        kind: 'update',
        id: row.id,
        expectedRevision: row.revision,
        profile: toApprovalProfileContentV1({
          ...profileWithAction,
          actions: Object.keys(actions).length > 0 ? actions : undefined,
        }),
      },
    };
  }
  if (!('actionId' in input)) return null;
  const actionId = input.actionId as ActionSettingsActionId;
  if ('change' in input) {
    if (
      input.change.kind !== 'audience_enabled' ||
      input.change.audience === 'foreign_session_html'
    )
      return null;
    return {
      profileChange: {
        kind: 'update',
        id: row.id,
        expectedRevision: row.revision,
        profile: toApprovalProfileContentV1(setApprovalProfileActionPolicyV1(
          account,
          profile,
          actionId,
          input.change.audience,
          input.change.enabled ? 'default' : 'off',
        )),
      },
    };
  }
  if (!('audience' in input) || input.audience === 'foreign_session_html')
    return null;
  return {
    profileChange: {
      kind: 'update',
      id: row.id,
      expectedRevision: row.revision,
      profile: toApprovalProfileContentV1(setApprovalProfileActionPolicyV1(
        account,
        profile,
        actionId,
        input.audience,
        input.mode,
      )),
    },
  };
}
