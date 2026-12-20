import { addApprovalProfileActionsV1, resetApprovalProfileActionV1, setApprovalProfileActionPolicyV1 } from '@happier-dev/protocol/actions/actionAudiencePolicy';
import { isActionAllowedByProfileDefaultV1 } from '@happier-dev/protocol/actions/actionReadOnlyProfile';
import { getBuiltInApprovalProfileV1, READ_ONLY_APPROVAL_PROFILE_ID, resolveApprovalProfileActionDefaultV1,
    type ApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { findActionSpec, listActionSpecs, type ActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionSettingsActionId, ActionsSettingsV1, ActionSurfaceKey } from '@happier-dev/protocol/actions/actionSettings';
import { resolveCredentialActionChoiceV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { memoizeActionSpecValue } from '@happier-dev/protocol/actions/lazyActionSpecValue';

import type { ApprovalProfileActionRowV1 } from '@happier-dev/protocol/actions/approvalProfileActionRowV1';
import type { ActionSettingsEntry } from '../buildActionSettingsEntries';
import type { ActionPickerSelection } from '../picker/actionPickerSelection';
import { buildActionPickerCatalog, buildActionPickerPluginCategories, type ActionPickerCatalog } from '../picker/actionPickerCatalog';
import type { ActionSettingsContributedAction } from '../buildActionSettingsEntries';
import { approvalProfileSetsAction } from '../actionSettingsTarget';
import { resolveApprovalProfileActionChoice, setApprovalProfileActionChoice } from './approvalProfileActionChoice';

/** Something other than the person's own press can call it, so a profile's answer for it can mean something. */
export function isApprovalProfileActionSpec(spec: ActionSpec): boolean {
    return Object.entries(spec.surfaces).some(([surface, offered]) => offered === true && surface !== 'ui');
}

/** What a profile can name: reached by another caller, and not person-only by the credential admission owner. */
function isApprovalProfileChoosable(spec: ActionSpec): boolean {
    return isApprovalProfileActionSpec(spec) && resolveCredentialActionChoiceV1(spec) !== 'person_only';
}

/** What Add Actions lists for a profile. An Action the profile already names is listed whatever it is, so it can be taken out. */
export function buildApprovalProfilePickerCatalog(profile: ApprovalProfileV1, contributed: readonly ActionSettingsContributedAction[],
    pluginTitles: ReadonlyMap<string, string>): ActionPickerCatalog {
    return buildActionPickerCatalog(
        listActionSpecs().filter((spec) => isApprovalProfileActionSpec(spec) || approvalProfileSetsAction(profile, spec.id)),
        buildActionPickerPluginCategories(contributed, pluginTitles),
        { keep: new Set(listApprovalProfileActionIds(profile)), credential: false },
    );
}

/** Today's contents of the built-in Read only profile, for a profile that starts from it. */
export const readOnlyProfileActionIds = memoizeActionSpecValue((): readonly ActionSettingsActionId[] => {
    const policy = resolveApprovalProfileActionDefaultV1(getBuiltInApprovalProfileV1(READ_ONLY_APPROVAL_PROFILE_ID)!);
    return listActionSpecs().filter((spec) => isApprovalProfileChoosable(spec) && isActionAllowedByProfileDefaultV1(policy, spec.id))
        .map((spec) => spec.id);
});

export function addReadOnlyActions(profile: ApprovalProfileV1, account: ActionsSettingsV1): ApprovalProfileV1 {
    return addApprovalProfileActionsV1(account, profile, readOnlyProfileActionIds());
}

/**
 * A selected-only profile from Actions picked elsewhere. Like any added Action, each starts with the Account's own
 * answers, so a Session using the profile gains nothing; Ask first is written for every caller but the person's press.
 */
export function buildSelectedActionsProfile(name: string, account: ActionsSettingsV1,
    selection: Readonly<{ ids: readonly string[]; askFirst: readonly string[]; rows?: Readonly<Record<string, ApprovalProfileActionRowV1>> }>): ApprovalProfileV1 {
    let profile = addApprovalProfileActionsV1(account, { id: '', name, unlistedDefault: 'off' }, selection.ids as readonly ActionSettingsActionId[]);
    for (const id of selection.askFirst as readonly ActionSettingsActionId[]) {
        const row = profile.actions?.[id];
        // Where the Account has it off, it stays off.
        if (!row || row.enabled === false) continue;
        const offered = Object.entries(findActionSpec(id)?.surfaces ?? {}).flatMap(([surface, on]) => on === true ? [surface as ActionSurfaceKey] : []);
        for (const surface of new Set<ActionSurfaceKey>([...offered, 'api', 'mcp'])) {
            if (surface === 'ui' || row.disabledSurfaces?.includes(surface)) continue;
            profile = setApprovalProfileActionPolicyV1(account, profile, id, surface, 'ask_first');
        }
    }
    // What the selection itself stored stays as strict as it was: Off stays Off, a surface turned off stays off, an Ask stays.
    const stored = Object.entries(selection.rows ?? {});
    if (stored.length === 0) return profile;
    const union = (left: readonly string[] | undefined, right: readonly string[] | undefined) => [...new Set([...(left ?? []), ...(right ?? [])])].sort();
    const actions = { ...profile.actions };
    for (const [id, row] of stored) {
        const current = actions[id as ActionSettingsActionId];
        if (!current) continue;
        actions[id as ActionSettingsActionId] = {
            ...current,
            ...(row.enabled === false ? { enabled: false } : {}),
            disabledSurfaces: union(current.disabledSurfaces, row.disabledSurfaces),
            approvalRequiredSurfaces: union(current.approvalRequiredSurfaces, row.approvalRequiredSurfaces),
        } as typeof current;
    }
    return { ...profile, actions };
}

/** Every Action a profile names, listed or not on this device. */
export function listApprovalProfileActionIds(profile: ApprovalProfileV1): readonly ActionSettingsActionId[] {
    return [...new Set([...Object.keys(profile.actions ?? {}), ...Object.keys(profile.approvalWaivedSurfaces ?? {})])] as ActionSettingsActionId[];
}

/**
 * The picker's answer as one edit: an Action no longer selected goes back to the default, a new one starts with the
 * Account's own answers, and a choice made in the picker is applied over them.
 */
export function applyApprovalProfileSelection(params: Readonly<{
    profile: ApprovalProfileV1;
    account: ActionsSettingsV1;
    selection: ActionPickerSelection;
    /** The Action as Settings lists it, read against the Account: it says which callers the Action has. */
    entryOf: (actionId: ActionSettingsActionId) => ActionSettingsEntry | null;
}>): ApprovalProfileV1 {
    const { account, selection } = params;
    const selected = new Set(selection.ids);
    let next = params.profile;
    for (const id of listApprovalProfileActionIds(params.profile)) {
        if (!selected.has(id)) next = resetApprovalProfileActionV1(next, id);
    }
    const added = selection.ids.filter((id) => !approvalProfileSetsAction(params.profile, id)) as ActionSettingsActionId[];
    if (added.length > 0) next = addApprovalProfileActionsV1(account, next, added);
    for (const [id, mode] of Object.entries(selection.modes ?? {})) {
        const entry = selected.has(id) ? params.entryOf(id as ActionSettingsActionId) : null;
        const choice = entry && resolveApprovalProfileActionChoice({ entry, settings: account, account, profile: next });
        if (choice) next = setApprovalProfileActionChoice({ account, profile: next, actionId: entry.actionId, choice, mode });
    }
    return next;
}
