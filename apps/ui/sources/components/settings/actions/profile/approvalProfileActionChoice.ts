import { setApprovalProfileActionPolicyV1 } from '@happier-dev/protocol/actions/actionAudiencePolicy';
import type { ActionsSettingsV1, ActionSurfaceKey } from '@happier-dev/protocol/actions/actionSettings';
import type { ApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import type { ActionSettingsEntry, ActionSettingsTargetEntry } from '../buildActionSettingsEntries';
import { resolveActionSettingsTargetControlState } from '../resolveActionSettingsControlState';

export type ApprovalProfileActionMode = 'off' | 'ask_first' | 'allowed';

/** A profile edits per-surface use and approval, not placements or HTML callers. */
export function isApprovalProfileTargetRow(target: ActionSettingsTargetEntry): boolean {
    return target.definition.kind === 'surface' && target.definition.surface !== 'foreign_session_html';
}

type SurfaceAnswer = Readonly<{
    surface: ActionSurfaceKey;
    mode: ApprovalProfileActionMode;
    /** `always_asks`: Allowed can't silence it. `on_off`: it has no Ask first. */
    kind: 'choice' | 'always_asks' | 'on_off';
}>;

/**
 * One Action's answer in a profile, over every way it can be called for the person (agents, keys, assistants, voice).
 * The person's own press in the app is not one of them: it keeps its own answer, and only an Action with no other
 * caller is judged by it. `null` means the surfaces differ; the Action's own page shows each.
 */
export type ApprovalProfileActionChoice = Readonly<{
    value: ApprovalProfileActionMode | null;
    /** The answers that mean something here: no Allowed when every surface always asks, no Ask first for an on/off one. */
    modes: readonly ApprovalProfileActionMode[];
    surfaces: readonly SurfaceAnswer[];
}>;

export function resolveApprovalProfileActionChoice(params: Readonly<{
    entry: ActionSettingsEntry;
    settings: ActionsSettingsV1;
    account: ActionsSettingsV1;
    profile: ApprovalProfileV1;
    scmRemoteConfirmPolicy?: unknown;
}>): ApprovalProfileActionChoice | null {
    const { entry } = params;
    const surfaces = entry.targets.flatMap((target): SurfaceAnswer[] => {
        if (target.definition.kind !== 'surface' || !isApprovalProfileTargetRow(target)) return [];
        const state = resolveActionSettingsTargetControlState({
            settings: params.settings,
            profilePreview: { account: params.account, profile: params.profile },
            actionId: entry.actionId,
            targetId: target.id,
            target: target.definition,
            available: target.state !== 'unavailable',
            scmRemoteConfirmPolicy: params.scmRemoteConfirmPolicy,
        });
        if (state.kind === 'unavailable') return [];
        const surface = target.definition.surface as ActionSurfaceKey;
        if (state.kind === 'switch') return [{ surface, mode: entry.enabled && state.value === 'on' ? 'allowed' : 'off', kind: 'on_off' }];
        const mode = !entry.enabled || state.value === 'off' ? 'off'
            : state.value === 'default' ? state.approvalRequiredByPolicy ? 'ask_first' : 'allowed' : state.value;
        return [{ surface, mode, kind: state.approvalWaivable ? 'choice' : 'always_asks' }];
    });
    if (surfaces.length === 0) return null;
    const callers = surfaces.filter(({ surface }) => surface !== 'ui');
    const judged = callers.length > 0 ? callers : surfaces;
    // A surface that always asks can't follow Allowed, so its Ask first doesn't make the answer mixed.
    const free = judged.filter(({ mode, kind }) => kind !== 'always_asks' || mode !== 'ask_first');
    const modes = new Set((free.length > 0 ? free : judged).map(({ mode }) => mode));
    return {
        value: modes.size === 1 ? [...modes][0]! : null,
        modes: ['off', ...(judged.some(({ kind }) => kind !== 'on_off') ? ['ask_first' as const] : []),
            ...(judged.some(({ kind }) => kind !== 'always_asks') ? ['allowed' as const] : [])],
        surfaces,
    };
}

/** Choose one answer for the Action in this profile. Off stops the person's own press too; turning it on gives that back. */
export function setApprovalProfileActionChoice(params: Readonly<{
    account: ActionsSettingsV1;
    profile: ApprovalProfileV1;
    actionId: ActionSettingsEntry['actionId'];
    choice: ApprovalProfileActionChoice;
    mode: ApprovalProfileActionMode;
}>): ApprovalProfileV1 {
    const { account, actionId, choice, mode } = params;
    const onlyOwnPress = choice.surfaces.every(({ surface }) => surface === 'ui');
    let next = params.profile;
    for (const answer of choice.surfaces) {
        if (mode !== 'off' && answer.surface === 'ui' && !onlyOwnPress) {
            if (answer.mode === 'off') next = setApprovalProfileActionPolicyV1(account, next, actionId, 'ui', 'default');
        } else {
            next = setApprovalProfileActionPolicyV1(account, next, actionId, answer.surface,
                mode !== 'off' && (answer.kind === 'on_off' || mode === 'allowed' && answer.kind === 'always_asks') ? 'default' : mode);
        }
    }
    const row = next.actions?.[actionId];
    // The Account can have the whole Action off; a person choosing Ask first or Allowed here means on.
    if (mode === 'off' || row?.enabled !== false) return next;
    const { enabled: _off, ...on } = row;
    return { ...next, actions: { ...next.actions, [actionId]: on } };
}
